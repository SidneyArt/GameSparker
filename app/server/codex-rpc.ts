import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Config } from './config.ts';

type Message = { id?: number | string; method?: string; params?: unknown; result?: unknown; error?: { message?: string } };
type Handler = (method: string, params: unknown) => Promise<unknown>;

export function codexEnvironment() {
  const allowed = new Set(['HOME', 'USER', 'LOGNAME', 'PATH', 'LANG', 'LC_ALL', 'TMPDIR', 'CODEX_HOME', 'XDG_CONFIG_HOME',
    'XDG_RUNTIME_DIR', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'SystemRoot', 'USERPROFILE', 'TEMP']);
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.has(key)));
}

export class CodexRpc {
  readonly environment = codexEnvironment();
  readonly exited: Promise<never>;
  private child;
  private reader;
  private pending = new Map<number, ReturnType<typeof Promise.withResolvers<unknown>>>();
  private end = Promise.withResolvers<never>();
  private sequence = 0;
  closed = false;
  notify?: (method: string, params: unknown) => void;
  observe?: (method: string, params: unknown) => void;
  handle?: Handler;

  constructor(config: Config, cwd: string) {
    this.exited = this.end.promise;
    void this.exited.catch(() => {});
    this.child = spawn(config.codexBin, ['app-server', '--listen', 'stdio://'], {
      cwd, env: this.environment, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    });
    this.child.stderr.resume();
    this.reader = createInterface({ input: this.child.stdout });
    this.reader.on('line', line => this.receive(line));
    this.child.once('error', cause => this.close(cause));
    this.child.stdin.on('error', cause => this.close(cause));
    this.child.once('exit', (code, signal) => this.close(new Error(`Codex App Server 已退出（${code ?? signal}）。`)));
  }

  private receive(line: string) {
    if (this.closed) return;
    try {
      if (line.length > 36 * 1024 ** 2) throw new Error('Codex App Server 响应超出大小限制。');
      const message = JSON.parse(line) as Message;
      if (message.method && message.id !== undefined) {
        const handler = this.handle;
        void Promise.resolve().then(() => {
          if (!handler) throw new Error('此会话仅接受注册的工作区工具调用。');
          return handler(message.method!, message.params);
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
        if (message.error) pending?.reject(new Error(message.error.message ?? 'Codex App Server request failed.'));
        else pending?.resolve(message.result);
      }
    } catch (error) { this.close(error); }
  }

  send(message: object) {
    if (!this.closed) this.child.stdin.write(JSON.stringify(message) + '\n');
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

  async initialize(name: string) {
    await this.request('initialize', { clientInfo: { name, version: '1.0.0' }, capabilities: { experimentalApi: true } });
    this.send({ method: 'initialized', params: {} });
  }

  close(reason: unknown = new Error('Codex App Server 连接已关闭。')) {
    if (this.closed) return;
    this.closed = true;
    for (const request of this.pending.values()) request.reject(reason);
    this.pending.clear();
    this.end.reject(reason);
    this.reader.close();
    if (this.child.exitCode === null) this.child.kill();
  }
}

export async function scopedCodexConfig(rpc: CodexRpc, cwd: string, image: boolean) {
  const current = await rpc.request<{ config?: { mcp_servers?: Record<string, unknown> } }>('config/read', { cwd });
  const config: Record<string, unknown> = {
    'features.image_generation': image, 'features.shell_tool': false, 'features.unified_exec': false,
    'features.shell_snapshot': false, 'features.multi_agent': false, 'features.multi_agent_v2': false,
    'features.code_mode': false, 'features.plugins': false, web_search: 'disabled', notify: [], project_root_markers: [],
  };
  for (const name of Object.keys(current.config?.mcp_servers ?? {})) config[`mcp_servers.${name}.enabled`] = false;
  return config;
}
