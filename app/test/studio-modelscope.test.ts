import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import Fastify, { type InjectOptions } from 'fastify';
import type { AgentRun, Capabilities, Gallery, Project } from '../shared/contracts.ts';
import { createCompetitionApp } from '../server/competition.ts';
import { installStudioModelScope, readModelScopeOAuth } from '../server/studio-modelscope.ts';
import { installStudioSessions } from '../server/studio-session.ts';
import { AppError } from '../server/config.ts';

test('ModelScope gateway callback completes only in the initiating workspace cookie partition', async context => {
  const origin = 'https://studio-fixture.ms.show';
  const route = '/api/studio/modelscope';
  const app = Fastify();
  context.after(() => app.close());
  installStudioSessions(app, { secret: new Uint8Array(32).fill(7), origin });
  installStudioModelScope(app, { clientId: 'fixture-client', clientSecret: 'fixture-secret', origin }, request => {
    if (!request.studioSession) throw new AppError(401, 'Session required');
    return request.studioSession;
  });
  app.get('/api/bootstrap', () => ({ ok: true }));
  const host = new URL(origin).host;
  const headers = { host, origin, 'sec-fetch-site': 'same-origin' };
  const browser = async () => String((await app.inject({ url: '/api/bootstrap', headers })).headers['set-cookie']).split(';')[0];
  const owner = await browser();
  const other = await browser();
  const prepare = () => app.inject({ method: 'POST', url: route + '/prepare', headers: { ...headers, cookie: owner } });
  const prepared = (await prepare()).json();
  assert.deepEqual((await prepare()).json(), prepared);
  const checkStatus = () => app.inject({ url: route, headers: { ...headers, cookie: owner } });
  assert.deepEqual((await checkStatus()).json(), { status: 'disconnected' });
  const url = new URL(prepared.authorization);
  assert.equal(url.origin, 'https://www.modelscope.cn');
  assert.equal(url.searchParams.get('redirect_uri'), origin + '/auth/callback');
  assert.equal(url.searchParams.get('scope'), 'openid profile api-inference');
  const input = { state: url.searchParams.get('state'), code: 'fixture-code' };
  assert.equal(prepared.state, input.state);
  const open = (cookie: string) => app.inject({ method: 'POST', url: route + '/start', headers: { ...headers, cookie }, payload: { state: prepared.state } });
  assert.deepEqual((await open(other)).json(), { status: 'disconnected' });
  assert.deepEqual((await checkStatus()).json(), { status: 'disconnected' });
  assert.deepEqual((await open(owner)).json(), { status: 'authorizing' });
  assert.deepEqual((await prepare()).json(), prepared);
  const callback = await app.inject({ url: '/auth/callback?' + new URLSearchParams({ state: input.state!, code: input.code }),
    headers: { host, 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'iframe' } });
  assert.equal(callback.statusCode, 200);
  assert.match(callback.payload, /\/complete/);
  assert.doesNotMatch(callback.payload, /fixture-code/);
  let exchanges = 0;
  context.mock.method(globalThis, 'fetch', async (endpoint: string) => {
    if (endpoint.endsWith('/oauth/token')) {
      exchanges++;
      return Response.json({ access_token: 'fixture-token', expires_in: 900, scope: 'openid profile api-inference' });
    }
    return Response.json({ sub: 'fixture-subject', name: 'Fixture Player' });
  });
  const complete = (cookie: string) => app.inject({ method: 'POST', url: route + '/complete', headers: { ...headers, cookie }, payload: input });
  assert.deepEqual((await complete(other)).json(), { connected: false });
  assert.equal(exchanges, 0);
  assert.deepEqual((await complete(owner)).json(), { connected: true });
  assert.deepEqual((await complete(owner)).json(), { connected: false });
  assert.equal((await open(owner)).json().status, 'connected');
  assert.equal((await prepare()).json(), null);
  assert.equal(exchanges, 1);
});

