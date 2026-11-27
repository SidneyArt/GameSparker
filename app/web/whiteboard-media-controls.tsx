import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import type { WhiteboardGenerator, WhiteboardPixelLevel } from '../shared/whiteboard.ts';
import { describeError } from './api.ts';
import { constrainCropAspect, CropFields, CropSource } from './image-crop-controls.tsx';
import type { ImageCrop, ImagePixels } from './image-processing.ts';
import { uiText, useLanguage } from './language.ts';
import { PaneDialog } from './pane-dialog.tsx';
import type { PixelArtPalette } from './pixel-art-engine.ts';
import { inferBoardPixelSize } from './whiteboard-image-ops.ts';
import { boardImage, decodeBoardBytes, composeBoardFrames, composeBoardLayers, extractBoardGif, extractBoardVideo,
  frameTimes, inspectBoardPixelArt, processBoardImage, type BoardLayer, type BoardMedia, type BoardMediaTool, type BoardOutput } from './whiteboard-media.ts';
import { Icon, ToolPopover, type IconName } from './workspace-chrome.tsx';
import './image-processing-pane.css';

export const mediaToolLabels: Record<BoardMediaTool, string> = {
  preview: '打开图片', background: '去除背景', 'ai-cutout': 'AI 生图抠图', crop: '裁剪', 'pixel-fix': '修正像素画',
  'pixel-check': '检查像素画', grid: '宫格切分', 'gif-extract': 'GIF 拆帧', 'gif-compose': '合并 GIF',
  'video-compose': '序列帧合成视频', 'video-extract': '视频拆帧', layers: '多图层素材合成',
};

const toolIcons: Record<BoardMediaTool, IconName> = {
  preview: 'image', background: 'scissors', 'ai-cutout': 'spark', crop: 'crop', 'pixel-fix': 'groundGrid',
  'pixel-check': 'checklist', grid: 'grid', 'gif-extract': 'scissors', 'gif-compose': 'play',
  'video-compose': 'play', 'video-extract': 'scissors', layers: 'layers',
};

type ToolItem = { label: string; icon?: IconName; choose(): void; disabled?: boolean };
export function BoardToolMenu({ label, icon, items, children }: { label: string; icon: IconName; items: ToolItem[]; children?: ReactNode }) {
  return <ToolPopover label={uiText(label)} icon={icon} title={uiText(label)} menuWidth={224}>
    {close => <div className="wb-tool-menu">{items.map(item => <button key={item.label} type="button" disabled={item.disabled}
      onClick={() => { close(); item.choose(); }}>{item.icon && <Icon name={item.icon} />}<span>{uiText(item.label)}</span></button>)}{children}</div>}
  </ToolPopover>;
}

