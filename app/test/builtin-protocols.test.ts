import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { ReasoningLevel } from '../shared/contracts.ts';
import { providerApis, type ProviderApi } from '../shared/builtin-models.ts';
import { AgentStage } from '../server/agent-stage.ts';
import { AgentSettings } from '../server/agent-settings.ts';
import { readConfig } from '../server/config.ts';
import type { ModelConfig } from '../server/config.ts';
import { listModels } from '../server/model.ts';
import { runPi } from '../server/pi.ts';

const usage = { input_tokens: 18, output_tokens: 1 };
const message = { id: 'msg_1', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK', annotations: [] }] };
function frames(api: ProviderApi, model: string) {
  const data = (value: object) => 'data: ' + JSON.stringify(value) + '\n\n';
  if (api === 'google-generative-ai') return data({ candidates: [{ content: { role: 'model', parts: [{ text: 'OK' }] }, finishReason: 'STOP' }] });
  if (api === 'openai-completions') return data({ id: 'completion', model, choices: [{ index: 0, delta: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n';
  const events = api === 'anthropic-messages' ? [
    { type: 'message_start', message: { id: 'msg_1', role: 'assistant', model, content: [], usage } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK' } },
    { type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage },
    { type: 'message_stop' },
  ] : [
    { type: 'response.created', response: { id: 'resp_1', model, status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: { ...message, content: [] } },
    { type: 'response.content_part.added', output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } },
    { type: 'response.output_text.delta', output_index: 0, content_index: 0, delta: 'OK' },
    { type: 'response.output_item.done', output_index: 0, item: message },
    { type: 'response.completed', response: { id: 'resp_1', model, status: 'completed', output: [message], usage: { ...usage, total_tokens: 19 } } },
  ];
  return events.map(event => 'event: ' + event.type + '\n' + data(event)).join('');
}

test('custom provider protocols discover models and send the chosen level using their native wire format', async t => {
  const root = await mkdtemp(join(tmpdir(), 'gs-wire-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let api: ProviderApi = 'openai-completions', status = 200, failures = 0;
  const calls: { path: string; headers: IncomingHttpHeaders; body: Record<string, any> }[] = [];
  const server = createServer(async (req, res) => {
    const path = req.url!, chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    if (req.method === 'GET') {
      calls.push({ path, headers: req.headers, body: {} });
      const google = path.startsWith('/proxy/v1beta');
      const second = path.includes('pageToken=two') || path.includes('after_id=a');
      res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(google
        ? { models: [{ name: second ? 'models/b' : 'models/a', supportedGenerationMethods: ['generateContent'] }], ...(!second && { nextPageToken: 'two' }) }
        : { data: [{ id: second ? 'b' : 'a' }], has_more: !second, last_id: second ? 'b' : 'a' }));
      return;
    }
    const body = JSON.parse(Buffer.concat(chunks).toString());
    calls.push({ path, headers: req.headers, body });
    if (failures > 0) { failures--; res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'fixture error' } })); return; }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.end(frames(api, body.model ?? 'gemini-3-flash'));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const addr = server.address(); assert(addr && typeof addr === 'object');
  const base = 'http://127.0.0.1:' + addr.port + '/proxy';
  async function prompt(config: ModelConfig, level?: ReasoningLevel, signal = AbortSignal.timeout(6000)) {
    let text = '';
    await runPi(config, new AgentStage(await mkdtemp(join(root, 'turn-')), []), 'Reply OK.', signal,
      { text: delta => { text += delta; }, tool() {} }, [], 'Test', null, undefined, level);
    assert.equal(text, 'OK');
  }
  const standard: ModelConfig = { url: base + '/v1', key: 'wire-test', model: 'fixture', context: 10000, maxTokens: 512,
    retry: { mode: 'normal', maxRetries: 0 }, levels: [{ level: 'max', value: 'xhigh' }, { level: 'off', value: null }] };
  for (const protocol of providerApis) {
    api = protocol;
    const google = api === 'google-generative-ai', anthropic = api === 'anthropic-messages';
    const config: ModelConfig = { ...standard, api, ...(google && { url: base + '/v1beta', model: 'gemini-3-flash', levels: [{ level: 'high', value: 'high' }] }) };
    const ids = await listModels(config);
    assert.deepEqual(ids, google || anthropic ? ['a', 'b'] : ['a']);
    const checkKey = (headers: IncomingHttpHeaders) => assert.equal(google ? headers['x-goog-api-key'] : anthropic ? headers['x-api-key'] : headers.authorization,
      google || anthropic ? 'wire-test' : 'Bearer wire-test');
    checkKey(calls.at(-1)!.headers);
    await prompt(config, google ? 'high' : 'max');
    const { path, headers, body } = calls.at(-1)!;
    checkKey(headers);
    if (api === 'openai-completions') { assert.equal(path, '/proxy/v1/chat/completions'); assert.equal(body.reasoning_effort, 'xhigh'); assert.equal(body.max_tokens, 512); }
    if (api === 'openai-responses') { assert.equal(path, '/proxy/v1/responses'); assert.equal(body.reasoning.effort, 'xhigh'); assert.equal(body.max_output_tokens, 512); }
    if (anthropic) { assert.match(path, /^\/proxy\/v1\/messages\b/); assert.equal(body.output_config.effort, 'xhigh'); assert.equal(body.thinking.type, 'adaptive'); }
    if (google) { assert.match(path, /^\/proxy\/v1beta\/models\/gemini-3-flash:streamGenerateContent/); assert.equal(body.generationConfig.thinkingConfig.thinkingLevel, 'HIGH'); }
    if (!google) {
      await prompt(config, 'off');
      const off = calls.at(-1)!.body;
      assert.equal(off.reasoning_effort, undefined); assert.equal(off.reasoning, undefined); assert.equal(off.output_config?.effort, undefined);
      if (anthropic) assert.equal(off.thinking?.type, 'disabled');
      else {
        await prompt({ ...config, levels: [{ level: 'off', value: 'none' }, { level: 'high', value: 'high' }] }, 'off');
        const explicit = calls.at(-1)!.body;
        assert.equal(api === 'openai-completions' ? explicit.reasoning_effort : explicit.reasoning?.effort, 'none');
      }
    }
    await prompt(config);
    const defaults = calls.at(-1)!.body;
    assert.equal(defaults.reasoning_effort, undefined); assert.equal(defaults.reasoning, undefined);
    assert.equal(defaults.thinking, undefined); assert.equal(defaults.generationConfig?.thinkingConfig, undefined);
  }
  api = 'openai-completions';
  await writeFile(join(root, 'agent-connections.json'), JSON.stringify({ builtin: { enabled: true, revision: 'old',
    providers: [{ id: 'gateway', name: 'Gateway', url: base + '/v1', enabled: true, models: [
      { id: 'existing', name: 'Qwen', model: 'qwen', context: 8192, protocol: 'vllm', effort: 'low' },
    ] }] } }));
  const settings = new AgentSettings(readConfig({ DATABASE_URL: 'postgresql://localhost/test', GAMESPARKER_DATA_DIR: root }));
  await settings.load();
  const migrated = settings.model('pi', 'existing');
  assert(migrated);
  await prompt(migrated);
  assert.equal(calls.at(-1)!.body.reasoning_effort, 'low');
  for (const { body } of calls) {
    assert(!('chat_template_kwargs' in body || 'thinking_token_budget' in body || 'enable_thinking' in body));
  }
  const transient: ModelConfig = { ...standard, retry: { mode: 'normal', maxRetries: 1, initialDelayMs: 5, maxDelayMs: 10, jitter: 0 } };
  status = 503; failures = 1;
  const start = calls.length;
  await prompt(transient);
  assert.equal(calls.length, start + 2);
  status = 401; failures = 2;
  await assert.rejects(prompt(transient), /401|fixture error/);
  assert.equal(failures, 1);
  await prompt({ ...transient, retry: { ...transient.retry!, mode: 'always' } });
  status = 503; failures = 20;
  await assert.rejects(prompt({ ...standard, retry: { mode: 'always', initialDelayMs: 2000 } }, undefined, AbortSignal.timeout(300)));
  assert.equal(failures, 19);
  const count = calls.length;
  await assert.rejects(prompt(standard, 'low'), /推理档位/);
  assert.equal(calls.length, count);
});
