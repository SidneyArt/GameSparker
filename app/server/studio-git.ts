import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, cp, lstat, mkdir, mkdtempDisposable, open, readFile, rename, rm } from 'node:fs/promises';
import { isIP } from 'node:net';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { Project } from '../shared/contracts.ts';
import { formatForFilename } from '../shared/media.ts';
import { maxProjectPath, validProjectNamePart } from '../shared/project-paths.ts';
import { agentRepository } from './agent-library-operations.ts';
import { AppError } from './config.ts';
import { transaction, type Executor } from './database.ts';
import { sha256, type FileObjects } from './files.ts';
import { agentVersionOperation, hostDirectoryOperation, maxSvnCommitBytes, versionCommand, type AgentRepositoryQuery } from './host-directory.ts';
import { identifier, reconcileManagedFiles } from './library.ts';
import { inspectMedia } from './media.ts';
import type { StudioNetwork } from './studio-network.ts';
import type { StudioSsh } from './studio-ssh.ts';

const actions = z.enum(['init', 'fileStatus', 'stage', 'unstage', 'commit', 'branches', 'revisions',
  'revisionFiles', 'revisionDiff', 'previewFile', 'diff', 'stagedDiff', 'origin', 'originInfo', 'publish', 'push', 'update',
  'branch', 'switch', 'undoRevision', 'discard']);
const input = z.strictObject({ provider: z.literal('git'), action: actions, value: z.string().max(8192).default('') });
const maxFiles = 2000;
const mib = 1024 * 1024;
const maxWorkingBytes = 128 * mib;
const maxObjectKiB = 512 * 1024;
const maxActiveProjects = 4;
const maxPendingOperations = 12;
const execGit = promisify(execFile);
const nullDevice = process.platform === 'win32' ? 'NUL' : '/dev/null';
const env = {
  PATH: process.env.PATH,
  SystemRoot: process.env.SystemRoot,
  LC_ALL: 'C.UTF-8',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: nullDevice,
  GIT_ATTR_NOSYSTEM: '1',
  GIT_TERMINAL_PROMPT: '0',
  GIT_ALLOW_PROTOCOL: '',
  GIT_PROTOCOL_FROM_USER: '0',
  GIT_AUTHOR_NAME: 'GameSparker Studio',
  GIT_AUTHOR_EMAIL: 'studio@users.noreply.invalid',
  GIT_COMMITTER_NAME: 'GameSparker Studio',
  GIT_COMMITTER_EMAIL: 'studio@users.noreply.invalid',
};
type Action = z.infer<typeof actions> | 'files' | 'history' | 'commitSelected';
type RequireAccess = (request: FastifyRequest) => Promise<{ project: Project; showcase?: unknown }>;
type RepositoryProject = { id: string; owner: string; created: string };
type FileRow = { folder: string; filename: string; sha256: string; bytes: number };
type WorkspaceFile = { path: string; sha256: string; bytes: number };
type RemoteState = { repository: string | null; origin: string | null; username: string | null; token: string | null };
type GitEnvironment = NodeJS.ProcessEnv;

async function commandBytes(args: string[], cwd: string, environment?: GitEnvironment, limit = 4 * mib) {
  try {
    return (await execGit('git', ['--no-pager', '--literal-pathspecs',
      '-c', `core.hooksPath=${nullDevice}`, '-c', `core.attributesFile=${nullDevice}`,
      '-c', 'core.fsmonitor=false', '-c', 'core.autocrlf=false', '-c', 'core.quotePath=false', '-c', 'commit.gpgsign=false',
      '-c', 'maintenance.auto=false', '-c', 'gc.auto=0', '-c', 'fetch.recurseSubmodules=false', ...args],
    { cwd, env: { ...env, ...environment }, encoding: 'buffer', windowsHide: true, timeout: environment ? 45_000 : 15_000, maxBuffer: limit })).stdout;
  } catch (cause) {
    const error = cause as NodeJS.ErrnoException & { killed?: boolean };
    if (error.code === 'ENOENT') throw new AppError(503, 'Studio 暂未提供 Git 服务。');
    if (error.killed) throw new AppError(504, 'Git 操作超时。');
    if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new AppError(409, 'Git 输出超出大小限制。');
    if (environment) throw new AppError(409, 'Git 远端操作未完成。请检查仓库地址、访问授权和远端分支状态。');
    throw new AppError(409, 'Git 操作未完成，请刷新状态后重试。');
  }
}

