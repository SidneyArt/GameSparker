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
const repository = 'SidneyArt/GameSparker-Releases';
const releases = 'https://github.com/' + repository + '/releases';
const latest = releases + '/latest/download/windows-x64.json';
const version = '1.2.10';
const tagged = releases + '/download/v' + version;
const installer = Buffer.from('a signed fixture for a GameSparker installer');

function envelope(info, key = privateKey) {
  const payload = Buffer.from(JSON.stringify(info));
  return { payload: payload.toString('base64'), signature: sign(null, payload, key).toString('base64') };
}

const release = { version, size: installer.length, sha256: createHash('sha256').update(installer).digest('hex') };
const fixtureManifest = () => Response.json(envelope(release));

async function fixture(t, overrides) {
  const downloadDirectory = await mkdtemp(path.join(tmpdir(), 'gamesparker-update-test-'));
  const states = [];
  const installs = [];
  const requests = [];
  const updates = createUpdates({
    currentVersion: '1.2.9', repository, publicKey: pinnedKey, downloadDirectory,
    install: async file => { installs.push(await readFile(file)); },
    publish: state => states.push(state),
    ...overrides,
    fetch: async (url, init) => {
      assert.equal(init.redirect, 'manual');
      requests.push(url.href);
      return overrides.fetch(url.href);
    },
  });
  t.after(async () => {
    updates.close();
    await rm(downloadDirectory, { recursive: true, force: true });
  });
  return { updates, states, installs, requests, downloadDirectory };
}

test('checks and downloads the exact signed newer release through GitHub redirects', async t => {
  const asset = 'https://release-assets.githubusercontent.com/github-production-release-asset/fixture?signature=x';
  const { updates, states, installs, requests } = await fixture(t, { fetch: url => {
    if (url === latest) return Response.redirect(tagged + '/windows-x64.json');
    if (url === tagged + '/windows-x64.json') return fixtureManifest();
    if (url === tagged + '/GameSparker-Setup-' + version + '.exe') return Response.redirect(asset);
    if (url === asset) return new Response(installer);
    throw new Error('Unexpected fixture request');
  } });
  assert.deepEqual(updates.state(), { phase: 'idle' });
  await updates.check();
  assert.deepEqual(updates.state(), { phase: 'available', version });
  assert.equal(installs.length, 0);
  await Promise.all([updates.install(), updates.install(), updates.check()]);
  assert.deepEqual(requests, [latest, tagged + '/windows-x64.json', tagged + '/GameSparker-Setup-' + version + '.exe', asset]);
  assert.deepEqual(installs, [installer]);
  assert.ok(states.some(state => state.phase === 'downloading' && state.progress === 100));
  assert.deepEqual(updates.state(), { phase: 'installing', version });
});

test('older versions and missing release signing configuration never offer installation', async t => {
  const current = await fixture(t, { currentVersion: '1.10.0', fetch: fixtureManifest });
  await current.updates.check();
  assert.deepEqual(current.updates.state(), { phase: 'idle' });
  await current.updates.install();
  assert.deepEqual(current.requests, [latest]);

  const disabled = await fixture(t, { publicKey: undefined, fetch: fixtureManifest });
  await disabled.updates.check();
  assert.equal(disabled.updates.state().phase, 'disabled');
  assert.deepEqual(disabled.requests, []);
});

test('rejects forged signatures, invalid size and redirects outside the release repository', async t => {
  const { privateKey: unrelatedKey } = generateKeyPairSync('ed25519');
  const cases = [
    () => Response.json(envelope(release, unrelatedKey)),
    () => Response.json(envelope({ ...release, size: 2 ** 31 })),
    () => Response.redirect('https://example.test/fixture'),
    () => Response.redirect('https://github.com/DifferentOrg/Other/releases/download/v1.2.10/windows-x64.json'),
    () => new Response(Buffer.alloc(16 * 1024 + 1)),
  ];
  for (const fetch of cases) {
    const { updates, installs, requests } = await fixture(t, { fetch });
    await updates.check();
    assert.equal(updates.state().phase, 'error');
    assert.equal(updates.state().version, undefined);
    await updates.install();
    assert.deepEqual(requests, [latest]);
    assert.deepEqual(installs, []);
  }
});

test('refuses incorrect installer size or hash and cleans partial files before retry', async t => {
  const sameSizeButWrong = Buffer.alloc(installer.length);
  const downloads = [Buffer.concat([installer, Buffer.from('extra')]), sameSizeButWrong, installer];
  const { updates, states, installs, downloadDirectory } = await fixture(t, { fetch: url => url === latest
    ? fixtureManifest()
    : new Response(downloads.shift()),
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
