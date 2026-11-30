const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { mkdtemp, readFile, readdir, rm, utimes, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const { fileDragCache } = require('../file-drag.cjs');

const origin = 'https://workspace.example';
const uuid = value => 'abcde000-1234-4321-a432-' + value.toString().padStart(12, '0');
const projectId = uuid(1);
const checksum = bytes => createHash('sha256').update(bytes).digest('hex');
const file = (value, filename, data) => {
  const buffer = Buffer.from(data);
  return {
    item: { projectId, fileUrl: '/api/projects/' + projectId + '/assets/' + uuid(value) + '/versions/' + uuid(value + 500) + '/file',
      filename, bytes: buffer.length, sha256: checksum(buffer) },
    response: () => new Response(buffer.length ? buffer : null, { headers: {
      'content-type': 'text/markdown; charset=utf-8',
      'content-disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(filename),
    } }),
  };
};

async function tempDirectory(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'gamesparker-file-drag-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('desktop drag stages exact original files and reuses the preparation', async t => {
  const tempRoot = await tempDirectory(t);
  const cases = [file(2, '原稿.md', '原稿内容'), file(3, '原稿.md', 'other version'), file(4, '空白.md', '')];
  const requests = [];
  const cache = fileDragCache({ tempRoot, origin, fetchAsset: async url => {
    requests.push(url);
    return cases.find(({ item }) => url === origin + item.fileUrl + '?download=1').response();
  } });
  const items = cases.map(({ item }) => item);
  const [token, duplicate] = await Promise.all([cache.prepare(items), cache.prepare(items)]);
  assert.equal(token, duplicate);
  assert.equal(requests.length, 3);
  let files;
  assert.equal(cache.start(token, paths => { files = paths; }), true);
  assert.deepEqual(files.map(name => path.basename(name)), ['原稿.md', '原稿 (2).md', '空白.md']);
  assert.deepEqual(cache.references(token), files.map((name, index) => ({
    path: name, assetId: uuid(index + 2), versionId: uuid(index + 502),
  })));
  assert.deepEqual(await Promise.all(files.map(name => readFile(name, 'utf8'))), ['原稿内容', 'other version', '']);
  assert.equal(cache.start(files[0], () => assert.fail('native start accepted a path')), false);
  assert.equal(await cache.prepare(items), token);
});

test('desktop drag refuses arbitrary URLs and rolls back failed or stale staging', async t => {
  const tempRoot = await tempDirectory(t);
  const source = file(5, '稿件.md', 'content');
  let now = Date.now();
  let requests = 0;
  const cache = fileDragCache({ tempRoot, origin, now: () => now, fetchAsset: async () => { requests++; return source.response(); } });
  for (const item of [
    { ...source.item, fileUrl: origin + source.item.fileUrl },
    { ...source.item, fileUrl: 'file:///C:/secrets.md' },
    { ...source.item, projectId: uuid(20) },
    { ...source.item, filename: '..\\secrets.md' },
    { ...source.item, sha256: 'missing' },
  ]) await assert.rejects(cache.prepare([item]), /无法识别/);
  assert.equal(requests, 0);
  await assert.rejects(cache.prepare([{ ...source.item, sha256: checksum('wrong') }]), /校验失败/);
  await assert.rejects(cache.prepare([{ ...source.item, bytes: 2 }]), /大小已变更/);
  assert.deepEqual(await readdir(path.join(tempRoot, 'gamesparker-file-drag')), []);

  const old = await cache.prepare([source.item]);
  let copy;
  assert(cache.start(old, files => { [copy] = files; }));
  now += 16 * 60_000;
  assert.equal(cache.start(old, () => assert.fail('expired token')), false);
  assert.equal(await readFile(copy, 'utf8'), 'content', 'drop target may read the file later');
  assert.equal(await cache.prepare([source.item]), old);
  await writeFile(copy, 'changed');
  await utimes(copy, new Date(now), new Date(now));
  assert.equal(cache.start(old, () => assert.fail('modified copy')), false);
  const prepared = await cache.prepare([source.item]);
  assert.notEqual(prepared, old);
  assert(cache.start(prepared, files => { [copy] = files; }));
  assert.equal(await readFile(copy, 'utf8'), 'content');
});

