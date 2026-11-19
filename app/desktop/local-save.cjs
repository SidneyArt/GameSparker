const { constants, createWriteStream } = require('node:fs');
const { copyFile, mkdtemp, realpath, rmdir, unlink } = require('node:fs/promises');
const path = require('node:path');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const assetFilePath = new RegExp(`^/api/projects/${uuid}/assets/${uuid}/versions/${uuid}/file$`, 'i');
const imageExtensions = { 'image/png': ['.png'], 'image/jpeg': ['.jpg', '.jpeg'], 'image/webp': ['.webp'] };
const assetExtensions = {
  ...imageExtensions,
  'application/x-aseprite': ['.aseprite', '.ase'],
  'model/gltf-binary': ['.glb'], 'model/gltf+json': ['.gltf'], 'model/fbx': ['.fbx'], 'model/obj': ['.obj'], 'model/stl': ['.stl'],
  'audio/mpeg': ['.mp3'], 'audio/wav': ['.wav'], 'audio/ogg': ['.ogg', '.opus'], 'audio/flac': ['.flac'], 'audio/mp4': ['.m4a'],
  'video/mp4': ['.mp4'], 'video/webm': ['.webm'], 'text/markdown': ['.md', '.markdown'],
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

function assetFilename(original, mime) {
  const supported = assetExtensions[mime];
  const name = path.win32.basename(original).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '');
  const originalExtension = path.extname(name);
  const extension = supported.includes(originalExtension.toLowerCase()) ? originalExtension : supported[0];
  let stem = (originalExtension ? name.slice(0, -originalExtension.length) : name).replace(/^[. ]+|[. ]+$/g, '') || 'asset';
  if (/^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[0-9¹²³]|LPT[0-9¹²³])(?:\.|$)/i.test(stem)) stem = '_' + stem;
  return { stem: Array.from(stem).slice(0, 100).join(''), extension };
}

async function saveLocalAsset(stagedFile, directory, original, mime) {
  if (await realpath(directory) !== directory) throw new Error('保存目录已变更，请重新选择。');
  const { stem, extension } = assetFilename(original, mime);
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

async function saveDownloadedAsset(response, directory, tempRoot) {
  const mime = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  if (!response.ok || !response.body || !Object.hasOwn(imageExtensions, mime)) {
    await response.body?.cancel().catch(() => {});
    throw new Error('无法读取选中版本的原图。');
  }
  const encoded = /^attachment;\s*filename\*=UTF-8''(\S+)$/i.exec(response.headers.get('content-disposition') ?? '');
  const original = encoded ? decodeURIComponent(encoded[1]) : 'asset';
  const staging = await mkdtemp(path.join(tempRoot, 'gamesparker-save-'));
  const stagedFile = path.join(staging, 'asset');
  let bytes = 0;
  const limit = new Transform({ transform(chunk, _encoding, callback) {
    bytes += chunk.length;
    if (bytes > maxAssetBytes) return callback(new Error('原图超出 24 MiB。'));
    callback(null, chunk);
  } });
  try {
    await pipeline(Readable.fromWeb(response.body), limit, createWriteStream(stagedFile, { flags: 'wx' }));
    if (bytes === 0) throw new Error('原图内容为空。');
    return await saveLocalAsset(stagedFile, directory, original, mime);
  } finally {
    await unlink(stagedFile).catch(() => {});
    await rmdir(staging).catch(() => {});
  }
}

module.exports = { assetDownloadUrl, assetExtensions, isAssetDownload, parseWorkspaceUrl, saveDownloadedAsset, saveLocalAsset };
