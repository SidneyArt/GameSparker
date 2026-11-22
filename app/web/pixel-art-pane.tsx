import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { imageMimes } from '../shared/media.ts';
import { maxProjectPath, validProjectNamePart } from '../shared/project-paths.ts';
import { describeError, operationId } from './api.ts';
import type { PixelArtPalette, PixelArtResult, PixelArtWorkerReply, PixelArtWorkerRequest } from './pixel-art-engine.ts';
import { Icon } from './workspace-chrome.tsx';
import './pixel-art-pane.css';

export interface PixelArtSource { url: string; filename: string; folder: string }

type ImageRequest = { asset: PixelArtSource } | { file: File; folder: string };
type LoadedImage = {
  request: ImageRequest; worker: Worker; preview: string; width: number; height: number;
  filename: string; folder: string; minBlock: number; maxBlock: number;
};
type Conversion = { image: LoadedImage; settings: string; result: PixelArtResult };
type SaveAttempt = { result: PixelArtResult; filename: string; folder: string; id: string };

const maxBytes = 24 * 1024 ** 2;
const maxDimension = 4096;
const maxOutputPixels = 1024 ** 2;
const supportedImage = /\.(?:png|jpe?g|webp)$/i;
const internalDrag = 'application/x-gamesparker-ref';
const paletteSizes = [4, 8, 16, 32, 64] as const;

async function readSource(request: ImageRequest, signal: AbortSignal) {
  if ('file' in request) {
    if (!supportedImage.test(request.file.name)) throw new Error('请选择 PNG、JPG 或 WebP 图片。');
    return { blob: request.file, filename: request.file.name, folder: request.folder };
  }
  const { url, filename, folder } = request.asset;
  const assetUrl = new URL(url, location.href);
  if (assetUrl.origin !== location.origin) throw new Error('无法读取此项目素材。');
  const response = await fetch(assetUrl, { credentials: 'same-origin', redirect: 'error', signal });
  if (!response.ok) throw new Error('无法读取此项目素材。');
  if (Number(response.headers.get('content-length')) > maxBytes) throw new Error('请选择不超过 24 MiB 的图片。');
  return { blob: await response.blob(), filename, folder };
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
  return result ? <canvas ref={canvas} role="img" aria-label="像素画预览" /> : null;
}

async function encodePng(result: PixelArtResult, filename: string) {
  const canvas = document.createElement('canvas');
  canvas.width = result.width;
  canvas.height = result.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('无法创建 PNG。');
  context.putImageData(new ImageData(result.data, result.width, result.height), 0, 0);
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('无法创建 PNG。');
  return new File([blob], filename, { type: 'image/png' });
}

