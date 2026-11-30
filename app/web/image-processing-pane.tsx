import { unlimitedDesktopAssets } from './desktop.ts';
import { uiText } from './language.ts';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { mimeNames } from '../shared/media.ts';
import { maxProjectPath, validProjectNamePart } from '../shared/project-paths.ts';
import { describeError, operationId } from './api.ts';
import { defaultChromaKey, defaultChromaKeyEdge } from './chroma-key.ts';
import { ChromaKeyControls, ChromaKeyEdgeControls } from './chroma-key-controls.tsx';
import { ImageBackgroundSelect, type ImageBackground } from './image-background.tsx';
import { CropFields, CropSource } from './image-crop-controls.tsx';
import { maxOutlineWidth } from './image-outline.ts';
import { imageToolNames } from './image-processing.ts';
import type { ImageConversion, ImageCrop, ImageTool, ImageWorkerReply, ImageWorkerRequest, ProcessedImage } from './image-processing.ts';
import { pixelArtAlgorithms } from './pixel-art-engine.ts';
import type { PixelArtAlgorithm, PixelArtPalette } from './pixel-art-engine.ts';
import { stepOption } from './wheel-select.ts';
import { Icon, ToolPopover } from './workspace-chrome.tsx';
import './image-processing-pane.css';

interface ImageSource { url: string; filename: string; folder: string; mime: string }

type ConversionRequest = Extract<ImageWorkerRequest, { type: 'convert' }>;
type ReceiveConversion = (reply: ImageWorkerReply) => void;
type LoadedImage = {
  url: string; requestConversion(request: ConversionRequest, receive: ReceiveConversion): void;
  preview: string; width: number; height: number; minBlock: number;
};
type Conversion = { image: LoadedImage; settings: string; result: ProcessedImage };
type SaveAction = 'overwrite' | 'new';
type SaveAttempt = { image: LoadedImage; settings: string; filename: string; folder: string; mime: string; id: string; file?: File; savedAs?: string };

const maxBytes = 24 * 1024 ** 2;
const maxDimension = 4096;
const maxOutputPixels = 1024 ** 2;
const defaultPixelSize = 12;
const pixelSliderMax = 64;
const defaultOutlineWidth = 2;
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

