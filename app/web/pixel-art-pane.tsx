import { uiText } from './language.ts';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { flushSync } from 'react-dom';
import { mimeNames } from '../shared/media.ts';
import { maxProjectPath, validProjectNamePart } from '../shared/project-paths.ts';
import { describeError, operationId } from './api.ts';
import { pixelArtAlgorithms } from './pixel-art-engine.ts';
import type { PixelArtAlgorithm, PixelArtPalette, PixelArtResult, PixelArtWorkerReply, PixelArtWorkerRequest } from './pixel-art-engine.ts';
import { Icon, ToolPopover } from './workspace-chrome.tsx';
import './pixel-art-pane.css';

export interface PixelArtSource { url: string; filename: string; folder: string; mime: string }

type LoadedImage = {
  url: string; worker: Worker; preview: string; width: number; height: number; minBlock: number; maxBlock: number;
};
type Conversion = { image: LoadedImage; settings: string; result: PixelArtResult };
type SaveAction = 'overwrite' | 'new';
type SaveAttempt = { result: PixelArtResult; filename: string; folder: string; mime: string; id: string; file?: File };

const maxBytes = 24 * 1024 ** 2;
const maxDimension = 4096;
const maxOutputPixels = 1024 ** 2;
const supportedImage = /\.(?:png|jpe?g|webp)$/i;
const paletteSizes = [4, 8, 16, 32, 64] as const;
const algorithmKey = 'gamesparker-pixel-art-algorithm';
const algorithmFavoritesKey = 'gamesparker-pixel-art-favorites';

function knownAlgorithm(value: unknown): value is PixelArtAlgorithm {
  return pixelArtAlgorithms.some(option => option.id === value);
}

function lastAlgorithm(): PixelArtAlgorithm {
  try {
    const value = localStorage.getItem(algorithmKey);
    if (knownAlgorithm(value)) return value;
  } catch {}
  return 'average';
}

function readAlgorithmFavorites(): PixelArtAlgorithm[] | undefined {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(algorithmFavoritesKey) ?? '[]');
    return Array.isArray(value) ? [...new Set(value.filter(knownAlgorithm))] : [];
  } catch {}
}

function PixelAlgorithmOptions({ algorithm, select }: { algorithm: PixelArtAlgorithm; select(next: PixelArtAlgorithm): void }) {
  const [favorites, setFavorites] = useState(() => readAlgorithmFavorites() ?? []);
  const ordered = [...pixelArtAlgorithms].sort((a, b) => Number(favorites.includes(b.id)) - Number(favorites.includes(a.id)));

  function toggle(id: PixelArtAlgorithm) {
    const current = readAlgorithmFavorites() ?? favorites;
    const next = current.includes(id) ? current.filter(item => item !== id) : [...current, id];
    try { localStorage.setItem(algorithmFavoritesKey, JSON.stringify(next)); } catch {}
    setFavorites(next);
  }

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (!event.key || event.key === algorithmFavoritesKey) setFavorites(readAlgorithmFavorites() ?? []);
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);

  return <div className="pixel-art-algorithm-options" role="group" aria-label={uiText("像素化算法列表")}>
    {ordered.map(({ id, label, note }) => {
      const favorite = favorites.includes(id), active = algorithm === id;
      const starLabel = (favorite ? uiText('取消收藏 ') : uiText('收藏 ')) + uiText(label);
      return <div key={id} className="pixel-art-algorithm-row" data-selected={active}>
        <button type="button" className="pixel-art-algorithm-choice" aria-label={uiText(label)} aria-pressed={active} onClick={() => select(id)}>
          <span><span>{uiText(label)}</span><small>{note && uiText(note)}</small></span>
          {active && <Icon name="check" />}
        </button>
        <button type="button" className="pixel-art-algorithm-favorite" aria-label={starLabel} title={starLabel} aria-pressed={favorite} onClick={event => {
          const star = event.currentTarget, focused = document.activeElement === star;
          flushSync(() => toggle(id));
          if (focused) star.focus({ preventScroll: true });
          if (!favorite) star.scrollIntoView({ block: 'nearest' });
        }}><Icon name="star" /></button>
      </div>;
    })}
  </div>;
}

