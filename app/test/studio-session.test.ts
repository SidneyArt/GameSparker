import assert from 'node:assert/strict';
import { test } from 'node:test';
import Fastify from 'fastify';
import { installStudioSessions } from '../server/studio-session.ts';

const secret = new Uint8Array(32).fill(7);

function createApp(origin?: string, maxAgeSeconds?: number) {
  const app = Fastify();
  installStudioSessions(app, { secret, origin, maxAgeSeconds });
  const identity = async (request: import('fastify').FastifyRequest) => ({ session: request.studioSession ?? null });
  app.get('/api/bootstrap', identity);
  app.get('/api/preview', identity);
  app.post('/api/projects', identity);
  return app;
}

test('only bootstrap creates an HTTP-only Studio browser session on loopback', async context => {
  const app = createApp();
  context.after(() => app.close());
  const headers = { host: '127.0.0.1:7860' };

  const preview = await app.inject({ url: '/api/preview', headers });
  assert.deepEqual(preview.json(), { session: null });
  assert.equal(preview.headers['set-cookie'], undefined);
  const head = await app.inject({ method: 'HEAD', url: '/api/bootstrap', headers });
  assert.equal(head.headers['set-cookie'], undefined);

  const bootstrap = await app.inject({ url: '/api/bootstrap', headers });
  const id = bootstrap.json().session;
  assert.match(id, /^[a-f0-9-]{36}$/);
  const cookie = String(bootstrap.headers['set-cookie']);
  assert.match(cookie, /^gs-studio-session=/);
  assert.match(cookie, /; Path=\/; HttpOnly; SameSite=Strict;/);
  assert.match(String(bootstrap.headers['cache-control']), /no-store/);
  assert.doesNotMatch(cookie, /Secure|Partitioned/);

  const session = cookie.split(';')[0];
  const next = await app.inject({ url: '/api/bootstrap', headers: { ...headers, cookie: session } });
  assert.deepEqual(next.json(), { session: id });
  assert.equal(next.headers['set-cookie'], undefined);
  const read = await app.inject({ url: '/api/preview', headers: { ...headers, cookie: session } });
  assert.deepEqual(read.json(), { session: id });
});

test('the explicitly configured HTTPS origin uses a partitioned session and rejects unsafe cross-origin requests', async context => {
  const origin = 'https://studio-review.ms.show';
  const host = 'studio-review.ms.show';
  const app = createApp(origin);
  context.after(() => app.close());

  const external = await app.inject({ url: '/api/bootstrap', headers: { host, origin: 'https://foreign.example', 'sec-fetch-site': 'cross-site' } });
  assert.equal(external.statusCode, 200);
  assert.deepEqual(external.json(), { session: null });
  assert.equal(external.headers['set-cookie'], undefined);
  const untrustedHost = await app.inject({ url: '/api/bootstrap', headers: { host: 'foreign.example' } });
  assert.equal(untrustedHost.headers['set-cookie'], undefined);

  const bootstrap = await app.inject({ url: '/api/bootstrap', headers: { host: '127.0.0.1:7860', 'sec-fetch-site': 'same-origin' } });
  const id = bootstrap.json().session;
  const cookie = String(bootstrap.headers['set-cookie']);
  assert.match(cookie, /^__Host-gs-studio-session=/);
  assert.match(cookie, /; Path=\/; HttpOnly; SameSite=None; Secure; Partitioned;/);
  assert.doesNotMatch(cookie, /; Domain=/);
  const session = cookie.split(';')[0];

  const write = async (headers: Record<string, string>) => app.inject({ method: 'POST', url: '/api/projects',
    headers: { host, cookie: session, ...headers } });
  const accepted = await write({ origin, 'sec-fetch-site': 'same-origin' });
  assert.deepEqual(accepted.json(), { session: id });
  const denied: Record<string, string>[] = [{}, { origin: 'null' }, { origin: 'https://foreign.example' },
    { origin, 'sec-fetch-site': 'cross-site' }, { origin, 'sec-fetch-site': 'same-site' }];
  for (const headers of denied) {
    assert.equal((await write(headers)).statusCode, 403);
  }
  const anonymousWrite = await app.inject({ method: 'POST', url: '/api/projects', headers: {
    host, origin, 'sec-fetch-site': 'same-origin', authorization: 'Bearer test-only', 'x-gamesparker-workspace-token': 'test-only',
  } });
  assert.deepEqual(anonymousWrite.json(), { session: null });
  assert.equal(anonymousWrite.headers['set-cookie'], undefined);

  const opaquePreview = await app.inject({ url: '/api/preview', headers: { host, origin: 'null', 'sec-fetch-site': 'cross-site' } });
  assert.equal(opaquePreview.statusCode, 200);
  assert.deepEqual(opaquePreview.json(), { session: null });
  const preview = await app.inject({ url: '/api/preview', headers: { host, cookie: session, 'sec-fetch-site': 'same-origin' } });
  assert.deepEqual(preview.json(), { session: id });
});

test('signed session IDs work across replicas of one origin and reject tampering, other origins and expiry', async context => {
  context.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-30T00:00:00Z') });
  const original = createApp('https://studio-one.ms.show', 60);
  const replica = createApp('https://studio-one.ms.show');
  const other = createApp('https://studio-two.ms.show');
  context.after(async () => { await Promise.all([original.close(), replica.close(), other.close()]); });
  const headers = { host: 'studio-one.ms.show' };
  const bootstrap = await original.inject({ url: '/api/bootstrap', headers });
  const cookie = String(bootstrap.headers['set-cookie']).split(';')[0];
  const id = bootstrap.json().session;
  const read = (session: string) => replica.inject({ url: '/api/preview', headers: { ...headers, cookie: session } });
  assert.deepEqual((await read(cookie)).json(), { session: id });
  assert.deepEqual((await read(cookie.slice(0, -1) + (cookie.endsWith('a') ? 'b' : 'a'))).json(), { session: null });
  assert.deepEqual((await read(cookie + '; ' + cookie)).json(), { session: null });
  const differentOrigin = await other.inject({ url: '/api/preview', headers: { host: 'studio-two.ms.show', cookie } });
  assert.deepEqual(differentOrigin.json(), { session: null });
  context.mock.timers.tick(61000);
  assert.deepEqual((await read(cookie)).json(), { session: null });
});
