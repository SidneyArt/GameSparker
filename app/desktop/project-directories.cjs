const { execFile } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { lstat, mkdir, mkdtemp, opendir, readdir, realpath, rm, rmdir, stat, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { gzip } = require('node:zlib');
const { normalizeSshDestination, sshOperation } = require('./project-ssh.cjs');
const { invalidPathPart, localDirectory, localPath, within, writeLocalAsset } = require('./version-folders.cjs');
const { readTemplateFiles } = require('./project-templates.cjs');
const iconv = require('iconv-lite');
const { planSvnCommit, readSvnStatus } = require('./svn-commit.cjs');
const { maxGitStatusBytes, versionCommand } = require('./vcs-command.cjs');

const expiration = 15 * 60_000;
const identifier = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const svnActions = new Set(['status', 'update', 'commit', 'add']);
const exec = promisify(execFile);
const compress = promisify(gzip);
let windowsCodepage;

function checkProjectId(value) {
  if (typeof value !== 'string' || !identifier.test(value)) throw new Error('工程标识无效。');
}

function projectHost(value) {
  if (value?.kind === 'local') return { kind: 'local' };
  if (value?.kind === 'ssh') return { kind: 'ssh', destination: normalizeSshDestination(value.destination) };
  throw new Error('请选择本机或 SSH 主机。');
}

function checkDirectory(value) {
  if (typeof value !== 'string' || !value || value.length > 2048 || /\p{Cc}/u.test(value)) {
    throw new Error('工程目录无效。');
  }
  return value;
}

function repositoryUrl(value) {
  if (value === null) return null;
  if (typeof value !== 'string' || value.length > 2048 || /[\s\p{Cc}]/u.test(value) || !URL.canParse(value)) {
    throw new Error('请输入有效的 SVN 仓库地址。');
  }
  const url = new URL(value);
  const valid = url.protocol === 'file:'
    ? !url.host && !url.username && url.pathname.startsWith('/')
    : ['http:', 'https:', 'svn:', 'svn+ssh:'].includes(url.protocol) && Boolean(url.hostname);
  if (!valid || url.password || url.search || url.hash) throw new Error('请输入有效的 SVN 仓库地址。');
  return value;
}

function sameLocation(expected, actual) {
  return expected.host.kind === actual?.host?.kind
    && expected.host.destination === actual.host.destination
    && expected.directory === actual.directory && expected.svnUrl === actual.svnUrl;
}

async function vcsBinary(tool = 'svn') {
  const windows = process.platform === 'win32';
  const directories = (process.env.PATH ?? '').split(path.delimiter).map(dir => dir.replace(/^"(.*)"$/, '$1'));
  if (windows && process.env.ProgramFiles) directories.push(...(tool === 'git' ? [['Git','cmd']] : [['TortoiseSVN','bin'],['SlikSvn','bin']]).map(parts=>path.join(process.env.ProgramFiles,...parts)));
  for (const directory of directories.filter(dir => path.isAbsolute(dir))) {
    const binary = path.join(directory, windows ? tool + '.exe' : tool);
    if ((await stat(binary).catch(() => null))?.isFile()) return binary;
  }
  throw new Error('未找到 ' + tool + ' 命令行客户端，请检查安装位置与 PATH。');
}

function svnCodepage() {
  if (process.platform !== 'win32' || !process.env.SystemRoot) return undefined;
  windowsCodepage ??= exec(path.join(process.env.SystemRoot, 'System32', 'reg.exe'), [
    'query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage', '/v', 'ACP',
  ], { windowsHide: true, timeout: 3000 })
    .then(({ stdout }) => /\bACP\s+REG_SZ\s+(\d+)\b/.exec(stdout)?.[1]).catch(() => undefined);
  return windowsCodepage;
}

async function svnDecoder() {
  const codepage = await svnCodepage();
  if (!codepage) return new TextDecoder();
  const names = { 65001: 'utf-8', 932: 'shift_jis', 936: 'gb18030', 949: 'euc-kr', 950: 'big5' };
  try { return new TextDecoder(names[codepage] ?? 'windows-' + codepage); }
  catch { return new TextDecoder(); }
}

async function localSvn(args, directory) {
  const [binary, decoder] = await Promise.all([vcsBinary(), svnDecoder()]);
  const [command, ...options] = args;
  const selectedCommit = command === 'commit' && options.includes('-F');
  try {
    const { stdout } = await exec(binary, [command, '--non-interactive', '--no-auth-cache', ...options], {
      cwd: directory, encoding: 'buffer', windowsHide: true, timeout: selectedCommit ? 600_000 : 120_000,
      maxBuffer: (selectedCommit || command === 'status' && options.includes('--xml') ? 32 : 2) * 1024 * 1024,
    });
    const decoded = args.includes('--xml') ? stdout.toString('utf8') : decoder.decode(stdout);
    const output = command === 'status' ? decoded.replace(/[\r\n]+$/, '') : decoded.trim();
    if (args.includes('--xml')) return output;
    if (output.length <= 65_536) return output;
    return output.slice(0, 65_536) + '\n…' + (selectedCommit ? '\n' + output.slice(-2048) : '');
  } catch (error) {
    if (error.killed) throw new Error('SVN 操作超时，请查看工作副本状态后重试。');
    const detail = decoder.decode(error.stderr?.length ? error.stderr : error.stdout).trim().slice(0, 2000);
    throw new Error('SVN 操作失败。' + (detail ? '\n' + detail : ''));
  }
}

async function workingCopy(directory, url, svn) {
  const marker = await lstat(path.join(directory, '.svn')).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!marker?.isDirectory() || marker.isSymbolicLink()) throw new Error('请选择 SVN 工作副本的根目录。');
  const root = await svn(['info', '--show-item', 'wc-root', '--', '.'], directory);
  if (await realpath(root).catch(() => null) !== directory) throw new Error('请选择 SVN 工作副本的根目录。');
  if (await svn(['info', '--show-item', 'url', '--', '.'], directory) !== url) {
    throw new Error('此目录关联的 SVN 仓库已变更。');
  }
}