const command = async (args: string[], cwd: string, environment?: GitEnvironment) => (await commandBytes(args, cwd, environment)).toString('utf8');

function safeGitPath(path: string) {
  const parts = path.split('/');
  if (path.length > maxProjectPath || !parts.every(part => validProjectNamePart(part.replace(/^\.+/, '')) &&
    !/^\.(?:git|svn)$/i.test(part) && Buffer.byteLength(part) <= 255)) {
    throw new AppError(409, 'Git 修订中含有网页工作区无法使用的文件路径。');
  }
}

function readTree(output: string) {
  const result = new Map<string, { oid: string; bytes: number }>();
  const names = new Map<string, string>();
  let bytes = 0;
  for (const entry of output.split('\0').filter(Boolean)) {
    const metadata = /^(100644|100755) blob ([a-f0-9]{40,64}) +([0-9]+)\t/.exec(entry);
    if (!metadata) throw new AppError(409, '托管工作区的 Git 修订只支持普通文件。');
    const path = entry.slice(metadata[0].length);
    safeGitPath(path);
    const segments = path.split('/');
    for (let count = 1; count <= segments.length; count++) {
      const prefix = segments.slice(0, count).join('/');
      const key = prefix.normalize('NFC').toLowerCase();
      if (names.has(key) && names.get(key) !== prefix) throw new AppError(409, 'Git 修订中含有名称相冲突的文件。');
      names.set(key, prefix);
    }
    const size = Number(metadata[3]);
    bytes += size;
    result.set(path, { oid: metadata[2], bytes: size });
    if (result.size > maxFiles || bytes > maxWorkingBytes) throw new AppError(413, 'Git 修订内容超出工作区大小限制。');
  }
  return result;
}

function remoteSettings(input: string) {
  const raw = input.startsWith('{') ? JSON.parse(input) : { url: input };
  const result = z.strictObject({ url: z.string().trim().min(1).max(2048), username: z.string().trim().max(128).regex(/^[^:\p{Cc}]*$/u).optional(),
    token: z.string().max(4096).regex(/^[^\p{Cc}]*$/u).optional(), clearToken: z.boolean().optional() }).parse(raw);
  const url = URL.parse(result.url);
  if (!url || !['https:', 'ssh:'].includes(url.protocol) || url.password || url.hash || url.search || url.pathname.length < 2 ||
    (url.protocol === 'https:' ? url.username : !/^[a-z0-9_.][a-z0-9_.-]*$/i.test(url.username) || !/^\/[a-zA-Z0-9_.\/-]+$/.test(url.pathname))) {
    throw new AppError(400, '请输入 HTTPS 或 SSH 仓库地址，凭据请填在独立字段。');
  }
  return { ...result, url };
}

function pathParts(path: string) {
  const parts = path.split('/');
  if (path.length > maxProjectPath || !parts.every(part => validProjectNamePart(part) && Buffer.byteLength(part) <= 255)) {
    throw new AppError(400, '请选择工程内的有效文件路径。');
  }
  return parts;
}

