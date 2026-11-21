const { createHash } = require('node:crypto');
const { lstat, realpath } = require('node:fs/promises');
const path = require('node:path');
const { assetDownloadUrl, matchesLocalAsset } = require('./local-save.cjs');
const { checkRelative, localDirectory, localPath, responseBytes, writeLocalAsset } = require('./version-folders.cjs');

const identifier = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const digest = /^[\da-f]{64}$/;
const maxAssetBytes = 24 * 1024 * 1024;
const maxCatalogBytes = 16 * 1024 * 1024;
const workers = 6;

function sampleFiles(assets, projectPath, origin) {
  if (!Array.isArray(assets) || assets.length > 5000) throw new Error('示例工程的素材清单无效或超过 5000 项。');
  const paths = new Set();
  return assets.map(({ folder, latest }) => {
    const { filename, sha256, fileUrl, bytes } = latest ?? {};
    if (typeof folder !== 'string' || typeof filename !== 'string' || /[\\/]/.test(filename)
      || !digest.test(sha256) || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > maxAssetBytes
      || typeof fileUrl !== 'string' || !fileUrl.startsWith(projectPath + '/assets/')) {
      throw new Error('示例素材的文件信息无效。');
    }
    const url = assetDownloadUrl(fileUrl, origin);
    if (!url) throw new Error('示例素材的下载地址无效。');
    const relative = folder ? folder + '/' + filename : filename;
    checkRelative(relative);
    const key = relative.normalize('NFC').toLowerCase();
    if (paths.has(key)) throw new Error('示例工程中有重复的本机素材路径。');
    paths.add(key);
    return { url, relative, sha256, bytes };
  });
}

async function materialize(directory, file, load) {
  const { relative, sha256, url } = file;
  const target = await localPath(directory, relative, true);
  const existing = await lstat(target).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (existing) return matchesLocalAsset(target, sha256);

  const bytes = await responseBytes(await load(url), file.bytes);
  if (bytes.length !== file.bytes || createHash('sha256').update(bytes).digest('hex') !== sha256) {
    throw new Error('示例素材校验失败。');
  }
  try { await writeLocalAsset(await localPath(directory, relative, true), bytes); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    return matchesLocalAsset(target, sha256);
  }
  return true;
}

async function seedFiles(directory, files, load) {
  const baseline = {};
  let index = 0;
  let failure;
  await Promise.all(Array.from({ length: Math.min(workers, files.length) }, async () => {
    while (!failure && index < files.length) {
      const file = files[index++];
      try {
        if (await materialize(directory, file, load)) baseline[file.relative] = file.sha256;
      } catch (error) {
        failure ??= new Error('无法准备示例素材：' + file.relative, { cause: error });
      }
    }
  }));
  if (failure) throw failure;
  return baseline;
}

async function sampleLocation(link) {
  if (link.host.kind !== 'local' || link.svnUrl !== null || !((await lstat(link.directory)).isDirectory())) {
    throw new Error('示例工程需要有效的本机目录。');
  }
  const directory = await localDirectory(link.directory, []);
  return { host: { kind: 'local' }, directory, svnUrl: null };
}

function createLocalSample(folders, { userData, workspaceKey, origin, load }) {
  const pending = new Map();

  async function provision(projectId) {
    const readCatalog = async path => JSON.parse(await responseBytes(await load(origin + path), maxCatalogBytes));
    const workspace = await readCatalog('/api/bootstrap');
    const project = workspace?.projects?.find(item => item.id === projectId);
    if (workspace?.trial || !workspace?.canCreate || project?.tutorial !== true || project.role !== 'owner' || project.location) {
      throw new Error('仅当前账号的内置示例工程可以生成本机副本。');
    }
    const existing = folders.managedLink(projectId);
    const parts = ['samples', workspaceKey, projectId];
    const root = await realpath(userData);
    if (existing) {
      try { return await sampleLocation(existing); }
      catch (error) {
        if (error.code !== 'ENOENT' || existing.id !== 'sample-' + projectId
          || existing.directory !== path.join(root, ...parts)) throw error;
      }
    }

    const projectPath = '/api/projects/' + projectId;
    const gallery = await readCatalog(projectPath + '/gallery');
    const files = sampleFiles(gallery?.assets, projectPath, origin);
    const directory = await localDirectory(root, parts, true);
    const baseline = await seedFiles(directory, files, load);
    const link = await folders.bindSample(projectId, { host: { kind: 'local' }, directory, svnUrl: null }, baseline, existing?.id);
    return sampleLocation(link);
  }

  return function localSample(projectId) {
    if (typeof projectId !== 'string' || !identifier.test(projectId)) throw new Error('工程标识无效。');
    const id = projectId.toLowerCase();
    if (pending.has(id)) return pending.get(id);
    const work = provision(id).finally(() => pending.delete(id));
    pending.set(id, work);
    return work;
  };
}

module.exports = { createLocalSample };
