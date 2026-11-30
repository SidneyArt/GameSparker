import { randomUUID } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { AppError } from './config.ts';
import { AgentHostConnection } from './remote-agent-transport.ts';
import type { AgentHostMethod, AgentHostRequestOptions, AgentHostTransport } from './remote-agent-transport.ts';
import type { RemoteAgentDescription, RemoteRunProfile } from './agent-host.ts';

export const desktopAgentUnavailable = () => new AppError(409, '请在绑定工程目录的新版桌面客户端中运行本机 Agent。');

type Scope = { projectId: string; login: string };

class DesktopAgentChannel implements AgentHostTransport {
  readonly packets = new PassThrough();
  readonly destination: string;
  private readonly scope: Scope;
  private readonly key: string;
  private readonly canWriteAssets: boolean;
  private readonly canCreateAssets: boolean;
  private readonly unlimitedAssets: boolean;
  readonly canManageLibrary: boolean;
  private readonly assetTransfers = new Map<string, Buffer>();
  private readonly replies = new PassThrough();
  private readonly connection: AgentHostConnection;
  private description?: Promise<RemoteAgentDescription>;
  private readonly expiry: NodeJS.Timeout;
  private readonly keepAlive: NodeJS.Timeout;

  constructor(scope: Scope, key: string, destination: string, canWriteAssets: boolean, canCreateAssets: boolean, canManageLibrary: boolean, unlimitedAssets: boolean, disconnect: () => void) {
    this.scope = scope;
    this.key = key;
    this.destination = destination;
    this.canWriteAssets = canWriteAssets;
    this.canCreateAssets = canCreateAssets;
    this.canManageLibrary = canManageLibrary;
    this.unlimitedAssets = unlimitedAssets;
    this.connection = new AgentHostConnection(this.packets, this.replies, () => {
      clearTimeout(this.expiry);
      clearInterval(this.keepAlive);
      this.assetTransfers.clear();
      this.replies.destroy();
      this.packets.end();
      disconnect();
    }, () => new AppError(503, '本机 Agent 连接已断开，请在桌面客户端重试。'), null, unlimitedAssets);
    this.expiry = setTimeout(() => this.close(), 120_000);
    this.keepAlive = setInterval(() => this.packets.write('\n'), 15_000);
    this.expiry.unref();
    this.keepAlive.unref();
    this.packets.write('\n');
  }

  matches(scope: Scope, key?: string) {
    return scope.projectId === this.scope.projectId && scope.login === this.scope.login && (key === undefined || key === this.key);
  }

  async profile(): Promise<RemoteRunProfile> {
    this.description ??= this.connection.request<RemoteAgentDescription>('describe', {});
    return { destination: this.destination, description: await this.description, transport: this };
  }

  accept() { clearTimeout(this.expiry); }

  receive(chunk: Buffer) { this.replies.write(chunk); }

  async writeAsset(relative: string, digest: string, previous: string | null, bytes: Buffer, signal: AbortSignal) {
    if (!this.canWriteAssets || previous === null && !this.canCreateAssets) {
      throw new AppError(409, '请更新桌面客户端后再让 Agent 保存本机素材。');
    }
    if (this.unlimitedAssets) {
      const transfer = randomUUID();
      this.assetTransfers.set(transfer, bytes);
      try {
        await this.connection.request('writeAsset', { relative, sha256: digest, previous, transfer }, { signal });
      } finally {
        this.assetTransfers.delete(transfer);
      }
    } else {
      await this.connection.request('writeAsset', { relative, sha256: digest, previous, data: bytes.toString('base64') }, { signal });
    }
  }

  assetTransfer(id: string) {
    const bytes = this.assetTransfers.get(id);
    if (!bytes) throw new AppError(404, '找不到本机素材传输。');
    return bytes;
  }

  request<T>(destination: string, method: AgentHostMethod, params: unknown, options?: AgentHostRequestOptions) {
    if (destination !== this.destination) throw desktopAgentUnavailable();
    return this.connection.request<T>(method, params, options);
  }

  close() { this.connection.close(); }
}

export class DesktopAgents {
  private channels = new Map<string, DesktopAgentChannel>();

  open(id: string, scope: Scope, key: string, device: string, canWriteAssets = false, canCreateAssets = false, canManageLibrary = false, unlimitedAssets = false) {
    if (this.channels.has(id)) throw new AppError(409, '此任务已有本机 Agent 连接。');
    if (this.channels.size >= 16) throw new AppError(503, '本机 Agent 连接过多，请稍后重试。');
    const channel = new DesktopAgentChannel(scope, key, 'desktop:' + device, canWriteAssets, canCreateAssets, canManageLibrary, unlimitedAssets, () => this.channels.delete(id));
    this.channels.set(id, channel);
    return channel;
  }

  get(id: string, scope: Scope, key?: string) {
    const channel = this.channels.get(id);
    if (!channel?.matches(scope, key)) throw desktopAgentUnavailable();
    return channel;
  }

  close(id: string) { this.channels.get(id)?.close(); }
  stop() { for (const channel of this.channels.values()) channel.close(); }
}