async function snapshot(db: Executor, project: RepositoryProject): Promise<WorkspaceFile[]> {
  const { rows } = await db.query<FileRow>(`SELECT a.folder,v.filename,v.sha256,f.bytes::float8 AS bytes
    FROM assets a JOIN projects p ON p.id=a.project_id
      JOIN asset_versions v ON v.id=a.latest_id JOIN file_objects f USING (sha256)
    WHERE a.project_id=$1 AND p.created_by=$2 AND p.created_at=$3::timestamptz AND a.deleted_at IS NULL AND NOT a.host_missing
    ORDER BY a.folder,v.filename,a.id LIMIT $4`, [project.id, project.owner, project.created, maxFiles + 1]);
  if (rows.length > maxFiles || rows.reduce((size, row) => size + row.bytes, 0) > maxWorkingBytes) {
    throw new AppError(413, '工程文件超出 Studio Git 工作副本的大小限制。');
  }
  const paths = new Map<string, { path: string; directory: boolean }>();
  return rows.map(({ folder, filename, sha256, bytes }) => {
    const path = folder ? folder + '/' + filename : filename;
    const parts = pathParts(path);
    for (let length = 1; length <= parts.length; length++) {
      const prefix = parts.slice(0, length).join('/');
      const key = prefix.normalize('NFC').toLowerCase();
      const directory = length < parts.length;
      const previous = paths.get(key);
      if (previous && (!previous.directory || !directory || prefix !== previous.path)) {
        throw new AppError(409, '工程文件存在同名路径，无法创建 Git 工作副本。');
      }
      paths.set(key, { path: prefix, directory });
    }
    return { path, sha256, bytes };
  });
}

