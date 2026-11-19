import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { strToU8, zipSync } from 'fflate';
import type { Config } from './config.ts';
import { AppError } from './config.ts';
import type { Executor } from './database.ts';
import { loadVersion } from './library.ts';
import { sha256 } from './files.ts';
import type { FileObjects } from './files.ts';
import type { Reference } from '../shared/contracts.ts';

const exec = promisify(execFile);
const maximumDeliveryBytes = 64 * 1024 ** 2;

export interface DeliveryAsset extends Reference {
  name: string;
  ordinal: number;
  path: string;
  sha256: string;
  bytes: number;
  width: number;
  height: number;
}

interface DeliveryManifest {
  schema: 'gamesparker.godot.delivery.v1';
  projectId: string;
  assets: DeliveryAsset[];
}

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
  const assets = await Promise.all(references.map(async ref => {
    const { name, version } = await loadVersion(db, projectId, ref);
    if (version.state !== 'published' || version.mime !== 'image/png') throw new AppError(409, '请选择已确认入库的 PNG 版本。');
    return { ...ref, name, ordinal: version.ordinal, path: `assets/gamesparker/${ref.assetId}/texture.png`,
      sha256: version.sha256, bytes: version.bytes, width: version.width, height: version.height };
  }));
  if (new Set(assets.map(asset => asset.path)).size !== assets.length) throw new AppError(400, '一次交付中，每个素材只能选择一个版本。');
  if (assets.reduce((size, asset) => size + asset.bytes, 0) > maximumDeliveryBytes) throw new AppError(413, '一份交付包的原图合计上限为 64 MiB。');
  const manifest: DeliveryManifest = { schema: 'gamesparker.godot.delivery.v1', projectId, assets };
  const inserted = await db.query<Receipt>(`INSERT INTO deliveries(id,project_id,actor,manifest) VALUES ($1,$2,$3,$4)
    ON CONFLICT (id) DO NOTHING RETURNING ${pickDelivery}`, [id, projectId, actor, manifest]);
  if (inserted.rows[0]) return inserted.rows[0];
  const replay = await deliveryFor(db, projectId, id);
  if (JSON.stringify(replay.manifest.assets.map(({ assetId, versionId }) => [assetId, versionId])) !==
    JSON.stringify(assets.map(({ assetId, versionId }) => [assetId, versionId]))) throw new AppError(409, '交付编号已使用。');
  return replay;
}

async function readDeliveryImage(files: FileObjects, asset: DeliveryAsset) {
  const bytes = await files.read(asset.sha256);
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
  if (!version || !config.godotBin) throw new AppError(503, 'deployment_host 尚未配置 Godot。');
  const directory = await mkdtemp(join(config.dataDir, 'godot-check-'));
  try {
    for (const name of ['project.godot', 'preview.tscn', 'preview.gd']) {
      await writeFile(join(directory, name), await readFile(new URL(`../godot/${name}`, import.meta.url)));
    }
    await writeFile(join(directory, 'manifest.json'), JSON.stringify(receipt.manifest));
    for (const asset of receipt.manifest.assets) {
      if (asset.path !== `assets/gamesparker/${asset.assetId}/texture.png`) throw new Error('Invalid Godot delivery path.');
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
