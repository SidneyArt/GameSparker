import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AgentSettings } from '../server/agent-settings.ts';
import { AgentStage } from '../server/agent-stage.ts';
import { CodexRuntime } from '../server/codex-runtime.ts';
import { readConfig } from '../server/config.ts';
import { hostModelSettings } from '../server/host-model-settings.ts';
import { classify } from '../server/model.ts';
import { forkPiTranscript, runPi } from '../server/pi.ts';

const testConfig = { DATABASE_URL: 'postgresql://localhost/test' };

test('automatic tagging retries a vision response truncated by reasoning', async t => {
  const limits: number[] = [];
  const endpoint = createServer(async (request, reply) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString());
    limits.push(input.max_tokens);
    const first = limits.length === 1;
    if (!first) {
      assert.deepEqual(input.response_format, { type: 'json_object' });
      assert.equal(input.reasoning_effort, 'none');
    }
    reply.setHeader('Content-Type', 'application/json');
    reply.end(JSON.stringify({ choices: [{ finish_reason: first ? 'length' : 'stop',
      message: { content: first ? null : '{"matches":[2]}' } }] }));
  });
  endpoint.listen(0, '127.0.0.1');
  await once(endpoint, 'listening');
  t.after(() => new Promise<void>(resolve => endpoint.close(() => resolve())));
  const address = endpoint.address();
  assert(address && typeof address !== 'string');
  const labels = await classify({ url: `http://127.0.0.1:${address.port}`, model: 'fixture-vision', context: 4096 },
    Buffer.from('fixture image'), ['farm', 'pond'], item => item, AbortSignal.timeout(3000));
  assert.deepEqual(labels, ['pond']);
  assert.deepEqual(limits, [192, 768]);
});

test('agent scan detects installed programs without enabling or running them', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'gamesparker-agent-scan-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const installed = join(directory, 'fixture-acp.cjs');
  const missing = join(directory, 'missing.cjs');
  await writeFile(installed, 'throw new Error("The scan must not run this program");');
  const overrides = { GAMESPARKER_CLAUDE_ACP_BIN: installed, GAMESPARKER_OPENCODE_BIN: missing,
    GAMESPARKER_DSH_BIN: missing, GAMESPARKER_AGY_BIN: installed, GAMESPARKER_CODEBUDDY_BIN: installed };
  for (const [key, value] of Object.entries(overrides)) {
    const previous = process.env[key];
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
    process.env[key] = value;
  }
  const env = { ...testConfig, GAMESPARKER_DATA_DIR: directory, GAMESPARKER_CODEX_BIN: process.execPath };
  const settings = new AgentSettings(readConfig(env));
  const runtime = {} as Parameters<typeof hostModelSettings>[1];
  assert.deepEqual(await hostModelSettings(settings, runtime, 'GET', '/agents/scan'), ['codex', 'claude', 'antigravity', 'codebuddy']);
  assert.equal(settings.providerEnabled('antigravity'), false);
  assert.equal(settings.providerEnabled('codebuddy'), false);
  await rm(installed);
  assert.deepEqual(await settings.scanAgents(), ['codex']);
  assert.deepEqual(await new AgentSettings(readConfig({ ...env, GAMESPARKER_LOCAL_ONLY: 'true' })).scanAgents(), []);
});

test('quick connect scopes a key to the preset and saves only supported models', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'gamesparker-quick-connect-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const settings = new AgentSettings(readConfig({ ...testConfig, GAMESPARKER_DATA_DIR: directory }));
  const runtime = {} as Parameters<typeof hostModelSettings>[1];
  const fetch = t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    assert.equal(url.href, 'https://api.deepseek.com/models');
    const auth = new Headers(init.headers).get('Authorization');
    if (auth === 'Bearer fixture-invalid') return new Response('{}', { status: 401 });
    assert.equal(auth, 'Bearer fixture-valid');
    return Response.json({ data: [{ id: 'deepseek-flash' }, { id: 'unrelated-model' }] });
  });
  const revision = settings.builtinCatalog().revision;
  const connect = (key: string) => hostModelSettings(settings, runtime, 'POST', '/builtin/connect', { provider: 'preset-deepseek', revision, key });
  await assert.rejects(connect('fixture-invalid'), { statusCode: 400 });
  assert.equal(settings.builtinCatalog().providers.length, 0);
  await connect('fixture-valid');
  const [provider] = settings.builtinCatalog().providers;
  assert.equal(provider.hasKey, true);
  assert.equal(Object.hasOwn(provider, 'key'), false);
  assert.deepEqual(provider.models.map(model => model.model), ['deepseek-flash']);
  await assert.rejects(connect('fixture-valid'), { statusCode: 409 });
  assert.equal(fetch.mock.callCount(), 2);
});

