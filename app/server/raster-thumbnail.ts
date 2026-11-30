import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { rasterThumbnailEdge } from '../shared/media.ts';
import { AppError } from './config.ts';
import { thumbnailQueue } from './thumbnail-queue.ts';

type Thumbnail = { bytes: Buffer; mime: string };
const cache = new Map<string, Thumbnail>();
const pending = new Map<string, { wanted: (() => boolean)[]; result: Promise<Thumbnail> }>();
const maximumEntries = 128;
const schedule = thumbnailQueue(3);

export async function rasterThumbnail(digest: string, source: () => string | Promise<Buffer>, sourceMime: string, wanted = () => true) {
  const cached = cache.get(digest);
  if (cached) {
    cache.delete(digest);
    cache.set(digest, cached);
    return cached;
  }
  const existing = pending.get(digest);
  if (existing) {
    existing.wanted.push(wanted);
    return existing.result;
  }
  const clients = [wanted];
  const result = schedule(async () => {
    if (!clients.some(client => client())) throw new AppError(499, '缩略图请求已关闭。');
    const input = await source();
    const image = sharp(input);
    const metadata = await image.metadata();
    // Preserve animated WebP thumbnails without decoding their full frame stacks in the service.
    if ((metadata.pages ?? 1) > 1) {
      const bytes = typeof input === 'string' ? await readFile(input) : input;
      return { bytes, mime: sourceMime, cacheable: bytes.length <= 512 * 1024 };
    }
    const bytes = await image.autoOrient().resize(rasterThumbnailEdge, rasterThumbnailEdge, {
      fit: 'inside', withoutEnlargement: true,
    }).webp({ quality: 80 }).toBuffer();
    return { bytes, mime: 'image/webp', cacheable: true };
  }).then(({ bytes, mime, cacheable }) => {
    const preview = { bytes, mime };
    if (cacheable) {
      cache.set(digest, preview);
      if (cache.size > maximumEntries) cache.delete(cache.keys().next().value!);
    }
    return preview;
  }).finally(() => pending.delete(digest));
  pending.set(digest, { wanted: clients, result });
  return result;
}
