const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const test = require('node:test');
const { accountSettings } = require('../account-settings.cjs');
const { createAccount } = require('../account.cjs');

const settings = { url: 'https://gs-test.supabase.co', key: 'sb_publishable_test' };
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = encode({ alg: 'HS256', typ: 'JWT' }) + '.' + encode({ sub: '123', exp: 2_000_000_000 }) + '.mock';

function fixture(t, provider, timeout) {
  const values = new Map();
  let link;
  const exchanges = [];
  const stateUpdates = [];
  const account = createAccount({
    settings, timeout,
    storage: { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) },
    publish: state => stateUpdates.push(state),
    openExternal: async url => { link = new URL(url); },
    fetch: async (target, init) => {
      const url = new URL(target);
      assert.equal(url.origin, settings.url);
      if (url.pathname.endsWith('/token')) {
        assert.equal(url.searchParams.get('grant_type'), 'pkce');
        const request = JSON.parse(init.body);
        exchanges.push(request);
        const challenge = createHash('sha256').update(request.code_verifier).digest('base64url');
        assert.equal(challenge, link.searchParams.get('code_challenge'));
        assert.equal(request.auth_code, provider + '-verified-code');
        return Response.json({ access_token: token, refresh_token: 'mock-refresh', expires_in: 7200, token_type: 'bearer',
          user: { id: '123', email: 'qa@example.test', user_metadata: { name: 'QA ' + provider }, app_metadata: { provider }, aud: 'authenticated' } });
      }
      if (url.pathname.endsWith('/logout')) {
        assert.equal(url.searchParams.get('scope'), 'local');
        return new Response(null, { status: 204 });
      }
      throw new Error('Unexpected auth endpoint: ' + url.pathname);
    },
  });
  t.after(() => account.close());
  return { account, stateUpdates, exchanges, link: () => link };
}

test('packaging accepts only HTTPS endpoints and public Supabase keys', () => {
  const env = { GAMESPARKER_SUPABASE_URL: settings.url, GAMESPARKER_SUPABASE_PUBLISHABLE_KEY: settings.key };
  assert.deepEqual(accountSettings(env), settings);
  assert.equal(accountSettings({}), null);
  assert.throws(() => accountSettings({ ...env, GAMESPARKER_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_test' }), /配置无效/);
  assert.throws(() => accountSettings({ ...env, GAMESPARKER_SUPABASE_URL: 'http://example.test' }), /配置无效/);
  assert.throws(() => accountSettings({ ...env, GAMESPARKER_SUPABASE_PUBLISHABLE_KEY: encode({}) + '.' + encode({ role: 'service_role' }) + '.fake' }), /配置无效/);
});

for (const provider of ['google', 'github']) {
  test(provider + ' desktop sign-in completes its real PKCE exchange, returns profile only, and signs out locally', async t => {
    const { account, link, stateUpdates, exchanges } = fixture(t, provider);
    assert.equal((await account.state()).profile, null);
    await account.start(provider);
    assert.equal(link().origin, settings.url);
    assert.equal(link().pathname, '/auth/v1/authorize');
    assert.equal(link().searchParams.get('provider'), provider);
    assert.equal(link().searchParams.get('code_challenge_method').toLowerCase(), 's256');
    const callback = new URL(link().searchParams.get('redirect_to'));
    assert.equal(callback.hostname, '127.0.0.1');
    assert.match(callback.pathname, /^\/auth\/callback\/[\w-]{30,}$/);
    const wrong = new URL('/unrelated', callback);
    assert.equal((await fetch(wrong)).status, 404);
    assert.equal((await fetch(callback)).status, 400);
    callback.searchParams.set('code', provider + '-verified-code');
    assert.equal((await fetch(callback)).status, 200);
    assert.equal(exchanges.length, 1);
    const state = await account.state();
    assert.deepEqual(state.profile, { name: 'QA ' + provider, email: 'qa@example.test' });
    assert.equal(state.provider, undefined);
    assert.ok(stateUpdates.some(item => item.exchanging));
    assert.ok(!JSON.stringify(stateUpdates).includes('mock-refresh'));
    await account.signOut();
    assert.equal((await account.state()).profile, null);
  });
}

test('cancellation and expiry release the loopback and allow a new attempt', async t => {
  const { account, link, exchanges } = fixture(t, 'google', 100);
  await account.start('google');
  const first = link().searchParams.get('redirect_to');
  account.cancel();
  assert.equal((await account.state()).provider, undefined);
  await assert.rejects(fetch(first, { signal: AbortSignal.timeout(1000) }));
  await account.start('github');
  const second = link().searchParams.get('redirect_to');
  assert.notEqual(first, second);
  await wait(180);
  const state = await account.state();
  assert.equal(state.provider, undefined);
  assert.match(state.error, /超时/);
  assert.equal(exchanges.length, 0);
});
