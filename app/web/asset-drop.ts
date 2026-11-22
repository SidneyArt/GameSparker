import type { Reference } from '../shared/contracts.ts';
import { desktop } from './desktop.ts';

export const assetDragMime = 'application/x-gamesparker-ref';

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
