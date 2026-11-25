import { posix } from 'node:path';
import type pg from 'pg';
import type { LibraryEntryChange, ProjectLocation } from '../shared/contracts.ts';
import { validProjectNamePart } from '../shared/project-paths.ts';
import { AppError } from './config.ts';
import { sha256 } from './files.ts';
import { agentVersionOperation, hostDirectoryOperation, versionCommand, type AgentRepositoryQuery } from './host-directory.ts';
import { folderPath, loadVersion } from './library.ts';
import { changeLibraryEntry } from './library-entries.ts';

export async function changeAgentAsset(pool: pg.Pool, projectId: string, login: string, runId: string,
  versionId: string, source: string, newName?: string, changeDesktop?: (change: LibraryEntryChange) => Promise<void>) {
  if (!source || !folderPath.safeParse(source).success || (newName !== undefined && !validProjectNamePart(newName))) {
    throw new AppError(400, '请提供素材的项目相对路径和有效文件名。');
  }
  const target = newName === undefined ? undefined : posix.join(posix.dirname(source), newName);
  if (target && !folderPath.safeParse(target).success) throw new AppError(400, '目标路径无效或过长。');
  const { assetId, version } = await loadVersion(pool, projectId, { versionId });
  // Replaying a lost acknowledgement must address the same operation and trash location.
  const digest = sha256(JSON.stringify([runId, versionId, source, target]));
  const operationId = [digest.slice(0, 8), digest.slice(8, 12), digest.slice(12, 16), digest.slice(16, 20), digest.slice(20, 32)].join('-');
  await changeLibraryEntry(pool, projectId, login, { operationId, source, target, file: { versionId, assetId, sha256: version.sha256 } },
    { changeDesktop, repeatRename: true });
  return { assetId, versionId, source, ...(target ? { renamedTo: target } : { deleted: true }) };
}

export type DesktopRepository = (provider: 'git' | 'svn', query: AgentRepositoryQuery) => Promise<{ output: string }>;

export async function agentRepository(location: ProjectLocation | null | undefined, query: AgentRepositoryQuery,
  desktop?: DesktopRepository, offset = 0) {
  const provider = location?.svnUrl ? 'svn' : 'git';
  const run = async (input: AgentRepositoryQuery) => {
    let args: string[];
    try {
      const { action, value } = agentVersionOperation(provider, input);
      args = versionCommand(provider, action, value);
    } catch (error) { throw new AppError(400, (error as Error).message); }
    if (desktop) return (await desktop(provider, input)).output;
    if (location?.host.kind !== 'ssh') throw new AppError(409, '当前工程未连接版本管理目录。');
    return (await hostDirectoryOperation<{ output: string }>(location, 'vcs', { provider, args, svnUrl: location.svnUrl,
      ...(provider === 'git' && ['stage', 'unstage', 'commit'].includes(input.operation) && { exactFiles: input.paths }) })).output;
  };
  const visible = (row: { path: string }) => !row.path.split('/').some(part => /^\.gamesparker(?:$|[-.])/i.test(part));
  const readGitChanges = async () => (await run({ operation: 'status' })).split('\0').filter(Boolean)
    .map(record => ({ index: record[0], workingTree: record[1], path: record.slice(3) }))
    .filter(visible);
  if (query.operation === 'status') {
    if (query.paths?.length) throw new AppError(400, '查看状态无需指定文件。');
    const changes = provider === 'git' ? await readGitChanges() :
      (JSON.parse(await run(query)) as { path: string; workingCopy: string; properties: string; treeConflict: boolean }[]).filter(visible);
    return { provider, changes: changes.slice(offset, offset + 100), total: changes.length, nextOffset: offset + 100 < changes.length ? offset + 100 : undefined };
  }
  if (provider === 'git' && query.paths?.length && ['stage', 'unstage', 'commit'].includes(query.operation)) {
    const changes = await readGitChanges();
    const changed = new Map(changes.map(row => [row.path, row]));
    for (const path of query.paths) {
      const entry = changed.get(path);
      if (!entry || changes.some(row => row.path.startsWith(path + '/'))) throw new AppError(409, '请从最新状态中选择具体的已变更文件：' + path);
      if (query.operation === 'commit' && entry.index === '?') throw new AppError(409, '请先将新文件加入暂存区，然后提交：' + path);
    }
  }
  const output = await run(query);
  const end = offset + 12000;
  return { provider, output: output.slice(offset, end), nextOffset: end < output.length ? end : undefined };
}
