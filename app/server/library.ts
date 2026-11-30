import { randomUUID } from 'node:crypto';
import { basename, extname } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { readTemplateFiles, templateIds, templateSeed } from '../desktop/project-templates.cjs';
import type pg from 'pg';
import type { Asset, BlenderFileFormat, BlenderOverwriteTarget, BlenderSavedFiles, Comment, Gallery, Project, ProjectLocation, Reference, ReferenceSnapshot, Region, Tag, Version } from '../shared/contracts.ts';
import { projectRunsOnDesktop, projectUsesVersions } from '../shared/contracts.ts';
import { maxProjectPath, validProjectNamePart } from '../shared/project-paths.ts';
import { asepriteMime, formatForFilename, imageMimes, mediaKind } from '../shared/media.ts';
import { needsRasterThumbnail } from '../shared/media.ts';
import { maxWhiteboardBytes, whiteboardMime } from '../shared/whiteboard.ts';
import { hostDirectoryOperation, projectHostDirectory, uploadFolderNames } from './host-directory.ts';
import { unlimitedAssetBytes } from './asset-size-policy.ts';
import type { HostCatalog } from './host-directory.ts';
import { ownedProjects, projectPlugins, projectVersionMode, requireProject } from './access.ts';
import { AppError } from './config.ts';
import { databaseSnapshot, transaction } from './database.ts';
import type { Executor } from './database.ts';
import { inspectImage, sha256 } from './files.ts';
import type { FileObject, FileObjects, ImageObject } from './files.ts';
import { copyCandidateNotes, noteJson } from './visual-annotations.ts';
import { updateOutputField } from './agent-outputs.ts';
import { inspectMedia } from './media.ts';
import type { ProjectSettingsUpdate } from './project-location.ts';
import { requireTrialVersions } from './trial-budget.ts';
import { listTagGroups } from './project-tags.ts';

export const identifier = z.uuid();
export const folderPath = z.string().max(maxProjectPath).refine(value => !value || value.split('/').every(validProjectNamePart), '项目目录路径无效。');
export const regionSchema = z.strictObject({
  x: z.number().min(0).max(1), y: z.number().min(0).max(1),
  w: z.number().positive().max(1), h: z.number().positive().max(1),
}).refine(r => r.x + r.w <= 1.000001 && r.y + r.h <= 1.000001, '框选区域必须在图片内。');

const defaultTags: ReadonlyArray<[string, string]> = [
  ['像素画', '风格'], ['透明背景', '属性'], ['UI', '用途'], ['图标', '用途'], ['按钮', '用途'],
  ['角色', '用途'], ['道具', '用途'], ['地形', '用途'], ['场景', '用途'], ['特效', '用途'], ['建筑', '用途'],
];

export async function projectsFor(db: Executor, login: string) {
  return (await db.query<Project>(`${ownedProjects} WHERE m.login=$1
    ORDER BY p.tutorial DESC, p.created_at DESC`, [login])).rows;
}

export async function updateProjectSettings(db: Executor, id: string, login: string, update: ProjectSettingsUpdate) {
  const changeSvn = update.svnUrl !== undefined;
  const { rows: [saved] } = await db.query<Project>(`UPDATE projects AS p
    SET name=COALESCE($3::text,p.name),
      location=CASE WHEN $4::boolean THEN p.location || jsonb_build_object('svnUrl',$5::text) ELSE p.location END,
      blender_enabled=COALESCE($7::boolean,p.blender_enabled)
    WHERE p.id=$1 AND EXISTS (SELECT 1 FROM project_members m WHERE m.project_id=p.id AND m.login=$2 AND m.role='owner')
      AND (NOT $4::boolean OR (p.location IS NOT NULL AND (
        p.location->>'svnUrl' IS NOT DISTINCT FROM $6::text OR
        (p.location->>'svnUrl' IS NOT DISTINCT FROM $5::text AND ($3::text IS NULL OR p.name=$3::text))
      )))
    RETURNING p.id, p.name, p.tutorial, 'owner' AS role, p.created_at AS "createdAt", p.location, p.local_sample AS "localSample", md5(p.icon) AS "iconRevision", ${projectVersionMode}, ${projectPlugins}`,
  [id, login, update.name ?? null, changeSvn, update.svnUrl ?? null, update.expectedSvnUrl ?? null, update.plugins?.blender ?? null]);
  if (!saved) throw new AppError(409, '工程设置已变化，请重新打开设置后再试。');
  return saved;
}

interface ProjectCreation { id?: string; location?: ProjectLocation; initializeGit?: boolean; templateId?: string }

export async function createProjectRecord(db: Executor, login: string, name: string, creation: ProjectCreation = {}) {
  const id = creation.id ?? randomUUID();
  const location = creation.location ?? null;
  const created = await db.query(`INSERT INTO projects (id,name,created_by,location) VALUES ($1,$2,$3,$4)
    ON CONFLICT (id) DO NOTHING`, [id, name, login, location]);
  if (!created.rowCount) {
    const retry = await db.query(`SELECT 1 FROM projects WHERE id=$1 AND name=$2 AND created_by=$3
      AND NOT tutorial AND location IS NOT DISTINCT FROM $4::jsonb`, [id, name, login, location]);
    if (!retry.rowCount) throw new AppError(409, '项目编号已用于另一个项目。');
    return requireProject(db, id, login, 'owner');
  }
  await db.query("INSERT INTO project_members (project_id,login,role) VALUES ($1,$2,'owner')", [id, login]);
  await db.query('INSERT INTO tag_groups (project_id,name) SELECT $1,unnest($2::text[])',
    [id, [...new Set(defaultTags.map(([, group]) => group))]]);
  for (const [tag, group] of defaultTags) {
    await db.query('INSERT INTO tags (id,project_id,name,group_name) VALUES ($1,$2,$3,$4)', [randomUUID(), id, tag, group]);
  }
  return requireProject(db, id, login);
}

export async function createProject(pool: pg.Pool, login: string, name: string, creation: ProjectCreation = {}) {
  return transaction(pool, async db => {
    const id = (creation.id ?? randomUUID()).toLowerCase();
    const location = creation.location;
    // A retry with the same ID must finish before a conflicting request can prepare a directory.
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`project-creation:${id}`]);
    if (location?.host.kind !== 'ssh') return createProjectRecord(db, login, name, { id, location });

    const { rows: [previous] } = await db.query<{ name: string; createdBy: string; location: ProjectLocation | null }>(
      'SELECT name, created_by AS "createdBy", location FROM projects WHERE id=$1', [id]);
    if (previous && (previous.createdBy !== login || previous.name !== name || previous.location?.host.kind !== 'ssh' ||
      previous.location.host.destination !== location.host.destination || Boolean(previous.location.svnUrl) !== Boolean(location.svnUrl))) {
      throw new AppError(409, '项目编号已用于另一个项目。');
    }
    const seed = creation.templateId && await templateSeed(creation.templateId);
    const prepared = await hostDirectoryOperation<{ directory: string; svnUrl: string | null }>(location, 'prepare', {
      projectName: name, projectId: id, svnUrl: location.svnUrl, initializeGit: creation.initializeGit, expectedDirectory: previous?.location?.directory,
      ...(seed ? { templateSeed: seed } : {}),
    });
    return createProjectRecord(db, login, name, { id, location: { ...location, ...prepared } });
  });
}