async function localGit(directory) {
  const binary = await vcsBinary('git');
  return async (argv, options = {}) => (await exec(binary, ['--literal-pathspecs', ...argv], { cwd:directory, windowsHide:true,
    timeout:90000, maxBuffer:4*1024*1024, ...options, env:{ ...process.env, GIT_TERMINAL_PROMPT:'0' } })).stdout;
}

async function gitFileStatus(git, knownTracking) {
  const raw = { encoding: 'buffer', maxBuffer: maxGitStatusBytes };
  const [changes, tracked, branch] = await Promise.all([
    git(['--no-optional-locks','status','--porcelain=v1','-z','--no-renames','--untracked-files=all','--ignored=matching'], raw),
    git(['ls-files','--cached','-z'], raw),
    git(['branch','--show-current']),
  ]).catch(error => {
    if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw Error('版本状态过大。');
    throw error;
  });
  const status = { changes: changes.toString('utf8'), branch: branch.trim() };
  if (!knownTracking) return { ...status, tracked: tracked.toString('utf8') };
  const trackedHash = createHash('sha256').update(tracked).digest('hex');
  if (trackedHash === knownTracking) return { ...status, trackedHash };
  const trackedGzip = (await compress(tracked, { level: 1 })).toString('base64');
  return { ...status, trackedHash, trackedGzip };
}

async function ensureGit(directory) {
  const git = await localGit(directory);
  const marker = name => lstat(path.join(directory,name)).catch(e => { if (e.code !== 'ENOENT') throw e; });
  if (await marker('.svn')) throw Error('此目录已关联 SVN。');
  if (!await marker('.git')) return git(['init','-b','main','.']);
  if (await realpath((await git(['rev-parse','--show-toplevel'])).trim()) !== directory) throw Error('请选择匹配的工程仓库根目录。');
  return '';
}

