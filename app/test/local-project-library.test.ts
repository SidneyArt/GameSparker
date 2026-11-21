import assert from 'node:assert/strict';
import test from 'node:test';
import type { ProjectDirectoryBridge } from '../web/desktop.ts';
import { localProjectLibrary } from '../web/local-project-library.ts';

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