export async function listTags(db: Executor, projectId: string) {
  return (await db.query<Tag>('SELECT id,name,group_name AS "group" FROM tags WHERE project_id=$1 ORDER BY group_name,name', [projectId])).rows;
}

export async function recordFolders(db: Executor, projectId: string, folder: string) {
  const segments = folder.split('/').filter(Boolean);
  for (let count = 1; count <= segments.length; count++) {
    await db.query('INSERT INTO folders (project_id,path) VALUES ($1,$2) ON CONFLICT DO NOTHING', [projectId, segments.slice(0, count).join('/')]);
  }
}

type VersionRow = Omit<Version, 'fileUrl' | 'thumbnailUrl' | 'modelThumbnailNeedsRefresh'> & {
  assetId: string; hasPreview: boolean; hasModelCover: boolean;
};
const selectVersion = `SELECT v.id,v.asset_id AS "assetId",v.ordinal,v.base_id AS "baseId",
  CASE WHEN v.published_at IS NULL THEN 'draft' ELSE 'published' END AS state,
  v.filename,COALESCE(v.mime,f.mime) AS mime,f.sha256,f.bytes::float8,f.width,f.height,f.alpha,
  v.author,v.note,v.created_at AS "createdAt",
  mp.version_id IS NOT NULL AS "hasPreview", mp.cover IS NOT NULL AS "hasModelCover",
  CASE WHEN v.provenance ? 'packageSha256' THEN jsonb_build_object(
    'projectId',v.provenance->>'sourceProject','assetId',v.provenance->>'sourceAsset',
    'versionId',v.provenance->>'sourceVersion','packageSha256',v.provenance->>'packageSha256'
  ) END AS source
  FROM asset_versions v JOIN file_objects f USING (sha256) JOIN assets a ON a.id=v.asset_id
  LEFT JOIN model_previews mp ON mp.version_id=v.id`;

function toVersion(projectId: string, row: VersionRow): Version {
  const { assetId, hasPreview, hasModelCover, ...version } = row;
  const prefix = `/api/projects/${projectId}/assets/${assetId}/versions/${row.id}`;
  const raster = needsRasterThumbnail(version.mime, version.width, version.height);
  const thumbnailUrl = hasPreview ? prefix + (hasModelCover ? '/thumbnail?model-cover=2' : '/thumbnail?model-cover=2-legacy')
    : mediaKind(row.mime) === 'video' ? prefix + '/thumbnail'
    : row.mime === asepriteMime ? prefix + '/sprite-frames/0' : undefined;
  return {
    ...version, fileUrl: prefix + '/file', ...(thumbnailUrl ? { thumbnailUrl } : {}),
    ...(raster ? { rasterThumbnailUrl: prefix + '/thumbnail?image=1' } : {}),
    ...(hasPreview && !hasModelCover ? { modelThumbnailNeedsRefresh: true as const } : {}),
  };
}

export async function versionsFor(db: Executor, projectId: string, assetId: string) {
  const rows = (await db.query<VersionRow>(`${selectVersion} WHERE a.project_id=$1 AND a.id=$2 ORDER BY v.ordinal DESC`, [projectId, assetId])).rows;
  if (!rows.length) throw new AppError(404, '找不到该素材。');
  return rows.map(row => toVersion(projectId, row));
}

export async function loadVersion(db: Executor, projectId: string, reference: { versionId: string; assetId?: string }) {
  const row = (await db.query<VersionRow & { name: string; hostBacked: boolean }>(`${selectVersion.replace('SELECT v.id', `SELECT a.name,
    EXISTS(SELECT 1 FROM projects p WHERE p.id=a.project_id AND p.location->'host'->>'kind'='ssh') AS "hostBacked",v.id`)}
    WHERE a.project_id=$1 AND ($2::uuid IS NULL OR a.id=$2) AND v.id=$3`, [projectId, reference.assetId ?? null, reference.versionId])).rows[0];
  if (!row) throw new AppError(404, '找不到该素材版本。');
  const { name, hostBacked, ...fields } = row;
  return { assetId: fields.assetId, name, hostBacked, version: toVersion(projectId, fields) };
}

type AssetRow = Omit<Asset, 'latest' | 'tags'> & { latestId: string };
const selectAsset = `SELECT a.id,a.project_id AS "projectId",a.name,a.folder,a.description,a.latest_id AS "latestId",
  a.published_id AS "publishedId",a.created_at AS "createdAt",a.updated_at AS "updatedAt",j.state AS "tagStatus",j.error AS "tagError",
  (SELECT COUNT(*)::int FROM comments c WHERE c.version_id=a.latest_id) AS "commentCount"
  FROM assets a LEFT JOIN tag_jobs j ON j.version_id=a.latest_id`;

export async function projectAssetCount(db: Executor, projectId: string) {
  const { rows: [row] } = await db.query<{ count: number }>(`SELECT count(*)::int
    FROM assets a JOIN asset_versions v ON v.id=a.latest_id WHERE a.project_id=$1 AND NOT a.host_missing`, [projectId]);
  return row.count;
}

let templateTagCatalog: Promise<string> | undefined;
function bundledAssetTags() {
  return templateTagCatalog ??= Promise.all(templateIds.map(async templateId =>
    (await readTemplateFiles(templateId)).map(({ relative, bytes }) => {
      const category = relative.endsWith('.html') ? '游戏入口' : relative.endsWith('.md') ? '游戏设计'
        : relative.startsWith('models/') ? '3D 模型' : relative.startsWith('textures/thumbnails/') ? '物品缩略图'
        : relative.startsWith('textures/') ? '场景贴图' : relative === 'audio/music.mp3' ? '背景音乐'
        : relative.startsWith('audio/') ? '游戏音效' : relative.includes('动作图集') ? '角色动画'
        : relative.includes('图集') ? '精灵图集' : '场景素材';
      return { relative, digest: sha256(bytes), category };
    }))).then(templates => JSON.stringify(templates.flat()));
}

export async function seedBundledAssetTags(db: Executor, projectId: string) {
  await db.query(`WITH matches AS (
    UPDATE assets a SET template_tagged=true
    FROM asset_versions v, jsonb_to_recordset($2) AS seed(relative text,digest text,category text)
    WHERE a.project_id=$1 AND a.deleted_at IS NULL AND NOT a.host_missing AND NOT a.template_tagged
      AND v.id=a.latest_id AND v.sha256=seed.digest
      AND concat_ws('/',nullif(a.folder,''),v.filename)=seed.relative
    RETURNING a.id,seed.category
  ), added AS (
    INSERT INTO tags(id,project_id,name,group_name)
    SELECT gen_random_uuid(),$1,category,'素材用途' FROM (SELECT DISTINCT category FROM matches) categories
    ON CONFLICT (project_id,name) DO UPDATE SET name=EXCLUDED.name RETURNING id,name
  )
  INSERT INTO asset_tags(asset_id,tag_id)
  SELECT matches.id,added.id FROM matches JOIN added ON added.name=matches.category
  ON CONFLICT DO NOTHING`, [projectId, await bundledAssetTags()]);
}

