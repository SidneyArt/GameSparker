import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { copyFile, mkdir, mkdtempDisposable, readFile, rename, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import ssh2 from 'ssh2';
import type { ClientChannel } from 'ssh2';
import { z } from 'zod';
import type { ProjectLocation } from '../shared/contracts.ts';
import { AppError } from './config.ts';
import type { Executor } from './database.ts';
import { sha256, type FileByteRange } from './files.ts';
import type { HostDirectoryTransport } from './host-directory.ts';
import type { StudioModelForward, StudioNetwork } from './studio-network.ts';

interface Remote { host: string; user?: string; port?: number; normalized: string }
interface HostRecord { destination: string; name: string; hostKey: string }
const run = promisify(execFile);
const environment = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ProgramData: process.env.ProgramData, LC_ALL: 'C' };
const keyPattern = /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)) ([A-Za-z0-9+/]{32,4096}={0,2})(?:\s+[^\r\n]*)?$/;
const { parseSshDestination, sshOperation } = createRequire(import.meta.url)('../desktop/project-ssh.cjs') as {
  parseSshDestination(value: string): Remote;
  sshOperation(destination: string, operation: string, payload: object, native: false, range: FileByteRange | undefined,
    unlimitedAssets: false, transport: { args: string[]; env: NodeJS.ProcessEnv }): Promise<unknown>;
};
const { sshShellCommand } = createRequire(import.meta.url)('../desktop/project-terminals.cjs') as { sshShellCommand(directory: string): string };

function target(value: string) {
  try {
    const host = parseSshDestination(value);
    if (host.user) {
      const lower = host.host.toLowerCase();
      const name = host.user + '@' + (isIP(lower) === 6 ? '[' + lower + ']' : lower);
      return { ...host, host: lower, normalized: host.port && host.port !== 22 ? `ssh://${name}:${host.port}` : name };
    }
  } catch { /* Use the same form feedback for invalid and incomplete destinations. */ }
  throw new AppError(400, '请填写 SSH 用户名和地址，例如 ssh://user@host:22。');
}

function fingerprint(key: string) {
  const encoded = key.split(' ')[1];
  return 'SHA256:' + Buffer.from(sha256(Buffer.from(encoded, 'base64')), 'hex').toString('base64').replace(/=+$/, '');
}

const endpoint = (host: Remote) => new URL(`ssh://${isIP(host.host) === 6 ? '[' + host.host + ']' : host.host}:${host.port ?? 22}/`);

export class StudioSsh {
  private readonly db: Executor;
  private readonly network: StudioNetwork;
  private readonly root: string;
  private readonly keys = new Map<string, Promise<{ file: string; publicKey: string }>>();
  private readonly profiles = new Map<string, HostRecord>();
  private active = 0;

  constructor(db: Executor, network: StudioNetwork, root: string) { this.db = db; this.network = network; this.root = root; }

  async load() {
    // Project writes already own Studio's database connection when they invoke SSH.
    const { rows } = await this.db.query<HostRecord & { login: string }>('SELECT login,destination,name,host_key AS "hostKey" FROM studio_ssh_hosts');
    for (const { login, ...record } of rows) this.profiles.set(this.keyFor(login, record.destination), record);
  }

  private keyFor(login: string, address: string) { return login + '\0' + address; }

