const { createHash, randomUUID } = require('node:crypto');
const { constants } = require('node:fs');
const { copyFile, lstat, mkdir, readFile, readdir, realpath, rename, unlink, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { assetDownloadUrl, assetExtensions, matchesLocalAsset } = require('./local-save.cjs');
const { sshOperation } = require('./project-ssh.cjs');

const formats = new Set(Object.values(assetExtensions).flat());
const maximum = 24 * 1024 ** 2;
const expiration = 15 * 60_000;
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const digest = /^[\da-f]{64}$/i;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const within = (root, target) => {
  const offset = path.relative(root, target);
  return Boolean(offset && !offset.startsWith('..' + path.sep) && offset !== '..' && !path.isAbsolute(offset));
};

function invalidPathPart(part) {
  return !part || part === '.' || part === '..' || part.endsWith('.') || part.endsWith(' ')
    || /[<>:"/\\|?*\p{Cc}]/u.test(part) || /^(?:con|nul|prn|aux|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(part);
}

function validFolder(folder) {
  return typeof folder === 'string' && folder.length <= 420 && (!folder ||
    folder.split('/').every(part => !part.startsWith('.') && !invalidPathPart(part)));
}

function checkRelative(filename) {
  if (typeof filename !== 'string' || filename.length > 420) throw new Error('文件路径无效。');
  const segments = filename.split('/');
  if (segments.some(part => invalidPathPart(part) || part.startsWith('.'))) throw new Error('文件路径无效。');
  if (!formats.has(path.extname(filename).toLowerCase())) throw new Error('工程目录不支持此素材格式。');
  return segments;
}

async function localDirectory(root, parts, createParents = false) {
  if (await realpath(root) !== root) throw new Error('本机目录已变更，请重新连接。');
  let parent = root;
  for (const segment of parts) {
    const next = path.join(parent, segment);
    if (createParents) await mkdir(next).catch(error => { if (error.code !== 'EEXIST') throw error; });
    if (!within(root, next) || (await lstat(next)).isSymbolicLink() || !within(root, await realpath(next))) throw new Error('目录包含符号链接。');
    parent = next;
  }
  return parent;
}

async function localPath(root, relative, createParents = false) {
  const parts = checkRelative(relative);
  const parent = await localDirectory(root, parts.slice(0, -1), createParents);
  const file = path.join(parent, parts.at(-1));
  if (!within(root, file)) throw new Error('文件不在已连接目录中。');
  return file;
}

async function readRegular(file) {
  const info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size > maximum) throw new Error('文件不受支持或超过 24 MiB。');
  return readFile(file);
}

async function listFiles(root) {
  const items = [];
  async function walk(directory, prefix = '') {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
      const relative = prefix ? prefix + '/' + entry.name : entry.name;
      if (relative.length > 420) continue;
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) await walk(file, relative);
      else if (entry.isFile() && formats.has(path.extname(entry.name).toLowerCase())) {
        if (items.length >= 5000) throw new Error('一个本机版本目录最多扫描 5000 个素材。');
        try {
          const buffer = await readRegular(file);
          items.push({ relative, sha256: hash(buffer), bytes: buffer.length });
        } catch (error) {
          items.push({ relative, error: error.message });
        }
      }
    }
  }
  await walk(root);
  return items;
}

