const { randomBytes, randomInt, createHash } = require('node:crypto');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { mkdir, readFile, writeFile, rename, rm } = require('node:fs/promises');
const path = require('node:path');
const { accountSettings } = require('./account-settings.cjs');

const providers = { google: 'openid email profile', github: 'read:user user:email' };
const avatarOrigins = new Set(['https://lh3.googleusercontent.com', 'https://avatars.githubusercontent.com']);
const authWindowMs = 180_000;

function encryptedStorage(directory, safeStorage) {
  const file = key => path.join(directory, createHash('sha256').update(key).digest('hex'));
  return {
    async getItem(key) {
      try { return safeStorage.decryptString(await readFile(file(key))); }
      catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    },
    async setItem(key, value) {
      await mkdir(directory, { recursive: true });
      const filename = file(key);
      const temp = filename + '.' + randomBytes(8).toString('hex');
      try {
        await writeFile(temp, safeStorage.encryptString(value), { flag: 'wx', mode: 0o600 });
        await rename(temp, filename);
      } finally { await rm(temp, { force: true }); }
    },
    removeItem: key => rm(file(key), { force: true }),
  };
}

// Like OhMyGame's desktop flow, each sign-in has its own loopback address and callback path.
async function openCallback(onResult) {
  const callback = '/auth/callback/' + randomBytes(24).toString('base64url');
  let handled = false;
  const server = createServer({ headersTimeout: 10_000, requestTimeout: 12_000 }, async (request, reply) => {
    const host = '127.0.0.1:' + server.address()?.port;
    const target = typeof request.url === 'string' && request.url.startsWith('/') && URL.parse(request.url, 'http://' + host);
    if (handled || request.method !== 'GET' || request.headers.host !== host || !target || target.host !== host || target.pathname !== callback) {
      reply.writeHead(404, { 'Connection': 'close' }).end();
      return;
    }
    const codes = target.searchParams.getAll('code');
    const denied = target.searchParams.has('error');
    if (!denied && (codes.length !== 1 || !codes[0] || codes[0].length > 1024)) {
      reply.writeHead(400, { 'Connection': 'close' }).end();
      return;
    }
    handled = true;
    const accepted = await onResult(denied ? null : codes[0]);
    const message = accepted ? '登录成功，可以关闭此页面并返回 Game Sparker。' : '登录未完成，请返回 Game Sparker。';
    reply.writeHead(accepted ? 200 : 400, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'Connection': 'close',
    }).end('<!doctype html><meta charset="utf-8"><title>Game Sparker</title><p>' + message + '</p>');
    server.close();
  });
  server.maxConnections = 8;
  // Use IANA's dynamic range so browser restrictions on registered ports cannot block sign-in.
  for (let attempt = 1; ; attempt++) {
    try {
      await once(server.listen(randomInt(49_152, 65_536), '127.0.0.1'), 'listening');
      break;
    } catch (error) {
      if (attempt === 8 || !['EADDRINUSE', 'EACCES'].includes(error.code)) throw error;
    }
  }
  return {
    url: 'http://127.0.0.1:' + server.address().port + callback,
    close() { server.close(); server.closeAllConnections(); },
  };
}

function accountProfile(session) {
  const user = session?.user;
  if (!user?.id) return null;
  const { full_name, name, preferred_username, user_name, avatar_url, picture } = user.user_metadata ?? {};
  const nameForDisplay = [full_name, name, preferred_username, user_name, user.email]
    .find(value => typeof value === 'string' && value.trim())?.trim().slice(0, 100) || 'Game Sparker';
  const avatar = [avatar_url, picture]
    .map(value => typeof value === 'string' && value.length <= 2048 ? URL.parse(value) : null)
    .find(url => url && avatarOrigins.has(url.origin) && !url.username && !url.password);
  return { name: nameForDisplay, email: user.email?.slice(0, 320) || '', ...(avatar && { avatarUrl: avatar.href }) };
}