export function BoardSelectionTools({ media, onTool, onGenerate, canGenerate }: {
  media: BoardMedia[]; onTool(tool: BoardMediaTool, media: BoardMedia[]): void;
  onGenerate(tool: WhiteboardGenerator, media: BoardMedia[]): void; canGenerate: boolean;
}) {
  useLanguage();
  const images = media.filter(source => source.mime.startsWith('image/'));
  const video = media.filter(source => source.mime.startsWith('video/'));
  const audio = media.filter(source => source.mime.startsWith('audio/'));
  const models = media.filter(source => source.mime === 'model/gltf-binary');
  const oneImage = images.length === 1;
  const item = (tool: BoardMediaTool, disabled = false, sources = images) => ({
    label: mediaToolLabels[tool], icon: toolIcons[tool], choose: () => onTool(tool, sources), disabled,
  });
  return <div className="wb-media-actions" role="toolbar" aria-label={uiText('白板媒体工具')}>
    {images.length > 0 && <>
      <BoardToolMenu label="图像处理" icon="scissors" items={[
        item('preview', !oneImage), item('background', !oneImage), ...(canGenerate ? [item('ai-cutout', !oneImage)] : []),
        item('crop', !oneImage), item('pixel-fix', !oneImage), item('pixel-check'), item('layers', oneImage),
      ]} />
      {oneImage && <button type="button" className="tool-trigger" onClick={() => onTool('grid', images)}><Icon name="grid" /><span>{uiText('宫格切分')}</span></button>}
      <BoardToolMenu label="帧动画" icon="play" items={[
        item('gif-extract', !oneImage || images[0].mime !== 'image/gif'), item('gif-compose', oneImage), item('video-compose', oneImage),
      ]} />
    </>}
    {video.length === 1 && <button type="button" className="tool-trigger" onClick={() => onTool('video-extract', video)}><Icon name="scissors" /><span>{uiText('视频拆帧')}</span></button>}
    {canGenerate && audio.length === 1 && <button type="button" className="tool-trigger" onClick={() => onGenerate('transcribe', audio)}><Icon name="document" /><span>{uiText('转为文字')}</span></button>}
    {canGenerate && models.length === 1 && <button type="button" className="tool-trigger" onClick={() => onGenerate('animate3d', models)}><Icon name="play" /><span>{uiText('生成 3D 动画')}</span></button>}
    {canGenerate && images.length > 0 && <BoardToolMenu label="引用并生成" icon="spark" items={[
      { label: '生成图片', icon: 'image', choose: () => onGenerate('image', images) },
      { label: '生成视频', icon: 'play', choose: () => onGenerate('video', images) },
      { label: '生成 3D 模型', icon: 'box', choose: () => onGenerate('model3d', images) },
    ]} />}
  </div>;
}

export function useBoardMediaUrls(sources: BoardMedia[]) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const previous = useRef<BoardMedia[]>([]);
  if (sources.length !== previous.current.length || sources.some((item, index) => {
    const old = previous.current[index];
    return item.id !== old.id || item.mime !== old.mime || item.url !== old.url || item.data !== old.data;
  })) previous.current = sources;
  const current = previous.current;
  useEffect(() => {
    const urls: Record<string, string> = {};
    for (const source of current) {
      if (source.url) urls[source.id] = source.url;
      else if (source.data !== undefined) urls[source.id] = URL.createObjectURL(new Blob([decodeBoardBytes(source.data)], { type: source.mime }));
    }
    setUrls(urls);
    return () => { for (const url of Object.values(urls)) if (url.startsWith('blob:')) URL.revokeObjectURL(url); };
  }, [current]);
  return urls;
}