test('Studio binds ModelScope OAuth to the initiating workspace and uses it for an Agent turn', async context => {
  const origin = 'https://studio.example.test';
  const auth = '/api/studio/modelscope';
  const settings = '/api/hosts/service/agent-settings/builtin';
  const capabilities = '/api/hosts/service/capabilities';
  const model = 'Qwen/Qwen3.8-27B';
  const accessToken = 'fixture-modelscope-access-token';
  const env = { OAUTH_CLIENT_ID: 'fixture-client', OAUTH_CLIENT_SECRET: 'fixture-client-secret', OAUTH_SCOPES: 'openid profile' };
  assert.equal(readModelScopeOAuth(origin, env), undefined);
  const modelScopeOAuth = readModelScopeOAuth(origin, { ...env, OAUTH_SCOPES: 'openid profile api-inference read-repos' });
  assert(modelScopeOAuth);
  const app = await createCompetitionApp({ dist: false, studio: { origin, modelScopeOAuth } });
  context.after(() => app.close());
  let exchanged = 0, runs = 0;
  let versionId: string | undefined;
  context.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    if (request.url === 'https://www.modelscope.cn/oauth/token') {
      exchanged++;
      const form = new URLSearchParams(await request.text());
      assert.equal(form.get('redirect_uri'), origin + '/auth/callback');
      assert.equal(form.get('client_secret'), env.OAUTH_CLIENT_SECRET);
      assert.equal(form.get('code'), 'fixture-code');
      return Response.json({ access_token: accessToken, expires_in: 3600, scope: 'openid profile api-inference' });
    }
    assert.equal(request.headers.get('Authorization'), 'Bearer ' + accessToken);
    if (request.url === 'https://www.modelscope.cn/oauth/userinfo') {
      return Response.json({ sub: 'fixture-subject', preferred_username: 'Fixture Player' });
    }
    if (request.url === 'https://api-inference.modelscope.cn/v1/models') {
      return Response.json({ data: [{ id: model }] });
    }
    if (request.url === 'https://api-inference.modelscope.cn/v1/chat/completions') {
      runs++;
      const body = await request.json();
      assert.equal(body.model, model);
      if (runs === 5) return Response.json({ error: { message: 'fixture-private-error' } }, { status: 401 });
      const frame = (delta: object, finish_reason: string | null) => 'data: ' + JSON.stringify({
        id: 'fixture-completion', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta, finish_reason }],
      }) + '\n\n';
      const last = body.messages.findLast((message: { role: string }) => message.role === 'tool');
      let name: string | undefined;
      let args: object = {};
      if (runs === 1) {
        name = 'create_candidate_file';
        args = { filename: 'oauth-smoke.md', text: '# Initial draft\n' };
      } else if (runs === 3) {
        assert(versionId);
        name = 'save_asset_edit';
        args = { versionId, text: '# Revised draft\n' };
      } else if (runs === 4) {
        const content = typeof last.content === 'string' ? last.content : last.content[0].text;
        assert.equal(JSON.parse(content).saved, true, content);
      }
      const delta = name ? { role: 'assistant', tool_calls: [{ index: 0, id: 'fixture-call-' + runs, type: 'function',
        function: { name, arguments: JSON.stringify(args) } }] } : { role: 'assistant', content: '已通过魔搭模型完成。' };
      return new Response(frame(delta, null) + frame({}, name ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } });
    }
    assert.fail('Unexpected upstream request to ' + new URL(request.url).origin);
  });
  const host = new URL(origin).host;
  function request(url: string, options: Omit<InjectOptions, 'url'> = {}, cookie?: string) {
    return app.inject({ ...options, url, headers: { host, origin, 'sec-fetch-site': 'same-origin', ...(cookie && { cookie }), ...options.headers } });
  }
  const owner = await request('/api/bootstrap');
  const visitorCookie = String(owner.headers['set-cookie']).split(';')[0];
  const otherCookie = String((await request('/api/bootstrap')).headers['set-cookie']).split(';')[0];
  const ownerRequest = (url: string, options?: Omit<InjectOptions, 'url'>) => request(url, options, visitorCookie);
  assert.equal((await request(auth + '/start', { method: 'POST' })).statusCode, 401);
  assert.equal((await ownerRequest(auth + '/start', { method: 'POST', headers: { origin: 'https://foreign.example' } })).statusCode, 403);
  assert.deepEqual((await ownerRequest(settings)).json().modelScope, { status: 'disconnected' });
  await ownerRequest(capabilities); // Warm the cache before granting access.

  async function begin() {
    const { path } = (await ownerRequest(auth + '/start', { method: 'POST' })).json();
    const popup = (site: string) => request(path, { headers: {
      'sec-fetch-site': site, 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document',
    } });
    assert.equal((await popup('cross-site')).statusCode, 403);
    const launch = await popup('same-origin');
    assert.equal(launch.statusCode, 302);
    const oauth = new URL(String(launch.headers.location));
    assert.equal(oauth.searchParams.get('scope'), 'openid profile api-inference');
    assert.equal(oauth.searchParams.get('redirect_uri'), origin + '/auth/callback');
    const cookies = String(launch.headers['set-cookie']);
    assert.match(cookies, /^__Host-gs-modelscope-proof=.*; Path=\/; HttpOnly; SameSite=Lax;.*; Secure$/);
    assert.equal((await popup('same-origin')).statusCode, 400);
    return { state: oauth.searchParams.get('state'), proof: cookies.split(';')[0] };
  }
  const callback = (state: string | null, input: string, cookie?: string) => app.inject({
    url: '/auth/callback?state=' + state + '&' + input, headers: { host, 'sec-fetch-site': 'cross-site', ...(cookie && { cookie }) },
  });
  const denied = await begin();
  await callback(denied.state, 'error=access_denied', denied.proof);
  assert.deepEqual((await ownerRequest(auth)).json(), { status: 'failed', reason: 'denied' });
  assert.equal(exchanged, 0);
  const { state, proof } = await begin();
  assert.equal((await callback(state, 'code=fixture-code')).headers.location, auth + '/result');
  assert.equal(exchanged, 0);
  assert.equal((await callback(state, 'code=fixture-code', proof)).headers.location, auth + '/result?connected=1');
  await callback(state, 'code=fixture-code', proof);
  assert.equal(exchanged, 1);
  const catalog = await ownerRequest(settings);
  assert.equal(catalog.json().modelScope.account, 'Fixture Player');
  assert(!catalog.payload.includes(accessToken));
  assert.deepEqual((await request(auth, undefined, otherCookie)).json(), { status: 'disconnected' });
  const choices = (await ownerRequest(capabilities)).json<Capabilities>().builtinModels;
  const choice = choices?.find(item => item.model === model);
  assert(choice?.available);
  assert.equal((await request(capabilities, undefined, otherCookie)).json<Capabilities>().builtinModels?.length, 0);

  const project = owner.json<{ projects: Project[] }>().projects[0];
  const base = '/api/projects/' + project.id;
  const conversations = base + '/conversations';
  const conversation = await ownerRequest(conversations, { method: 'POST', payload: { runner: 'pi' } });
  assert.equal(conversation.statusCode, 200, conversation.payload);
  const conversationPath = `${conversations}/${conversation.json().id}`;
  const change = { method: 'POST' as const, payload: { runner: 'pi', builtinModel: choice.id } };
  assert.equal((await request(conversationPath, change, otherCookie)).statusCode, 404);
  assert.equal((await ownerRequest(conversationPath, { ...change, headers: { origin: 'https://foreign.example' } })).statusCode, 403);
  const updated = await ownerRequest(conversationPath, change);
  assert.equal(updated.statusCode, 200, updated.payload);
  assert.equal(updated.json().builtinModel, choice.id);
  async function runTurn(prompt: string) {
    const id = randomUUID();
    const run = await ownerRequest(`${conversationPath}/runs`, { method: 'POST',
      payload: { id, prompt, references: [] } });
    assert.equal(run.statusCode, 202, run.payload);
    let result: AgentRun | undefined;
    for (let attempt = 0; attempt < 80; attempt++) {
      result = (await ownerRequest(base + '/runs/' + id)).json<AgentRun>();
      if (result.status !== 'queued' && result.status !== 'running') break;
      await delay(100);
    }
    assert(result && result.status !== 'queued' && result.status !== 'running', JSON.stringify(result));
    return result;
  }
  async function successfulTurn(prompt: string) {
    const result = await runTurn(prompt);
    assert.equal(result.status, 'succeeded', JSON.stringify(result));
    assert.equal(result.answer, '已通过魔搭模型完成。');
  }
  const report = async () => (await ownerRequest(base + '/gallery')).json<Gallery>().assets.find(item => item.latest.filename === 'oauth-smoke.md');
  await successfulTurn('创建 oauth-smoke.md。');
  const created = await report();
  assert(created);
  versionId = created.latest.id;
  await successfulTurn('修改 oauth-smoke.md。');
  assert.equal(runs, 4);
  const asset = await report();
  assert(asset);
  const file = await ownerRequest(`${base}/assets/${asset.id}/versions/${asset.latest.id}/file`);
  assert.equal(file.payload, '# Revised draft\n');
  const rejected = await runTurn('检查授权。');
  assert.equal(rejected.status, 'failed');
  assert.match(rejected.error ?? '', /HTTP 401/);
  assert(!JSON.stringify(rejected).includes('fixture-private-error'));
  assert.deepEqual((await ownerRequest(auth, { method: 'DELETE' })).json(), { status: 'disconnected' });
  assert.equal((await ownerRequest(capabilities)).json<Capabilities>().builtinModels?.length, 0);
});
