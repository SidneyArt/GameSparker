const { spawn } = require('node:child_process');
const { createHash, createPublicKey, verify } = require('node:crypto');
const { createWriteStream } = require('node:fs');
const { once } = require('node:events');
const { mkdir, rename, rm } = require('node:fs/promises');
const path = require('node:path');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const jsonAccept = 'application/vnd.github+json';
const assetAccept = 'application/octet-stream';
const inheritedCredentials = new Set(['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'GH_DEBUG']);
const manifestName = 'windows-x64.json';
const manifestLimit = 16 * 1024;
const releaseLimit = 2 * 1024 * 1024;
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
    if (key.asymmetricKeyType === 'ed25519') return { releasePath: 'repos/' + repository + '/releases', key };
  } catch { /* Only a configured release signing key enables the updater. */ }
}

async function* githubResponse(endpoint, accept, signal) {
  signal.throwIfAborted();
  // Use GitHub CLI's account for this OS user and keep the credential inside the CLI.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !inheritedCredentials.has(key.toUpperCase())));
  env.GH_PROMPT_DISABLED = '1';
  env.GH_NO_UPDATE_NOTIFIER = '1';
  const child = spawn('gh', ['api', '--hostname', 'github.com', '--method', 'GET', '-H', 'Accept: ' + accept, endpoint], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], signal, env,
  });
  let failure;
  let stderr = '';
  child.on('error', error => { failure = error; });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', text => { stderr = (stderr + text).slice(-4096); });
  const exited = new Promise(resolve => child.once('close', resolve));
  try {
    yield* child.stdout;
    const code = await exited;
    if (failure) throw failure;
    if (code !== 0) {
      const quiet = code === 4 || /\(HTTP (401|403|404)\)|\bgh auth login\b/.test(stderr);
      throw Object.assign(new Error('GitHub release request failed'), { code: quiet ? 'GH_NO_ACCESS' : 'GH_REQUEST_FAILED' });
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
}

async function readJson(body, limit) {
  let size = 0;
  const parts = [];
  for await (const chunk of body) {
    size += chunk.length;
    if (size > limit) throw new Error('GitHub release response too large');
    parts.push(chunk);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}

function releaseAsset(assets, name) {
  const matches = assets.filter(asset => asset?.name === name);
  const asset = matches[0];
  if (matches.length !== 1 || asset.state !== 'uploaded' || !Number.isSafeInteger(asset.id) || asset.id <= 0) {
    throw new Error('GitHub release asset missing or invalid');
  }
  return asset;
}

function base64(value) {
  if (typeof value !== 'string') throw new Error('Invalid update signature envelope');
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value) throw new Error('Invalid update signature envelope');
  return bytes;
}

async function signedRelease(body, key) {
  const envelope = await readJson(body, manifestLimit);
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

function createUpdates({ currentVersion, repository, publicKey, downloadDirectory, install, publish, request = githubResponse }) {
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
      const latest = await readJson(request(config.releasePath + '/latest', jsonAccept, signal), releaseLimit);
      const version = typeof latest?.tag_name === 'string' && latest.tag_name.startsWith('v') && latest.tag_name.slice(1);
      if (!version || !versionRegex.test(version) || latest.draft !== false || latest.prerelease !== false ||
          !Array.isArray(latest.assets)) throw new Error('Invalid GitHub release');
      if (!newerVersion(version, currentVersion)) {
        update({ phase: 'idle' });
        return;
      }
      const manifest = releaseAsset(latest.assets, manifestName);
      const body = request(config.releasePath + '/assets/' + manifest.id, assetAccept, signal);
      const candidate = await signedRelease(body, config.key);
      const installer = releaseAsset(latest.assets, 'GameSparker-Setup-' + version + '.exe');
      if (candidate.version !== version || installer.size !== candidate.size) throw new Error('Signed update does not match its release');
      release = { ...candidate, installerId: installer.id };
      update({ phase: 'available', version });
    } catch (error) {
      update(error?.code === 'GH_NO_ACCESS' || error?.code === 'ENOENT'
        ? { phase: 'idle' } : { phase: 'error', error: zh.check });
    } finally {
      controller = undefined;
    }
  }

  async function downloadAndInstall() {
    if (!config || !release || closed || controller || snapshot.phase === 'installing') return;
    const { version, sha256, size, installerId } = release;
    const partial = path.join(downloadDirectory, 'GameSparker-update.download');
    const target = path.join(downloadDirectory, 'GameSparker-update.exe');
    controller = new AbortController();
    update({ phase: 'downloading', version, progress: 0 });
    let error = zh.download;
    try {
      await mkdir(downloadDirectory, { recursive: true });
      await rm(partial, { force: true });
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30 * 60_000)]);
      const body = request(config.releasePath + '/assets/' + installerId, assetAccept, signal);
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
      await pipeline(body, meter, createWriteStream(partial, { flags: 'wx' }), { signal });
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