async function prepareLocal(directory, url, svn, initializeGit) {
  await localDirectory(directory, []);
  if (initializeGit) {
    if (url !== null) throw Error('每个工程只能关联一种版本管理。');
    await ensureGit(directory);
  }
  if (url === null) return { directory, svnUrl: null };
  const entries = await readdir(directory, { withFileTypes: true });
  if (entries.length && !entries.some(item => item.name === '.svn' && item.isDirectory() && !item.isSymbolicLink())) {
    throw new Error('请为 SVN 选择空目录或此仓库已有的工作副本。');
  }
  const canonical = repositoryUrl(await svn(['info', '--show-item', 'url', '--', url + '@'], directory));
  if (!entries.length) {
    await localDirectory(directory, []);
    if ((await readdir(directory)).length) throw new Error('目录已有文件，请选择空目录。');
    await svn(['checkout', '--ignore-externals', '--', canonical + '@', '.'], directory);
  }
  await workingCopy(directory, canonical, svn);
  return { directory, svnUrl: canonical };
}

function addParts(value) {
  if (typeof value !== 'string' || value.length > 420) throw new Error('请输入工程内的相对路径。');
  const parts = value.split('/');
  if (parts.some(part => invalidPathPart(part) || /^(?:\.svn|\.git)$/i.test(part))) {
    throw new Error('请输入工程内的相对路径。');
  }
  return parts;
}

async function checkNestedSvnDirectory(directory) {
  const marker = await lstat(path.join(directory, '.svn')).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (marker) throw Error('所选路径位于另一份 SVN 工作副本中。');
}

async function checkedLocalSvnPath(directory, file, parents) {
  const parts = addParts(file);
  let parent = directory;
  for (const folder of parts.slice(0, -1)) {
    const next = path.join(parent, folder);
    if (!parents.has(next)) {
      await localDirectory(parent, [folder]);
      await checkNestedSvnDirectory(next);
      parents.add(next);
    }
    parent = next;
  }
  const target = path.join(parent, parts.at(-1));
  const info = await lstat(target);
  if (info.isSymbolicLink() || (!info.isFile() && !info.isDirectory()) || !within(directory, await realpath(target))) {
    throw new Error('请选择工程目录中的普通文件或文件夹。');
  }
  if (info.isDirectory()) await checkNestedSvnDirectory(target);
  return target;
}

async function commitLocalSvnSelection(directory, message, files, svn) {
  const status = await svn(['status', '--xml', '--no-ignore', '--ignore-externals', '--', '.'], directory);
  const { additions, deletions, targets } = planSvnCommit(status, files);
  const codepage = await svnCodepage();
  const native = process.platform !== 'win32' || codepage === '65001' ? 'utf8' : 'cp' + codepage;
  const encoding = iconv.encodingExists(native) ? native : 'ascii';
  const argument = file => './' + file + '@';
  // SVN parses --targets in the native codepage. Some clients also support wide command-line arguments.
  const direct = new Set(targets.filter(file => iconv.decode(iconv.encode(file, encoding), encoding) !== file));
  if (direct.size) {
    try {
      const probe = await svn(['status', '--xml', '--depth', 'empty', '--', ...Array.from(direct, argument)], directory);
      const { paths } = readSvnStatus(probe);
      if ([...direct].some(file => !paths.has(file))) throw Error();
    } catch {
      throw Error('当前 SVN 客户端无法读取部分所选文件名，请检查 SVN 客户端的文件名编码。');
    }
  }
  const parents = new Set();
  for (const file of additions) await checkedLocalSvnPath(directory, file, parents);

  const temporary = await mkdtemp(path.join(tmpdir(), 'gamesparker-svn-'));
  const targetFile = path.join(temporary, 'targets');
  const messageFile = path.join(temporary, 'message');
  try {
    async function executeBatch(command, files) {
      const encoded = files.filter(file => !direct.has(file)).map(argument);
      const literal = files.filter(file => direct.has(file)).map(argument);
      const args = [...command];
      if (encoded.length) {
        await writeFile(targetFile, iconv.encode(encoded.join('\n') + '\n', encoding), { mode: 0o600 });
        args.push('--targets', targetFile);
      }
      if (literal.length) args.push('--', ...literal);
      return svn(args, directory);
    }
    if (additions.length) await executeBatch(['add', '--quiet', '--force', '--depth', 'empty', '--parents'], additions);
    if (deletions.length) await executeBatch(['delete', '--quiet', '--keep-local'], deletions);
    await writeFile(messageFile, message, { encoding: 'utf8', mode: 0o600 });
    const output = await executeBatch(['commit', '--depth', 'empty', '--encoding', 'UTF-8', '-F', messageFile], targets);
    return { output };
  } finally {
    await Promise.allSettled([rm(targetFile, { force: true }), rm(messageFile, { force: true })]);
    await rmdir(temporary).catch(() => {});
  }
}