test('desktop drag restages cached selections after the temporary directory is removed', async t => {
  const tempRoot = await tempDirectory(t);
  const source = file(6, '素材.md', 'exact original');
  const cache = fileDragCache({ tempRoot, origin, fetchAsset: async () => source.response() });
  const first = await cache.prepare([source.item]);
  await rm(path.join(tempRoot, 'gamesparker-file-drag'), { recursive: true });
  assert.equal(cache.start(first, () => assert.fail('removed file was used')), false);

  const [recovered, duplicate] = await Promise.all([cache.prepare([source.item]), cache.prepare([source.item])]);
  assert.notEqual(recovered, first);
  assert.equal(recovered, duplicate);
  let dragged;
  assert.equal(cache.start(recovered, paths => { [dragged] = paths; }), true);
  assert.equal(path.basename(dragged), '素材.md');
  assert.equal(await readFile(dragged, 'utf8'), 'exact original');
});

test('desktop drag preload can start once during a trusted held mouse press', async () => {
  const events = new Map();
  const sent = [];
  let bridge;
  let finishDrag;
  const window = {
    location: { protocol: 'https:', pathname: '/' },
    addEventListener: (type, callback) => events.set(type, callback),
  };
  window.top = window;
  const electron = {
    ipcRenderer: {
      on: (channel, callback) => { if (channel === 'desktop:file-drag:end') finishDrag = callback; },
      send: (...args) => sent.push(args),
      invoke: async () => ({ token: 'ready token',
        files: [{ path: 'C:/tmp/sample.md', assetId: uuid(2), versionId: uuid(502) }] }),
    },
    webUtils: { getPathForFile: file => file.testPath },
    contextBridge: { exposeInMainWorld: (_name, object) => { bridge = object; } },
  };
  vm.runInNewContext(await readFile(path.join(__dirname, '..', 'preload.cjs'), 'utf8'), {
    require: name => name === 'electron' && electron, window,
  });
  const pointer = { isTrusted: true, pointerId: 6, pointerType: 'mouse', button: 0 };
  assert.equal(bridge.fileDrag.start('no press'), false);
  events.get('pointerdown')({ ...pointer, isTrusted: false });
  bridge.fileDrag.start('synthetic press');
  for (const finish of ['pointerup', 'pointercancel', 'lostpointercapture', 'blur']) {
    events.get('pointerdown')(pointer);
    events.get(finish)(pointer);
    bridge.fileDrag.start('after ' + finish);
  }
  events.get('pointerdown')(pointer);
  events.get('keydown')({ isTrusted: true, key: 'Escape' });
  bridge.fileDrag.start('escaped');
  assert.equal(await bridge.fileDrag.prepare([]), 'ready token');
  events.get('pointerdown')(pointer);
  assert.equal(bridge.fileDrag.start('ready token'), true);
  assert.equal(bridge.fileDrag.isActive(), true);
  const transferred = [{ testPath: 'c:/tmp/sample.md' }];
  assert.equal(JSON.stringify(bridge.fileDrag.referencesFor(transferred)), JSON.stringify([{ assetId: uuid(2), versionId: uuid(502) }]));
  assert.equal(bridge.fileDrag.referencesFor([{ testPath: 'C:/other/sample.md' }]), undefined);
  finishDrag(null, 'ready token');
  assert.equal(bridge.fileDrag.isActive(), false);
  assert.ok(bridge.fileDrag.referencesFor(transferred), 'drop can arrive immediately after the native drag finishes');
  assert.equal(bridge.fileDrag.start('already dragged'), false);
  assert.deepEqual(sent, [['desktop:file-drag:start', 'ready token']]);
});
