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
