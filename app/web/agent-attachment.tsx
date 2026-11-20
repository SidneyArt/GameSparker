import { useEffect, useState } from 'react';
import { formatForFilename, imageMimes } from '../shared/media.ts';
import { Icon } from './workspace-chrome.tsx';

export interface DraftAttachment {
  id: string;
  file: File;
}

export const isAttachmentImage = (file: File) =>
  imageMimes.includes(file.type) || imageMimes.includes(formatForFilename(file.name)?.[1] ?? '');

export function encodeAttachment({ id, file }: DraftAttachment) {
  return new Promise<{ id: string; filename: string; data: string }>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const value = reader.result;
      if (typeof value !== 'string') { reject(new Error('无法读取附件 ' + file.name)); return; }
      resolve({ id, filename: file.name, data: value.slice(value.indexOf(',') + 1) });
    };
    reader.onerror = () => reject(new Error('无法读取附件 ' + file.name));
    reader.readAsDataURL(file);
  });
}

export function AttachmentChip({ file, remove }: { file: File; remove(): void }) {
  const [preview, setPreview] = useState<string>();
  useEffect(() => {
    if (!isAttachmentImage(file)) return;
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return <div className="reference-chip attachment-chip" title={file.name}>
    <span className="attachment-name">
      {preview ? <img src={preview} alt="" onError={() => setPreview(undefined)} /> : <Icon name="document" />}
      <span className="truncate">{file.name}</span>
    </span>
    <button type="button" aria-label={'移除附件 ' + file.name} onClick={remove}><Icon name="close" /></button>
  </div>;
}