export async function findProjectFile(db: Executor, projectId: string, path: string): Promise<Reference | undefined> {
  const { rows: [reference] } = await db.query<Reference>(`SELECT a.id AS "assetId",v.id AS "versionId"
    FROM assets a JOIN asset_versions v ON v.id=a.latest_id
    WHERE a.project_id=$1 AND a.deleted_at IS NULL AND NOT a.host_missing
      AND concat_ws('/',nullif(a.folder,''),v.filename)=$2
    ORDER BY a.updated_at DESC,a.id LIMIT 1`, [projectId, path]);
  return reference;
}

export async function gallery(db: Executor, projectId: string): Promise<Gallery> {
  const assets = await db.query<AssetRow>(`${selectAsset} WHERE a.project_id=$1 AND NOT a.host_missing ORDER BY a.updated_at DESC,a.name,a.id`, [projectId]);
  const versions = await db.query<VersionRow>(`${selectVersion} WHERE a.project_id=$1 AND v.id=a.latest_id`, [projectId]);
  const selectedTags = await db.query<Tag & { assetId: string }>(`SELECT at.asset_id AS "assetId", t.id,t.name,t.group_name AS "group"
    FROM asset_tags at JOIN tags t ON t.id=at.tag_id WHERE t.project_id=$1 ORDER BY t.name`, [projectId]);
  const tags = await listTags(db, projectId);
  const tagGroups = await listTagGroups(db, projectId);
  const folders = await db.query<{ path: string }>('SELECT path FROM folders WHERE project_id=$1 ORDER BY path', [projectId]);
  const latest = new Map(versions.rows.map(row => [row.id, toVersion(projectId, row)]));
  const tagsByAsset = new Map<string, Tag[]>();
  for (const { assetId, ...tag } of selectedTags.rows) {
    if (!tagsByAsset.has(assetId)) tagsByAsset.set(assetId, []);
    tagsByAsset.get(assetId)!.push(tag);
  }
  return {
    assets: assets.rows.flatMap(({ latestId, ...asset }) => {
      const version = latest.get(latestId);
      return version ? [{ ...asset, latest: version, tags: tagsByAsset.get(asset.id) ?? [] }] : [];
    }),
    tags, tagGroups, folders: folders.rows.map(row => row.path),
  };
}

async function recordObject(db: Executor, image: ImageObject, stored = true) {
  await db.query(`INSERT INTO file_objects (sha256,bytes,mime,width,height,alpha,stored) VALUES ($1,$2,$3,$4,$5,$6,$7)
    ON CONFLICT (sha256) DO UPDATE SET stored=true WHERE EXCLUDED.stored AND NOT file_objects.stored`,
  [image.sha256, image.bytes, image.mime, image.width, image.height, image.alpha, stored]);
}

type HostIndexRow = { id: string; latest_id: string; ordinal: number; sha256: string; relative: string; host_path: string | null; host_missing: boolean };
type HostIndex = { rows: HostIndexRow[]; folders: string[] };

const indexingHosts = new Map<string, Promise<void>>();
const readHostCatalog = (location: ProjectLocation) => hostDirectoryOperation<HostCatalog>(location, 'catalog');

export function refreshHostCatalog(pool: pg.Pool, projectId: string, readCatalog = readHostCatalog) {
  const key = projectId + ':' + unlimitedAssetBytes();
  const pending = indexingHosts.get(key);
  if (pending) return pending;
  const task = synchronizeHostCatalog(pool, projectId, readCatalog).finally(() => indexingHosts.delete(key));
  indexingHosts.set(key, task);
  return task;
}

async function readHostIndex(db: Executor, projectId: string): Promise<HostIndex> {
  const [assets, folders] = await Promise.all([
    db.query<HostIndexRow>(`SELECT a.id,a.latest_id,v.ordinal,v.sha256,a.host_path,a.host_missing,
      COALESCE(a.host_path,concat_ws('/',nullif(a.folder,''),v.filename)) AS relative
      FROM assets a JOIN asset_versions v ON v.id=a.latest_id WHERE a.project_id=$1 AND a.deleted_at IS NULL
      ORDER BY (a.host_path IS NULL),a.created_at,a.id`, [projectId]),
    db.query<{ path: string }>('SELECT path FROM folders WHERE project_id=$1 ORDER BY path', [projectId]),
  ]);
  return { rows: assets.rows, folders: folders.rows.map(folder => folder.path) };
}

async function hostCatalogSource(db: Executor, projectId: string) {
  const { rows: [row] } = await db.query<{ location: ProjectLocation | null; snapshot: string }>(
    `SELECT location,${databaseSnapshot} AS snapshot FROM projects WHERE id=$1`, [projectId]);
  return row?.location?.host.kind === 'ssh' ? { location: row.location, snapshot: row.snapshot } : null;
}

async function synchronizeHostCatalog(pool: pg.Pool, projectId: string, readCatalog: typeof readHostCatalog) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const source = await hostCatalogSource(pool, projectId);
    if (!source) return;
    const { location, snapshot } = source;
    const previous = await readHostIndex(pool, projectId);
    const catalog = await readCatalog(location);
    const changes = hostCatalogChanges(previous, catalog);
    if (!changes) {
      const current = await hostCatalogSource(pool, projectId);
      if (current && isDeepStrictEqual(location, current.location) &&
        (snapshot === current.snapshot || isDeepStrictEqual(previous, await readHostIndex(pool, projectId)))) return;
      continue;
    }
    const applied = await transaction(pool, async db => {
      const selected = await db.query('SELECT id FROM projects WHERE id=$1 AND location=$2::jsonb FOR UPDATE', [projectId, JSON.stringify(location)]);
      if (!selected.rowCount) return false;
      const current = await readHostIndex(db, projectId);
      // If a save completed during the scan, retry from the new index.
      if (!isDeepStrictEqual(previous, current)) return false;
      await applyHostCatalog(db, projectId, changes);
      return true;
    });
    if (applied) return;
  }
}

function hostCatalogChanges({ rows, folders }: HostIndex, catalog: HostCatalog) {
  const byPath = new Map<string, HostIndexRow>();
  for (const row of rows) if (!byPath.has(row.relative)) byPath.set(row.relative, row);
  const seen = new Set<string>();
  const changed = [];
  const linked = [];
  for (const item of catalog.files) {
    const parts = item.relative.split('/');
    const filename = parts.pop()!;
    const folder = parts.join('/');
    const format = formatForFilename(filename);
    if (!format || !folderPath.safeParse(folder).success) continue;
    const row = byPath.get(item.relative);
    const id = row?.id ?? randomUUID();
    seen.add(id);
    if (row?.sha256 !== item.sha256) {
      changed.push({ ...item, id, name: basename(filename, extname(filename)), folder, filename, mime: format[1],
        version: randomUUID(), ordinal: (row?.ordinal ?? 0) + 1, base: row?.latest_id ?? null });
    } else if (!row.host_path || row.host_missing) {
      linked.push({ id, relative: item.relative });
    }
  }
  const oversized = new Set(catalog.oversized);
  const missing = rows.filter(row => !row.host_missing && !seen.has(row.id) && !oversized.has(row.relative)).map(row => row.id);
  const knownFolders = new Set(folders);
  const scannedFolders = new Set(catalog.folders);
  const removed = folders.filter(folder => !scannedFolders.has(folder));
  const added = catalog.folders.filter(folder => !knownFolders.has(folder));
  if (changed.length || linked.length || missing.length || removed.length || added.length)
    return { changed, linked, missing, removed, added };
}

