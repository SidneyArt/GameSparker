const { constants } = require('node:fs');
const { copyFile, realpath } = require('node:fs/promises');
const path = require('node:path');

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const assetFilePath = new RegExp(`^/api/projects/${uuid}/assets/${uuid}/versions/${uuid}/file$`, 'i');
const imageExtensions = { 'image/png': ['.png'], 'image/jpeg': ['.jpg', '.jpeg'], 'image/webp': ['.webp'] };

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

function isAssetDownload(urls, mime, origin) {
  if (urls.length !== 1 || !Object.hasOwn(imageExtensions, mime) || !URL.canParse(urls[0])) return false;
  const url = new URL(urls[0]);
  return url.origin === origin && !url.username && !url.password && !url.hash
    && url.search === '?download=1' && assetFilePath.test(url.pathname);
}

function imageFilename(original, mime) {
  const supported = imageExtensions[mime];
  const name = path.win32.basename(original).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '');
  const originalExtension = path.extname(name);
  const extension = supported.includes(originalExtension.toLowerCase()) ? originalExtension : supported[0];
  let stem = (originalExtension ? name.slice(0, -originalExtension.length) : name).replace(/^[. ]+|[. ]+$/g, '') || 'asset';
  if (/^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[0-9¹²³]|LPT[0-9¹²³])(?:\.|$)/i.test(stem)) stem = '_' + stem;
  return { stem: Array.from(stem).slice(0, 100).join(''), extension };
}

async function saveLocalAsset(stagedFile, directory, original, mime) {
  if (await realpath(directory) !== directory) throw new Error('保存目录已变更，请重新选择。');
  const { stem, extension } = imageFilename(original, mime);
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

module.exports = { isAssetDownload, parseWorkspaceUrl, saveLocalAsset };
