const assert = require('node:assert/strict');
const { createHash, generateKeyPairSync, sign } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { mkdtemp, readFile, readdir, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createUpdates, quitForUpdate } = require('../update.cjs');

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

async function fixture(t, { response, ...overrides } = {}) {
  const downloadDirectory = await mkdtemp(path.join(tmpdir(), 'gamesparker-update-test-'));
  const states = [];
  const installs = [];
  const requests = [];
  const updates = createUpdates({
    currentVersion: '1.2.9', repository, publicKey: pinnedKey, downloadDirectory,
    install: async file => { installs.push(await readFile(file)); },
    publish: state => states.push(state),
    ...overrides,
    request: (endpoint, accept, signal) => {
      requests.push([endpoint, accept]);
      assert.equal(signal.aborted, false);
      const result = response?.(endpoint) ?? (endpoint === latest ? fixtureRelease()
        : endpoint === manifestAsset ? fixtureManifest() : new Response(installer));
      return result.body;
    },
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
  await updates.check();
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
  await current.updates.check();
  assert.deepEqual(current.updates.state(), { phase: 'idle' });
  await current.updates.install();
  assert.deepEqual(current.requests.map(([endpoint]) => endpoint), [latest]);

  const disabled = await fixture(t, { publicKey: undefined });
  await disabled.updates.check();
  assert.equal(disabled.updates.state().phase, 'disabled');
  assert.deepEqual(disabled.requests, []);
});

test('stays quiet when the GitHub CLI, credentials or private release are unavailable', async t => {
  for (const code of ['ENOENT', 'GH_NO_ACCESS']) {
    const { updates, states, installs, requests } = await fixture(t, {
      response: () => { throw Object.assign(new Error('A diagnostic that must never reach the interface'), { code }); },
    });
    await updates.check();
    await updates.install();
    assert.deepEqual(states, [{ phase: 'checking' }, { phase: 'idle' }]);
    assert.deepEqual(requests.map(([endpoint]) => endpoint), [latest]);
    assert.deepEqual(installs, []);
  }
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