test('model connections are unconfigured by default and accept reachable endpoints in every runtime mode', () => {
  const defaults = new AgentSettings(readConfig(testConfig));
  assert.deepEqual(defaults.image(), { url: '', codex: false });
  assert.equal(defaults.vision(), null);
  assert.equal(defaults.semantic(), null);
  assert.equal(readConfig({ ...testConfig, GAMESPARKER_EMBEDDING_URL: 'http://127.0.0.1:8782/v1' }).semantic, null);
  assert.equal(readConfig({ ...testConfig, GAMESPARKER_EMBEDDING_URL: 'http://127.0.0.1:8782/v1', GAMESPARKER_EMBEDDING_MODEL: 'my-model' }).semantic?.model, 'my-model');
  for (const connection of Object.values(defaults.publicSettings())) {
    assert.equal(connection.url, '');
    assert.equal(connection.model, '');
  }
  assert.throws(() => readConfig({ ...testConfig, GAMESPARKER_PI_URL: 'https://example.test/v1' }), /GAMESPARKER_PI_MODEL is required/);
  const env = { ...testConfig, GAMESPARKER_LOCAL_ONLY: 'true', GAMESPARKER_PI_LOCAL_URL: 'http://worker.test:8123/v1/',
    GAMESPARKER_PI_LOCAL_MODEL: 'custom-local', GAMESPARKER_PI_LOCAL_KEY: 'test-local', GAMESPARKER_PI_LOCAL_CONTEXT: '16384',
    GAMESPARKER_VISION_URL: 'https://vision.test/v1', GAMESPARKER_VISION_MODEL: 'vision',
    GAMESPARKER_IMAGE_LOCAL_URL: 'http://192.168.1.66:7871/',
    GAMESPARKER_EMBEDDING_URL: 'http://192.168.1.66:8782/v1', GAMESPARKER_EMBEDDING_MODEL: 'embedding',
    GAMESPARKER_AUDIO_EMBEDDING_URL: 'http://[2001:db8::1]:8783/' };
  const config = readConfig(env);
  assert.equal(config.codexChat, false);
  assert.equal(config.codexImage, false);
  assert.deepEqual(config.pi, { url: 'http://worker.test:8123/v1', model: 'custom-local', key: 'test-local', context: 16384, maxReferences: 1 });
  assert.equal(config.vision?.url, env.GAMESPARKER_VISION_URL);
  assert.equal(config.imageLocalUrl, 'http://192.168.1.66:7871');
  assert.deepEqual(config.semantic, { url: env.GAMESPARKER_EMBEDDING_URL, model: 'embedding', audioUrl: 'http://[2001:db8::1]:8783' });
  const settings = new AgentSettings(config);
  assert.deepEqual(Object.keys(settings.publicSettings()), ['pi-local']);
  assert.equal(settings.credentials('pi', { url: 'https://example.test/v1' }).url, 'https://example.test/v1');
});

test('Agent connection settings persist and keep credentials scoped to the original URL', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'gamesparker-settings-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const config = readConfig({ ...testConfig, GAMESPARKER_DATA_DIR: directory,
    GAMESPARKER_PI_URL: 'http://localhost:8000/v1', GAMESPARKER_PI_MODEL: 'test-model', GAMESPARKER_PI_KEY: 'test-baseline' });
  const settings = new AgentSettings(config);
  const input = { url: 'https://example.test/v1', key: 'test-replacement', model: 'example', context: 8192,
    api: 'openai-completions' as const, levels: [{ level: 'high' as const, value: 'high' }], defaultLevel: 'high' as const };
  assert.equal(settings.credentials('pi', { url: input.url }).key, undefined);
  assert.equal(settings.credentials('pi', { url: 'http://localhost:8000/v1/' }).key, 'test-baseline');
  assert.equal(settings.credentials('pi-local', input).url, input.url);
  const visible = await settings.change('pi', input);
  assert.deepEqual(visible.pi, { url: input.url, model: input.model, context: input.context,
    api: input.api, levels: input.levels, defaultLevel: input.defaultLevel, retry: undefined, hasKey: true, custom: true });
  const restored = new AgentSettings(config);
  await restored.load();
  assert.equal(restored.model('pi')?.key, input.key);
  assert.equal(restored.model('pi')?.defaultLevel, 'high');
  assert.equal(restored.credentials('pi', { url: input.url, key: null }).key, undefined);
  await restored.change('pi', null);
  assert.equal(restored.model('pi')?.key, 'test-baseline');
});