async function manageLocalSvn(link, action, argument, svn) {
  const directory = await localDirectory(link.directory, []);
  await workingCopy(directory, link.svnUrl, svn);
  let args;
  if (action === 'add') {
    const target = await checkedLocalSvnPath(directory, argument, new Set());
    args = ['add', '--force', '--depth', 'empty', '--parents', '--', target + '@'];
  } else if (action === 'commit') {
    args = ['commit', '-m', argument, '--', '.'];
  } else {
    args = [action, '--ignore-externals', '--', '.'];
  }
  return { output: await svn(args, directory) };
}

function issueCapability(records, value) {
  const now = Date.now();
  for (const [id, record] of records) if (record.until <= now) records.delete(id);
  const id = randomUUID();
  records.set(id, { value, until: now + expiration });
  return id;
}

function capability(records, id) {
  const record = records.get(id);
  return record && record.until > Date.now() ? record.value : null;
}

class ProjectDirectories {
  constructor(folders, loadLocation, { ssh = sshOperation, svn = localSvn } = {}) {
    this.folders = folders;
    this.loadLocation = loadLocation;
    this.ssh = ssh;
    this.localSvn = svn;
    this.choices = new Map();
    this.preparations = new Map();
    this.preparing = new Set();
  }

  async choose(directory) {
    const selected = checkDirectory(await realpath(directory));
    if (!(await lstat(selected)).isDirectory()) throw new Error('请选择本机目录。');
    return { id: issueCapability(this.choices, selected), directory: selected };
  }

  browse(input, directory) {
    const host = projectHost(input);
    if (host.kind !== 'ssh') throw new Error('请选择 SSH 主机。');
    if (directory !== undefined) checkDirectory(directory);
    return this.ssh(host.destination, 'browse', { directory });
  }

  prepare(input) {
    return this.#prepare(input, null);
  }

  async prepareSvn(projectId, svnUrl, choiceId) {
    checkProjectId(projectId);
    const current = await this.loadLocation(projectId);
    return this.#prepare({ ...current, svnUrl, choiceId }, this.link(projectId), projectId);
  }

