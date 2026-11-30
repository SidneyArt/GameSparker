const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { mkdtemp, readFile, readdir, realpath, rmdir, unlink, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { assetDownloadUrl, isAssetDownload, matchesLocalAsset, parseWorkspaceUrl, saveDownloadedAsset, saveLocalAsset } = require('../local-save.cjs');

test('workspace URLs permit HTTPS and private development addresses', () => {
  assert.equal(parseWorkspaceUrl(' https://example.com ').href, 'https://example.com/');
  assert.equal(parseWorkspaceUrl('http://100.64.0.1:8770').href, 'http://100.64.0.1:8770/');
  assert.equal(parseWorkspaceUrl('http://127.0.0.1:8770').href, 'http://127.0.0.1:8770/');
  for (const url of ['http://example.com', 'http://100.128.0.1', 'file:///C:/project', 'https://user@example.com', 'https://example.com/path']) {
    assert.throws(() => parseWorkspaceUrl(url));
  }
});

test('only direct downloads of supported workspace assets qualify for the selected directory', () => {
  const origin = 'https://example.com';
  const id = 'f883ef70-1234-4321-beef-4346462e55ba';
  const pathname = `/api/projects/${id}/assets/${id}/versions/${id}/file`;
  const source = `${origin}${pathname}?download=1`;
  assert.equal(assetDownloadUrl(pathname, origin), source);
  for (const invalid of [source, '//example.com' + pathname, pathname + '?download=1', pathname + '/..', 'file:///C:/asset.png']) {
    assert.equal(assetDownloadUrl(invalid, origin), null);
  }
  assert(isAssetDownload([source], 'image/png', origin));
  assert(isAssetDownload([source], 'model/gltf-binary', origin));
  assert(isAssetDownload([source], 'text/markdown', origin));
  assert(!isAssetDownload([source.replace('example.com', 'other.example')], 'image/png', origin));
  assert(!isAssetDownload([source, source], 'image/png', origin));
  assert(!isAssetDownload([source], 'application/zip', origin));
  assert(!isAssetDownload([source.replace('?download=1', '')], 'image/png', origin));
  assert(!isAssetDownload([source.replace('/file?', '/palette?')], 'image/png', origin));
});

test('editor export uses the original bytes and cleans up the stage on success or failure', async t => {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), 'gamesparker-photoshop-test-')));
  t.after(async () => {
    for (const file of await readdir(directory)) await unlink(path.join(directory, file));
    await rmdir(directory);
  });
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  const headers = { 'content-type': 'image/png', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent('新图.png')}` };
  const filename = await saveDownloadedAsset(new Response(bytes, { headers }), directory, directory);
  assert.equal(filename, '新图.png');
  assert.deepEqual(await readFile(path.join(directory, filename)), bytes);
  await assert.rejects(saveDownloadedAsset(new Response('access denied', { status: 403 }), directory, directory), /无法读取/);
  await assert.rejects(saveDownloadedAsset(new Response('', { headers }), directory, directory), /原图内容为空/);
  const oversized = new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); } });
  await assert.rejects(saveDownloadedAsset(new Response(oversized, { headers }), directory, directory), /24 MiB/);
  assert.deepEqual(await readdir(directory), [filename]);
});

test('Explorer copies the exact version of supported non-image assets, including empty Markdown', async t => {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), 'gamesparker-explorer-test-')));
  t.after(async () => {
    for (const file of await readdir(directory)) await unlink(path.join(directory, file));
    await rmdir(directory);
  });
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  const model = Buffer.from('original model bytes');
  const headers = { 'content-type': 'model/gltf-binary', 'content-disposition': "attachment; filename*=UTF-8''model.glb" };
  const filename = await saveDownloadedAsset(new Response(model, { headers }), directory, directory, { imageOnly: false, sha256: hash(model) });
  assert.equal(filename, 'model.glb');
  assert(await matchesLocalAsset(path.join(directory, filename), hash(model)));
  await assert.rejects(saveDownloadedAsset(new Response(model, { headers }), directory, directory), /无法读取选中版本的原图/);
  await assert.rejects(saveDownloadedAsset(new Response(model, { headers }), directory, directory, { imageOnly: false, sha256: hash('other version') }), /校验失败/);
  const blank = await saveDownloadedAsset(new Response(null, { headers: {
    'content-type': 'text/markdown; charset=utf-8', 'content-disposition': "attachment; filename*=UTF-8''blank.md",
  } }), directory, directory, { imageOnly: false, sha256: hash('') });
  assert.equal(blank, 'blank.md');
  assert(await matchesLocalAsset(path.join(directory, blank), hash('')));
  assert.deepEqual((await readdir(directory)).sort(), ['blank.md', 'model.glb']);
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
