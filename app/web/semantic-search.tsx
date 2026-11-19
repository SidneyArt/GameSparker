import { useEffect, useRef, useState } from 'react';
import type { Ref } from 'react';
import { maxSearchImageBytes, mediaLabels } from '../shared/media.ts';
import type { SemanticKind, SemanticResult } from '../shared/media.ts';
import { api, describeError, json } from './api.ts';
import { Icon } from './workspace-chrome.tsx';

export interface SearchImage { name: string; dataUrl: string }

export function useSemanticSearch(path: string, enabled: boolean, text: string, image: SearchImage | undefined, kind: SemanticKind, folder: string | null, retry: number) {
  const active = enabled && Boolean(text.trim() || image);
  const key = active ? JSON.stringify([path, text.trim(), image?.dataUrl, kind, folder, retry]) : '';
  const [response, setResponse] = useState<{ key: string; result?: SemanticResult; error?: string }>();
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function request() {
      try {
        const result = await api<SemanticResult>(path + '/semantic-search', { ...json('POST', {
          text: text.trim() || undefined, image: image?.dataUrl.split(',', 2)[1], kind, folder: folder ?? undefined,
        }), signal: controller.signal });
        if (controller.signal.aborted) return;
        setResponse({ key, result });
        if (result.pending) timer = setTimeout(() => void request(), 950);
      } catch (cause) {
        if (!controller.signal.aborted) setResponse({ key, error: describeError(cause) });
      }
    }
    timer = setTimeout(() => void request(), 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [key, path, text, image, kind, folder]);
  const current = response?.key === key ? response : undefined;
  return { active, pending: Boolean(active && (!current || current.result?.pending)), result: current?.result, error: current?.error };
}

export function SearchControls({ value, onValue, semantic, onToggle, image, onImage, kind, onKind, inputRef }: {
  value: string; onValue(value: string): void; semantic: boolean; onToggle(): void;
  image?: SearchImage; onImage(value?: SearchImage): void; kind: SemanticKind; onKind(value: SemanticKind): void;
  inputRef: Ref<HTMLInputElement>;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const request = useRef(0);
  const [error, setError] = useState('');
  useEffect(() => {
    request.current++;
    if (!semantic) setError('');
  }, [semantic]);

  function select(file?: File) {
    if (!file) return;
    if (!/^image\/(?:png|jpeg|webp)$/.test(file.type)) { setError('请选择 PNG、JPEG 或 WebP 图片。'); return; }
    if (file.size > maxSearchImageBytes) { setError('搜索图片上限为 4 MiB。'); return; }
    setError('');
    const revision = ++request.current;
    const reader = new FileReader();
    reader.onload = () => {
      if (revision !== request.current || typeof reader.result !== 'string') return;
      onImage({ name: file.name, dataUrl: reader.result });
      if (kind === 'audio' || kind === 'markdown') onKind('all');
    };
    reader.onerror = () => { if (revision === request.current) setError('无法读取搜索图片。'); };
    reader.readAsDataURL(file);
  }

  return <div className="search-tools">
    {semantic && <select className="semantic-kind" aria-label="语义搜索类型" value={kind} onChange={event => onKind(event.target.value as SemanticKind)}>
      <option value="all">{image ? '视觉资源' : '全部类型'}</option>
      {Object.entries(mediaLabels).filter(([key]) => !image || key === 'image' || key === 'video' || key === 'model')
        .map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select>}
    <button type="button" className="plain-icon semantic-toggle" title="语义搜索" aria-label="语义搜索"
      aria-pressed={semantic} onClick={onToggle}><Icon name="semantic" /></button>
    <div className="search-box" onDragOver={event => {
      if (semantic && event.dataTransfer.types.includes('Files')) event.preventDefault();
    }} onDrop={event => {
      if (!semantic || !event.dataTransfer.files.length) return;
      event.preventDefault();
      select(event.dataTransfer.files[0]);
    }}>
      {image && semantic ? <button type="button" title={image.name} aria-label="移除搜索图片" className="search-image-clear" onClick={() => {
        request.current++; setError(''); onImage();
      }}><img src={image.dataUrl} alt="" /><Icon name="close" /></button> : <Icon name="search" />}
      <input ref={inputRef} type="search" aria-label="搜索资源"
        placeholder={semantic ? '描述素材或粘贴图片…' : '搜索资产、标签…'} value={value} maxLength={1500}
        onChange={event => onValue(event.target.value)}
        onPaste={event => {
          if (!semantic) return;
          const file = [...event.clipboardData.files].find(item => item.type.startsWith('image/'));
          if (file) { event.preventDefault(); select(file); }
        }} />
      {semantic && <button type="button" className="search-image-pick" title="上传图片搜索" aria-label="上传图片搜索" onClick={() => picker.current?.click()}><Icon name="image" /></button>}
    </div>
    <input type="file" ref={picker} accept="image/png,image/jpeg,image/webp" hidden onChange={event => { select(event.target.files?.[0]); event.target.value = ''; }} />
    {error && <p className="search-attachment-error error" role="alert">{error}</p>}
  </div>;
}
