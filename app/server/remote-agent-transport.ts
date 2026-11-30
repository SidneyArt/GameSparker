import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import type { Readable, Writable } from 'node:stream';
import { unlimitedAssetBytes } from './asset-size-policy.ts';
import { AppError } from './config.ts';
import { imageTaskTimeout, interactiveTurnStopTimeout, interactiveTurnTimeout } from './agent-deadline.ts';

export type AgentHostMethod = 'settings' | 'describe' | 'turn' | 'steer' | 'goal' | 'model' | 'blender' | 'blenderList' | 'skills' | 'writeAsset' | 'changeAsset' | 'repository';
type TransportEvent = 'text' | 'streamText' | 'commentary' | 'thinking' | 'tool' | 'thread' | 'steerReady' | 'activity' | 'goal' | 'goalReady' | 'subagent' | 'inputCancelled';
type TransportCall = 'tool' | 'validation' | 'candidate' | 'approval' | 'image' | 'input';
type Launch = (args: string[]) => ChildProcessWithoutNullStreams;

export interface AgentHostRequestOptions {
  signal?: AbortSignal;
  onEvent?: (event: TransportEvent, value: unknown) => void | Promise<void>;
  onCall?: (call: TransportCall, name: string | undefined, value: unknown) => Promise<unknown>;
}

export interface AgentHostTransport {
  request<T>(destination: string, method: AgentHostMethod, params: unknown, options?: AgentHostRequestOptions): Promise<T>;
}

interface Pending {
  method: AgentHostMethod;
  options: AgentHostRequestOptions;
  reply: PromiseWithResolvers<unknown>;
  work: Promise<void>;
  callIds: Set<string>;
  finishing: boolean;
  cancellation?: { reason: unknown; deadline: ReturnType<typeof setTimeout> };
  cleanup: () => void;
}

const maxFrameBytes = 64 * 1024 ** 2;
const maxQueuedBytes = 2 * maxFrameBytes;
const maxQueuedFrames = 2048;
const maxConcurrent = 32;
const idleTimeout = 15 * 60_000;
const remoteCommand = [
  'export PATH="$HOME/.local/bin:$PATH"',
  'launcher="$HOME/.config/gamesparker/agent-launch"',
  'if [ -x "$launcher" ]; then exec "$launcher"; fi',
  'worker="$HOME/.local/share/gamesparker/app/server/remote-agent-worker.ts"',
  'if [ ! -r "$worker" ]; then echo GS_WORKER_MISSING >&2; exit 78; fi',
  'exec node --env-file-if-exists="$HOME/.config/gamesparker/production.env" "$worker"',
].join('; ');

function target(destination: string, unlimitedAssets: boolean) {
  const invalid = () => new AppError(400, 'SSH 主机地址无效。');
  if (typeof destination !== 'string' || destination.length > 512) throw invalid();
  const value = destination.trim();
  const match = /^ssh:\/\//i.test(value)
    ? /^ssh:\/\/(?:([a-z0-9_.-]+)@)?(\[[a-f0-9:]+\]|[a-z0-9_.-]+)(?::(\d{1,5}))?\/?$/i.exec(value)
    : /^(?:([a-z0-9_.-]+)@)?(\[[a-f0-9:]+\]|[a-z0-9_.-]+|[a-f0-9:]+)$/i.exec(value);
  if (!match) throw invalid();
  const [, user, namedHost, rawPort] = match;
  const host = namedHost.startsWith('[') ? namedHost.slice(1, -1) : namedHost;
  const port = rawPort === undefined ? undefined : Number(rawPort);
  if (user?.startsWith('-') || !(/^[a-z0-9][a-z0-9_.-]*$/i.test(host) || isIP(host) === 6)
    || (port !== undefined && (port < 1 || port > 65535))) throw invalid();

  // OpenSSH aliases are case sensitive, and an explicit port overrides ssh_config.
  const key = JSON.stringify([host, user, port, unlimitedAssets]);
  const args = ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ForwardAgent=no',
    '-o', 'ClearAllForwardings=yes', '-o', 'PermitLocalCommand=no', '-o', 'ConnectTimeout=10',
    '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=2'];
  if (user) args.push('-l', user);
  if (port !== undefined) args.push('-p', String(port));
  args.push('--', host, unlimitedAssets ? 'export GAMESPARKER_SSH_UNLIMITED_ASSETS=true; ' + remoteCommand : remoteCommand);
  return { key, args };
}

