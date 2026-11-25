const { createHash, createPublicKey, verify } = require('node:crypto');
const { createWriteStream } = require('node:fs');
const { once } = require('node:events');
const { mkdir, rename, rm } = require('node:fs/promises');
const path = require('node:path');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const github = 'https://github.com';
const assetOrigins = new Set(['https://release-assets.githubusercontent.com', 'https://objects.githubusercontent.com']);
const manifestName = 'windows-x64.json';
const manifestLimit = 16 * 1024;
const installerLimit = 2 ** 31 - 1;
const versionPattern = '(0|[1-9]\\d{0,8})\\.(0|[1-9]\\d{0,8})\\.(0|[1-9]\\d{0,8})';
const versionRegex = new RegExp('^' + versionPattern + '$');
const zh = {
  check: '检查更新失败，请稍后重试。',
  download: '下载更新失败，请检查网络后重试。',
  integrity: '更新文件完整性验证失败，请重新下载。',
  install: '无法启动安装程序，请重试。',
  unsaved: '工程有未保存的更改，请保存后重试更新。',
};

async function quitForUpdate(app, window) {
  const lifetime = new AbortController();
  const options = { signal: lifetime.signal };
  try {
    const closing = Promise.race([
      once(window, 'closed', options),
      once(window.webContents, 'will-prevent-unload', options).then(() => {
        throw Object.assign(new Error(zh.unsaved), { code: 'UPDATE_UNSAVED_CHANGES' });
      }),
    ]);
    app.quit();
    await closing;
  } finally {
    lifetime.abort();
  }
}

function configuration(repository, publicKey, currentVersion) {
  if (typeof repository !== 'string' || !/^[a-z\d][a-z\d-]*\/[a-z\d._-]+$/i.test(repository) ||
      repository.endsWith('/.') || repository.endsWith('/..') ||
      typeof currentVersion !== 'string' || !versionRegex.test(currentVersion)) return;
  try {
    const key = createPublicKey(publicKey);
    if (key.asymmetricKeyType === 'ed25519') return { releasePath: '/' + repository + '/releases', key };
  } catch { /* Only a configured release signing key enables the updater. */ }
}

async function getReleaseFile(fetch, releasePath, file, version, signal) {
  const taggedPath = releasePath + '/download/v';
  const versionedPath = version ? taggedPath + version + '/' + file : null;
  let url = new URL(versionedPath || releasePath + '/latest/download/' + file, github);
  for (let i = 0; i < 5; i++) {
    const response = await fetch(url, { redirect: 'manual', cache: 'no-store', signal });
    if (response.ok && response.body) return response.body;
    await response.body?.cancel();
    if (![301, 302, 303, 307, 308].includes(response.status)) throw new Error('Release asset unavailable');
    const location = response.headers.get('location');
    if (!location) throw new Error('Release asset redirect missing');
    const next = new URL(location, url);
    const isAsset = assetOrigins.has(next.origin);
    const segments = next.pathname.slice(taggedPath.length).split('/');
    const isSameReleaseFile = next.origin === github && next.pathname.startsWith(taggedPath) &&
      segments.length === 2 && versionRegex.test(segments[0]) && segments[1] === file &&
      (!versionedPath || next.pathname === versionedPath);
    if (next.username || next.password || (!isAsset && !isSameReleaseFile)) throw new Error('Unexpected release asset redirect');
    url = next;
  }
  throw new Error('Too many release asset redirects');
}

function base64(value) {
  if (typeof value !== 'string') throw new Error('Invalid update signature envelope');
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value) throw new Error('Invalid update signature envelope');
  return bytes;
}

async function signedRelease(body, key) {
  let size = 0;
  const parts = [];
  for await (const chunk of body) {
    size += chunk.length;
    if (size > manifestLimit) throw new Error('Update manifest too large');
    parts.push(chunk);
  }
  const envelope = JSON.parse(Buffer.concat(parts).toString('utf8'));
  const payload = base64(envelope?.payload);
  const signature = base64(envelope?.signature);
  if (signature.length !== 64 || !verify(null, payload, key, signature)) throw new Error('Invalid update signature');
  const info = JSON.parse(payload.toString('utf8'));
  if (typeof info?.version !== 'string' || !versionRegex.test(info.version) ||
      typeof info.sha256 !== 'string' || !/^[\da-f]{64}$/.test(info.sha256) ||
      !Number.isSafeInteger(info.size) || info.size <= 0 || info.size > installerLimit) {
    throw new Error('Invalid update manifest');
  }
  return info;
}

