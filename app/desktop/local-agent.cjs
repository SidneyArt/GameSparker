const { spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { hostname } = require('node:os');
const { join } = require('node:path');
const { createInterface } = require('node:readline');
const { Readable } = require('node:stream');
const { pathToFileURL } = require('node:url');

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const maxFrame = 64 * 1024 ** 2;
const postChunk = 128 * 1024;
const settingsPaths = new Map([
  ['/providers', ['GET', 'PUT']], ['/builtin', ['GET', 'PUT']], ['/builtin/models', ['POST']],
  ['/acp/check', ['POST']], ['/codex-login', ['GET', 'POST', 'DELETE']], ['/codex-usage', ['GET']],
]);
const runners = new Set(['pi', 'pi-local', 'codex', 'claude', 'opencode', 'deepseek-harness']);
const modes = new Set(['default', 'auto-review', 'full-access']);

function registerLocalAgent({ app, ipcMain, window, workspace, fromWorkspace, request, directoryFor }) {
  const root = app.isPackaged ? join(process.resourcesPath, 'agent-runtime') : join(__dirname, '..');
  const modules = Object.fromEntries(['remote-agent-transport', 'agent-host', 'config'].map(name =>
    [name, pathToFileURL(join(root, 'server', name + '.ts')).href]));
  const dataDir = join(app.getPath('userData'), 'local-agent');
  const jobs = new Map();
  let connection;

  function launch() {
    return spawn(process.execPath, [join(root, 'server', 'remote-agent-worker.ts')], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], cwd: root,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', GAMESPARKER_DESKTOP_AGENT: 'true', GAMESPARKER_TRIAL_SECRET: undefined,
        GAMESPARKER_DATA_DIR: dataDir, DATABASE_URL: 'postgres://unused.invalid/desktop_agent' },
    });
  }

  async function local() {
    if (connection && !connection.closed) return connection;
    const [{ connectAgentProcess }, { AppError }] = await Promise.all([import(modules['remote-agent-transport']), import(modules.config)]);
    if (connection && !connection.closed) return connection;
    connection = connectAgentProcess(launch(), () => { connection = undefined; },
      () => new AppError(503, '本机 Agent 未响应。请检查桌面客户端和本机智能体的安装。'), '无法启动本机 Agent。');
    return connection;
  }

  async function sendToWorker(response, worker, selection, directory, signal) {
    let turned = false;
    const lines = createInterface({ input: Readable.fromWeb(response.body), crlfDelay: Infinity });
    for await (const line of lines) {
      signal.throwIfAborted();
      if (!line) continue;
      if (Buffer.byteLength(line) > maxFrame) throw new Error('本机 Agent 请求过大。');
      const packet = JSON.parse(line);
      if (packet.method === 'turn') {
        const { runner, permissionMode = 'default' } = packet.params ?? {};
        if (turned || selection.image || runner !== selection.runner || permissionMode !== selection.permissionMode) {
          throw new Error('本机 Agent 请求与当前会话设置不符。');
        }
        turned = true;
        packet.params.projectDirectory = directory;
      } else if (packet.method === 'model') {
        const { op, backend, image } = packet.params ?? {};
        if (!(op === 'image' && (!selection.image || backend === selection.image) || op === 'translate' && image === true)) {
          throw new Error('本机 Agent 收到了未注册的模型请求。');
        }
      } else if (packet.method ? packet.method !== 'describe' : !uuid.test(packet.cancel) && !uuid.test(packet.callId)) {
        throw new Error('本机 Agent 收到了未注册的请求。');
      }
      if (!worker.stdin.write(JSON.stringify(packet) + '\n')) await once(worker.stdin, 'drain', { signal });
    }
  }

  async function sendToWorkspace(url, headers, worker, signal) {
    for await (const chunk of worker.stdout) {
      for (let offset = 0; offset < chunk.length; offset += postChunk) {
        const response = await request(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/octet-stream' },
          body: chunk.subarray(offset, offset + postChunk), signal });
        if (!response.ok) throw new Error('工作区已关闭本轮本机 Agent 连接。');
      }
    }
  }

  async function prepare(projectId, runId, selection) {
    if (!uuid.test(projectId) || !uuid.test(runId) || !runners.has(selection?.runner) || !modes.has(selection?.permissionMode)
      || (selection.image !== undefined && !['local', 'codex'].includes(selection.image))) throw new Error('本机 Agent 请求无效。');
    if (jobs.has(runId)) throw new Error('本机 Agent 已连接此任务。');
    const directory = await directoryFor(projectId);
    if (!directory) throw new Error('请先在这台设备上绑定工程目录。');
    if (jobs.has(runId)) throw new Error('本机 Agent 已连接此任务。');
    const key = randomUUID();
    const controller = new AbortController();
    jobs.set(runId, controller);
    const signal = controller.signal;
    const device = createHash('sha256').update(JSON.stringify([hostname(), dataDir, directory])).digest('hex');
    const headers = { 'x-gamesparker-agent-key': key, 'x-gamesparker-agent-device': device };
    const url = new URL('/api/projects/' + projectId + '/desktop-agent/' + runId, workspace.origin).href;
    const opening = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await request(url, { headers, signal });
      if (!response.ok || !response.body) throw new Error((await response.json().catch(() => null))?.error || '工作区无法连接本机 Agent。');
      clearTimeout(opening);
      const worker = launch();
      worker.stderr.resume();
      worker.on('error', () => controller.abort());
      worker.stdin.on('error', () => controller.abort());
      void Promise.race([sendToWorker(response, worker, selection, directory, signal), sendToWorkspace(url, headers, worker, signal)])
        .catch(() => {}).finally(() => {
          controller.abort();
          if (jobs.get(runId) === controller) jobs.delete(runId);
          worker.stdin.end();
          const stop = setTimeout(() => { if (worker.exitCode === null && worker.signalCode === null) worker.kill(); }, 3500);
          stop.unref();
        });
      return key;
    } catch (error) {
      controller.abort();
      jobs.delete(runId);
      throw error;
    } finally { clearTimeout(opening); }
  }

  const handlers = {
    capabilities: async () => {
      const { remoteAgentCapabilities } = await import(modules['agent-host']);
      return remoteAgentCapabilities(await (await local()).request('describe', {}), undefined, true);
    },
    settings: async (verb, path, body) => {
      if (!settingsPaths.get(path)?.includes(verb)) throw new Error('本机 Agent 设置项无效。');
      return (await local()).request('settings', { verb, path, body });
    },
    prepare,
    release: runId => { jobs.get(runId)?.abort(); },
  };
  for (const [action, handler] of Object.entries(handlers)) {
    ipcMain.handle('desktop:agent:' + action, (event, ...args) => {
      if (!fromWorkspace(event)) throw new Error('本机 Agent 只能在工作区内使用。');
      return handler(...args);
    });
  }
  window.once('closed', () => {
    for (const job of jobs.values()) job.abort();
    connection?.close();
    for (const action of Object.keys(handlers)) ipcMain.removeHandler('desktop:agent:' + action);
  });
}

module.exports = { registerLocalAgent };