function protocolError() { return new AppError(502, '远程 Agent 返回了无效的响应。'); }
function connectionError() { return new AppError(503, '远程 Agent 连接已中断，请检查 SSH 和远程 Agent 的安装状态。'); }
function closedError() { return new AppError(503, '远程 Agent 连接正在关闭。'); }

function packet(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  throw protocolError();
}

function shortMessage(value: string) {
  return value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').trim().slice(0, 1600);
}

function errorStatus(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 400 && value <= 599;
}

function workerError(value: unknown) {
  const error = packet(value);
  if (!errorStatus(error.status) || typeof error.message !== 'string') throw protocolError();
  return new AppError(error.status, shortMessage(error.message) || '远程 Agent 请求失败。');
}

function callbackError(error: unknown) {
  if (error instanceof AppError && errorStatus(error.statusCode)) {
    return { status: error.statusCode, message: shortMessage(error.message).slice(0, 1000) || '远程工具调用失败。' };
  }
  return { status: 500, message: '工作区无法处理该远程工具调用。' };
}

export class AgentHostConnection {
  private readonly input: Writable;
  private readonly onClosed: () => void;
  private readonly disconnect: () => AppError;
  private readonly idleDuration: number | null;
  private readonly unlimitedAssets: boolean;
  private readonly pending = new Map<string, Pending>();
  private parts: Buffer[] = [];
  private frameBytes = 0;
  private queuedBytes = 0;
  private queuedFrames = 0;
  private idle?: ReturnType<typeof setTimeout>;
  closed = false;

  constructor(input: Writable, output: Readable, onClosed: () => void, disconnect = connectionError, idleDuration: number | null = idleTimeout, unlimitedAssets = false) {
    this.input = input;
    this.onClosed = onClosed;
    this.disconnect = disconnect;
    this.idleDuration = idleDuration;
    this.unlimitedAssets = unlimitedAssets;
    output.on('data', (chunk: Buffer) => this.consume(chunk));
    output.once('end', () => this.close());
    output.on('error', () => this.close());
    input.on('error', () => this.close());
  }

  async request<T>(method: AgentHostMethod, params: unknown, options: AgentHostRequestOptions = {}): Promise<T> {
    options.signal?.throwIfAborted();
    if (this.closed) throw this.disconnect();
    clearTimeout(this.idle);
    const id = randomUUID();
    const reply = Promise.withResolvers<unknown>();
    const abort = () => this.cancel(id, options.signal?.reason);
    const duration = method === 'turn' ? interactiveTurnTimeout + 30_000
      : method === 'model' || method === 'blender' ? imageTaskTimeout + 30_000 : 45_000;
    const timeout = setTimeout(() => this.cancel(id, new AppError(504, '远程 Agent 请求超时。')), duration);
    timeout.unref();
    options.signal?.addEventListener('abort', abort, { once: true });
    this.pending.set(id, {
      method, options, reply, work: Promise.resolve(), callIds: new Set(), finishing: false, cleanup: () => {
        clearTimeout(timeout);
        options.signal?.removeEventListener('abort', abort);
      },
    });
    try { this.send({ id, method, params: params ?? null }); }
    catch (error) { this.finish(id, error ?? protocolError()); }
    return await reply.promise as T;
  }

  private cancel(id: string, reason: unknown) {
    const request = this.pending.get(id);
    if (!request || request.cancellation) return;
    const cause = reason ?? new AppError(499, '远程任务已取消。');
    if (request.method === 'turn') {
      // Keep this turn admitted until the remote worker exits it or its connection closes.
      const deadline = setTimeout(() => this.close(), interactiveTurnStopTimeout);
      deadline.unref();
      request.cancellation = { reason: cause, deadline };
    } else this.finish(id, cause);
    try { this.send({ cancel: id }); }
    catch { this.close(); }
  }

