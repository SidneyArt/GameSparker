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
const githubApiBase = 'https://api.github.com/';
const inheritedCredentials = new Set(['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'GH_DEBUG']);
const manifestName = 'windows-x64.json';
const manifestLimit = 16 * 1024;
const releaseLimit = 2 * 1024 * 1024;
const installerLimit = 2 ** 31 - 1;
const versionPattern = '(0|[1-9]\\d{0,8})\\.(0|[1-9]\\d{0,8})\\.(0|[1-9]\\d{0,8})';
const versionRegex = new RegExp('^' + versionPattern + '$');
const zh = {
  check: '检查更新失败，请稍后重试。',
  unavailable: '暂时无法读取 GitHub 发布信息。可以重试，或在浏览器中查看版本。',
  missingCli: '找不到 GitHub CLI。请安装 GitHub CLI，或在浏览器中下载更新。',
  login: 'GitHub CLI 未登录或登录已失效。请运行 gh auth login。',
  access: '当前 GitHub CLI 账号无法读取 Game Sparker 的发布信息。请检查 GitHub 访问权限。',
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
    const releaseBase = 'https://github.com/' + repository + '/releases';
    if (key.asymmetricKeyType === 'ed25519') return {
      releasePath: 'repos/' + repository + '/releases', releaseBase, releasePage: releaseBase + '/latest', key,
    };
  } catch { /* Only a configured release signing key enables the updater. */ }
}

function releaseUnavailable(cause) {
  return Object.assign(new Error('GitHub release request failed', { cause }), { code: 'GH_RELEASE_UNAVAILABLE' });
}

async function* githubResponse(fetchRelease, endpoint, accept, signal) {
  signal.throwIfAborted();
  const publicAsset = endpoint.startsWith('https://github.com/');
  const headers = { Accept: accept, 'User-Agent': 'GameSparker' };
  if (!publicAsset) headers['X-GitHub-Api-Version'] = '2022-11-28';
  let response;
  try {
    response = await fetchRelease(publicAsset ? endpoint : githubApiBase + endpoint, {
      method: 'GET', headers, credentials: 'omit', cache: 'no-store', redirect: 'follow', signal,
    });
    if (response.ok && response.body) {
      for await (const chunk of response.body) yield Buffer.from(chunk);
      return;
    }
  } catch (cause) {
    signal.throwIfAborted();
    throw releaseUnavailable(cause);
  }
  await response.body?.cancel?.().catch(() => {});
  if (publicAsset || response.status !== 401 && response.status !== 404) throw releaseUnavailable();
  // Fall back to GitHub CLI only when the repository is private and requires local credentials.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !inheritedCredentials.has(key.toUpperCase())));
  env.GH_PROMPT_DISABLED = '1';
  env.GH_NO_UPDATE_NOTIFIER = '1';
  const args = ['api', '--hostname', 'github.com', '--method', 'GET', '-H', 'Accept: ' + accept, endpoint];
  const options = { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], signal, env };
  const executables = ['gh'];
  const installedRoot = process.env.ProgramFiles;
  // Explorer can continue using an old PATH after the GitHub CLI MSI has installed.
  if (process.platform === 'win32' && installedRoot && path.isAbsolute(installedRoot)) {
    executables.push(path.join(installedRoot, 'GitHub CLI', 'gh.exe'));
  }
  for (const executable of executables) {
    signal.throwIfAborted();
    try {
      yield* githubCommand(executable, args, options);
      return;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  throw Object.assign(new Error('GitHub CLI executable not found'), { code: 'GH_CLI_MISSING' });
}

async function* githubCommand(executable, args, options) {
  const child = spawn(executable, args, options);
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
      const status = /\(HTTP ([0-9]{3})\)/.exec(stderr)?.[1];
      const login = code === 4 || status === '401' || /\bgh auth login\b/.test(stderr);
      // GitHub may return 404 for a private resource the active account cannot read.
      const access = status === '404' || status === '403' && !/\brate limit\b/i.test(stderr);
      throw Object.assign(new Error('GitHub release request failed'), {
        code: login ? 'GH_AUTH_REQUIRED' : access ? 'GH_REPOSITORY_ACCESS' : 'GH_REQUEST_FAILED',
      });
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

function releaseNotes(body, version) {
  if (typeof body !== 'string') return;
  const title = 'Game Sparker ' + version + ' for Windows x64.';
  const notes = body.split(/\r?\n/).filter(line => {
    const text = line.trim();
    return text !== title && !/^Source-Commit:\s*[\da-f]{40}$/i.test(text);
  }).join('\n').trim();
  return notes.slice(0, 12_000) || undefined;
}

function blockedReason(error) {
  switch (error?.code) {
    case 'GH_CLI_MISSING': return zh.missingCli;
    case 'GH_AUTH_REQUIRED': return zh.login;
    case 'GH_REPOSITORY_ACCESS': return zh.access;
  }
}

async function latestRelease(config, currentVersion, request, signal) {
  // Reserve part of the check for the public download route when the REST API stalls.
  const apiSignal = AbortSignal.any([signal, AbortSignal.timeout(8_000)]);
  try {
    const latest = await readJson(request(config.releasePath + '/latest', jsonAccept, apiSignal), releaseLimit);
    const version = typeof latest?.tag_name === 'string' && latest.tag_name.startsWith('v') && latest.tag_name.slice(1);
    if (!version || !versionRegex.test(version) || latest.draft !== false || latest.prerelease !== false ||
        !Array.isArray(latest.assets)) throw new Error('Invalid GitHub release');
    const notes = releaseNotes(latest.body, version);
    if (!newerVersion(version, currentVersion)) return { version, notes };
    const manifest = releaseAsset(latest.assets, manifestName);
    const body = request(config.releasePath + '/assets/' + manifest.id, assetAccept, apiSignal);
    const candidate = await signedRelease(body, config.key);
    const installer = releaseAsset(latest.assets, 'GameSparker-Setup-' + version + '.exe');
    if (candidate.version !== version || installer.size !== candidate.size) throw new Error('Signed update does not match its release');
    return { ...candidate, notes, installerPath: config.releasePath + '/assets/' + installer.id };
  } catch (cause) {
    signal.throwIfAborted();
    if (!apiSignal.aborted && cause?.code !== 'GH_RELEASE_UNAVAILABLE') throw cause;
  }
  const body = request(config.releasePage + '/download/' + manifestName, assetAccept, signal);
  const candidate = await signedRelease(body, config.key);
  return { ...candidate, installerPath: config.releaseBase + '/download/v' + candidate.version + '/GameSparker-Setup-' + candidate.version + '.exe' };
}

function createUpdates({ currentVersion, repository, publicKey, downloadDirectory, install, openExternal, publish,
  fetchRelease = globalThis.fetch, request = (endpoint, accept, signal) => githubResponse(fetchRelease, endpoint, accept, signal),
}) {
  const config = configuration(repository, publicKey, currentVersion);
  let snapshot = { phase: config ? 'idle' : 'disabled' };
  let release;
  let controller;
  let closed = false;
  function update(next) {
    if (closed) return;
    snapshot = next.version && next.version === release?.version && release.notes ? { ...next, notes: release.notes } : next;
    publish(snapshot);
  }

  async function check({ background = false } = {}) {
    if (!config || closed || controller || snapshot.phase === 'installing') return snapshot;
    controller = new AbortController();
    release = undefined;
    update({ phase: 'checking' });
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
      const candidate = await latestRelease(config, currentVersion, request, signal);
      signal.throwIfAborted();
      const { version, notes } = candidate;
      if (!newerVersion(version, currentVersion)) {
        update({ phase: 'idle', checked: true, ...(version === currentVersion && notes && { version, notes }) });
        return snapshot;
      }
      release = candidate;
      update({ phase: 'available', version });
    } catch (error) {
      const reason = blockedReason(error);
      const unavailable = error?.code === 'GH_RELEASE_UNAVAILABLE' || error?.name === 'TimeoutError';
      update({ phase: reason ? 'blocked' : background ? 'idle' : 'error', error: reason ?? (unavailable ? zh.unavailable : zh.check) });
    } finally {
      controller = undefined;
    }
    return snapshot;
  }

  async function downloadAndInstall() {
    if (!config || !release || closed || controller || snapshot.phase === 'installing') return;
    const { version, sha256, size, installerPath } = release;
    const partial = path.join(downloadDirectory, 'GameSparker-update.download');
    const target = path.join(downloadDirectory, 'GameSparker-update.exe');
    controller = new AbortController();
    update({ phase: 'downloading', version, progress: 0 });
    let error = zh.download;
    try {
      await mkdir(downloadDirectory, { recursive: true });
      await rm(partial, { force: true });
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30 * 60_000)]);
      const body = request(installerPath, assetAccept, signal);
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
      const reason = blockedReason(cause);
      if (reason) {
        release = undefined;
        update({ phase: 'blocked', error: reason });
      } else {
        update({ phase: 'error', version, error: cause?.code === 'UPDATE_UNSAVED_CHANGES' ? zh.unsaved : error });
      }
    } finally {
      await rm(partial, { force: true }).catch(() => {});
      controller = undefined;
    }
  }

  return {
    state: () => snapshot,
    check,
    install: downloadAndInstall,
    async openReleases() {
      if (config && !closed) await openExternal?.(config.releasePage);
    },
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
  const methods = ['state', 'check', 'install', 'openReleases'];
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
