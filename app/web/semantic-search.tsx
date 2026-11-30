import { unlimitedDesktopAssets } from './desktop.ts';
import { uiText } from './language.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, Ref } from 'react';
import { formatForFilename, imageMimes, maxSearchImageBytes } from '../shared/media.ts';
import type { SemanticKind, SemanticResult } from '../shared/media.ts';
import { api, describeError, fileSize, json } from './api.ts';
import { Icon, ToolPopover } from './workspace-chrome.tsx';
import './semantic-search.css';

export interface SearchImage { name: string; dataUrl: string; bytes: number }

interface SearchOptions {
  path: string;
  input?: { text: string; image?: SearchImage };
  kind: SemanticKind;
  folder: string | null;
  assetIds?: string;
  assetRevision?: string;
  capabilitiesRevision: number;
  retry: number;
}

export function useSemanticSearch({ path, input, kind, folder, assetIds, assetRevision, capabilitiesRevision, retry }: SearchOptions) {
  const query = useMemo(() => input ? {
    text: input.text || undefined, image: input.image?.dataUrl.split(',', 2)[1], kind, folder: folder ?? undefined,
    assetIds: assetIds?.split(',').filter(Boolean),
  } : undefined, [input, kind, folder, assetIds, assetRevision, capabilitiesRevision, retry, path]);
  const revealKey = useMemo(() => query ? Symbol() : undefined, [query]);
  const lastRetry = useRef(0);
  const [response, setResponse] = useState<{ query: typeof query; result?: SemanticResult; error?: string }>();
  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function request(retryFailed = false) {
      try {
        const result = await api<SemanticResult>(path + '/semantic-search', {
          ...json('POST', { ...query, retryFailed: retryFailed || undefined }), signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setResponse({ query, result });
        if (result.pending) timer = setTimeout(() => void request(), 1250);
      } catch (cause) {
        if (!controller.signal.aborted) setResponse({ query, error: describeError(cause) });
      }
    }
    const retryFailed = retry > lastRetry.current;
    lastRetry.current = retry;
    if (retryFailed) void request(true);
    else timer = setTimeout(() => void request(), 260);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, path, retry]);
  const current = response?.query === query ? response : undefined;
  return { active: Boolean(query), pending: Boolean(query && (!current || current.result?.pending)), result: current?.result,
    error: current?.error, revealKey };
}

export function useSearchResultCount(total: number, key?: symbol) {
  const [reveal, setReveal] = useState<{ key: symbol; count: number }>();
  const gradual = key !== undefined && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  const count = gradual ? Math.min(total, reveal?.key === key ? reveal.count : 0) : total;
  useEffect(() => {
    if (!gradual || key === undefined || count >= total) return;
    // Give the first results individual steps and fill long, offscreen lists in larger batches.
    const single = count < 20;
    const next = Math.min(total, count + (single ? 1 : Math.ceil(total / 10)));
    const timer = setTimeout(() => setReveal({ key, count: next }), single ? 32 : 16);
    return () => clearTimeout(timer);
  }, [total, key, gradual, count]);
  return count;
}

const searchTrail = [
  { color: '#ffa498', opacity: 1 },
  { color: '#ffd093', opacity: .87 },
  { color: '#e2e699', opacity: .72 },
  { color: '#97e1bb', opacity: .55 },
  { color: '#8ecff4', opacity: .38 },
  { color: '#b3a5f2', opacity: .23 },
  { color: '#d69cdd', opacity: .11 },
];

const toggleGlowRadius = 96;

export function SearchEdgePulse({ className, searching }: { className: string; searching?: boolean }) {
  const samples = searchTrail.map(({ color, opacity }, index) =>
    <span className="search-edge-light" key={color} style={{ '--search-light-index': index, '--search-light-color': color, opacity } as CSSProperties} />);
  return <span className={className} data-searching={searching || undefined} aria-hidden="true">
    <span className="search-edge-track">
      <span className="search-edge-trail">{samples}</span>
      <span className="search-edge-trail">{samples}</span>
    </span>
  </span>;
}