function PixelAlgorithmSelect({ algorithm, select, disabled }: { algorithm: PixelArtAlgorithm; select(next: PixelArtAlgorithm): void; disabled: boolean }) {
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

  return <fieldset className="pixel-art-algorithm" disabled={disabled}>
    <span>{uiText('算法')}</span>
    <ToolPopover label={uiText(ordered.find(option => option.id === algorithm)?.label ?? pixelArtAlgorithms[0].label)}
      title={uiText('像素化算法')} tooltip={uiText('选择像素化算法')} menuWidth={286} cycle={direction => {
        const next = stepOption(ordered.map(option => option.id), algorithm, direction);
        if (next) select(next);
      }}>
      {(close, open) => open && <div className="pixel-art-algorithm-options" role="group" aria-label={uiText('像素化算法列表')}>
        {ordered.map(({ id, label, note }) => {
          const favorite = favorites.includes(id), active = algorithm === id;
          const starLabel = (favorite ? uiText('取消收藏 ') : uiText('收藏 ')) + uiText(label);
          return <div key={id} className="pixel-art-algorithm-row" data-selected={active}>
            <button type="button" className="pixel-art-algorithm-choice" aria-label={uiText(label)} aria-pressed={active} onClick={() => { close(); select(id); }}>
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
      </div>}
    </ToolPopover>
  </fieldset>;
}

async function readSource(url: string, signal: AbortSignal, cropping: boolean) {
  const assetUrl = new URL(url, location.href);
  if (assetUrl.origin !== location.origin) throw new Error('无法读取此项目素材。');
  const response = await fetch(assetUrl, { credentials: 'same-origin', redirect: 'error', signal });
  if (!response.ok) throw new Error('无法读取此项目素材。');
  if (!unlimitedDesktopAssets && !cropping && Number(response.headers.get('content-length')) > maxBytes) throw new Error('请选择不超过 24 MiB 的图片。');
  return response.blob();
}

function minimumBlock(width: number, height: number) {
  let size = Math.max(1, Math.floor(Math.sqrt(width * height / maxOutputPixels)));
  while (Math.ceil(width / size) * Math.ceil(height / size) > maxOutputPixels) size++;
  return size;
}

function queueConversion(worker: Worker, signal: AbortSignal) {
  type Job = { request: ConversionRequest; receive: ReceiveConversion };
  let pending: Job | undefined;
  let active: Job | undefined;
  function send() {
    if (active || !pending) return;
    active = pending;
    pending = undefined;
    worker.postMessage(active.request);
  }
  worker.addEventListener('message', (event: MessageEvent<ImageWorkerReply>) => {
    if (signal.aborted || active?.request.id !== event.data.id) return;
    const completed = active;
    active = undefined;
    send();
    completed.receive(event.data);
  });
  // Keep at most one pending request when a large image takes longer to process.
  return (request: ConversionRequest, receive: ReceiveConversion) => { pending = { request, receive }; send(); };
}

function PixelAmountControl({ label, inputLabel, title, value, min, max, sliderMax = max, disabled, onChange }: {
  label: string; inputLabel: string; title?: string; value: number; min: number; max: number; sliderMax?: number;
  disabled: boolean; onChange(value: number): void;
}) {
  const [draft, setDraft] = useState<string>();
  function commit(next: number) {
    if (Number.isFinite(next)) onChange(Math.max(min, Math.min(max, Math.round(next))));
    setDraft(undefined);
  }

  return <div className="pixel-art-block" title={title}>
    <span>{label}</span>
    <input type="range" data-wheel-number="" aria-label={label} min={min} max={sliderMax} value={Math.min(value, sliderMax)} disabled={disabled}
      onChange={event => commit(event.currentTarget.valueAsNumber)} />
    <span className="pixel-art-block-value" data-wheel-number="">
      <input type="number" inputMode="numeric" aria-label={inputLabel} min={min} max={max} step={1} value={draft ?? value} disabled={disabled}
        onChange={event => {
          const input = event.currentTarget;
          setDraft(input.value);
          if (input.validity.valid && Number.isInteger(input.valueAsNumber)) onChange(input.valueAsNumber);
        }} onBlur={event => commit(event.currentTarget.valueAsNumber)} onKeyDown={event => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          commit(event.currentTarget.valueAsNumber);
        }} />
      <span aria-hidden="true">px</span>
    </span>
  </div>;
}

function ResultPreview({ result }: { result?: ProcessedImage }) {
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

async function encodeImage(result: ProcessedImage, filename: string, mime: string) {
  const canvas = document.createElement('canvas');
  canvas.width = result.width;
  canvas.height = result.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('无法生成图片文件。');
  context.putImageData(new ImageData(result.data, result.width, result.height), 0, 0);
  if (mime === 'image/jpeg') {
    context.globalCompositeOperation = 'destination-over';
    context.fillStyle = '#fff';
    context.fillRect(0, 0, result.width, result.height);
  }
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, mime, 1));
  if (blob?.type !== mime) throw new Error('无法生成 ' + (mimeNames[mime] ?? '该格式的') + ' 图片。');
  return new File([blob], filename, { type: blob.type });
}

export function ImageProcessingPane({ tool, source: { url, filename: sourceFilename, folder, mime }, background, onBackground, canSave, save, overwrite, desktopPresentation, close, saveAsLabel }: {
  tool: ImageTool; source: ImageSource; canSave: boolean; desktopPresentation?: boolean;
  background: ImageBackground; onBackground(next: ImageBackground): void;
  save(file: File, folder: string, operation: string): Promise<string>;
  saveAsLabel?: string;
  overwrite?(file: File, operation: string): Promise<void>;
  close(): void;
}) {
  const outline = tool === 'outline';
  const cropping = tool === 'crop';
  const keying = tool === 'chroma-key';
  const toolName = uiText(imageToolNames[tool]);
  const nextConversion = useRef(0);
  const saveAttempts = useRef<Partial<Record<SaveAction, SaveAttempt>>>({});
  const confirm = useRef<HTMLDialogElement>(null);
  const confirmTitle = useId();
  const confirmDescription = useId();
  const [loaded, setLoaded] = useState<LoadedImage>();
  const [converted, setConverted] = useState<Conversion>();
  const [filename, setFilename] = useState('');
  const [crop, setCrop] = useState<ImageCrop>();
  const [size, setSize] = useState(outline ? defaultOutlineWidth : defaultPixelSize);
  const [outlineColor, setOutlineColor] = useState('#ffffff');
  const [chromaKey, setChromaKey] = useState(defaultChromaKey);
  const [chromaKeyEdge, setChromaKeyEdge] = useState(defaultChromaKeyEdge);
  const [solidOutlineColor, setSolidOutlineColor] = useState(false);
  const [inwardOffset, setInwardOffset] = useState(0);
  const [trimOutside, setTrimOutside] = useState(false);
  const [singleCrop, setSingleCrop] = useState(true);
  const [compareMode, setCompareMode] = useState<'split' | 'wipe'>('split');
  const [divider, setDivider] = useState(50);
  const [algorithm, setAlgorithm] = useState(lastAlgorithm);
  const [palette, setPalette] = useState<PixelArtPalette>(16);
  const [dither, setDither] = useState(false);
  const [loadingError, setLoadingError] = useState('');
  const [renderError, setRenderError] = useState('');
  const [saving, setSaving] = useState<SaveAction>();
  const [saved, setSaved] = useState<Partial<Record<SaveAction, SaveAttempt>>>({});
  const [saveError, setSaveError] = useState<{ action: SaveAction; attempt: SaveAttempt; message: string }>();
  const image = loaded?.url === url ? loaded : undefined;
  const conversion = useMemo<ImageConversion | undefined>(() => {
    if (cropping) return crop && { tool: 'crop', options: crop };
    if (keying) return { tool: 'chroma-key', options: { ...chromaKey, edge: chromaKeyEdge } };
    return outline
      ? { tool: 'outline', options: { width: size, color: outlineColor, solidColor: solidOutlineColor, inwardOffset, trimOutside } }
      : { tool: 'pixel-art', options: { pixelSize: size, palette, dither, algorithm } };
  }, [cropping, crop, keying, chromaKey, chromaKeyEdge, outline, size, outlineColor, solidOutlineColor, inwardOffset, trimOutside, algorithm, palette, dither]);
  const settings = JSON.stringify(conversion);
  const preview = converted?.image === image ? converted?.result : undefined;
  const result = converted?.settings === settings ? preview : undefined;
  const exportedName = filename.trim().replace(/\.png$/i, '') + '.png';
  const validName = validProjectNamePart(exportedName) && [folder, exportedName].filter(Boolean).join('/').length <= maxProjectPath;
  const matchesResult = (action: SaveAction, attempt?: SaveAttempt): attempt is SaveAttempt =>
    Boolean(attempt && attempt.image === image && attempt.settings === settings && attempt.folder === folder &&
      attempt.filename === (action === 'overwrite' ? sourceFilename : exportedName) &&
      attempt.mime === (action === 'overwrite' ? mime : 'image/png'));
  const savedNew = matchesResult('new', saved.new) ? saved.new : undefined;
  const [visibleSave, setVisibleSave] = useState<SaveAttempt>();
  useEffect(() => {
    if (!visibleSave) return;
    const timeout = window.setTimeout(() => setVisibleSave(undefined), 3500);
    return () => window.clearTimeout(timeout);
  }, [visibleSave]);
  const flattenOutline = outline && mime === 'image/jpeg';
  const canKeepFormat = !keying || mime === 'image/png' || mime === 'image/webp';
  const changed = !cropping || Boolean(image && crop && (crop.width !== image.width || crop.height !== image.height));
  const canOverwrite = Boolean(canSave && overwrite && canKeepFormat && changed && result && !saving && !matchesResult('overwrite', saved.overwrite));
  const canSaveAs = Boolean(canSave && changed && result && validName && !saving && !savedNew);
  const minimum = outline ? 1 : image?.minBlock ?? 1;
  const sliderMax = outline ? maxOutlineWidth : pixelSliderMax;
  const inputMax = outline ? maxOutlineWidth : maxDimension;
  const sizeLabel = uiText(outline ? '描边宽度' : '像素块大小');
  const sizeInputLabel = uiText(outline ? '描边宽度（像素）' : '像素块大小（像素）');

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
    saveAttempts.current = {};

    async function load() {
      const blob = await readSource(url, signal, cropping);
      signal.throwIfAborted();
      if (!unlimitedDesktopAssets && !cropping && blob.size > maxBytes) throw new Error('请选择不超过 24 MiB 的图片。');
      const bitmap = await createImageBitmap(blob).catch(() => {
        throw new Error('无法读取当前图片。');
      });
      try {
        signal.throwIfAborted();
        const { width, height } = bitmap;
        if (!cropping && Math.max(width, height) > maxDimension) throw new Error('图片的宽和高需在 4096 px 以内。');
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) throw new Error('无法读取图片像素。');
        ctx.drawImage(bitmap, 0, 0);
        const { data } = ctx.getImageData(0, 0, width, height);
        worker = new Worker(new URL('./image-processing-worker.ts', import.meta.url), { type: 'module' });
        worker.addEventListener('error', () => { if (!signal.aborted) setRenderError('图片处理暂时不可用。'); });
        const message: ImageWorkerRequest = { type: 'source', source: { data, width, height } };
        worker.postMessage(message, [data.buffer]);
        previewUrl = URL.createObjectURL(blob);
        const minBlock = minimumBlock(width, height);
        setLoaded({ url, requestConversion: queueConversion(worker, signal), preview: previewUrl, width, height, minBlock });
        setSize(outline ? defaultOutlineWidth : Math.max(minBlock, defaultPixelSize));
        if (cropping) setCrop({ x: 0, y: 0, width, height });
        const suffix = cropping ? '-crop' : keying ? '-alpha' : outline ? '-outline' : '-pixel';
        setFilename((sourceFilename.replace(supportedImage, '') || '图片').slice(0, 209) + suffix);
      } finally { bitmap.close(); }
    }
    void load().catch(error => { if (!signal.aborted) setLoadingError(describeError(error)); });
    return () => {
      controller.abort();
      worker?.terminate();
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [url, sourceFilename, outline, cropping, keying]);

  useEffect(() => {
    if (!image || !conversion) return;
    const id = ++nextConversion.current;
    setRenderError('');
    image.requestConversion({ type: 'convert', id, ...conversion }, reply => {
      if (id !== nextConversion.current) return;
      if ('error' in reply) {
        setRenderError(reply.error);
        return;
      }
      setConverted({ image, settings, result: reply.result });
    });
  }, [image, settings, conversion]);

  function changeAlgorithm(next: PixelArtAlgorithm) {
    setAlgorithm(next);
    try { localStorage.setItem(algorithmKey, next); } catch {}
  }

  async function saveImage(action: SaveAction) {
    if (!image || !result || !(action === 'overwrite' ? canOverwrite : canSaveAs)) return;
    const previous = saveAttempts.current[action];
    const attempt: SaveAttempt = matchesResult(action, previous) ? previous : {
      image, settings, folder, id: operationId(),
      filename: action === 'overwrite' ? sourceFilename : exportedName,
      mime: action === 'overwrite' ? mime : 'image/png',
    };
    saveAttempts.current[action] = attempt;
    setSaving(action);
    setSaveError(undefined);
    try {
      const file = attempt.file ??= await encodeImage(result, attempt.filename, attempt.mime);
      if (action === 'overwrite') await overwrite!(file, attempt.id);
      else {
        attempt.savedAs = await save(file, attempt.folder, attempt.id);
        setVisibleSave(attempt);
      }
      setSaved(previous => ({ ...previous, [action]: attempt }));
    } catch (error) { setSaveError({ action, attempt, message: describeError(error) }); }
    finally { setSaving(undefined); }
  }

  const saveProblem = saveError && matchesResult(saveError.action, saveError.attempt) ? saveError.message : undefined;
  const problem = loadingError || renderError || saveProblem;
  const dimensions = preview ? `${preview.width} × ${preview.height}` : '';
  const processing = !result && !renderError;
  const progress = processing && <span className="pixel-art-processing" role="status">{uiText("正在转换…")}</span>;
  const viewClass = `pixel-art-view image-preview-background ${background}`;
  const compareWidth = outline && preview ? preview.width : image?.width ?? 1;
  const compareHeight = outline && preview ? preview.height : image?.height ?? 1;
  const compareAspect = { '--pixel-art-aspect': compareWidth / compareHeight } as CSSProperties;
  const originalPosition: CSSProperties | undefined = outline && image && preview ? {
    position: 'absolute',
    left: `${(1 - image.width / compareWidth) * 50}%`, top: `${(1 - image.height / compareHeight) * 50}%`,
    width: `${image.width / compareWidth * 100}%`, height: `${image.height / compareHeight * 100}%`,
  } : undefined;
  const layout = cropping ? (singleCrop ? 'single' : 'split') : compareMode;
  const originalPreview = image && <img src={image.preview} alt={uiText('原图预览')} draggable={false} style={originalPosition} />;
  const splitView = outline ? `${viewClass} pixel-art-fit-stage` : viewClass;
  const fitOutline = (content: ReactNode) => outline ? <div className="pixel-art-fit-frame" style={compareAspect}>{content}</div> : content;
  return <section className="pixel-art-pane" aria-label={toolName}>
    <header className="pixel-art-header">
      <button type="button" className="outline-control" onClick={close}>
        <Icon name="arrow" className="back-arrow" />{uiText("返回原图预览")}</button>
      <h2>{toolName}</h2>
    </header>
    {image ? <>
      <div className="pixel-art-controls" data-tool={tool}>
        {cropping && crop ? <><CropFields width={image.width} height={image.height} crop={crop} disabled={Boolean(saving)} onChange={setCrop} />
          <ImageBackgroundSelect value={background} onChange={onBackground} />
          <div className="pixel-art-modes" role="group" aria-label={uiText('裁剪视图')}>
            <button type="button" aria-pressed={singleCrop} onClick={() => setSingleCrop(true)}>{uiText('单图')}</button>
            <button type="button" aria-pressed={!singleCrop} onClick={() => setSingleCrop(false)}>{uiText('对比')}</button>
          </div>
        </> : <>
        {keying ? <>
          <ChromaKeyControls value={chromaKey} change={setChromaKey} disabled={Boolean(saving)} />
          <ChromaKeyEdgeControls value={chromaKeyEdge} change={setChromaKeyEdge} disabled={Boolean(saving)} />
          <ImageBackgroundSelect value={background} onChange={onBackground} />
        </> : <>
        {outline ? <label className="image-outline-color">{uiText('描边颜色')}
          <input type="color" aria-label={uiText('描边颜色')} value={outlineColor} disabled={Boolean(saving)} onChange={event => setOutlineColor(event.currentTarget.value)} />
        </label> : <PixelAlgorithmSelect algorithm={algorithm} select={changeAlgorithm} disabled={Boolean(saving)} />}
        <PixelAmountControl label={sizeLabel} inputLabel={sizeInputLabel} value={size} min={minimum} max={inputMax}
          sliderMax={sliderMax} disabled={Boolean(saving)} onChange={setSize} />
        {outline && <PixelAmountControl label={uiText('向内偏移')} inputLabel={uiText('向内偏移（像素）')} title={uiText('将整条描边向图像内移动。')}
          value={inwardOffset} min={0} max={maxOutlineWidth} disabled={Boolean(saving)} onChange={setInwardOffset} />}
        <div className="pixel-art-color-options">
          {outline ? <>
            <label className="pixel-art-toggle" title={uiText('描边范围内的半透明边缘也会填成所选颜色。')}>
              <input type="checkbox" checked={solidOutlineColor} disabled={Boolean(saving)} onChange={event => setSolidOutlineColor(event.currentTarget.checked)} />
              {uiText('纯色描边')}
            </label>
            <label className="pixel-art-toggle" title={uiText('向内偏移后，将描边外侧的原图像素变为透明。')}>
              <input type="checkbox" checked={inwardOffset > 0 && trimOutside} disabled={inwardOffset === 0 || Boolean(saving)}
                onChange={event => setTrimOutside(event.currentTarget.checked)} />
              {uiText('剔除外部像素')}
            </label>
          </> : <><label className="pixel-art-palette">{uiText("色板")}<select aria-label={uiText("色板")} value={palette} disabled={Boolean(saving)} onChange={event =>
            setPalette(event.target.value === 'original' ? 'original' : Number(event.target.value) as PixelArtPalette)}>
            {paletteSizes.map(count => <option key={count} value={count}>{uiText("自动 ·") + " "}{count}{" " + uiText("色")}</option>)}
            <option value="original">{uiText("保留颜色")}</option>
          </select></label>
          <label className="pixel-art-toggle"><input type="checkbox" checked={dither} disabled={Boolean(saving) || palette === 'original'}
            onChange={event => setDither(event.target.checked)} />{uiText("抖动")}</label></>}
          <ImageBackgroundSelect value={background} onChange={onBackground} />
        </div>
        </>}
        <div className="pixel-art-modes" role="group" aria-label={uiText("对比模式")}>
          <button type="button" aria-pressed={compareMode === 'split'} onClick={() => setCompareMode('split')}>{uiText("并排")}</button>
          <button type="button" aria-pressed={compareMode === 'wipe'} onClick={() => setCompareMode('wipe')}>{uiText("滑动对比")}</button>
        </div>
        </>}
      </div>
      <div className="pixel-art-comparison" data-mode={layout}>
        {layout !== 'wipe' ? <>
          <figure>
            <figcaption><strong>{uiText(cropping ? '拖动框选裁剪范围' : '原图')}</strong><small>{image.width} × {image.height}</small></figcaption>
            {cropping && crop ? <div className={viewClass + ' pixel-art-fit-stage'}>
              <CropSource src={image.preview} width={image.width} height={image.height} crop={crop} disabled={Boolean(saving)} onChange={setCrop} />
            </div> : <div className={splitView}>{fitOutline(originalPreview)}</div>}
          </figure>
          {layout === 'split' && <figure>
            <figcaption><strong>{uiText(cropping ? '裁剪结果' : '转换结果')}</strong><small>{dimensions}</small></figcaption>
            <div className={cropping ? viewClass + ' pixel-art-fit-stage' : splitView} aria-busy={processing}>
              {cropping && preview
                ? <div className="pixel-art-fit-frame image-crop-result" style={{ '--pixel-art-aspect': preview.width / preview.height } as CSSProperties}>
                  <ResultPreview result={preview} />
                </div>
                : fitOutline(<ResultPreview result={preview} />)}
              {progress}
            </div>
          </figure>}
        </> : <figure>
          <figcaption className="pixel-art-wipe-caption">
            <span><strong>{uiText("原图")}</strong><small>{image.width} × {image.height}</small></span>
            <span><strong>{uiText("转换结果")}</strong><small>{dimensions}</small></span>
          </figcaption>
          <div className={`${viewClass} pixel-art-wipe-stage`} aria-busy={processing}>
            <div className="pixel-art-wipe-frame" style={{ ...compareAspect, '--pixel-art-split': `${divider}%` } as CSSProperties}>
              <div className="pixel-art-wipe-source">{originalPreview}</div>
              <div className="pixel-art-wipe-result"><ResultPreview result={preview} /></div>
              <input type="range" className="pixel-art-divider-range" aria-label={uiText("对比分割线")} min="0" max="100" value={divider}
                aria-valuetext={uiText("原图 {0}%，转换结果 {1}%", divider, 100 - divider)} onChange={event => setDivider(event.currentTarget.valueAsNumber)} onDoubleClick={() => setDivider(50)} />
              <div className="pixel-art-divider" aria-hidden="true"><Icon name="split" /></div>
            </div>
            {progress}
          </div>
        </figure>}
      </div>
      {(canSave || desktopPresentation) && <footer className="pixel-art-footer">
        <label>{uiText("新图片文件名") + " "}<input aria-label={uiText("新图片文件名")} value={filename} maxLength={226}
          disabled={!canSave || Boolean(saving)} onChange={canSave ? event => setFilename(event.target.value) : undefined} /><span>.png</span></label>
        <span className="pixel-art-folder" title={folder || uiText("项目根目录")}>
          <Icon name="folder" /><span className="truncate">{folder.split('/').at(-1) || uiText("项目根目录")}</span>
        </span>
        <div className="pixel-art-save-actions">
          {(overwrite || !saveAsLabel) && <button type="button" disabled={!canOverwrite} title={!canSave ? uiText('当前工程处于只读状态。') : !canKeepFormat
            ? uiText('请保存为带透明通道的 PNG。') : !overwrite ? uiText("请打开最新版本后再覆盖图片。") : undefined}
            onClick={canOverwrite ? () => confirm.current?.showModal() : undefined}>{uiText("保存图片")}</button>}
          <button type="button" className="primary" title={!canSave ? uiText('当前工程处于只读状态。') : undefined} disabled={!canSaveAs}
            onClick={canSaveAs ? () => void saveImage('new') : undefined}>{uiText(saveAsLabel ?? "保存为新图片")}</button>
        </div>
      </footer>}
      {canSave && <dialog className="modal pixel-art-save-confirm" ref={confirm} aria-labelledby={confirmTitle} aria-describedby={confirmDescription}>
        <h3 id={confirmTitle}>{uiText("确认覆盖图片")}</h3>
        <p id={confirmDescription}>{uiText("转换结果将替换「")}<strong>{sourceFilename}</strong>{uiText("」的当前内容，保留文件名和格式。")}
          {flattenOutline && <> {uiText('保存为 JPEG 时，透明区域会填充为白色。')}</>}</p>
        <footer className="row">
          <button type="button" autoFocus onClick={() => confirm.current?.close()}>{uiText("取消")}</button>
          <button type="button" className="primary" disabled={!canOverwrite} onClick={() => {
            confirm.current?.close(); void saveImage('overwrite');
          }}>{uiText("确认覆盖")}</button>
        </footer>
      </dialog>}
    </> : !loadingError && <p className="empty-note" role="status">{uiText("正在打开图片…")}</p>}
    {problem ? <p className="pixel-art-notice error" role="alert">{uiText(problem)}</p>
      : canSave && !validName && filename.trim() ? <p className="pixel-art-notice error" role="alert">{uiText("请输入有效的 PNG 文件名。")}</p>
      : saving ? <p className="pixel-art-notice" role="status">{saving === 'overwrite' ? uiText("正在保存图片…") : uiText("正在保存为新图片…")}</p>
      : visibleSave && visibleSave === savedNew && <p className="pixel-art-notice success" role="status">{uiText("已保存「")}{visibleSave.savedAs ?? visibleSave.filename}」。</p>}
  </section>;
}