async function readSource(url: string, signal: AbortSignal) {
  const assetUrl = new URL(url, location.href);
  if (assetUrl.origin !== location.origin) throw new Error('无法读取此项目素材。');
  const response = await fetch(assetUrl, { credentials: 'same-origin', redirect: 'error', signal });
  if (!response.ok) throw new Error('无法读取此项目素材。');
  if (Number(response.headers.get('content-length')) > maxBytes) throw new Error('请选择不超过 24 MiB 的图片。');
  return response.blob();
}

function minimumBlock(width: number, height: number) {
  let size = Math.max(1, Math.floor(Math.sqrt(width * height / maxOutputPixels)));
  while (Math.ceil(width / size) * Math.ceil(height / size) > maxOutputPixels) size++;
  return size;
}

function PixelPreview({ result }: { result?: PixelArtResult }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    if (!result || !canvas.current) return;
    const { width, height, data } = result;
    canvas.current.width = width;
    canvas.current.height = height;
    canvas.current.getContext('2d')?.putImageData(new ImageData(data, width, height), 0, 0);
  }, [result]);
  return result ? <canvas ref={canvas} role="img" aria-label={uiText("转换结果预览")} /> : null;
}

async function encodeImage(result: PixelArtResult, filename: string, mime: string) {
  const canvas = document.createElement('canvas');
  canvas.width = result.width;
  canvas.height = result.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('无法生成图片文件。');
  context.putImageData(new ImageData(result.data, result.width, result.height), 0, 0);
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, mime, 1));
  if (blob?.type !== mime) throw new Error('无法生成 ' + (mimeNames[mime] ?? '该格式的') + ' 图片。');
  return new File([blob], filename, { type: blob.type });
}

