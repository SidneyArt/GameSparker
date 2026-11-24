const http = require('node:http');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { Duplex, Readable } = require('node:stream');
const { parseSshDestination, sshArguments } = require('./project-ssh.cjs');

const authority = 'workspace.gamesparker.invalid';
const unavailable = 'SSH 工作区服务不可用。请确认连接的是工程所在主机，并在该账号启动新版 GameSparker 工作区服务。';
const relay = [
  'import os,socket,sys,threading',
  's=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM)',
  's.connect(os.path.expanduser("~/.local/state/gamesparker/ssh/workspace.sock"))',
  'def upload():',
  ' try:',
  '  while data:=os.read(0,65536): s.sendall(data)',
  '  s.shutdown(socket.SHUT_WR)',
  ' except OSError: pass',
  'threading.Thread(target=upload,daemon=True).start()',
  'while data:=s.recv(65536): sys.stdout.buffer.write(data); sys.stdout.buffer.flush()',
].join('\n');
const relayCommand = 'python3 -c \'exec(__import__("base64").b64decode("' + Buffer.from(relay).toString('base64') + '"))\'';

function workspaceClient(destination) {
  const target = parseSshDestination(destination);
  const agent = new http.Agent({ keepAlive: true, maxSockets: 12, maxFreeSockets: 2, timeout: 120_000 });
  agent.createConnection = () => {
    const child = spawn('ssh', [...sshArguments(target), relayCommand], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const stream = Duplex.from({ readable: child.stdout, writable: child.stdin });
    stream.setKeepAlive = stream.setNoDelay = () => stream;
    stream.setTimeout = ms => { child.stdout.setTimeout?.(ms); return stream; };
    child.stdout.on('timeout', () => stream.emit('timeout'));
    for (const method of ['ref', 'unref']) stream[method] = () => {
      child[method]();
      child.stdout[method]?.();
      child.stdin[method]?.();
      return stream;
    };
    // The HTTP pool may destroy an idle pipe after the request has detached its error listener.
    stream.on('error', () => {});
    child.once('error', () => stream.destroy(new Error(unavailable)));
    stream.once('close', () => child.kill());
    return stream;
  };
  function request(path, init = {}) {
    return new Promise((resolve, reject) => {
      const headers = { host: authority };
      for (const name of ['accept', 'content-type', 'range', 'if-range', 'if-none-match']) {
        const value = new Headers(init.headers).get(name);
        if (value) headers[name] = value;
      }
      if (init.body instanceof ReadableStream) headers['transfer-encoding'] = 'chunked';
      else if (init.body != null) headers['content-length'] = String(Buffer.byteLength(init.body));
      const req = http.request({ agent, hostname: authority, path, method: init.method || 'GET', headers, signal: init.signal }, res => {
        const status = res.statusCode;
        const outputHeaders = new Headers();
        for (const [key, value] of Object.entries(res.headers)) {
          if (typeof value === 'string' && !['connection', 'keep-alive', 'transfer-encoding', 'set-cookie'].includes(key)) outputHeaders.set(key, value);
        }
        if (init.method === 'HEAD' || [204, 205, 304].includes(status)) {
          res.resume();
          resolve(new Response(null, { status, headers: outputHeaders }));
        } else resolve(new Response(Readable.toWeb(res), { status, headers: outputHeaders }));
      });
      req.on('error', () => reject(new Error(unavailable)));
      if (init.body instanceof ReadableStream) {
        const body = Readable.fromWeb(init.body);
        body.on('error', error => req.destroy(error));
        req.once('close', () => body.destroy());
        body.pipe(req);
      } else req.end(init.body);
    });
  }
  async function catalog() {
    const response = await request('/api/bootstrap', { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(unavailable);
    const { projects, executionHost } = await response.json();
    if (!Array.isArray(projects) || !executionHost) throw new Error(unavailable);
    return { projects,
      hostname: executionHost.name, native: executionHost.sshAliases?.[0] };
  }
  return { request, catalog, close: () => agent.destroy() };
}

function registerSshWorkspaces({ ipcMain, WebContentsView, nativeTheme, session, fromWorkspace, window }) {
  const clients = new Map();
  const sessions = new Map();
  let active;
  let generation = 0;

  function layout() {
    if (!active || window.isDestroyed()) return;
    const { width, height } = window.getContentBounds();
    const y = Math.round(41 * window.webContents.getZoomFactor());
    active.setBounds({ x: 0, y, width, height: Math.max(0, height - y) });
  }
  function closeView() {
    generation++;
    if (!active) return;
    window.contentView.removeChildView(active);
    active.webContents.close();
    active = undefined;
    window.webContents.send('ssh-workspace:active', '');
    window.webContents.focus();
  }
  window.on('resize', layout);
  window.webContents.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isSameDocument) closeView();
  });
  ipcMain.handle('ssh-workspace:back', event => {
    if (fromWorkspace(event)) closeView();
  });
  ipcMain.on('ssh-workspace:choose-theme', (event, value) => {
    if (active && event.sender === active.webContents && event.senderFrame === event.sender.mainFrame
      && ['light', 'dark', 'system'].includes(value)) window.webContents.send('ssh-workspace:theme', value);
  });
  function get(destination) {
    const key = parseSshDestination(destination).normalized;
    if (!clients.has(key)) clients.set(key, workspaceClient(key));
    return clients.get(key);
  }
  ipcMain.handle('ssh-workspace:catalog', async (event, destination) => {
    if (!fromWorkspace(event)) throw new Error('工作区来源无效。');
    const { projects, hostname } = await get(destination).catalog();
    return { hostname, projects: projects.map(({ id, name, createdAt }) => ({ id, name, createdAt })) };
  });
  ipcMain.handle('ssh-workspace:create', async (event, destination, spec) => {
    if (!fromWorkspace(event)) throw new Error('工作区来源无效。');
    const client = get(destination);
    const { native } = await client.catalog();
    if (!native) throw new Error('请在工作区服务中配置工程所在主机的运行别名。');
    const response = await client.request('/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: spec.id, name: spec.name, location: { host: { kind: 'ssh', destination: native },
        directory: spec.location.directory, svnUrl: spec.location.svnUrl } }), signal: AbortSignal.timeout(150_000) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '远程工程创建失败。');
    return result.id;
  });
  ipcMain.handle('ssh-workspace:open', async (event, destination, projectId) => {
    if (!fromWorkspace(event)) throw new Error('工作区来源无效。');
    const key = parseSshDestination(destination).normalized;
    const ticket = ++generation;
    const client = get(key);
    const { projects } = await client.catalog();
    if (ticket !== generation || window.isDestroyed()) return;
    if (projectId && !projects.some(p => p.id === projectId)) throw new Error('远程工作区中找不到该工程。');
    const partition = 'persist:ssh-workspace-' + createHash('sha256').update(key).digest('hex').slice(0, 24);
    const origin = 'https://' + authority;
    const url = new URL(origin);
    if (projectId) url.searchParams.set('project', projectId);
    let isolated = sessions.get(partition);
    if (!isolated) {
      isolated = session.fromPartition(partition);
      isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
      isolated.setPermissionCheckHandler(() => false);
      isolated.protocol.handle('https', async req => {
        const target = new URL(req.url);
        if (target.origin !== origin) return isolated.fetch(req, { bypassCustomProtocolHandlers: true });
        if ((req.initiatorOrigin != null && req.initiatorOrigin !== origin)
          || req.headers.get('sec-fetch-site') === 'cross-site'
          || req.headers.get('origin') && req.headers.get('origin') !== origin) return new Response(null, { status: 403 });
        try { return await client.request(target.pathname + target.search, req); }
        catch { return new Response(unavailable, { status: 503, headers: { 'content-type': 'text/plain;charset=utf-8' } }); }
      });
      sessions.set(partition, isolated);
    }
    const view = new WebContentsView({ webPreferences: { session: isolated, sandbox: true, contextIsolation: true,
      nodeIntegration: false, preload: require('node:path').join(__dirname, 'remote-appearance.cjs') } });
    const contents = view.webContents;
    contents.ipc.on('ssh-workspace:read-theme', event => { event.returnValue = nativeTheme.themeSource; });
    view.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#202124' : '#ffffff');
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    for (const type of ['will-navigate', 'will-redirect']) contents.on(type, event => {
      if (new URL(event.url).origin !== origin) event.preventDefault();
    });
    try {
      await contents.loadURL(url.href);
      if (ticket !== generation || window.isDestroyed()) return;
      closeView();
      active = view;
      window.contentView.addChildView(view);
      layout();
      contents.send('ssh-workspace:theme', nativeTheme.themeSource);
      window.webContents.send('ssh-workspace:active', key);
      contents.focus();
      contents.once('render-process-gone', () => { if (active === view) closeView(); });
    } finally {
      if (active !== view && !contents.isDestroyed()) contents.close();
    }
  });
  window.once('closed', () => {
    generation++;
    active?.webContents.close();
    active = undefined;
    for (const isolated of sessions.values()) isolated.protocol.unhandle('https');
    for (const client of clients.values()) client.close();
  });
  return { updateAppearance() {
    layout();
    active?.webContents.send('ssh-workspace:theme', nativeTheme.themeSource);
  } };
}
module.exports = { workspaceClient, registerSshWorkspaces };
