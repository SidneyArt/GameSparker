import type { FileShortcut } from './desktop.ts';

type ReadableHandle = FileSystemFileHandle & {
  requestPermission?(options: { mode: 'read' }): Promise<PermissionState>;
};
type OpenPicker = Window & {
  showOpenFilePicker?(options: { id: string; types: { accept: Record<string, string[]> }[]; excludeAcceptAllOption: boolean }): Promise<ReadableHandle[]>;
};
type LocalShortcut = FileShortcut & { source: File | ReadableHandle };
const localPreview = '/api/studio/local-html-preview';

export const localHtmlPreviewUrl = (id: string) => localPreview + '#' + id;
export function localHtmlId(url: string) {
  const [path, id, extra] = url.split('#');
  return path === localPreview && !extra && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id ?? '') ? id : undefined;
}

async function shortcuts(projectId: string, update?: (rows: LocalShortcut[]) => LocalShortcut[]) {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('gamesparker-local-html-shortcuts', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('shortcuts');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise<LocalShortcut[]>((resolve, reject) => {
      const transaction = database.transaction('shortcuts', update ? 'readwrite' : 'readonly');
      const store = transaction.objectStore('shortcuts');
      const request = store.get(projectId);
      let rows: LocalShortcut[] = [];
      request.onsuccess = () => {
        rows = request.result ?? [];
        if (update) {
          rows = update(rows);
          if (rows.length) store.put(rows, projectId);
          else store.delete(projectId);
        }
      };
      transaction.oncomplete = () => resolve(rows);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally { database.close(); }
}

const publicEntry = ({ id, name, kind }: LocalShortcut): FileShortcut => ({ id, name, kind });
export const listLocalHtml = async (projectId: string) => (await shortcuts(projectId)).map(publicEntry);
export const removeLocalHtml = async (projectId: string, id: string) => { await shortcuts(projectId, rows => rows.filter(row => row.id !== id)); };

function validHtml(file: File) {
  if (!/\.html?$/i.test(file.name)) throw new Error('请选择本机 HTML 文件。');
  if (file.size > 24 * 1024 ** 2) throw new Error('本机 HTML 文件不能超过 24 MiB。');
  return file;
}

export async function addLocalHtml(projectId: string, source: File | ReadableHandle) {
  const file = validHtml(source instanceof File ? source : await source.getFile());
  const entry: LocalShortcut = { id: crypto.randomUUID(), name: file.name, kind: 'html', source };
  await shortcuts(projectId, rows => [...rows, entry]);
  return publicEntry(entry);
}

export function canPickLocalHtml() {
  try { return isSecureContext && top?.location.origin === location.origin && typeof (window as OpenPicker).showOpenFilePicker === 'function'; }
  catch { return false; }
}

export async function pickLocalHtml() {
  try {
    const [handle] = await (window as OpenPicker).showOpenFilePicker!({ id: 'gamesparker-html-shortcut',
      types: [{ accept: { 'text/html': ['.html', '.htm'] } }], excludeAcceptAllOption: true });
    return handle;
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') return;
    throw cause;
  }
}

export async function openLocalHtml(projectId: string, id: string, requestAccess = false) {
  const entry = (await shortcuts(projectId)).find(item => item.id === id);
  if (!entry) throw new Error('找不到快捷入口指向的文件。');
  if (entry.source instanceof File) return validHtml(entry.source);
  if (requestAccess && entry.source.requestPermission && await entry.source.requestPermission({ mode: 'read' }) !== 'granted') {
    throw new Error('浏览器未获准读取此文件。');
  }
  try { return validHtml(await entry.source.getFile()); }
  catch (cause) {
    if (cause instanceof DOMException && cause.name === 'NotAllowedError') throw new Error('请从快捷入口重新打开 HTML 文件以授权读取。');
    if (cause instanceof DOMException && cause.name === 'NotFoundError') throw new Error('找不到快捷入口指向的文件。');
    throw cause;
  }
}
