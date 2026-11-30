import { unlimitedAssetBytes } from './asset-size-policy.ts';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createRequire } from 'node:module';
import { readdir } from 'node:fs/promises';
import type { ProjectLocation } from '../shared/contracts.ts';
import { AppError } from './config.ts';
import type { Executor } from './database.ts';
import type { FileByteRange, FileObject } from './files.ts';

export type AgentRepositoryQuery = { operation: 'status' | 'history' | 'diff' | 'stagedDiff' | 'stage' | 'unstage' | 'commit' | 'commitStaged'; paths?: string[]; message?: string };
export const { maxSvnCommitBytes, versionCommand, agentVersionOperation } = createRequire(import.meta.url)('../desktop/vcs-command.cjs') as {
  maxSvnCommitBytes: number;
  versionCommand(provider: string, action: string, value?: string): string[];
  agentVersionOperation(provider: string, query: AgentRepositoryQuery): { action: string; value?: string };
};
const { sshOperation } = createRequire(import.meta.url)('../desktop/project-ssh.cjs') as {
  sshOperation: (destination: string, operation: string, payload: object, native: boolean, range?: FileByteRange, unlimitedAssets?: boolean) => Promise<unknown>;
};
const { localDirectory } = createRequire(import.meta.url)('../desktop/version-folders.cjs') as {
  localDirectory: (root: string, parts: string[]) => Promise<string>;
};

export type HostDirectoryTransport = (location: ProjectLocation, operation: string, payload: Record<string, unknown>, range?: FileByteRange) => Promise<unknown>;
const hostTransport = new AsyncLocalStorage<HostDirectoryTransport>();
export function withHostDirectoryTransport<T>(transport: HostDirectoryTransport, work: () => T): T {
  return hostTransport.run(transport, work);
}

export async function hostDirectoryOperation<T>(location: ProjectLocation, operation: string, payload: Record<string, unknown> = {}, range?: FileByteRange): Promise<T> {
  if (location.host.kind !== 'ssh') throw new AppError(400, '请选择 SSH 主机工程。');
  const transport = hostTransport.getStore();
  if (transport) return await transport(location, operation, payload, range) as T;
  const destination = location.host.destination;
  const native = (process.env.GAMESPARKER_NATIVE_AGENT_HOSTS ?? '').split(',').some(alias => alias.trim() === destination);
  try {
    return await sshOperation(destination, operation, { ...payload, directory: location.directory }, native, range, unlimitedAssetBytes()) as T;
  } catch (error) {
    const status = (error as { statusCode?: number }).statusCode;
    throw new AppError(status ?? 503, error instanceof Error ? error.message : '无法连接工程主机。');
  }
}

export const probeHostDirectory = (location: ProjectLocation) => hostDirectoryOperation<{ hostname?: string }>(location, 'probe');

export async function uploadFolderNames(location: ProjectLocation, folder: string) {
  if (location.host.kind === 'ssh') return hostDirectoryOperation<string[]>(location, 'names', { folder });
  try {
    return await readdir(await localDirectory(location.directory, folder ? folder.split('/') : []));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new AppError(409, '无法读取目标目录，请检查工程目录后重试。');
  }
}

export async function projectHostDirectory(db: Executor, projectId: string) {
  const { rows: [row] } = await db.query<{ location: ProjectLocation | null }>(
    'SELECT location FROM projects WHERE id=$1', [projectId]);
  return row?.location?.host.kind === 'ssh' ? row.location : null;
}

export interface HostCatalog {
  files: (Omit<FileObject, 'mime'> & { relative: string })[];
  folders: string[];
  oversized?: string[];
}

export async function readHostVersion(db: Executor, digest: string, versionId: string, { verifyOnly = false, range }: {
  verifyOnly?: boolean;
  range?: FileByteRange;
} = {}) {
  const { rows: [row] } = await db.query<{
    location: ProjectLocation | null; relative: string; live: boolean; missing: boolean; archivedOnHost: boolean;
  }>(`SELECT p.location,COALESCE(a.host_path,concat_ws('/',nullif(a.folder,''),v.filename)) AS relative,
     a.latest_id=v.id AS live,a.host_missing AS missing,v.provenance ? 'hostFile' AS "archivedOnHost"
     FROM asset_versions v JOIN assets a ON a.id=v.asset_id JOIN projects p ON p.id=a.project_id
     WHERE v.id=$1 AND v.sha256=$2`, [versionId, digest]);
  if (!row) throw new AppError(404, '找不到该文件版本。');
  if (row.location?.host.kind !== 'ssh') return;
  if (row.live && !row.missing) {
    const payload = { relative: row.relative, sha256: digest };
    if (!verifyOnly) return hostDirectoryOperation<Buffer>(row.location, 'read', payload, range);
    await hostDirectoryOperation(row.location, 'verify', payload);
    return;
  }
  if (row.archivedOnHost) return hostDirectoryOperation<Buffer>(row.location, 'revision', { sha256: digest }, range);
  // Pre-host versions live in the original immutable history. Access still requires a connected host.
  await probeHostDirectory(row.location);
}
