import type { Asset, Gallery, Reference } from '../shared/contracts.ts';
import { api, json, operationId } from './api.ts';
import type { ProjectDirectoryBridge } from './desktop.ts';

type LocalWrite = Parameters<NonNullable<ProjectDirectoryBridge['saveLocal']>>[1][number];
interface LocalWriteIntent extends Reference { prior?: { relative: string; sha256: string } }

function assetPath(asset: Asset) {
  return [asset.folder, asset.latest.filename].filter(Boolean).join('/');
}

export function localProjectLibrary(id: string, bridge?: Pick<ProjectDirectoryBridge, 'localCatalog' | 'readLocal' | 'saveLocal' | 'createLocalFolder'>) {
  const prefix = '/projects/' + id;
  const load = () => api<Gallery>(prefix + '/gallery', { cache: 'no-store' });
  const pendingKey = 'gamesparker-pending-local-writes:' + id;
  let queue = Promise.resolve();
  let reading: Promise<Gallery> | undefined;
  function enqueue<T>(work: () => Promise<T>) {
    const result = queue.then(work);
    queue = result.then(() => {}, () => {});
    return result;
  }
  async function finishPending() {
    const saved = localStorage.getItem(pendingKey);
    if (!saved) return;
    if (!bridge?.saveLocal) throw new Error('请使用更新的桌面客户端写入本机工程。');
    const pending = JSON.parse(saved) as { refs: LocalWriteIntent[] } | LocalWrite[];
    const conflicts: string[] = [];
    let remaining: LocalWrite[];
    if (Array.isArray(pending)) {
      remaining = pending;
    } else {
      const gallery = await load();
      const assets = new Map(gallery.assets.map(asset => [asset.id, asset]));
      remaining = [];
      for (const ref of pending.refs) {
        const asset = assets.get(ref.assetId);
        if (asset?.latest.id !== ref.versionId) {
          conflicts.push(ref.prior?.relative ?? asset?.name ?? ref.assetId);
          continue;
        }
        const relative = assetPath(asset);
        remaining.push({ relative, previous: ref.prior?.relative === relative ? ref.prior.sha256 : null,
          sha256: asset.latest.sha256, fileUrl: asset.latest.fileUrl });
      }
      if (remaining.length) localStorage.setItem(pendingKey, JSON.stringify(remaining));
      else localStorage.removeItem(pendingKey);
    }
    while (remaining.length) {
      const outcome = await bridge.saveLocal(id, [remaining[0]]);
      if (outcome) conflicts.push(outcome.conflict);
      remaining.shift();
      if (remaining.length) localStorage.setItem(pendingKey, JSON.stringify(remaining));
      else localStorage.removeItem(pendingKey);
    }
    if (conflicts.length) throw new Error('本机素材已有变化，已保留磁盘内容：' + conflicts.join('、'));
  }
  async function read(): Promise<Gallery> {
    if (!bridge?.localCatalog || !bridge.readLocal) throw new Error('请使用更新的桌面客户端读取本机素材。');
    await finishPending();
    const [catalog, first] = await Promise.all([bridge.localCatalog(id), load()]);
    let indexed = first;
    const paths = new Set(first.assets.map(assetPath));
    const folders = new Set(first.folders);
    if (paths.size !== first.assets.length || paths.size !== catalog.files.length || catalog.files.some(item => !paths.has(item.relative))
      || folders.size !== catalog.folders.length || catalog.folders.some(folder => !folders.has(folder))) {
      indexed = await api<Gallery>(prefix + '/local-directory/index', json('POST', {
        files: catalog.files.map(file => file.relative), folders: catalog.folders,
      }));
    }
    const byPath = new Map(indexed.assets.map(asset => [assetPath(asset), asset]));
    let changed = false;
    for (const file of catalog.files) {
      const previous = byPath.get(file.relative);
      if (file.sha256 === previous?.latest.sha256) continue;
      const split = file.relative.lastIndexOf('/');
      const params = new URLSearchParams({ filename: file.relative.slice(split + 1), folder: split < 0 ? '' : file.relative.slice(0, split),
        operationId: operationId(), preservePath: '1' });
      if (previous) params.set('baseVersionId', previous.latest.id);
      const bytes = await bridge.readLocal(id, file.relative, file.sha256);
      await api((previous ? prefix + '/assets/' + previous.id + '/versions' : prefix + '/assets') + '?' + params,
        { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes });
      changed = true;
    }
    return changed ? load() : indexed;
  }
  function gallery() {
    if (!reading) {
      const request = enqueue(read);
      reading = request;
      const done = () => { if (reading === request) reading = undefined; };
      void request.then(done, done);
    }
    return reading;
  }
  function save<T>(mutate: () => Promise<T>, references: (result: T) => Reference[]) {
    reading = undefined;
    return enqueue(async () => {
      if (!bridge?.saveLocal) throw new Error('请使用更新的桌面客户端写入本机工程。');
      const before = await read();
      const prior = new Map(before.assets.map(asset => [asset.id, asset]));
      const result = await mutate();
      const refs = references(result).map(ref => {
        const old = prior.get(ref.assetId);
        return { ...ref, prior: old ? { relative: assetPath(old), sha256: old.latest.sha256 } : undefined };
      });
      if (refs.length) {
        localStorage.setItem(pendingKey, JSON.stringify({ refs }));
        await finishPending();
      }
      return result;
    });
  }
  async function createFolder(relative: string) {
    if (!bridge?.createLocalFolder) throw new Error('请使用更新的桌面客户端创建本机目录。');
    await enqueue(() => bridge.createLocalFolder!(id, relative));
  }
  return { gallery, save, createFolder };
}
