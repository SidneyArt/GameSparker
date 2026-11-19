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
import { runPi } from '../server/pi.ts';

const testConfig = { DATABASE_URL: 'postgresql://localhost/test' };

test('model connections are unconfigured by default and local-only mode keeps its loopback restriction', () => {
  const defaults = new AgentSettings(readConfig(testConfig));
  for (const connection of Object.values(defaults.publicSettings())) {
    assert.equal(connection.url, '');
    assert.equal(connection.model, '');
  }
  assert.throws(() => readConfig({ ...testConfig, GAMESPARKER_PI_URL: 'https://example.test/v1' }), /GAMESPARKER_PI_MODEL is required/);
  const env = { ...testConfig, GAMESPARKER_LOCAL_ONLY: 'true', GAMESPARKER_PI_LOCAL_URL: 'http://[::1]:8123/v1/',
    GAMESPARKER_PI_LOCAL_MODEL: 'custom-local', GAMESPARKER_PI_LOCAL_KEY: 'test-local', GAMESPARKER_PI_LOCAL_CONTEXT: '16384' };
  const config = readConfig(env);
  assert.equal(config.codexChat, false);
  assert.equal(config.codexImage, false);
  assert.deepEqual(config.pi, { url: 'http://[::1]:8123/v1', model: 'custom-local', key: 'test-local', context: 16384, maxReferences: 1 });
  const settings = new AgentSettings(config);
  assert.deepEqual(Object.keys(settings.publicSettings()), ['pi-local']);
  assert.throws(() => settings.credentials('pi', { url: 'https://example.test/v1' }), /本机模型/);
  assert.throws(() => readConfig({ ...env, GAMESPARKER_VISION_URL: 'https://example.test/v1' }), /loopback/);
});

test('Agent connection settings persist and keep credentials scoped to the original URL', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'gamesparker-settings-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const config = readConfig({ ...testConfig, GAMESPARKER_DATA_DIR: directory,
    GAMESPARKER_PI_URL: 'http://localhost:8000/v1', GAMESPARKER_PI_MODEL: 'test-model', GAMESPARKER_PI_KEY: 'test-baseline' });
  const settings = new AgentSettings(config);
  const input = { url: 'https://example.test/v1', key: 'test-replacement', model: 'example', context: 8192,
    protocol: 'openai', effort: 'high' } as const;
  assert.equal(settings.credentials('pi', { url: input.url }).key, undefined);
  assert.equal(settings.credentials('pi', { url: 'http://localhost:8000/v1/' }).key, 'test-baseline');
  assert.throws(() => settings.credentials('pi-local', input), /本机模型/);
  const visible = await settings.change('pi', input);
  assert.deepEqual(visible.pi, { url: input.url, model: input.model, context: input.context,
    protocol: input.protocol, effort: input.effort, hasKey: true, custom: true });
  const restored = new AgentSettings(config);
  await restored.load();
  assert.equal(restored.model('pi')?.key, input.key);
  assert.equal(restored.model('pi')?.effort, 'high');
  assert.equal(restored.credentials('pi', { url: input.url, key: null }).key, undefined);
  await restored.change('pi', null);
  assert.equal(restored.model('pi')?.key, 'test-baseline');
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
    response.end('data: [DONE]\n\n');
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert(address && typeof address === 'object');
  const key = '!test-$literal';
  let answer = '';
  await runPi({ url: `http://127.0.0.1:${address.port}/v1`, key, model: 'fixture', context: 8192,
    protocol: 'openai', effort: 'high' }, new AgentStage(directory, []), '回复测试文本。', AbortSignal.timeout(8000),
  { text: text => { answer += text; }, tool() {} }, [], '测试对话。', null);
  assert.equal(answer, '测试完成。');
  assert.equal(requests[0].authorization, 'Bearer ' + key);
  assert.equal(requests[0].body.reasoning_effort, 'high');
  assert.equal(requests[0].body.model, 'fixture');
});

test('Codex exposes native model options and sends the selected effort and speed to the turn', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'gamesparker-codex-wire-'));
  const runtime = new CodexRuntime(readConfig({ ...testConfig, GAMESPARKER_CODEX_BIN: process.execPath }), directory);
  t.after(async () => { runtime.close(); await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  await writeFile(join(directory, 'app-server'), `
    const { createInterface } = require('node:readline');
    const { writeFileSync } = require('node:fs');
    const send = value => process.stdout.write(JSON.stringify(value) + '\\n');
    createInterface({ input: process.stdin }).on('line', line => {
      const { id, method, params } = JSON.parse(line);
      if (!id) return;
      let result = {};
      if (method === 'account/read') result = { account: { type: 'chatgpt', email: null } };
      if (method === 'account/login/start') result = { type: 'chatgptDeviceCode', loginId: 'device', userCode: 'TEST-CODE', verificationUrl: 'https://auth.openai.com/codex/device' };
      if (method === 'model/list') result = { data: [{ id: 'fixture', isDefault: true, defaultReasoningEffort: 'medium',
        supportedReasoningEfforts: [{ reasoningEffort: 'high' }], serviceTiers: [{ id: 'priority', name: 'Fast' }] }] };
      if (method === 'thread/start') result = { thread: { id: 'thread' }, sandbox: { type: 'readOnly' }, model: 'fixture' };
      if (method === 'turn/start') {
        writeFileSync('turn.json', JSON.stringify(params));
        result = { turn: { id: 'turn' } };
      }
      send({ id, result });
      if (method === 'turn/start') send({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } } });
    });
  `);
  assert.equal((await runtime.startLogin()).device?.userCode, 'TEST-CODE');
  assert.equal((await runtime.cancelLogin()).device, undefined);
  assert.equal((await runtime.probe()).models[0].serviceTiers?.[0].id, 'priority');
  const run = await runtime.run({ directory, stage: new AgentStage(directory, []), model: 'fixture',
    preferences: { effort: 'high', serviceTier: 'priority' }, text: 'test', resumeText: 'test', instructions: '',
    tools: [], signal: AbortSignal.timeout(8000), sink: { text() {}, tool() {} }, async rememberThread() {} });
  assert.equal(run.model, 'fixture');
  const wire = JSON.parse(await readFile(join(directory, 'turn.json'), 'utf8'));
  assert.equal(wire.effort, 'high');
  assert.equal(wire.serviceTierForTurn, 'priority');
});
