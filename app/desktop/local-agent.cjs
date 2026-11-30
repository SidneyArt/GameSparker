const { spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { hostname } = require('node:os');
const { join } = require('node:path');
const { createInterface } = require('node:readline');
const { Readable } = require('node:stream');
const { pathToFileURL } = require('node:url');
const { responseBytes } = require('./version-folders.cjs');
const { agentVersionOperation } = require('./vcs-command.cjs');

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const postChunk = 128 * 1024;
const settingsPaths = new Map([
  ['/blender', ['GET', 'PUT']], ['/blender/check', ['POST']],
  ['/skills', ['GET', 'POST', 'PUT', 'DELETE']],
  ['/providers', ['GET', 'PUT']], ['/builtin', ['GET', 'PUT']], ['/builtin/models', ['POST']],
  ['/builtin/connect', ['POST']],
  ['/agents/scan', ['GET']],
  ['/acp/check', ['POST']], ['/codex-login', ['GET', 'POST', 'DELETE']], ['/codex-usage', ['GET']],
]);
const runners = new Set(['pi', 'pi-local', 'codex', 'claude', 'opencode', 'deepseek-harness', 'antigravity', 'codebuddy']);
const modes = new Set(['default', 'auto-review', 'full-access']);

function registerLocalAgent({ app, ipcMain, window, workspace, fromWorkspace, request, directoryFor, writeAsset, changeEntry, repository }) {
  const unlimitedAssets = workspace.hostname === 'workspace.gamesparker.invalid';
  const maxFrame = unlimitedAssets ? Infinity : 64 * 1024 ** 2;
  const root = app.isPackaged ? join(process.resourcesPath, 'agent-runtime.asar') : join(__dirname, '..');
  const modules = Object.fromEntries(['remote-agent-transport', 'agent-host', 'config', 'desktop-codex'].map(name =>
    [name, pathToFileURL(join(root, 'server', name + '.ts')).href]));
  const dataDir = join(app.getPath('userData'), 'local-agent');
  const jobs = new Map();
  let connection;

  async function resolveCodexBin() {
    const { desktopCodexBin } = await import(modules['desktop-codex']);
    return desktopCodexBin();
  }

  function launch(executable) {
    return spawn(process.execPath, [join(root, 'server', 'remote-agent-worker.ts')], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], cwd: app.isPackaged ? process.resourcesPath : root,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', GAMESPARKER_DESKTOP_AGENT: 'true', GAMESPARKER_TRIAL_SECRET: undefined,
        GAMESPARKER_DATA_DIR: dataDir, GAMESPARKER_CODEX_BIN: executable, DATABASE_URL: 'postgres://unused.invalid/desktop_agent' },
    });
  }

  async function local() {
    if (connection && !connection.closed) return connection;
    const [{ connectAgentProcess }, { AppError }, executable] = await Promise.all([
      import(modules['remote-agent-transport']), import(modules.config), resolveCodexBin(),
    ]);
    if (window.isDestroyed()) throw new AppError(503, '工作区已关闭。');
    if (connection && !connection.closed) return connection;
    connection = connectAgentProcess(launch(executable), () => { connection = undefined; },
      () => new AppError(503, '本机 Agent 未响应。请检查桌面客户端和本机智能体的安装。'), '无法启动本机 Agent。', unlimitedAssets);
    return connection;
  }

  async function writeWorkspaceAsset(projectId, directory, params, channel, headers, signal) {
    if (params?.transfer !== undefined) {
      if (!uuid.test(params.transfer)) {
        throw new Error('本机素材传输请求无效。');
      }
      const response = await request(channel + '/assets/' + params.transfer, { headers, signal });
      params = { ...params, data: await responseBytes(response, Infinity) };
    }
    await writeAsset(projectId, directory, params);
  }

  async function sendToWorker(response, worker, post, { projectId, selection, directory, signal, channel, headers }) {
    let turned = false, conversationId;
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
        conversationId = packet.params.conversationId;
        packet.params.projectDirectory = directory;
      } else if (packet.method === 'steer') {
        if (!turned || !uuid.test(conversationId) || packet.params?.conversationId !== conversationId) {
          throw new Error('本机 Agent 引导请求与当前会话不符。');
        }
      } else if (packet.method === 'goal') {
        if (selection.image || selection.runner !== 'codex' || !uuid.test(packet.params?.conversationId) ||
            (turned ? packet.params.conversationId !== conversationId : !packet.params.threadId)) {
          throw new Error('本机 Codex 目标请求无效。');
        }
      } else if (['writeAsset', 'changeAsset', 'repository'].includes(packet.method)) {
        const imageSave = selection.image && packet.method === 'writeAsset';
        if ((!turned && !imageSave) || !uuid.test(packet.id)) throw new Error('本机 Agent 文件请求无效。');
        let reply;
        try {
          let result = null;
          if (packet.method === 'writeAsset') await writeWorkspaceAsset(projectId, directory, packet.params, channel, headers, signal);
          else if (packet.method === 'changeAsset') {
            if (!packet.params?.file || !uuid.test(packet.params.file.assetId) || !uuid.test(packet.params.file.versionId)) throw Error('请选择具体的素材文件。');
            await changeEntry(projectId, packet.params, directory);
          } else {
            const { provider, query } = packet.params;
            const { action, value } = agentVersionOperation(provider, query);
            result = await repository(projectId, provider, action, value, directory);
          }
          reply = { id: packet.id, result };
        } catch (error) {
          reply = { id: packet.id, error: { status: 409, message: error.stderr?.toString().trim().slice(0, 1600) || (error.code ? '本机工程文件操作失败。' : error.message) } };
        }
        await post(Buffer.from(JSON.stringify(reply) + '\n'));
        continue;
      } else if (packet.method === 'blender' || packet.method === 'blenderList') {
        if (!turned || selection.image || !packet.params) throw new Error('本机 Blender 请求无效。');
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

  function postReplies(url, headers, signal) {
    let pending = Promise.resolve();
    return chunk => {
      const send = pending.then(async () => {
        for (let offset = 0; offset < chunk.length; offset += postChunk) {
          const response = await request(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/octet-stream' },
            body: chunk.subarray(offset, offset + postChunk), signal });
          if (!response.ok) throw new Error('工作区已关闭本轮本机 Agent 连接。');
        }
      });
      pending = send;
      return send;
    };
  }

  async function sendToWorkspace(worker, post) {
    // Only hand off complete frames so a desktop file reply can share this stream.
    let parts = [], size = 0;
    for await (const chunk of worker.stdout) {
      const end = chunk.lastIndexOf(10) + 1;
      if (end) {
        const complete = chunk.subarray(0, end);
        await post(parts.length ? Buffer.concat([...parts, complete]) : complete);
        parts = [];
        size = 0;
      }
      if (end < chunk.length) {
        const part = chunk.subarray(end);
        size += part.length;
        if (size >= maxFrame) throw new Error('本机 Agent 响应过大。');
        parts.push(part);
      }
    }
  }

  // Historical previews have no live Agent process. Keep a file-only channel open
  // while the service transaction waits for the bound project directory to acknowledge the write.
  async function saveOutput(projectId, runId, kind, outputId, body) {
    const paths = { file: 'output-file/save', game: 'html-game/save', image: 'save' };
    if (!uuid.test(projectId) || !uuid.test(runId) || !Object.hasOwn(paths, kind)
      || (kind === 'file' || outputId !== undefined) && !uuid.test(outputId)
      || typeof body?.folder !== 'string' || typeof body.filename !== 'string'
      || (body.base && (!uuid.test(body.base.assetId) || !uuid.test(body.base.versionId)))) {
      return { status: 400, error: '候选文件保存请求无效。' };
    }
    const directory = await directoryFor(projectId);
    if (!directory) return { status: 409, error: '请先在这台设备上绑定工程目录。' };
    const channelId = randomUUID(), key = randomUUID();
    const headers = { 'x-gamesparker-agent-key': key, 'x-gamesparker-save-output': '1',
      'x-gamesparker-agent-assets': '1', 'x-gamesparker-agent-create-assets': '1',
      'x-gamesparker-agent-device': createHash('sha256').update(JSON.stringify([hostname(), dataDir, directory])).digest('hex') };
    const prefix = new URL('/api/projects/' + projectId + '/', workspace.origin);
    const channel = new URL('desktop-agent/' + channelId, prefix).href;
    const target = new URL('runs/' + runId + '/' + paths[kind], prefix);
    if (outputId) target.searchParams.set('output', outputId);
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(115_000)]);
    jobs.set(channelId, controller);
    let opened = false;
    try {
      const stream = await request(channel, { headers, signal });
      if (!stream.ok || !stream.body) return { status: stream.status || 503, error: '无法连接本机素材目录。' };
      if (stream.headers.get('x-gamesparker-save-output') !== '1') {
        return { status: 409, error: '请更新工作区服务后再保存到本机工程。' };
      }
      opened = true;
      const post = postReplies(channel, headers, signal);
      async function writeRequestedFile() {
        const lines = createInterface({ input: Readable.fromWeb(stream.body), crlfDelay: Infinity });
        for await (const line of lines) {
          if (!line) continue;
          if (Buffer.byteLength(line) > maxFrame) throw new Error('候选文件过大。');
          const packet = JSON.parse(line);
          if (!uuid.test(packet.id) || packet.method !== 'writeAsset') throw new Error('候选文件写入请求无效。');
          let reply = { id: packet.id, result: null };
          try {
            if (!body.base && packet.params?.relative !== [body.folder, body.filename].filter(Boolean).join('/').normalize('NFC')) {
              throw new Error('候选文件保存位置已改变。');
            }
            await writeWorkspaceAsset(projectId, directory, packet.params, channel, headers, signal);
          } catch (cause) {
            reply = { id: packet.id, error: { status: 409, message: cause.code ? '本机工程文件写入失败。' : cause.message } };
          }
          await post(Buffer.from(JSON.stringify(reply) + '\n'));
        }
      }
      void writeRequestedFile().catch(() => controller.abort());
      const options = { method: 'POST', signal, headers: { 'Content-Type': 'application/json', Origin: workspace.origin,
        'x-gamesparker-save-channel': channelId, 'x-gamesparker-agent-key': key }, body: JSON.stringify(body) };
      async function save() {
        const response = await request(target.href, options);
        const ref = await response.json();
        if (!response.ok) return { status: response.status, error: ref.error || '无法保存候选文件。' };
        if (!uuid.test(ref.assetId) || !uuid.test(ref.versionId)) throw new Error('未收到保存文件的确认。');
        return { ref };
      }
      // Replay the same output and destination if the service committed but its acknowledgement was lost.
      const first = await save().catch(() => null);
      if (first && !(first.status >= 500 || first.status === 408)) return first;
      return await save();
    } catch {
      return { status: 503, error: '未收到本机保存确认，请重试。' };
    } finally {
      if (opened) await request(channel, { method: 'DELETE', headers, signal: AbortSignal.timeout(3000) }).catch(() => {});
      controller.abort();
      jobs.delete(channelId);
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
    const headers = { 'x-gamesparker-agent-key': key, 'x-gamesparker-agent-device': device,
      'x-gamesparker-agent-assets': '1', 'x-gamesparker-agent-create-assets': '1', 'x-gamesparker-agent-library-operations': '1' };
    const url = new URL('/api/projects/' + projectId + '/desktop-agent/' + runId, workspace.origin).href;
    const opening = setTimeout(() => controller.abort(), 15_000);
    try {
      const executable = await resolveCodexBin();
      const response = await request(url, { headers, signal });
      if (!response.ok || !response.body) throw new Error((await response.json().catch(() => null))?.error || '工作区无法连接本机 Agent。');
      clearTimeout(opening);
      const worker = launch(executable);
      worker.stderr.resume();
      worker.on('error', () => controller.abort());
      worker.stdin.on('error', () => controller.abort());
      const post = postReplies(url, headers, signal);
      void Promise.race([sendToWorker(response, worker, post, { projectId, selection, directory, signal, channel: url, headers }), sendToWorkspace(worker, post)])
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
    skills: async projectId => {
      if (!uuid.test(projectId)) throw new Error('工程无效。');
      const projectDirectory = await directoryFor(projectId);
      if (!projectDirectory) throw new Error('请先在这台设备上绑定工程目录。');
      return (await local()).request('skills', { projectDirectory });
    },
    blenderInputs: async (projectId, path = '', offset = 0) => {
      if (!uuid.test(projectId)) throw new Error('工程无效。');
      const projectDirectory = await directoryFor(projectId);
      if (!projectDirectory) throw new Error('请先在这台设备上绑定工程目录。');
      return (await local()).request('blenderList', { projectDirectory, path, offset });
    },
    capabilities: async () => {
      const { remoteAgentCapabilities } = await import(modules['agent-host']);
      return remoteAgentCapabilities(await (await local()).request('describe', {}), undefined, true);
    },
    settings: async (verb, path, body) => {
      const boardJob = verb === 'GET' && (path === '/board-jobs/catalog' || /^\/board-jobs\/[a-f0-9-]{36}(?:\/\d+)?$/i.test(path))
        || verb === 'POST' && path === '/board-jobs' || verb === 'DELETE' && /^\/board-jobs\/[a-f0-9-]{36}$/i.test(path);
      if (!boardJob && !settingsPaths.get(path)?.includes(verb)) throw new Error('本机 Agent 设置项无效。');
      return (await local()).request('settings', { verb, path, body });
    },
    prepare,
    saveOutput,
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
  return { async exportBlenderFbx(bytes) {
    const result = await (await local()).request('blender', {
      source: { filename: 'original.blend', data: bytes.toString('base64') }, operations: [], exportFbx: true,
    });
    return result.fbx;
  } };
}

module.exports = { registerLocalAgent };