async function applyHostCatalog(db: Executor, projectId: string, {
  changed, linked, missing, removed, added,
}: NonNullable<ReturnType<typeof hostCatalogChanges>>) {
  if (changed.length) {
    const input = JSON.stringify(changed);
    await db.query(`INSERT INTO file_objects(sha256,bytes,mime,width,height,alpha,stored)
      SELECT DISTINCT ON(sha256) sha256,bytes,mime,width,height,alpha,false FROM jsonb_to_recordset($1) AS x(
      sha256 text,bytes bigint,mime text,width integer,height integer,alpha boolean) ON CONFLICT DO NOTHING`, [input]);
    await db.query(`INSERT INTO assets(id,project_id,name,folder,host_path)
      SELECT id,$2,name,folder,relative FROM jsonb_to_recordset($1) AS x(id uuid,name text,folder text,relative text,base uuid)
      WHERE base IS NULL`, [input, projectId]);
    await db.query(`INSERT INTO asset_versions(id,asset_id,ordinal,base_id,sha256,filename,mime,author,provenance)
      SELECT version,id,ordinal,base,sha256,filename,mime,'主机',jsonb_build_object('hostFile',relative)
      FROM jsonb_to_recordset($1) AS x(version uuid,id uuid,ordinal integer,base uuid,sha256 text,filename text,mime text,relative text)`, [input]);
    await db.query(`UPDATE assets a SET latest_id=x.version,host_path=x.relative,host_missing=false,updated_at=now()
      FROM jsonb_to_recordset($1) AS x(id uuid,version uuid,relative text) WHERE a.id=x.id`, [input]);
  }
  if (linked.length) await db.query(`UPDATE assets a SET host_path=x.relative,host_missing=false
    FROM jsonb_to_recordset($1) AS x(id uuid,relative text) WHERE a.id=x.id`, [JSON.stringify(linked)]);
  if (missing.length) await db.query('UPDATE assets SET host_missing=true WHERE id=ANY($1::uuid[])', [missing]);
  if (removed.length) await db.query('DELETE FROM folders WHERE project_id=$1 AND path=ANY($2::text[])', [projectId, removed]);
  if (added.length) await db.query('INSERT INTO folders(project_id,path) SELECT $1,unnest($2::text[]) ON CONFLICT DO NOTHING', [projectId, added]);
}

async function insertInitial(db: Executor, projectId: string, actor: string, name: string, folder: string, filename: string,
  object: FileObject, autoTag: boolean, published: boolean, provenance: Record<string, string> = {},
  { assetId, versionId }: Reference = { assetId: randomUUID(), versionId: randomUUID() }): Promise<Reference> {
  await recordFolders(db, projectId, folder);
  await db.query('INSERT INTO assets (id,project_id,name,folder) VALUES ($1,$2,$3,$4)', [assetId, projectId, name, folder]);
  await db.query(`INSERT INTO asset_versions (id,asset_id,ordinal,sha256,filename,author,published_at,provenance,mime)
    VALUES ($1,$2,1,$3,$4,$5,CASE WHEN $6 THEN now() END,$7,$8)`, [versionId, assetId, object.sha256, filename, actor, published, provenance, object.mime]);
  await db.query('UPDATE assets SET latest_id=$2::uuid,published_id=CASE WHEN $3 THEN $2::uuid END WHERE id=$1', [assetId, versionId, published]);
  if (autoTag) await db.query("INSERT INTO tag_jobs (version_id,tag_revision,state) VALUES ($1,0,'queued')", [versionId]);
  return { assetId, versionId };
}

export interface ManagedSeedAsset {
  projectId: string;
  actor: string;
  folder: string;
  filename: string;
  bytes: Buffer;
  object: FileObject;
  reference: Reference;
  hostPath?: string;
}

/** Write trusted initial assets inside the transaction that creates their projects. */
export async function seedManagedAssets(db: Executor, files: FileObjects, assets: readonly ManagedSeedAsset[]) {
  if (!assets.length) return;
  const objects = new Map(assets.map(asset => [asset.object.sha256, asset]));
  await files.lockWrites(db);
  for (const digest of [...objects.keys()].sort()) {
    const { bytes, object } = objects.get(digest)!;
    await files.write(object, bytes);
    await recordObject(db, object);
  }
  for (const { projectId, actor, folder, filename, object, reference, hostPath } of assets) {
    await insertInitial(db, projectId, actor, basename(filename, extname(filename)), folder, filename, object, false, false, {}, reference);
    if (hostPath) await db.query('UPDATE assets SET host_path=$2 WHERE id=$1', [reference.assetId, hostPath]);
  }
}

export async function reconcileManagedFiles(db: Executor, files: FileObjects, projectId: string, actor: string,
  changes: ReadonlyMap<string, { bytes: Buffer; object: FileObject } | null>) {
  if (!changes.size) return;
  await files.lockWrites(db);
  const { rows } = await db.query<{ assetId: string; versionId: string; ordinal: number; sha256: string; path: string; missing: boolean }>(`
    SELECT a.id AS "assetId",v.id AS "versionId",v.ordinal,v.sha256,concat_ws('/',nullif(a.folder,''),v.filename) AS path,a.host_missing AS missing
    FROM assets a JOIN asset_versions v ON v.id=a.latest_id
    WHERE a.project_id=$1 AND a.deleted_at IS NULL ORDER BY a.host_missing,a.updated_at DESC`, [projectId]);
  const previous = new Map<string, typeof rows[number]>();
  for (const row of rows) if (!previous.has(row.path)) previous.set(row.path, row);
  for (const [path, next] of changes) {
    const base = previous.get(path);
    if (!next) {
      if (base && !base.missing) await db.query('UPDATE assets SET host_missing=true WHERE id=$1', [base.assetId]);
      continue;
    }
    if (base?.missing) await db.query('UPDATE assets SET host_missing=false WHERE id=$1', [base.assetId]);
    if (base?.sha256 === next.object.sha256) continue;
    await files.write(next.object, next.bytes);
    await recordObject(db, next.object);
    const filename = path.split('/').at(-1)!;
    if (base) await insertRevision(db, base, base.ordinal + 1, filename, next.object, actor, {});
    else await insertInitial(db, projectId, actor, basename(filename, extname(filename)), path.slice(0, -filename.length).replace(/\/$/, ''),
      filename, next.object, false, false);
  }
}

