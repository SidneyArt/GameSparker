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

function workspaceClient(destination, getPassword = () => '') {
  const target = parseSshDestination(destination);
  const lifetime = new AbortController();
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
  async function request(path, init = {}) {
    const signal = init.signal ? AbortSignal.any([init.signal, lifetime.signal]) : lifetime.signal;
    const failure = () => signal.aborted && signal.reason?.name === 'AbortError' ? signal.reason : new Error(unavailable);
    if (signal.aborted) throw failure();
    const password = await getPassword();
    if (signal.aborted) throw failure();
    return new Promise((resolve, reject) => {
      const headers = { host: authority };
      if (password) headers.authorization = 'Bearer ' + Buffer.from(password).toString('base64');
      for (const name of ['accept', 'content-type', 'range', 'if-range', 'if-none-match']) {
        const value = new Headers(init.headers).get(name);
        if (value) headers[name] = value;
      }
      if (init.body instanceof ReadableStream) headers['transfer-encoding'] = 'chunked';
      else if (init.body != null) headers['content-length'] = String(Buffer.byteLength(init.body));
      const req = http.request({ agent, hostname: authority, path, method: init.method || 'GET', headers, signal }, res => {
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
      req.on('error', () => reject(failure()));
      if (init.body instanceof ReadableStream) {
        const body = Readable.fromWeb(init.body);
        body.on('error', error => req.destroy(error));
        req.once('close', () => body.destroy());
        body.pipe(req);
      } else req.end(init.body);
    });
  }
  async function catalog(signal) {
    const timeout = AbortSignal.timeout(20_000);
    const response = await request('/api/bootstrap', { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (response.status === 401) throw new Error('工作区服务密码缺失或不正确。');
    if (!response.ok) throw new Error(unavailable);
    const { projects, executionHost, trial, projectTemplates } = await response.json();
    if (!Array.isArray(projects) || !executionHost || trial) throw new Error(unavailable);
    const aliases = Array.isArray(executionHost.sshAliases) ? executionHost.sshAliases : [];
    return { projects, hostname: executionHost.name, native: aliases[0], aliases, projectTemplates };
  }
  return { request, catalog, destination: target.normalized, close() {
    lifetime.abort();
    agent.destroy();
  } };
}

function registerSshWorkspaces({ ipcMain, fromWorkspace, window, localService }) {
  const { app, safeStorage } = require('electron');
  const fs = require('node:fs/promises');
  const path = require('node:path');
  const dir = path.join(app.getPath('userData'), 'ssh-credentials');
  const clients = new Map();
  const cached = new Map();
  const credentialFile = key => path.join(dir, createHash('sha256').update(key).digest('hex'));
  async function passwordFor(key) {
    if (cached.has(key)) return cached.get(key);
    const encrypted = await fs.readFile(credentialFile(key)).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    const password = encrypted ? safeStorage.decryptString(encrypted) : '';
    if (!cached.has(key)) cached.set(key, password);
    return cached.get(key);
  }
  async function storePassword(key, password) {
    const file = credentialFile(key);
    if (password) {
      const encrypted = safeStorage.encryptString(password);
      await fs.mkdir(dir, { recursive: true });
      const temp = file + '.' + require('node:crypto').randomUUID();
      try {
        await fs.writeFile(temp, encrypted, { flag: 'wx', mode: 0o600 });
        await fs.rename(temp, file);
      } finally { await fs.rm(temp, { force: true }); }
    } else await fs.rm(file, { force: true });
    cached.set(key, password);
  }
  ipcMain.handle('ssh-workspace:connect', async (event, destination, password) => {
    if (!fromWorkspace(event) || typeof password !== 'string' || password.length > 1024) throw Error('连接参数无效。');
    const key = parseSshDestination(destination).normalized;
    const candidate = workspaceClient(key, () => password);
    try {
      await candidate.catalog();
      await storePassword(key, password);
    } finally { candidate.close(); }
  });
  ipcMain.handle('ssh-workspace:forget-password', async (event, destination) => {
    if (!fromWorkspace(event)) throw Error('工作区来源无效。');
    await storePassword(parseSshDestination(destination).normalized, '');
  });
  function get(destination) {
    const key = parseSshDestination(destination).normalized;
    if (!clients.has(key)) clients.set(key, workspaceClient(key, () => passwordFor(key)));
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
    const { native, projectTemplates } = await client.catalog();
    if (!native) throw new Error('请在工作区服务中配置工程所在主机的运行别名。');
    if (spec.templateId !== undefined && !projectTemplates?.includes(spec.templateId)) throw new Error('请先将远程工作区服务更新到支持模板工程的版本。');
    const response = await client.request('/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: spec.id, name: spec.name, initializeGit: spec.initializeGit === true, templateId: spec.templateId, location: { host: { kind: 'ssh', destination: native },
        directory: spec.location.directory, svnUrl: spec.location.svnUrl } }), signal: AbortSignal.timeout(150_000) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '远程工程创建失败。');
    return result.id;
  });
  ipcMain.handle('ssh-workspace:open', async (event, destination, projectId) => {
    if (!fromWorkspace(event)) throw new Error('工作区来源无效。');
    const key = parseSshDestination(destination).normalized;
    const client = get(key);
    const { projects } = await client.catalog();
    const project = projectId ? projects.find(item => item.id === projectId) : projects[0];
    if (!project) throw new Error('该主机没有可打开的工程。');
    const host = createHash('sha256').update(key).digest('hex') + '.gamesparker-ssh.invalid';
    localService.projectHosts.set(host, client);
    const url = new URL('https://' + host);
    url.searchParams.set('project', project.id);
    url.searchParams.set('clientVersion', require('./package.json').version);
    url.searchParams.set('terminal', '1');
    return { destination: key, id: project.id, name: project.name, url: url.href };
  });
  window.once('closed', () => {
    localService.projectHosts.clear();
    for (const client of clients.values()) client.close();
  });
}
module.exports = { workspaceClient, registerSshWorkspaces };
