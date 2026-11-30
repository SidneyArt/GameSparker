import { uiText } from './language.ts';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react';
import type { Asset, Comment, Region, Version } from '../shared/contracts.ts';
import { asepriteMime, imageMimes } from '../shared/media.ts';
import { ImageBackgroundSelect, type ImageBackground } from './image-background.tsx';
import { imageToolNames, type ImageTool } from './image-processing.ts';
import { AsepritePreview, SequenceControls } from './sequence-preview.tsx';
import { automaticFrameCount, defaultSequenceFps, initialFrameCount, sequenceFrameCounts } from './sprite-sheet.ts';
import { AnnotationButton, captureLayers, captureWholeImage, type AnnotationActions } from './visual-annotation.tsx';
import { Icon, ToolPopover } from './workspace-chrome.tsx';

const ImageProcessingPane = lazy(() => import('./image-processing-pane.tsx').then(module => ({ default: module.ImageProcessingPane })));

interface Props {
  asset: Pick<Asset, 'name' | 'folder'>;
  version: Version;
  comments: Comment[];
  highlighted: string | null;
  highlight(id: string | null): void;
  locate(id: string): void;
  region: Region | null;
  onRegion(region: Region): void;
  comparing: Version | null;
  versions: Version[];
  onExitCompare(id: string): void;
  onRestoreVersion?(id: string): void;
  busy: boolean;
  readOnly?: boolean;
  desktopPresentation?: boolean;
  annotationActions?: AnnotationActions;
  imageTools?: {
    canSave: boolean;
    save(file: File, folder: string, operation: string): Promise<string>;
    overwrite?(file: File, operation: string): Promise<void>;
  };
}