  private reserve() {
    if (this.active >= 8) throw new AppError(429, 'SSH 连接较多，请稍后重试。');
    this.active++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active--;
    };
  }

  private async limit<T>(work: () => Promise<T>) {
    const release = this.reserve();
    try { return await work(); }
    finally { release(); }
  }

  async list(login: string) {
    return (await this.db.query<{ destination: string; name: string }>(
      'SELECT destination,name FROM studio_ssh_hosts WHERE login=$1 ORDER BY name,destination', [login])).rows;
  }

  async record(login: string, destination: string) {
    const address = target(destination).normalized;
    const row = this.profiles.get(this.keyFor(login, address));
    if (!row) throw new AppError(404, '请先在主机管理里连接此 SSH 主机。');
    return row;
  }

  private key(login: string) {
    const existing = this.keys.get(login);
    if (existing) return existing;
    const pending = this.prepareKey(login);
    this.keys.set(login, pending);
    void pending.catch(() => { if (this.keys.get(login) === pending) this.keys.delete(login); });
    return pending;
  }

  private async prepareKey(login: string) {
    const directory = join(this.root, 'ssh', sha256(login));
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const file = join(directory, 'identity');
    try { return { file, publicKey: (await readFile(file + '.pub', 'utf8')).trim() }; }
    catch (cause) { if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause; }
    await using scratch = await mkdtempDisposable(join(directory, 'key-'));
    const generated = join(scratch.path, 'identity');
    try {
      await run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'GameSparker-Studio', '-f', generated],
        { env: environment, windowsHide: true, timeout: 6000 });
      await rename(generated, file);
      await copyFile(generated + '.pub', file + '.pub');
    } catch { throw new AppError(503, '无法生成此工作区会话的 SSH 密钥。'); }
    return { file, publicKey: (await readFile(file + '.pub', 'utf8')).trim() };
  }

  async publicKey(login: string) { return (await this.key(login)).publicKey; }

  private async hostKey(host: Remote, entered: string, address: string) {
    const direct = keyPattern.exec(entered.trim());
    if (direct) return direct[1] + ' ' + direct[2];
    if (!/^SHA256:[A-Za-z0-9+/]{43}=?$/.test(entered)) throw new AppError(400, '请填写 SSH 主机公钥或 SHA256 指纹。');
    const { stdout } = await run('ssh-keyscan', ['-T', '4', '-p', String(host.port ?? 22), address],
      { env: environment, windowsHide: true, timeout: 5500, maxBuffer: 24 * 1024 }).catch(() => ({ stdout: '' }));
    const keys = stdout.split(/\r?\n/).filter(line => !line.startsWith('#')).map(line => line.slice(line.indexOf(' ') + 1).trim());
    const verified = keys.find(key => keyPattern.test(key) && fingerprint(key) === entered.replace(/=+$/, ''));
    if (!verified) throw new AppError(400, 'SSH 主机指纹与输入不一致。');
    return verified;
  }

  async withProfile<T>(login: string, host: Remote, record: HostRecord, work: (options: string[], address: string) => Promise<T>, pinned?: string): Promise<T> {
    const address = pinned ?? (await this.network.pin(endpoint(host), ['ssh:'])).address;
    const alias = 'studio-' + sha256(record.destination).slice(0, 24);
    const { file } = await this.key(login);
    await using scratch = await mkdtempDisposable(join(this.root, 'ssh-known-'));
    const knownHosts = join(scratch.path, 'known_hosts');
    await writeFile(knownHosts, alias + ' ' + record.hostKey + '\n', { mode: 0o600 });
    const options = ['-F', 'none', '-T', '-p', String(host.port ?? 22), '-l', host.user!, '-i', file,
      '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'IdentityAgent=none', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=8',
      '-o', 'ForwardAgent=no', '-o', 'ClearAllForwardings=yes', '-o', 'PermitLocalCommand=no', '-o', 'ProxyCommand=none',
      '-o', 'ServerAliveInterval=10', '-o', 'ServerAliveCountMax=2', '-o', 'UpdateHostKeys=no',
      '-o', 'GlobalKnownHostsFile=none', '-o', 'UserKnownHostsFile="' + knownHosts.replaceAll('\\', '/') + '"',
      '-o', 'HostKeyAlias=' + alias];
    return await work(options, address);
  }

  private operate(login: string, record: HostRecord, location: ProjectLocation, operation: string, payload: Record<string, unknown>,
    range?: FileByteRange, pinned?: string) {
    return this.withProfile(login, target(record.destination), record, async (options, address) => {
      try {
        return await sshOperation(record.destination, operation, { ...payload, directory: location.directory }, false, range, false,
          { args: [...options, '--', address], env: environment });
      } catch (cause) {
        const error = cause as Error & { statusCode?: number };
        throw new AppError(error.statusCode ?? 503, error.message === 'SSH 连接失败。'
          ? 'SSH 连接失败。请确认主机指纹、公钥授权和 Python 3。' : error.message);
      }
    }, pinned);
  }

  transport(login: string): HostDirectoryTransport {
    return async (location, operation, payload, range) => {
      if (location.host.kind !== 'ssh') throw new AppError(400, '请选择 SSH 主机。');
      const record = await this.record(login, location.host.destination);
      return this.limit(() => this.operate(login, record, location, operation, payload, range));
    };
  }

  private async clientOptions(login: string, host: Remote, record: HostRecord) {
    const [pinned, key] = await Promise.all([this.network.pin(endpoint(host), ['ssh:']), this.key(login)]);
    const expected = Buffer.from(record.hostKey.split(' ')[1], 'base64');
    return { host: pinned.address, port: host.port ?? 22, username: host.user, privateKey: await readFile(key.file),
      hostVerifier: (candidate: Buffer) => candidate.equals(expected), readyTimeout: 10_000, keepaliveInterval: 10_000, keepaliveCountMax: 2 };
  }

  modelForward(login: string, destination: string): StudioModelForward {
    return async (port, signal) => {
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new AppError(400, '模型服务端口无效。');
      const record = await this.record(login, destination);
      const options = await this.clientOptions(login, target(record.destination), record);
      signal.throwIfAborted();
      const release = this.reserve();
      const client = new ssh2.Client();
      const failure = () => new AppError(503, '无法通过 SSH 连接主机本机模型，请检查服务端口和 SSH 转发配置。');
      try {
        return await new Promise<ClientChannel>((resolve, reject) => {
          const abort = () => { client.destroy(); reject(signal.reason); };
          const fail = () => { client.destroy(); reject(failure()); };
          const timeout = setTimeout(fail, 12_000);
          signal.addEventListener('abort', abort, { once: true });
          client.on('error', fail);
          client.once('close', () => { clearTimeout(timeout); signal.removeEventListener('abort', abort); release(); reject(failure()); });
          client.once('ready', () => client.forwardOut('127.0.0.1', 0, '127.0.0.1', port, (error, stream) => {
            clearTimeout(timeout);
            if (error) { fail(); return; }
            stream.on('error', () => client.destroy());
            stream.once('close', () => client.destroy());
            resolve(stream);
          }));
          try { client.connect(options); }
          catch { clearTimeout(timeout); signal.removeEventListener('abort', abort); fail(); }
        });
      } catch (cause) { release(); throw cause; }
    };
  }

  async terminal(login: string, location: ProjectLocation, signal: AbortSignal) {
    if (location.host.kind !== 'ssh') throw new AppError(400, '请选择 SSH 主机。');
    const record = await this.record(login, location.host.destination);
    const host = target(record.destination);
    let command: string;
    try { command = sshShellCommand(location.directory); }
    catch { throw new AppError(400, '远程工程目录无效。'); }
    const options = await this.clientOptions(login, host, record);
    signal.throwIfAborted();
    const client = new ssh2.Client();
    const failure = () => new AppError(503, '无法打开 SSH 终端。请检查主机连接和公钥授权。');
    const channel = await new Promise<ClientChannel>((resolve, reject) => {
      const abort = () => { client.destroy(); reject(signal.reason); };
      signal.addEventListener('abort', abort, { once: true });
      client.once('close', () => { signal.removeEventListener('abort', abort); reject(failure()); });
      client.on('error', () => { client.destroy(); reject(failure()); });
      client.once('ready', () => client.exec(command, { pty: { term: 'xterm-256color', cols: 80, rows: 24 } }, (error, stream) => {
        if (error) { client.destroy(); reject(failure()); }
        else resolve(stream);
      }));
      client.connect(options);
    });
    return { channel, label: record.destination, directory: location.directory };
  }

  async git<T>(login: string, url: URL, work: (env: NodeJS.ProcessEnv) => Promise<T>) {
    const host = target(`ssh://${url.username}@${url.host}`);
    const profile = await this.record(login, host.normalized);
    const quote = (arg: string) => "'" + arg.replaceAll("'", "'\\''") + "'";
    const executable = process.platform === 'win32' && environment.SystemRoot
      ? join(environment.SystemRoot, 'System32', 'OpenSSH', 'ssh.exe').replaceAll('\\', '/') : 'ssh';
    return this.limit(() => this.withProfile(login, host, profile, (options, address) => work({
      ProgramData: environment.ProgramData, GIT_ALLOW_PROTOCOL: 'ssh', GIT_SSH_VARIANT: 'ssh',
      GIT_SSH_COMMAND: [executable, ...options, '-o', 'Hostname=' + address].map(quote).join(' '),
    })));
  }

  async save(login: string, value: { destination: string; name: string; hostKey?: string }) {
    const host = target(value.destination);
    const destination = host.normalized;
    return this.limit(async () => {
      const pinned = (await this.network.pin(endpoint(host), ['ssh:'])).address;
      const previous = await this.record(login, destination).catch(error => {
        if (!(error instanceof AppError) || error.statusCode !== 404) throw error;
      });
      const hostKey = value.hostKey ? await this.hostKey(host, value.hostKey, pinned) : previous?.hostKey;
      if (!hostKey) throw new AppError(400, '请输入 SSH 主机指纹。');
      const record = { destination, name: value.name || destination, hostKey };
      const result = await this.operate(login, record, { host: { kind: 'ssh', destination }, directory: '/', svnUrl: null }, 'probe', {}, undefined, pinned);
      await this.db.query(`INSERT INTO studio_ssh_hosts(login,destination,name,host_key) VALUES($1,$2,$3,$4)
        ON CONFLICT(login,destination) DO UPDATE SET name=EXCLUDED.name,host_key=EXCLUDED.host_key`,
        [login, destination, record.name, hostKey]);
      this.profiles.set(this.keyFor(login, destination), record);
      return { destination, name: record.name, fingerprint: fingerprint(hostKey), hostname: (result as { hostname?: string }).hostname };
    });
  }

  async remove(login: string, value: string) {
    const { destination } = await this.record(login, value);
    const { rowCount } = await this.db.query(`DELETE FROM studio_ssh_hosts WHERE login=$1 AND destination=$2 AND NOT EXISTS(
      SELECT 1 FROM projects WHERE created_by=$1 AND location->'host'->>'destination'=$2)`, [login, destination]);
    if (!rowCount) throw new AppError(409, '请先移除绑定到此主机的工程。');
    this.profiles.delete(this.keyFor(login, destination));
  }
}

