import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { AppError } from './config.ts';
import type { Executor } from './database.ts';

export const maxImageBytes = 24 * 1024 ** 2;
export const originalImageName = (attempt?: number) => attempt ? 'original-image-' + attempt : 'original-image';
const limitInputPixels = 33_554_432;
const mimeTypes: Record<string, string> = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' };

export function sha256(bytes: Uint8Array | string) {
  return createHash('sha256').update(bytes).digest('hex');
}

export interface FileObject {
  sha256: string;
  bytes: number;
  mime: string;
  width: number;
  height: number;
  alpha: boolean;
}
export type ImageObject = FileObject;

export async function inspectImage(buffer: Buffer, unlimitedAssets = false): Promise<ImageObject> {
  if (!buffer.length || (!unlimitedAssets && buffer.length > maxImageBytes)) throw new AppError(413, '单张图片上限为 24 MiB。');
  try {
    const image = sharp(buffer, { failOn: 'warning', limitInputPixels });
    const metadata = await image.metadata();
    const mime = metadata.format && mimeTypes[metadata.format];
    if (!mime || !metadata.width || !metadata.height || (metadata.pages ?? 1) !== 1) {
      throw new AppError(415, '请使用单帧 PNG、JPEG 或 WebP 图片。');
    }
    // Decode the entire image before it can become a stored version.
    await image.stats();
    return {
      sha256: sha256(buffer), bytes: buffer.length, mime,
      width: metadata.width, height: metadata.height, alpha: Boolean(metadata.hasAlpha),
    };
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(422, '无法完整解码图片，请核对文件格式和尺寸。');
  }
}

export interface FileByteRange {
  start: number;
  end: number;
}

type ReadHostFile = (digest: string, versionId: string, range?: FileByteRange) => Promise<Buffer | undefined>;

export class FileObjects {
  readonly root: string;
  readonly trial: boolean;
  private readonly readHost?: ReadHostFile;

  constructor(root: string, trial = false, readHost?: ReadHostFile) {
    this.root = root;
    this.trial = trial;
    this.readHost = readHost;
  }

  async lockWrites(db: Executor) {
    if (this.trial) await db.query("SELECT pg_advisory_xact_lock(hashtext('gamesparker-trial-file-objects'))");
  }

  path(digest: string) {
    if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('Invalid file object digest.');
    return join(this.root, digest.slice(0, 2), digest);
  }

  async hostBytes(digest: string, versionId: string, range?: FileByteRange) { return this.readHost?.(digest, versionId, range); }

  async read(digest: string, versionId?: string) {
    const bytes = versionId ? await this.hostBytes(digest, versionId) : undefined;
    return bytes ?? readFile(this.path(digest));
  }

  async withVersionPath<T>(digest: string, versionId: string, use: (path: string) => Promise<T>) {
    const bytes = await this.hostBytes(digest, versionId);
    if (!bytes) return use(this.path(digest));
    const directory = await mkdtemp(join(tmpdir(), 'gamesparker-media-'));
    try {
      const file = join(directory, digest);
      await writeFile(file, bytes, { mode: 0o600 });
      return await use(file);
    } finally { await rm(directory, { recursive: true, force: true }); }
  }

  async write(object: FileObject, buffer: Buffer) {
    const directory = join(this.root, object.sha256.slice(0, 2));
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const path = this.path(object.sha256);
    const pending = join(directory, `.${randomUUID()}.tmp`);
    await writeFile(pending, buffer, { flag: 'wx', mode: 0o400 });
    try {
      // Linking reconciles concurrent writers without replacing an existing object.
      await link(pending, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (sha256(await this.read(object.sha256)) !== object.sha256) {
        throw new Error('An existing file object failed verification.');
      }
    } finally {
      await unlink(pending);
    }
  }
}

export async function resizePng(bytes: Buffer, width: number, height: number, padding: number) {
  return sharp(bytes, { failOn: 'warning', limitInputPixels })
    .autoOrient()
    .resize(width - padding * 2, height - padding * 2, {
      fit: 'contain', kernel: 'nearest', background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .ensureAlpha()
    .extend({ top: padding, bottom: padding, left: padding, right: padding, background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer();
}