async function populate(files: FileObjects, workspace: string, rows: readonly WorkspaceFile[]) {
  for (const row of rows) {
    const parts = row.path.split('/');
    const name = parts.pop()!;
    const directory = join(workspace, ...parts);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await copyFile(files.path(row.sha256), join(directory, name), constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
  }
}

async function exists(path: string) {
  try { return (await lstat(path)).isFile(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}

async function preview(workspace: string, path: string, size: number) {
  await using source = await open(join(workspace, ...pathParts(path)), 'r');
  const buffer = Buffer.alloc(Math.min(size, 65536));
  const { bytesRead } = await source.read(buffer);
  const bytes = buffer.subarray(0, bytesRead);
  return bytes.includes(0) ? '二进制文件 · ' + size + ' B' : bytes.toString('utf8') + (size > bytesRead ? '\n…' : '');
}

async function filesFromWorktree(workspace: string, relative: string) {
  const path = join(workspace, ...pathParts(relative));
  return await exists(path) ? readFile(path) : null;
}

function argumentsFor(action: Action, value: string) {
  try {
    if (action === 'stage' || action === 'unstage' || action === 'diff' || action === 'stagedDiff' || action === 'previewFile' || action === 'discard') {
      value.split('\n').forEach(pathParts);
    }
    if (action === 'revisionDiff') pathParts(z.object({ path: z.string() }).parse(JSON.parse(value)).path);
    if (action === 'commit' && (!value.trim() || value.length > 1024)) throw new Error('请填写提交说明。');
    return action === 'origin' || action === 'originInfo' ? [] : versionCommand('git', action, value);
  } catch (cause) {
    throw new AppError(400, cause instanceof AppError ? cause.message : '请检查 Git 操作和输入。');
  }
}

export function studioGitRoutes(app: FastifyInstance, db: Pool, files: FileObjects, dataDir: string,
  requireAccess: RequireAccess, identity: (request: FastifyRequest) => string, network: StudioNetwork, ssh: StudioSsh) {
  const root = resolve(dataDir, 'git');
  const pending = new Map<string, Promise<unknown>>();
  const statuses = new Map<string, { fingerprint: string; output: string }>();
  let operations = 0;

  async function remoteAccess<T>(login: string, origin: URL, credentials: Pick<RemoteState, 'username' | 'token'>,
    work: (environment: GitEnvironment) => Promise<T>) {
    if (origin.protocol === 'ssh:') return ssh.git(login, origin, work);
    const pinned = await network.pin(origin, ['https:']);
    const host = origin.hostname.replace(/^\[|\]$/g, '');
    const address = isIP(pinned.address) === 6 ? '[' + pinned.address + ']' : pinned.address;
    const entries = [['http.followRedirects', 'false'], ['http.proxy', ''], ['http.sslVerify', 'true'], ['credential.helper', '']];
    if (!isIP(host)) entries.push(['http.curloptResolve', `${host}:${origin.port || 443}:${address}`]);
    if (credentials.token) entries.push(['http.extraHeader', 'Authorization: Basic ' +
      Buffer.from((credentials.username || 'x-access-token') + ':' + credentials.token).toString('base64')]);
    const config = Object.fromEntries(entries.flatMap(([key, val], index) => [[`GIT_CONFIG_KEY_${index}`, key], [`GIT_CONFIG_VALUE_${index}`, val]]));
    return work({ ...config, GIT_CONFIG_COUNT: String(entries.length), GIT_ALLOW_PROTOCOL: 'https' });
  }

  async function run(projectId: string, owner: string, createdAt: string, action: Action, value = '', exactPaths?: string[]) {
    const id = identifier.parse(projectId).toLowerCase();
    const args = argumentsFor(action, value);
    if (operations >= maxPendingOperations || (!pending.has(id) && pending.size >= maxActiveProjects)) {
      throw new AppError(429, 'Studio Git 正在处理其他操作，请稍后重试。');
    }
    operations++;
    const previous = pending.get(id);
    const current = (async () => {
      await previous?.catch(() => {});
      const { rows: [project] } = await db.query<RepositoryProject>(`SELECT id,created_by AS owner,created_at::text AS created
        FROM projects WHERE id=$1 AND created_by=$2 AND date_trunc('milliseconds',created_at)=$3::timestamptz
          AND location IS NULL AND NOT local_sample`, [id, owner, new Date(createdAt).toISOString()]);
      if (!project) throw new AppError(404, '找不到该项目。');
      const key = sha256(JSON.stringify([id, project.owner, project.created]));
      const remote = (await db.query<RemoteState>('SELECT repository,origin,username,token FROM studio_git_state WHERE project_id=$1', [id])).rows[0];
      const activeDirectory = remote?.repository ?? key;
      if (activeDirectory !== key && !new RegExp(`^${key}-[a-f0-9-]{36}$`).test(activeDirectory)) throw new Error('Invalid Studio Git directory.');
      const repository = join(root, activeDirectory);
      const initialized = await exists(join(repository, 'HEAD'));
      if (action === 'init') {
        if (initialized) return { output: '' };
        await snapshot(db, project);
        await mkdir(root, { recursive: true, mode: 0o700 });
        await using staging = await mkdtempDisposable(join(root, 'initialize-'));
        const target = join(staging.path, 'repository');
        await command(['init', '--bare', '--template=', '--initial-branch=main', target], staging.path);
        await rename(target, repository);
        return { output: '' };
      }
      if (!initialized) {
        if (action === 'fileStatus') return { output: JSON.stringify({ repository: 'none' }) };
        throw new AppError(409, '请先初始化 Git 仓库。');
      }
      const gitAt = (directory: string) => (args: string[], workspace?: string, networkEnv?: GitEnvironment) => command([
        `--git-dir=${directory}`, ...(workspace ? [`--work-tree=${workspace}`] : []), ...args], workspace ?? root, networkEnv);
      const git = gitAt(repository);
      const head = async (git: ReturnType<typeof gitAt>) => (await git(['rev-parse', '--verify', 'HEAD']).catch(() => '')).trim();
      const branch = async (git: ReturnType<typeof gitAt>) => (await git(['branch', '--show-current'])).trim();
      const status = (git: ReturnType<typeof gitAt>, directory: string) => git(['--no-optional-locks', 'status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all'], directory);
      const tree = async (git: ReturnType<typeof gitAt>, commit: string) => readTree(commit ? await git(['ls-tree', '-l', '-rz', commit]) : '');
      const indexMetadata = async (git: ReturnType<typeof gitAt>) => {
        const records = (await git(['ls-files', '--stage', '-z'])).split('\0').filter(Boolean);
        return records.map(record => {
          const match = /^100(?:644|755) [a-f0-9]{40,64} 0\t/.exec(record);
          if (!match) throw new AppError(409, 'Git 暂存区包含托管工作区无法使用的文件。');
          const path = record.slice(match[0].length);
          safeGitPath(path);
          return path;
        });
      };
      async function fillWorkingTree(git: ReturnType<typeof gitAt>, directory: string, rows: WorkspaceFile[]) {
        await populate(files, directory, rows);
        const extras = (await indexMetadata(git)).filter(path => !formatForFilename(path.split('/').at(-1)!));
        for (let i = 0; i < extras.length; i += 12) await git(['checkout-index', '--', ...extras.slice(i, i + 12)], directory);
      }
      async function contact(git: ReturnType<typeof gitAt>, args: string[], workspace?: string) {
        if (!remote?.origin) throw new AppError(409, '请先添加远端 origin。');
        const origin = new URL(remote.origin);
        return remoteAccess(owner, origin, remote, networkEnv => git([
          '-c', 'remote.origin.url=' + origin.href, '-c', 'remote.origin.fetch=+refs/heads/*:refs/remotes/origin/*',
          ...args,
        ], workspace, networkEnv));
      }
      if (action === 'originInfo') return { output: JSON.stringify({ url: remote?.origin ?? '', username: remote?.username ?? '', hasToken: Boolean(remote?.token) }) };
      if (action === 'origin') {
        const settings = remoteSettings(value);
        if (settings.url.protocol === 'ssh:') await ssh.record(owner, `ssh://${settings.url.username}@${settings.url.host}`);
        else await network.pin(settings.url, ['https:']);
        const same = remote?.origin === settings.url.href;
        const token = settings.url.protocol !== 'https:' || settings.clearToken ? null : settings.token || (same ? remote?.token : null);
        await db.query(`INSERT INTO studio_git_state(project_id,origin,username,token) VALUES($1,$2,$3,$4)
          ON CONFLICT(project_id) DO UPDATE SET origin=EXCLUDED.origin,username=EXCLUDED.username,token=EXCLUDED.token`,
          [id, settings.url.href, settings.username || null, token ?? null]);
        return { output: '' };
      }
      if (action === 'push' || action === 'publish') return { output: await contact(git, args) };
      if (action === 'branch') {
        const current = await head(git);
        if (current) await git(['branch', '--', value, current]);
        else if ((await git(['for-each-ref', '--format=%(refname)', 'refs/heads/' + value])).trim()) throw new AppError(409, '已有同名分支。');
        await git(['symbolic-ref', 'HEAD', 'refs/heads/' + value]);
        statuses.delete(key);
        return { output: '' };
      }
      if (action === 'switch' || action === 'update' || action === 'undoRevision' || action === 'discard') {
        const rows = await snapshot(db, project);
        await using scratch = await mkdtempDisposable(join(root, 'change-'));
        const working = join(scratch.path, 'work');
        const candidate = join(scratch.path, 'repo');
        await cp(repository, candidate, { recursive: true, mode: constants.COPYFILE_FICLONE });
        await mkdir(working);
        const candidateGit = gitAt(candidate);
        await fillWorkingTree(candidateGit, working, rows);
        const before = await head(candidateGit);
        if (action !== 'discard' && await status(candidateGit, working)) throw new AppError(409, '请先提交或撤销工作副本中的更改。');
        const oldTree = await tree(candidateGit, before);
        let output = '';
        if (action === 'update') {
          const localBranch = await branch(candidateGit);
          const ref = 'refs/remotes/origin/' + localBranch;
          if (!localBranch) throw new AppError(409, '请先切换到本地分支。');
          await contact(candidateGit, ['fetch', '--no-tags', '--no-recurse-submodules', 'origin', '+refs/heads/' + localBranch + ':' + ref]);
          const next = (await candidateGit(['rev-parse', '--verify', ref])).trim();
          const objects = await candidateGit(['count-objects', '-v']);
          const allocated = Object.fromEntries(objects.split('\n').map(line => line.split(': ')));
          if (Number(allocated.size) + Number(allocated['size-pack']) > maxObjectKiB) throw new AppError(413, '远端历史超出 Studio Git 存储上限。');
          if (before && before !== next) {
            try { await candidateGit(['merge-base', '--is-ancestor', before, next]); }
            catch { throw new AppError(409, '本地与远端分支已分叉，无法快进。'); }
          }
          await tree(candidateGit, next);
          await candidateGit(['read-tree', '--reset', next], working);
          await candidateGit(['update-ref', 'HEAD', next]);
          await candidateGit(['config', 'branch.' + localBranch + '.remote', 'origin']);
          await candidateGit(['config', 'branch.' + localBranch + '.merge', 'refs/heads/' + localBranch]);
        } else {
          if (action === 'switch') await tree(candidateGit, (await candidateGit(['rev-parse', '--verify', 'refs/heads/' + value])).trim());
          if (action === 'undoRevision') await tree(candidateGit, (await candidateGit(['rev-parse', '--verify', value + '^{commit}'])).trim());
          output = await candidateGit(args, working);
        }
        const nextTree = action === 'discard' ? oldTree : await tree(candidateGit, await head(candidateGit));
        const paths = action === 'discard' ? value.split('\n') : [...new Set([...oldTree.keys(), ...nextTree.keys()])];
        const changes = new Map<string, { bytes: Buffer; object: Awaited<ReturnType<typeof inspectMedia>> } | null>();
        for (const path of paths) {
          const filename = path.split('/').at(-1)!;
          if (!formatForFilename(filename)) continue;
          const next = nextTree.get(path);
          if (action !== 'discard' && next?.oid === oldTree.get(path)?.oid) continue;
          pathParts(path);
          const bytes = action === 'discard' ? await filesFromWorktree(working, path)
            : next ? await commandBytes([`--git-dir=${candidate}`, 'cat-file', 'blob', next.oid], root, undefined, maxWorkingBytes) : null;
          changes.set(path, bytes ? { bytes, object: await inspectMedia(bytes, filename) } : null);
        }
        const newName = key + '-' + randomUUID();
        const published = join(root, newName);
        await rename(candidate, published);
        try {
          await transaction(db, async tx => {
            const locked = await tx.query('SELECT id FROM projects WHERE id=$1 AND created_by=$2 AND location IS NULL FOR UPDATE', [id, owner]);
            if (!locked.rowCount || JSON.stringify(await snapshot(tx, project)) !== JSON.stringify(rows)) throw new AppError(409, '工程文件已更新，请刷新后重试。');
            await reconcileManagedFiles(tx, files, id, owner, changes);
            await tx.query(`INSERT INTO studio_git_state(project_id,repository) VALUES($1,$2)
              ON CONFLICT(project_id) DO UPDATE SET repository=EXCLUDED.repository`, [id, newName]);
          });
        } catch (cause) {
          await rm(published, { recursive: true, force: true }).catch(() => {});
          throw cause;
        }
        await rm(repository, { recursive: true, force: true }).catch(() => {});
        statuses.delete(key);
        return { output };
      }
      if (action === 'commit' || (action === 'unstage' && !exactPaths)) {
        statuses.delete(key);
        await using workspace = await mkdtempDisposable(join(root, 'working-'));
        // Index-only commands need a work tree without reading their files from it.
        // An unborn branch has no HEAD tree to restore in the index.
        const unborn = action === 'unstage' && !await head(git);
        const indexArgs = unborn ? ['update-index', '--force-remove', '--', ...value.split('\n')] : args;
        return { output: await git(indexArgs, workspace.path) };
      }
      if ((action === 'revisions' || action === 'history') && !await head(git)) {
        return { output: '' };
      }
      if (!exactPaths && action !== 'fileStatus' && action !== 'files' && action !== 'stage' && action !== 'previewFile' && action !== 'diff') {
        return { output: await git(args) };
      }

      const rows = await snapshot(db, project);
      const fingerprint = sha256(JSON.stringify(rows));
      const cached = statuses.get(key);
      if (action === 'fileStatus' && cached?.fingerprint === fingerprint) return { output: cached.output };
      if (action === 'stage' || action === 'commitSelected') {
        statuses.delete(key);
        const paths = exactPaths ?? value.split('\n');
        const bytes = rows.filter(row => paths.some(path => row.path === path || row.path.startsWith(path + '/')))
          .reduce((sum, row) => sum + row.bytes, 0);
        const objects = await git(['count-objects', '-v']);
        const allocated = Object.fromEntries(objects.split('\n').map(line => line.split(': ')));
        if (Number(allocated.size) + Number(allocated['size-pack']) + Math.ceil(bytes / 1024) > maxObjectKiB) {
          throw new AppError(413, 'Studio Git 仓库已达到存储上限。');
        }
      }
      await using workspace = await mkdtempDisposable(join(root, 'working-'));
      if (action === 'previewFile') {
        const row = rows.find(file => file.path === value);
        if (!row) throw new AppError(404, '找不到该素材。');
        await populate(files, workspace.path, [row]);
        return { output: await preview(workspace.path, value, row.bytes) };
      }
      await fillWorkingTree(git, workspace.path, rows);
      if (exactPaths) {
        const changed = new Map((await status(git, workspace.path)).split('\0').filter(Boolean)
          .map(record => [record.slice(3), record.slice(0, 2)]));
        for (const path of exactPaths) {
          const mark = changed.get(path);
          if (!mark || [...changed.keys()].some(other => other.startsWith(path + '/'))) throw new AppError(409, '请从最新状态中选择具体的已变更文件：' + path);
          if (action === 'commitSelected' && mark === '??') throw new AppError(409, '请先将新文件加入暂存区，然后提交：' + path);
        }
        statuses.delete(key);
        if (action === 'unstage' && !await head(git)) return { output: await git(['update-index', '--force-remove', '--', ...exactPaths], workspace.path) };
      }
      if (action !== 'fileStatus') return { output: await git(args, workspace.path) };
      const changes = await status(git, workspace.path);
      const tracked = await git(['ls-files', '--cached', '-z']);
      const output = JSON.stringify({ repository: 'git', branch: await branch(git), changes, tracked });
      if (statuses.size >= 16) statuses.delete(statuses.keys().next().value!);
      statuses.set(key, { fingerprint, output });
      return { output };
    })();
    pending.set(id, current);
    try { return await current; }
    finally {
      operations--;
      if (pending.get(id) === current) pending.delete(id);
    }
  }

  app.post('/api/projects/:projectId/directory/vcs', { bodyLimit: maxSvnCommitBytes * 2 + 4096 }, async request => {
    const { project, showcase } = await requireAccess(request);
    if (showcase || project.role !== 'owner' || project.localSample) {
      throw new AppError(403, '当前工程无法操作 Studio Git 仓库。');
    }
    if (project.location?.host.kind === 'ssh') {
      const { provider, action, value } = z.strictObject({ provider: z.enum(['git', 'svn']), action: z.string().min(1).max(30), value: z.string().optional() }).parse(request.body);
      const { location } = project;
      if (Boolean(location.svnUrl) !== (provider === 'svn')) throw new AppError(400, '工程版本管理设置不匹配。');
      let args: string[];
      try { args = versionCommand(provider, action, value); }
      catch (cause) { throw new AppError(400, (cause as Error).message); }
      return hostDirectoryOperation(location, 'vcs', { provider, args, svnUrl: location.svnUrl });
    }
    const { action, value } = input.parse(request.body);
    return run(project.id, identity(request), project.createdAt, action, value);
  });
  return {
    initialize: (projectId: string, login: string, createdAt: string) => run(projectId, login, createdAt, 'init'),
    agent: (project: Project, login: string, query: AgentRepositoryQuery, offset?: number) => agentRepository(project.location, query, (provider, input) => {
      const { action, value } = agentVersionOperation(provider, input);
      const operation = action === 'files' || action === 'history' || action === 'commitSelected' ? action : actions.parse(action);
      const exactPaths = ['stage', 'unstage', 'commitSelected'].includes(operation) ? input.paths : undefined;
      return run(project.id, login, project.createdAt, operation, value, exactPaths);
    }, offset),
  };
}
