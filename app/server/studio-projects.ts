import { readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import type pg from 'pg';
import sharp from 'sharp';
import { readTemplateFiles } from '../desktop/project-templates.cjs';
import type { Project, ProjectLocation, Reference } from '../shared/contracts.ts';
import type { WhiteboardDocument } from '../shared/whiteboard.ts';
import { requireProject } from './access.ts';
import { AppError } from './config.ts';
import { transaction } from './database.ts';
import type { Executor } from './database.ts';
import { sha256 } from './files.ts';
import type { FileObject, FileObjects } from './files.ts';
import { createProjectRecord, identifier, projectsFor, seedManagedAssets } from './library.ts';
import type { ManagedSeedAsset } from './library.ts';
import { inspectMedia } from './media.ts';
import { hostDirectoryOperation } from './host-directory.ts';

export const studioTemplates = {
  'pixel-farm': { id: '3625c442-0660-5e1c-9ed9-2d97b574d4b7', name: '像素农场' },
  'realistic-interior': { id: '9841d2e9-751f-59ac-8bcf-b84c20ed32d6', name: '窗畔晨昏' },
  'cartoon-match': { id: '90dcd9df-ee8c-5541-8349-c6fb3615774d', name: '糖果三消' },
} as const;

export type StudioTemplateId = keyof typeof studioTemplates;
export const studioTemplateIds = Object.keys(studioTemplates) as StudioTemplateId[];

export interface StudioProject extends Project {
  templateId: StudioTemplateId;
  templatePublicId: string;
  templateDefault: boolean;
  entry: Reference | null;
}

interface StudioProjectInput {
  id: string;
  name: string;
  templateId: StudioTemplateId;
  location?: ProjectLocation;
  initializeGit?: boolean;
}

interface StudioProjectMetadata {
  id: string;
  templateId: StudioTemplateId;
  templateDefault: boolean;
  initialName: string;
  sshCreationFingerprint: string | null;
  entry: Reference | null;
}

interface PreparedAsset {
  relative: string;
  bytes: Buffer;
  object: FileObject;
}

const farmBoardPath = '像素农场素材工作板.canvas';
const farmMaterials = [
  ['scene', '素材/晨光农场.webp', 'image/webp', 0, 30, 500, 265],
  ['pond', '素材/钓鱼池.webp', 'image/webp', 0, 320, 300, 169],
  ['characters', '素材/农夫与小动物动作图集.png', 'image/png', 570, 30, 270, 400],
  ['tools', '素材/农具与界面图集.png', 'image/png', 870, 30, 270, 356],
] as const;

function farmBoard(files: ReadonlyMap<string, Reference>): WhiteboardDocument {
  return {
    nodes: farmMaterials.map(([id, file, mime, x, y, width, height]) => {
      const reference = files.get(file);
      if (!reference) throw new Error('像素农场模板缺少白板所需素材。');
      return { id, type: 'file', file, mime, x, y, width, height, pixel: true, ...reference };
    }),
    edges: [
      { id: 'scene-pond', fromNode: 'scene', fromSide: 'bottom', toNode: 'pond', toSide: 'top' },
      { id: 'scene-characters', fromNode: 'scene', fromSide: 'right', toNode: 'characters', toSide: 'left' },
      { id: 'characters-tools', fromNode: 'characters', fromSide: 'right', toNode: 'tools', toSide: 'left' },
    ],
  };
}

function templateUuid(parts: string[]) {
  const hash = sha256(JSON.stringify(parts));
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

const railCrops = {
  'pixel-farm': { left: 810, top: 70, width: 294, height: 294 },
  'realistic-interior': { left: 603, top: 0, width: 310, height: 310 },
  'cartoon-match': { left: 436, top: 210, width: 430, height: 430 },
};
const covers = new Map<string, Promise<Buffer>>();

export function studioTemplateCover(templateId: StudioTemplateId, rail = false): Promise<Buffer> {
  const key = `${templateId}:${rail}`;
  const cached = covers.get(key);
  if (cached) return cached;
  const filename = new URL(`../web/home-art/${templateId}.webp`, import.meta.url);
  const promise = readFile(filename).then(bytes => {
    const image = sharp(bytes).rotate();
    if (rail) image.extract(railCrops[templateId]);
    return image.resize(128, 128, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 90 }).toBuffer();
  }).catch(error => { covers.delete(key); throw error; });
  covers.set(key, promise);
  return promise;
}

const preparedTemplates = new Map<StudioTemplateId, Promise<readonly PreparedAsset[]>>();

function prepareTemplate(templateId: StudioTemplateId): Promise<readonly PreparedAsset[]> {
  const cached = preparedTemplates.get(templateId);
  if (cached) return cached;
  const promise = readTemplateFiles(templateId).then(async files => {
    const prepared: PreparedAsset[] = [];
    for (const { relative, bytes } of files) {
      prepared.push({ relative, bytes, object: await inspectMedia(bytes, posix.basename(relative)) });
    }
    return prepared;
  }).catch(error => { preparedTemplates.delete(templateId); throw error; });
  preparedTemplates.set(templateId, promise);
  return promise;
}

async function prepareProjectAssets(projectId: string, actor: string, templateId: StudioTemplateId, remote: boolean) {
  const assets: ManagedSeedAsset[] = [];
  const references = new Map<string, Reference>();
  function add({ relative, bytes, object }: PreparedAsset) {
    const assetId = templateUuid(['studio-asset', projectId, relative]);
    const reference = { assetId, versionId: templateUuid(['studio-version', assetId, object.sha256]) };
    const folder = posix.dirname(relative);
    references.set(relative, reference);
    assets.push({ projectId, actor, folder: folder === '.' ? '' : folder, filename: posix.basename(relative), bytes, object, reference,
      hostPath: remote ? relative : undefined });
  }
  for (const prepared of await prepareTemplate(templateId)) add(prepared);
  if (templateId === 'pixel-farm') {
    const bytes = Buffer.from(JSON.stringify(farmBoard(references), null, 2));
    add({ relative: farmBoardPath, bytes, object: await inspectMedia(bytes, farmBoardPath) });
  }
  const entry = references.get('index.html');
  if (!entry) throw new Error('模板工程缺少入口。');
  return { assets, entry };
}

async function metadataFor(db: Executor, login: string, projectId?: string) {
  const { rows } = await db.query<StudioProjectMetadata>(`SELECT s.project_id AS id, s.template_id AS "templateId",
    s.initial_name AS "initialName", s.template_default AS "templateDefault", s.ssh_creation_fingerprint AS "sshCreationFingerprint",
    CASE WHEN a.latest_id IS NOT NULL THEN
      jsonb_build_object('assetId',a.id,'versionId',a.latest_id) END AS entry
    FROM studio_projects s JOIN project_members m ON m.project_id=s.project_id AND m.login=$1 AND m.role='owner'
    LEFT JOIN assets a ON a.id=s.entry_asset_id AND a.project_id=s.project_id AND a.deleted_at IS NULL AND NOT a.host_missing
    WHERE ($2::uuid IS NULL OR s.project_id=$2)`, [login, projectId ?? null]);
  return rows;
}

function withTemplateMetadata(project: Project, { templateId, templateDefault, entry }: StudioProjectMetadata): StudioProject {
  return { ...project, templateId, templateDefault, templatePublicId: studioTemplates[templateId].id, entry };
}

export async function studioWorkspaceProjectsFor(db: Executor, login: string): Promise<(Project | StudioProject)[]> {
  const projects = await projectsFor(db, login);
  const metadata = await metadataFor(db, login);
  const byProject = new Map(metadata.map(item => [item.id, item]));
  return projects.map(project => {
    const item = byProject.get(project.id);
    return item ? withTemplateMetadata(project, item) : project;
  });
}

export async function studioProjectsFor(db: Executor, login: string): Promise<StudioProject[]> {
  return (await studioWorkspaceProjectsFor(db, login)).filter(project => 'templateId' in project);
}

async function createStudioProjects(db: Executor, files: FileObjects, login: string, inputs: readonly StudioProjectInput[], templateDefault = false) {
  const pending = [];
  for (const input of [...inputs].sort((left, right) => left.id.localeCompare(right.id))) {
    const { id, name, templateId, location, initializeGit } = input;
    const sshCreationFingerprint = location?.host.kind === 'ssh'
      ? sha256(JSON.stringify([location.host.destination, location.directory, Boolean(initializeGit)])) : null;
    // Use the normal project creation lock so a Studio ID cannot claim an existing project.
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`project-creation:${id}`]);
    const [previous] = await metadataFor(db, login, id);
    if (previous) {
      if (previous.templateId !== templateId || previous.initialName !== name || previous.templateDefault !== templateDefault
        || previous.sshCreationFingerprint !== sshCreationFingerprint) {
        throw new AppError(409, '项目编号已用于另一个项目。');
      }
      continue;
    }
    const existing = await db.query('SELECT 1 FROM projects WHERE id=$1', [id]);
    if (existing.rowCount) throw new AppError(409, '项目编号已用于另一个项目。');
    const [{ assets, entry }, cover] = await Promise.all([prepareProjectAssets(id, login, templateId, Boolean(sshCreationFingerprint)), studioTemplateCover(templateId)]);
    let projectLocation: ProjectLocation | undefined;
    if (location?.host.kind === 'ssh') {
      const transfers = assets.map(({ hostPath, bytes, object }) => ({ relative: hostPath, sha256: object.sha256, bytes: bytes.toString('base64') }));
      const index = transfers.find(file => file.relative === 'index.html');
      if (!index) throw new Error('模板工程缺少入口。');
      const prepared = await hostDirectoryOperation<{ directory: string; svnUrl: null }>(location, 'prepare', {
        projectName: name, projectId: id, svnUrl: null, initializeGit, templateSeed: { ...index, assets: transfers.filter(file => file !== index) },
      });
      projectLocation = { ...location, ...prepared };
    }
    await createProjectRecord(db, login, name, { id, location: projectLocation });
    await db.query('UPDATE projects SET icon=$2 WHERE id=$1', [id, cover]);
    pending.push({ ...input, assets, entry, sshCreationFingerprint });
  }
  await seedManagedAssets(db, files, pending.flatMap(item => item.assets));
  for (const { id, templateId, name, entry, sshCreationFingerprint } of pending) {
    await db.query('INSERT INTO studio_projects (project_id,template_id,initial_name,entry_asset_id,template_default,ssh_creation_fingerprint) VALUES ($1,$2,$3,$4,$5,$6)',
      [id, templateId, name, entry.assetId, templateDefault, sshCreationFingerprint]);
  }
}

