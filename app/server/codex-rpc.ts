import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { unlimitedAssetBytes } from './asset-size-policy.ts';
import type { Config } from './config.ts';

type Message = { id?: number | string; method?: string; params?: unknown; result?: unknown; error?: { code?: number; message?: string } };
type Handler = (method: string, params: unknown, id: number | string) => Promise<unknown>;

export function codexEnvironment() {
  const allowed = new Set(['home', 'user', 'logname', 'path', 'lang', 'lc_all', 'tmpdir', 'codex_home', 'xdg_config_home',
    'xdg_runtime_dir', 'ssl_cert_file', 'ssl_cert_dir', 'systemroot', 'userprofile', 'temp', 'tmp', 'appdata', 'localappdata', 'comspec']);
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.has(key.toLowerCase())));
}

export class RpcError extends Error {
  readonly code?: number;
  constructor(message: string, code?: number) { super(message); this.code = code; }
}

export class StdioRpc {
  readonly exited: Promise<never>;
  readonly environment: NodeJS.ProcessEnv;
  private readonly name: string;
  private readonly jsonrpc?: '2.0';
  private child;
  private reader;
  private pending = new Map<number, ReturnType<typeof Promise.withResolvers<unknown>>>();
  private end = Promise.withResolvers<never>();
  private sequence = 0;
  closed = false;
  unlimitedAssetFrames = unlimitedAssetBytes();
  notify?: (method: string, params: unknown) => void;
  observe?: (method: string, params: unknown) => void;
  handle?: Handler;

  constructor(command: string, args: string[], cwd: string, environment: NodeJS.ProcessEnv, name: string, jsonrpc?: '2.0') {
    this.environment = environment;
    this.name = name;
    this.jsonrpc = jsonrpc;
    this.exited = this.end.promise;
    void this.exited.catch(() => {});
    this.child = spawn(command, args, {
      cwd, env: environment, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    });
    this.child.stderr.resume();
    this.reader = createInterface({ input: this.child.stdout });
    this.reader.on('line', line => this.receive(line));
    this.child.once('error', cause => this.close(cause));
    this.child.stdin.on('error', cause => this.close(cause));
    this.child.once('exit', (code, signal) => this.close(new Error(`${this.name} 已退出（${code ?? signal}）。`)));
  }

  private receive(line: string) {
    if (this.closed) return;
    try {
      if (!this.unlimitedAssetFrames && line.length > 36 * 1024 ** 2) throw new Error(`${this.name} 响应超出大小限制。`);
      const message = JSON.parse(line) as Message;
      if (message.method && message.id !== undefined) {
        const handler = this.handle;
        void Promise.resolve().then(() => {
          if (!handler) throw new Error('此会话仅接受注册的工作区工具调用。');
          return handler(message.method!, message.params, message.id!);
        }).then(
          result => this.send({ id: message.id, result }),
          error => this.send({ id: message.id, error: { code: -32601, message: String(error).slice(0, 300) } }),
        );
      } else if (message.method) {
        this.observe?.(message.method, message.params);
        this.notify?.(message.method, message.params);
      } else if (typeof message.id === 'number') {
        const pending = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) pending?.reject(new RpcError(message.error.message ?? `${this.name} 请求失败。`, message.error.code));
        else pending?.resolve(message.result);
      }
    } catch (error) { this.close(error); }
  }

  send(message: object) {
    if (!this.closed) this.child.stdin.write(JSON.stringify({ jsonrpc: this.jsonrpc, ...message }) + '\n');
  }

  async request<T>(method: string, params: object, signal = AbortSignal.timeout(20_000)): Promise<T> {
    signal.throwIfAborted();
    if (this.closed) return this.exited;
    const id = ++this.sequence;
    const pending = Promise.withResolvers<unknown>();
    const abort = () => pending.reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    this.pending.set(id, pending);
    try {
      this.send({ id, method, params });
      return await pending.promise as T;
    } finally {
      this.pending.delete(id);
      signal.removeEventListener('abort', abort);
    }
  }

  close(reason: unknown = new Error(`${this.name} 连接已关闭。`)) {
    if (this.closed) return;
    this.closed = true;
    for (const request of this.pending.values()) request.reject(reason);
    this.pending.clear();
    this.end.reject(reason);
    this.reader.close();
    if (this.child.exitCode === null) this.child.kill();
  }
}

export class CodexRpc extends StdioRpc {
  supportsTurnContext = false;
  supportsGoals = false;
  private readonly goals: boolean;

  constructor(config: Config, cwd: string, goals = false) {
    super(config.codexBin, ['app-server', '--listen', 'stdio://', ...(goals ? ['--enable', 'goals'] : [])], cwd, codexEnvironment(), 'Codex App Server');
    this.goals = goals;
  }

  async initialize(name: string) {
    const { userAgent } = await this.request<{ userAgent?: string }>('initialize', {
      clientInfo: { name, version: '1.0.0' }, capabilities: { experimentalApi: true },
    });
    // App Server first exposed turn/start.additionalContext in Codex 0.135.
    const version = userAgent?.match(/^[^\s/]+\/(\d+)\.(\d+)\.\d+/);
    this.supportsTurnContext = Boolean(version && (Number(version[1]) > 0 || Number(version[2]) >= 135));
    this.supportsGoals = this.goals && Boolean(version && (Number(version[1]) > 0 || Number(version[2]) >= 128));
    this.send({ method: 'initialized', params: {} });
  }
}

export async function scopedCodexConfig(rpc: CodexRpc, cwd: string, image: boolean, shell = false, signal?: AbortSignal,
  interaction: { subagents?: boolean; input?: boolean } = {}) {
  const current = await rpc.request<{ config?: { mcp_servers?: Record<string, unknown>; features?: Record<string, unknown> } }>('config/read', { cwd }, signal);
  const config: Record<string, unknown> = {
    'features.image_generation': image, 'features.shell_tool': shell, 'features.unified_exec': shell,
    'features.shell_snapshot': false, 'features.multi_agent': Boolean(interaction.subagents),
    'features.multi_agent_v2': Boolean(interaction.subagents && current.config?.features?.multi_agent_v2 === true),
    'features.code_mode': false, 'features.plugins': false, web_search: 'disabled', notify: [], project_root_markers: [],
  };
  if (interaction.input) config['features.default_mode_request_user_input'] = true;
  for (const name of Object.keys(current.config?.mcp_servers ?? {})) config[`mcp_servers.${name}.enabled`] = false;
  return config;
}
