import { uiText, useLanguage } from './language.ts';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { Asset, Reference } from '../shared/contracts.ts';
import { formatForFilename, maxMarkdownBytes, mediaKind, mimeNames } from '../shared/media.ts';
import type { WhiteboardNode } from '../shared/whiteboard.ts';
import { mediaIcon } from './media-thumbnail.tsx';
import { PaneDialog } from './pane-dialog.tsx';
import { BoardMarkdown } from './whiteboard-markdown.tsx';
import { Icon } from './workspace-chrome.tsx';
import { decodeBoardBytes, type BoardMedia } from './whiteboard-media.ts';

export type BoardFile = Extract<WhiteboardNode, { type: 'file' }>;
export const boardFilePath = (asset: Asset) => [asset.folder, asset.latest.filename].filter(Boolean).join('/');

export function resolveBoardMedia(node: BoardFile, asset?: Asset): BoardMedia {
  const latest = asset?.latest;
  const current = !node.versionId || node.versionId === latest?.id;
  const mime = node.mime || (current ? latest?.mime : undefined) || formatForFilename(node.file)?.[1] || 'application/octet-stream';
  const url = node.data !== undefined || !asset || !latest ? undefined : current ? latest.fileUrl
    : `/api/projects/${encodeURIComponent(asset.projectId)}/assets/${encodeURIComponent(asset.id)}/versions/${encodeURIComponent(node.versionId!)}/file`;
  return { id: node.id, name: current && latest ? latest.filename : node.file.split(/[\\/]/).pop() || node.file,
    mime, url, data: node.data, pixel: node.pixel };
}

function previewType(mime: string) {
  if (/^image\/(?:png|jpeg|gif|webp|avif|bmp)$/.test(mime)) return 'image';
  if (/^video\/(?:mp4|webm|ogg)$/.test(mime)) return 'video';
  if (/^audio\/(?:mpeg|mp4|ogg|wav|x-wav|flac|webm|aac)$/.test(mime)) return 'audio';
  if (/^text\/(?:plain|markdown)$/.test(mime)) return 'text';
}

function TextExcerpt({ url, markdown, expanded }: { url: string; markdown: boolean; expanded: boolean }) {
  const [excerpt, setExcerpt] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      const limit = expanded ? maxMarkdownBytes : 4096;
      const res = await fetch(url, { signal: controller.signal, headers: { Range: `bytes=0-${limit - 1}` } });
      if (!res.ok || !res.body) return;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let remaining = limit, text = '';
      try {
        while (remaining > 0) {
          const { value, done } = await reader.read();
          if (done) break;
          const chunk = value.subarray(0, remaining);
          remaining -= chunk.byteLength;
          text += decoder.decode(chunk, { stream: true });
        }
        if (!controller.signal.aborted) setExcerpt(text + decoder.decode());
      } finally { await reader.cancel(); }
    })().catch(() => {});
    return () => controller.abort();
  }, [url, expanded]);
  return <div className={markdown ? 'wb-file-excerpt wb-text' : 'wb-file-excerpt'}
    data-scrollable={expanded || undefined} data-wb-control={expanded ? '' : undefined}
    tabIndex={expanded ? 0 : undefined} aria-label={expanded ? uiText('Markdown 阅读') : undefined}>{markdown ? <BoardMarkdown text={excerpt}/> : excerpt}</div>;
}