async function insertRevision(db: Executor, base: Reference, ordinal: number, filename: string, object: FileObject, actor: string,
  provenance: Record<string, string>, note = ''): Promise<Reference> {
  const ref = { assetId: base.assetId, versionId: randomUUID() };
  await db.query(`INSERT INTO asset_versions (id,asset_id,ordinal,base_id,sha256,filename,author,note,provenance,mime)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
  [ref.versionId, ref.assetId, ordinal, base.versionId, object.sha256, filename, actor, note, provenance, object.mime]);
  await db.query('UPDATE assets SET latest_id=$2,updated_at=now() WHERE id=$1', [ref.assetId, ref.versionId]);
  return ref;
}

export interface Upload {
  projectId: string;
  actor: string;
  operationId: string;
  filename: string;
  folder: string;
  bytes: Buffer;
  autoTag?: boolean;
  preservePath?: boolean;
  createOnly?: boolean;
  numberOnConflict?: boolean;
  checkDesktopDirectory?: boolean;
  unlimitedAssets?: boolean;
  reuseExactPath?: boolean;
  preserveFormat?: boolean;
  expectedPath?: string;
  base?: Reference;
  copyFrom?: Reference;
  note?: string;
  provenance?: Record<string, string>;
  writeDesktop?: (relative: string, digest: string, previous: string | null, bytes: Buffer) => Promise<void>;
}

export async function saveBlenderAssets(pool: pg.Pool, files: FileObjects, projectId: string, actor: string, runId: string,
  folder: string, stem: string, glb: Buffer, blend: Buffer, localWritten = false, unlimitedAssets = false) {
  const saved = await saveBlenderFiles(pool, files, projectId, actor, runId, folder, stem, [['glb', glb], ['blend', blend]], localWritten, undefined, undefined, unlimitedAssets);
  return { glb: saved.glb!, blend: saved.blend! };
}

export async function saveBlenderFiles(pool: pg.Pool, files: FileObjects, projectId: string, actor: string, runId: string,
  folder: string, stem: string, outputs: readonly (readonly [BlenderFileFormat, Buffer])[], localWritten = false, overwrite?: BlenderOverwriteTarget, outputId?: string, unlimitedAssets = false) {
  if (overwrite && (outputs.length !== 1 || (stem + '.' + outputs[0][0]).toLowerCase() !== overwrite.filename.toLowerCase())) {
    throw new AppError(400, '请选择要覆盖的同名同格式模型文件。');
  }
  const inputs = await Promise.all(outputs.map(async ([extension, bytes]) => {
    const filename = overwrite?.filename ?? stem + '.' + extension;
    const relative = [folder, filename].filter(Boolean).join('/');
    if (!validProjectNamePart(filename) || filename.length > 230 || relative.length > maxProjectPath) {
      throw new AppError(400, '模型的目标路径无效。');
    }
    return { extension, bytes, filename, relative, object: await inspectMedia(bytes, filename, unlimitedAssets) };
  }));
  return transaction(pool, async db => {
    const project = await requireProject(db, projectId, actor, 'owner');
    await db.query('SELECT id FROM projects WHERE id=$1 FOR UPDATE', [projectId]);
    const legacy = (await db.query<{ saved: BlenderSavedFiles | null }>(
      "SELECT blender_model->'saved' AS saved FROM agent_runs WHERE id=$1 FOR UPDATE", [runId])).rows[0]?.saved;
    const model = outputId ? (await db.query<{ saved: BlenderSavedFiles | null }>(
      "SELECT data#>'{model,saved}' AS saved FROM agent_outputs WHERE run_id=$1 AND id=$2 AND data->>'kind'='model'", [runId, outputId])).rows[0]
      : { saved: legacy };
    if (!model) throw new AppError(404, '找不到此建模候选。');
    const saved = model.saved ?? {};
    const pending: typeof inputs = [];
    for (const input of inputs) {
      const previous = saved[input.extension];
      if (!previous) { pending.push(input); continue; }
      const original = await db.query('SELECT a.folder,v.filename FROM assets a JOIN asset_versions v ON v.asset_id=a.id WHERE v.id=$1',
        [previous.versionId]);
      if (original.rows[0]?.folder !== folder || original.rows[0]?.filename !== input.filename || (overwrite && previous.assetId !== overwrite.assetId)) {
        throw new AppError(409, '此格式已使用其他文件名保存。');
      }
    }
    if (!pending.length) return saved;
    const local = projectRunsOnDesktop(project);
    if (local !== localWritten) throw new AppError(409, local ? '请在新版桌面客户端中保存本机 Blender 模型。' : '请选择绑定的本机工程。');
    const location = project.location?.host.kind === 'ssh' ? project.location : null;
    const existing = (await db.query<Reference & { filename: string; sha256: string; mime: string; ordinal: number; relative: string;
      baseId: string | null; baseSha256: string | null }>(`SELECT a.id AS "assetId",v.id AS "versionId",v.filename,v.sha256,v.ordinal,
      COALESCE(v.mime,f.mime) AS mime,v.base_id AS "baseId",base.sha256 AS "baseSha256",
      COALESCE(a.host_path,concat_ws('/',nullif(a.folder,''),v.filename)) AS relative
      FROM assets a JOIN asset_versions v ON v.id=a.latest_id JOIN file_objects f ON f.sha256=v.sha256
      LEFT JOIN asset_versions base ON base.id=v.base_id
      WHERE a.project_id=$1 AND a.folder=$2 AND a.deleted_at IS NULL AND NOT a.host_missing
      AND (lower(v.filename)=ANY($3::text[]) OR a.host_path=ANY($4::text[]))`,
    [projectId, folder, pending.map(i => i.filename.toLowerCase()), pending.map(i => i.relative)])).rows;
    const target = overwrite && existing.find(row => row.assetId === overwrite.assetId && row.filename === overwrite.filename
      && row.relative === pending[0].relative && row.mime === pending[0].object.mime);
    // A directory refresh can index the completed write before a local confirmation or an SSH retry.
    const adoptedOverwrite = target && overwrite && (local || location) && target.baseId === overwrite.versionId && target.baseSha256 === overwrite.sha256
      && target.sha256 === pending[0].object.sha256;
    if (overwrite && !(target && (adoptedOverwrite || (target.versionId === overwrite.versionId && target.sha256 === overwrite.sha256)))) {
      throw new AppError(409, '要覆盖的模型已变更，请刷新后重新确认。');
    }
    if (!overwrite && existing.length && (!local || existing.some(row => !pending.some(i => row.filename === i.filename && row.sha256 === i.object.sha256)))) {
      throw new AppError(409, '目标目录已有同名模型或 Blender 源文件，请更换名称。');
    }
    if (!overwrite && (await db.query('SELECT 1 FROM folders WHERE project_id=$1 AND lower(path)=ANY($2::text[])',
      [projectId, pending.map(i => i.relative.toLowerCase())])).rowCount) throw new AppError(409, '目标目录已有同名文件夹。');
    await files.lockWrites(db);
    const result = { ...saved };
    for (const { extension, filename, relative, bytes, object } of pending) {
      // Another desktop window may already have indexed the exact files created by this save.
      const indexed = overwrite ? (adoptedOverwrite ? target : undefined) : existing.find(row => row.filename === filename);
      if (indexed) result[extension] = { assetId: indexed.assetId, versionId: indexed.versionId };
      else {
        if (!location) await files.write(object, bytes);
        await recordObject(db, object, !location);
        const provenance = { runId, ...(outputId && { outputId }), ...(location && { hostFile: relative }) };
        const ref = target ? await insertRevision(db, target, target.ordinal + 1, filename, object, actor, provenance)
          : await insertInitial(db, projectId, actor, stem, folder, filename, object, false, false, provenance);
        if (location) await db.query('UPDATE assets SET host_path=$2 WHERE id=$1', [ref.assetId, relative]);
        result[extension] = ref;
      }
      if (extension !== 'blend') await copyCandidateNotes(db, runId, result[extension].versionId, 'model', outputId);
    }
    if (outputId) await updateOutputField(db, runId, outputId, 'model', 'saved', result);
    else await db.query("UPDATE agent_runs SET blender_model=jsonb_set(blender_model,'{saved}',$2::jsonb) WHERE id=$1", [runId, JSON.stringify(result)]);
    if (location && overwrite) {
      const { relative, bytes, object } = pending[0];
      if (adoptedOverwrite) await hostDirectoryOperation(location, 'verify', { relative, sha256: object.sha256 });
      else await hostDirectoryOperation(location, 'save', { relative, sha256: object.sha256, previousSha256: overwrite.sha256, bytes });
    } else if (location) {
      await hostDirectoryOperation(location, 'createFiles', { files: pending.map(i => ({
        relative: i.relative, sha256: i.object.sha256, bytes: i.bytes.toString('base64'),
      })) });
    }
    return result;
  });
}

export async function saveImage(pool: pg.Pool, files: FileObjects, input: Upload) {
  return saveFileVersion(pool, files, input, await inspectImage(input.bytes, input.unlimitedAssets));
}

export async function saveAsset(pool: pg.Pool, files: FileObjects, input: Upload) {
  return saveFileVersion(pool, files, input, await inspectMedia(input.bytes, input.filename.trim(), input.unlimitedAssets));
}

export async function copyAsset(pool: pg.Pool, files: FileObjects, input: Omit<Upload, 'bytes'>, source: Reference) {
  const { version } = await loadVersion(pool, input.projectId, source);
  if (!validProjectNamePart(input.filename) || formatForFilename(input.filename)?.[1] !== version.mime
    || [input.folder, input.filename].filter(Boolean).join('/').length > maxProjectPath) {
    throw new AppError(400, '副本名称无效，请保留原文件格式。');
  }
  const bytes = await files.read(version.sha256, version.id);
  return saveFileVersion(pool, files, { ...input, bytes, createOnly: true, copyFrom: source }, version);
}

// Disk snapshots also preserve boards written by other tools. Only opening a board in the
// editor requires support for every node type. User uploads and editor saves use saveAsset.
export async function indexLocalWhiteboard(pool: pg.Pool, files: FileObjects, input: Upload, expectedDigest: string) {
  if (formatForFilename(input.filename)?.[1] !== whiteboardMime) throw new AppError(415, '请选择 .canvas 白板。');
  if (!input.bytes.length || (!input.unlimitedAssets && input.bytes.length > maxWhiteboardBytes)) throw new AppError(413, '白板大小超出可索引范围。');
  const digest = sha256(input.bytes);
  if (digest !== expectedDigest) throw new AppError(409, '本机白板已变更，请刷新目录。');
  return saveFileVersion(pool, files, { ...input, preservePath: true }, {
    sha256: digest, bytes: input.bytes.length, mime: whiteboardMime, width: 0, height: 0, alpha: false,
  });
}

export async function currentSavedPath(db: Executor, projectId: string, ref: Reference, digest: string, expectedPath?: string) {
  const { rows: [row] } = await db.query<{ relative: string }>(`SELECT COALESCE(a.host_path,concat_ws('/',nullif(a.folder,''),v.filename)) AS relative
    FROM assets a JOIN asset_versions v ON v.id=a.latest_id WHERE a.project_id=$1 AND a.id=$2 AND a.latest_id=$3
    AND a.deleted_at IS NULL AND NOT a.host_missing AND v.sha256=$4`, [projectId, ref.assetId, ref.versionId, digest]);
  if (!row || expectedPath !== undefined && row.relative !== expectedPath) {
    throw new AppError(409, '之前保存的目标已有变化，请重新选择最新版。');
  }
  return row.relative;
}

async function availableUploadName(db: Executor, projectId: string, folder: string, requested: string, location: ProjectLocation | null) {
  const prefix = folder ? folder + '/' : '';
  const limit = Math.min(230, maxProjectPath - prefix.length);
  if (requested.length > limit || !validProjectNamePart(requested)) throw new AppError(400, '文件名无效。');
  const { rows } = await db.query<{ name: string }>(`SELECT v.filename AS name FROM assets a
    JOIN asset_versions v ON v.id=a.latest_id
    WHERE a.project_id=$1 AND lower(a.folder)=lower($2) AND (NOT a.host_missing OR a.host_path IS NOT NULL)
    UNION ALL
    SELECT substring(path from char_length($3::text)+1) FROM folders
    WHERE project_id=$1 AND lower(left(path,char_length($3)))=lower($3)`, [projectId, folder, prefix]);
  const taken = new Set(rows.map(row => row.name.normalize('NFC').toLowerCase()));
  if (location) {
    const names = await uploadFolderNames(location, folder);
    for (const name of names) taken.add(name.normalize('NFC').toLowerCase());
  }
  if (!taken.has(requested.toLowerCase())) return requested;
  const extension = extname(requested);
  const stem = basename(requested, extension);
  for (let number = 1; ; number++) {
    const suffix = String(number) + extension;
    const length = limit - suffix.length;
    if (length < 1) throw new AppError(400, '文件路径太长，请缩短文件名或移动到上层目录。');
    const shortened = stem.slice(0, length).replace(/[\uD800-\uDBFF]$/, '');
    const candidate = shortened + suffix;
    if (validProjectNamePart(candidate) && !taken.has(candidate.toLowerCase())) return candidate;
  }
}

type SavedFile = Reference & { deduplicated: boolean; filename?: string };

async function saveFileVersion(pool: pg.Pool, files: FileObjects, input: Upload, object: FileObject) {
  const requested = input.filename.normalize('NFC').trim();
  if (!requested || requested.length > 230 || /[\\/\u0000-\u001f\u007f]/.test(requested) || ['.', '..'].includes(requested)) {
    throw new AppError(400, '文件名无效。');
  }
  const autoTag = Boolean(input.autoTag) && imageMimes.includes(object.mime);
  const fingerprint = sha256(JSON.stringify([object.sha256, requested, input.folder, input.base, input.note, input.provenance,
    ...(input.preservePath ? [true] : []), ...(input.createOnly ? ['createOnly'] : []),
    ...(input.reuseExactPath ? ['reuseExactPath'] : []),
    ...(input.numberOnConflict ? ['numberOnConflict'] : []),
    ...(input.copyFrom ? [input.copyFrom] : [])]));
  return transaction(pool, async db => {
    const project = await requireProject(db, input.projectId, input.actor, 'owner');
    await db.query('SELECT id FROM projects WHERE id=$1 FOR UPDATE', [input.projectId]);
    const location = project.location?.host.kind === 'ssh' ? project.location : null;
    const directoryFile = Boolean(project.location) || !projectUsesVersions(project);
    const preservePath = directoryFile || input.createOnly || input.reuseExactPath || object.mime === whiteboardMime || Boolean(input.preservePath);
    const replay = (await db.query<{ actor: string; fingerprint: string; result: SavedFile }>(
      'SELECT actor,fingerprint,result FROM operations WHERE project_id=$1 AND id=$2', [input.projectId, input.operationId])).rows[0];
    if (replay) {
      if (replay.actor !== input.actor || replay.fingerprint !== fingerprint) throw new AppError(409, '操作编号已用于另一次提交。');
      if (input.expectedPath !== undefined || input.writeDesktop) {
        const relative = await currentSavedPath(db, input.projectId, replay.result, object.sha256, input.expectedPath);
        if (location) await hostDirectoryOperation(location, 'verify', { relative, sha256: object.sha256 });
        else if (input.writeDesktop) await input.writeDesktop(relative, object.sha256, object.sha256, input.bytes);
      }
      return replay.result;
    }
    const numbered = input.createOnly && input.numberOnConflict && !input.base;
    const uploadDirectory = input.checkDesktopDirectory ? project.location ?? null : location;
    let filename = requested;
    let ref: Reference | undefined;
    if (!input.base && (input.reuseExactPath || (!input.provenance && !input.createOnly))) {
      ref = (await db.query<Reference>(`SELECT a.id AS "assetId",v.id AS "versionId" FROM assets a
        JOIN asset_versions v ON v.id=a.latest_id JOIN file_objects f ON f.sha256=v.sha256
        WHERE a.project_id=$1 AND v.sha256=$2 AND a.deleted_at IS NULL AND NOT a.host_missing AND COALESCE(v.mime,f.mime)=$6
          AND (NOT $3::boolean OR (a.folder=$4 AND v.filename=$5)) LIMIT 1`, [input.projectId, object.sha256, preservePath, input.folder, filename, object.mime])).rows[0];
    }
    if (numbered && !ref) filename = await availableUploadName(db, input.projectId, input.folder, requested, uploadDirectory);
    const deduplicated = Boolean(ref);
    const requestedPath = [input.folder, filename].filter(Boolean).join('/');
    if (!input.base && (input.copyFrom || input.reuseExactPath) && (await db.query(`
      SELECT 1 FROM folders WHERE project_id=$1 AND lower(path)=lower($2)`, [input.projectId, requestedPath])).rowCount) {
      throw new AppError(409, '目标目录已有同名文件夹。');
    }
    if (!input.base && preservePath && !ref && (await db.query(`SELECT 1 FROM assets a
      JOIN asset_versions v ON v.id=a.latest_id WHERE a.project_id=$1 AND a.folder=$2 AND NOT a.host_missing
        AND (v.filename=$3 OR ($4::boolean AND lower(v.filename)=lower($3))) LIMIT 1`,
    [input.projectId, input.folder, filename, project.location?.host.kind !== 'ssh'])).rowCount) {
      throw new AppError(409, '工作区已有同名文件，请更新现有素材的版本。');
    }
    if (files.trial) await requireTrialVersions(db, input.projectId, deduplicated ? 0 : 1);
    if (!ref) {
      const absent = location && !input.base ? (await db.query<Reference>(`SELECT id AS "assetId",latest_id AS "versionId"
        FROM assets WHERE project_id=$1 AND host_path=$2 AND host_missing`, [input.projectId, requestedPath])).rows[0] : undefined;
      const base = input.base ?? absent;
      let relative = requestedPath;
      let previous: string | null = null;
      let versionFilename = filename;
      let ordinal = 1;
      if (base) {
        const current = (await db.query<{ id: string; ordinal: number; mime: string; filename: string; relative: string; sha256: string; host_missing: boolean }>(`SELECT v.id,v.ordinal,COALESCE(v.mime,f.mime) AS mime,v.filename,v.sha256,a.host_missing,
          COALESCE(a.host_path,concat_ws('/',nullif(a.folder,''),v.filename)) AS relative FROM assets a
          JOIN asset_versions v ON v.id=a.latest_id JOIN file_objects f ON f.sha256=v.sha256
          WHERE a.project_id=$1 AND a.id=$2 AND a.deleted_at IS NULL FOR UPDATE OF a`, [input.projectId, base.assetId])).rows[0];
        if (!current) throw new AppError(404, '找不到该素材。');
        if (base.versionId !== current.id) throw new AppError(409, '素材已有更新，请重新打开文件后再保存。');
        if (input.expectedPath !== undefined && input.expectedPath !== current.relative) {
          throw new AppError(409, '目标文件的位置已改变，请刷新后重试。');
        }
        if (mediaKind(current.mime) !== mediaKind(object.mime)) throw new AppError(422, '更新文件必须与原素材类型一致。');
        if ((directoryFile || input.preserveFormat) && current.mime !== object.mime) {
          throw new AppError(422, '更新素材时必须保留原文件格式。');
        }
        if (directoryFile || input.writeDesktop) {
          if (current.host_missing && !absent) throw new AppError(409, '主机上的原文件已移除，请刷新目录。');
          relative = current.relative;
          previous = current.host_missing ? null : current.sha256;
          versionFilename = current.filename;
        }
        ordinal = current.ordinal + 1;
      }
      await files.lockWrites(db);
      if (!location) await files.write(object, input.bytes);
      await recordObject(db, object, !location);
      const provenance = { ...input.provenance, ...(location && { hostFile: relative }) };
      if (base) {
        ref = await insertRevision(db, base, ordinal, versionFilename, object, input.actor, provenance, input.note);
        if (autoTag) await db.query(`INSERT INTO tag_jobs(version_id,tag_revision,state)
          SELECT $2,tag_revision,'queued' FROM assets WHERE id=$1`, [ref.assetId, ref.versionId]);
      } else {
        ref = await insertInitial(db, input.projectId, input.actor, basename(filename, extname(filename)), input.folder,
          filename, object, autoTag, false, provenance);
        if (input.copyFrom) {
          await db.query('UPDATE assets SET description=(SELECT description FROM assets WHERE id=$2) WHERE id=$1',
            [ref.assetId, input.copyFrom.assetId]);
          await db.query('INSERT INTO asset_tags(asset_id,tag_id) SELECT $1,tag_id FROM asset_tags WHERE asset_id=$2',
            [ref.assetId, input.copyFrom.assetId]);
          await db.query('INSERT INTO model_previews(version_id,views,cover) SELECT $1,views,cover FROM model_previews WHERE version_id=$2',
            [ref.versionId, input.copyFrom.versionId]);
        }
      }
      if (location) {
        await db.query('UPDATE assets SET host_path=$2,host_missing=false WHERE id=$1', [ref.assetId, relative]);
        await hostDirectoryOperation(location, 'save', { relative, sha256: object.sha256, previousSha256: previous, bytes: input.bytes });
      } else if (input.writeDesktop) {
        if (!previous && !input.reuseExactPath) throw new AppError(409, '找不到本机原文件。');
        await input.writeDesktop(relative, object.sha256, previous, input.bytes);
      }
    } else if (location) {
      // A stale catalog entry cannot make an upload succeed when the source file has changed.
      await hostDirectoryOperation(location, 'verify', { relative: requestedPath, sha256: object.sha256 });
    } else if (input.writeDesktop && input.reuseExactPath) {
      await input.writeDesktop(requestedPath, object.sha256, null, input.bytes);
    }
    const result: SavedFile = { ...ref, deduplicated, ...(numbered && { filename }) };
    await db.query(`INSERT INTO operations (project_id,id,actor,kind,fingerprint,result) VALUES ($1,$2,$3,'save_image',$4,$5)`,
      [input.projectId, input.operationId, input.actor, fingerprint, result]);
    return result;
  });
}

export async function publishDraft(db: Executor, projectId: string, actor: string, ref: Reference) {
  await db.query('SELECT id FROM projects WHERE id=$1 FOR UPDATE', [projectId]);
  const project = await requireProject(db, projectId, actor, 'owner');
  if (!projectUsesVersions(project)) throw new AppError(409, '此工程未启用版本管理。');
  const asset = (await db.query<{ latest_id: string; published_id: string | null }>(
    'SELECT latest_id,published_id FROM assets WHERE project_id=$1 AND id=$2 AND deleted_at IS NULL FOR UPDATE', [projectId, ref.assetId])).rows[0];
  if (!asset) throw new AppError(404, '找不到该素材。');
  if (asset.published_id === ref.versionId) return;
  if (asset.latest_id !== ref.versionId) throw new AppError(409, '当前草稿已变化，请刷新后重试。');
  await db.query('UPDATE asset_versions SET published_at=now() WHERE id=$1', [ref.versionId]);
  await db.query('UPDATE assets SET published_id=$2,updated_at=now() WHERE id=$1', [ref.assetId, ref.versionId]);
}

export async function updateAsset(pool: pg.Pool, projectId: string, assetId: string,
  update: { name?: string; description?: string; folder?: string }) {
  await transaction(pool, async db => {
    await db.query('SELECT id FROM projects WHERE id=$1 FOR UPDATE', [projectId]);
    if (update.folder) await recordFolders(db, projectId, update.folder);
    if (update.folder !== undefined) {
      const location = await projectHostDirectory(db, projectId);
      if (location) {
        const { rows: [asset] } = await db.query<{ filename: string; relative: string; sha256: string }>(
          `SELECT v.filename,v.sha256,COALESCE(a.host_path,concat_ws('/',nullif(a.folder,''),v.filename)) AS relative
           FROM assets a JOIN asset_versions v ON a.latest_id=v.id WHERE a.project_id=$1 AND a.id=$2 AND NOT a.host_missing`, [projectId, assetId]);
        if (!asset) throw new AppError(404, '主机上没有此素材。');
        const target = [update.folder, asset.filename].filter(Boolean).join('/');
        if (target !== asset.relative) {
          await db.query('UPDATE assets SET host_path=$2 WHERE id=$1', [assetId, target]);
          await hostDirectoryOperation(location, 'move', { relative: asset.relative, target, sha256: asset.sha256 });
        }
      }
    }
    const result = await db.query(`UPDATE assets SET name=COALESCE($3,name),description=COALESCE($4,description),folder=COALESCE($5,folder),updated_at=now()
      WHERE id=$1 AND project_id=$2 AND deleted_at IS NULL`, [assetId, projectId, update.name, update.description, update.folder]);
    if (!result.rowCount) throw new AppError(404, '找不到该素材。');
  });
}

export async function replaceTags(pool: pg.Pool, projectId: string, assetId: string, tags: string[]) {
  await writeAssetTags(pool, projectId, assetId, tags, 'replace');
}

export async function setAssetTag(pool: pg.Pool, projectId: string, assetId: string, tagId: string, selected: boolean) {
  await writeAssetTags(pool, projectId, assetId, [tagId], selected ? 'add' : 'remove');
}

async function writeAssetTags(pool: pg.Pool, projectId: string, assetId: string, tags: string[], action: 'replace' | 'add' | 'remove') {
  await transaction(pool, async db => {
    const asset = await db.query('SELECT id FROM assets WHERE project_id=$1 AND id=$2 FOR UPDATE', [projectId, assetId]);
    if (!asset.rowCount) throw new AppError(404, '找不到该素材。');
    const valid = await db.query('SELECT id FROM tags WHERE project_id=$1 AND id=ANY($2::uuid[])', [projectId, tags]);
    if (valid.rowCount !== new Set(tags).size) throw new AppError(400, '请选择当前项目已有的标签。');
    if (action === 'replace') await db.query('DELETE FROM asset_tags WHERE asset_id=$1', [assetId]);
    if (action === 'remove') await db.query('DELETE FROM asset_tags WHERE asset_id=$1 AND tag_id=ANY($2::uuid[])', [assetId, tags]);
    else await db.query('INSERT INTO asset_tags (asset_id,tag_id) SELECT $1,unnest($2::uuid[]) ON CONFLICT DO NOTHING', [assetId, tags]);
    await db.query('UPDATE assets SET tag_revision=tag_revision+1,updated_at=now() WHERE id=$1', [assetId]);
  });
}

const commentFields = 'id,number,author,text,region,resolved,created_at AS "createdAt"';

export async function commentsFor(db: Executor, versionId: string) {
  return (await db.query<Comment>(`SELECT c.id,c.number,c.author,c.text,c.region,c.resolved,c.created_at AS "createdAt",
    CASE WHEN n.id IS NOT NULL THEN ${noteJson} END AS visual FROM comments c LEFT JOIN visual_notes n ON n.id=c.visual_note_id
    WHERE c.version_id=$1 ORDER BY c.created_at,c.id`, [versionId])).rows;
}

export async function addComment(pool: pg.Pool, ref: Reference, login: string, text: string, region: Region | null) {
  return transaction(pool, async db => {
    await db.query('SELECT id FROM asset_versions WHERE id=$1 FOR UPDATE', [ref.versionId]);
    const id = randomUUID();
    return (await db.query<Comment>(`INSERT INTO comments (id,version_id,number,author,text,region)
      VALUES ($1,$2,CASE WHEN $5::jsonb IS NOT NULL THEN (SELECT COALESCE(MAX(number),0)+1 FROM comments WHERE version_id=$2) END,$3,$4,$5)
      RETURNING ${commentFields}`, [id, ref.versionId, login, text, region])).rows[0];
  });
}

export async function snapshotReferences(db: Executor, projectId: string, refs: Reference[]): Promise<ReferenceSnapshot[]> {
  return Promise.all(refs.map(async ref => {
    const { name, version } = await loadVersion(db, projectId, ref);
    return { ...ref, name, version, comments: await commentsFor(db, ref.versionId) };
  }));
}