async function responseBytes(response, limit = maximum) {
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit) throw new Error('无法读取工作区数据。');
  const chunks = [];
  let count = 0;
  for await (const chunk of response.body) {
    count += chunk.length;
    if (count > limit) throw new Error('工作区返回的数据超过大小限制。');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function writeLocalAsset(target, bytes, previousHash) {
  const temp = target + '.gamesparker-' + randomUUID();
  try {
    await writeFile(temp, bytes, { flag: 'wx' });
    if (previousHash) {
      if (hash(await readRegular(target)) !== previousHash) throw new Error('本机文件在同步过程中有修改。');
      await rename(temp, target);
    } else {
      await copyFile(temp, target, constants.COPYFILE_EXCL);
    }
  } finally { await unlink(temp).catch(() => {}); }
}

class VersionFolders {
  constructor(databaseFile, remoteOperation = sshOperation) {
    this.file = databaseFile;
    this.links = new Map();
    this.choices = new Map();
    this.scans = new Map();
    this.svnLocks = new Set();
    this.remoteOperation = remoteOperation;
    this.write = Promise.resolve();
  }

  async load() {
    const saved = await readFile(this.file, 'utf8').catch(error => { if (error.code !== 'ENOENT') throw error; });
    for (const link of saved ? JSON.parse(saved) : []) this.links.set(link.id, link);
  }

  change(mutate) {
    const work = this.write.then(async () => {
      const links = new Map(this.links);
      const result = mutate(links);
      const temp = this.file + '.' + randomUUID();
      try {
        await writeFile(temp, JSON.stringify([...links.values()]), { flag: 'wx', mode: 0o600 });
        await rename(temp, this.file);
      } finally { await unlink(temp).catch(() => {}); }
      this.links = links;
      return result;
    });
    this.write = work.then(() => {}, () => {});
    return work;
  }

  list(projectId) {
    return [...this.links.values()].filter(item => item.projectId === projectId).map(({ baseline, ...link }) => link);
  }

  managedLink(projectId) {
    return this.list(projectId).find(link => link.host) ?? null;
  }

  bind(preparationId, projectId, location) {
    return this.change(links => {
      const previous = [...links.values()].find(item => item.projectId === projectId && item.host);
      if (previous?.id === preparationId) return;
      if (links.has(preparationId)) throw new Error('此工程已有连接目录。');
      if (previous) {
        if (previous.host.kind !== location.host.kind || previous.host.destination !== location.host.destination ||
          previous.directory !== location.directory) throw new Error('不能替换此工程已连接的目录。');
        if (previous.svnUrl === location.svnUrl) return;
        if (this.scanning(previous.id) || this.svnLocks.has(previous.id)) throw new Error('工程目录正在操作，请稍后再试。');
        links.set(previous.id, { ...previous, svnUrl: location.svnUrl });
        return;
      }
      if ([...links.values()].some(item => item.projectId === projectId && item.remote === '')) {
        throw new Error('工程根目录已连接，请先移除旧连接。');
      }
      const link = { id: preparationId, projectId, name: '工程目录', remote: '', ...location };
      links.set(link.id, { ...link, baseline: {} });
    });
  }

  bindSample(projectId, location, baseline, recoveringId) {
    return this.change(links => {
      const previous = [...links.values()].find(item => item.projectId === projectId && item.host);
      if (previous && previous.id !== recoveringId) return previous;
      const link = { id: 'sample-' + projectId, projectId, name: '示例工程目录', remote: '', ...location, baseline };
      links.set(link.id, link);
      return link;
    });
  }

  async withManagedLink(projectId, operation, { readOnly = false } = {}) {
    const link = this.managedLink(projectId);
    if (!link) throw new Error('请先连接此工程目录。');
    if (readOnly) return operation(link);
    if (this.svnLocks.has(link.id) || this.scanning(link.id)) throw new Error('工程目录正在操作，请稍后再试。');
    this.svnLocks.add(link.id);
    try { return await operation(link); }
    finally { this.svnLocks.delete(link.id); }
  }

  async choose(directory) {
    const selected = await realpath(directory);
    if (!(await lstat(selected)).isDirectory()) throw new Error('请选择本机目录。');
    for (const [id, choice] of this.choices) if (choice.until < Date.now()) this.choices.delete(id);
    const id = randomUUID();
    this.choices.set(id, { directory: selected, until: Date.now() + expiration });
    return { id, directory: selected };
  }

  async create(input) {
    const { name, projectId, remote, choiceId } = input ?? {};
    const choice = this.choices.get(choiceId);
    if (!choice || choice.until < Date.now()) throw new Error('请重新选择本机目录。');
    if (typeof name !== 'string' || !name.trim() || name.length > 80 || !uuid.test(projectId)
      || !validFolder(remote)) throw new Error('连接信息无效。');
    const link = { id: randomUUID(), name: name.trim(), projectId, remote, directory: choice.directory };
    await this.change(links => {
      if ([...links.values()].some(item => item.projectId === projectId && (item.remote === remote || item.directory === choice.directory))) {
        throw new Error('此项目已连接同一个本机目录或工作区目录。');
      }
      links.set(link.id, { ...link, baseline: {} });
    });
    this.choices.delete(choiceId);
    return link;
  }

  remove(id) {
    return this.change(links => {
      if (links.get(id)?.host) throw new Error('工程根目录随工程创建，无法移除。');
      return links.delete(id);
    });
  }

  async explorerTarget(projectId, folder, asset) {
    if (typeof projectId !== 'string' || !uuid.test(projectId) || !validFolder(folder)) throw new Error('工作区目录无效。');
    let link;
    for (const item of this.links.values()) {
      const coversFolder = !item.remote || item.remote === folder || folder.startsWith(item.remote + '/');
      if (item.host?.kind !== 'ssh' && item.projectId === projectId && coversFolder
        && (!link || item.remote.length > link.remote.length || (item.remote === link.remote && item.host && !link.host))) link = item;
    }
    if (!link) return { status: 'unlinked' };
    const parts = (link.remote ? folder.slice(link.remote.length + 1) : folder).split('/').filter(Boolean);
    if (parts.some(invalidPathPart)) return { status: 'missing' };
    try {
      const directory = await localDirectory(link.directory, parts);
      if (!(await lstat(directory)).isDirectory()) return { status: 'missing' };
      if (!asset) return { path: directory };
      if (typeof asset.filename !== 'string' || invalidPathPart(asset.filename)) return { status: 'missing' };
      const file = path.join(directory, asset.filename);
      if (within(link.directory, file) && await matchesLocalAsset(file, asset.sha256)) return { path: file };
    } catch {
      return { status: 'missing' };
    }
    return { status: 'missing' };
  }

  scanning(id) {
    return [...this.scans.values()].some(item => item.link.id === id && item.until > Date.now());
  }

  async scan(id) {
    const link = this.links.get(id);
    if (!link) throw new Error('找不到已连接目录。');
    if (this.scanning(id) || this.svnLocks.has(id)) throw new Error('工程目录正在操作，请稍后再试。');
    for (const [old, item] of this.scans) if (item.until < Date.now()) this.scans.delete(old);
    const scanId = randomUUID();
    const scan = { link, until: Date.now() + expiration, entries: new Map() };
    this.scans.set(scanId, scan);
    try {
      const entries = link.host?.kind === 'ssh'
        ? await this.remoteOperation(link.host.destination, 'scan', { directory: link.directory })
        : await listFiles(await localDirectory(link.directory, []));
      scan.entries = new Map(entries.map(item => [item.relative, item]));
      return { scanId, entries, baseline: link.baseline };
    } catch (error) { this.scans.delete(scanId); throw error; }
  }

  session(id) {
    const scan = this.scans.get(id);
    if (!scan || scan.until < Date.now() || !this.links.has(scan.link.id)) throw new Error('同步会话已结束，请重新同步。');
    scan.until = Date.now() + expiration;
    return scan;
  }

  async read(id, relative) {
    const { link, entries } = this.session(id);
    const original = entries.get(relative);
    if (!original?.sha256) throw new Error('此文件不在工程扫描结果中。');
    checkRelative(relative);
    if (link.host?.kind === 'ssh') return this.remoteOperation(link.host.destination, 'read', {
      directory: link.directory, relative, sha256: original.sha256,
    });
    const bytes = await readRegular(await localPath(link.directory, relative));
    if (hash(bytes) !== original.sha256) throw new Error('本机文件在同步过程中有修改。');
    return bytes;
  }

  async download(id, change, origin, load) {
    const { link, entries } = this.session(id);
    const { relative, fileUrl, sha256 } = change ?? {};
    checkRelative(relative);
    const url = assetDownloadUrl(fileUrl, origin);
    if (!url || !fileUrl.startsWith('/api/projects/' + link.projectId + '/') || !digest.test(sha256)) throw new Error('工作区版本地址无效。');
    const bytes = await responseBytes(await load(url));
    if (hash(bytes) !== sha256) throw new Error('下载的文件校验失败。');
    const prior = entries.get(relative);
    if (link.host?.kind === 'ssh') return this.remoteOperation(link.host.destination, 'write', {
      directory: link.directory, relative, sha256, previousSha256: prior?.sha256, bytes,
    });
    const target = await localPath(link.directory, relative, true);
    await writeLocalAsset(target, bytes, prior?.sha256);
  }

  async finish(id, baseline) {
    const { link } = this.session(id);
    try {
      if (!baseline) return;
      const rows = Object.entries(baseline);
      if (rows.length > 5000) throw new Error('同步记录过多。');
      for (const [relative, sha256] of rows) {
        checkRelative(relative);
        if (typeof sha256 !== 'string' || !digest.test(sha256)) throw new Error('同步记录无效。');
      }
      await this.change(links => {
        const current = links.get(link.id);
        if (current) links.set(link.id, { ...current, baseline });
      });
    } finally { this.scans.delete(id); }
  }
}

module.exports = { VersionFolders, checkRelative, invalidPathPart, localDirectory, localPath, responseBytes, within, writeLocalAsset };
