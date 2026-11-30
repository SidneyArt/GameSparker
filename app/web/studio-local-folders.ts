import { maxProjectPath, validProjectNamePart } from '../shared/project-paths.ts';
import type { VersionFolderBridge, VersionFolderLink } from './desktop.ts';

type ConnectedFolder = VersionFolderLink & { handle: FileSystemDirectoryHandle };
type LocalPickers = Window & {
  showDirectoryPicker?(options: { id: string; mode: 'read' }): Promise<FileSystemDirectoryHandle>;
  showSaveFilePicker?(options: { id: string; suggestedName: string; startIn?: FileSystemDirectoryHandle }): Promise<FileSystemFileHandle>;
};

export function supportsStudioLocalFolders() {
  const browser = window as LocalPickers;
  try {
    return isSecureContext && browser.top?.location.origin === browser.location.origin
      && typeof browser.showDirectoryPicker === 'function' && typeof browser.showSaveFilePicker === 'function'
      && Boolean(browser.indexedDB && navigator.locks);
  } catch { return false; }
}

function openConnections() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('gamesparker-local-folders', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('connections');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('浏览器无法保存本机目录连接。'));
  });
}

async function connections(projectId: string, update?: (current: ConnectedFolder[]) => ConnectedFolder[]) {
  const database = await openConnections();
  try {
    return await new Promise<ConnectedFolder[]>((resolve, reject) => {
      const transaction = database.transaction('connections', update ? 'readwrite' : 'readonly');
      const store = transaction.objectStore('connections');
      const request = store.get(projectId);
      let result: ConnectedFolder[] = [];
      let failure: unknown;
      request.onsuccess = () => {
        try {
          result = request.result ?? [];
          if (update) {
            result = update(result);
            if (result.length) store.put(result, projectId);
            else store.delete(projectId);
          }
        } catch (cause) { failure = cause; transaction.abort(); }
      };
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () => reject(failure ?? new Error('浏览器无法保存本机目录连接。'));
    });
  } finally { database.close(); }
}

export function studioLocalFolders(projectId: string): Pick<VersionFolderBridge, 'list' | 'choose' | 'create' | 'remove'> {
  let choice: { id: string; handle: FileSystemDirectoryHandle } | undefined;
  const publicLink = ({ handle: _handle, ...link }: ConnectedFolder) => link;
  return {
    list: async () => (await connections(projectId)).map(publicLink),
    async choose() {
      const browser = window as LocalPickers;
      try {
        const handle = await browser.showDirectoryPicker!({ id: 'gamesparker-folder', mode: 'read' });
        choice = { id: crypto.randomUUID(), handle };
        return { id: choice.id, directory: handle.name };
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return null;
        throw error;
      }
    },
    async create(input) {
      if (choice?.id !== input.choiceId || input.projectId !== projectId) throw new Error('请重新选择本机目录。');
      const name = input.name.trim();
      const remote = input.remote;
      if (!name || name.length > 80 || remote.length > maxProjectPath || remote && !remote.split('/').every(validProjectNamePart)) {
        throw new Error('连接信息无效。');
      }
      const link: ConnectedFolder = { id: crypto.randomUUID(), projectId, name, remote, directory: choice.handle.name, handle: choice.handle };
      const save = async () => {
        for (const item of await connections(projectId)) {
          if (await item.handle.isSameEntry(link.handle)) throw new Error('此项目已连接同一个本机目录或工作区目录。');
        }
        await connections(projectId, current => {
          if (current.some(item => item.remote === remote)) throw new Error('此项目已连接同一个本机目录或工作区目录。');
          return [...current, link];
        });
      };
      await navigator.locks.request('gamesparker-local-folders:' + projectId, save);
      choice = undefined;
      return publicLink(link);
    },
    async remove(id) {
      let removed = false;
      await navigator.locks.request('gamesparker-local-folders:' + projectId, () => connections(projectId, current => current.filter(link => {
        if (link.id !== id) return true;
        removed = true;
        return false;
      })));
      return removed;
    },
  };
}

export async function saveStudioLocalFile(projectId: string, folder: string, file: { filename: string; fileUrl: string }) {
  const browser = window as LocalPickers;
  const links = await connections(projectId);
  const link = links.filter(item => !item.remote || folder === item.remote || folder.startsWith(item.remote + '/'))
    .sort((first, second) => second.remote.length - first.remote.length)[0];
  let startIn = link?.handle;
  if (link && folder !== link.remote) {
    const relative = link.remote ? folder.slice(link.remote.length + 1) : folder;
    try {
      for (const part of relative.split('/')) {
        if (!validProjectNamePart(part)) break;
        startIn = await startIn!.getDirectoryHandle(part);
      }
    } catch (error) {
      if (!(error instanceof DOMException && ['NotFoundError', 'NotAllowedError', 'TypeMismatchError'].includes(error.name))) throw error;
    }
  }
  let handle: FileSystemFileHandle;
  try {
    handle = await browser.showSaveFilePicker!({ id: 'gamesparker-asset', suggestedName: file.filename, ...(startIn && { startIn }) });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return false;
    throw error;
  }
  const response = await fetch(file.fileUrl, { mode: 'same-origin' });
  if (!response.ok || !response.body) throw new Error('无法读取素材文件。');
  await response.body.pipeTo(await handle.createWritable());
  return true;
}
