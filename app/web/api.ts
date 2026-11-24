import { desktop } from './desktop.ts';
import { uiText } from './language.ts';

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const localSettings = '/hosts/local/agent-settings/';
  if (path === '/hosts/local/capabilities' || path.startsWith(localSettings)) {
    init?.signal?.throwIfAborted();
    const agent = desktop?.agent;
    if (!agent) throw new Error('请在新版 Windows 客户端中管理本机 Agent。');
    const result = path === '/hosts/local/capabilities' ? await agent.capabilities() : await agent.settings(init?.method ?? 'GET',
      path.slice(localSettings.length - 1), typeof init?.body === 'string' ? JSON.parse(init.body) : undefined);
    init?.signal?.throwIfAborted();
    return result as T;
  }
  return jsonResponse<T>(await fetch('/api' + path, init));
}

async function jsonResponse<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? uiText('请求失败（{0}）', response.status), { cause: response.status });
  return data as T;
}

export function revalidatingApi<T>(path: string) {
  let snapshot: { data: T; etag: string | null } | undefined;
  let sent = 0, applied = 0;
  return async (): Promise<T> => {
    const previous = snapshot;
    const request = ++sent;
    const response = await fetch('/api' + path, { cache: 'no-store',
      headers: previous?.etag ? { 'If-None-Match': previous.etag } : undefined });
    const next = response.status === 304 && previous
      ? previous : { data: await jsonResponse<T>(response), etag: response.headers.get('etag') };
    const current = next.etag && next.etag === snapshot?.etag ? snapshot : next;
    if (request > applied) {
      applied = request;
      snapshot = current;
    }
    return current.data;
  };
}

export function json(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', data: unknown): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) };
}

export function operationId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export function describeError(error: unknown) {
  return error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '暂时无法完成。';
}

export function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const unit = bytes >= 1024 ** 2 ? 1024 ** 2 : 1024;
  return `${(bytes / unit).toFixed(1)} ${unit === 1024 ? 'KiB' : 'MiB'}`;
}
