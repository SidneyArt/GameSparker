import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { strToU8, zipSync } from 'fflate';
import { deliverySchema, godotAssetPath, maxDeliveryBytes } from './asset-package.ts';
import type { DeliveryManifest } from './asset-package.ts';
import type { Config } from './config.ts';
import { AppError } from './config.ts';
import type { Executor } from './database.ts';
import { loadVersion } from './library.ts';
import { sha256 } from './files.ts';
import type { FileObjects } from './files.ts';
import { projectUsesVersions } from '../shared/contracts.ts';
import type { ProjectLocation, Reference } from '../shared/contracts.ts';

const exec = promisify(execFile);
interface Receipt {
  id: string;
  manifest: DeliveryManifest;
  engineCheck: { engine: string; output: string; count: number } | null;
  createdAt: string;
}

const pickDelivery = 'id,manifest,engine_check AS "engineCheck",created_at AS "createdAt"';

export async function deliveryFor(db: Executor, projectId: string, id: string) {
  const row = (await db.query<Receipt>(`SELECT ${pickDelivery} FROM deliveries WHERE id=$1 AND project_id=$2`, [id, projectId])).rows[0];
  if (!row) throw new AppError(404, '找不到该交付记录。');
  return row;
}

export async function listDeliveries(db: Executor, projectId: string) {
  return (await db.query<Receipt>(`SELECT ${pickDelivery} FROM deliveries WHERE project_id=$1 ORDER BY created_at DESC LIMIT 50`, [projectId])).rows;
}

export async function createDelivery(db: Executor, projectId: string, actor: string, id: string, references: Reference[]) {
  const { rows: [project] } = await db.query<{ location: ProjectLocation | null }>('SELECT location FROM projects WHERE id=$1 FOR UPDATE', [projectId]);
  if (!project) throw new AppError(404, '找不到该项目。');
  const versioned = projectUsesVersions(project);
  const existing = (await db.query<Receipt>(`SELECT ${pickDelivery} FROM deliveries WHERE project_id=$1 AND id=$2`, [projectId, id])).rows[0];
  if (existing) {
    const original = existing.manifest.assets;
    if (original.length === references.length && references.every((ref, i) => ref.assetId === original[i].assetId && ref.versionId === original[i].versionId)) return existing;
    throw new AppError(409, '交付编号已使用。');
  }
  if (new Set(references.map(ref => ref.assetId)).size !== references.length) throw new AppError(400, '一次交付中，每个素材只能选择一次。');
  if (!versioned) {
    const current = await db.query('SELECT id FROM assets WHERE project_id=$1 AND NOT host_missing AND latest_id=ANY($2::uuid[])',
      [projectId, references.map(ref => ref.versionId)]);
    if (current.rowCount !== references.length) throw new AppError(409, '所选文件已更新或移除，请刷新后重新选择。');
  }
  const assets = await Promise.all(references.map(async ref => {
    const { name, version } = await loadVersion(db, projectId, ref);
    if (versioned && (version.state !== 'published' || version.mime !== 'image/png')) throw new AppError(409, '请选择已确认入库的 PNG 版本。');
    if (!versioned && version.mime !== 'image/png') throw new AppError(409, 'Godot 交付需要 PNG 文件。');
    if (!versioned && (version.reviewState === 'pending' || version.reviewState === 'changes')) throw new AppError(409, '所选文件尚未通过评审。');
    return { ...ref, name, ordinal: version.ordinal, path: godotAssetPath(ref.assetId),
      sha256: version.sha256, bytes: version.bytes, width: version.width, height: version.height };
  }));
  if (assets.reduce((size, asset) => size + asset.bytes, 0) > maxDeliveryBytes) throw new AppError(413, '一份交付包的原图合计上限为 64 MiB。');
  const manifest: DeliveryManifest = { schema: deliverySchema, projectId, assets };
  const inserted = await db.query<Receipt>(`INSERT INTO deliveries(id,project_id,actor,manifest) VALUES ($1,$2,$3,$4)
    ON CONFLICT (id) DO NOTHING RETURNING ${pickDelivery}`, [id, projectId, actor, manifest]);
  if (inserted.rows[0]) return inserted.rows[0];
  throw new AppError(409, '交付编号已使用。');
}

async function readDeliveryImage(files: FileObjects, asset: DeliveryManifest['assets'][number]) {
  const bytes = await files.read(asset.sha256, asset.versionId);
  if (sha256(bytes) !== asset.sha256) throw new AppError(409, '交付原图与记录的哈希不匹配。');
  return bytes;
}

export async function deliveryZip(files: FileObjects, receipt: Receipt) {
  const entries: Record<string, Uint8Array> = { 'manifest.json': strToU8(JSON.stringify(receipt.manifest, null, 2)) };
  for (const asset of receipt.manifest.assets) entries[asset.path] = await readDeliveryImage(files, asset);
  return Buffer.from(zipSync(entries, { level: 0 }));
}

export async function godotVersion(config: Config) {
  if (!config.godotBin) return null;
  const { stdout } = await exec(config.godotBin, ['--headless', '--version'], { timeout: 5000, windowsHide: true });
  return stdout.trim();
}

export async function verifyDelivery(db: Executor, files: FileObjects, config: Config, projectId: string, id: string) {
  const receipt = await deliveryFor(db, projectId, id);
  if (receipt.engineCheck) return receipt;
  const version = await godotVersion(config);
  if (!version || !config.godotBin) throw new AppError(503, '尚未配置 Godot。');
  const directory = await mkdtemp(join(config.dataDir, 'godot-check-'));
  try {
    for (const name of ['project.godot', 'preview.tscn', 'preview.gd']) {
      await writeFile(join(directory, name), await readFile(new URL(`../godot/${name}`, import.meta.url)));
    }
    await writeFile(join(directory, 'manifest.json'), JSON.stringify(receipt.manifest));
    for (const asset of receipt.manifest.assets) {
      if (asset.path !== godotAssetPath(asset.assetId)) throw new Error('Invalid Godot delivery path.');
      const path = join(directory, asset.path);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, await readDeliveryImage(files, asset));
    }
    const common = ['--headless', '--path', directory];
    await exec(config.godotBin, [...common, '--import'], { timeout: 90_000, windowsHide: true });
    const run = await exec(config.godotBin, [...common, '--quit-after', '60', '--', 'verify'], { timeout: 45_000, windowsHide: true });
    if (!run.stdout.includes(`GAMESPARKER_GODOT_OK ${receipt.manifest.assets.length}`)) throw new AppError(422, 'Godot 未能加载清单中的全部 PNG。');
    const evidence = { engine: version, output: run.stdout.trim().slice(0, 2400), count: receipt.manifest.assets.length };
    await db.query('UPDATE deliveries SET engine_check=$3 WHERE id=$1 AND project_id=$2', [id, projectId, evidence]);
    return { ...receipt, engineCheck: evidence };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
