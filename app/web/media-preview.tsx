import { lazy, Suspense, useEffect, useState } from 'react';
import type { Version } from '../shared/contracts.ts';
import { maxMarkdownBytes, mediaKind, mimeNames } from '../shared/media.ts';
import { describeError } from './api.ts';
import { Icon } from './workspace-chrome.tsx';

const ModelPreview = lazy(() => import('./model-preview.tsx'));
const MarkdownContent = lazy(async () => {
  const [{ default: Markdown }, { default: remarkGfm }] = await Promise.all([import('react-markdown'), import('remark-gfm')]);
  return { default: ({ source }: { source: string }) => <Markdown skipHtml remarkPlugins={[remarkGfm]}>{source}</Markdown> };
});

type SaveMarkdown = (source: string) => Promise<void>;

function MarkdownPreview({ version, save }: { version: Version; save?: SaveMarkdown }) {
  const [source, setSource] = useState<string>();
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const request = new AbortController();
    void fetch(version.fileUrl, { signal: request.signal }).then(async response => {
      if (!response.ok) throw new Error('无法加载 Markdown。');
      const text = await response.text();
      setSource(text);
      setDraft(text);
    }).catch(cause => { if (!request.signal.aborted) setError(describeError(cause)); });
    return () => request.abort();
  }, [version.fileUrl]);

  async function persist() {
    if (!save || saving) return;
    if (new Blob([draft]).size > maxMarkdownBytes) { setError('Markdown 文件上限为 2 MiB。'); return; }
    setError(''); setSaving(true);
    try { await save(draft); }
    catch (cause) { setError(describeError(cause)); }
    finally { setSaving(false); }
  }

  return <section className="markdown-preview" aria-label="Markdown 预览">
    {save && source !== undefined && <div className="preview-tools">
      <button className="plain" aria-pressed={!editing} onClick={() => setEditing(false)}>预览</button>
      <button className="plain" aria-pressed={editing} onClick={() => setEditing(true)}>编辑</button>
      {draft !== source && <button className="primary edge" disabled={saving} onClick={() => void persist()}>保存为新版本</button>}
    </div>}
    {error && <p className="empty-note error" role="alert">{error}</p>}
    {source === undefined ? !error && <p className="empty-note" role="status">正在读取 Markdown…</p> : editing
      ? <textarea className="markdown-editor" aria-label="Markdown 源文" spellCheck={false} disabled={saving} value={draft} onChange={event => setDraft(event.target.value)} />
      : <article className="markdown-content"><Suspense fallback={<p role="status">正在加载 Markdown 预览…</p>}><MarkdownContent source={draft} /></Suspense></article>}
  </section>;
}

export function MediaPreview({ version, comparing, versions, onCompare, onExit, saveMarkdown, saveModel, onModelPictures }: {
  version: Version; comparing: Version | null; versions: Version[];
  onCompare(version: Version): void; onExit(): void; saveMarkdown?: SaveMarkdown;
  onModelPictures?(version: Version, views: string[]): void;
  saveModel?(data: Blob, filename: string): Promise<void>;
}) {
  const kind = mediaKind(version.mime);
  const [error, setError] = useState(false);
  if (kind === 'model') return <Suspense fallback={<p className="empty-note" role="status">正在加载 3D 查看器…</p>}>
    <ModelPreview version={version} comparing={comparing} versions={versions} onCompare={onCompare} onExit={onExit} save={saveModel} onPictures={onModelPictures} />
  </Suspense>;
  if (kind === 'markdown') return <MarkdownPreview key={version.id} version={version} save={saveMarkdown} />;
  return <section className="time-media-preview" aria-label={kind === 'audio' ? '音频预览' : '视频预览'}>
    {kind === 'video' ? <video src={version.fileUrl} controls preload="metadata" playsInline onError={() => setError(true)} />
      : <><Icon name="music" /><strong>{version.filename}</strong><small>{mimeNames[version.mime]}</small>
        <audio src={version.fileUrl} controls preload="metadata" onError={() => setError(true)} /></>}
    {error && <p className="error" role="alert">当前播放器无法解码此文件。<a href={version.fileUrl + '?download=1'}>下载原文件</a></p>}
  </section>;
}
