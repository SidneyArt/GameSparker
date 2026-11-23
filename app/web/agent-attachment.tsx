import { uiText } from './language.ts';
import { useEffect, useId, useRef, useState } from 'react';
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

function AnnotationAttachment({ name, annotation, image, download }: {
  name: string; annotation: string; image?: string; download?: string;
}) {
  const tipId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const tooltip = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancelClose = () => clearTimeout(closeTimer.current);
  useEffect(() => () => clearTimeout(closeTimer.current), []);

  function show() {
    cancelClose();
    const button = trigger.current, tip = tooltip.current;
    if (!button || !tip || dialog.current?.open) return;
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
    if (!dialog.current?.open) dialog.current?.showModal();
  }

  return <>
    <button type="button" ref={trigger} className="attachment-name annotation-attachment-name" aria-label={uiText("查看画面批注 ") + name}
      aria-describedby={tipId} aria-haspopup={image ? 'dialog' : undefined}
      onFocus={show} onBlur={closeSoon} onPointerEnter={event => { if (event.pointerType === 'mouse') show(); }}
      onPointerLeave={closeSoon} onClick={image ? enlarge : show}>
      {image ? <img src={image} alt="" loading="lazy" /> : <Icon name="chat" />}
      <span className="truncate">{name}</span>
    </button>
    <div id={tipId} ref={tooltip} className="agent-stat-popover annotation-attachment-tooltip" role="tooltip" popover="auto"
      onPointerEnter={cancelClose} onPointerLeave={closeSoon}>{annotation}</div>
    {image && <dialog ref={dialog} className="agent-image-dialog" aria-label={uiText("画面批注图片预览")}
      onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
      <div className="agent-image-content">
        <header>
          <span className="truncate" title={name}>{name}</span>
          <div className="row annotation-image-actions">
            {download && <a className="button plain-icon" href={download} download={name} aria-label={uiText("下载批注图片")} title={uiText("下载批注图片")}><Icon name="download" /></a>}
            <button type="button" className="plain-icon" aria-label={uiText("关闭图片预览")} title={uiText("关闭图片预览")} onClick={() => dialog.current?.close()}><Icon name="close" /></button>
          </div>
        </header>
        <div className="agent-image-stage annotation-image-stage checker"><img src={image} alt={name} draggable={false} /></div>
      </div>
    </dialog>}
  </>;
}

export function AttachmentChip({ item, remove }: { item: DraftAttachment; remove(): void }) {
  const { file, annotation } = item;
  const [preview, setPreview] = useState<string>();
  useEffect(() => {
    if (!isAttachmentImage(file)) return;
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return <div className="reference-chip attachment-chip" title={annotation ? undefined : file.name}>
    {annotation ? <AnnotationAttachment name={file.name} annotation={annotation} image={preview} /> : <span className="attachment-name">
      {preview ? <img src={preview} alt="" onError={() => setPreview(undefined)} /> : <Icon name="document" />}
      <span className="truncate">{file.name}</span>
    </span>}
    <button type="button" aria-label={uiText("移除附件 ") + file.name} onClick={remove}><Icon name="close" /></button>
  </div>;
}

export function SentAttachment({ reference }: { reference: ReferenceSnapshot }) {
  const { name, version, annotation } = reference;
  const image = imageMimes.includes(version.mime) ? version.fileUrl : undefined;
  if (annotation) return <span className="attachment-download annotation-sent-attachment">
    <AnnotationAttachment name={name} annotation={annotation} image={image} download={image} />
    {!image && <a className="plain-icon" href={version.fileUrl} download={name} title={uiText("下载附件 ") + name} aria-label={uiText("下载附件 ") + name}><Icon name="download" /></a>}
  </span>;
  return <a className="button attachment-download" href={version.fileUrl} download={name} title={uiText("下载附件 ") + name}>
    {image ? <img src={image} alt="" loading="lazy" /> : <Icon name="document" />}
    <span className="truncate">{name}</span>
  </a>;
}
