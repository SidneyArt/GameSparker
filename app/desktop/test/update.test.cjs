const assert = require('node:assert/strict');
const { createHash, generateKeyPairSync, sign } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { mkdtemp, readFile, readdir, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createUpdates, quitForUpdate, registerUpdates } = require('../update.cjs');

test('an unsaved workspace can cancel an update and open a new quit attempt', async () => {
  const window = new EventEmitter();
  window.webContents = new EventEmitter();
  const app = { quit() { window.webContents.emit('will-prevent-unload'); } };
  await assert.rejects(quitForUpdate(app, window), { code: 'UPDATE_UNSAVED_CHANGES' });
  assert.equal(window.listenerCount('closed'), 0);
  await quitForUpdate({ quit() { window.emit('closed'); } }, window);
  assert.equal(window.webContents.listenerCount('will-prevent-unload'), 0);
});

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const pinnedKey = publicKey.export({ type: 'spki', format: 'pem' });
const repository = 'SidneyArt/GameSparker';
const releases = 'repos/' + repository + '/releases';
const latest = releases + '/latest';
const manifestAsset = releases + '/assets/12';
const installerAsset = releases + '/assets/23';
const version = '1.2.10';
const installer = Buffer.from('a signed fixture for a GameSparker installer');

function envelope(info, key = privateKey) {
  const payload = Buffer.from(JSON.stringify(info));
  return { payload: payload.toString('base64'), signature: sign(null, payload, key).toString('base64') };
}

const release = { version, size: installer.length, sha256: createHash('sha256').update(installer).digest('hex') };
const fixtureManifest = () => Response.json(envelope(release));
const assets = [
  { name: 'windows-x64.json', id: 12, state: 'uploaded' },
  { name: 'GameSparker-Setup-' + version + '.exe', id: 23, state: 'uploaded', size: installer.length },
];
const fixtureRelease = (overrides = {}) => Response.json({
  tag_name: 'v' + version, prerelease: false, draft: false, assets, ...overrides,
});

async function fixture(t, { response, fetchRelease, ...overrides } = {}) {
  const downloadDirectory = await mkdtemp(path.join(tmpdir(), 'gamesparker-update-test-'));
  const states = [];
  const installs = [];
  const requests = [];
  const updates = createUpdates({
    currentVersion: '1.2.9', repository, publicKey: pinnedKey, downloadDirectory,
    install: async file => { installs.push(await readFile(file)); },
    publish: state => states.push(state),
    ...overrides,
    ...(fetchRelease ? { fetchRelease } : { request: (endpoint, accept, signal) => {
      requests.push([endpoint, accept]);
      assert.equal(signal.aborted, false);
      const result = response?.(endpoint) ?? (endpoint === latest ? fixtureRelease()
        : endpoint === manifestAsset ? fixtureManifest() : new Response(installer));
      return result.body;
    } }),
  });
  t.after(async () => {
    updates.close();
    await rm(downloadDirectory, { recursive: true, force: true });
  });
  return { updates, states, installs, requests, downloadDirectory };
}

test('checks and downloads the exact signed newer release through the private repository API', async t => {
  const { updates, states, installs, requests } = await fixture(t);
  assert.deepEqual(updates.state(), { phase: 'idle' });
  assert.deepEqual(await updates.check(), { phase: 'available', version });
  assert.deepEqual(updates.state(), { phase: 'available', version });
  assert.equal(installs.length, 0);
  await Promise.all([updates.install(), updates.install(), updates.check()]);
  assert.deepEqual(requests, [
    [latest, 'application/vnd.github+json'],
    [manifestAsset, 'application/octet-stream'],
    [installerAsset, 'application/octet-stream'],
  ]);
  assert.deepEqual(installs, [installer]);
  assert.ok(states.some(state => state.phase === 'downloading' && state.progress === 100));
  assert.deepEqual(updates.state(), { phase: 'installing', version });
});

test('older versions and missing release signing configuration never offer installation', async t => {
  const current = await fixture(t, { currentVersion: '1.10.0' });
  assert.deepEqual(await current.updates.check(), { phase: 'idle', checked: true });
  assert.deepEqual(current.updates.state(), { phase: 'idle', checked: true });
  await current.updates.install();
  assert.deepEqual(current.requests.map(([endpoint]) => endpoint), [latest]);

  const disabled = await fixture(t, { publicKey: undefined });
  assert.deepEqual(await disabled.updates.check(), { phase: 'disabled' });
  assert.equal(disabled.updates.state().phase, 'disabled');
  assert.deepEqual(disabled.requests, []);
});