function newerVersion(candidate, current) {
  const components = candidate.split('.').map(Number);
  const installed = current.split('.').map(Number);
  const changed = components.findIndex((number, i) => number !== installed[i]);
  return changed !== -1 && components[changed] > installed[changed];
}

function createUpdates({ currentVersion, repository, publicKey, downloadDirectory, install, publish, fetch = globalThis.fetch }) {
  const config = configuration(repository, publicKey, currentVersion);
  let snapshot = { phase: config ? 'idle' : 'disabled' };
  let release;
  let controller;
  let closed = false;
  function update(next) {
    if (closed) return;
    snapshot = next;
    publish(next);
  }

  async function check() {
    if (!config || closed || controller || snapshot.phase === 'installing') return;
    controller = new AbortController();
    release = undefined;
    update({ phase: 'checking' });
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
      const body = await getReleaseFile(fetch, config.releasePath, manifestName, null, signal);
      const candidate = await signedRelease(body, config.key);
      if (newerVersion(candidate.version, currentVersion)) {
        release = candidate;
        update({ phase: 'available', version: candidate.version });
      } else {
        update({ phase: 'idle' });
      }
    } catch {
      update({ phase: 'error', error: zh.check });
    } finally {
      controller = undefined;
    }
  }

  async function downloadAndInstall() {
    if (!config || !release || closed || controller || snapshot.phase === 'installing') return;
    const { version, sha256, size } = release;
    const partial = path.join(downloadDirectory, 'GameSparker-update.download');
    const target = path.join(downloadDirectory, 'GameSparker-update.exe');
    controller = new AbortController();
    update({ phase: 'downloading', version, progress: 0 });
    let error = zh.download;
    try {
      await mkdir(downloadDirectory, { recursive: true });
      await rm(partial, { force: true });
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30 * 60_000)]);
      const body = await getReleaseFile(fetch, config.releasePath, 'GameSparker-Setup-' + version + '.exe', version, signal);
      const hash = createHash('sha256');
      let downloaded = 0;
      let progress = 0;
      const meter = new Transform({
        transform(chunk, _encoding, done) {
          downloaded += chunk.length;
          if (downloaded > size) {
            error = zh.integrity;
            done(new Error('Installer exceeds the signed size'));
            return;
          }
          hash.update(chunk);
          const percent = Math.floor(downloaded * 100 / size);
          if (percent > progress) {
            progress = percent;
            update({ phase: 'downloading', version, progress });
          }
          done(null, chunk);
        },
      });
      await pipeline(Readable.fromWeb(body), meter, createWriteStream(partial, { flags: 'wx' }), { signal });
      error = zh.integrity;
      if (downloaded !== size || hash.digest('hex') !== sha256) throw new Error('Installer failed verification');
      signal.throwIfAborted();
      await rename(partial, target);
      signal.throwIfAborted();
      error = zh.install;
      update({ phase: 'installing', version });
      await install(target);
    } catch (cause) {
      update({ phase: 'error', version, error: cause?.code === 'UPDATE_UNSAVED_CHANGES' ? zh.unsaved : error });
    } finally {
      await rm(partial, { force: true }).catch(() => {});
      controller = undefined;
    }
  }

  return {
    state: () => snapshot,
    check,
    install: downloadAndInstall,
    close() {
      closed = true;
      controller?.abort();
    },
  };
}

function registerUpdates({ ipcMain, window, fromWorkspace, ...options }) {
  const updates = createUpdates({
    ...options,
    publish: state => {
      if (!window.isDestroyed()) window.webContents.send('desktop:update-state', state);
    },
  });
  const methods = ['state', 'check', 'install'];
  for (const method of methods) {
    ipcMain.handle('desktop:update:' + method, event => {
      if (!fromWorkspace(event)) throw new Error('工作区来源无效。');
      return updates[method]();
    });
  }
  window.once('closed', () => {
    updates.close();
    for (const method of methods) ipcMain.removeHandler('desktop:update:' + method);
  });
  return updates;
}

module.exports = { createUpdates, quitForUpdate, registerUpdates };