function createAccount({ settings, storage, openExternal, publish, fetch, timeout = authWindowMs }) {
  const { createClient } = require('@supabase/supabase-js');
  const auth = createClient(settings.url, settings.key, {
    auth: { flowType: 'pkce', detectSessionInUrl: false, autoRefreshToken: true, persistSession: true, storage },
    global: { fetch: (input, init) => fetch(input, {
      ...init, signal: AbortSignal.any([...(init?.signal ? [init.signal] : []), AbortSignal.timeout(12_000)]),
    }) },
  }).auth;
  let flow;
  let closed = false;
  let signingOut = false;
  let state = { available: true, profile: null };
  function update(patch) {
    if (closed) return;
    state = { ...state, ...patch };
    publish(state);
  }
  const { data: { subscription } } = auth.onAuthStateChange((_event, session) => {
    update({ profile: accountProfile(session) });
  });
  const ready = auth.getSession().then(({ data, error }) => {
    if (error) throw error;
    update({ profile: accountProfile(data.session) });
  }).catch(() => update({ error: '无法恢复登录，请重新登录。' }));

  function finish(current, error) {
    if (flow !== current) return;
    clearTimeout(current.timer);
    flow = undefined;
    update({ provider: undefined, exchanging: false, error });
  }

  async function start(provider) {
    if (!Object.hasOwn(providers, provider)) throw new Error('不支持此登录方式。');
    if (closed || flow || signingOut) throw new Error('已有登录操作进行中。');
    const current = {};
    flow = current;
    update({ provider, error: undefined });
    try {
      await ready;
      if (flow !== current) return;
      current.callback = await openCallback(async code => {
        if (flow !== current || !current.flowId) return false;
        clearTimeout(current.timer);
        if (!code) { finish(current, '已取消授权。'); return false; }
        update({ exchanging: true });
        try {
          const { data, error } = await auth.exchangeCodeForSession(code, { flowId: current.flowId });
          if (error || !data.session?.user) throw new Error('登录失败。');
          finish(current);
          return true;
        } catch {
          finish(current, '授权验证失败，请重试。');
          return false;
        }
      });
      if (flow !== current) { current.callback.close(); return; }
      current.timer = setTimeout(() => {
        current.callback.close();
        finish(current, '登录已超时，请重试。');
      }, timeout);
      current.timer.unref();
      const { data, error } = await auth.signInWithOAuth({
        provider, options: {
          redirectTo: current.callback.url, skipBrowserRedirect: true,
          scopes: providers[provider], ...(provider === 'google' && { queryParams: { prompt: 'select_account' } }),
        },
      });
      if (flow !== current) return;
      const url = !error && data?.url && URL.parse(data.url);
      if (!url || !data.flowId || url.origin !== settings.url || url.pathname !== '/auth/v1/authorize' || url.username || url.password) {
        throw new Error('登录服务返回了无效的授权地址。');
      }
      current.flowId = data.flowId;
      await openExternal(url.href);
    } catch {
      current.callback?.close();
      finish(current, '无法打开登录页面，请重试。');
    }
  }

  function cancel() {
    if (!flow || state.exchanging) return;
    flow.callback?.close();
    finish(flow);
  }

  return {
    async state() { await ready; return state; },
    start,
    cancel,
    async signOut() {
      if (flow || signingOut || closed) throw new Error('已有登录操作进行中。');
      signingOut = true;
      try {
        await ready;
        const { error } = await auth.signOut({ scope: 'local' });
        if (error) throw error;
        update({ profile: null, error: undefined });
      } catch { throw new Error('退出登录失败，请检查网络后重试。'); }
      finally { signingOut = false; }
    },
    close() {
      closed = true;
      flow?.callback?.close();
      clearTimeout(flow?.timer);
      flow = undefined;
      subscription.unsubscribe();
      void auth.stopAutoRefresh();
    },
  };
}

function registerAccount({ ipcMain, window, shell, safeStorage, fromWorkspace, userData, resources }) {
  let controller;
  let unavailable = '登录服务尚未配置。';
  function prepare() {
    if (controller) return controller;
    try {
      const settings = accountSettings(process.env, resources && path.join(resources, 'account-config.json'));
      if (!settings) return;
      if (!safeStorage.isEncryptionAvailable()) { unavailable = '系统无法安全保存登录信息。'; return; }
      controller = createAccount({
        settings, storage: encryptedStorage(path.join(userData, 'account'), safeStorage),
        fetch: globalThis.fetch, openExternal: href => shell.openExternal(href),
        publish: state => {
          if (!window.isDestroyed()) window.webContents.send('desktop:account-state', state);
        },
      });
      return controller;
    } catch { unavailable = '登录服务配置无效。'; }
  }
  const methods = ['state', 'start', 'cancel', 'signOut'];
  for (const method of methods) {
    ipcMain.handle('desktop:account:' + method, (event, ...args) => {
      if (!fromWorkspace(event)) throw new Error('工作区来源无效。');
      const account = prepare();
      if (account) return account[method](...args);
      if (method === 'state') return { available: false, profile: null, error: unavailable };
      throw new Error(unavailable);
    });
  }
  window.once('closed', () => {
    controller?.close();
    for (const method of methods) ipcMain.removeHandler('desktop:account:' + method);
  });
}

module.exports = { createAccount, encryptedStorage, registerAccount };