  private finish(id: string, error: unknown, result?: unknown) {
    const request = this.pending.get(id);
    if (!request) return false;
    this.pending.delete(id);
    request.cleanup();
    if (request.cancellation) {
      clearTimeout(request.cancellation.deadline);
      error = request.cancellation.reason;
    }
    if (error === undefined) request.reply.resolve(result);
    else request.reply.reject(error);
    if (!this.pending.size && !this.closed && this.idleDuration !== null) {
      this.idle = setTimeout(() => this.close(), this.idleDuration);
      this.idle.unref();
    }
    return true;
  }

  private send(value: object) {
    if (this.closed || this.input.destroyed) throw this.disconnect();
    const wire = JSON.stringify(value) + '\n';
    const bytes = Buffer.byteLength(wire);
    if (!this.unlimitedAssets && bytes > maxFrameBytes) throw new AppError(413, '远程 Agent 请求超出大小限制。');
    if (!this.unlimitedAssets && this.input.writableLength + bytes > maxQueuedBytes) {
      this.close(new AppError(503, '远程 Agent 连接暂时繁忙。'));
      throw this.disconnect();
    }
    this.input.write(wire);
  }

  private consume(chunk: Buffer) {
    try {
      let offset = 0;
      while (!this.closed && offset < chunk.length) {
        const newline = chunk.indexOf(10, offset);
        const end = newline < 0 ? chunk.length : newline;
        const part = chunk.subarray(offset, end);
        this.frameBytes += part.length;
        if (!this.unlimitedAssets && this.frameBytes >= maxFrameBytes) throw new AppError(502, '远程 Agent 响应超出大小限制。');
        if (part.length) this.parts.push(part);
        if (newline < 0) break;
        const line = Buffer.concat(this.parts, this.frameBytes);
        this.parts = [];
        const bytes = this.frameBytes;
        this.frameBytes = 0;
        this.receive(packet(JSON.parse(line.toString('utf8'))), bytes);
        offset = newline + 1;
      }
    } catch (error) { this.close(error instanceof AppError ? error : protocolError()); }
  }

  private enqueue(id: string, request: Pending, bytes: number, work: () => void | Promise<void>) {
    if ((!this.unlimitedAssets && this.queuedBytes + bytes > maxQueuedBytes) || this.queuedFrames >= maxQueuedFrames) {
      throw new AppError(502, '远程 Agent 响应积压过多。');
    }
    this.queuedBytes += bytes;
    this.queuedFrames++;
    request.work = request.work.then(async () => {
      if (this.pending.get(id) === request) await work();
    }).catch(error => this.cancel(id, error ?? protocolError())).finally(() => {
      this.queuedBytes -= bytes;
      this.queuedFrames--;
    });
  }

  private receive(message: Record<string, unknown>, bytes: number) {
    if (typeof message.id === 'string') {
      const request = this.pending.get(message.id);
      if (!request) return;
      if (request.finishing || Object.hasOwn(message, 'result') === Object.hasOwn(message, 'error')) throw protocolError();
      request.finishing = true;
      const id = message.id;
      const error = Object.hasOwn(message, 'error') ? workerError(message.error) : undefined;
      this.enqueue(id, request, bytes, () => { this.finish(id, error, message.result); });
      return;
    }

    if (typeof message.requestId !== 'string') throw protocolError();
    const id = message.requestId;
    const request = this.pending.get(id);
    if (typeof message.callId === 'string') {
      const { call, name, value, callId } = message;
      if (!callId || callId.length > 128 || (call !== 'tool' && call !== 'validation' && call !== 'candidate' && call !== 'approval' && call !== 'image' && call !== 'input')
        || (name !== undefined && (typeof name !== 'string' || name.length > 128))) throw protocolError();
      if (!request || request.cancellation) {
        this.send({ callId, error: { status: 410, message: '此 Agent 请求已结束。' } });
        return;
      }
      if (request.finishing || request.callIds.has(callId) || request.callIds.size >= 256) throw protocolError();
      request.callIds.add(callId);
      const respond = async () => {
        try {
          let response;
          try {
            if (request.cancellation) throw new AppError(410, '此 Agent 请求已结束。');
            if (!request.options.onCall) throw new AppError(403, '此请求不接受远程工具调用。');
            response = { callId, result: await request.options.onCall(call, name, value) ?? null };
          } catch (error) { response = { callId, error: callbackError(error) }; }
          if (this.pending.has(id)) this.send(response);
        } finally { request.callIds.delete(callId); }
      };
      // A native question can resolve while other output and tool requests continue.
      if (call === 'input') {
        if (bytes > 256 * 1024) throw protocolError();
        void respond().catch(error => this.cancel(id, error));
      } else this.enqueue(id, request, bytes, respond);
      return;
    }

    const event = message.event;
    if (event !== 'text' && event !== 'streamText' && event !== 'commentary' && event !== 'thinking' && event !== 'tool'
      && event !== 'thread' && event !== 'steerReady' && event !== 'activity' && event !== 'goal' && event !== 'goalReady'
      && event !== 'subagent' && event !== 'inputCancelled') throw protocolError();
    if (!request) return;
    if (request.finishing) throw protocolError();
    if (event === 'inputCancelled' && !request.cancellation) {
      void Promise.resolve(request.options.onEvent?.(event, message.value)).catch(error => this.cancel(id, error));
    } else if (!request.cancellation) this.enqueue(id, request, bytes, () => {
      if (!request.cancellation) return request.options.onEvent?.(event, message.value);
    });
  }