test('service models persist independently on one host and allow private network or hosted APIs', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'gamesparker-model-endpoints-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const config = readConfig({ ...testConfig, GAMESPARKER_DATA_DIR: directory, GAMESPARKER_LOCAL_ONLY: 'true' });
  const settings = new AgentSettings(config);
  const semantic = { url: 'http://100.64.0.2:8782/v1', model: 'embedding', audioUrl: 'http://[::1]:8783' };
  await settings.changeSemantic({ ...semantic, url: semantic.url + '/' });
  await settings.changeVision({ url: 'https://vision.test/api', model: 'vision', key: 'vision-key' });
  await settings.changeImage({ url: 'http://image-worker.test:7871/', codex: false });
  for (const url of ['ftp://worker.test', 'https://user:secret@worker.test', 'https://worker.test?q=1', 'https://worker.test#id']) {
    await assert.rejects(settings.changeSemantic({ ...semantic, url }), /HTTP 或 HTTPS/);
  }
  const restored = new AgentSettings(config);
  await restored.load();
  assert.deepEqual(restored.semantic(), semantic);
  assert.equal(restored.vision()?.key, 'vision-key');
  assert.equal(restored.image().url, 'http://image-worker.test:7871');
});

test('service model discovery uses the edited endpoint and keeps saved keys scoped to it', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'gamesparker-discover-models-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const requests: { path?: string; key?: string }[] = [];
  const server = createServer((request, reply) => {
    requests.push({ path: request.url, key: request.headers.authorization ?? request.headers['xi-api-key'] as string });
    reply.setHeader('content-type', 'application/json');
    reply.end(JSON.stringify(request.url === '/speech/v1/models'
      ? [{ model_id: 'speech', can_do_text_to_speech: true }, { model_id: 'conversion', can_do_text_to_speech: false }]
      : { data: [{ id: 'fixture-a', domain: 'VideoGeneration' }, { id: 'fixture-b', domain: 'LLM' }] }));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port;
  const settings = new AgentSettings(readConfig({ ...testConfig, GAMESPARKER_DATA_DIR: directory }));
  const runtime = {} as Parameters<typeof hostModelSettings>[1];
  const discover = (path: string, body: object) => hostModelSettings(settings, runtime, 'POST', path, body);
  await settings.changeVision({ url: base + '/v1', key: 'fixture-secret', model: 'saved' });
  assert.deepEqual(await discover('/media-models/vision/models', { url: base + '/v1/' }), ['fixture-a', 'fixture-b']);
  assert.deepEqual(requests.at(-1), { path: '/v1/models', key: 'Bearer fixture-secret' });
  await discover('/media-models/vision/models', { url: base + '/other/v1' });
  assert.deepEqual(requests.at(-1), { path: '/other/v1/models', key: undefined });
  assert.equal(settings.vision()?.model, 'saved');
  await discover('/semantic/models', { url: base + '/embedding' });
  assert.deepEqual(requests.at(-1), { path: '/embedding/v1/models', key: undefined });
  const generation = '/generation/providers/';
  assert.deepEqual(await discover(generation + 'ark/models', { url: base + '/v3', use: 'video' }),
    { models: ['fixture-a'], source: 'service' });
  assert.deepEqual(await discover(generation + 'openrouter/models', { url: base + '/router/v1', use: 'video' }),
    { models: ['fixture-a', 'fixture-b'], source: 'service' });
  assert.equal(requests.at(-1)?.path, '/router/v1/videos/models');
  assert.deepEqual(await discover(generation + 'elevenlabs/models', { url: base + '/speech/v1', use: 'speech', key: 'fixture-key' }),
    { models: ['speech'], source: 'service' });
  assert.deepEqual(requests.at(-1), { path: '/speech/v1/models', key: 'fixture-key' });
  const custom = 'custom-550e8400-e29b-41d4-a716-446655440000';
  await discover(generation + custom + '/models', { url: base + '/custom/v1/images/generate', use: 'image' });
  assert.equal(requests.at(-1)?.path, '/custom/v1/models');
  assert.deepEqual(await discover(generation + 'minimaxCN/models', { url: base, use: 'video' }), { models: ['MiniMax-H3'], source: 'preset' });
});

test('custom Pi credentials travel literally and reasoning effort reaches the selected model', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'gamesparker-pi-wire-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const requests: { authorization?: string; body: Record<string, unknown> }[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    requests.push({ authorization: request.headers.authorization, body: JSON.parse(Buffer.concat(chunks).toString()) });
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const choices = (delta: object, finish_reason: string | null) => [{ index: 0, delta, finish_reason }];
    for (const frame of [choices({ role: 'assistant', content: '测试完成。' }, null), choices({}, 'stop')]) {
      response.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: frame })}\n\n`);
    }
    response.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [],
      usage: { prompt_tokens: 160, completion_tokens: 12, total_tokens: 172, prompt_tokens_details: { cached_tokens: 80 } } })}\n\n`);
    response.end('data: [DONE]\n\n');
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert(address && typeof address === 'object');
  const key = '!test-$literal';
  let answer = '';
  const config = { url: `http://127.0.0.1:${address.port}/v1`, key, model: 'fixture', context: 8192,
    levels: [{ level: 'high' as const, value: 'high' }], defaultLevel: 'high' as const };
  const stage = new AgentStage(directory, []);
  const first = await runPi(config, stage, '回复测试文本。', AbortSignal.timeout(8000),
    { text: text => { answer += text; }, tool() {} }, [], '测试对话。', null);
  assert.equal(answer, '测试完成。');
  assert.equal(requests[0].authorization, 'Bearer ' + key);
  assert.equal(requests[0].body.reasoning_effort, 'high');
  assert.equal(requests[0].body.model, 'fixture');
  assert.deepEqual(first.metrics?.tokens, { uncachedInput: 80, cachedInput: 80, output: 12 });
  assert.equal(first.metrics?.context?.limit, 8192);
  assert.equal(first.metrics?.throughput?.tokens, 12);
  assert(first.leaf);
  const next = await runPi(config, stage, '此轮发生在分支点之后。', AbortSignal.timeout(8000),
    { text() {}, tool() {} }, [], '测试对话。', first.transcript);
  assert.match(next.transcript, /此轮发生在分支点之后/);
  const fork = forkPiTranscript(next.transcript, first.leaf, directory);
  assert(fork);
  assert.match(fork, /回复测试文本/);
  assert.doesNotMatch(fork, /此轮发生在分支点之后/);
  assert.notEqual(JSON.parse(fork.split('\n')[0]).id, JSON.parse(first.transcript.split('\n')[0]).id);
});