function VersionComparison({ left, right, versions, exit, restore, busy, annotationActions, backdrop, onBackdrop, desktopPresentation }: {
  left: Version; right: Version; versions: Version[]; exit(id: string): void; restore?(id: string): void; busy: boolean; annotationActions?: AnnotationActions;
  backdrop: ImageBackground; onBackdrop(next: ImageBackground): void; desktopPresentation?: boolean;
}) {
  const [[leftVersion, rightVersion], setPair] = useState<[Version, Version]>([left, right]);
  const compareStage = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<'split' | 'overlay' | 'wipe'>('split');
  const [opacity, setOpacity] = useState(50);
  const [boundary, setBoundary] = useState(50);
  const names = { split: '并排', overlay: '叠加', wipe: '擦除' };
  const options = (exclude: string) => versions.map(item =>
    <option key={item.id} value={item.id} disabled={item.id === exclude}>V{item.ordinal} · {item.state === 'draft' ? uiText("草稿") : uiText("已入库")}</option>);
  function select(id: string, side: 'left' | 'right') {
    const selected = versions.find(item => item.id === id);
    if (!selected) return;
    setPair(([previousLeft, previousRight]) => {
      if (side === 'left' && id !== previousRight.id) return [selected, previousRight];
      if (side === 'right' && id !== previousLeft.id) return [previousLeft, selected];
      return [previousLeft, previousRight];
    });
  }
  function moveBoundary(event: ReactPointerEvent<HTMLDivElement>) {
    const bounds = compareStage.current!.getBoundingClientRect();
    if (bounds.width) setBoundary(Math.max(0, Math.min(100, Math.round((event.clientX - bounds.left) / bounds.width * 100))));
  }
  function captureComparison() {
    const stage = compareStage.current!;
    const bounds = stage.getBoundingClientRect();
    const edge = bounds.width * boundary / 100;
    const layers = [...stage.querySelectorAll('img')].map((image, i) => ({
      image, bounds: image.getBoundingClientRect(), contain: true,
      alpha: i === 1 && mode === 'overlay' ? opacity / 100 : 1,
      clip: mode === 'wipe' ? (i === 0 ? new DOMRect(bounds.x, bounds.y, edge, bounds.height) :
        new DOMRect(bounds.x + edge, bounds.y, bounds.width - edge, bounds.height)) : undefined,
    }));
    const setting = mode === 'split' ? '' : ' ' + (mode === 'overlay' ? opacity : boundary) + '%';
    return captureLayers(bounds, layers, leftVersion.filename + ' · V' + leftVersion.ordinal + ' ↔ V' + rightVersion.ordinal +
      ' · ' + uiText(names[mode]) + setting, backdrop === 'checker' ? 'checker' : getComputedStyle(stage).backgroundColor, true);
  }
  return <>
    <div className="image-view-stage" data-annotation-viewport="image">
      <div className="image-view-toolbar" role="group" aria-label={uiText("图像对比设置")}>
        <div className="preview-view-tools">
          <select aria-label={uiText("左侧版本")} value={leftVersion.id} onChange={event => select(event.target.value, 'left')}>{options(rightVersion.id)}</select>
          <button className="plain-icon" aria-label={uiText("交换版本")} title={uiText("交换版本")} onClick={() => setPair(([first, second]) => [second, first])}>⇄</button>
          <select aria-label={uiText("右侧版本")} value={rightVersion.id} onChange={event => select(event.target.value, 'right')}>{options(leftVersion.id)}</select>
          <select aria-label={uiText("对比方式")} value={mode} onChange={event => setMode(event.target.value as typeof mode)}>
            {(['split', 'overlay', 'wipe'] as const).map(key => <option key={key} value={key}>{uiText(names[key])}</option>)}
          </select>
          <ImageBackgroundSelect value={backdrop} onChange={onBackdrop} />
          {mode !== 'split' && <label>{mode === 'overlay' ? uiText("右侧透明度") : uiText("擦除分界线")}<input type="range" min="0" max="100"
            value={mode === 'overlay' ? opacity : boundary} onChange={event => (mode === 'overlay' ? setOpacity : setBoundary)(+event.target.value)} /></label>}
          {(restore || desktopPresentation) && <button className="outline-control" disabled={busy || !restore}
            onClick={restore ? () => restore(leftVersion.id) : undefined}>{uiText("基于左侧恢复")}</button>}
        </div>
        <div className="image-view-actions"><AnnotationButton actions={annotationActions} showUnavailable={desktopPresentation} capture={captureComparison} /></div>
      </div>
      <div ref={compareStage} className={`comparison image-preview-background ${backdrop}${mode === 'split' ? '' : ' overlay'}`} data-mode={mode}
        style={{ '--compare-level': boundary + '%' } as CSSProperties}>
        {[leftVersion, rightVersion].map((item, index) => <figure key={item.id} aria-label={index === 0 ? uiText("左侧版本画面") : uiText("右侧版本画面")}>
          <img src={item.thumbnailUrl ?? item.fileUrl} draggable={false} alt={'V' + item.ordinal} style={mode === 'overlay' && index ? { opacity: opacity / 100 } : undefined} />
        </figure>)}
        {mode === 'wipe' && <div className="model-wipe" aria-hidden="true" onPointerDown={event => {
          if (event.button !== 0 || !event.isPrimary) return;
          event.currentTarget.setPointerCapture(event.pointerId); moveBoundary(event);
        }} onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) moveBoundary(event); }}>
          <Icon name="split" /></div>}
      </div>
    </div>
    <footer className="preview-foot image-compare-foot">
      <span>{uiText("左 V")}{leftVersion.ordinal} · {leftVersion.width} × {leftVersion.height}</span>
      <span>{uiText("右 V")}{rightVersion.ordinal} · {rightVersion.width} × {rightVersion.height}</span>
      <button className="plain" onClick={() => exit(leftVersion.id)}>{uiText("返回预览")}</button>
    </footer>
  </>;
}

const fittedView = { zoom: 100, pan: { x: 0, y: 0 } };

