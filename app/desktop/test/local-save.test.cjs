const assert = require('node:assert/strict');
const { mkdtemp, readFile, readdir, realpath, rmdir, unlink, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { isAssetDownload, parseWorkspaceUrl, saveLocalAsset } = require('../local-save.cjs');

test('workspace URLs permit HTTPS and private development addresses', () => {
  assert.equal(parseWorkspaceUrl(' https://example.com ').href, 'https://example.com/');
  assert.equal(parseWorkspaceUrl('http://100.64.0.1:8770').href, 'http://100.64.0.1:8770/');
  assert.equal(parseWorkspaceUrl('http://127.0.0.1:8770').href, 'http://127.0.0.1:8770/');
  for (const url of ['http://example.com', 'http://100.128.0.1', 'file:///C:/project', 'https://user@example.com', 'https://example.com/path']) {
    assert.throws(() => parseWorkspaceUrl(url));
  }
});

test('only direct downloads of original workspace images qualify for the selected directory', () => {
  const origin = 'https://example.com';
  const id = 'f883ef70-1234-4321-beef-4346462e55ba';
  const source = `${origin}/api/projects/${id}/assets/${id}/versions/${id}/file?download=1`;
  assert(isAssetDownload([source], 'image/png', origin));
  assert(!isAssetDownload([source.replace('example.com', 'other.example')], 'image/png', origin));
  assert(!isAssetDownload([source, source], 'image/png', origin));
  assert(!isAssetDownload([source], 'application/zip', origin));
  assert(!isAssetDownload([source.replace('?download=1', '')], 'image/png', origin));
  assert(!isAssetDownload([source.replace('/file?', '/palette?')], 'image/png', origin));
});

test('saving exact bytes handles concurrent collisions and sanitizes Windows names', async t => {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), 'gamesparker-save-test-')));
  t.after(async () => {
    for (const filename of await readdir(directory)) await unlink(path.join(directory, filename));
    await rmdir(directory);
  });
  const staged = path.join(directory, 'source');
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  await writeFile(staged, bytes);
  await writeFile(path.join(directory, '素材.png'), 'existing');
  const names = await Promise.all([
    saveLocalAsset(staged, directory, '..\\素材.png', 'image/png'),
    saveLocalAsset(staged, directory, '素材.png', 'image/png'),
  ]);
  assert.deepEqual(names.sort(), ['素材 (2).png', '素材 (3).png']);
  assert.equal(await readFile(path.join(directory, '素材.png'), 'utf8'), 'existing');
  for (const filename of names) assert.deepEqual(await readFile(path.join(directory, filename)), bytes);
  assert.equal(await saveLocalAsset(staged, directory, 'CON.exe', 'image/jpeg'), '_CON.jpg');
  assert.equal(await saveLocalAsset(staged, directory, 'ui:icon.webp', 'image/webp'), 'ui_icon.webp');
});
