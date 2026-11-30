import type { Reference } from '../shared/contracts.ts';
import { desktop } from './desktop.ts';

export const assetDragMime = 'application/x-gamesparker-ref';

export interface DroppedFile {
  file: File;
  folder: string;
}

export interface DroppedAssets {
  files: DroppedFile[];
  emptyFolders: string[];
  unreadable: string[];
}

export async function readDroppedAssets(transfer: DataTransfer): Promise<DroppedAssets> {
  // Take the entries before the drag data store closes. Directory reads complete asynchronously.
  const items = [...transfer.items].filter(item => item.kind === 'file')
    .map(item => ({ entry: item.webkitGetAsEntry?.(), file: item.getAsFile() }));
  const result: DroppedAssets = { files: [], emptyFolders: [], unreadable: [] };
  if (!items.some(({ entry }) => entry?.isDirectory)) {
    result.files = [...transfer.files].map(file => ({ file, folder: '' }));
    return result;
  }
  async function collect(entry: FileSystemEntry, folder: string) {
    try {
      if (entry.isFile) {
        const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
        result.files.push({ file, folder });
      } else if (entry.isDirectory) {
        const path = [folder, entry.name].filter(Boolean).join('/');
        const reader = (entry as FileSystemDirectoryEntry).createReader();
        let empty = true;
        while (true) {
          const entries = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
          if (!entries.length) break;
          empty = false;
          for (const child of entries) await collect(child, path);
        }
        if (empty) result.emptyFolders.push(path);
      }
    } catch {
      result.unreadable.push([folder, entry.name].filter(Boolean).join('/'));
    }
  }
  for (const { entry, file } of items) {
    if (entry) await collect(entry, '');
    else if (file) result.files.push({ file, folder: '' });
  }
  return result;
}

export function hasAssetDrag(transfer: DataTransfer) {
  return transfer.types.includes(assetDragMime)
    || (transfer.types.includes('Files') && Boolean(desktop?.fileDrag?.isActive?.()));
}

export function assetDropReferences(transfer: DataTransfer): Reference[] | undefined {
  const data = transfer.getData(assetDragMime);
  if (!data) {
    return transfer.files.length ? desktop?.fileDrag?.referencesFor?.(Array.from(transfer.files)) : undefined;
  }
  const parsed: unknown = JSON.parse(data);
  const refs: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
  if (!refs.length || !refs.every((ref): ref is Reference => typeof ref === 'object' && ref !== null
    && 'assetId' in ref && typeof ref.assetId === 'string' && 'versionId' in ref && typeof ref.versionId === 'string')) {
    throw new Error('无法读取这次拖入的素材引用。');
  }
  return refs;
}