export function studioSshRoutes(app: FastifyInstance, ssh: StudioSsh, identity: (request: FastifyRequest) => string) {
  const address = z.object({ destination: z.string().trim().min(1).max(512) });
  app.get('/api/hosts/ssh-key', async request => ({ publicKey: await ssh.publicKey(identity(request)) }));
  app.put('/api/hosts/ssh', { bodyLimit: 12 * 1024 }, async request => {
    const input = address.extend({ name: z.string().trim().max(80), hostKey: z.string().trim().max(4500).optional() }).parse(request.body);
    return ssh.save(identity(request), input);
  });
  app.delete('/api/hosts/ssh', async (request, reply) => {
    await ssh.remove(identity(request), address.parse(request.body).destination);
    return reply.code(204).send();
  });
  app.post('/api/hosts/check', async request => {
    const login = identity(request);
    const { destination } = address.parse(request.body);
    return ssh.transport(login)({ host: { kind: 'ssh', destination }, directory: '/', svnUrl: null }, 'probe', {});
  });
  app.post('/api/host-directories/browse', { bodyLimit: 8 * 1024 }, async request => {
    const login = identity(request);
    const { host, directory } = z.object({ host: address.extend({ kind: z.literal('ssh') }), directory: z.string().max(2048).optional() }).parse(request.body);
    return ssh.transport(login)({ host, directory: directory || '~', svnUrl: null }, 'browse', {});
  });
}
