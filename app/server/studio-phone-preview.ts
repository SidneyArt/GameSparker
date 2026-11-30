import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppError } from './config.ts';
import { sendHtmlPreview } from './html-preview.ts';

const { toDataURL } = createRequire(import.meta.url)('qrcode') as {
  toDataURL: (text: string, options: { width: number; margin: number }) => Promise<string>;
};
const lifetime = 30 * 60 * 1000;
const maxLocalBytes = 128 * 1024 ** 2;
const maxOwnerLocalBytes = 32 * 1024 ** 2;
const linkPath = '/api/phone-preview/';
type Preview = { owner: string; expiresAt: number; read: () => Promise<Buffer>; localBytes: number };

export function studioPhonePreviews(app: FastifyInstance, identity: (request: FastifyRequest) => string) {
  const active = new Map<string, Preview>();
  function removeExpired(now: number) {
    for (const [token, link] of active) if (link.expiresAt <= now) active.delete(token);
  }
  const cleanup = setInterval(() => removeExpired(Date.now()), 60_000).unref();
  app.addHook('onClose', async () => { clearInterval(cleanup); active.clear(); });
  function get(token: string) {
    const preview = active.get(token);
    if (preview && preview.expiresAt > Date.now()) return preview;
    active.delete(token);
    throw new AppError(404, '此手机预览链接已失效。');
  }

  app.get<{ Params: { token: string } }>(linkPath + ':token', async (request, reply) => {
    const { token } = request.params;
    const preview = get(token);
    const bytes = await preview.read();
    get(token);
    return sendHtmlPreview(reply, bytes, false, "'none'");
  });
  app.delete<{ Params: { token: string } }>(linkPath + ':token', (request, reply) => {
    const owner = identity(request);
    const preview = active.get(request.params.token);
    if (preview && preview.owner !== owner) throw new AppError(404, '此手机预览链接已失效。');
    active.delete(request.params.token);
    return reply.code(204).send();
  });

  return async (request: FastifyRequest, source: Preview['read'] | Buffer) => {
    const owner = identity(request);
    // The Studio session hook checks this origin before permitting the POST.
    const origin = request.headers.origin;
    if (!origin) throw new AppError(403, '无法验证手机预览的访问来源。');
    const now = Date.now();
    removeExpired(now);
    const localBytes = Buffer.isBuffer(source) ? source.byteLength : 0;
    let owned = 0;
    let ownedBytes = 0;
    let totalBytes = 0;
    for (const link of active.values()) {
      totalBytes += link.localBytes;
      if (link.owner === owner) { owned++; ownedBytes += link.localBytes; }
    }
    if (owned >= 8 || active.size >= 512) throw new AppError(429, '手机预览链接数量已达上限，请关闭已有预览后重试。');
    if (ownedBytes + localBytes > maxOwnerLocalBytes || totalBytes + localBytes > maxLocalBytes) {
      throw new AppError(429, '本机 HTML 手机预览空间已满，请关闭已有预览后重试。');
    }
    const token = randomBytes(24).toString('base64url');
    const url = new URL(linkPath + token, origin).href;
    const expiresAt = now + lifetime;
    const read = typeof source === 'function' ? source : async () => source;
    active.set(token, { owner, expiresAt, read, localBytes });
    try {
      return { token, url, expiresAt, qr: await toDataURL(url, { width: 256, margin: 4 }) };
    } catch (cause) {
      active.delete(token);
      throw cause;
    }
  };
}