export function SearchControls({ value, onValue, onClear, semantic: semanticSelected, onToggle, desktopPresentation, accuracy, onAccuracy, image, onImage, inputRef }: {
  value: string; onValue(value: string): void; onClear(): void; semantic: boolean; onToggle?(): void;
  desktopPresentation?: boolean;
  accuracy: number; onAccuracy(value: number): void;
  image?: SearchImage; onImage(value?: SearchImage): void;
  inputRef: Ref<HTMLInputElement>;
}) {
  const canToggle = Boolean(onToggle);
  const semantic = semanticSelected && (!desktopPresentation || canToggle);
  const request = useRef(0);
  const dragDepth = useRef(0);
  const composing = useRef(false);
  const toggleGlow = useRef<HTMLSpanElement>(null);
  const [composition, setComposition] = useState<string>();
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    request.current++;
    setError('');
    dragDepth.current = 0;
    setDragging(false);
  }, [semantic, image]);

  useEffect(() => {
    const glow = toggleGlow.current;
    if (semantic || !canToggle || !glow) return;

    const hideGlow = () => glow.removeAttribute('data-near');
    const moveGlow = ({ clientX, clientY, pointerType }: PointerEvent) => {
      if (pointerType !== 'mouse') { hideGlow(); return; }
      const { left, top, width, height } = glow.getBoundingClientRect();
      const x = clientX - left;
      const y = clientY - top;
      const lightX = Math.max(0, Math.min(width, x));
      const lightY = Math.max(0, Math.min(height, y));
      const distance = Math.hypot(x - lightX, y - lightY);
      if (!width || !height || distance >= toggleGlowRadius) { hideGlow(); return; }
      glow.style.setProperty('--search-toggle-pointer', `${lightX}px ${lightY}px`);
      glow.style.setProperty('--search-toggle-opacity', String(1 - distance / toggleGlowRadius));
      glow.setAttribute('data-near', '');
    };

    const root = document.documentElement;
    root.addEventListener('pointermove', moveGlow, { passive: true });
    root.addEventListener('pointerleave', hideGlow);
    window.addEventListener('blur', hideGlow);
    return () => {
      hideGlow();
      root.removeEventListener('pointermove', moveGlow);
      root.removeEventListener('pointerleave', hideGlow);
      window.removeEventListener('blur', hideGlow);
    };
  }, [semantic, canToggle]);

  function select(file?: File) {
    if (!file) return;
    const revision = ++request.current;
    const type = file.type || formatForFilename(file.name)?.[1] || '';
    if (!imageMimes.includes(type)) { setError('请选择 PNG、JPEG 或 WebP 图片。'); return; }
    if (!file.size || (!unlimitedDesktopAssets && file.size > maxSearchImageBytes)) { setError('请选择 4 MiB 以内的非空图片。'); return; }
    setError('');
    const reader = new FileReader();
    reader.onload = () => {
      if (revision !== request.current || typeof reader.result !== 'string') return;
      onImage({ name: file.name || uiText('剪贴板图片'), dataUrl: reader.result, bytes: file.size });
    };
    reader.onerror = () => { if (revision === request.current) setError('无法读取搜索图片。'); };
    reader.readAsDataURL(file.type ? file : new Blob([file], { type }));
  }

  return <div className="search-tools" data-dragging={dragging}>
    <div className="search-box" data-semantic={semantic || undefined} onDragEnter={event => {
      if (!semantic || !event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      dragDepth.current++;
      setDragging(true);
    }} onDragLeave={() => {
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (!dragDepth.current) setDragging(false);
    }} onDragOver={event => {
      if (!semantic || !event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = 'copy';
    }} onDrop={event => {
      if (!semantic || !event.dataTransfer.files.length) return;
      event.preventDefault();
      event.stopPropagation();
      dragDepth.current = 0;
      setDragging(false);
      select(event.dataTransfer.files[0]);
    }}>
      {(canToggle || desktopPresentation) && <button type="button" className="semantic-toggle" disabled={!canToggle}
        title={uiText(canToggle ? semantic ? '关闭 AI 模式' : '开启 AI 模式' : '当前不可用')} aria-label={uiText('AI 模式')} aria-pressed={semantic}
        onClick={onToggle ? () => { request.current++; onToggle(); } : undefined}>
        <Icon name="semantic" /><span className="semantic-toggle-label">{uiText("AI 模式")}</span>
        <span className="semantic-toggle-glow" ref={toggleGlow} aria-hidden="true" />
      </button>}
      {image && semantic && <button type="button" title={image.name} aria-label={uiText("移除搜索图片")} className="search-image-clear" onClick={() => {
        request.current++; setError(''); onImage();
      }}><img src={image.dataUrl} alt="" /><Icon name="close" /></button>}
      <input ref={inputRef} type="search" aria-label={uiText("搜索资源")}
        placeholder={semantic ? image ? uiText("添加文字描述…") : uiText("描述或粘贴图片…") : uiText("搜索资产、标签…")} value={composition ?? value} maxLength={1500}
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={event => {
          composing.current = false;
          setComposition(undefined);
          onValue(event.currentTarget.value);
        }}
        onChange={event => {
          if (composing.current) setComposition(event.currentTarget.value);
          else onValue(event.currentTarget.value);
        }}
        onPaste={event => {
          if (!semantic) return;
          const file = [...event.clipboardData.files].find(item => item.type.startsWith('image/'));
          if (file) { event.preventDefault(); select(file); }
        }} />
      {(composition ?? value).length > 0 && <button type="button" className="search-text-clear" title={uiText("清除搜索文字")} aria-label={uiText("清除搜索文字")} onClick={onClear}>
        <Icon name="close" />
      </button>}
      {semantic && <div className="semantic-search-settings">
        <ToolPopover label="" title={uiText("语义搜索设置")} icon="settings">
          {() => <label className="semantic-accuracy">
            <span>{uiText("匹配准确度")}</span><small aria-hidden="true">{accuracy}%</small>
            <input type="range" min="0" max="100" value={accuracy} aria-label={uiText("匹配准确度")}
              aria-valuetext={accuracy === 0 ? uiText("0%，显示全部") : `${accuracy}%`} onChange={event => onAccuracy(event.currentTarget.valueAsNumber)} />
            <small>{uiText("0% 显示全部")}</small><small>{uiText("100% 最严格")}</small>
          </label>}
        </ToolPopover>
      </div>}
      {semantic && <SearchEdgePulse className="search-edge-pulse search-edge-activation" />}
    </div>
    {dragging && <span className="search-drop-hint" aria-hidden="true">{uiText("松开图片以搜索相似资源")}</span>}
    {error && <p className="search-attachment-error error" role="alert">{uiText(error)}</p>}
  </div>;
}

function SearchImageCriterion({ image, clear }: { image: SearchImage; clear(): void }) {
  const preview = useRef<HTMLDialogElement>(null);
  const title = image.name + ' · ' + fileSize(image.bytes);
  return <>
    <span className="semantic-criterion semantic-image-criterion">
      <button type="button" className="semantic-image-open" aria-label={uiText("预览参考图 {0}", image.name)} aria-haspopup="dialog"
        title={title} onClick={() => preview.current?.showModal()}>
        <Icon name="semantic" className="semantic-criterion-icon" /><img src={image.dataUrl} alt="" /><span className="truncate">{image.name}</span>
      </button>
      <button type="button" className="semantic-image-remove" aria-label={uiText("清除参考图")} title={uiText("清除参考图")} onClick={clear}>
        <Icon name="close" />
      </button>
    </span>
    <dialog ref={preview} className="agent-image-dialog" aria-label={uiText("参考图预览")} closedby="any">
      <div className="agent-image-content">
        <header>
          <span className="truncate" title={title}>{title}</span>
          <button type="button" className="plain-icon" aria-label={uiText("关闭图片预览")} title={uiText("关闭图片预览")} onClick={() => preview.current?.close()}>
            <Icon name="close" />
          </button>
        </header>
        <div className="agent-image-stage checker semantic-image-stage">
          <img src={image.dataUrl} alt={image.name} draggable={false} loading="lazy" />
        </div>
      </div>
    </dialog>
  </>;
}

export function SemanticSearchCriteria({ text, image, onClearText, onClearImage }: {
  text: string; image?: SearchImage; onClearText(): void; onClearImage(): void;
}) {
  const description = text.trim();
  return <>
    {description && <button type="button" className="semantic-criterion" aria-label={uiText("清除搜索描述")} title={description} onClick={onClearText}>
      <Icon name="semantic" className="semantic-criterion-icon" /><span className="truncate">{description}</span><Icon name="close" />
    </button>}
    {image && <SearchImageCriterion image={image} clear={onClearImage} />}
  </>;
}

export function SemanticSearchFeedback({ search, count, matchingColor, belowAccuracy, onRetry, onSettings }: {
  search: ReturnType<typeof useSemanticSearch>; count: number;
  matchingColor: boolean; belowAccuracy: boolean;
  onRetry(): void; onSettings?: () => void;
}) {
  const { result, pending, error } = search;
  const indexingTotal = result ? result.total - (result.modelsWithoutPreview ?? 0) : 0;
  const indexed = result ? indexingTotal - result.pending - result.failed : 0;
  const message = pending ? result ? uiText('正在建立索引 · {0} / {1}', indexed, indexingTotal) : uiText('正在理解搜索内容…')
    : !error && !count && !matchingColor && uiText(belowAccuracy ? '没有达到当前匹配准确度的结果。'
      : result?.total ? '没有找到可匹配的素材。' : '当前范围内没有该类型的素材。');
  if (!search.active || !(message || error || result?.failed || result?.modelsWithoutPreview || result?.audioMetadataOnly)) return null;
  return <div className="semantic-search-feedback">
    {message && <span role="status">{message}</span>}
    {error && <div className="semantic-feedback" role="alert"><span>{uiText(error)}</span>
      <button type="button" className="plain" onClick={onRetry}>{uiText("重试")}</button>
      {onSettings && <button type="button" className="plain" onClick={onSettings}>{uiText("模型设置")}</button>}
    </div>}
    {!pending && Boolean(result?.failed) && <div className="semantic-feedback" role="status"><span>{result?.failed}{" " + uiText("项索引失败。")}</span>
      <button type="button" className="plain" onClick={onRetry}>{uiText("重建失败项")}</button>
    </div>}
    {Boolean(result?.modelsWithoutPreview) && <small className="semantic-feedback">{result?.modelsWithoutPreview}{" " + uiText("个模型暂无缩略图。生成缩略图后可用图片检索。")}</small>}
    {result?.audioMetadataOnly && <small className="semantic-feedback">{uiText("音频向量服务当前不可用，音频结果基于文件名和描述。")}</small>}
  </div>;
}
