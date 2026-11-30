const { createHash } = require('node:crypto');
const { constants, createWriteStream } = require('node:fs');
const { copyFile, lstat, mkdtemp, open, realpath, rmdir, unlink } = require('node:fs/promises');
const path = require('node:path');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const assetFilePath = new RegExp(`^/api/projects/${uuid}/assets/${uuid}/versions/${uuid}/file$`, 'i');
const imageExtensions = { 'image/png': ['.png'], 'image/jpeg': ['.jpg', '.jpeg'], 'image/webp': ['.webp'] };
const assetExtensions = {
  ...imageExtensions,
  'image/gif': ['.gif'],
  'application/x-aseprite': ['.aseprite', '.ase'],
  'application/x-blender': ['.blend'], 'model/gltf-binary': ['.glb'], 'model/gltf+json': ['.gltf'], 'model/fbx': ['.fbx'], 'model/obj': ['.obj'], 'model/stl': ['.stl'],
  'audio/mpeg': ['.mp3'], 'audio/wav': ['.wav'], 'audio/ogg': ['.ogg', '.opus'], 'audio/flac': ['.flac'], 'audio/mp4': ['.m4a'],
  'video/mp4': ['.mp4'], 'video/webm': ['.webm'], 'text/markdown': ['.md', '.markdown'],
  'text/html': ['.html', '.htm'], 'application/vnd.gamesparker.canvas+json': ['.canvas'],
};
const maxAssetBytes = 24 * 1024 * 1024;

function parseWorkspaceUrl(value) {
  const url = new URL(value.trim());
  const tailnet = /^100\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(url.hostname);
  const privateHttp = url.protocol === 'http:' && (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    || (tailnet && Number(tailnet[1]) >= 64 && Number(tailnet[1]) <= 127));
  if ((!privateHttp && url.protocol !== 'https:') || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('请输入工作区根地址，使用 HTTPS、本机地址或 Tailscale IP。');
  }
  return url;
}

function assetDownloadUrl(filePath, origin) {
  return typeof filePath === 'string' && assetFilePath.test(filePath) ? origin + filePath + '?download=1' : null;
}

function isAssetDownload(urls, mime, origin) {
  if (urls.length !== 1 || !Object.hasOwn(assetExtensions, mime) || !URL.canParse(urls[0])) return false;
  const url = new URL(urls[0]);
  return url.href === assetDownloadUrl(url.pathname, origin);
}

function assetFilename(original, mime, stemLimit) {
  const supported = assetExtensions[mime];
  const name = path.win32.basename(original).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '');
  const originalExtension = path.extname(name);
  const extension = supported.includes(originalExtension.toLowerCase()) ? originalExtension : supported[0];
  let stem = (originalExtension ? name.slice(0, -originalExtension.length) : name).replace(/^[. ]+|[. ]+$/g, '') || 'asset';
  if (/^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[0-9¹²³]|LPT[0-9¹²³])(?:\.|$)/i.test(stem)) stem = '_' + stem;
  const safeStem = Array.from(stem).slice(0, stemLimit).join('').slice(0, 230).replace(/[\uD800-\uDBFF]$/, '');
  return { stem: safeStem, extension };
}

async function saveLocalAsset(stagedFile, directory, original, mime, stemLimit = 100) {
  if (await realpath(directory) !== directory) throw new Error('保存目录已变更，请重新选择。');
  const { stem, extension } = assetFilename(original, mime, stemLimit);
  for (let index = 1; index <= 1000; index++) {
    const filename = stem + (index === 1 ? '' : ` (${index})`) + extension;
    try {
      await copyFile(stagedFile, path.join(directory, filename), constants.COPYFILE_EXCL);
      return filename;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  throw new Error('此目录中同名副本过多，请换一个目录。');
}

const localAssetStamp = info => [info.dev, info.ino, info.size, info.ctimeNs, info.mtimeNs].join('-');
const readFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const changedAsset = '本机素材已有变化，请刷新后重试。';

async function fingerprintLocalAsset(file, observed) {
  const info = observed ?? await lstat(file, { bigint: true });
  if (!info.isFile()) throw new Error('文件不受支持。');

  const stamp = localAssetStamp(info);
  const handle = await open(file, readFlags);
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || localAssetStamp(opened) !== stamp) throw new Error(changedAsset);

    const bytes = Number(info.size);
    const buffer = Buffer.allocUnsafe(Math.min(bytes, 256 * 1024));
    const hash = createHash('sha256');
    let remaining = bytes;
    while (remaining > 0) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(remaining, buffer.length), null);
      if (!bytesRead) throw new Error(changedAsset);
      hash.update(buffer.subarray(0, bytesRead));
      remaining -= bytesRead;
    }
    if (localAssetStamp(await lstat(file, { bigint: true })) !== stamp) throw new Error(changedAsset);
    return { bytes, sha256: hash.digest('hex') };
  } finally {
    await handle.close();
  }
}

async function matchesLocalAsset(file, sha256) {
  try {
    return (await fingerprintLocalAsset(file)).sha256 === sha256;
  } catch {
    return false;
  }
}

async function saveDownloadedAsset(response, directory, tempRoot, { imageOnly = true, sha256, expectedBytes, filename, stemLimit, unlimitedAssets = false } = {}) {
  const mime = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  const label = imageOnly ? '原图' : '原文件';
  if (!response.ok || !Object.hasOwn(imageOnly ? imageExtensions : assetExtensions, mime) || (!response.body && mime !== 'text/markdown')) {
    await response.body?.cancel().catch(() => {});
    throw new Error('无法读取选中版本的' + label + '。');
  }
  const encoded = /^attachment;\s*filename\*=UTF-8''(\S+)$/i.exec(response.headers.get('content-disposition') ?? '');
  const original = encoded ? decodeURIComponent(encoded[1]) : filename ?? 'asset';
  const staging = await mkdtemp(path.join(tempRoot, 'gamesparker-save-'));
  const stagedFile = path.join(staging, 'asset');
  const hash = sha256 && createHash('sha256');
  let bytes = 0;
  const limit = new Transform({ transform(chunk, _encoding, callback) {
    bytes += chunk.length;
    if (!unlimitedAssets && mime !== 'text/html' && bytes > maxAssetBytes) return callback(new Error(label + '超出 24 MiB。'));
    if (expectedBytes !== undefined && bytes > expectedBytes) return callback(new Error('下载的文件大小已变更。'));
    hash?.update(chunk);
    callback(null, chunk);
  } });
  try {
    const source = response.body ? Readable.fromWeb(response.body) : Readable.from([]);
    await pipeline(source, limit, createWriteStream(stagedFile, { flags: 'wx' }));
    if (bytes === 0 && mime !== 'text/markdown') throw new Error(label + '内容为空。');
    if (expectedBytes !== undefined && bytes !== expectedBytes) throw new Error('下载的文件大小已变更。');
    if (hash && hash.digest('hex') !== sha256) throw new Error('下载的文件校验失败。');
    return await saveLocalAsset(stagedFile, directory, original, mime, stemLimit);
  } finally {
    await unlink(stagedFile).catch(() => {});
    await rmdir(staging).catch(() => {});
  }
}

module.exports = { assetDownloadUrl, assetExtensions, fingerprintLocalAsset, isAssetDownload, localAssetStamp, matchesLocalAsset, maxAssetBytes, parseWorkspaceUrl, saveDownloadedAsset, saveLocalAsset };