test('notes for the verified update remain available while downloading and installing', async t => {
  const notes = '- Fixed the blank asset preview.\n- Refreshes the selected host model list.';
  const metadata = 'Source-Commit: ' + 'a'.repeat(40);
  const title = 'Game Sparker ' + version + ' for Windows x64.';
  const { updates, states } = await fixture(t, {
    response: endpoint => endpoint === latest ? fixtureRelease({
      body: [title, notes.replaceAll('\n', '\r\n'), metadata].join('\r\n\r\n'),
    }) : undefined,
  });
  assert.deepEqual(await updates.check(), { phase: 'available', version, notes });
  await updates.install();
  assert.ok(states.filter(state => state.version === version).every(state => state.notes === notes));
  assert.deepEqual(updates.state(), { phase: 'installing', version, notes });

  const legacy = await fixture(t, {
    response: endpoint => endpoint === latest ? fixtureRelease({ body: title + '\n' + metadata }) : undefined,
  });
  assert.deepEqual(await legacy.updates.check(), { phase: 'available', version });

  const installed = await fixture(t, {
    currentVersion: version,
    response: endpoint => endpoint === latest ? fixtureRelease({ body: notes }) : undefined,
  });
  assert.deepEqual(await installed.updates.check(), { phase: 'idle', checked: true, version, notes });
  await installed.updates.install();
  assert.deepEqual(installed.requests.map(([endpoint]) => endpoint), [latest]);
});

test('reports missing GitHub CLI, login, and repository authorization separately and allows retry', async t => {
  for (const [code, reason] of [
    ['GH_CLI_MISSING', /找不到 GitHub CLI/],
    ['GH_AUTH_REQUIRED', /gh auth login/],
    ['GH_REPOSITORY_ACCESS', /发布信息/],
  ]) {
    let blocked = true;
    const { updates, states, installs, requests } = await fixture(t, {
      response: () => {
        if (blocked) throw Object.assign(new Error('A diagnostic that must never reach the interface'), { code });
      },
    });
    const result = await updates.check();
    await updates.install();
    assert.equal(result.phase, 'blocked');
    assert.match(result.error, reason);
    assert.deepEqual(states, [{ phase: 'checking' }, result]);
    assert.deepEqual(requests.map(([endpoint]) => endpoint), [latest]);
    assert.deepEqual(installs, []);
    blocked = false;
    assert.deepEqual(await updates.check(), { phase: 'available', version });
  }
});

test('temporary GitHub request failures stay retryable', async t => {
  const { updates } = await fixture(t, {
    response: () => { throw Object.assign(new Error('Sensitive network information'), { code: 'GH_REQUEST_FAILED' }); },
  });
  assert.deepEqual(await updates.check(), { phase: 'error', error: '检查更新失败，请稍后重试。' });
});

test('an expired login during download requires checking again after login', async t => {
  const { updates, installs, requests, downloadDirectory } = await fixture(t, {
    response: endpoint => {
      if (endpoint === installerAsset) throw Object.assign(new Error('Credentials expired'), { code: 'GH_AUTH_REQUIRED' });
    },
  });
  await updates.check();
  await updates.install();
  assert.equal(updates.state().phase, 'blocked');
  assert.match(updates.state().error, /gh auth login/);
  await updates.install();
  assert.deepEqual(installs, []);
  assert.deepEqual(await readdir(downloadDirectory), []);
  assert.deepEqual(requests.map(([endpoint]) => endpoint), [latest, manifestAsset, installerAsset]);
});

test('the release page IPC only opens the configured URL from the workspace', async () => {
  const handlers = new Map();
  const ipcMain = { handle: (name, callback) => handlers.set(name, callback), removeHandler: name => handlers.delete(name) };
  const window = new EventEmitter();
  const opened = [];
  const workspace = {};
  registerUpdates({
    ipcMain, window, fromWorkspace: event => event === workspace,
    currentVersion: '1.2.9', repository, publicKey: pinnedKey, openExternal: url => opened.push(url),
  });
  const open = handlers.get('desktop:update:openReleases');
  await assert.rejects(async () => open({}, 'https://example.com'), /工作区来源无效/);
  await open(workspace, 'https://example.com');
  assert.deepEqual(opened, ['https://github.com/SidneyArt/GameSparker/releases/latest']);
  window.emit('closed');
  assert.equal(handlers.size, 0);
});

test('rejects forged or mismatched manifests, drafts and invalid asset IDs before offering updates', async t => {
  const { privateKey: unrelatedKey } = generateKeyPairSync('ed25519');
  const badMetadata = [
    () => fixtureRelease({ draft: true }),
    () => fixtureRelease({ prerelease: true }),
    () => fixtureRelease({ assets: [{ ...assets[0], id: '../other' }, assets[1]] }),
    () => fixtureRelease({ assets: [assets[0], assets[0], assets[1]] }),
  ];
  const badManifests = [
    () => Response.json(envelope(release, unrelatedKey)),
    () => Response.json(envelope({ ...release, size: 2 ** 31 })),
    () => Response.json(envelope({ ...release, size: 1 })),
    () => Response.json(envelope({ ...release, version: '1.3.0' })),
    () => new Response(Buffer.alloc(16 * 1024 + 1)),
  ];
  for (const response of [...badMetadata, ...badManifests.map(bad => endpoint => endpoint === latest ? fixtureRelease() : bad())]) {
    const { updates, installs, requests } = await fixture(t, { response });
    await updates.check();
    assert.equal(updates.state().phase, 'error');
    assert.equal(updates.state().version, undefined);
    await updates.install();
    assert.ok(requests.every(([endpoint]) => [latest, manifestAsset].includes(endpoint)));
    assert.deepEqual(installs, []);
  }
});

