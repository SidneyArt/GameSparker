import assert from 'node:assert/strict';
import test from 'node:test';
import type { ProjectDirectoryBridge } from '../web/desktop.ts';
import { localProjectLibrary } from '../web/local-project-library.ts';
import { revalidatingApi } from '../web/api.ts';

test('a damaged local file neither hides valid files nor retries before it changes', async t => {
  const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null } });
  t.after(() => { if (storage) Object.defineProperty(globalThis, 'localStorage', storage); else Reflect.deleteProperty(globalThis, 'localStorage'); });
  let imageDigest = 'invalid';
  const visited: string[] = [];
  const assets: { id: string; folder: string; latest: { filename: string; sha256: string } }[] = [];
  let indexRequests = 0;
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    const url = new URL(input, 'http://workspace');
    if (url.pathname.endsWith('/index')) indexRequests++;
    if (url.pathname.endsWith('/gallery') || url.pathname.endsWith('/index')) return Response.json({ assets, folders: [] });
    const filename = url.searchParams.get('filename')!;
    visited.push(filename);
    if (filename === 'texture.png' && imageDigest === 'invalid') return Response.json({ error: '无法完整解码图片。' }, { status: 422 });
    assets.push({ id: filename, folder: '', latest: { filename, sha256: filename === 'texture.png' ? imageDigest : 'valid' } });
    return Response.json({ assetId: filename });
  });
  const library = localProjectLibrary('test', {
    localCatalog: async () => ({ folders: [], files: [{ relative: 'texture.png', sha256: imageDigest }, { relative: 'notes.md', sha256: 'valid' }] }),
    readLocal: async () => new Uint8Array([1]),
  });
  const first = await library.gallery();
  assert.deepEqual(first.assets.map(asset => asset.id), ['notes.md']);
  assert.match(first.localIndexIssue ?? '', /texture\.png/);
  assert.deepEqual((await library.gallery()).assets, first.assets);
  assert.deepEqual(visited, ['texture.png', 'notes.md']);
  assert.equal(indexRequests, 1);
  imageDigest = 'repaired';
  const repaired = await library.gallery();
  assert.deepEqual(repaired.assets.map(asset => asset.id), ['notes.md', 'texture.png']);
  assert.equal(repaired.localIndexIssue, undefined);
});

test('unchanged gallery replies reuse the accepted data even when refreshes overlap', async t => {
  const { promise: stale, resolve: finishStale } = Promise.withResolvers<Response>();
  const etags: (string | null)[] = [];
  t.mock.method(globalThis, 'fetch', (_: string, init: RequestInit) => {
    etags.push(new Headers(init.headers).get('If-None-Match'));
    if (etags.length === 1) return Promise.resolve(Response.json({ assets: ['old'] }, { headers: { etag: '"a"' } }));
    if (etags.length === 2) return stale;
    if (etags.length === 3) return Promise.resolve(Response.json({ assets: ['new'] }, { headers: { etag: '"b"' } }));
    return Promise.resolve(new Response(null, { status: 304 }));
  });
  const read = revalidatingApi<{ assets: string[] }>('/projects/local/gallery');
  const first = await read();
  const olderRead = read();
  const current = await read();
  finishStale(new Response(null, { status: 304 }));
  assert.equal(await olderRead, first);
  assert.deepEqual(current.assets, ['new']);
  assert.equal(await read(), current);
  assert.deepEqual(etags, [null, '"a"', '"a"', '"b"']);
});

test('a changed incompatible board is indexed from disk without blocking other local assets', async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null } });
  t.after(() => { if (original) Object.defineProperty(globalThis, 'localStorage', original); else Reflect.deleteProperty(globalThis, 'localStorage'); });
  const incompatible = new TextEncoder().encode('{"nodes":[{"type":"group"}]}');
  const note = { id: 'note', folder: '', latest: { filename: 'note.md', sha256: 'unchanged' } };
  let board = { id: 'board', folder: '', latest: { filename: 'old.CANVAS', id: 'v1', sha256: 'old' } };
  t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(input, 'http://workspace');
    if (url.pathname.endsWith('/gallery')) return Response.json({ folders: [], assets: [note, board] });
    assert.equal(url.pathname, '/api/projects/local/local-directory/whiteboards');
    assert.equal(url.searchParams.get('assetId'), 'board');
    assert.equal(url.searchParams.get('baseVersionId'), 'v1');
    assert.equal(url.searchParams.get('sha256'), 'on-disk');
    assert.deepEqual(init?.body, incompatible);
    board = { ...board, latest: { ...board.latest, id: 'v2', sha256: 'on-disk' } };
    return Response.json({ assetId: 'board', versionId: 'v2' });
  });
  const files = [{ relative: 'note.md', sha256: 'unchanged' }, { relative: 'old.CANVAS', sha256: 'on-disk' }];
  const local = localProjectLibrary('local', { supportsWhiteboards: true, localCatalog: async () => ({ files, folders: [] }), readLocal: async () => incompatible });
  assert.deepEqual((await local.gallery()).assets, [note, board]);
  const oldClient = localProjectLibrary('local', { localCatalog: async () => ({ files: files.slice(0, 1), folders: [] }),
    readLocal: async () => { throw new Error('legacy client cannot read whiteboards'); } });
  assert.deepEqual((await oldClient.gallery()).assets, [note, board]);
});

