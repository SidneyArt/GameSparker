const { fork } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { createWriteStream } = require('node:fs');
const { mkdir } = require('node:fs/promises');
const { join } = require('node:path');
const { finished } = require('node:stream/promises');
const { parseWorkspaceUrl } = require('./local-save.cjs');

// Keep browser storage on the same origin when the service gets a new port.
const localWorkspaceUrl = new URL('https://workspace.gamesparker.invalid/');

function parseWorkspaceSetting(value) {
  const setting = value?.trim();
  return setting && setting !== 'local' ? parseWorkspaceUrl(setting) : undefined;
}

async function startLocalWorkspace(app) {
  const root = app.isPackaged ? join(process.resourcesPath, 'agent-runtime') : join(__dirname, '..');
  const dataDir = join(app.getPath('userData'), 'workspace');
  await mkdir(dataDir, { recursive: true });
  const logPath = join(dataDir, 'service.log');
  const log = createWriteStream(logPath);
  log.on('error', error => console.error(error.message));
  const token = randomBytes(32).toString('hex');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(GAMESPARKER_|DATABASE_URL$)/i.test(key)));
  const child = fork(join(root, 'server', 'index.ts'), [], {
    cwd: root, execArgv: [], windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: { ...env, ELECTRON_RUN_AS_NODE: '1', GAMESPARKER_DATA_DIR: dataDir, GAMESPARKER_ORIGIN: localWorkspaceUrl.origin,
      GAMESPARKER_DESKTOP_WORKSPACE_TOKEN: token, GAMESPARKER_CODEX_BIN: process.env.GAMESPARKER_CODEX_BIN,
      GAMESPARKER_GODOT_BIN: process.env.GAMESPARKER_GODOT_BIN },
  });
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  const processExited = new Promise(resolve => {
    child.once('exit', resolve);
    child.on('error', error => {
      log.write(error.stack + '\n');
      if (!child.pid) resolve(null);
    });
  });
  const logFlushed = Promise.allSettled([finished(child.stdout), finished(child.stderr)]).then(async () => {
    log.end();
    await finished(log).catch(() => {});
  });
  const exited = Promise.all([processExited, logFlushed]).then(([code]) => code);

  async function stop() {
    const timeout = setTimeout(() => child.kill(), 8000);
    try {
      if (child.connected) child.disconnect();
      await exited;
    } finally { clearTimeout(timeout); }
  }

  const deadline = AbortSignal.timeout(30_000);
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
