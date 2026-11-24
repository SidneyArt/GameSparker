import type { Asset, BlenderSaveIntent, Gallery, LibraryEntryChange, Reference } from '../shared/contracts.ts';
import { api, describeError, json, operationId, revalidatingApi } from './api.ts';
import type { ProjectDirectoryBridge } from './desktop.ts';
import { uiText } from './language.ts';

type LocalWrite = Parameters<NonNullable<ProjectDirectoryBridge['saveLocal']>>[1][number];
interface LocalWriteIntent extends Reference { prior?: { relative: string; sha256: string } }
export type LibraryGallery = Gallery & { localIndexIssue?: string };
type RejectedFile = { sha256: string; baseVersionId?: string; error: string };

function assetPath(asset: Asset) {
  return [asset.folder, asset.latest.filename].filter(Boolean).join('/');
}

export function localProjectLibrary(id: string, bridge?: Pick<ProjectDirectoryBridge, 'supportsWhiteboards' | 'supportsModelOverwrite' | 'supportsModelOutputs' | 'localCatalog' | 'readLocal' | 'saveLocal' | 'saveLocalModel' | 'saveLocalModelFile' | 'createLocalFolder' | 'changeLocalEntry'>) {
  const prefix = '/projects/' + id;
  const load = revalidatingApi<Gallery>(prefix + '/gallery');
  const modelKey = 'gamesparker-pending-blender:' + id;
  const pendingKey = 'gamesparker-pending-local-writes:' + id;
  const entryKey = 'gamesparker-pending-library-entry:' + id;
  let queue = Promise.resolve();
  let reading: Promise<LibraryGallery> | undefined;
  let rejected = new Map<string, RejectedFile>();
  let lastWarning: { source: Gallery; gallery: LibraryGallery } | undefined;
  function enqueue<T>(work: () => Promise<T>) {
    const result = queue.then(work);
    queue = result.then(() => {}, () => {});
    return result;
  }
  const modelWriter = (intent: BlenderSaveIntent) => intent.format ? bridge?.saveLocalModelFile : bridge?.saveLocalModel;
  function requireModelWriter(intent: BlenderSaveIntent) {
    if (intent.outputId && !bridge?.supportsModelOutputs) throw new Error('请更新桌面客户端后再保存此建模候选。');
    if (intent.overwrite && !bridge?.supportsModelOverwrite) throw new Error('请更新桌面客户端后再覆盖 Blender 模型。');
    const save = modelWriter(intent);
    if (!save) throw new Error('请更新桌面客户端后再保存 Blender 模型。');
    return save;
  }
  async function confirmModel(intent: BlenderSaveIntent, recover: boolean) {
    const save = requireModelWriter(intent);
    const result = await save(id, intent, recover);
    localStorage.removeItem(modelKey);
    if ('rejected' in result) throw new Error(result.rejected);
    return result.saved;
  }
  async function finishPendingModel() {
    const pending = localStorage.getItem(modelKey);
    if (pending) return confirmModel(JSON.parse(pending), true);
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
      const pair = remaining.length === 2 && remaining.every(item => item.previous === null)
        && remaining[0].relative.toLowerCase().endsWith('.glb') && remaining[1].relative === remaining[0].relative.slice(0, -4) + '.blend';
      const count = pair ? 2 : 1;
      const outcome = await bridge.saveLocal(id, remaining.slice(0, count));
      if (outcome) conflicts.push(outcome.conflict);
      remaining.splice(0, count);
      if (remaining.length) localStorage.setItem(pendingKey, JSON.stringify(remaining));
      else localStorage.removeItem(pendingKey);
    }
    if (conflicts.length) throw new Error('本机素材已有变化，已保留磁盘内容：' + conflicts.join('、'));
  }
  async function read(): Promise<LibraryGallery> {
    if (!bridge?.localCatalog || !bridge.readLocal) throw new Error('请使用更新的桌面客户端读取本机素材。');
    await finishPendingModel();
    await finishPending();
    await finishEntryChange();
    const [catalog, first] = await Promise.all([bridge.localCatalog(id), load()]);
    let indexed = first;
    const knownPaths = first.assets.map(assetPath).filter(path => bridge.supportsWhiteboards || !path.toLowerCase().endsWith('.canvas'));
    const paths = new Set(knownPaths);
    const folders = new Set(first.folders);
    const candidates = catalog.files.filter(file => {
      const failure = rejected.get(file.relative);
      return paths.has(file.relative) || failure?.sha256 !== file.sha256 || failure.baseVersionId !== undefined;
    });
    if (paths.size !== knownPaths.length || paths.size !== candidates.length || candidates.some(item => !paths.has(item.relative))
      || folders.size !== catalog.folders.length || catalog.folders.some(folder => !folders.has(folder))) {
      indexed = await api<Gallery>(prefix + '/local-directory/index', json('POST', {
        files: catalog.files.map(file => file.relative), folders: catalog.folders, supportsWhiteboards: bridge.supportsWhiteboards,
      }));
    }
    const byPath = new Map(indexed.assets.map(asset => [assetPath(asset), asset]));
    const nextRejected = new Map<string, RejectedFile>();
    let changed = false;
    for (const file of catalog.files) {
      const previous = byPath.get(file.relative);
      if (file.sha256 === previous?.latest.sha256) continue;
      const failure = rejected.get(file.relative);
      if (failure?.sha256 === file.sha256 && failure.baseVersionId === previous?.latest.id) {
        nextRejected.set(file.relative, failure);
        continue;
      }
      const split = file.relative.lastIndexOf('/');
      const params = new URLSearchParams({ filename: file.relative.slice(split + 1), folder: split < 0 ? '' : file.relative.slice(0, split),
        operationId: operationId(), preservePath: '1' });
      if (previous) params.set('baseVersionId', previous.latest.id);
      const bytes = await bridge.readLocal(id, file.relative, file.sha256);
      let endpoint = previous ? prefix + '/assets/' + previous.id + '/versions' : prefix + '/assets';
      if (file.relative.toLowerCase().endsWith('.canvas')) {
        endpoint = prefix + '/local-directory/whiteboards';
        params.set('sha256', file.sha256);
        if (previous) params.set('assetId', previous.id);
      }
      try {
        await api(endpoint + '?' + params, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes });
        changed = true;
      } catch (error) {
        if (!(error instanceof Error) || ![413, 415, 422].includes(Number(error.cause))) throw error;
        nextRejected.set(file.relative, { sha256: file.sha256, baseVersionId: previous?.latest.id, error: describeError(error) });
      }
    }
    rejected = nextRejected;
    const result = changed ? await load() : indexed;
    const firstRejected = rejected.entries().next().value;
    if (!firstRejected) {
      lastWarning = undefined;
      return result;
    }
    const [relative, failure] = firstRejected;
    const localIndexIssue = uiText('有 {0} 个本机素材无法读取。{1} · {2}', rejected.size, relative, uiText(failure.error));
    if (lastWarning?.source === result && lastWarning.gallery.localIndexIssue === localIndexIssue) return lastWarning.gallery;
    const gallery = { ...result, localIndexIssue };
    lastWarning = { source: result, gallery };
    return gallery;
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
  async function finishEntryChange() {
    const stored = localStorage.getItem(entryKey);
    if (!stored) return;
    const disk = bridge?.changeLocalEntry;
    if (!disk) return;
    const pending = JSON.parse(stored) as { change: LibraryEntryChange; written?: boolean };
    const path = prefix + '/library/change-entry';
    const rejectKnownFailure = (cause: unknown) => {
      if (cause instanceof Error && Number(cause.cause) >= 400 && Number(cause.cause) < 500) localStorage.removeItem(entryKey);
      throw cause;
    };
    if (!pending.written) {
      const readiness = await api<{ applied: boolean }>(path, json('POST', { ...pending.change, checkOnly: true })).catch(rejectKnownFailure);
      if (readiness.applied) { localStorage.removeItem(entryKey); return; }
      try { await disk(id, pending.change); }
      catch (cause) { localStorage.removeItem(entryKey); throw cause; }
      pending.written = true;
      localStorage.setItem(entryKey, JSON.stringify(pending));
    }
    await api(path, json('POST', { ...pending.change, localWritten: true })).catch(rejectKnownFailure);
    localStorage.removeItem(entryKey);
  }
  function changeEntry(change: LibraryEntryChange) {
    if (!bridge?.changeLocalEntry) throw new Error('请使用新版 Windows 客户端重命名或删除本机文件。');
    reading = undefined;
    return enqueue(async () => {
      await read();
      localStorage.setItem(entryKey, JSON.stringify({ change }));
      await finishEntryChange();
    });
  }
  function saveModel(intent: BlenderSaveIntent) {
    return enqueue(async () => {
      requireModelWriter(intent);
      const pending = localStorage.getItem(modelKey);
      if (pending) {
        const previous: BlenderSaveIntent = JSON.parse(pending);
        const result = await confirmModel(previous, true);
        const sameFormat = previous.format === intent.format || (!previous.format && intent.format !== 'fbx');
        if (previous.runId === intent.runId && previous.outputId === intent.outputId && sameFormat) {
          if (previous.folder !== intent.folder || previous.basename !== intent.basename) throw new Error('此候选已保存为 ' + previous.basename + '。');
          return result;
        }
      }
      localStorage.setItem(modelKey, JSON.stringify(intent));
      return confirmModel(intent, false);
    });
  }
  return { gallery, save, saveModel, createFolder, changeEntry };
}