test('recovers acknowledged local versions across failed gallery and file downloads and retains concurrent disk edits', async t => {
  const data = new Map<string, string>();
  const savedStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  } });
  t.after(() => {
    if (savedStorage) Object.defineProperty(globalThis, 'localStorage', savedStorage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  let version = 'v1', disk = 'v1', offline = false, rejectDownload = true;
  const relative = 'notes/guide.md';
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(url, '/api/projects/local/gallery');
    if (offline) throw new Error('gallery offline');
    return Response.json({ assets: [{ id: 'guide', folder: 'notes', latest: {
      filename: 'guide.md', id: version, sha256: version, fileUrl: '/file/' + version,
    } }], folders: ['notes'] });
  });
  const bridge = {
    localCatalog: async () => ({ files: [{ relative, sha256: disk }], folders: ['notes'] }),
    readLocal: async () => { throw new Error('unexpected disk upload'); },
    saveLocal: async (_id, [change]) => {
      if (rejectDownload) throw new Error('download offline');
      if (change.previous !== disk) return { conflict: relative };
      assert.equal(change.relative, relative);
      assert.equal(change.fileUrl, '/file/' + version);
      disk = change.sha256;
    },
  } satisfies Partial<ProjectDirectoryBridge>;
  const open = () => localProjectLibrary('local', bridge);
  const save = (newVersion: string) => open().save(async () => {
    version = newVersion;
    offline = true;
    return { assetId: 'guide', versionId: version };
  }, ref => [ref]);
  await assert.rejects(save('v2'), /gallery offline/);
  assert.equal(data.size, 1);
  offline = false;
  await assert.rejects(open().gallery(), /download offline/);
  assert.equal(disk, 'v1');
  rejectDownload = false;
  await open().gallery();
  assert.equal(disk, 'v2');
  assert.equal(data.size, 0);
  await assert.rejects(save('v3'), /gallery offline/);
  offline = false;
  disk = 'external edit';
  await assert.rejects(open().gallery(), /已保留磁盘内容/);
  assert.equal(disk, 'external edit');
  assert.equal(data.size, 0);
});

test('local Blender conflicts allow a renamed retry and a lost acknowledgement resumes the recorded filename', async t => {
  const store = new Map<string,string>();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => store.get(key) ?? null, setItem: (key: string,value: string) => store.set(key,value),
    removeItem: (key: string) => store.delete(key),
  } });
  t.after(() => { if (original) Object.defineProperty(globalThis,'localStorage',original); else Reflect.deleteProperty(globalThis,'localStorage'); });
  const calls: [string,boolean][] = [];
  const refs = { glb: { assetId: 'asset', versionId: 'version' }, blend: { assetId: 'source', versionId: 'original' } };
  const open = () => localProjectLibrary('p', {
    async saveLocalModel(_id, input, recovering) {
      calls.push([input.basename,recovering]);
      if (input.basename === 'Tower') return { rejected: '同名文件' };
      if (!recovering) throw new Error('连接中断');
      return { saved: refs };
    },
  });
  const intent = { runId: 'run', basename: 'Tower', folder: '', sha256: 'glb', blendSha256: 'blend' };
  await assert.rejects(open().saveModel(intent), /同名/);
  assert.equal(store.size,0);
  const renamed = { ...intent, basename: 'Gate' };
  await assert.rejects(open().saveModel(renamed), /连接中断/);
  assert.equal(store.size,1);
  assert.deepEqual(await open().saveModel(renamed),refs);
  assert.equal(store.size,0);
  assert.deepEqual(calls,[['Tower',false],['Gate',false],['Gate',true]]);
});
