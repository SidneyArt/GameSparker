const path = require('node:path');
const { parseSshDestination } = require('./project-ssh.cjs');

const channel = 'desktop:terminal:';
const identifier = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const outputLimit = 64 * 1024;

async function sshTerminalLocation(client, projectId, signal) {
  const { projects, aliases } = await client.catalog(signal);
  const project = projects.find(item => item.id === projectId && item.role === 'owner');
  if (!project || project.localSample || project.location?.host.kind === 'local') {
    throw new Error('当前工程不允许打开终端。');
  }
  const linkedHost = project.location?.host.destination;
  if (linkedHost && linkedHost !== client.destination && !aliases.includes(linkedHost)) {
    throw new Error('工程目录位于另一台主机，请打开该主机的工作区。');
  }
  return { host: { kind: 'ssh', destination: client.destination }, directory: project.location?.directory ?? null };
}

function command(location) {
  const { host, directory } = location;
  const system = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  if (host.kind === 'local') return {
    binary: path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: ['-NoLogo'], cwd: directory, label: 'PowerShell',
  };
  if (host.kind !== 'ssh') throw new Error('远程工程目录无效。');
  const target = parseSshDestination(host.destination);
  const args = ['-tt', '-o', 'ConnectTimeout=10', '-o', 'StrictHostKeyChecking=yes', '-o', 'ForwardAgent=no',
    '-o', 'ClearAllForwardings=yes', '-o', 'PermitLocalCommand=no', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=2'];
  if (target.user) args.push('-l', target.user);
  if (target.port !== undefined) args.push('-p', String(target.port));
  args.push('--', target.host, sshShellCommand(directory));
  return { binary: path.join(system, 'OpenSSH', 'ssh.exe'), args, label: target.normalized };
}

function sshShellCommand(directory) {
  if (directory !== null && (typeof directory !== 'string' || directory.length > 2048 ||
    !directory.startsWith('/') || /\p{Cc}/u.test(directory))) throw new Error('远程工程目录无效。');
  const enter = directory === null ? '' : "cd '" + directory.replaceAll("'", "'\"'\"'") + "' && ";
  return enter + 'exec "${SHELL:-/bin/sh}" -i';
}

function registerProjectTerminals({ ipcMain, window, fromWorkspace, locationFor }) {
  const contents = window.webContents;
  const sessions = new Map();
  let focused;

  function send(id, event) {
    if (!contents.isDestroyed()) contents.send('desktop:terminal-event', { id, ...event });
  }
  function flush(id, session) {
    if (!session.listening || session.awaiting) return;
    if (session.output) {
      const data = session.output;
      session.output = '';
      session.awaiting = true;
      send(id, { type: 'data', data });
    } else if (session.exitCode !== undefined) {
      sessions.delete(id);
      if (focused === id) focused = undefined;
      send(id, { type: 'exit', code: session.exitCode });
    }
  }
  function close(id) {
    const session = sessions.get(id);
    if (!session) return;
    sessions.delete(id);
    if (focused === id) focused = undefined;
    session.lookup.abort(new DOMException('终端已关闭。', 'AbortError'));
    for (const subscription of session.subscriptions) subscription.dispose();
    if (session.pty && session.exitCode === undefined) {
      try { session.pty.kill(); } catch {}
    }
  }
  function clear() {
    for (const id of sessions.keys()) close(id);
  }

  const actions = {
    start: async (id, projectId, remoteOrigin) => {
      if (typeof projectId !== 'string' || !identifier.test(projectId)) throw new Error('工程标识无效。');
      if (sessions.has(id) || sessions.size >= 16) throw new Error('终端数量已达上限，请先关闭不使用的终端。');
      const lookup = new AbortController();
      const session = { lookup, subscriptions: [], output: '', listening: false, awaiting: false, paused: false };
      sessions.set(id, session);
      try {
        const location = await locationFor(projectId, remoteOrigin, lookup.signal);
        lookup.signal.throwIfAborted();
        const shell = command(location);
        const pty = require('node-pty').spawn(shell.binary, shell.args, {
          cwd: shell.cwd, name: 'xterm-256color', cols: 80, rows: 24, useConptyDll: true,
          env: { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' },
        });
        session.pty = pty;
        session.subscriptions.push(pty.onData(data => {
          session.output += data;
          if (!session.paused && session.output.length >= outputLimit) {
            session.paused = true;
            pty.pause();
          }
          flush(id, session);
        }), pty.onExit(({ exitCode }) => {
          session.exitCode = exitCode;
          for (const subscription of session.subscriptions) subscription.dispose();
          flush(id, session);
        }));
        return { label: shell.label, directory: location.directory ?? '~' };
      } catch (error) {
        if (sessions.get(id) === session) close(id);
        throw error;
      }
    },
    listen: (id) => {
      const session = sessions.get(id);
      if (!session) return;
      session.listening = true;
      flush(id, session);
    },
    ack: (id) => {
      const session = sessions.get(id);
      if (!session?.awaiting) return;
      session.awaiting = false;
      flush(id, session);
      if (session.paused && session.exitCode === undefined) {
        session.paused = false;
        session.pty.resume();
      }
    },
    input: (id, data) => {
      const session = sessions.get(id);
      if (session?.exitCode === undefined && typeof data === 'string' && data.length <= 1024 * 1024) session?.pty?.write(data);
    },
    resize: (id, cols, rows) => {
      if (![cols, rows].every(n => Number.isInteger(n) && n >= 1 && n <= 1000)) return;
      const session = sessions.get(id);
      if (session?.exitCode === undefined) session?.pty?.resize(cols, rows);
    },
    focus: (id, active) => {
      if (active === true && sessions.get(id)?.pty) focused = id;
      else if (focused === id) focused = undefined;
    },
    close,
  };
  for (const [action, handler] of Object.entries(actions)) {
    ipcMain.handle(channel + action, (event, id, ...args) => {
      if (!fromWorkspace(event) || typeof id !== 'string' || !identifier.test(id)) throw new Error('无法访问工程终端。');
      return handler(id, ...args);
    });
  }
  contents.on('did-start-navigation', event => { if (event.isMainFrame && !event.isSameDocument) clear(); });
  contents.on('render-process-gone', clear);
  window.once('closed', () => {
    clear();
    for (const action of Object.keys(actions)) ipcMain.removeHandler(channel + action);
  });
  return { focused: () => focused !== undefined };
}

module.exports = { registerProjectTerminals, sshTerminalLocation, sshShellCommand };
