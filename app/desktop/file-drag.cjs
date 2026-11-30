const { randomUUID } = require('node:crypto');
const { lstatSync } = require('node:fs');
const { lstat, mkdir, mkdtemp, readdir, realpath, rm, utimes } = require('node:fs/promises');
const path = require('node:path');
const { assetDownloadUrl, maxAssetBytes, saveDownloadedAsset } = require('./local-save.cjs');

const tokenLife = 15 * 60_000;
// Drop targets can read the files after the drag returns, for example when sending a chat attachment.
const exportLife = 24 * 60 * 60_000;
const maxCacheBytes = 512 * 1024 ** 2;
const stagedDirectory = /^files-[a-z0-9]{6}$/i;

const isHtml = filename => /\.html?$/i.test(filename);

function requestFiles(items, origin, unlimitedAssets) {
  if (!Array.isArray(items) || !items.length || items.length > 500) throw new Error('拖出的文件数量无效。');
  const requests = items.map(item => {
    const { projectId, fileUrl, filename, sha256, bytes } = item ?? {};
    const url = assetDownloadUrl(fileUrl, origin);
    if (!url || typeof projectId !== 'string' || !fileUrl.startsWith('/api/projects/' + projectId + '/')
        || typeof filename !== 'string' || !filename || filename.length > 460 || path.win32.basename(filename) !== filename
        || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)
        || !Number.isSafeInteger(bytes) || bytes < 0 || (!unlimitedAssets && !isHtml(filename) && bytes > maxAssetBytes)) {
      throw new Error('无法识别选中版本的原文件。');
    }
    const [, , , , , assetId, , versionId] = fileUrl.split('/');
    return { url, filename, sha256, bytes, assetId, versionId };
  });
  return [...new Map(requests.map(file => [file.url, file])).values()];
}

function fileDragCache({ tempRoot, origin, fetchAsset, now = Date.now, unlimitedAssets = origin === 'https://workspace.gamesparker.invalid' }) {
  let root;
  let preparing = 0;
  const byRequest = new Map();
  const byToken = new Map();

  async function prepareRoot() {
    const directory = path.join(await realpath(tempRoot), 'gamesparker-file-drag');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    if (!(await lstat(directory)).isDirectory() || await realpath(directory) !== directory) {
      throw new Error('无法访问拖拽临时目录。');
    }
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || !stagedDirectory.test(entry.name)) continue;
      const target = path.join(directory, entry.name);
      const info = await lstat(target).catch(() => null);
      if (info && info.mtimeMs + exportLife <= now()) await rm(target, { recursive: true, force: true }).catch(() => {});
    }
    return directory;
  }

  function discard(batch) {
    byRequest.delete(batch.key);
    byToken.delete(batch.token);
    if (batch.directory) return rm(batch.directory, { recursive: true, force: true }).catch(() => {});
  }

  async function createBatchDirectory() {
    for (let attempt = 0; attempt < 2; attempt++) {
      const prepared = root ??= prepareRoot().catch(error => { root = undefined; throw error; });
      try {
        const directory = await prepared;
        if (await realpath(directory) !== directory) throw new Error('拖拽临时目录已变更。');
        return await mkdtemp(path.join(directory, 'files-'));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        if (root === prepared) root = undefined;
      }
    }
    throw new Error('无法访问拖拽临时目录。');
  }

  async function stage(batch, requests) {
    batch.directory = await createBatchDirectory();
    const files = [];
    for (const item of requests) {
      const response = await fetchAsset(item.url);
      const name = await saveDownloadedAsset(response, batch.directory, batch.directory, {
        imageOnly: false, sha256: item.sha256, expectedBytes: item.bytes, filename: item.filename, stemLimit: 230, unlimitedAssets,
      });
      const filename = path.join(batch.directory, name);
      const info = await lstat(filename);
      files.push({ path: filename, bytes: item.bytes, modifiedAt: info.mtimeMs, inode: info.ino,
        assetId: item.assetId, versionId: item.versionId });
    }
    batch.files = files;
    batch.until = now() + tokenLife;
    return batch.token;
  }

  async function prepare(items) {
    const requests = requestFiles(items, origin, unlimitedAssets);
    const time = now();
    for (const batch of byToken.values()) {
      if (batch.files && (batch.retainUntil ?? batch.until) <= time) void discard(batch);
    }
    const key = JSON.stringify(requests);
    const previous = byRequest.get(key);
    if (previous) {
      if (!previous.files) return previous.pending;
      if (available(previous)) {
        previous.until = time + tokenLife;
        return previous.token;
      }
      void discard(previous);
    }
    const bytes = requests.reduce((sum, file) => sum + (isHtml(file.filename) ? 0 : file.bytes), 0);
    const awaitingDrag = [...byToken.values()].filter(batch => !batch.retainUntil);
    const reserved = awaitingDrag.reduce((sum, batch) => sum + batch.bytes, 0);
    if (preparing >= 6) throw new Error('已有文件正在准备，请稍后再拖出。');
    if ((!unlimitedAssets && bytes + reserved > maxCacheBytes) || awaitingDrag.length >= 500) {
      throw new Error('拖拽临时文件已达上限，请稍后再试或使用下载原文件。');
    }
    const batch = { key, token: randomUUID(), bytes };
    byRequest.set(key, batch);
    byToken.set(batch.token, batch);
    preparing++;
    batch.pending = stage(batch, requests).catch(async error => {
      await discard(batch);
      throw error;
    }).finally(() => preparing--);
    return batch.pending;
  }

  function available(batch) {
    try {
      return batch.files.every(file => {
        const info = lstatSync(file.path);
        return info.isFile() && info.size === file.bytes && info.mtimeMs === file.modifiedAt && info.ino === file.inode;
      });
    } catch {
      return false;
    }
  }

  function start(token, drag) {
    const batch = byToken.get(token);
    const time = now();
    if (!batch?.files || batch.until <= time || !available(batch)) return false;
    batch.retainUntil = time + exportLife;
    const touched = new Date(time);
    void utimes(batch.directory, touched, touched).catch(() => {});
    drag(batch.files.map(file => file.path));
    return true;
  }

  function references(token) {
    return byToken.get(token)?.files?.map(({ path, assetId, versionId }) => ({ path, assetId, versionId })) ?? [];
  }

  return { prepare, start, references };
}

module.exports = { fileDragCache };