export function PixelArtPane({ source, selectedAsset, targetFolder, canSave, save }: {
  source?: PixelArtSource; selectedAsset?: PixelArtSource; targetFolder: string; canSave: boolean;
  save(file: File, folder: string, operation: string): Promise<void>;
}) {
  const upload = useRef<HTMLInputElement>(null);
  const nextConversion = useRef(0);
  const saveAttempt = useRef<SaveAttempt>(null);
  const [request, setRequest] = useState<ImageRequest | undefined>(source ? { asset: source } : undefined);
  const [loaded, setLoaded] = useState<LoadedImage>();
  const [converted, setConverted] = useState<Conversion>();
  const [filename, setFilename] = useState('');
  const [pixelSize, setPixelSize] = useState(8);
  const [palette, setPalette] = useState<PixelArtPalette>(16);
  const [dither, setDither] = useState(true);
  const [over, setOver] = useState(false);
  const [loadingError, setLoadingError] = useState('');
  const [renderError, setRenderError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<SaveAttempt>();
  const [saveError, setSaveError] = useState<{ attempt: SaveAttempt; message: string }>();
  const image = loaded?.request === request ? loaded : undefined;
  const settings = JSON.stringify([pixelSize, palette, dither]);
  const preview = converted?.image === image ? converted?.result : undefined;
  const result = converted?.settings === settings ? preview : undefined;
  const exportedName = filename.trim().replace(/\.png$/i, '') + '.png';
  const validName = validProjectNamePart(exportedName) && [image?.folder, exportedName].filter(Boolean).join('/').length <= maxProjectPath;
  const matchesResult = (attempt?: SaveAttempt | null): attempt is SaveAttempt =>
    Boolean(attempt && attempt.result === result && attempt.filename === exportedName && attempt.folder === image?.folder);
  const didSave = matchesResult(saved);

  useEffect(() => {
    if (source) setRequest(current => current && 'asset' in current && current.asset === source ? current : { asset: source });
  }, [source]);

  useEffect(() => {
    if (!request) return;
    const currentRequest = request;
    const controller = new AbortController();
    const { signal } = controller;
    let worker: Worker | undefined;
    let previewUrl: string | undefined;
    setLoadingError('');
    setRenderError('');
    setLoaded(undefined);
    setConverted(undefined);
    setSaved(undefined);
    setSaveError(undefined);
    saveAttempt.current = null;

    async function load() {
      const { blob, filename, folder } = await readSource(currentRequest, signal);
      signal.throwIfAborted();
      if (blob.size > maxBytes) throw new Error('请选择不超过 24 MiB 的图片。');
      const bitmap = await createImageBitmap(blob).catch(() => {
        throw new Error('无法读取图片。请选择有效的 PNG、JPG 或 WebP 文件。');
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
        setLoaded({ request: currentRequest, worker, preview: previewUrl, width, height, filename, folder, minBlock, maxBlock });
        setPixelSize(Math.max(minBlock, Math.min(maxBlock, Math.round(Math.max(width, height) / 48))));
        setFilename((filename.replace(supportedImage, '') || '图片').slice(0, 209) + '-pixel');
      } finally { bitmap.close(); }
    }
    void load().catch(error => { if (!signal.aborted) setLoadingError(describeError(error)); });
    return () => {
      controller.abort();
      worker?.terminate();
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [request]);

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
    // Give a slider gesture time to settle before posting the next conversion.
    const timer = setTimeout(() => {
      const message: PixelArtWorkerRequest = { type: 'convert', id, options: { pixelSize, palette, dither } };
      worker.postMessage(message);
    }, 75);
    return () => {
      clearTimeout(timer);
      worker.removeEventListener('message', receive);
    };
  }, [image, settings, pixelSize, palette, dither]);

  function selectFile(file: File) {
    setRequest({ file, folder: targetFolder });
  }

  function fileDrag(event: DragEvent<HTMLElement>) {
    const { types } = event.dataTransfer;
    return !saving && types.includes('Files') && !types.includes(internalDrag);
  }

  async function savePng() {
    if (!image || !result || !validName || !canSave || saving || didSave) return;
    const previous = saveAttempt.current;
    const attempt = matchesResult(previous) ? previous :
      { result, filename: exportedName, folder: image.folder, id: operationId() };
    saveAttempt.current = attempt;
    setSaving(true);
    setSaveError(undefined);
    try {
      const file = await encodePng(result, attempt.filename);
      await save(file, attempt.folder, attempt.id);
      setSaved(attempt);
    } catch (error) { setSaveError({ attempt, message: describeError(error) }); }
    finally { setSaving(false); }
  }

  const saveProblem = saveError && matchesResult(saveError.attempt) ? saveError.message : undefined;
  const problem = loadingError || renderError || saveProblem;
  const dimensions = preview ? `${preview.width} × ${preview.height}` : '';
  return <section className="pixel-art-pane" aria-label="像素画" data-drop-over={over} onDragOver={event => {
    if (!fileDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'copy';
    setOver(true);
  }} onDragLeave={event => {
    if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setOver(false);
  }} onDrop={event => {
    setOver(false);
    if (!fileDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    const [file] = event.dataTransfer.files;
    if (file) selectFile(file);
  }}>
    <header className="pixel-art-header">
      <h2><Icon name="grid" />像素画</h2>
      <div className="pixel-art-actions">
        {selectedAsset && <button type="button" disabled={saving} onClick={() => setRequest({ asset: selectedAsset })}><Icon name="image" />使用选中素材</button>}
        <button type="button" disabled={saving} onClick={() => upload.current?.click()}><Icon name="import" />选择图片</button>
        <input ref={upload} type="file" hidden accept={imageMimes.join(',')} onChange={event => {
          const file = event.currentTarget.files?.[0];
          if (file) selectFile(file);
          event.currentTarget.value = '';
        }} />
      </div>
    </header>
    {image ? <>
      <div className="pixel-art-controls">
        <label className="pixel-art-block">
          <span>像素块大小 <output>{pixelSize} px</output></span>
          <input type="range" aria-label="像素块大小" min={image.minBlock} max={image.maxBlock} value={pixelSize} disabled={saving || image.minBlock === image.maxBlock}
            onChange={event => setPixelSize(event.currentTarget.valueAsNumber)} />
        </label>
        <label>色板 <select value={palette} disabled={saving} onChange={event =>
          setPalette(event.target.value === 'original' ? 'original' : Number(event.target.value) as PixelArtPalette)}>
          {paletteSizes.map(count => <option key={count} value={count}>自动 · {count} 色</option>)}
          <option value="original">保留颜色</option>
        </select></label>
        <label className="pixel-art-dither"><input type="checkbox" checked={dither} disabled={saving || palette === 'original'}
          onChange={event => setDither(event.target.checked)} />抖动</label>
      </div>
      <div className="pixel-art-comparison">
        <figure>
          <figcaption><strong>原图</strong><span title={image.filename}>{image.filename}</span><small>{image.width} × {image.height}</small></figcaption>
          <div className="pixel-art-view checker"><img src={image.preview} alt="原图预览" draggable={false} /></div>
        </figure>
        <figure>
          <figcaption><strong>转换结果</strong><small>{dimensions}</small></figcaption>
          <div className="pixel-art-view checker" aria-busy={!result && !renderError}>
            <PixelPreview result={preview} />
            {!result && !renderError && <span className="pixel-art-processing" role="status">正在转换…</span>}
          </div>
        </figure>
      </div>
      {canSave && <footer className="pixel-art-footer">
        <label>PNG 文件名 <input aria-label="PNG 文件名" value={filename} maxLength={226} disabled={saving} onChange={event => setFilename(event.target.value)} /><span>.png</span></label>
        <span className="pixel-art-folder" title={image.folder || '项目根目录'}><Icon name="folder" />{image.folder || '项目根目录'}</span>
        <button type="button" className="primary" disabled={!result || !validName || saving || didSave} onClick={() => void savePng()}>
          <Icon name={didSave ? 'check' : 'download'} />{saving ? '正在保存…' : didSave ? '已保存' : '保存 PNG 到项目'}
        </button>
      </footer>}
      {canSave && !validName && filename.trim() && <p className="error" role="alert">请输入有效的 PNG 文件名。</p>}
    </> : <div className="pixel-art-empty">
      <Icon name="image" />
      {request && !loadingError ? <p role="status">正在打开图片…</p> : <p>将图片拖到这里，或选择 PNG、JPG、WebP</p>}
    </div>}
    {problem && <p className="error" role="alert">{problem}</p>}
  </section>;
}
