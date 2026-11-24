import { uiText } from './language.ts';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ReferenceSnapshot } from '../shared/contracts.ts';
import { formatForFilename, imageMimes } from '../shared/media.ts';
import { Icon } from './workspace-chrome.tsx';

export interface DraftAttachment {
  id: string;
  file: File;
  annotation?: string;
}

export const isAttachmentImage = (file: File) => imageMimes.includes(file.type)
  || imageMimes.includes(formatForFilename(file.name)?.[1] ?? '');

export async function encodeAttachment({ id, file, annotation }: DraftAttachment) {
  return { id, filename: file.name, data: await readAttachmentData(file), ...(annotation && { annotation }) };
}

export function readAttachmentData(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const value = reader.result;
      if (typeof value !== 'string') { reject(new Error(uiText('无法读取附件 {0}', file.name))); return; }
      resolve(value.slice(value.indexOf(',') + 1));
    };
    reader.onerror = () => reject(new Error(uiText('无法读取附件 {0}', file.name)));
    reader.readAsDataURL(file);
  });
}

export type AttachmentImage = { name: string; source: string | File; download?: string };
type OpenImage = (image: AttachmentImage) => void;

export function AttachmentImageDialog({ preview, close }: { preview: AttachmentImage; close(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [fileUrl, setFileUrl] = useState<string>();
  useEffect(() => {
    if (typeof preview.source === 'string') return;
    const url = URL.createObjectURL(preview.source);
    setFileUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [preview.source]);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const src = typeof preview.source === 'string' ? preview.source : fileUrl;
  return createPortal(<dialog ref={dialog} className="agent-image-dialog" aria-label={uiText("图片预览")} onClose={close}
    onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
    <div className="agent-image-content">
      <header>
        <span className="truncate" title={preview.name}>{preview.name}</span>
        <div className="row annotation-image-actions">
          {preview.download && <a className="button plain-icon" href={preview.download} download={preview.name} aria-label={uiText("下载附件 ") + preview.name}><Icon name="download" /></a>}
          <button type="button" className="plain-icon" aria-label={uiText("关闭图片预览")} onClick={() => dialog.current?.close()}><Icon name="close" /></button>
        </div>
      </header>
      <div className="agent-image-stage annotation-image-stage checker">{src && <img src={src} alt={preview.name} draggable={false} />}</div>
    </div>
  </dialog>, document.body);
}

function PreviewAttachment({ name, annotation, image, onOpen, onImageError }: {
  name: string; annotation?: string; image?: string; onOpen(): void; onImageError?(): void;
}) {
  const tipId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const tooltip = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancelClose = () => clearTimeout(closeTimer.current);
  useEffect(() => () => clearTimeout(closeTimer.current), []);

  function show() {
    cancelClose();
    const button = trigger.current, tip = tooltip.current;
    if (!button || !tip || document.querySelector("dialog[open]")) return;
    const anchor = button.getBoundingClientRect();
    const above = anchor.top >= innerHeight - anchor.bottom;
    const room = above ? anchor.top : innerHeight - anchor.bottom;
    const pane = button.closest('.assistant-panel')?.getBoundingClientRect();
    const left = Math.max(0, pane?.left ?? 0) + 8;
    const right = Math.min(innerWidth, pane?.right ?? innerWidth) - 8;
    const width = Math.min(360, right - left);
    tip.style.width = width + 'px';
    tip.style.left = Math.min(Math.max(anchor.left, left), right - width) + 'px';
    tip.style.top = above ? 'auto' : anchor.bottom + 5 + 'px';
    tip.style.bottom = above ? innerHeight - anchor.top + 5 + 'px' : 'auto';
    tip.style.maxHeight = Math.min(room - 13, 260) + 'px';
    if (!tip.matches(':popover-open')) tip.showPopover();
  }
  function closeSoon() {
    cancelClose();
    closeTimer.current = setTimeout(() => {
      if (!trigger.current?.matches(':focus-visible')) tooltip.current?.hidePopover();
    }, 160);
  }
  function enlarge() {
    cancelClose();
    tooltip.current?.hidePopover();
    onOpen();
  }

  return <>
    <button type="button" ref={trigger} className="attachment-name annotation-attachment-name" aria-label={annotation ? uiText("查看画面批注 ") + name : uiText("图片预览") + " · " + name}
      aria-describedby={annotation ? tipId : undefined} aria-haspopup={image ? 'dialog' : undefined}
      onFocus={show} onBlur={closeSoon} onPointerEnter={event => { if (event.pointerType === 'mouse') show(); }}
      onPointerLeave={closeSoon} onClick={image ? enlarge : show}>
      {image ? <img src={image} alt="" loading="lazy" onError={onImageError} /> : <Icon name="chat" />}
      <span className="truncate">{name}</span>
    </button>
    {annotation && <div id={tipId} ref={tooltip} className="agent-stat-popover annotation-attachment-tooltip" role="tooltip" popover="auto"
      onPointerEnter={cancelClose} onPointerLeave={closeSoon}>{annotation}</div>}
  </>;
}

export function AttachmentChip({ item, remove, onPreview }: { item: DraftAttachment; remove?(): void; onPreview: OpenImage }) {
  const { file, annotation } = item;
  const [preview, setPreview] = useState<string>();
  useEffect(() => {
    if (!isAttachmentImage(file)) return;
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return <div className={remove ? "reference-chip attachment-chip" : "attachment-download annotation-sent-attachment"} title={annotation ? undefined : file.name}>
    {annotation || preview ? <PreviewAttachment name={file.name} annotation={annotation} image={preview} onOpen={() => onPreview({ name: file.name, source: file })} onImageError={() => setPreview(undefined)} /> : <span className="attachment-name">
      <Icon name="document" />
      <span className="truncate">{file.name}</span>
    </span>}
    {remove && <button type="button" aria-label={uiText("移除附件 ") + file.name} onClick={remove}><Icon name="close" /></button>}
  </div>;
}

export function SentAttachment({ reference, onPreview }: { reference: ReferenceSnapshot; onPreview: OpenImage }) {
  const { name, version, annotation } = reference;
  const image = imageMimes.includes(version.mime) ? version.fileUrl : undefined;
  if (annotation || image) return <span className="attachment-download annotation-sent-attachment">
    <PreviewAttachment name={name} annotation={annotation} image={image} onOpen={() => { if (image) onPreview({ name, source: image, download: image }); }} />
    {!image && <a className="plain-icon" href={version.fileUrl} download={name} title={uiText("下载附件 ") + name} aria-label={uiText("下载附件 ") + name}><Icon name="download" /></a>}
  </span>;
  return <a className="button attachment-download" href={version.fileUrl} download={name} title={uiText("下载附件 ") + name}>
    <Icon name="document" />
    <span className="truncate">{name}</span>
  </a>;
}