export const WhiteboardFileCard = memo(function WhiteboardFileCard({ node, asset, locateAsset, openAsset, onPreview, selected }: {
  node: BoardFile; asset?: Asset; selected?: boolean; locateAsset?(asset: Asset): void; openAsset?(ref: Reference): void; onPreview?(): void;
}) {
  useLanguage();
  const media = resolveBoardMedia(node, asset);
  const { mime, name: filename } = media;
  const preview = previewType(mime);
  const [attachment, setAttachment] = useState('');
  useEffect(() => {
    setAttachment('');
    if (node.data === undefined) return;
    const url = URL.createObjectURL(new Blob([decodeBoardBytes(node.data)], { type: preview ? mime : 'application/octet-stream' }));
    setAttachment(url);
    return () => URL.revokeObjectURL(url);
  }, [node.data, preview, mime]);
  const version = asset?.latest;
  const url = node.data !== undefined ? attachment : media.url;
  const thumb = url && mime !== 'image/gif' && version?.fileUrl === url ? version.thumbnailUrl : undefined;
  const format = mimeNames[mime] || filename.split('.').slice(1).pop()?.toUpperCase() || '文件';
  return <div className="wb-file-card" data-pixel={node.pixel || undefined}>
    <header><Icon name={mediaIcon(mime)} /><span title={node.file}>{filename}</span>
      {asset && locateAsset && <button type="button" className="plain-icon" title={uiText("在资源库中定位")} aria-label={uiText("在资源库中定位 {0}", filename)}
        onClick={() => locateAsset(asset)}><Icon name="folderLocate" /></button>}
      {onPreview && url && preview === 'image' && <button type="button" className="plain-icon" title={uiText('在白板中打开图片')} aria-label={uiText('在白板中打开图片')}
        onClick={onPreview}><Icon name="eye" /></button>}
      {asset && openAsset && ['image', 'model'].includes(mediaKind(mime) ?? '') && <button type="button" className="plain-icon" title={uiText("打开资源")} aria-label={uiText("打开资源 {0}", filename)}
        onClick={() => openAsset({ assetId: asset.id, versionId: node.versionId ?? asset.latest.id })}><Icon name="fullscreen" /></button>}
      {attachment && <a className="plain-icon" download={filename} href={attachment} title={uiText("下载附件")} aria-label={uiText("下载 {0}", filename)}><Icon name="download" /></a>}
    </header>
    <div className="wb-file-preview">
      {url && preview === 'image' ? <img src={thumb ?? url} alt={filename} draggable={false} loading="lazy" />
        : url && preview === 'video' ? <video controls preload="metadata" src={url} poster={thumb} />
        : url && preview === 'audio' ? <audio controls preload="none" src={url} />
        : url && preview === 'text' ? <TextExcerpt key={url} url={url} markdown={mime === 'text/markdown'} expanded={Boolean(selected)} />
        : thumb ? <img src={thumb} alt={filename} draggable={false} loading="lazy" />
        : <div className="wb-file-type"><Icon name={mediaIcon(mime)} /><span>{!url && node.data === undefined ? uiText("找不到项目文件") : format}</span></div>}
    </div>
  </div>;
});

export function WhiteboardFilePicker({ assets, onAsset, onLocal, onClose }: {
  assets: Asset[]; onAsset(asset: Asset): void; onLocal(): void; onClose(): void;
}) {
  const [query, setQuery] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const needle = query.trim().toLocaleLowerCase();
  const search = useMemo(() => assets.filter(asset => boardFilePath(asset).toLocaleLowerCase().includes(needle)
    || asset.name.toLocaleLowerCase().includes(needle)), [assets, needle]);
  return <PaneDialog dialogRef={dialog} className="wb-picker" aria-label={uiText("添加文件")} onClose={onClose}>
    <header>
      <strong>{uiText("添加文件")}</strong>
      <button type="button" className="plain-icon" aria-label={uiText("关闭")} title={uiText("关闭")} onClick={onClose}><Icon name="close" /></button>
    </header>
    <input autoFocus type="search" aria-label={uiText("搜索项目文件")} placeholder={uiText("搜索项目文件…")} value={query} onChange={e => setQuery(e.target.value)} />
    <div className="wb-picker-list">
      {search.map(asset => <button key={asset.id} type="button" onClick={() => onAsset(asset)} title={boardFilePath(asset)}>
        <Icon name={mediaIcon(asset.latest.mime)} /><span>{asset.latest.filename}{asset.folder && <small>{asset.folder}</small>}</span>
      </button>)}
      {!search.length && <p>{uiText("没有匹配的项目文件")}</p>}
    </div>
    <footer><button type="button" onClick={onLocal}><Icon name="upload" />{uiText("从电脑添加文件…")}</button></footer>
  </PaneDialog>;
}
