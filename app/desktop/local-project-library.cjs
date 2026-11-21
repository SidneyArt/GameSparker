const { createHash } = require('node:crypto');
const { lstat, readFile, readdir } = require('node:fs/promises');
const path = require('node:path');
const { assetDownloadUrl, assetExtensions } = require('./local-save.cjs');
const { checkRelative, invalidPathPart, localDirectory, localPath, responseBytes, writeLocalAsset } = require('./version-folders.cjs');

const supported = new Set(Object.values(assetExtensions).flat());
const maxBytes = 24 * 1024 ** 2;
const digest = /^[a-f0-9]{64}$/;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function fileBytes(file) {
  const info = await lstat(file);
  if (info.isSymbolicLink() || !info.isFile() || info.size > maxBytes) throw new Error('请选择 24 MiB 以内的普通素材文件。');
  return readFile(file);
}

function localProjectLibrary(directories, origin, load) {
  const catalogs = new Map();
  async function root(id) {
    const link = directories.link(id);
    if (link?.host.kind !== 'local') throw new Error('本机工程目录未绑定。');
    return localDirectory(link.directory, []);
  }
  async function catalog(id) {
    const directory = await root(id);
    const previous = catalogs.get(id) ?? new Map();
    const files = [], folders = [], current = new Map();
    async function walk(parts) {
      const parent = await localDirectory(directory, parts);
      for (const item of await readdir(parent, { withFileTypes: true })) {
        if (item.isSymbolicLink() || invalidPathPart(item.name) || item.name.startsWith('.')) continue;
        const components = [...parts, item.name], relative = components.join('/');
        if (relative.length > 420) continue;
        if (item.isDirectory()) {
          folders.push(relative);
          if (folders.length > 10_000) throw new Error('本机工程目录超过 10000 个。');
          await walk(components);
        } else if (item.isFile() && supported.has(path.extname(item.name).toLowerCase())) {
          const file = path.join(parent, item.name);
          const info = await lstat(file, { bigint: true });
          if (!info.isFile() || info.size > BigInt(maxBytes) || !info.size) continue;
          const stamp = [info.dev, info.ino, info.size, info.ctimeNs, info.mtimeNs].join('-');
          const known = previous.get(relative);
          const sha256 = known?.stamp === stamp ? known.sha256 : hash(await fileBytes(file));
          current.set(relative, { stamp, sha256 });
          files.push({ relative, sha256 });
          if (files.length > 5000) throw new Error('本机工程超过 5000 个素材。');
        }
      }
    }
    await walk([]);
    catalogs.set(id, current);
    return { files, folders };
  }
  async function read(id, relative, expected) {
    if (!digest.test(expected)) throw new Error('素材校验值无效。');
    const bytes = await fileBytes(await localPath(await root(id), relative));
    if (hash(bytes) !== expected) throw new Error('本机素材已有变化，请刷新后重试。');
    return bytes;
  }
  async function save(id, changes) {
    if (!Array.isArray(changes) || !changes.length || changes.length > 500) throw new Error('素材写入清单无效。');
    return directories.folders.withManagedLink(id, async () => {
      const directory = await root(id);
      for (const { relative, sha256, previous, fileUrl } of changes) {
        checkRelative(relative);
        const url = assetDownloadUrl(fileUrl, origin);
        if (!url || !fileUrl.startsWith('/api/projects/' + id + '/') || !digest.test(sha256) || (previous !== null && !digest.test(previous)))
          throw new Error('本机写入版本无效。');
        const target = await localPath(directory, relative, true);
        let existing;
        try { existing = hash(await fileBytes(target)); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
        if (existing === sha256) continue;
        if ((existing ?? null) !== previous) return { conflict: relative };
        const bytes = await responseBytes(await load(url));
        if (hash(bytes) !== sha256) throw new Error('素材内容校验失败。');
        await writeLocalAsset(await localPath(directory, relative, true), bytes, previous);
      }
    });
  }
  async function writeExisting(id, expectedDirectory, change) {
    const { relative, sha256, previous, data } = change ?? {};
    if (typeof relative !== 'string' || !digest.test(sha256) || !digest.test(previous) ||
        typeof data !== 'string' || data.length > Math.ceil(maxBytes / 3) * 4 ||
        !supported.has(path.extname(relative).toLowerCase())) throw new Error('本机写入版本无效。');
    const bytes = Buffer.from(data, 'base64');
    if (!bytes.length || bytes.length > maxBytes || hash(bytes) !== sha256) throw new Error('素材内容校验失败。');
    return directories.folders.withManagedLink(id, async () => {
      const directory = await root(id);
      if (path.relative(expectedDirectory, directory)) throw new Error('本机工程目录已变更，请重新发送。');
      const target = await localPath(directory, relative);
      const existing = hash(await fileBytes(target).catch(error => {
        if (error.code === 'ENOENT') throw new Error('本机原文件已移除，请刷新资源库。');
        throw error;
      }));
      if (existing === sha256) return;
      if (existing !== previous) throw new Error('本机素材已有变化，请刷新后重试。');
      await writeLocalAsset(await localPath(directory, relative), bytes, previous);
    });
  }
  async function mkdir(id, relative) {
    const parts = typeof relative === 'string' && relative.length <= 420 ? relative.split('/') : [];
    if (!parts.length || parts.some(part => invalidPathPart(part) || part.startsWith('.'))) throw new Error('目录名无效。');
    await localDirectory(await root(id), parts, true);
  }
  return { catalog, read, save, writeExisting, mkdir };
}

module.exports = { localProjectLibrary };