export async function createStudioProject(pool: pg.Pool, files: FileObjects, login: string, input: StudioProjectInput): Promise<StudioProject> {
  const id = identifier.parse(input.id).toLowerCase();
  const name = input.name.trim();
  if (!name || name.length > 80) throw new AppError(400, '项目名称无效。');
  if (!Object.hasOwn(studioTemplates, input.templateId)) throw new AppError(400, '模板工程不存在。');
  return transaction(pool, async db => {
    await createStudioProjects(db, files, login, [{ ...input, id, name }]);
    const project = await requireProject(db, id, login, 'owner');
    const [metadata] = await metadataFor(db, login, id);
    return withTemplateMetadata(project, metadata);
  });
}

export async function seedStudioProjects(pool: pg.Pool, files: FileObjects, login: string): Promise<StudioProject[]> {
  return transaction(pool, async db => {
    const start = await db.query('INSERT INTO studio_starter_catalogs (login) VALUES ($1) ON CONFLICT DO NOTHING', [login]);
    if (start.rowCount) {
      await createStudioProjects(db, files, login, studioTemplateIds.map(templateId => ({
        id: templateUuid(['studio-tenant-project', login, templateId]), name: studioTemplates[templateId].name, templateId,
      })), true);
    }
    return studioProjectsFor(db, login);
  });
}
