import sharp from 'sharp';
import { rasterThumbnailEdge } from '../shared/media.ts';

type Thumbnail = { bytes: Buffer; mime: string };
const cache = new Map<string, Promise<Thumbnail>>();
const maximumEntries = 128;

export function rasterThumbnail(digest: string, read: () => Promise<Buffer>, sourceMime: string) {
  const cached = cache.get(digest);
  if (cached) {
    cache.delete(digest);
    cache.set(digest, cached);
    return cached;
  }
  const render = (async () => {
    const bytes = await read();
    const image = sharp(bytes);
    const metadata = await image.metadata();
    // Preserve animated WebP thumbnails without decoding their full frame stacks in the service.
    if ((metadata.pages ?? 1) > 1) return { bytes, mime: sourceMime };
    const preview = await image.autoOrient().resize(rasterThumbnailEdge, rasterThumbnailEdge, {
      fit: 'inside', withoutEnlargement: true,
    }).webp({ quality: 80 }).toBuffer();
    return { bytes: preview, mime: 'image/webp' };
  })();
  cache.set(digest, render);
  if (cache.size > maximumEntries) cache.delete(cache.keys().next().value!);
  // Large animated originals stay in the file store, outside the preview cache.
  void render.then(
    result => { if (result.mime === sourceMime && result.bytes.length > 512 * 1024 && cache.get(digest) === render) cache.delete(digest); },
    () => { if (cache.get(digest) === render) cache.delete(digest); },
  );
  return render;
}