export function PixelArtPane({ source: { url, filename: sourceFilename, folder, mime }, canSave, save, overwrite, close }: {
  source: PixelArtSource; canSave: boolean;
  save(file: File, folder: string, operation: string): Promise<void>;
  overwrite?(file: File, operation: string): Promise<void>;
  close(): void;
}) {
  const nextConversion = useRef(0);
  const saveAttempts = useRef<Partial<Record<SaveAction, SaveAttempt>>>({});
  const confirm = useRef<HTMLDialogElement>(null);
  const confirmTitle = useId();
  const confirmDescription = useId();
  const [loaded, setLoaded] = useState<LoadedImage>();
  const [converted, setConverted] = useState<Conversion>();
  const [filename, setFilename] = useState('');
  const [pixelSize, setPixelSize] = useState(8);
  const [pixelSizeDraft, setPixelSizeDraft] = useState<string>();
  const [compareMode, setCompareMode] = useState<'split' | 'wipe'>('split');
  const [divider, setDivider] = useState(50);
  const [algorithm, setAlgorithm] = useState(lastAlgorithm);
  const [palette, setPalette] = useState<PixelArtPalette>(16);
  const [dither, setDither] = useState(true);
  const [loadingError, setLoadingError] = useState('');
  const [renderError, setRenderError] = useState('');
  const [saving, setSaving] = useState<SaveAction>();
  const [saved, setSaved] = useState<Partial<Record<SaveAction, SaveAttempt>>>({});
  const [saveError, setSaveError] = useState<{ action: SaveAction; attempt: SaveAttempt; message: string }>();
  const image = loaded?.url === url ? loaded : undefined;
  const settings = JSON.stringify([pixelSize, palette, dither, algorithm]);
  const preview = converted?.image === image ? converted?.result : undefined;
  const result = converted?.settings === settings ? preview : undefined;
  const exportedName = filename.trim().replace(/\.png$/i, '') + '.png';
  const validName = validProjectNamePart(exportedName) && [folder, exportedName].filter(Boolean).join('/').length <= maxProjectPath;
  const matchesResult = (action: SaveAction, attempt?: SaveAttempt): attempt is SaveAttempt =>
    Boolean(attempt && attempt.result === result && attempt.folder === folder &&
      attempt.filename === (action === 'overwrite' ? sourceFilename : exportedName) &&
      attempt.mime === (action === 'overwrite' ? mime : 'image/png'));
  const savedNew = matchesResult('new', saved.new) ? saved.new : undefined;
  const canOverwrite = Boolean(canSave && overwrite && result && !saving && !matchesResult('overwrite', saved.overwrite));
  const canSaveAs = Boolean(canSave && result && validName && !saving && !savedNew);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let worker: Worker | undefined;
    let previewUrl: string | undefined;
    setLoadingError('');
    setRenderError('');
    setLoaded(undefined);
    setConverted(undefined);
    setSaved({});
    setSaveError(undefined);
    setPixelSizeDraft(undefined);
    saveAttempts.current = {};

    async function load() {
      const blob = await readSource(url, signal);
      signal.throwIfAborted();
      if (blob.size > maxBytes) throw new Error('请选择不超过 24 MiB 的图片。');
      const bitmap = await createImageBitmap(blob).catch(() => {
        throw new Error('无法读取当前图片。');
      });
      try {
        signal.throwIfAborted();
        const { width, height } = bitmap;
        if (Math.max(width, height) > maxDimension) throw new Error('图片的宽和高需在 4096 px 以内。');
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) throw new Error('无法读取图片像素。');
        ctx.drawImage(bitmap, 0, 0);
        const { data } = ctx.getImageData(0, 0, width, height);
        worker = new Worker(new URL('./pixel-art-worker.ts', import.meta.url), { type: 'module' });
        worker.addEventListener('error', () => { if (!signal.aborted) setRenderError('像素转换暂时不可用。'); });
        const message: PixelArtWorkerRequest = { type: 'source', source: { data, width, height } };
        worker.postMessage(message, [data.buffer]);
        previewUrl = URL.createObjectURL(blob);
        const minBlock = minimumBlock(width, height);
        const maxBlock = Math.min(128, Math.max(width, height));
        setLoaded({ url, worker, preview: previewUrl, width, height, minBlock, maxBlock });
        setPixelSize(Math.max(minBlock, Math.min(maxBlock, Math.round(Math.max(width, height) / 48))));
        setFilename((sourceFilename.replace(supportedImage, '') || '图片').slice(0, 209) + '-pixel');
      } finally { bitmap.close(); }
    }
    void load().catch(error => { if (!signal.aborted) setLoadingError(describeError(error)); });
    return () => {
      controller.abort();
      worker?.terminate();
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [url, sourceFilename]);

  useEffect(() => {
    if (!image) return;
    const currentImage = image, { worker } = currentImage;
    const id = ++nextConversion.current;
    function receive(event: MessageEvent<PixelArtWorkerReply>) {
      if (event.data.id !== id) return;
      if ('error' in event.data) setRenderError(event.data.error);
      else setConverted({ image: currentImage, settings, result: event.data.result });
    }
    worker.addEventListener('message', receive);
    setRenderError('');
    // Let rapid changes settle before posting the next conversion.
    const timer = setTimeout(() => {
      const message: PixelArtWorkerRequest = { type: 'convert', id, options: { pixelSize, palette, dither, algorithm } };
      worker.postMessage(message);
    }, 75);
    return () => {
      clearTimeout(timer);
      worker.removeEventListener('message', receive);
    };
  }, [image, settings, pixelSize, palette, dither, algorithm]);

  function changeAlgorithm(next: PixelArtAlgorithm) {
    setAlgorithm(next);
    try { localStorage.setItem(algorithmKey, next); } catch {}
  }

  function commitPixelSize(value: number) {
    if (image && Number.isFinite(value)) {
      setPixelSize(Math.max(image.minBlock, Math.min(image.maxBlock, Math.round(value))));
    }
    setPixelSizeDraft(undefined);
  }

  async function saveImage(action: SaveAction) {
    if (!result || !(action === 'overwrite' ? canOverwrite : canSaveAs)) return;
    const previous = saveAttempts.current[action];
    const attempt: SaveAttempt = matchesResult(action, previous) ? previous : {
      result, folder, id: operationId(),
      filename: action === 'overwrite' ? sourceFilename : exportedName,
      mime: action === 'overwrite' ? mime : 'image/png',
    };
    saveAttempts.current[action] = attempt;
    setSaving(action);
    setSaveError(undefined);
    try {
      const file = attempt.file ??= await encodeImage(result, attempt.filename, attempt.mime);
      if (action === 'overwrite') await overwrite!(file, attempt.id);
      else await save(file, attempt.folder, attempt.id);
      setSaved(previous => ({ ...previous, [action]: attempt }));
    } catch (error) { setSaveError({ action, attempt, message: describeError(error) }); }
    finally { setSaving(undefined); }
  }

  const saveProblem = saveError && matchesResult(saveError.action, saveError.attempt) ? saveError.message : undefined;
  const problem = loadingError || renderError || saveProblem;
  const dimensions = preview ? `${preview.width} × ${preview.height}` : '';
  const sizeDisabled = Boolean(saving || (image && image.minBlock === image.maxBlock));
  const processing = !result && !renderError;
  const progress = processing && <span className="pixel-art-processing" role="status">{uiText("正在转换…")}</span>;
  return <section className="pixel-art-pane" aria-label={uiText("像素风格处理工具")}>
    <header className="pixel-art-header">
      <button type="button" className="outline-control" onClick={close}>
        <Icon name="arrow" className="back-arrow" />{uiText("返回原图预览")}</button>
      <h2>{uiText("像素风格处理工具")}</h2>
    </header>
    {image ? <>
      <div className="pixel-art-controls">
        <fieldset className="pixel-art-algorithm" disabled={Boolean(saving)}>
          <span>{uiText("算法")}</span>
          <ToolPopover label={uiText(pixelArtAlgorithms.find(option => option.id === algorithm)?.label ?? pixelArtAlgorithms[0].label)}
            title={uiText("像素化算法")} tooltip={uiText("选择像素化算法")} menuWidth={286}>
            {(closeMenu, open) => open && <PixelAlgorithmOptions algorithm={algorithm} select={next => { closeMenu(); changeAlgorithm(next); }} />}
          </ToolPopover>
        </fieldset>
        <div className="pixel-art-block">
          <span>{uiText("像素块大小")}</span>
          <input type="range" aria-label={uiText("像素块大小")} min={image.minBlock} max={image.maxBlock} value={pixelSize} disabled={sizeDisabled}
            onChange={event => { setPixelSizeDraft(undefined); setPixelSize(event.currentTarget.valueAsNumber); }} />
          <span className="pixel-art-block-value">
            <input type="number" inputMode="numeric" aria-label={uiText("像素块大小（像素）")} min={image.minBlock} max={image.maxBlock} step={1}
              value={pixelSizeDraft ?? pixelSize} disabled={sizeDisabled} onChange={event => {
                const input = event.currentTarget;
                setPixelSizeDraft(input.value);
                if (input.validity.valid && Number.isInteger(input.valueAsNumber)) setPixelSize(input.valueAsNumber);
              }} onBlur={event => commitPixelSize(event.currentTarget.valueAsNumber)} onKeyDown={event => {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                commitPixelSize(event.currentTarget.valueAsNumber);
              }} />
            <span aria-hidden="true">px</span>
          </span>
        </div>
        <div className="pixel-art-color-options">
          <label className="pixel-art-palette">{uiText("色板")}<select aria-label={uiText("色板")} value={palette} disabled={Boolean(saving)} onChange={event =>
            setPalette(event.target.value === 'original' ? 'original' : Number(event.target.value) as PixelArtPalette)}>
            {paletteSizes.map(count => <option key={count} value={count}>{uiText("自动 ·") + " "}{count}{" " + uiText("色")}</option>)}
            <option value="original">{uiText("保留颜色")}</option>
          </select></label>
          <label className="pixel-art-dither"><input type="checkbox" checked={dither} disabled={Boolean(saving) || palette === 'original'}
            onChange={event => setDither(event.target.checked)} />{uiText("抖动")}</label>
        </div>
        <div className="pixel-art-modes" role="group" aria-label={uiText("对比模式")}>
          <button type="button" aria-pressed={compareMode === 'split'} onClick={() => setCompareMode('split')}>{uiText("并排")}</button>
          <button type="button" aria-pressed={compareMode === 'wipe'} onClick={() => setCompareMode('wipe')}>{uiText("滑动对比")}</button>
        </div>
      </div>
      <div className="pixel-art-comparison" data-mode={compareMode}>
        {compareMode === 'split' ? <>
          <figure>
            <figcaption><strong>{uiText("原图")}</strong><small>{image.width} × {image.height}</small></figcaption>
            <div className="pixel-art-view checker"><img src={image.preview} alt={uiText("原图预览")} draggable={false} /></div>
          </figure>
          <figure>
            <figcaption><strong>{uiText("转换结果")}</strong><small>{dimensions}</small></figcaption>
            <div className="pixel-art-view checker" aria-busy={processing}>
              <PixelPreview result={preview} />
              {progress}
            </div>
          </figure>
        </> : <figure>
          <figcaption className="pixel-art-wipe-caption">
            <span><strong>{uiText("原图")}</strong><small>{image.width} × {image.height}</small></span>
            <span><strong>{uiText("转换结果")}</strong><small>{dimensions}</small></span>
          </figcaption>
          <div className="pixel-art-view checker pixel-art-wipe-stage" aria-busy={processing}>
            <div className="pixel-art-wipe-frame" style={{ '--pixel-art-aspect': image.width / image.height, '--pixel-art-split': `${divider}%` } as CSSProperties}>
              <div className="pixel-art-wipe-source"><img src={image.preview} alt={uiText("原图预览")} draggable={false} /></div>
              <div className="pixel-art-wipe-result"><PixelPreview result={preview} /></div>
              <input type="range" className="pixel-art-divider-range" aria-label={uiText("对比分割线")} min="0" max="100" value={divider}
                aria-valuetext={uiText("原图 {0}%，转换结果 {1}%", divider, 100 - divider)} onChange={event => setDivider(event.currentTarget.valueAsNumber)} />
              <div className="pixel-art-divider" aria-hidden="true"><Icon name="split" /></div>
            </div>
            {progress}
          </div>
        </figure>}
      </div>
      {canSave && <footer className="pixel-art-footer">
        <label>{uiText("新图片文件名") + " "}<input aria-label={uiText("新图片文件名")} value={filename} maxLength={226} disabled={Boolean(saving)} onChange={event => setFilename(event.target.value)} /><span>.png</span></label>
        <span className="pixel-art-folder" title={folder || uiText("项目根目录")}>
          <Icon name="folder" /><span className="truncate">{folder.split('/').at(-1) || uiText("项目根目录")}</span>
        </span>
        <div className="pixel-art-save-actions">
          <button type="button" disabled={!canOverwrite} title={!overwrite ? uiText("请打开最新版本后再覆盖图片。") : undefined}
            onClick={() => confirm.current?.showModal()}>{uiText("保存图片")}</button>
          <button type="button" className="primary" disabled={!canSaveAs} onClick={() => void saveImage('new')}>{uiText("保存为新图片")}</button>
        </div>
      </footer>}
      {canSave && <dialog className="modal pixel-art-save-confirm" ref={confirm} aria-labelledby={confirmTitle} aria-describedby={confirmDescription}>
        <h3 id={confirmTitle}>{uiText("确认覆盖图片")}</h3>
        <p id={confirmDescription}>{uiText("转换结果将替换「")}<strong>{sourceFilename}</strong>{uiText("」的当前内容，保留文件名和格式。")}</p>
        <footer className="row">
          <button type="button" onClick={() => confirm.current?.close()}>{uiText("取消")}</button>
          <button type="button" className="primary" disabled={!canOverwrite} onClick={() => {
            confirm.current?.close(); void saveImage('overwrite');
          }}>{uiText("确认覆盖")}</button>
        </footer>
      </dialog>}
      {canSave && !validName && filename.trim() && <p className="error" role="alert">{uiText("请输入有效的 PNG 文件名。")}</p>}
      {saving ? <p role="status">{saving === 'overwrite' ? uiText("正在保存图片…") : uiText("正在保存为新图片…")}</p>
        : savedNew && <p role="status" className="success">{uiText("已保存「")}{savedNew.filename}」。</p>}
    </> : !loadingError && <p className="empty-note" role="status">{uiText("正在打开图片…")}</p>}
    {problem && <p className="error" role="alert">{problem}</p>}
  </section>;
}