export function Preview({ asset, version, comments, highlighted, highlight, locate, region, onRegion, comparing, versions,
  onExitCompare, onRestoreVersion, busy, readOnly, desktopPresentation, annotationActions, imageTools }: Props) {
  const [{ zoom, pan }, setView] = useState(fittedView);
  const [marking, setDrawing] = useState(false);
  const drawing = marking && !readOnly;
  const [draft, setDraft] = useState<Region | null>(null);
  const [channel, setChannel] = useState('RGBA');
  const [failedSource, setFailedSource] = useState<string>();
  const src = channel === 'RGBA' ? version.thumbnailUrl ?? version.fileUrl : version.fileUrl.replace(/\/file$/, `/channels/${channel}`);
  const imageFailed = failedSource === src;
  const [backdrop, setBackdrop] = useState<ImageBackground>('checker');
  const [asepriteOpen, setAsepriteOpen] = useState(false);
  const [tool, setTool] = useState<{ id: ImageTool; versionId: string }>();
  const toolbox = useRef<HTMLDivElement>(null);
  const [sequenceMode, setSequenceMode] = useState<boolean>();
  const [frameCount, setFrameCount] = useState<number>();
  const [fps, setFps] = useState(defaultSequenceFps);
  const [frameIndex, setFrameIndex] = useState(0);
  const [playing, setPlaying] = useState(() => !matchMedia('(prefers-reduced-motion: reduce)').matches);
  const frame = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ mode: 'draw' | 'pan'; x: number; y: number; moved: boolean } | null>(null);
  const [tip, setTip] = useState({ x: 8, y: 8, visible: false });
  const selectedComment = comments.find(comment => comment.id === highlighted && comment.region);
  const popup = useRef<HTMLDivElement>(null);

  const frameCounts = useMemo(() => sequenceFrameCounts(version), [version]);
  const automatic = useMemo(() => automaticFrameCount(version, asset), [version, asset]);
  const frames = frameCount ?? initialFrameCount(version, frameCounts);
  const showSequence = frameCounts.length > 0 && (sequenceMode ?? (automatic > 1)) && !drawing && !region && !selectedComment;

  useEffect(() => {
    setDrawing(false); setDraft(null); setChannel('RGBA'); setView(fittedView); setAsepriteOpen(false); setTool(undefined);
    setSequenceMode(undefined); setFrameCount(undefined); setFrameIndex(0); setFps(defaultSequenceFps);
    setPlaying(!matchMedia('(prefers-reduced-motion: reduce)').matches);
  }, [version.id]);
  useEffect(() => {
    if (!showSequence || !playing || comparing || imageFailed) return;
    const timer = window.setInterval(() => setFrameIndex(current => (current + 1) % frames), 1000 / fps);
    return () => window.clearInterval(timer);
  }, [showSequence, playing, comparing, imageFailed, frames, fps]);
  useEffect(() => {
    if (imageFailed) return;
    const area = stage.current, panel = popup.current;
    const anchor = selectedComment && frame.current?.querySelector(`[data-comment-id="${selectedComment.id}"]`);
    if (!area || !anchor || !panel) return;
    function position() {
      const bounds = area!.getBoundingClientRect(), box = anchor!.getBoundingClientRect(), label = panel!.getBoundingClientRect();
      const visible = box.bottom > bounds.top && box.top < bounds.bottom && box.right > bounds.left && box.left < bounds.right;
      const mid = (Math.max(bounds.left, box.left) + Math.min(bounds.right, box.right)) / 2 - bounds.left;
      const x = Math.max(8, Math.min(mid - label.width / 2, bounds.width - label.width - 8));
      const above = box.top - bounds.top - label.height - 10;
      setTip({ x, y: above >= 8 ? above : Math.min(box.bottom - bounds.top + 10, bounds.height - label.height - 8), visible });
    }
    position();
    const observer = new ResizeObserver(position);
    observer.observe(area);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [selectedComment, zoom, pan, comparing, showSequence, imageFailed]);

  const point = (event: ReactPointerEvent) => {
    const box = frame.current?.getBoundingClientRect();
    if (!box?.width || !box.height) return;
    return { x: Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)), y: Math.min(1, Math.max(0, (event.clientY - box.top) / box.height)) };
  };
  function start(event: ReactPointerEvent<HTMLDivElement>) {
    if (imageFailed || event.button !== 0 || (event.target as HTMLElement).closest('button, .comment-tip')) return;
    if (drawing && !frame.current?.contains(event.target as Node)) return;
    const origin = drawing ? point(event) : { x: event.clientX - pan.x, y: event.clientY - pan.y };
    if (!origin) return;
    drag.current = { mode: drawing ? 'draw' : 'pan', ...origin, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function move(event: ReactPointerEvent<HTMLDivElement>) {
    const origin = drag.current;
    if (!origin) return;
    origin.moved = true;
    if (origin.mode === 'pan') {
      const pan = { x: event.clientX - origin.x, y: event.clientY - origin.y };
      setView(current => ({ ...current, pan }));
      return;
    }
    const end = point(event);
    if (!end) return;
    setDraft({ x: Math.min(end.x, origin.x), y: Math.min(end.y, origin.y), w: Math.abs(end.x - origin.x), h: Math.abs(end.y - origin.y) });
  }
  function finish() {
    if (drawing && drag.current?.mode === 'draw' && draft && draft.w > 0.005 && draft.h > 0.005) { onRegion(draft); setDrawing(false); }
    drag.current = null; setDraft(null);
  }
  const transform = `translate(${pan.x}px, ${pan.y}px) scale(var(--preview-scale))`;
  const regionStyle = (rect: Region) => ({ left: `${rect.x * 100}%`, top: `${rect.y * 100}%`, width: `${rect.w * 100}%`, height: `${rect.h * 100}%` });
  function changeZoom(by: number, pivot?: { x: number; y: number }) {
    setView(current => {
      const zoom = Math.max(30, Math.min(300, current.zoom + by));
      if (zoom === current.zoom) return current;
      if (!pivot) return { ...current, zoom };
      const ratio = zoom / current.zoom;
      return { zoom, pan: {
        x: pivot.x - (pivot.x - current.pan.x) * ratio,
        y: pivot.y - (pivot.y - current.pan.y) * ratio,
      } };
    });
  }
  const aseprite = version.mime === asepriteMime;
  const aspect = version.width / (version.height * (showSequence ? frames : 1));
  const source = useMemo(() => ({ url: version.fileUrl, filename: version.filename, mime: version.mime, folder: asset.folder }),
    [version.fileUrl, version.filename, version.mime, asset.folder]);
  const canProcess = imageTools && imageMimes.includes(version.mime);

  async function captureImageNote() {
    const imageViewport = { aspect, zoom, pan, backdrop };
    const url = channel !== 'RGBA' ? src : aseprite ? version.fileUrl.replace(/\/file$/, '/sprite-frames/0') : version.fileUrl;
    const description = aseprite ? uiText('第 {0} 帧', 1) : showSequence ? uiText('第 {0} 帧', `${frameIndex + 1}/${frames}`) : uiText('原图');
    const source = version.filename + ' · V' + version.ordinal + ' · ' + description + (channel === 'RGBA' ? '' : ' · ' + uiText('{0} 通道', channel));
    const view = await captureWholeImage(url, source, showSequence ? { index: frameIndex, count: frames } : undefined);
    return { ...view, imageViewport };
  }

  function closeTool() {
    setTool(undefined);
    requestAnimationFrame(() => toolbox.current?.querySelector('button')?.focus({ preventScroll: true }));
  }

  if (comparing) return <VersionComparison key={version.id + comparing.id} left={version} right={comparing} versions={versions}
    exit={onExitCompare} restore={readOnly ? undefined : onRestoreVersion} busy={busy}
    annotationActions={readOnly ? undefined : annotationActions} backdrop={backdrop} onBackdrop={setBackdrop}
    desktopPresentation={desktopPresentation} />;
  if (imageTools && canProcess && tool?.versionId === version.id) {
    return <div className="image-view-stage image-processing-view">
      <Suspense fallback={<p className="empty-note" role="status">{uiText('正在打开图片处理工具…')}</p>}>
        <ImageProcessingPane key={version.id + tool.id} tool={tool.id} source={source} background={backdrop} onBackground={setBackdrop}
          {...imageTools} desktopPresentation={desktopPresentation} close={closeTool} />
      </Suspense>
    </div>;
  }

  const image = <img key={src} className={showSequence ? "sequence-strip" : undefined} src={src} alt={version.filename} decoding="async" draggable={false}
    onError={() => { setFailedSource(src); drag.current = null; setDraft(null); setDrawing(false); }} />;
  return <>
    <div className="image-view-stage" data-annotation-viewport="image">
      <div className="image-view-toolbar" role="group" aria-label={uiText("视图设置")}>
        <div className="preview-view-tools">
        <button className="plain" onClick={() => setView(fittedView)}>{uiText("适应窗口")}</button>
        <div className="preview-zoom">
          <button className="plain-icon" aria-label={uiText("缩小")} onClick={() => changeZoom(-10)}>−</button>
          <output aria-label={uiText("缩放比例")}>{zoom}%</output>
          <button className="plain-icon" aria-label={uiText("放大")} onClick={() => changeZoom(10)}>＋</button>
        </div>
        <ImageBackgroundSelect value={backdrop} onChange={setBackdrop} />
        <div className="channel-buttons" role="group" aria-label={uiText("图像通道")}>{['RGBA', 'R', 'G', 'B', 'A'].map(item =>
          <button key={item} aria-label={item} data-channel={item} aria-pressed={channel === item} onClick={() => setChannel(item)}>
            {item === 'RGBA' ? <><span className="red">R</span><span className="green">G</span><span className="blue">B</span>A</> : item}</button>)}</div>
        {canProcess && <div className="preview-toolbox" ref={toolbox}>
          <ToolPopover label="" title={uiText("小工具")} tooltip={uiText("小工具")} icon="wrench" menuWidth={176}>{close => <>
            <button type="button" onClick={() => { close(); setTool({ id: 'pixel-art', versionId: version.id }); }}>
              <Icon name="grid" />{uiText(imageToolNames['pixel-art'])}</button>
            <button type="button" onClick={() => { close(); setTool({ id: 'outline', versionId: version.id }); }}>
              <Icon name="square" />{uiText(imageToolNames.outline)}</button>
            <button type="button" onClick={() => { close(); setTool({ id: 'crop', versionId: version.id }); }}>
              <Icon name="crop" />{uiText(imageToolNames.crop)}</button>
            <button type="button" onClick={() => { close(); setTool({ id: 'chroma-key', versionId: version.id }); }}>
              <Icon name="scissors" />{uiText(imageToolNames['chroma-key'])}</button>
          </>}</ToolPopover>
        </div>}
        {(aseprite || frameCounts.length > 0) && <button className="outline-control" disabled={drawing || !!region || !!selectedComment} onClick={() => {
          if (aseprite) setAsepriteOpen(true);
          else { setSequenceMode(!showSequence); setView(fittedView); }
        }}><Icon name={showSequence ? 'image' : 'play'} />{showSequence ? uiText("原图预览") : uiText("序列帧预览")}</button>}
        </div>
        <div className="image-view-actions">
          {(annotationActions && !readOnly || desktopPresentation) && <AnnotationButton actions={readOnly ? undefined : annotationActions}
            showUnavailable={desktopPresentation} disabled={imageFailed} capture={captureImageNote} />}
          {!readOnly && !annotationActions && !desktopPresentation && <button className="plain-icon" disabled={imageFailed} aria-label={uiText("框选批注")} title={uiText("框选批注")} aria-pressed={drawing} onClick={() => {
            if (!drawing && showSequence) { setSequenceMode(false); setView(fittedView); }
            setDrawing(!drawing); highlight(null);
          }}><Icon name="square" /></button>}
        </div>
      </div>
    <div ref={stage} className={`preview-canvas ${backdrop} ${drawing ? 'drawing' : ''}`} onPointerDown={start} onPointerMove={move}
      onPointerUp={finish} onPointerCancel={() => { drag.current = null; setDraft(null); }} onWheel={event => {
        if (imageFailed || !event.deltaY || drag.current) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        changeZoom(event.deltaY < 0 ? 10 : -10, {
          x: event.clientX - bounds.left - bounds.width / 2,
          y: event.clientY - bounds.top - bounds.height / 2,
        });
      }}>
      {imageFailed ? <div className="host-empty preview-load-error" role="alert">
        <strong>{uiText("图片加载失败")}</strong>
        <button type="button" onClick={() => setFailedSource(undefined)}><Icon name="refresh" />{uiText("重试")}</button>
      </div> : <div className="image-frame" ref={frame} style={{
        transform, '--preview-scale': zoom / 100, '--aspect': aspect,
        '--frame-count': frames, '--frame-index': frameIndex,
      } as React.CSSProperties}>
        {showSequence ? <span className="sequence-clip">{image}</span> : image}
        {!showSequence && comments.map(comment => comment.region && <button key={comment.id} className="annotation" type="button" data-comment-id={comment.id} style={regionStyle(comment.region)}
          data-highlighted={highlighted === comment.id} data-resolved={comment.resolved} aria-label={uiText("查看区域 {0} 的批注", comment.number)} onClick={() => locate(comment.id)}
          onPointerEnter={() => !drawing && highlight(comment.id)} onPointerLeave={() => highlight(null)} onFocus={() => highlight(comment.id)} onBlur={() => highlight(null)}>
          <span>{comment.number}</span>
        </button>)}
        {(draft ?? region) && <div className="annotation pending" style={regionStyle((draft ?? region)!)} />}
      </div>}
      {selectedComment && !drawing && !imageFailed && <div ref={popup} role="tooltip" className="comment-tip" style={{ left: tip.x, top: Math.max(8, tip.y), visibility: tip.visible ? 'visible' : 'hidden' }}>{selectedComment.text}</div>}
    </div>
    </div>
    {showSequence && !imageFailed ? <SequenceControls frames={frames} counts={frameCounts} fps={fps} playing={playing} frame={frameIndex}
      setPlaying={setPlaying} setFrames={count => { setFrameIndex(0); setFrameCount(count); }} setFps={setFps}
      seek={index => { setPlaying(false); setFrameIndex(index); }} />
      : <footer className="preview-foot">{uiText("滚轮缩放 · 拖动平移")}</footer>}
    {asepriteOpen && <AsepritePreview version={version} backdrop={backdrop} onBackdrop={setBackdrop}
      annotationActions={readOnly ? undefined : annotationActions} desktopPresentation={desktopPresentation} close={() => setAsepriteOpen(false)} />}
  </>;
}