test('Codex keeps native user messages, context and model preferences on the same thread', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'gamesparker-codex-wire-'));
  const runtime = new CodexRuntime(readConfig({ ...testConfig, GAMESPARKER_CODEX_BIN: process.execPath }), directory);
  t.after(async () => { runtime.close(); await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  await writeFile(join(directory, 'app-server'), `
    const { createInterface } = require('node:readline');
    const { existsSync, readFileSync, writeFileSync } = require('node:fs');
    const send = value => process.stdout.write(JSON.stringify(value) + '\\n');
    const terminations = [];
    let quotaReads = 0;
    createInterface({ input: process.stdin }).on('line', line => {
      const { id, method, params } = JSON.parse(line);
      if (!id) return;
      let result = {};
      if (method === 'initialize') {
        const version = existsSync('codex-version') ? readFileSync('codex-version', 'utf8') : '0.169.0';
        result = { userAgent: 'gamesparker/' + version + ' (test)' };
      }
      if (method === 'account/read') result = { account: { type: 'chatgpt', email: null } };
      if (method === 'account/rateLimits/read') {
        const short = { usedPercent: 12, windowDurationMins: 300, resetsAt: null };
        const week = { usedPercent: 87, windowDurationMins: 10080, resetsAt: 1795190400 };
        result = quotaReads++ === 0 ? { rateLimits: { primary: short }, rateLimitsByLimitId: { codex: { primary: short, secondary: week } } }
          : { rateLimits: { limitId: 'codex', primary: { ...week, usedPercent: 0, resetsAt: null } } };
      }
      if (method === 'account/login/start') result = { type: 'chatgptDeviceCode', loginId: 'device', userCode: 'TEST-CODE', verificationUrl: 'https://auth.openai.com/codex/device' };
      if (method === 'model/list') result = { data: [{ id: 'fixture', isDefault: true, defaultReasoningEffort: 'medium',
        supportedReasoningEfforts: [{ reasoningEffort: 'medium' }, { reasoningEffort: 'high' }],
        serviceTiers: [{ id: 'priority', name: 'Fast' }], defaultServiceTier: 'priority' }] };
      if (method === 'thread/start') result = { thread: { id: 'thread' }, sandbox: { type: 'readOnly' }, model: 'fixture' };
      if (method === 'thread/resume') {
        writeFileSync('resume.json', JSON.stringify(params));
        result = { thread: { id: params.threadId }, sandbox: { type: 'readOnly' }, model: 'fixture' };
      }
      if (method === 'thread/fork') {
        writeFileSync('fork.json', JSON.stringify(params));
        result = { thread: { id: 'branch' }, sandbox: { type: 'readOnly' }, model: 'fixture' };
      }
      if (method === 'thread/turns/list') result = { data: [{ id: 'source-turn' }] };
      if (method === 'turn/start') {
        writeFileSync('turn.json', JSON.stringify(params));
        result = { turn: { id: 'turn' } };
      }
      if (method === 'thread/backgroundTerminals/terminate') {
        terminations.push(params);
        writeFileSync('terminated.json', JSON.stringify(terminations));
      }
      if (method === 'turn/start' && params.input[0].text === 'stop this shell command') {
        const threadId = params.threadId;
        const item = (processId, status) => ({ type: 'commandExecution', processId, status });
        const notify = (method, turnId, item) => send({ method, params: { threadId, turnId, item } });
        notify('item/started', 'turn', item('finished-process', 'inProgress'));
        notify('item/completed', 'turn', item('finished-process', 'completed'));
        notify('item/started', 'previous-turn', item('previous-process', 'inProgress'));
        notify('item/started', 'turn', item('active-process', 'inProgress'));
        send({ id, result });
        send({ method: 'item/agentMessage/delta', params: { threadId, turnId: 'turn', delta: 'shell ready' } });
        return;
      }
      send({ id, result });
      if (method === 'turn/start') {
        const threadId = params.threadId;
        if (params.input[0].text === 'crash on this turn') return setTimeout(() => process.exit(1), 30);
        send({ method: 'item/agentMessage/delta', params: { threadId, turnId: 'turn', delta: '测试完成。' } });
        const last = { totalTokens: 75, inputTokens: 60, cachedInputTokens: 30, outputTokens: 15 };
        const total = { totalTokens: 150, inputTokens: 120, cachedInputTokens: 60, outputTokens: 30 };
        const usage = { method: 'thread/tokenUsage/updated', params: { threadId, turnId: 'turn', tokenUsage: { last, total, modelContextWindow: 1000 } } };
        send(usage);
        send(usage);
        send({ method: 'turn/completed', params: { threadId, turn: { id: 'turn', status: 'completed' } } });
      }
    });
  `);
  assert.equal((await runtime.startLogin()).device?.userCode, 'TEST-CODE');
  assert.equal(await runtime.weeklyQuota(), null);
  assert.equal((await runtime.cancelLogin()).device, undefined);
  assert.deepEqual(await runtime.weeklyQuota(), { usedPercent: 87, resetsAt: new Date(1795190400 * 1000).toISOString() });
  assert.deepEqual(await runtime.weeklyQuota(), { usedPercent: 0, resetsAt: null });
  const { models: [model] } = await runtime.probe();
  assert.equal(model.serviceTiers?.[0].id, 'priority');
  assert.equal(model.defaultServiceTier, 'priority');
  const run = await runtime.run({ directory, stage: { async images() { return [{ mimeType: 'image/png', data: 'AA==' }]; } }, model: 'fixture',
    preferences: { effort: 'high', serviceTier: 'priority' }, text: 'legacy input', resumeText: 'legacy resume', instructions: '',
    userText: 'new question', context: 'history for a new thread', resumeContext: 'extra context for a resumed thread',
    tools: [], signal: AbortSignal.timeout(8000), sink: { text() {}, tool() {} }, async rememberThread() {} });
  assert.equal(run.model, 'fixture');
  const wire = JSON.parse(await readFile(join(directory, 'turn.json'), 'utf8'));
  assert.equal(wire.effort, 'high');
  assert.equal(wire.serviceTierForTurn, 'priority');
  assert.deepEqual(wire.input, [{ type: 'text', text: 'new question', text_elements: [] }, { type: 'image', url: 'data:image/png;base64,AA==' }]);
  assert.deepEqual(wire.additionalContext, { gamesparker: { kind: 'untrusted', value: 'history for a new thread' } });
  assert.deepEqual(run.metrics?.tokens, { uncachedInput: 30, cachedInput: 30, output: 15 });
  assert.deepEqual(run.metrics?.context, { used: 75, limit: 1000, output: 15 });
  assert.deepEqual(run.checkpoint, { threadId: 'thread', turnId: 'turn' });
  const continuation = {
    directory, stage: new AgentStage(directory, []), model: 'fixture', threadId: run.checkpoint.threadId,
    text: 'fallback history', resumeText: 'legacy resume', userText: 'next question', context: 'history for a new thread',
    instructions: '', tools: [], signal: AbortSignal.timeout(8000), sink: { text() {}, tool() {} }, async rememberThread() {},
  };
  for (const resumeContext of [undefined, 'reference notes for this turn']) {
    const continued = await runtime.run({ ...continuation, resumeContext });
    assert.equal(continued.checkpoint.threadId, run.checkpoint.threadId);
    assert.equal(JSON.parse(await readFile(join(directory, 'resume.json'), 'utf8')).threadId, run.checkpoint.threadId);
    const turn = JSON.parse(await readFile(join(directory, 'turn.json'), 'utf8'));
    assert.deepEqual(turn.input, [{ type: 'text', text: 'next question', text_elements: [] }]);
    assert.deepEqual(turn.additionalContext,
      resumeContext ? { gamesparker: { kind: 'untrusted', value: resumeContext } } : undefined);
  }
  await assert.rejects(runtime.run({ ...continuation, userText: 'crash on this turn' }), { statusCode: 503, message: /Codex 连接已中断/ });
  assert.equal((await runtime.run(continuation)).checkpoint.threadId, run.checkpoint.threadId);
  const stop = new AbortController();
  await assert.rejects(runtime.run({ ...continuation, userText: 'stop this shell command',
    signal: AbortSignal.any([stop.signal, AbortSignal.timeout(8000)]),
    sink: { text: () => stop.abort(new Error('operator stopped')), tool() {} },
  }), { message: 'operator stopped' });
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'terminated.json'), 'utf8')),
    [{ threadId: run.checkpoint.threadId, processId: 'active-process' }]);
  assert.equal((await runtime.run(continuation)).checkpoint.threadId, run.checkpoint.threadId);
  const branch = await runtime.run({ directory, stage: new AgentStage(directory, []), model: 'fixture',
    fork: { threadId: 'source', turnId: 'source-turn' }, text: 'fallback history', resumeText: 'resume', instructions: '',
    tools: [], signal: AbortSignal.timeout(8000), sink: { text() {}, tool() {} }, async rememberThread() {} });
  const fork = JSON.parse(await readFile(join(directory, 'fork.json'), 'utf8'));
  assert.equal(fork.lastTurnId, 'source-turn');
  assert.equal(branch.checkpoint.threadId, 'branch');
  assert.equal(JSON.parse(await readFile(join(directory, 'turn.json'), 'utf8')).input[0].text, 'resume');
  const fallback = await runtime.run({ directory, stage: new AgentStage(directory, []), model: 'fixture',
    fork: { threadId: 'source', turnId: 'unconfirmed-turn' }, text: 'fallback history', resumeText: 'resume', instructions: '',
    tools: [], signal: AbortSignal.timeout(8000), sink: { text() {}, tool() {} }, async rememberThread() {} });
  assert.equal(fallback.checkpoint.threadId, 'thread');
  assert.equal(JSON.parse(await readFile(join(directory, 'turn.json'), 'utf8')).input[0].text, 'fallback history');
  await writeFile(join(directory, 'codex-version'), '0.134.0');
  runtime.close();
  assert.equal((await runtime.run(continuation)).checkpoint.threadId, run.checkpoint.threadId);
  const legacy = JSON.parse(await readFile(join(directory, 'turn.json'), 'utf8'));
  assert.equal(legacy.input[0].text, 'legacy resume');
  assert.equal(legacy.additionalContext, undefined);
});
