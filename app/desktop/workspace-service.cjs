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

async function startLocalWorkspace(app, utilityProcess) {
  const root = app.isPackaged ? join(process.resourcesPath, 'agent-runtime') : join(__dirname, '..');
  const dataDir = join(app.getPath('userData'), 'workspace');
  await mkdir(dataDir, { recursive: true });
  const logPath = join(dataDir, 'service.log');
  const log = createWriteStream(logPath);
  log.on('error', error => console.error(error.message));
  const token = randomBytes(32).toString('hex');
  const allowed = new Set(['GAMESPARKER_CODEX_BIN', 'GAMESPARKER_GODOT_BIN']);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    allowed.has(key.toUpperCase()) || !/^(GAMESPARKER_|DATABASE_URL$)/i.test(key)));
  const child = utilityProcess.fork(join(root, 'server', 'index.ts'), [], {
    cwd: root, stdio: 'pipe', serviceName: 'GameSparker Project Service',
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
  try {
    const address = await Promise.race([
      once(child, 'message', { signal: deadline }).then(([message]) => URL.parse(message)),
      exited.then(code => { throw new Error(`本机项目服务已退出（${code ?? '已终止'}）。`); }),
    ]);
    if (!address || address.protocol !== 'http:' || address.hostname !== '127.0.0.1' || !address.port) {
      throw new Error('本机项目服务返回了无效的监听地址。');
    }
    return {
      exited, logPath, stop,
      connect(session) {
        session.protocol.handle('https', request => {
          const url = new URL(request.url);
          if (url.origin !== localWorkspaceUrl.origin) return session.fetch(request, { bypassCustomProtocolHandlers: true });
          if (request.initiatorOrigin !== undefined && request.initiatorOrigin !== localWorkspaceUrl.origin) {
            return new Response(null, { status: 403 });
          }
          const target = new URL(address);
          target.pathname = url.pathname;
          target.search = url.search;
          const headers = new Headers(request.headers);
          headers.set('x-gamesparker-workspace-token', token);
          return fetch(target, { method: request.method, headers, body: request.body, duplex: 'half',
            redirect: 'error', signal: request.signal });
        });
      },
    };
  } catch (error) {
    await stop();
    const detail = deadline.aborted ? '本机项目服务启动超时。' : error.message;
    throw new Error(`${detail}\n日志位于 ${logPath}`, { cause: error });
  }
}

module.exports = { localWorkspaceUrl, parseWorkspaceSetting, startLocalWorkspace };