test('refuses incorrect installer size or hash and cleans partial files before retry', async t => {
  const sameSizeButWrong = Buffer.alloc(installer.length);
  const downloads = [Buffer.concat([installer, Buffer.from('extra')]), sameSizeButWrong, installer];
  const { updates, states, installs, downloadDirectory } = await fixture(t, {
    response: endpoint => endpoint === installerAsset ? new Response(downloads.shift()) : undefined,
  });
  await updates.check();
  for (let i = 0; i < 2; i++) {
    await updates.install();
    assert.match(updates.state().error, /完整性/);
    assert.deepEqual(await readdir(downloadDirectory), []);
    assert.equal(installs.length, 0);
  }
  await updates.install();
  assert.equal(states.at(-1).phase, 'installing');
  assert.deepEqual(installs, [installer]);
  assert.deepEqual(await readdir(downloadDirectory), ['GameSparker-update.exe']);
});

test('fetches public GitHub releases directly over HTTPS without requiring gh CLI', async t => {
  const seen = [];
  const fetchRelease = async (url, init) => {
    seen.push([String(url), init?.headers?.Accept]);
    if (String(url).endsWith('/releases/latest')) return fixtureRelease();
    if (String(url).endsWith('/releases/assets/12')) return fixtureManifest();
    if (String(url).endsWith('/releases/assets/23')) return new Response(installer);
    return new Response(null, { status: 404 });
  };
  const { updates, installs } = await fixture(t, { fetchRelease });
  assert.deepEqual(await updates.check(), { phase: 'available', version });
  await updates.install();
  assert.deepEqual(seen, [
    ['https://api.github.com/' + latest, 'application/vnd.github+json'],
    ['https://api.github.com/' + manifestAsset, 'application/octet-stream'],
    ['https://api.github.com/' + installerAsset, 'application/octet-stream'],
  ]);
  assert.deepEqual(installs, [installer]);
});

const publicReleases = 'https://github.com/' + repository + '/releases';
const publicManifest = publicReleases + '/latest/download/windows-x64.json';
const publicInstaller = publicReleases + '/download/v' + version + '/GameSparker-Setup-' + version + '.exe';

test('a rate-limited API falls back to checking and downloading verified public release assets', async t => {
  const urls = [];
  const fetchRelease = async (url, init) => {
    urls.push(url);
    assert.equal(init.credentials, 'omit');
    if (url === publicManifest) return fixtureManifest();
    if (url === publicInstaller) return new Response(installer);
    return new Response(null, { status: 403, headers: { 'x-ratelimit-remaining': '0' } });
  };
  const { updates, installs } = await fixture(t, { fetchRelease });
  assert.deepEqual(await updates.check(), { phase: 'available', version });
  await updates.install();
  assert.deepEqual(installs, [installer]);
  const installed = await fixture(t, { fetchRelease, currentVersion: version });
  assert.deepEqual(await installed.updates.check({ background: true }), { phase: 'idle', checked: true });
  assert.deepEqual(urls, ['https://api.github.com/' + latest, publicManifest, publicInstaller, 'https://api.github.com/' + latest, publicManifest]);
});

test('a failed API connection uses the signed fallback and rejects an untrusted manifest', async t => {
  const { privateKey: otherKey } = generateKeyPairSync('ed25519');
  const urls = [];
  const { updates, installs } = await fixture(t, {
    fetchRelease: async url => {
      urls.push(url);
      if (url === publicManifest) return Response.json(envelope(release, otherKey));
      throw new TypeError('Private network details');
    },
  });
  assert.deepEqual(await updates.check(), { phase: 'error', error: '检查更新失败，请稍后重试。' });
  await updates.install();
  assert.deepEqual(installs, []);
  assert.deepEqual(urls, ['https://api.github.com/' + latest, publicManifest]);
});

test('startup leaves an unavailable check in settings and a manual retry can still find updates', async t => {
  let offline = true;
  const { updates, states } = await fixture(t, {
    fetchRelease: async url => {
      if (offline) throw new TypeError('Private network details');
      return url.endsWith('/latest') ? fixtureRelease() : fixtureManifest();
    },
  });
  const expectedMessage = /暂时无法读取 GitHub 发布信息/;
  const startup = await updates.check({ background: true });
  assert.equal(startup.phase, 'idle');
  assert.match(startup.error, expectedMessage);
  assert.equal(startup.checked, undefined);
  assert.deepEqual(states, [{ phase: 'checking' }, startup]);
  const manual = await updates.check();
  assert.equal(manual.phase, 'error');
  assert.match(manual.error, expectedMessage);
  offline = false;
  assert.deepEqual(await updates.check(), { phase: 'available', version });
});
