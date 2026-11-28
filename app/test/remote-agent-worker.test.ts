import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { BuiltinCatalog } from '../shared/builtin-models.ts';
import type { MediaCatalog, MediaJob } from '../shared/media-services.ts';
import type { RemoteAgentDescription } from '../server/agent-host.ts';
import type { AgentSkill, HostAgentSkill } from '../shared/contracts.ts';

type Frame = { id?: string | number; requestId?: string | number; event?: string; value?: unknown; result?: unknown;
  error?: { status: number; message: string }; call?: string; callId?: string; name?: string };

test('the SSH worker executes Pi and Codex turns using host settings and relays scoped tools', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'gamesparker-remote-agent-wire-'));
  const codexDirectory = join(directory, 'remote-agent-sessions');
  const dsh = join(directory, 'fixture-dsh.cjs');
  await mkdir(codexDirectory);
  await writeFile(join(codexDirectory, 'app-server'), `
    const { createInterface } = require('node:readline');
    const { existsSync, readFileSync, writeFileSync } = require('node:fs');
    const { homedir } = require('node:os');
    const { join } = require('node:path');
    const installed = join(homedir(), '.agents', 'skills', 'pack-sprite', 'SKILL.md');
    let installedEnabled = true;
    let goal;
    let goalTurn;
    const send = value => process.stdout.write(JSON.stringify(value) + '\\n');
    function nativeTurn(index, status = 'completed') {
      goalTurn = { threadId: 'fixture-thread', turnId: 'native-' + index };
      send({ method: 'turn/started', params: { ...goalTurn, turn: { id: goalTurn.turnId, status: 'inProgress' } } });
      send({ method: 'item/agentMessage/delta', params: { ...goalTurn, delta: '原生轮次 ' + index } });
      return () => send({ method: 'turn/completed', params: { ...goalTurn, turn: { id: goalTurn.turnId, status } } });
    }
    function goalUpdated() {
      send({ method: 'thread/goal/updated', params: { threadId: 'fixture-thread', goal } });
    }
    function finish(delta) {
      const turnId = 'fixture-turn';
      const reply = { threadId: 'fixture-thread', turnId };
      send({ method: 'item/agentMessage/delta', params: { ...reply, delta } });
      send({ method: 'turn/completed', params: { ...reply, turn: { id: turnId, status: 'completed' } } });
    }
    createInterface({ input: process.stdin }).on('line', line => {
      const { id, method, params, result: decision } = JSON.parse(line);
      if (id === 'approve') { finish(decision.decision); return; }
      if (id === 'question') { finish(decision.answers.scope.answers[0]); return; }
      if (id === 'read-images') { finish(decision.success ? '已读取本轮候选' : '读取失败'); return; }
      if (!id) return;
      let result = {};
      if (method === 'initialize') result = { userAgent: 'codex-cli/0.169.0 fixture' };
      if (method === 'thread/goal/get') return send({ id, result: { goal: goal ?? null } });
      if (method === 'thread/goal/clear') { goal = null; return send({ id, result: { cleared: true } }); }
      if (method === 'thread/goal/set') {
        if (params.origin !== 'user') throw Error('Expected native goal control');
        goal = { threadId: params.threadId, objective: params.objective ?? goal?.objective, status: params.status ?? goal?.status,
          tokenBudget: null, timeUsedSeconds: 1, tokensUsed: 0 };
        send({ id, result: { goal } });
        goalUpdated();
        if (params.status === 'active' && params.objective) {
          const first = nativeTurn(1);
          setTimeout(() => {
            first();
            const second = nativeTurn(2);
            second();
            goal = { ...goal, status: 'complete', tokensUsed: 100 };
            goalUpdated();
          }, 40);
        }
        return;
      }
      if (method === 'account/read') {
        const state = existsSync('account-state') ? readFileSync('account-state', 'utf8') : 'signed-in';
        if (state === 'routing-error') return send({ id, error: { code: -32603, message: 'workspace routing discovery timed out' } });
        result = { account: state === 'signed-out' ? null : { type: 'chatgpt' }, requiresOpenaiAuth: true };
      }
      if (method === 'model/list') result = { data: [{ id: 'fixture-codex', isDefault: true }] };
      if (method === 'skills/list') result = { data: [{ skills: [
        { name: 'sprite-review', description: 'Review sprites', path: join(params.cwds[0], 'sprite-review', 'SKILL.md'),
          enabled: true, scope: 'repo', interface: { displayName: 'Sprite review' } },
        { name: 'disabled', description: 'Disabled', path: join(params.cwds[0], 'disabled', 'SKILL.md'), enabled: false },
        { name: 'plugin-skill', description: 'Managed by a plugin', path: join(params.cwds[0], 'plugin-skill', 'SKILL.md'), enabled: true, pluginId: 'fixture' },
        ...(existsSync(installed)
          ? [{ name: 'pack-sprite', description: 'Sprite checklist', path: installed, scope: 'user', enabled: installedEnabled }] : []),
      ] }] };
      if (method === 'skills/config/write') {
        if (params.path !== installed) return send({ id, error: { code: -32602, message: 'Wrong skill path' } });
        installedEnabled = params.enabled;
        result = { effectiveEnabled: installedEnabled };
      }
      if (method === 'thread/start' || method === 'thread/resume') {
        writeFileSync('thread.json', JSON.stringify(params));
        result = { thread: { id: 'fixture-thread' }, approvalsReviewer: params.approvalsReviewer,
          sandbox: { type: params.sandbox === 'workspace-write' ? 'workspaceWrite' : 'readOnly' } };
      }
      if (method === 'turn/start') {
        writeFileSync('turn.json', JSON.stringify(params));
        result = { turn: { id: 'fixture-turn' } };
      }
      if (method === 'turn/steer') {
        if (params.expectedTurnId !== 'fixture-turn' || params.threadId !== 'fixture-thread' || !params.clientUserMessageId) {
          return send({ id, error: { code: -32602, message: 'Steering must address the active turn' } });
        }
        send({ id, result: { turnId: 'fixture-turn' } });
        return finish(params.input[0].text);
      }
      send({ id, result });
      if (method === 'turn/start' && params.approvalPolicy === 'on-request') {
        send({ id: 'approve', method: 'item/commandExecution/requestApproval', params: {
          threadId: 'fixture-thread', turnId: 'fixture-turn', itemId: 'read', command: 'pwd', cwd: params.cwd, availableDecisions: ['accept', 'decline'],
        } });
      } else if (method === 'turn/start') {
        if (params.input[0].text === '等待引导') return;
        if (params.input[0].text === '委派检查') {
          const threadId = 'fixture-child', turnId = 'fixture-child-turn';
          send({ method: 'thread/started', params: { thread: { id: threadId, parentThreadId: 'fixture-thread', agentNickname: 'reviewer' } } });
          send({ method: 'turn/started', params: { threadId, turn: { id: turnId, status: 'inProgress' } } });
          send({ method: 'item/completed', params: { threadId, turnId, item: { id: 'reply', type: 'agentMessage', text: '子代理回复。' } } });
          send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } });
          return send({ id: 'question', method: 'item/tool/requestUserInput', params: { threadId: 'fixture-thread', turnId: 'fixture-turn',
            questions: [{ id: 'scope', header: '检查范围', question: '检查哪个目录？', options: [{ label: '素材库', description: '检查素材' }] }] } });
        }
        if (params.input[0].text === '检查工作记录') {
          const current = { threadId: 'fixture-thread', turnId: 'fixture-turn' };
          const item = (method, item) => send({ method, params: { ...current, item } });
          item('item/started', { id: 'note', type: 'agentMessage', text: '' });
          send({ method: 'item/agentMessage/delta', params: { ...current, itemId: 'note', delta: '先检查现有素材。' } });
          item('item/completed', { id: 'note', type: 'agentMessage', phase: 'commentary', text: '先检查现有素材。' });
          item('item/started', { id: 'thought', type: 'reasoning' });
          send({ method: 'item/reasoning/textDelta', params: { ...current, itemId: 'thought', delta: 'private fixture reasoning' } });
          send({ method: 'item/agentMessage/delta', params: { ...current, itemId: 'legacy-note', delta: '开始验证。' } });
          item('item/started', { id: 'shell', type: 'commandExecution', command: 'pwd', status: 'inProgress' });
          item('item/completed', { id: 'shell', type: 'commandExecution', command: 'pwd', status: 'completed' });
          item('item/completed', { id: 'answer', type: 'agentMessage', phase: 'final_answer', text: '素材已检查。' });
          return send({ method: 'turn/completed', params: { ...current, turn: { id: 'fixture-turn', status: 'completed' } } });
        }
        if (params.collaborationMode?.mode === 'plan') {
          send({ method: 'item/completed', params: { threadId: 'fixture-thread', turnId: 'fixture-turn',
            item: { id: 'fixture-plan', type: 'plan', text: '## Verify references' } } });
        }
        if (params.input[0].text.startsWith('生成三张候选图')) {
          for (const index of [1, 2, 2, 3]) {
            send({ method: 'item/completed', params: { threadId: 'fixture-thread', turnId: 'fixture-turn', item: {
              id: 'image-' + index, type: 'imageGeneration', status: 'completed', result: Buffer.from('image ' + index).toString('base64'),
            } } });
          }
          if (params.input[0].text.endsWith('并读回')) return send({ id: 'read-images', method: 'item/tool/call', params: {
            threadId: 'fixture-thread', turnId: 'fixture-turn', callId: 'list-now', tool: 'gamesparker_list_generated_outputs', arguments: {},
          } });
        }
        finish('远程 Codex 已回复。');
      }
    });
  `);
  await writeFile(dsh, `
    const assert = require('node:assert/strict');
    const { createInterface } = require('node:readline');
    const send = value => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\\n');
    const sessionId = 'fixture-dsh';
    assert.deepEqual(process.argv.slice(2), ['--profile', 'acp']);
    createInterface({ input: process.stdin }).on('line', line => {
      const { id, method } = JSON.parse(line);
      if (method === 'initialize') send({ id, result: { protocolVersion: 1 } });
      if (method === 'session/new') send({ id, result: { sessionId, models: {
        currentModelId: 'deepseek-v4-flash', availableModels: [{ modelId: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash' }],
      } } });
      if (method === 'session/prompt') {
        if (process.env.DEEPSEEK_API_KEY !== 'fixture-dsh-key') {
          send({ id, error: { code: -32603, message: 'Internal error: no API key for provider route "deepseek-official"' } });
          return;
        }
        send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'DeepSeek reply' },
        } } });
        send({ id, result: { stopReason: 'end_turn' } });
      }
    });
  `);

  const requests: { path?: string; authorization?: string; body: { model: string; max_tokens?: number; reasoning_effort?: string; messages: { role: string; content: unknown }[] } }[] = [];
  let streamGate: Promise<void> | undefined;
  const model = createServer(async (request, response) => {
    if (request.url?.startsWith('/v1/sound-generation')) {
      assert.equal(request.headers['xi-api-key'], 'remote-audio-key');
      response.setHeader('content-type', 'audio/mpeg'); response.end('audio-fixture'); return;
    }
    if (request.url?.endsWith('/health')) { response.end(JSON.stringify({ model: 'host-image', revision: 'fixture', device: 'cuda', modes: ['generate'] })); return; }
    if (request.url?.endsWith('/models')) { response.end(JSON.stringify({ data: [{ id: 'fixture-pi' }] })); return; }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString()) as typeof requests[number]['body'] & { input?: unknown[]; seed?: number };
    if (request.url === '/v1/embeddings') {
      assert.equal(body.model, 'host-embedding');
      response.end(JSON.stringify({ data: body.input!.map((_, index) => ({ index, embedding: [0.6, 0.8] })) })); return;
    }
    if (request.url === '/v1/image') {
      response.end(JSON.stringify({ model: 'host-image', revision: 'fixture', image: 'cG5n', seed: body.seed })); return;
    }
    if (body.model === 'host-vision') {
      assert.equal(request.headers.authorization, 'Bearer host-vision-key');
      response.end(JSON.stringify({ choices: [{ message: { content: '{"matches":[2]}' } }] })); return;
    }
    requests.push({ path: request.url, authorization: request.headers.authorization, body });
    const tool = !body.messages.some(item => item.role === 'tool');
    const delta = tool ? { role: 'assistant', content: '先搜索素材。', tool_calls: [{ index: 0, id: 'fixture-call', type: 'function',
      function: { name: 'find_assets', arguments: '{"query":"sprite"}' } }] } : { role: 'assistant', content: '远程 Pi 已回复。' };
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    function writeChunk(content: object, finishReason: 'tool_calls' | 'stop' | null) {
      response.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture-pi',
        choices: [{ index: 0, delta: content, finish_reason: finishReason }] })}\n\n`);
    }
    if (!tool && streamGate) {
      writeChunk({ role: 'assistant', content: '远程 Pi ' }, null);
      await streamGate;
      writeChunk({ content: '已回复。' }, null);
    } else writeChunk(delta, null);
    writeChunk({}, tool ? 'tool_calls' : 'stop');
    response.end('data: [DONE]\n\n');
  }).listen(0, '127.0.0.1');
  await once(model, 'listening');
  const address = model.address();
  assert(address && typeof address === 'object');
  const url = `http://127.0.0.1:${address.port}/v1`;
  const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GAMESPARKER_')));
  const env: NodeJS.ProcessEnv = { ...cleanEnv, HOME: directory, USERPROFILE: directory,
    DATABASE_URL: 'postgres://unused.invalid/unused', GAMESPARKER_DATA_DIR: directory,
    GAMESPARKER_PI_URL: url, GAMESPARKER_PI_MODEL: 'fixture-pi', GAMESPARKER_CODEX_BIN: process.execPath, GAMESPARKER_CODEX_IMAGE: 'true', GAMESPARKER_LOCAL_ONLY: 'false',
    GAMESPARKER_DSH_BIN: dsh, GAMESPARKER_DSH_PROFILE: 'acp' };
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server/remote-agent-worker.ts', import.meta.url))], {
    env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  });
  const exited = once(child, 'exit');
  t.after(async () => {
    child.stdin.end();
    const stop = setTimeout(() => child.kill(), 2000);
    await exited;
    clearTimeout(stop);
    model.closeAllConnections(); model.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  child.stdin.on('error', () => {});
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += String(chunk); });
  const frames: Frame[] = [];
  const steerReady = Promise.withResolvers<void>();
  const pausedApproval = Promise.withResolvers<string>();
  const draftReceived = Promise.withResolvers<void>();
  const responses = new Map<string | number, ReturnType<typeof Promise.withResolvers<Frame>>>();
  const send = (frame: object) => child.stdin.write(JSON.stringify(frame) + '\n');
  createInterface({ input: child.stdout }).on('line', line => {
    const frame = JSON.parse(line) as Frame;
    frames.push(frame);
    if (frame.requestId === 'steer-turn' && frame.event === 'steerReady' && frame.value === true) steerReady.resolve();
    if (frame.requestId === 'pi-stream' && frame.event === 'streamText' && (frame.value as { delta: string }).delta === '远程 Pi ') draftReceived.resolve();
    if (frame.requestId === 'paused-turn' && frame.call === 'approval' && frame.callId) {
      pausedApproval.resolve(frame.callId);
      return;
    }
    if (frame.callId) send({ callId: frame.callId, result: frame.call === 'approval' ? true : frame.call === 'tool' ? { value: { matched: true } }
      : frame.call === 'input' ? { scope: { answers: ['素材库'] } } : null });
    if (frame.id !== undefined) responses.get(frame.id)?.resolve(frame);
  });
  async function ask<T>(id: string | number, method: string, params: object): Promise<T> {
    const reply = Promise.withResolvers<Frame>();
    responses.set(id, reply);
    const deadline = setTimeout(() => reply.reject(new Error('No remote worker reply for ' + method + '. ' + stderr)), 12_000);
    try {
      send({ id, method, params });
      const frame = await reply.promise;
      assert(!frame.error, JSON.stringify(frame.error));
      return frame.result as T;
    } finally { clearTimeout(deadline); responses.delete(id); }
  }

  const key = 'fixture-only-key';
  const settings = await ask<{ pi: { model: string; hasKey: boolean } }>(1, 'settings', { verb: 'PUT', path: '/pi',
    body: { url, model: 'fixture-pi', context: 8192, api: 'openai-completions', key } });
  assert.deepEqual([settings.pi.model, settings.pi.hasKey], ['fixture-pi', true]);
  assert(!JSON.stringify(settings).includes(key));
  assert.equal(JSON.parse(await readFile(join(directory, 'agent-connections.json'), 'utf8')).pi.key, key);
  const accountState = join(codexDirectory, 'account-state');
  await writeFile(accountState, 'signed-out');
  const signedOut = await ask<RemoteAgentDescription>('signed-out', 'describe', {});
  assert.equal(signedOut.codex.available, false);
  assert.equal(signedOut.codex.requiresLogin, true);

  await writeFile(accountState, 'routing-error');
  const status = await ask<RemoteAgentDescription>('describe', 'describe', {});
  assert(status.pi?.available);
  assert.equal(status.codex.available, true);
  assert.equal(status.codex.model, 'fixture-codex');

  const conversationId = randomUUID();
  const turn = { conversationId, instructions: '仅检查项目素材。', text: '查询这个 sprite。', resumeText: '继续项目。', images: [],
    tools: [{ name: 'find_assets', label: '搜索项目', description: 'Inspect named assets.',
      schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } }] };
  const pi = await ask<{ model: string; transcript: string }>('pi-turn', 'turn', { ...turn, runner: 'pi', requestedConnection: status.pi.revision, reportWork: true });
  assert.equal(pi.model, 'fixture-pi');
  assert.match(pi.transcript, /远程 Pi 已回复/);
  assert.equal(requests[0].authorization, 'Bearer ' + key);
  assert.equal(requests[0].body.model, 'fixture-pi');
  assert.deepEqual(frames.filter(frame => frame.requestId === 'pi-turn' && frame.call).map(frame => frame.call), ['tool', 'validation', 'candidate']);
  assert(frames.some(frame => frame.requestId === 'pi-turn' && frame.name === 'find_assets' && (frame.value as { query: string }).query === 'sprite'));
  assert(frames.some(frame => frame.requestId === 'pi-turn' && frame.event === 'text' && String(frame.value).includes('远程 Pi 已回复')));
  assert.deepEqual(frames.filter(frame => frame.requestId === 'pi-turn' && frame.event === 'commentary').map(frame => frame.value), ['先搜索素材。']);
  assert(!frames.some(frame => frame.requestId === 'pi-turn' && frame.event === 'streamText'));

  const completeReply = Promise.withResolvers<void>();
  streamGate = completeReply.promise;
  const streaming = ask('pi-stream', 'turn', { ...turn, runner: 'pi', requestedConnection: status.pi.revision, reportWork: true, streamText: true });
  try {
    await Promise.race([draftReceived.promise, streaming.then(() => { throw new Error('Reply ended before its first text chunk arrived'); })]);
  } finally {
    completeReply.resolve();
    streamGate = undefined;
  }
  await streaming;
  assert.deepEqual(frames.filter(frame => frame.requestId === 'pi-stream' && frame.event === 'streamText').map(frame => frame.value), [
    { delta: '先搜索素材。' }, { phase: 'commentary', delta: '先搜索素材。' },
    { delta: '远程 Pi ' }, { delta: '已回复。' }, { phase: 'answer', delta: '远程 Pi 已回复。' },
  ]);

  const codex = await ask<{ model: string; checkpoint: object }>(4, 'turn', { ...turn, runner: 'codex', requestedModel: 'fixture-codex' });
  assert.equal(codex.model, 'fixture-codex');
  assert.deepEqual(codex.checkpoint, { runtime: 'codex', threadId: 'fixture-thread', turnId: 'fixture-turn' });
  assert(!frames.some(frame => frame.requestId === 4 && frame.event === 'activity'));
  await ask('turn-activity', 'turn', { ...turn, runner: 'codex', requestedModel: 'fixture-codex', reportActivity: true });
  assert(frames.some(frame => frame.requestId === 'turn-activity' && frame.event === 'activity' && frame.value === true));
  assert(frames.some(frame => frame.requestId === 4 && frame.event === 'thread' && frame.value === 'fixture-thread'));
  assert(frames.some(frame => frame.requestId === 4 && frame.event === 'text' && frame.value === '远程 Codex 已回复。'));
  const thread = JSON.parse(await readFile(join(codexDirectory, 'thread.json'), 'utf8'));
  assert.equal(thread.cwd, join(codexDirectory, conversationId));
  assert.equal(thread.sandbox, 'read-only');

  await ask('subagents', 'turn', { ...turn, runner: 'codex', requestedModel: 'fixture-codex', text: '委派检查',
    reportSubagents: true, requestUserInput: true });
  const delegated = frames.filter(frame => frame.requestId === 'subagents');
  assert(delegated.some(frame => frame.call === 'input' && (frame.value as { questions: { id: string }[] }).questions[0].id === 'scope'));
  assert(delegated.some(frame => frame.event === 'text' && frame.value === '素材库'));
  const childSnapshot = delegated.findLast(frame => frame.event === 'subagent')?.value;
  assert.deepEqual(childSnapshot, { id: 'fixture-child', status: 'completed', name: 'reviewer',
    entries: [{ id: 'reply', kind: 'message', text: '子代理回复。' }] });
  const delegatedThread = JSON.parse(await readFile(join(codexDirectory, 'thread.json'), 'utf8'));
  assert.equal(delegatedThread.config['features.multi_agent'], true);
  assert.equal(delegatedThread.config['features.default_mode_request_user_input'], true);

  const work = { ...turn, text: '检查工作记录', runner: 'codex', requestedModel: 'fixture-codex' };
  await ask('codex-work', 'turn', { ...work, reportWork: true });
  const updates = frames.filter(frame => frame.requestId === 'codex-work');
  assert.deepEqual(updates.filter(frame => frame.event === 'commentary' || frame.event === 'thinking' || frame.event === 'text')
    .map(frame => [frame.event, frame.value]), [
    ['commentary', '先检查现有素材。'], ['thinking', true], ['commentary', '开始验证。'], ['text', '素材已检查。'],
  ]);
  assert(updates.some(frame => frame.event === 'tool' && (frame.value as { detail?: string }).detail === 'pwd'));
  assert(!JSON.stringify(updates).includes('private fixture reasoning'));
  await ask('legacy-work', 'turn', work);
  const legacy = frames.filter(frame => frame.requestId === 'legacy-work');
  assert(!legacy.some(frame => frame.event === 'commentary' || frame.event === 'thinking'));
  assert.equal(legacy.filter(frame => frame.event === 'text').map(frame => frame.value).join(''), '先检查现有素材。开始验证。素材已检查。');

  assert.equal(status.codex.goals, true);
  const native = await ask<{ checkpoint: { turnId: string } }>('native-goal', 'turn', {
    ...work, goalAction: 'set', userText: '核对两个原生轮次', reportWork: true,
  });
  assert.equal(native.checkpoint.turnId, 'native-2');
  const goalFrames = frames.filter(frame => frame.requestId === 'native-goal');
  assert.equal(goalFrames.filter(frame => frame.event === 'text').map(frame => frame.value).join(''), '原生轮次 1\n\n原生轮次 2');
  assert(goalFrames.some(frame => frame.event === 'goal' && (frame.value as { status: string }).status === 'complete'));
  const cleared = await ask('clear-native-goal', 'goal', { conversationId, threadId: 'fixture-thread', change: { action: 'clear' } });
  assert.equal(cleared, null);

  const multiImage = { ...turn, text: '生成三张候选图', runner: 'codex', requestedModel: 'fixture-codex' };
  const streamedImages = await ask<{ image?: object }>('codex-images', 'turn', { ...multiImage, streamImages: true });
  assert.equal(streamedImages.image, undefined);
  const images = frames.filter(frame => frame.requestId === 'codex-images' && frame.call === 'image')
    .map(frame => frame.value as { providerRef: string; bytes: string });
  assert.deepEqual(images.map(image => image.providerRef), ['image-1', 'image-2', 'image-3']);
  assert.deepEqual(images.map(image => Buffer.from(image.bytes, 'base64').toString()), ['image 1', 'image 2', 'image 3']);
  await ask('images-before-finish', 'turn', { ...multiImage, text: '生成三张候选图并读回', streamImages: true, tools: [{
    name: 'list_generated_outputs', label: '查看会话生成结果', description: 'List outputs.', schema: { type: 'object', properties: {} },
  }] });
  assert.deepEqual(frames.filter(frame => frame.requestId === 'images-before-finish' && frame.call)
    .map(frame => frame.call), ['image', 'image', 'image', 'tool']);
  const legacyImage = await ask<{ image: { providerRef: string } }>('codex-image-legacy', 'turn', multiImage);
  assert.equal(legacyImage.image.providerRef, 'image-3');

  const projectDirectory = await realpath(directory);
  await ask('codex-approval', 'turn', { ...turn, runner: 'codex', requestedModel: 'fixture-codex', permissionMode: 'default', projectDirectory });
  assert(frames.some(frame => frame.requestId === 'codex-approval' && frame.event === 'text' && frame.value === 'accept'));
  assert.deepEqual(frames.find(frame => frame.requestId === 'codex-approval' && frame.call === 'approval')?.value,
    { title: '运行命令', detail: 'pwd', cwd: projectDirectory });
  const otherConversation = randomUUID();
  const waiting = ask('paused-turn', 'turn', { ...turn, runner: 'codex', requestedModel: 'fixture-codex',
    permissionMode: 'default', projectDirectory });
  await Promise.all([waiting, pausedApproval.promise.then(async callId => {
    try {
      await assert.rejects(ask('duplicate-turn', 'turn', { ...turn, runner: 'codex' }), /该会话已在执行/);
      const running = ask('steer-turn', 'turn', { ...turn, conversationId: otherConversation,
        runner: 'codex', requestedModel: 'fixture-codex', text: '等待引导' });
      await Promise.all([running, steerReady.promise.then(async () => {
        await assert.rejects(ask('steer-wrong-turn', 'steer', { conversationId: randomUUID(), id: randomUUID(), prompt: 'Other session' }), /当前轮次/);
        await ask('steer-message', 'steer', { conversationId: otherConversation,
          id: randomUUID(), prompt: '正在运行的轮次接收了引导。' });
      })]);
    } finally { send({ callId, result: true }); }
  })]);
  assert(frames.some(frame => frame.requestId === 'steer-turn' && frame.event === 'text' && frame.value === '正在运行的轮次接收了引导。'));
  assert(frames.some(frame => frame.requestId === 'paused-turn' && frame.event === 'text' && frame.value === 'accept'));
  await assert.rejects(ask('steer-ended-turn', 'steer', { conversationId: otherConversation, id: randomUUID(), prompt: 'After completion' }), /当前轮次/);

  const skills = await ask<AgentSkill[]>('codex-skills', 'skills', { projectDirectory });
  assert.equal(skills.length, 1);
  assert.deepEqual(skills[0], { id: skills[0].id, name: 'Sprite review', command: 'sprite-review', description: 'Review sprites' });
  await ask('codex-plan', 'turn', { ...turn, runner: 'codex', requestedModel: 'fixture-codex',
    planMode: true, skillId: skills[0].id, projectDirectory });
  const planThread = JSON.parse(await readFile(join(codexDirectory, 'thread.json'), 'utf8'));
  assert.equal(planThread.cwd, projectDirectory);
  assert.equal(planThread.sandbox, 'read-only');
  assert.equal(planThread.approvalPolicy, 'never');
  assert.equal(planThread.config['features.image_generation'], false);
  const planTurn = JSON.parse(await readFile(join(codexDirectory, 'turn.json'), 'utf8'));
  assert.equal(planTurn.collaborationMode.mode, 'plan');
  assert.equal(planTurn.collaborationMode.settings.developer_instructions, turn.instructions);
  assert.deepEqual(planTurn.input[1], { type: 'skill', name: 'sprite-review', path: join(projectDirectory, 'sprite-review', 'SKILL.md') });
  assert(frames.some(frame => frame.requestId === 'codex-plan' && frame.event === 'text' && String(frame.value).includes('Verify references')));
  await assert.rejects(ask('unknown-skill', 'turn', { ...turn, runner: 'codex', requestedModel: 'fixture-codex',
    planMode: true, skillId: '0'.repeat(64), projectDirectory }), /所选技能已停用或移除/);

  const skillFiles = [
    { path: 'SKILL.md', data: Buffer.from('---\nname: pack-sprite\ndescription: Sprite checklist\n---\nCheck sprite dimensions.\n').toString('base64') },
    { path: 'references/checklist.txt', data: Buffer.from('Check 16px and 32px.').toString('base64') },
  ];
  const changeSkills = (id: string, verb: string, body?: object) => ask<HostAgentSkill[]>(id, 'settings', { verb, path: '/skills', body });
  await assert.rejects(changeSkills('skill-invalid', 'POST', { files: [...skillFiles, { path: '../outside.txt', data: 'YQ==' }] }), /技能文件路径无效/);
  const installedSkill = (await changeSkills('skill-install', 'POST', { files: skillFiles })).find(item => item.command === 'pack-sprite');
  assert(installedSkill?.removable && installedSkill.enabled);
  assert.equal(await readFile(join(directory, '.agents', 'skills', 'pack-sprite', 'references', 'checklist.txt'), 'utf8'), 'Check 16px and 32px.');
  await assert.rejects(changeSkills('skill-conflict', 'POST', { files: skillFiles }), /已有同名技能/);
  await changeSkills('skill-disable', 'PUT', { id: installedSkill.id, enabled: false });
  assert.equal((await ask<AgentSkill[]>('skills-disabled', 'skills', { projectDirectory })).some(item => item.id === installedSkill.id), false);
  await changeSkills('skill-enable', 'PUT', { id: installedSkill.id, enabled: true });
  assert.equal((await ask<AgentSkill[]>('skills-enabled', 'skills', { projectDirectory })).some(item => item.id === installedSkill.id), true);
  assert.equal((await changeSkills('skill-uninstall', 'DELETE', { id: installedSkill.id })).some(item => item.id === installedSkill.id), false);

  const dshPath = '/acp/deepseek-harness';
  const checkDsh = (id: string) => ask<{ available: boolean; detail: string }>(id, 'settings', {
    verb: 'POST', path: '/acp/check', body: { runner: 'deepseek-harness' },
  });
  assert.match((await checkDsh('dsh-missing-key')).detail, /缺少 DeepSeek API 密钥/);
  assert.deepEqual(await ask('dsh-key', 'settings', { verb: 'PUT', path: dshPath, body: { key: 'fixture-dsh-key' } }), { hasKey: true });
  assert.deepEqual(await ask('dsh-status', 'settings', { verb: 'GET', path: dshPath }), { hasKey: true });
  assert.equal((await checkDsh('dsh-connected')).available, true);
  await ask('dsh-enable', 'settings', { verb: 'PUT', path: '/providers', body: { runner: 'deepseek-harness', enabled: true } });
  await ask('dsh-turn', 'turn', { ...turn, runner: 'deepseek-harness', permissionMode: 'default', projectDirectory });
  assert(frames.some(frame => frame.requestId === 'dsh-turn' && frame.event === 'text' && frame.value === 'DeepSeek reply'));
  assert.deepEqual(await ask('dsh-remove-key', 'settings', { verb: 'DELETE', path: dshPath }), { hasKey: false });

  const providerState = await ask<{ enabled: { pi: boolean } }>('disable', 'settings', {
    verb: 'PUT', path: '/providers', body: { runner: 'pi', enabled: false } });
  assert.equal(providerState.enabled.pi, false);
  await assert.rejects(ask('disabled-turn', 'turn', { ...turn, runner: 'pi' }), /模型已停用或移除/);
  await ask('enable', 'settings', { verb: 'PUT', path: '/providers', body: { runner: 'pi', enabled: true } });

  await ask('semantic-settings', 'settings', { verb: 'PUT', path: '/semantic', body: { url, model: 'host-embedding' } });
  const embedding = await ask('embed', 'model', { op: 'embed', model: JSON.stringify([url, 'host-embedding', undefined]), inputs: ['水'] });
  assert.deepEqual(embedding, [[0.6, 0.8]]);
  const vision = await ask('vision-settings', 'settings', { verb: 'PUT', path: '/media-models/vision',
    body: { url, model: 'host-vision', key: 'host-vision-key' } });
  assert(!JSON.stringify(vision).includes('host-vision-key'));
  assert.deepEqual(await ask('tag', 'model', { op: 'tag', image: 'cG5n', labels: ['地形', '角色'] }), [1]);
  await ask('image-settings', 'settings', { verb: 'PUT', path: '/media-models/image', body: { url, codex: false } });
  const services = await ask<{ vision: { model: string; hasKey: boolean }; image: { url: string }; semantic: { model: string } }>(
    'service-list', 'settings', { verb: 'GET', path: '/services' });
  assert.deepEqual([services.vision.model, services.vision.hasKey, services.image.url, services.semantic.model],
    ['host-vision', true, url, 'host-embedding']);
  assert(!JSON.stringify(services).includes('host-vision-key'));
  const generation = await ask<MediaCatalog>('configure-audio', 'settings', { verb: 'PUT', path: '/generation/providers/elevenlabs',
    body: { url, enabled: true, models: { sound: 'test-sound' }, key: 'remote-audio-key', voice: '' } });
  assert.equal(generation.providers.elevenlabs?.hasKey, true);
  assert(!JSON.stringify(generation).includes('remote-audio-key'));
  const jobId = randomUUID();
  const submit = { verb: 'POST', path: '/media-jobs', body: { id: jobId, use: 'sound', prompt: 'fixture' } };
  await ask('audio-test', 'settings', submit);
  let job = await ask<MediaJob>('audio-test-retry', 'settings', submit);
  for (let i = 0; i < 100 && job.state === 'running'; i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
    job = await ask<MediaJob>('audio-result-' + i, 'settings', { verb: 'GET', path: '/media-jobs/' + jobId });
  }
  assert.equal(job.state, 'done', job.message);
  const chunk = await ask<{ data: string }>('audio-download', 'settings', { verb: 'GET', path: '/media-jobs/' + jobId + '/0' });
  assert.equal(Buffer.from(chunk.data, 'base64').toString(), 'audio-fixture');
  const image = await ask<{ model: string; bytes: string }>('image', 'model', { op: 'image', mode: 'generate',
    backend: 'local', prompt: 'a game icon', reference: null });
  assert.equal(image.model, 'host-image');
  assert.equal(image.bytes, 'cG5n');

  const savedPath = join(directory, 'agent-connections.json');
  const saved = JSON.parse(await readFile(savedPath, 'utf8'));
  saved.builtin.providers.find((p: { id: string }) => p.id === 'pi').models[0].model = 'updated-directly-on-host';
  await writeFile(savedPath, JSON.stringify(saved));
  assert.equal((await ask<typeof settings>(5, 'settings', { verb: 'GET', path: '' })).pi.model, 'updated-directly-on-host');

  const original = await ask<BuiltinCatalog>('catalog', 'settings', { verb: 'GET', path: '/builtin' });
  const template = original.providers.find(provider => provider.id === 'pi')!.models[0];
  const second = { id: 'second-provider', name: 'Second endpoint', url: url.replace('/v1', '/other/v1'), enabled: true,
    key: 'second-fixture-key', models: [{ ...template, id: 'second-model', model: 'fixture-pi', name: 'Same ID on second endpoint',
      input: ['text'], maxTokens: 600, levels: [{ level: 'high', value: 'deep' }] }] };
  const updated = await ask<BuiltinCatalog>('save-catalog', 'settings', { verb: 'PUT', path: '/builtin',
    body: { ...original, providers: [...original.providers, second] } });
  assert(!JSON.stringify(updated).includes(second.key));
  const available = await ask<RemoteAgentDescription>('probe-catalog', 'describe', {});
  const choice = available.builtinModels?.find(item => item.id === 'second-model');
  assert(choice?.available);
  assert.deepEqual(choice.levels, ['high']);
  const secondTurn = { ...turn, runner: 'pi', builtinModel: choice.id, builtinLevel: 'high', requestedConnection: choice.revision };
  const start = requests.length;
  await ask('second-turn', 'turn', secondTurn);
  const calls = requests.slice(start);
  assert(calls.length > 0);
  assert(calls.every(call => call.path === '/other/v1/chat/completions' && call.authorization === 'Bearer ' + second.key
    && call.body.model === second.models[0].model && call.body.max_tokens === 600 && call.body.reasoning_effort === 'deep'));
  await assert.rejects(ask('text-only', 'turn', { ...secondTurn, images: [{ mimeType: 'image/png', data: 'cG5n' }] }), /仅支持文本/);
  await ask('remove-second', 'settings', { verb: 'PUT', path: '/builtin', body: { ...updated, providers: original.providers } });
  await assert.rejects(ask('removed', 'turn', secondTurn), /模型已停用或移除/);
  await rm(savedPath);
  assert.deepEqual(await ask<typeof settings>(6, 'settings', { verb: 'GET', path: '' }).then(result => [result.pi.model, result.pi.hasKey]),
    ['fixture-pi', false]);
});
