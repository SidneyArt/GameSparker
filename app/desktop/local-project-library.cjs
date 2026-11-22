const { createHash } = require('node:crypto');
const { link, lstat, readFile, readdir, rename, unlink } = require('node:fs/promises');
const path = require('node:path');
const { assetDownloadUrl, assetExtensions } = require('./local-save.cjs');
const { checkRelative, invalidPathPart, localDirectory, localPath, responseBytes, writeLocalAsset } = require('./version-folders.cjs');

const supported = new Set(Object.values(assetExtensions).flat());
const maxBytes = 24 * 1024 ** 2;
const digest = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function fileBytes(file) {
  const info = await lstat(file);
  if (info.isSymbolicLink() || !info.isFile() || info.size > maxBytes) throw new Error('请选择 24 MiB 以内的普通素材文件。');
  return readFile(file);
}

function folderParts(relative) {
  const parts = typeof relative === 'string' && relative.length <= 420 ? relative.split('/') : [];
  if (!parts.length || parts.some(part => invalidPathPart(part) || part.startsWith('.'))) throw new Error('目录名无效。');
  return parts;
}

async function entryStat(file) {
  return lstat(file, { bigint: true }).catch(error => { if (error.code !== 'ENOENT') throw error; });
}

function localProjectLibrary(directories, origin, load, exportFbx) {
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
      // Stage a pair of new model files before creating either project file.
      const paired = changes.length === 2 && changes.every(change => change.previous === null)
        && changes[0].relative.toLowerCase().endsWith('.glb') && changes[1].relative === changes[0].relative.slice(0, -4) + '.blend';
      const prepared = [];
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
        if (paired) prepared.push({ relative, bytes, sha256 });
        else await writeLocalAsset(await localPath(directory, relative, true), bytes, previous);
      }
      const created = [];
      try {
        for (const file of prepared) {
          await writeLocalAsset(await localPath(directory, file.relative, true), file.bytes, null);
          created.push(file);
        }
      } catch (cause) {
        for (const file of created.reverse()) {
          const target = await localPath(directory, file.relative);
          if (hash(await fileBytes(target)) === file.sha256) await unlink(target);
        }
        throw cause;
      }
    });
  }
  async function saveModel(id, intent, recover = false, single = false) {
    const { runId, folder, basename, sha256, blendSha256, format } = intent ?? {};
    if (!uuid.test(id) || !uuid.test(runId) || typeof folder !== 'string' || typeof basename !== 'string'
      || invalidPathPart(basename) || basename.length > 120 || !digest.test(sha256) || !digest.test(blendSha256)
      || (single ? !['glb', 'blend', 'fbx'].includes(format) : format !== undefined)) {
      return { rejected: '模型保存请求无效。' };
    }
    return directories.folders.withManagedLink(id, async () => {
      const directory = await root(id);
      const url = origin + '/api/projects/' + id + '/runs/' + runId + '/blender-model/';
      const staged = [], created = [];
      const post = (action, body) => load(url + action, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(body) });
      async function prepareFbx() {
        async function prepare(body) {
          const response = await post('prepare-fbx', body);
          const result = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(result.error || '无法准备 FBX 文件。');
          return result.fbx;
        }
        let prepared = await prepare({});
        if (!prepared) {
          if (!exportFbx) throw new Error('此客户端无法导出 FBX。');
          const original = await responseBytes(await load(url + 'blend'));
          if (hash(original) !== blendSha256) throw new Error('Blender 原工程内容校验失败。');
          const data = await exportFbx(original);
          if (typeof data !== 'string' || !data.length || data.length > Math.ceil(maxBytes / 3) * 4) throw new Error('Blender 未返回有效的 FBX 文件。');
          prepared = await prepare({ data });
        }
        if (!digest.test(prepared?.sha256)) throw new Error('FBX 内容校验信息无效。');
        return prepared.sha256;
      }
      async function rollback() {
        for (const file of created.reverse()) {
          const target = await localPath(directory, file.relative);
          if (hash(await fileBytes(target)) === file.sha256) await unlink(target);
        }
      }
      // Inspect actual paths, including entries ignored by the catalog, before writing.
      try {
        const checksums = { glb: sha256, blend: blendSha256 };
        if (format === 'fbx') checksums.fbx = await prepareFbx();
        for (const extension of format ? [format] : ['glb', 'blend']) {
          const checksum = checksums[extension];
          const relative = [folder, basename + '.' + extension].filter(Boolean).join('/');
          const target = await localPath(directory, relative, true);
          const entry = await lstat(target).catch(cause => { if (cause.code !== 'ENOENT') throw cause; });
          if (entry) {
            if (recover === true && entry.isFile() && !entry.isSymbolicLink() && entry.size <= maxBytes
              && hash(await fileBytes(target)) === checksum) continue;
            return { rejected: '目标目录已有同名文件，请更换模型名称：' + relative };
          }
          staged.push({ relative, sha256: checksum, extension });
        }
        for (const file of staged) {
          file.bytes = await responseBytes(await load(url + file.extension));
          if (hash(file.bytes) !== file.sha256) throw new Error('建模候选内容校验失败。');
        }
        for (const file of staged) {
          await writeLocalAsset(await localPath(directory, file.relative, true), file.bytes, null);
          created.push(file);
        }
      } catch (cause) {
        await rollback();
        return { rejected: cause.code === 'EEXIST' ? '目标目录已有同名文件，请更换模型名称。' : cause.message };
      }
      // A lost acknowledgement is recoverable from the verified disk files and the save intent.
      const reply = await post('save', { folder, basename, localWritten: true, format });
      if (!reply.ok) {
        const failure = await reply.json().catch(() => ({}));
        if (reply.status >= 400 && reply.status < 500) {
          await rollback();
          return { rejected: failure.error || '无法确认本机模型保存。' };
        }
        throw new Error(failure.error || '工作区暂时无法确认保存，重新连接后会继续。');
      }
      return { saved: await reply.json() };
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
    await localDirectory(await root(id), folderParts(relative), true);
  }
  async function changeEntry(id, change) {
    const { operationId, source, target, file } = change ?? {};
    if (!uuid.test(operationId) || (file && !digest.test(file.sha256))) throw new Error('素材操作无效。');
    const parts = file ? checkRelative : folderParts;
    const sourceParts = parts(source);
    const targetParts = target === undefined ? ['.gamesparker-trash', operationId, sourceParts.at(-1)] : parts(target);
    if (target !== undefined && (source === target || sourceParts.slice(0, -1).join('/') !== targetParts.slice(0, -1).join('/')
      || (file && path.extname(source).toLowerCase() !== path.extname(target).toLowerCase()))) throw new Error('请在当前目录内重命名并保留文件格式。');
    async function validate(absolute, info) {
      if (file) {
        if (hash(await fileBytes(absolute)) !== file.sha256) throw new Error('素材已有变化，请刷新后重试。');
      } else if (!info?.isDirectory() || info.isSymbolicLink()) {
        throw new Error('请选择普通文件夹。');
      }
    }
    return directories.folders.withManagedLink(id, async () => {
      const directory = await root(id);
      const before = path.join(await localDirectory(directory, sourceParts.slice(0, -1)), sourceParts.at(-1));
      const after = path.join(await localDirectory(directory, targetParts.slice(0, -1), target === undefined), targetParts.at(-1));
      const [original, existing] = await Promise.all([entryStat(before), entryStat(after)]);
      if (!original) {
        await validate(after, existing);
        return;
      }
      await validate(before, original);
      const caseOnly = process.platform === 'win32' && before.toLowerCase() === after.toLowerCase();
      const sameEntry = existing && original.ino === existing.ino && original.dev === existing.dev;
      if (existing && !(sameEntry && (caseOnly || file))) throw new Error('此目录下已有同名文件或文件夹。');
      if (!file || caseOnly) {
        await rename(before, after);
      } else {
        if (!existing) await link(before, after);
        try { await unlink(before); }
        catch (cause) {
          if (!existing) await unlink(after);
          throw cause;
        }
      }
    });
  }
  return { catalog, read, save, saveModel, writeExisting, mkdir, changeEntry };
}

module.exports = { localProjectLibrary };