  async #prepare(input, linked, projectId) {
    const host = projectHost(input?.host);
    const directory = checkDirectory(input?.directory);
    const url = repositoryUrl(input?.svnUrl);
    if (host.kind === 'local' && capability(this.choices, input.choiceId) !== directory &&
      !(linked?.host.kind === 'local' && linked.directory === directory)) {
      throw new Error('请重新选择本机目录。');
    }
    const key = JSON.stringify([host.kind, host.destination, directory]);
    if (this.preparing.has(key)) throw new Error('正在准备此工程目录，请稍后再试。');
    this.preparing.add(key);
    try {
      let prepared;
      if (input.templateId !== undefined) {
        if (host.kind !== 'local' || url || typeof input.projectName !== 'string' || !input.projectName ||
          input.projectName.length > 80 || invalidPathPart(input.projectName) ||
          input.projectName.startsWith('.') || input.projectName !== input.projectName.trim()) {
          throw new Error('请选择模板工程的有效名称和父目录。');
        }
        const files = await readTemplateFiles(input.templateId);
        const targetDirectory = path.join(await localDirectory(directory, []), input.projectName);
        try { await mkdir(targetDirectory); }
        catch (error) {
          if (error.code === 'EEXIST') throw new Error('父目录中已存在同名文件或文件夹，请更换项目名称。');
          throw error;
        }
        try {
          prepared = await prepareLocal(targetDirectory, null, this.localSvn, input.initializeGit === true);
          for (const { relative, bytes } of files) await writeLocalAsset(await localPath(targetDirectory, relative, true), bytes);
        } catch (error) {
          await rmdir(targetDirectory).catch(() => {});
          throw error;
        }
      } else {
        prepared = host.kind === 'local' ? await prepareLocal(directory, url, this.localSvn, input.initializeGit === true)
        : await this.ssh(host.destination, 'prepare', { directory, svnUrl: url, ...(input.initializeGit === true && { initializeGit: true }) });
      }
      const location = { host, directory: checkDirectory(prepared?.directory), svnUrl: repositoryUrl(prepared?.svnUrl) };
      if (host.kind === 'ssh' && !location.directory.startsWith('/')) throw new Error('远程工程目录无效。');
      if ((location.svnUrl === null) !== (url === null)) throw new Error('无法验证工程的 SVN 设置。');
      return { id: issueCapability(this.preparations, { location, projectId }), location };
    } finally { this.preparing.delete(key); }
  }

  async bind(projectId, preparationId) {
    checkProjectId(projectId);
    const current = this.link(projectId);
    const prepared = capability(this.preparations, preparationId);
    const location = current?.id === preparationId ? current : prepared?.location;
    if (!location || (prepared?.projectId && prepared.projectId !== projectId)) throw new Error('工程目录准备信息无效或已过期，请重新选择。');
    if (!sameLocation(location, await this.loadLocation(projectId))) throw new Error('此目录与工程配置不一致。');
    await this.folders.bind(preparationId, projectId, {
      host: location.host, directory: location.directory, svnUrl: location.svnUrl,
    });
    if (!prepared?.projectId) this.preparations.delete(preparationId);
  }

  link(projectId) {
    checkProjectId(projectId);
    return this.folders.managedLink(projectId);
  }

  async probeLocal(projectId) {
    const link = this.link(projectId);
    if (link?.host.kind !== 'local') return null;
    try {
      const directory = await localDirectory(link.directory, []);
      const handle = await opendir(directory);
      await handle.close();
      return directory;
    } catch {
      throw new Error('本机工程目录无法打开，请检查目录位置和访问权限。');
    }
  }

  async locateFile(projectId, relative) {
    checkProjectId(projectId);
    const parts = addParts(relative);
    return this.folders.withManagedLink(projectId, async link => {
      if (link.host.kind !== 'local' || !sameLocation(link,await this.loadLocation(projectId))) throw Error('本机目录未连接。');
      const root = await localDirectory(link.directory, []);
      let current = root;
      for (const part of parts) {
        const next = path.join(current,part);
        const info = await lstat(next).catch(error=>{if(error.code!=='ENOENT')throw error;});
        if (!info) return {directory:current};
        if (info.isSymbolicLink() || !within(root,await realpath(next))) throw Error('无法定位工程目录外的文件。');
        current=next;
      }
      return {file:current};
    });
  }

  vcs(projectId, provider, action, value, expectedLocalDirectory) {
    checkProjectId(projectId);
    const args = versionCommand(provider, action, value);
    return this.folders.withManagedLink(projectId, async link => {
      if (!sameLocation(link, await this.loadLocation(projectId)) || Boolean(link.svnUrl) !== (provider === 'svn')) throw Error('工程版本管理设置不匹配。');
      if (expectedLocalDirectory && (link.host.kind !== 'local' || path.relative(expectedLocalDirectory, await localDirectory(link.directory, [])))) {
        throw Error('本机工程目录已变更，请重新发送。');
      }
      if (link.host.kind === 'ssh') return this.ssh(link.host.destination, 'vcs', { directory: link.directory, provider, args, svnUrl: link.svnUrl });
      const cwd = await localDirectory(link.directory, []);
      if (action === 'previewFile') {
        const parts = addParts(value);
        const parent = await localDirectory(cwd, parts.slice(0,-1));
        const target = path.join(parent, parts.at(-1));
        const info = await lstat(target);
        if (!info.isFile() || info.isSymbolicLink() || !within(cwd, await realpath(target))) throw Error('仅支持预览工程内的普通文件。');
        const handle = await require('node:fs/promises').open(target,'r');
        try {
          const buffer = Buffer.alloc(65536);
          const {bytesRead} = await handle.read(buffer);
          const bytes = buffer.subarray(0,bytesRead);
          return {output: bytes.includes(0) ? '二进制文件 · '+info.size+' B' : bytes.toString('utf8') + (info.size > bytesRead ? '\n…' : '')};
        } finally { await handle.close(); }
      }
      if (provider === 'svn') {
        await workingCopy(cwd, link.svnUrl, this.localSvn);
        if (action === 'agentStatus') {
          const status = await this.localSvn(['status', '--xml', '--ignore-externals', '--', '.'], cwd);
          return { output: JSON.stringify(Array.from(readSvnStatus(status).changes, ([file, entry]) => ({
            path: file, workingCopy: entry.item, properties: entry.props, treeConflict: entry['tree-conflicted'] === 'true',
          }))) };
        }
        if (args[0] === 'commitSelected') return commitLocalSvnSelection(cwd, args[1], args.slice(2), this.localSvn);
        if (action === 'addFiles') {
          const parents = new Set();
          for (const file of value.split('\n')) await checkedLocalSvnPath(cwd, file, parents);
        }
        return { output: await this.localSvn(args, cwd) };
      }
      const marker = await lstat(path.join(cwd,'.git')).catch(e => { if (e.code !== 'ENOENT') throw e; });
      if (action === 'fileStatus' && !marker) {
        const svn = await lstat(path.join(cwd, '.svn')).catch(e => { if (e.code !== 'ENOENT') throw e; });
        return { output: JSON.stringify({ repository: svn ? 'unbound-svn' : 'none' }) };
      }
      if (action === 'init') return { output: await ensureGit(cwd) };
      const git = await localGit(cwd);
      if (!marker || await realpath((await git(['rev-parse','--show-toplevel'])).trim()) !== cwd) throw Error('请选择匹配的工程仓库根目录。');
      if (action === 'fileStatus') return { output: JSON.stringify(await gitFileStatus(git, args[1])) };
      if (expectedLocalDirectory && ['stage', 'unstage', 'commitSelected'].includes(action)) {
        const files = action === 'commitSelected' ? JSON.parse(value).paths : value.split('\n');
        for (const file of files) {
          const entry = await lstat(path.join(cwd, file)).catch(error => { if (error.code !== 'ENOENT') throw error; });
          if (entry?.isDirectory()) throw Error('请选择具体的变更文件。');
        }
      }
      return { output: await git(args) };
    }, { readOnly: action === 'fileStatus' || action === 'fileStatusChanges' });
  }

  svn(projectId, action, argument) {
    checkProjectId(projectId);
    if (!svnActions.has(action)) throw new Error('SVN 操作无效。');
    if (action === 'commit' && (typeof argument !== 'string' || !argument.trim() || argument.length > 1024 || argument.includes('\0'))) {
      throw new Error('请输入 SVN 提交说明。');
    }
    if (action === 'add') addParts(argument);
    return this.folders.withManagedLink(projectId, async link => {
      if (link.svnUrl === null) throw new Error('此工程尚未配置 SVN。');
      if (!sameLocation(link, await this.loadLocation(projectId))) throw new Error('工程版本管理设置已更新，请重新连接工程目录。');
      return link.host.kind === 'local' ? manageLocalSvn(link, action, argument, this.localSvn)
        : this.ssh(link.host.destination, 'svn', { directory: link.directory, svnUrl: link.svnUrl, action, message: argument });
    });
  }
}

module.exports = { ProjectDirectories };
