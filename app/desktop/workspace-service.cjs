const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { createWriteStream } = require('node:fs');
const { mkdir } = require('node:fs/promises');
const { join } = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { parseWorkspaceUrl } = require('./local-save.cjs');

// Keep browser storage on the same origin when the service gets a new port.
const localWorkspaceUrl = new URL('https://workspace.gamesparker.invalid/');

function parseWorkspaceSetting(value) {
  const setting = value?.trim();
  return setting && setting !== 'local' ? parseWorkspaceUrl(setting) : undefined;
}

async function startLocalWorkspace(app, utilityProcess, signal) {
  const root = app.isPackaged ? join(process.resourcesPath, 'agent-runtime.asar') : join(__dirname, '..');
  const dataDir = join(app.getPath('userData'), 'workspace');
  await mkdir(dataDir, { recursive: true });
  signal?.throwIfAborted();
  const logPath = join(dataDir, 'service.log');
  const log = createWriteStream(logPath);
  log.on('error', error => console.error(error.message));
  const token = randomBytes(32).toString('hex');
  const allowed = new Set(['GAMESPARKER_CODEX_BIN', 'GAMESPARKER_AGY_BIN', 'GAMESPARKER_CODEBUDDY_BIN']);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    allowed.has(key.toUpperCase()) || !/^(GAMESPARKER_|DATABASE_URL$)/i.test(key)));
  const child = utilityProcess.fork(join(root, 'server', 'index.ts'), [], {
    cwd: app.isPackaged ? process.resourcesPath : root, stdio: 'pipe', serviceName: 'GameSparker Project Service',
    env: { ...env, GAMESPARKER_DATA_DIR: dataDir, GAMESPARKER_ORIGIN: localWorkspaceUrl.origin, GAMESPARKER_DESKTOP_WORKSPACE_TOKEN: token },
  });
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  child.on('error', (type, location) => log.write([type, location].filter(Boolean).join(' ') + '\n'));
  const exited = new Promise(resolve => child.once('exit', code => {
    child.stdout.unpipe(log);
    child.stderr.unpipe(log);
    log.end();
    resolve(code);
  }));

  async function stop() {
    const timeout = new AbortController();
    try {
      if (child.pid) child.postMessage('stop');
      await Promise.race([exited, wait(8000, undefined, { signal: timeout.signal }).then(() => {
        if (child.pid) child.kill();
      })]);
    } finally { timeout.abort(); }
  }

  // A new desktop profile must initialize the embedded database before SSH hosts can be opened.
  const deadline = AbortSignal.timeout(120_000);
  const startup = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    const address = await Promise.race([
      once(child, 'message', { signal: startup }).then(([message]) => URL.parse(message)),
      exited.then(code => { throw new Error(`本机项目服务已退出（${code ?? '已终止'}）。`); }),
    ]);
    if (!address || address.protocol !== 'http:' || address.hostname !== '127.0.0.1' || !address.port) {
      throw new Error('本机项目服务返回了无效的监听地址。');
    }
    const projectHosts = new Map();
    return {
      projectHosts, exited, logPath, stop,
      connect(session) {
        session.protocol.handle('https', async request => {
          const url = new URL(request.url);
          const remote = projectHosts.get(url.hostname);
          const initiator = request.initiatorOrigin ?? request.headers.get('origin');
          if (remote) {
            const entry = url.pathname === '/' && request.method === 'GET';
            if ((initiator && initiator !== url.origin && !(entry && initiator === localWorkspaceUrl.origin))
              || (!entry && request.headers.get('sec-fetch-site') === 'cross-site')) return new Response(null, { status: 403 });
            if (url.pathname.startsWith('/api/')) {
              const response = await remote.request(url.pathname + url.search, request).catch(error => {
                if (request.signal.aborted || error?.name === 'AbortError') return new Response(null, { status: 503 });
                throw error;
              });
              const policy = response.headers.get('content-security-policy');
              if (response.ok && response.headers.get('content-type')?.startsWith('text/html') &&
                  policy?.startsWith('sandbox allow-scripts;') && /\/(?:html-preview|html-game)$/.test(url.pathname)) {
                const headers = new Headers(response.headers);
                headers.set('content-security-policy', policy.replace(/frame-ancestors 'self'(?=;|$)/, "frame-ancestors 'self' " + localWorkspaceUrl.origin));
                return new Response(response.body, {status:response.status, headers});
              }
              return response;
            }
            if (!entry && !(request.method === 'GET' && url.pathname.startsWith('/assets/'))) return new Response(null, { status: 404 });
          }
          if (!remote && url.origin !== localWorkspaceUrl.origin) return session.fetch(request, { bypassCustomProtocolHandlers: true });
          if (!remote && ((initiator && initiator !== localWorkspaceUrl.origin) || request.headers.get('sec-fetch-site') === 'cross-site')) {
            return new Response(null, { status: 403 });
          }
          const target = new URL(address);
          target.pathname = url.pathname;
          target.search = url.search;
          // The embedded project reads only the packaged index and static assets here.
          const headers = new Headers(remote ? undefined : request.headers);
          headers.set('x-gamesparker-workspace-token', token);
          const response = await fetch(target, { method: request.method, headers, body: request.body, duplex: 'half',
            redirect: 'error', signal: request.signal });
          if (url.pathname !== '/') return response;
          const output = new Headers(response.headers);
          const policy = output.get('content-security-policy') || "default-src 'self'";
          output.set('content-security-policy', remote
            ? policy.replace("frame-ancestors 'none'", 'frame-ancestors ' + localWorkspaceUrl.origin)
            : policy + "; frame-src 'self' https://*.gamesparker-ssh.invalid");
          return new Response(response.body, { status: response.status, headers: output });
        });
      },
    };
  } catch (error) {
    await stop();
    signal?.throwIfAborted();
    const detail = deadline.aborted ? '本机项目服务启动超时。' : error.message;
    throw new Error(`${detail}\n日志位于 ${logPath}`, { cause: error });
  }
}

module.exports = { localWorkspaceUrl, parseWorkspaceSetting, startLocalWorkspace };
