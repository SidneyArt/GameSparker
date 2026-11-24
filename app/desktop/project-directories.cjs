const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { lstat, opendir, readdir, realpath, stat } = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');
const { normalizeSshDestination, sshOperation } = require('./project-ssh.cjs');
const { invalidPathPart, localDirectory, within } = require('./version-folders.cjs');

const expiration = 15 * 60_000;
const identifier = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const svnActions = new Set(['status', 'update', 'commit', 'add']);
const exec = promisify(execFile);
let windowsDecoder;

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

function svnDecoder() {
  if (process.platform !== 'win32' || !process.env.SystemRoot) return new TextDecoder();
  windowsDecoder ??= exec(path.join(process.env.SystemRoot, 'System32', 'reg.exe'), [
    'query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage', '/v', 'ACP',
  ], { windowsHide: true, timeout: 3000 }).then(({ stdout }) => {
    const codepage = /\bACP\s+REG_SZ\s+(\d+)\b/.exec(stdout)?.[1];
    const names = { 65001: 'utf-8', 932: 'shift_jis', 936: 'gb18030', 949: 'euc-kr', 950: 'big5' };
    return new TextDecoder(names[codepage] ?? 'windows-' + codepage);
  }).catch(() => new TextDecoder());
  return windowsDecoder;
}

async function localSvn(args, directory) {
  const [binary, decoder] = await Promise.all([vcsBinary(), svnDecoder()]);
  const [command, ...options] = args;
  try {
    const { stdout } = await exec(binary, [command, '--non-interactive', '--no-auth-cache', ...options], {
      cwd: directory, encoding: 'buffer', windowsHide: true, timeout: 120_000,
      maxBuffer: (command === 'status' && options.includes('--xml') ? 32 : 2) * 1024 * 1024,
    });
    const decoded = args.includes('--xml') ? stdout.toString('utf8') : decoder.decode(stdout);
    const output = command === 'status' ? decoded.replace(/[\r\n]+$/, '') : decoded.trim();
    if (args.includes('--xml')) return output;
    return output.length <= 65_536 ? output : output.slice(0, 65_536) + '\n…';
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
  return async argv => (await exec(binary, ['--literal-pathspecs', ...argv], { cwd:directory, windowsHide:true,
    timeout:90000, maxBuffer:4*1024*1024, env:{ ...process.env, GIT_TERMINAL_PROMPT:'0' } })).stdout;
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

async function manageLocalSvn(link, action, argument, svn) {
  const directory = await localDirectory(link.directory, []);
  await workingCopy(directory, link.svnUrl, svn);
  let args;
  if (action === 'add') {
    const parts = addParts(argument);
    const parent = await localDirectory(directory, parts.slice(0, -1));
    const target = path.join(parent, parts.at(-1));
    const info = await lstat(target);
    if (info.isSymbolicLink() || (!info.isFile() && !info.isDirectory()) || !within(directory, await realpath(target))) {
      throw new Error('请选择工程目录中的普通文件或文件夹。');
    }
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
      const prepared = host.kind === 'local' ? await prepareLocal(directory, url, this.localSvn, input.initializeGit === true)
        : await this.ssh(host.destination, 'prepare', { directory, svnUrl: url, ...(input.initializeGit === true && { initializeGit: true }) });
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

  vcs(projectId, provider, action, value) {
    checkProjectId(projectId);
    const args = require('./vcs-command.cjs').versionCommand(provider, action, value);
    return this.folders.withManagedLink(projectId, async link => {
      if (!sameLocation(link, await this.loadLocation(projectId)) || Boolean(link.svnUrl) !== (provider === 'svn')) throw Error('工程版本管理设置不匹配。');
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
        if (args[0] === 'commitSelected') {
          const targets = new Set(args.slice(2));
          for (const file of args.slice(2)) {
            const status = await this.localSvn(['status','--depth','empty','--', file+'@'], cwd);
            if (status.startsWith('?') || !status.trim()) await manageLocalSvn(link,'add',file,this.localSvn);
            if (status.startsWith('!')) await this.localSvn(['delete','--', file+'@'], cwd);
            let parent = path.posix.dirname(file);
            while (parent !== '.') {
              if ((await this.localSvn(['status','--depth','empty','--',parent+'@'],cwd)).startsWith('A')) targets.add(parent);
              parent = path.posix.dirname(parent);
            }
          }
          return {output: await this.localSvn(['commit','--force-log','-m',args[1],'--depth','empty','--',...Array.from(targets,p=>p+'@')],cwd)};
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
      if (action === 'fileStatus') {
        const [changes, tracked, branch] = await Promise.all([
          git(['--no-optional-locks','status','--porcelain=v1','-z','--no-renames','--untracked-files=all','--ignored=matching']),
          git(['ls-files','--cached','-z']),
          git(['branch','--show-current']),
        ]);
        return { output: JSON.stringify({ changes, tracked, branch: branch.trim() }) };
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
