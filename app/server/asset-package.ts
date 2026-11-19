import yauzl from 'yauzl';
import type { Entry, ZipFile } from 'yauzl';
import { z } from 'zod';
import type { PackagePlan } from '../shared/contracts.ts';
import { AppError } from './config.ts';
import type { Executor } from './database.ts';
import { inspectImage, maxImageBytes, sha256 } from './files.ts';

export const maxDeliveryBytes = 64 * 1024 ** 2;
const maxManifestBytes = 128 * 1024;
export const maxPackageInputBytes = maxDeliveryBytes + 256 * 1024;
export const maxDeliveryAssets = 30;
export const deliverySchema = 'gamesparker.godot.delivery.v1';
export const godotAssetPath = (assetId: string) => 'assets/gamesparker/' + assetId + '/texture.png';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const assetEntry = z.strictObject({
  assetId: z.uuid(), versionId: z.uuid(),
  name: z.string().trim().min(1).max(230).refine(name => !/[\u0000-\u001f\u007f]/.test(name)),
  ordinal: z.number().int().positive(),
  path: z.string().max(128),
  sha256: digest,
  bytes: z.number().int().min(1).max(maxImageBytes),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});
const manifestSchema = z.strictObject({
  schema: z.literal(deliverySchema), projectId: z.uuid(), assets: z.array(assetEntry).min(1).max(maxDeliveryAssets),
});
export type DeliveryAsset = z.infer<typeof assetEntry>;
export type DeliveryManifest = z.infer<typeof manifestSchema>;

function packageEntry(entry: Entry, imageLimit: number) {
  const mode = (entry.externalFileAttributes >>> 16) & 0xf000;
  if (entry.fileName.endsWith('/')) {
    if ((mode && mode !== 0x4000) || entry.uncompressedSize !== 0) throw new AppError(422, 'ZIP 中包含无效目录。');
    return { directory: true, bytes: 0 };
  }
  const max = entry.fileName === 'manifest.json' ? maxManifestBytes : imageLimit;
  if (mode && mode !== 0x8000) throw new AppError(422, 'ZIP 只支持普通文件与目录。');
  if (entry.uncompressedSize <= 0 || entry.uncompressedSize > max) throw new AppError(413, 'ZIP 中的文件超过尺寸限制。');
  return { directory: false, bytes: entry.uncompressedSize };
}

async function readEntry(zip: ZipFile, entry: Entry) {
  const stream = await zip.openReadStreamPromise(entry);
  const part = Buffer.alloc(entry.uncompressedSize);
  let offset = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (offset + bytes.length > part.length) throw new AppError(422, 'ZIP 文件实际大小与记录不一致。');
    bytes.copy(part, offset);
    offset += bytes.length;
  }
  if (offset !== part.length) throw new AppError(422, 'ZIP 文件实际大小与记录不一致。');
  return part;
}

export async function readAssetPackage(bytes: Buffer, limit = maxDeliveryBytes, imageLimit = maxImageBytes) {
  if (bytes.length > limit + 256 * 1024) throw new AppError(413, '交付包超过上传限制。');
  try {
    const zip = await yauzl.fromBufferPromise(bytes, { strictFileNames: true, validateEntrySizes: true });
    try {
      if (zip.entryCount > maxDeliveryAssets * 2 + 4) throw new AppError(413, '交付包文件数量超过限制。');
      const files = new Map<string, Entry>(), directories = new Set<string>();
      let totalBytes = 0;
      for await (const entry of zip.eachEntry()) {
        const path = entry.fileName;
        if (files.has(path) || directories.has(path)) throw new AppError(422, '交付包存在重复文件路径。');
        const candidate = packageEntry(entry, imageLimit);
        if (candidate.directory) directories.add(path);
        else {
          totalBytes += candidate.bytes;
          if (totalBytes > limit + maxManifestBytes) throw new AppError(413, '交付包解压后的文件总量超过限制。');
          files.set(path, entry);
        }
      }
      const manifestFile = files.get('manifest.json');
      if (!manifestFile) throw new AppError(422, '交付包缺少 manifest.json。');
      const manifest = manifestSchema.parse(JSON.parse((await readEntry(zip, manifestFile)).toString('utf8')));
      if (manifest.assets.reduce((sum, asset) => sum + asset.bytes, 0) > limit) {
        throw new AppError(413, '交付包中的原图合计上限为 ' + limit / 1024 ** 2 + ' MiB。');
      }
      const expected = new Set(manifest.assets.map(asset => godotAssetPath(asset.assetId)));
      if (expected.size !== manifest.assets.length || files.size !== expected.size + 1
        || new Set(manifest.assets.map(asset => asset.versionId)).size !== manifest.assets.length) {
        throw new AppError(422, '交付包清单包含重复项或未登记文件。');
      }
      const allowedDirs = new Set(['assets/', 'assets/gamesparker/', ...manifest.assets.map(asset => 'assets/gamesparker/' + asset.assetId + '/')]);
      if ([...directories].some(path => !allowedDirs.has(path))) throw new AppError(422, 'ZIP 中存在未登记目录。');

      const entries = [];
      for (const asset of manifest.assets) {
        const path = godotAssetPath(asset.assetId);
        const entry = files.get(path);
        if (!entry || asset.path !== path || entry.uncompressedSize !== asset.bytes) {
          throw new AppError(422, '交付包文件路径或大小与清单不一致。');
        }
        const image = await readEntry(zip, entry);
        const object = await inspectImage(image);
        if (object.mime !== 'image/png' || object.sha256 !== asset.sha256 || object.width !== asset.width || object.height !== asset.height) {
          throw new AppError(422, '交付包 PNG 与清单中的哈希或尺寸不一致。');
        }
        entries.push({ asset, object, bytes: image });
      }
      return { sourceProjectId: manifest.projectId, packageSha256: sha256(bytes), entries };
    } finally {
      zip.close();
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(422, '无法读取交付 ZIP 或清单格式无效。');
  }
}

export type AssetPackage = Awaited<ReturnType<typeof readAssetPackage>>;

export async function planAssetPackage(db: Executor, projectId: string, folder: string, bundle: AssetPackage): Promise<PackagePlan> {
  const existing = (await db.query<{ name: string }>('SELECT name FROM assets WHERE project_id=$1 AND folder=$2', [projectId, folder])).rows;
  const key = (name: string) => name.normalize('NFC').toLowerCase();
  const used = new Set(existing.map(item => key(item.name)));
  const entries = bundle.entries.map(({ asset }) => {
    const sourceName = asset.name.normalize('NFC');
    let name = sourceName, suffix = 2;
    while (used.has(key(name))) {
      const tail = '（导入 ' + suffix++ + '）';
      name = sourceName.slice(0, 230 - tail.length).toWellFormed().trimEnd() + tail;
    }
    used.add(key(name));
    return { sourceVersionId: asset.versionId, sourceName, name, width: asset.width, height: asset.height };
  });
  const confirmation = sha256(JSON.stringify([projectId, folder, bundle.packageSha256, entries.map(item => item.name)]));
  return { sourceProjectId: bundle.sourceProjectId, folder, confirmation, entries };
}
