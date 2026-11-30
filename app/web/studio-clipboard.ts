import type { Version } from '../shared/contracts.ts';
import { formatForFilename } from '../shared/media.ts';
import { validProjectNamePart } from '../shared/project-paths.ts';
import { uiText } from './language.ts';

export type ClipboardAsset = Pick<Version, 'fileUrl' | 'filename' | 'mime'>;

const format = 'application/x-gamesparker-assets+json';
const webFormat = 'web ' + format;
const fileRoute = /^\/api\/projects\/[a-f0-9-]{36}\/assets\/[a-f0-9-]{36}\/versions\/[a-f0-9-]{36}\/file$/i;
const maxManifestBytes = 4 * 1024 * 1024;
const imageSuffixes = [['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/webp', 'webp'], ['image/gif', 'gif']] as const;
let copied: { assets: ClipboardAsset[]; onSystem: boolean; imageRequest: AbortController } | undefined;

async function readManifest(item: ClipboardItem): Promise<ClipboardAsset[]> {
  const blob = await item.getType(webFormat);
  if (blob.size > maxManifestBytes) return [];
  const payload = JSON.parse(await blob.text()) as { origin?: unknown; assets?: unknown } | null;
  if (payload?.origin !== location.origin || !Array.isArray(payload.assets)) return [];
  return payload.assets.flatMap(row => {
    const { fileUrl, filename, mime } = row ?? {};
    if (typeof fileUrl !== 'string' || !fileRoute.test(fileUrl) || typeof filename !== 'string'
      || filename.length > 230 || !validProjectNamePart(filename) || typeof mime !== 'string' || formatForFilename(filename)?.[1] !== mime) return [];
    return [{ fileUrl, filename, mime }];
  });
}

export async function copyStudioAssets(versions: readonly Version[]) {
  const assets = versions.map(({ fileUrl, filename, mime }) => ({ fileUrl, filename, mime }));
  copied?.imageRequest.abort();
  const snapshot = { assets, onSystem: false, imageRequest: new AbortController() };
  copied = snapshot;
  if (!navigator.clipboard?.write || typeof ClipboardItem !== 'function' || ClipboardItem.supports?.(webFormat) === false) return;
  const manifest = new Blob([JSON.stringify({ origin: location.origin, assets })], { type: format });
  if (manifest.size > maxManifestBytes) return;
  const data: Record<string, Blob | Promise<Blob>> = { [webFormat]: manifest };
  if (assets.length === 1 && assets[0].mime === 'image/png') {
    const image = fetch(assets[0].fileUrl, { mode: 'same-origin', signal: snapshot.imageRequest.signal }).then(async response => {
      if (!response.ok) throw new Error('Clipboard image is unavailable.');
      return new Blob([await response.blob()], { type: 'image/png' });
    });
    // A permission denial can arrive before the browser reads the PNG representation.
    void image.catch(() => {});
    data['image/png'] = image;
  }
  try {
    await navigator.clipboard.write([new ClipboardItem(data)]);
    snapshot.onSystem = true;
  } catch {
    // Embedded or restricted browsers still have a clipboard within the current tab.
  }
}

export async function readStudioAssets(files: File[] = []): Promise<(File | ClipboardAsset)[]> {
  // File drops should keep their native names. A standard clipboard PNG may also have an asset manifest.
  if (files.some(file => file.type !== 'image/png' || file.name !== 'image.png')) return files;
  try {
    if (navigator.clipboard?.read) {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        if (!item.types.includes(webFormat)) continue;
        const assets = await readManifest(item).catch(() => []);
        if (assets.length) return assets;
      }
      if (files.length) return files;
      const images: File[] = [];
      for (const item of items) {
        const image = imageSuffixes.find(([mime]) => item.types.includes(mime));
        if (!image) continue;
        const [mime, suffix] = image;
        const blob = await item.getType(mime);
        images.push(new File([blob], uiText('剪贴板图片') + '.' + suffix, { type: mime }));
      }
      if (images.length || copied?.onSystem) return images;
    }
  } catch {
    // The ClipboardEvent's files or the tab's most recent copy remain available.
  }
  return files.length ? files : copied?.assets ?? [];
}