export function BoardDialog({ title, className = '', children, close }: { title: string; className?: string; children: ReactNode; close(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  return <PaneDialog dialogRef={ref} className={`wb-workflow-dialog ${className}`} aria-labelledby={heading} onCancel={event => { event.preventDefault(); close(); }}>
    <header className="wb-workflow-header"><h2 id={heading}>{title}</h2>
      <button type="button" className="plain-icon" aria-label={uiText('关闭')} onClick={close}><Icon name="close" /></button>
    </header>
    {children}
  </PaneDialog>;
}

const initialLayer: BoardLayer = { x: 0, y: 0, scale: 100, opacity: 100, visible: true };
const densityColors: Record<WhiteboardPixelLevel, number> = { coarse: 8, classic: 16, detailed: 48 };
const fixPalettes: PixelArtPalette[] = ['original', 8, 16, 32, 64];
const emptyCrop: ImageCrop = { x: 0, y: 0, width: 1, height: 1 };
const gridPresets = [[2, 2], [3, 3], [4, 3], [4, 4], [5, 5]];

function aspect(value: string, pixels: ImagePixels | undefined) {
  if (!pixels || value === 'free') return undefined;
  if (value === 'original') return pixels.width / pixels.height;
  const [width, height] = value.split(':').map(Number);
  return width / height;
}

export function BoardMediaDialog({ tool, sources, close, changeTool, save, readOnly }: {
  tool: Exclude<BoardMediaTool, 'ai-cutout'>; sources: BoardMedia[]; close(): void; changeTool(tool: BoardMediaTool): void;
  save(outputs: BoardOutput[], from: BoardMedia[], signal: AbortSignal, columns?: number): Promise<void>; readOnly?: boolean;
}) {
  useLanguage();
  const urls = useBoardMediaUrls(sources);
  const source = sources[0];
  const [pixels, setPixels] = useState<ImagePixels>();
  const [crop, setCrop] = useState<ImageCrop>(emptyCrop);
  const [cropRatio, setCropRatio] = useState('free');
  const [columns, setColumns] = useState(4), [rows, setRows] = useState(3);
  const [canvasWidth, setCanvasWidth] = useState(0), [canvasHeight, setCanvasHeight] = useState(0);
  const [tolerance, setTolerance] = useState(26), [pixelSize, setPixelSize] = useState(1);
  const [palette, setPalette] = useState<PixelArtPalette>('original');
  const [fps, setFps] = useState(10), [frame, setFrame] = useState(0);
  const [start, setStart] = useState(0), [seconds, setSeconds] = useState(1), [duration, setDuration] = useState(0);
  const [imageFormat, setImageFormat] = useState('png');
  const [checkedFrames, setCheckedFrames] = useState<Set<number>>();
  const [level, setLevel] = useState<WhiteboardPixelLevel>('classic');
  const [reports, setReports] = useState<ReturnType<typeof inspectBoardPixelArt>[]>([]);
  const [showResult, setShowResult] = useState(false);
  const [resultUrl, setResultUrl] = useState('');
  const [order, setOrder] = useState(() => sources.map(source => source.id));
  const [layers, setLayers] = useState<Record<string, BoardLayer>>(() => Object.fromEntries(sources.map(item => [item.id, initialLayer])));
  const [pending, setPending] = useState<BoardOutput[]>();
  const [loading, setLoading] = useState(false), [saving, setSaving] = useState(false), [error, setError] = useState('');
  const running = useRef<AbortController | undefined>(undefined);
  const videoPreview = useRef<HTMLVideoElement>(null);
  const seekingEnd = useRef(false);
  const editableImage = tool === 'crop' || tool === 'background' || tool === 'pixel-fix' || tool === 'grid';
  const ordered = order.map(id => sources.find(item => item.id === id)!);
  const sequence = tool === 'gif-compose' || tool === 'video-compose';
  const url = urls[source.id];
  const title = uiText(mediaToolLabels[tool]);
  const times = useMemo(() => {
    if (tool !== 'video-extract' || !duration) return [];
    try { return frameTimes(duration, start, seconds, fps); } catch { return []; }
  }, [tool, duration, start, seconds, fps]);
  useEffect(() => {
    if (!editableImage && tool !== 'pixel-check' && tool !== 'layers') return;
    const controller = new AbortController();
    setLoading(true); setError('');
    void (async () => {
      const image = await boardImage(source, controller.signal);
      if (controller.signal.aborted) return;
      if (editableImage) {
        setPixels(image);
        setCrop({ x: 0, y: 0, width: image.width, height: image.height });
        if (tool === 'pixel-fix') setPixelSize(inferBoardPixelSize(image));
      } else if (tool === 'layers') { setCanvasWidth(image.width); setCanvasHeight(image.height); }
      else {
        const result = [inspectBoardPixelArt(image)];
        for (const item of sources.slice(1)) result.push(inspectBoardPixelArt(await boardImage(item, controller.signal)));
        if (!controller.signal.aborted) setReports(result);
      }
    })().catch(cause => { if (!controller.signal.aborted) setError(describeError(cause)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [editableImage, source, sources, tool]);
  useEffect(() => {
    if (!sequence || !order.length || !fps || fps > 60) return;
    const loop = setInterval(() => setFrame(index => (index + 1) % order.length), 1000 / fps);
    return () => clearInterval(loop);
  }, [fps, order, sequence]);
  useEffect(() => () => running.current?.abort(), []);
  const previewFile = pending?.[0]?.file;
  useEffect(() => {
    setResultUrl('');
    if (!previewFile) return;
    const url = URL.createObjectURL(previewFile);
    setResultUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [previewFile]);

  function updateNumber(setValue: (value: number) => void, value: string) {
    setPending(undefined); setShowResult(false); setValue(Number(value));
  }
  function changeCropRatio(value: string) {
    setCropRatio(value);
    const ratio = aspect(value, pixels);
    if (!pixels || !ratio) return;
    const width = Math.max(1, Math.min(pixels.width, Math.round(pixels.height * ratio)));
    const height = Math.max(1, Math.min(pixels.height, Math.round(width / ratio)));
    updateCrop({ x: Math.round((pixels.width - width) / 2), y: Math.round((pixels.height - height) / 2), width, height });
  }
  function updateCrop(next: ImageCrop) {
    setPending(undefined); setCrop(next);
  }
  function move(index: number, direction: number) {
    setOrder(previous => {
      const next = previous.slice();
      [next[index], next[index + direction]] = [next[index + direction], next[index]];
      return next;
    });
    setPending(undefined);
  }
  function imageResult() {
    if (!pixels || !editableImage) throw new Error('无法读取白板素材。');
    return processBoardImage(tool, pixels, source.name, { tolerance, crop, pixelSize, palette, columns, rows, pixel: source.pixel });
  }
  async function submit(preview = false) {
    if (running.current) return;
    const controller = new AbortController();
    running.current = controller;
    setSaving(true); setError('');
    const { signal } = controller;
    try {
      let result: BoardOutput[];
      if (pending && !preview) result = pending;
      else if (editableImage) result = await imageResult();
      else if (tool === 'gif-extract') result = await extractBoardGif(source, signal);
      else if (sequence) result = await composeBoardFrames(ordered, fps, tool === 'gif-compose' ? 'gif' : 'video', signal);
      else if (tool === 'video-extract') result = await extractBoardVideo(source, times.filter((_, index) => !checkedFrames || checkedFrames.has(index)), signal, imageFormat === 'jpg');
      else if (tool === 'layers') result = await composeBoardLayers(ordered, order.map(id => layers[id]), canvasWidth, canvasHeight, signal);
      else return;
      signal.throwIfAborted();
      setPending(result);
      if (preview) { setShowResult(true); return; }
      await save(result, ordered, signal, tool === 'grid' ? columns : undefined);
      if (!signal.aborted) close();
    } catch (cause) { if (!signal.aborted) setError(describeError(cause)); }
    finally { running.current = undefined; if (!signal.aborted) setSaving(false); }
  }
  const gridValid = !!pixels && columns >= 1 && rows >= 1 && columns <= Math.min(10, pixels.width)
    && rows <= Math.min(10, pixels.height) && Number.isInteger(columns) && Number.isInteger(rows) && columns * rows >= 2;
  const disabled = loading || saving || (editableImage && !pixels) || (tool === 'grid' && !gridValid)
    || (sequence && (!Number.isFinite(fps) || fps < 1 || fps > 60)) || (tool === 'pixel-fix' && (!Number.isInteger(pixelSize) || pixelSize < 1 || pixelSize > 32))
    || (tool === 'video-extract' && (!times.length || checkedFrames?.size === 0)) || (tool === 'layers' && (!canvasWidth || !canvasHeight || order.every(id => !layers[id].visible)));
  const saveable = tool !== 'pixel-check' && tool !== 'preview';
  const field = (label: string, value: number, change: (value: number) => void, min: number, max: number, step = 1) =>
    <label className="field">{uiText(label)}<input type="number" value={value === 0 && min > 0 ? '' : value} min={min} max={max} step={step}
      onChange={event => updateNumber(change, event.target.value)} disabled={saving} /></label>;
  const closeDialog = () => { if (!saving) close(); };
  function initializeVideo(length: number) {
    if (duration || !Number.isFinite(length) || length <= 0) return false;
    setDuration(length); setSeconds(Math.floor(length * 100) / 100 || 0.01);
    return true;
  }
  return <BoardDialog title={title} className="wb-media-dialog" close={closeDialog}>
    <div className="wb-workflow-body" aria-busy={loading || saving}>
      <p className="wb-source-name" title={source.name}>{sources.length === 1 ? source.name : uiText('已选 {0} 个素材', sources.length)}</p>
      {tool === 'preview' && <>
        <div className="wb-media-preview" data-pixel={source.pixel || undefined}>{url && <img className="wb-open-image" src={url} alt={source.name} />}</div>
        {!readOnly && <BoardSelectionTools media={sources} onTool={changeTool} onGenerate={() => {}} canGenerate={false} />}
      </>}
      {tool === 'crop' && pixels && url && <>
        <CropSource src={url} width={pixels.width} height={pixels.height} crop={crop} disabled={saving} onChange={updateCrop} aspect={aspect(cropRatio, pixels)} />
        <div className="wb-media-fields"><label className="field">{uiText('裁剪比例')}<select value={cropRatio} onChange={event => changeCropRatio(event.target.value)}>
          <option value="free">{uiText('自由裁剪')}</option><option value="original">{uiText('原图比例')}</option>
          {['1:1', '4:3', '3:4', '16:9', '9:16'].map(ratio => <option key={ratio}>{ratio}</option>)}
        </select></label></div>
        <CropFields width={pixels.width} height={pixels.height} crop={crop} disabled={saving} onChange={next => {
          const ratio = aspect(cropRatio, pixels);
          updateCrop(ratio ? constrainCropAspect(next, pixels.width, pixels.height, ratio, crop.width !== next.width ? 'width' : 'height') : next);
        }} />
      </>}
      {(tool === 'grid' || tool === 'background' || tool === 'pixel-fix' || tool === 'gif-extract') && <>
        <div className="wb-media-preview" data-pixel={(source.pixel || showResult && tool === 'pixel-fix') || undefined}>
          {url && <div className="wb-media-image" data-sizing={Boolean(pixels) || undefined}
            style={pixels ? { '--wb-media-ratio': pixels.width / pixels.height } as CSSProperties : undefined}>
            <img src={showResult && resultUrl ? resultUrl : url} alt={source.name} />
            {tool === 'grid' && gridValid && <span className="wb-grid-lines" style={{ '--wb-columns': columns, '--wb-rows': rows } as CSSProperties} />}
          </div>}
        </div>
        {tool === 'background' && <label className="field">{uiText('背景容差')} <output>{tolerance}</output><input aria-label={uiText('背景容差')} type="range" min="1" max="100" value={tolerance}
          onChange={event => updateNumber(setTolerance, event.target.value)} disabled={saving} /></label>}
        {tool === 'pixel-fix' && <div className="wb-media-fields">{field('像素块尺寸', pixelSize, setPixelSize, 1, 32)}
          <label className="field">{uiText('颜色数')}<select value={palette} onChange={event => {
            setPalette(event.target.value === 'original' ? 'original' : Number(event.target.value) as PixelArtPalette); setPending(undefined); setShowResult(false);
          }}><option value="original">{uiText('原始颜色')}</option>{fixPalettes.slice(1).map(value => <option key={value}>{value}</option>)}</select></label></div>}
        {tool === 'grid' && <>
          <div className="wb-grid-presets">{gridPresets.map(([c, r]) => <button key={`${c}-${r}`} type="button"
            aria-pressed={columns === c && rows === r} disabled={saving}
            onClick={() => { setColumns(c); setRows(r); setPending(undefined); }}>{c} × {r}</button>)}</div>
          <div className="wb-media-fields">{field('列数', columns, setColumns, 1, 10)}{field('行数', rows, setRows, 1, 10)}</div>
          {gridValid && <small>{uiText('将按从左到右、从上到下的顺序导出 {0} 帧。', columns * rows)}</small>}
        </>}
      </>}
      {tool === 'pixel-check' && <>
        <label className="field">{uiText('像素密度')}<select value={level} onChange={event => setLevel(event.target.value as WhiteboardPixelLevel)}>
          <option value="coarse">{uiText('粗颗粒像素')}</option><option value="classic">{uiText('经典像素')}</option><option value="detailed">{uiText('细节像素')}</option>
        </select></label>
        <BoardCheckReport reports={reports} sources={sources} maxColors={densityColors[level]} />
      </>}
      {sequence && <>
        <div className="wb-media-preview" data-pixel={ordered[frame]?.pixel || undefined}>
          {ordered[frame] && urls[ordered[frame].id] && <img src={urls[ordered[frame].id]} alt={uiText('动画预览')} />}</div>
        <div className="wb-media-fields">{field('每秒帧数', fps, setFps, 1, 60)}</div>
      </>}
      {tool === 'video-extract' && <>
        {url && <video className="wb-media-video" ref={videoPreview} src={url} controls preload="metadata" onLoadedMetadata={event => {
          const player = event.currentTarget;
          if (!initializeVideo(player.duration) && !Number.isFinite(player.duration)) {
            // MediaRecorder WebM files can omit a duration until the browser reaches their last frame.
            seekingEnd.current = true; player.currentTime = 1e10;
          }
        }} onSeeked={event => {
          if (!seekingEnd.current) return;
          seekingEnd.current = false;
          const player = event.currentTarget;
          if (!initializeVideo(Number.isFinite(player.duration) ? player.duration : player.currentTime)) setError('无法确定视频长度。');
          player.currentTime = 0;
        }} onError={() => setError('无法读取或定位视频帧。')} />}
        <div className="wb-media-fields">
          {field('开始时间（秒）', start, value => { setStart(value); setCheckedFrames(undefined); }, 0, duration, 0.01)}
          {field('持续时间（秒）', seconds, value => { setSeconds(value); setCheckedFrames(undefined); }, 0.01, duration, 0.01)}
          {field('每秒帧数', fps, value => { setFps(value); setCheckedFrames(undefined); }, 0.1, 60, 0.1)}
          <label className="field">{uiText('输出格式')}<select value={imageFormat} onChange={event => { setImageFormat(event.target.value); setPending(undefined); }}>
            <option value="png">PNG</option><option value="jpg">JPEG</option></select></label>
        </div>
        {times.length ? <fieldset className="wb-video-frames"><legend>{uiText('选择要导出的帧')}</legend>
          <div className="wb-grid-presets"><button type="button" onClick={() => { setCheckedFrames(undefined); setPending(undefined); }}>{uiText('全选')}</button>
            <button type="button" onClick={() => { setCheckedFrames(new Set()); setPending(undefined); }}>{uiText('清空选择')}</button></div>
          <div>{times.map((time, index) => <div key={index}><input type="checkbox" aria-label={uiText('导出第 {0} 帧', index + 1)} checked={!checkedFrames || checkedFrames.has(index)}
            onChange={event => { const next = new Set(checkedFrames ?? times.map((_, i) => i));
              if (event.target.checked) next.add(index); else next.delete(index); setCheckedFrames(next); setPending(undefined); }} />
            <button className="plain-icon" type="button" title={uiText('预览第 {0} 帧', index + 1)} onClick={() => {
              if (videoPreview.current) { videoPreview.current.pause(); videoPreview.current.currentTime = time; }
            }}>{time.toFixed(2)}s</button></div>)}</div>
        </fieldset> : duration > 0 && <small>{uiText('一次最多提取 100 帧，请减少时间范围或帧率。')}</small>}
      </>}
      {tool === 'layers' && <>
        {showResult && resultUrl && <div className="wb-media-preview"><img className="wb-open-image" src={resultUrl} alt={uiText('图层预览')} /></div>}
        <div className="wb-media-fields">{field('宽度', canvasWidth, setCanvasWidth, 1, 8192)}{field('高度', canvasHeight, setCanvasHeight, 1, 8192)}</div>
      </>}
      {(sequence || tool === 'layers') && <div className="wb-frame-order" aria-label={uiText(sequence ? '帧顺序' : '图层顺序')}>
        {ordered.map((item, index) => <div className="wb-frame-order-item" key={item.id}>
          <div><small>{index + 1}</small>{urls[item.id] && <img src={urls[item.id]} alt="" loading="lazy" />}<span title={item.name}>{item.name}</span>
            {[-1, 1].map(direction => <button type="button" key={direction} className="plain-icon" disabled={index + direction < 0 || index + direction >= ordered.length || saving}
              aria-label={uiText(direction < 0 ? '向前移动' : '向后移动')} onClick={() => move(index, direction)}><Icon name={direction < 0 ? 'up' : 'down'} /></button>)}
          </div>
          {tool === 'layers' && <div className="wb-media-fields">
            {([['x', '左侧坐标', -8192, 8192], ['y', '顶部坐标', -8192, 8192], ['scale', '缩放（%）', 1, 400], ['opacity', '不透明度（%）', 0, 100]] as const)
              .map(([key, label, min, max]) => <div key={key}>{field(label, layers[item.id][key], value => setLayers(old => ({ ...old, [item.id]: { ...old[item.id], [key]: value } })), min, max)}</div>)}
            <label className="wb-layer-visible"><input type="checkbox" checked={layers[item.id].visible} onChange={event => {
              setPending(undefined); setShowResult(false); setLayers(old => ({ ...old, [item.id]: { ...old[item.id], visible: event.target.checked } }));
            }} />{uiText('显示')}</label>
          </div>}
        </div>)}
      </div>}
      {loading && <p role="status">{uiText('正在读取素材…')}</p>}
      {error && <p className="error wb-workflow-error" role="alert">{uiText(error)}</p>}
    </div>
    <footer className="wb-workflow-footer">
      <button type="button" onClick={close} disabled={saving}>{uiText(saveable ? '取消' : '完成')}</button>
      {['background', 'pixel-fix', 'layers'].includes(tool) && <button type="button" disabled={disabled} onClick={() => void submit(true)}>{uiText('预览结果')}</button>}
      {saveable && <button type="button" className="primary" disabled={disabled} onClick={() => void submit()}>
        <Icon name="check" />{uiText(saving ? '正在处理…' : '保存并添加到白板')}</button>}
    </footer>
  </BoardDialog>;
}

function BoardCheckReport({ reports, sources, maxColors }: { reports: ReturnType<typeof inspectBoardPixelArt>[]; sources: BoardMedia[]; maxColors: number }) {
  return <div className="wb-pixel-results">
    {reports.length > 1 && <p>{uiText('尺寸一致')}{' · '}{uiText(reports.every(item => item.width === reports[0].width && item.height === reports[0].height) ? '通过' : '未通过')}
      {' / '}{uiText('脚底线一致')}{' · '}{uiText(reports.every(item => item.baseline === reports[0].baseline) ? '通过' : '未通过')}</p>}
    {reports.map((item, index) => {
      const rows = [
        ['尺寸', `${item.width} × ${item.height}`, item.scale > 1 ? uiText('{0} 倍显示', item.scale) : '', undefined],
        ['半透明像素', item.partialAlpha, '0', !item.partialAlpha], ['颜色数', item.colors > 4096 ? '4096+' : item.colors, `≤ ${maxColors}`, item.colors <= maxColors],
        ['孤立像素', item.isolated, '0', !item.isolated], ['描边覆盖率', item.outline + '%', '', undefined],
        ['脚底行', item.baseline < 0 ? '—' : item.baseline + 1, '', undefined], ['水平中心偏移', item.center ?? '—', '', undefined],
      ] as const;
      return <section key={sources[index].id}><h3>{sources[index].name}</h3><table><thead><tr>
        {['项目', '实测', '要求', '结果'].map(label => <th key={label}>{uiText(label)}</th>)}</tr></thead><tbody>
        {rows.map(([label, value, expected, pass]) => <tr key={label}><th scope="row">{uiText(label)}</th><td>{value}</td><td>{expected || '—'}</td>
          <td data-pass={pass}>{uiText(pass === undefined ? '仅测量' : pass ? '通过' : '未通过')}</td></tr>)}
      </tbody></table></section>;
    })}
  </div>;
}