  close(error = this.disconnect()) {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.idle);
    this.parts = [];
    this.frameBytes = 0;
    for (const id of this.pending.keys()) this.finish(id, error);
    this.onClosed();
  }
}

export function connectAgentProcess(child: ChildProcessWithoutNullStreams, onClosed: () => void,
  disconnect = connectionError, notFound = '协调服务未找到 OpenSSH 客户端。', unlimitedAssets = false) {
  let diagnostic = '';
  child.stderr.on('data', (chunk: Buffer) => { diagnostic = (diagnostic + chunk.toString()).slice(-512); });
  const failure = () => diagnostic.includes('GS_WORKER_MISSING')
    ? new AppError(503, 'SSH 已连接，请在目标主机运行工作区安装脚本，安装 Game Sparker 的 Agent 运行环境。') : disconnect();
  const connection = new AgentHostConnection(child.stdin, child.stdout, () => {
    onClosed();
    child.stdin.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }, failure, undefined, unlimitedAssets);
  child.once('exit', () => connection.close());
  child.once('error', (error: NodeJS.ErrnoException) => connection.close(error.code === 'ENOENT'
    ? new AppError(503, notFound) : disconnect()));
  return connection;
}

const launchSsh: Launch = args => spawn('ssh', args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });

export class RemoteAgentTransport implements AgentHostTransport {
  private readonly launch: Launch;
  private readonly connections = new Map<string, AgentHostConnection>();
  private active = 0;
  private closed = false;

  constructor(launch: Launch = launchSsh) { this.launch = launch; }

  async request<T>(destination: string, method: AgentHostMethod, params: unknown, options: AgentHostRequestOptions = {}): Promise<T> {
    options.signal?.throwIfAborted();
    if (this.closed) throw closedError();
    if (method !== 'settings' && method !== 'describe' && method !== 'turn' && method !== 'steer' && method !== 'model' &&
      method !== 'blender' && method !== 'blenderList' && method !== 'skills' && method !== 'goal') throw new AppError(400, '远程 Agent 操作无效。');
    const unlimitedAssets = unlimitedAssetBytes();
    const { key, args } = target(destination, unlimitedAssets);
    if (this.active >= maxConcurrent) throw new AppError(503, '远程 Agent 请求过多，请稍后重试。');
    let connection = this.connections.get(key);
    if (!connection) {
      if (this.connections.size >= maxConcurrent) throw new AppError(503, '远程 Agent 连接过多，请稍后重试。');
      let child;
      try { child = this.launch(args); }
      catch { throw connectionError(); }
      connection = connectAgentProcess(child, () => this.connections.delete(key), undefined, undefined, unlimitedAssets);
      this.connections.set(key, connection);
    }
    this.active++;
    try { return await connection.request<T>(method, params, options); }
    finally { this.active--; }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const connection of this.connections.values()) connection.close(closedError());
  }
}
