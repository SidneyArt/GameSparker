import { uiText } from './language.ts';
import { PaneDialog } from './pane-dialog.tsx';
import { useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, MouseEvent, PointerEvent, RefObject } from 'react';
import type { VisualMark, VisualMarkHandle, VisualNote, VisualNoteInput } from '../shared/visual-annotations.ts';
import { maxAgentAttachmentBytes } from '../shared/contracts.ts';
import { markBadge, markBadgeTextColor, markBounds, markCaption, markColor, markInk, markPath, markStroke, maxMarkComment, maxMarkText, resizeVisualMark } from '../shared/visual-annotations.ts';
import { describeError } from './api.ts';
import { Icon } from './workspace-chrome.tsx';
import { VisualMarkControls, withinVisualMarkControls } from './visual-mark-controls.tsx';
import './visual-annotation.css';

export interface AnnotationActions {
  save(input: VisualNoteInput): Promise<VisualNote>;
  notes?: VisualNote[];
  attach?(note: VisualNote): void | Promise<void>;
}

export type FrozenView = Pick<VisualNoteInput, 'source' | 'image' | 'width' | 'height'> & {
  viewportInset?: string;
  imageViewport?: { aspect: number; zoom: number; pan: { x: number; y: number }; backdrop: string };
};
type Point = VisualMark['points'][number];
type Layer = { image: CanvasImageSource; bounds: DOMRect; contain?: boolean; clip?: DOMRect; alpha?: number };

export function viewCanvas(width: number, height: number) {
  if (!(width > 0 && height > 0)) throw new Error('当前画面尚未就绪。');
  const scale = Math.min(1, 1920 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  return canvas;
}

export function frozen(canvas: HTMLCanvasElement, source: string): FrozenView {
  let image = canvas.toDataURL('image/png');
  if (image.length > Math.ceil(8 * 1024 ** 2 / 3) * 4) image = canvas.toDataURL('image/webp', .92);
  return { width: canvas.width, height: canvas.height, source: source.slice(0, 1000), image };
}

export async function captureWholeImage(url: string, source: string, slice?: { index: number; count: number }): Promise<FrozenView> {
  const image = new Image();
  image.src = url;
  await image.decode();
  const width = slice ? image.naturalWidth / slice.count : image.naturalWidth;
  const canvas = viewCanvas(width, image.naturalHeight);
  const context = canvas.getContext('2d')!;
  context.drawImage(image, width * (slice?.index ?? 0), 0, width, image.naturalHeight, 0, 0, canvas.width, canvas.height);
  return frozen(canvas, source);
}

/** Compose the visible media layers in screen coordinates, including pan, zoom and clipping. */
export function captureLayers(bounds: DOMRect, layers: Layer[], source: string, background = 'checker', pixelated = false) {
  const canvas = viewCanvas(bounds.width * devicePixelRatio, bounds.height * devicePixelRatio);
  const ctx = canvas.getContext('2d')!;
  ctx.scale(canvas.width / bounds.width, canvas.height / bounds.height);
  ctx.imageSmoothingEnabled = !pixelated;
  ctx.fillStyle = background === 'checker' ? '#2e3034' : background;
  ctx.fillRect(0, 0, bounds.width, bounds.height);
  if (background === 'checker') {
    ctx.fillStyle = '#26292d';
    for (let y = 0; y < bounds.height; y += 9)
      for (let x = (Math.round(y / 9) % 2) * 9; x < bounds.width; x += 18) ctx.fillRect(x, y, 9, 9);
  }
  ctx.translate(-bounds.x, -bounds.y);
  for (const layer of layers) {
    let { x, y, width, height } = layer.bounds;
    if (layer.image instanceof HTMLImageElement) {
      if (!layer.image.complete || !layer.image.naturalWidth) throw new Error('请等待图片加载完成。');
      if (layer.contain) {
        const scale = Math.min(width / layer.image.naturalWidth, height / layer.image.naturalHeight);
        const w = layer.image.naturalWidth * scale, h = layer.image.naturalHeight * scale;
        x += (width - w) / 2; y += (height - h) / 2; width = w; height = h;
      }
    }
    ctx.save();
    if (layer.clip) {
      const clip = layer.clip;
      ctx.beginPath(); ctx.rect(clip.x, clip.y, clip.width, clip.height); ctx.clip();
    }
    ctx.globalAlpha = layer.alpha ?? 1;
    ctx.drawImage(layer.image, x, y, width, height);
    ctx.restore();
  }
  return frozen(canvas, source);
}

function captionBounds(ctx: CanvasRenderingContext2D, mark: VisualMark) {
  const caption = markCaption(mark, ctx.canvas.width, ctx.canvas.height);
  if (!caption?.text) return;
  ctx.font = caption.size + 'px sans-serif';
  return { left: caption.x, top: caption.y,
    right: Math.min(ctx.canvas.width, caption.x + ctx.measureText(caption.text).width), bottom: caption.y + caption.size * 1.2 };
}

const markPaths = new WeakMap<VisualMark, { width: number; height: number; path: Path2D }>();

function drawingPath(mark: VisualMark, width: number, height: number) {
  const cached = markPaths.get(mark);
  if (cached?.width === width && cached.height === height) return cached.path;
  const path = new Path2D(markPath(mark, width, height));
  markPaths.set(mark, { width, height, path });
  return path;
}

function drawMarks(ctx: CanvasRenderingContext2D, marks: VisualMark[], selection?: number) {
  const { width, height } = ctx.canvas;
  const stroke = markStroke(width, height);
  ctx.lineWidth = stroke;
  ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.textBaseline = 'alphabetic';
  for (const mark of marks) {
    const ink = markInk(mark);
    ctx.strokeStyle = ink; ctx.fillStyle = ink;
    if (mark.type !== 'text') ctx.stroke(drawingPath(mark, width, height));
    const caption = markCaption(mark, width, height);
    if (caption?.text) {
      ctx.font = caption.size + 'px sans-serif';
      ctx.fillText(caption.text, caption.x, caption.y + caption.size);
    }
  }
  const selected = selection !== undefined && marks[selection];
  if (selected) {
    const bounds = markBounds(selected);
    const caption = captionBounds(ctx, selected);
    const left = Math.min(bounds.left * width, caption?.left ?? Infinity);
    const right = Math.max(bounds.right * width, caption?.right ?? -Infinity);
    const top = Math.min(bounds.top * height, caption?.top ?? Infinity);
    const bottom = Math.max(bounds.bottom * height, caption?.bottom ?? -Infinity);
    ctx.save();
    ctx.strokeStyle = '#9bc3ff'; ctx.lineWidth = Math.max(1, stroke / 2);
    ctx.setLineDash([stroke * 1.4, stroke]);
    ctx.strokeRect(left - stroke, top - stroke, right - left + stroke * 2, bottom - top + stroke * 2);
    ctx.restore();
  }
}

function drawBadges(ctx: CanvasRenderingContext2D, marks: VisualMark[]) {
  const { width, height } = ctx.canvas;
  ctx.save();
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const mark of marks) {
    const badge = markBadge(mark, width, height);
    if (!badge) continue;
    const { number, x, y, radius } = badge;
    ctx.fillStyle = markInk(mark);
    ctx.beginPath(); ctx.arc(x, y, radius, 0, 2 * Math.PI); ctx.fill();
    ctx.fillStyle = markBadgeTextColor(mark);
    ctx.font = '600 ' + radius * (number < 100 ? 1.17 : .9) + 'px system-ui';
    ctx.fillText(String(number), x, y);
  }
  ctx.restore();
}

// Keep text and strokes legible on a whole-image annotation of a small sprite.
function markSize(width: number, height: number) {
  const scale = Math.max(1, 640 / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

export async function annotatedFile(input: VisualNoteInput) {
  const img = new Image();
  img.src = input.image; await img.decode();
  const size = markSize(input.width, input.height);
  const canvas = viewCanvas(size.width, size.height);
  const ctx = canvas.getContext('2d')!;
  if (canvas.width > input.width) ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  drawMarks(ctx, input.marks);
  drawBadges(ctx, input.marks);
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('无法生成批注截图。');
  return annotationAttachment(blob, uiText('画面批注'));
}

export async function annotationAttachment(png: Blob, filename: string) {
  if (png.size <= maxAgentAttachmentBytes) return new File([png], filename + '.png', { type: 'image/png' });
  const bitmap = await createImageBitmap(png);
  try {
    const canvas = viewCanvas(bitmap.width, bitmap.height);
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const compressed = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', .85));
    if (!compressed || compressed.size > maxAgentAttachmentBytes) throw new Error('批注截图超过了会话的图片大小上限。');
    return new File([compressed], filename + (compressed.type === 'image/webp' ? '.webp' : '.png'), { type: compressed.type });
  } finally { bitmap.close(); }
}

function MarkLayer({ width, height, marks, selection, canvasRef }: {
  width: number; height: number; marks: VisualMark[]; selection?: number; canvasRef?: RefObject<HTMLCanvasElement | null>;
}) {
  const ownCanvas = useRef<HTMLCanvasElement>(null);
  const canvas = canvasRef ?? ownCanvas;
  const size = markSize(width, height);
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (ctx) { ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height); drawMarks(ctx, marks, selection); }
  }, [canvas, marks, selection, width, height]);
  return <canvas ref={canvas} width={size.width} height={size.height} aria-hidden="true" />;
}

function MarkBadges({ marks, width, height, change, advance, end, disabled, focusIndex, finishFocus }: {
  marks: VisualMark[]; width: number; height: number;
  change?(index: number, value: string): void; advance?(index: number): void; end?(): void; disabled?: boolean;
  focusIndex?: number; finishFocus?(): void;
}) {
  const layer = useRef<HTMLDivElement>(null);
  const focusInput = useRef<HTMLTextAreaElement>(null);
  const dismiss = useRef<ReturnType<typeof setTimeout>>(undefined);
  const id = useId();
  const [hovered, setHovered] = useState<number>();
  const [space, setSpace] = useState({ left: 0, right: 0, width: 0, top: 0, height: 0, bottom: 0, scale: 1 });
  function hideComment() {
    if (dismiss.current !== undefined) return;
    // Leave time to cross from the mark to its comment card.
    dismiss.current = setTimeout(() => { dismiss.current = undefined; setHovered(undefined); }, 280);
  }
  function keepComment(index: number) {
    clearTimeout(dismiss.current); dismiss.current = undefined;
    setHovered(index);
  }
  const hoverComment = useEffectEvent((event: globalThis.PointerEvent, frame: HTMLElement, context: CanvasRenderingContext2D) => {
    if (event.pointerType === 'touch' || event.buttons) return;
    const badge = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-mark-comment-index]') : null;
    if (badge) { keepComment(Number(badge.dataset.markCommentIndex)); return; }
    const box = frame.getBoundingClientRect();
    if (!(box.width > 0 && box.height > 0)) return;
    const point = { x: (event.clientX - box.x) / box.width, y: (event.clientY - box.y) / box.height };
    const index = hitMark(context, marks, point, box.width, true, change ? 'numbered' : 'commented');
    if (index >= 0) keepComment(index);
    else hideComment();
  });
  useEffect(() => {
    const frame = layer.current?.closest<HTMLElement>('.visual-note-frame');
    const context = frame?.querySelector('canvas')?.getContext('2d');
    if (!frame || !context) return;
    const handleMove = (event: globalThis.PointerEvent) => hoverComment(event, frame, context);
    const beginGesture = (event: globalThis.PointerEvent) => {
      if (onComment(event.target)) return;
      clearTimeout(dismiss.current); dismiss.current = undefined;
      setHovered(undefined);
    };
    frame.addEventListener('pointermove', handleMove);
    frame.addEventListener('pointerleave', hideComment);
    frame.addEventListener('pointerdown', beginGesture);
    return () => {
      frame.removeEventListener('pointermove', handleMove);
      frame.removeEventListener('pointerleave', hideComment);
      frame.removeEventListener('pointerdown', beginGesture);
      clearTimeout(dismiss.current); dismiss.current = undefined;
    };
  }, []);
  useLayoutEffect(() => {
    const overlay = layer.current;
    const stage = overlay?.closest('.visual-note-stage');
    if (!overlay || !stage) return;
    const measure = () => {
      const view = overlay.getBoundingClientRect(), available = stage.getBoundingClientRect();
      if (!(view.width > 0 && view.height > 0)) return;
      const scale = view.width / Math.max(1, overlay.clientWidth);
      setSpace({ left: view.left - available.left, width: view.width, right: available.right - view.right,
        top: view.top - available.top, height: view.height, bottom: available.bottom - view.bottom, scale });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(overlay);
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (focusIndex === undefined) return;
    focusInput.current?.focus({ preventScroll: true });
    finishFocus?.();
  }, [focusIndex, finishFocus]);
  return <div ref={layer} className="visual-note-mark-layer" style={space.width ? {
    '--card-viewport-left': -space.left / space.width * 100 + '%',
    '--card-viewport-right': (1 + space.right / space.width) * 100 + '%',
    '--card-viewport-top': -space.top / space.height * 100 + '%',
    '--card-viewport-bottom': -space.bottom / space.height * 100 + '%',
  } as CSSProperties : undefined}>{marks.map((mark, index) => {
    const badge = markBadge(mark, width, height);
    if (!badge || mark.type === 'text') return null;
    const y = badge.y / height;
    const above = space.top + y * space.height, below = space.bottom + (1 - y) * space.height;
    const placeAbove = above >= 92 || above >= below;
    const cardId = id + '-' + badge.number;
    return <div key={index} className="visual-note-mark" data-comment-control data-mark-comment-index={index} data-above={placeAbove}
      data-show-comment={index === focusIndex || index === hovered ? '' : undefined}
      style={{ '--badge-x': badge.x / width * 100 + '%', '--badge-y': badge.y / height * 100 + '%',
        '--badge-diameter': badge.radius * 200 / width + 'cqw', '--badge-fill': markInk(mark),
        '--badge-text': markBadgeTextColor(mark), '--badge-card-room': Math.max(0, (placeAbove ? above : below) - 24) / space.scale + 'px' } as CSSProperties}>
      <button type="button" className="visual-note-mark-badge" aria-label={uiText("编号批注 ") + badge.number}
        aria-controls={change ? cardId : undefined} aria-describedby={!change && mark.comment ? cardId : undefined} disabled={disabled}
        title={advance ? uiText("点击增加编号，最后一位回到 1") : undefined} onClick={advance ? () => advance(index) : undefined}>{badge.number}</button>
      {change ? <div id={cardId} className="visual-note-mark-card"><textarea ref={index === focusIndex ? focusInput : undefined} rows={2} maxLength={maxMarkComment}
        aria-label={uiText("批注 ") + badge.number + uiText(" 内容")} placeholder={uiText("添加批注…")} value={mark.comment ?? ''} disabled={disabled}
        onChange={event => change(index, event.target.value)} onBlur={end} onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === 'Escape' || event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault(); event.stopPropagation();
            event.currentTarget.closest('.visual-note-mark')?.querySelector('button')?.focus({ preventScroll: true });
          }
        }} /></div> : mark.comment && <p id={cardId} className="visual-note-mark-card">{mark.comment}</p>}
    </div>;
  })}</div>;
}

function NoteViewerImage({ note, onDoubleClick, onBlankClick }: {
  note: VisualNote; onDoubleClick?(): void; onBlankClick?(): void;
}) {
  const size = markSize(note.width, note.height);
  return <div className="visual-note-stage" onClick={event => {
    if (event.target === event.currentTarget) onBlankClick?.();
  }}><div className="visual-note-frame" style={{ aspectRatio: note.width / note.height, '--aspect': note.width / note.height } as CSSProperties}
    onDoubleClick={event => {
      if (!onComment(event.target)) onDoubleClick?.();
    }}>
    <img src={note.imageUrl} alt={note.source} /><MarkLayer width={note.width} height={note.height} marks={note.marks} />
    <MarkBadges marks={note.marks} {...size} />
  </div></div>;
}

function EnlargedNote({ note, close }: { note: VisualNote; close(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (!ref.current?.open) ref.current?.showModal(); }, []);
  return <dialog ref={ref} className="visual-note-dialog visual-note-viewer visual-note-enlarged" aria-label={uiText("画面批注大图")} closedby="any" onClose={close}
    onKeyDown={event => {
      if (event.key !== 'Escape') return;
      event.preventDefault(); event.stopPropagation();
      event.currentTarget.close();
    }}>
    <header><strong>{uiText("画面批注")}</strong><button type="button" className="plain visual-note-enlarged-close" title={uiText("关闭大图 · Esc")}
      onClick={() => ref.current?.close()}><Icon name="close" />{uiText("关闭大图")}</button></header>
    <NoteViewerImage note={note} onDoubleClick={() => ref.current?.close()} onBlankClick={() => ref.current?.close()} />
  </dialog>;
}

export function VisualNoteViewer({ note, close }: { note: VisualNote; close(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [enlarged, setEnlarged] = useState(false);
  return <><PaneDialog dialogRef={ref} withinPreview className="visual-note-dialog visual-note-viewer" closedby="any" onClose={close} aria-label={uiText("查看画面批注")}>
    <header><strong>{uiText("画面批注")}</strong><div className="visual-note-toolbar">
      <button type="button" className="plain-icon" aria-label={uiText("放大批注图片")} onClick={() => setEnlarged(true)}><Icon name="fullscreen" /></button>
      <button type="button" className="plain-icon" aria-label={uiText("关闭批注")} onClick={() => ref.current?.close()}><Icon name="close" /></button>
    </div></header>
    <NoteViewerImage note={note} onDoubleClick={() => setEnlarged(true)} />
    <footer><small>{note.source}</small>{note.text && <p>{note.text}</p>}</footer>
  </PaneDialog>{enlarged && <EnlargedNote note={note} close={() => setEnlarged(false)} />}</>;
}

export function VisualNoteList({ actions, notes = actions?.notes }: { actions?: AnnotationActions; notes?: VisualNote[] }) {
  const [selected, setSelected] = useState<VisualNote>();
  const [error, setError] = useState('');
  if (!notes?.length) return null;
  return <div className="visual-note-list">
    {notes.map((note, index) => <div key={note.id}>
      <button type="button" onClick={() => setSelected(note)} title={note.source}>{uiText("批注 ") + (index + 1)}{note.text ? ' · ' + note.text : ''}</button>
      {actions?.attach && <button type="button" title={uiText("引用到会话")} aria-label={uiText("引用批注 ") + (index + 1)} onClick={async () => {
        try { setError(''); await actions.attach?.(note); } catch (cause) { setError(describeError(cause)); }
      }}><Icon name="link" /></button>}
    </div>)}
    {error && <p role="alert" className="error">{uiText(error)}</p>}
    {selected && <VisualNoteViewer note={selected} close={() => setSelected(undefined)} />}
  </div>;
}

export function AnnotationButton({ capture, actions, submitFile, disabled, showUnavailable, initialText, importSource, openRequest }: {
  capture(): Promise<FrozenView> | FrozenView; actions?: AnnotationActions;
  submitFile?(input: VisualNoteInput): Promise<void>; disabled?: boolean; showUnavailable?: boolean;
  initialText?: string; importSource?: string; openRequest?(): void;
}) {
  const [editing, setEditing] = useState<{ view: FrozenView; actions?: AnnotationActions; submitFile?: typeof submitFile; initialText?: string }>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const available = Boolean(actions || submitFile);
  const openRequested = useEffectEvent((complete: () => void) => { complete(); void open(); });
  useEffect(() => {
    if (!openRequest || disabled || !available) return;
    // Capture after the expanded canvas has received its first resize.
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => openRequested(openRequest)); });
    return () => cancelAnimationFrame(frame);
  }, [openRequest, disabled, available]);
  if (!available && !showUnavailable) return null;
  async function open() {
    setError(''); setLoading(true);
    try { setEditing({ view: await capture(), actions, submitFile, initialText }); } catch (cause) { setError(describeError(cause)); }
    finally { setLoading(false); }
  }
  async function importImage(file?: File) {
    if (!file || !importSource) return;
    setError(''); setLoading(true);
    try {
      if (!['image/png','image/jpeg','image/webp'].includes(file.type)) throw new Error('请选择 PNG、JPEG 或 WebP 截图。');
      const bitmap = await createImageBitmap(file);
      try {
        const canvas = viewCanvas(bitmap.width, bitmap.height);
        canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        setEditing({ view: frozen(canvas, importSource + ' · 导入截图 ' + file.name), actions, submitFile, initialText });
      } finally { bitmap.close(); }
    } catch (cause) { setError(describeError(cause)); }
    finally { setLoading(false); }
  }
  return <><button type="button" className="plain-icon visual-note-trigger" title={uiText("画面批注")} aria-label={uiText("画面批注")}
    disabled={!available || disabled || loading} onClick={available ? () => void open() : undefined}><Icon name="edit" /></button>
    {importSource && <><button type="button" className="plain-icon" title={uiText("导入截图批注")} aria-label={uiText("导入截图批注")}
      disabled={!available || loading} onClick={available ? () => fileInput.current?.click() : undefined}><Icon name="upload" /></button>
      {available && <input ref={fileInput} hidden type="file" aria-label={uiText("选择批注截图")} accept="image/png,image/jpeg,image/webp" onChange={event => {
        const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; void importImage(file);
      }} />}</>}
    {error && <span className="visual-note-error" role="alert">{uiText(error)}<button aria-label={uiText("关闭提示")} onClick={() => setError('')}>×</button></span>}
    {editing && <NoteEditor {...editing} close={() => setEditing(undefined)} />}</>;
}

type TextMark = Extract<VisualMark, { type: 'text' }>;
type ShapeMark = Exclude<VisualMark, TextMark>;
type LabelEdit = { mark: TextMark | Extract<VisualMark, { type: 'rect' }>; text: string; index?: number };
type MarkChange = { mark: VisualMark; index?: number };
type Draft = { marks: VisualMark[]; text: string };
type MarkHover = { index: number; onMark: boolean };
type Gesture = { id: number; origin: Point } & (
  { kind: 'draw'; mark: ShapeMark }
  | { kind: 'move'; mark: VisualMark; index: number; bounds: ReturnType<typeof markBounds> }
  | { kind: 'resize'; mark: VisualMark; index: number; handle: VisualMarkHandle }
);

function replaceMark(marks: VisualMark[], { mark, index }: MarkChange) {
  if (index === undefined) return [...marks, mark];
  return marks[index] === mark ? marks : marks.map((item, i) => i === index ? mark : item);
}

function confirmLabel({ mark, text, index }: LabelEdit, cancelled = false): MarkChange | undefined {
  const value = text.trim();
  if (cancelled || mark.type === 'text' && !value) {
    return mark.type === 'rect' && index === undefined ? { mark } : undefined;
  }
  if ((mark.text ?? '') === value) return { index, mark };
  const updated = mark.type === 'rect' ? { ...mark, text: value || undefined } : { ...mark, text: value };
  return { index, mark: updated };
}

function onComment(target: EventTarget | null) {
  return target instanceof Element && Boolean(target.closest('[data-comment-control]'));
}

function hitMark(ctx: CanvasRenderingContext2D, marks: VisualMark[], point: Point, displayWidth: number, rectInterior: boolean,
  commentMode?: 'numbered' | 'commented') {
  const { width, height } = ctx.canvas;
  const x = point.x * width, y = point.y * height;
  const tolerance = 6 * width / displayWidth;
  ctx.save();
  ctx.lineWidth = markStroke(width, height) + 2 * tolerance;
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const index = marks.findLastIndex(mark => {
    if (commentMode && (mark.type === 'text' || mark.number === undefined || commentMode === 'commented' && !mark.comment)) return false;
    const caption = captionBounds(ctx, mark);
    if (caption && x >= caption.left - tolerance && x <= caption.right + tolerance &&
      y >= caption.top - tolerance && y <= caption.bottom + tolerance) return true;
    if (mark.type === 'text') return false;
    if (mark.type === 'rect' && rectInterior) {
      const { left, right, top, bottom } = markBounds(mark);
      return x >= left * width - tolerance && x <= right * width + tolerance &&
        y >= top * height - tolerance && y <= bottom * height + tolerance;
    }
    return ctx.isPointInStroke(drawingPath(mark, width, height), x, y);
  });
  ctx.restore();
  return index;
}

function markControls(target: EventTarget | null) {
  return target instanceof Element ? target.closest<HTMLElement>('[data-visual-mark-controls]') : null;
}

function markHandle(target: EventTarget | null) {
  return target instanceof Element ? target.closest<HTMLElement>('[data-visual-mark-handle]')?.dataset.visualMarkHandle as VisualMarkHandle | undefined : undefined;
}

function NoteEditor({ view: { viewportInset, imageViewport, ...view }, actions, submitFile, close, initialText = '' }: {
  view: FrozenView; actions?: AnnotationActions; submitFile?(input: VisualNoteInput): Promise<void>; initialText?: string; close(): void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [history, setHistory] = useState<{ drafts: Draft[]; index: number }>(() => ({ drafts: [{ marks: [], text: initialText }], index: 0 }));
  const draft = history.drafts[history.index];
  const { marks } = draft;
  const [tool, setTool] = useState<VisualMark['type'] | 'move'>('rect');
  const [addComments, setAddComments] = useState(true);
  const [focusComment, setFocusComment] = useState<number>();
  const finishCommentFocus = useCallback(() => setFocusComment(undefined), []);
  const [ink, setInk] = useState(markColor);
  const [selected, setSelected] = useState<number>();
  const [hovered, setHovered] = useState<MarkHover>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<MarkChange>();
  const [label, setLabel] = useState<LabelEdit>();
  const labelInput = useRef<HTMLInputElement>(null);
  const cancelLabel = useRef(false);
  const active = useRef<Gesture | null>(null);
  const commentEditing = useRef<number | undefined>(undefined);
  const saved = useRef<{ draft: Draft; label?: LabelEdit; note: VisualNote }>(undefined);
  const confirmedLabel = label && confirmLabel(label);
  const selectedMark = selected === undefined ? undefined : marks[selected];

  function record(update: (previous: Draft) => Draft, merge = false) {
    setHistory(current => {
      const previous = current.drafts[current.index];
      const next = update(previous);
      if (next === previous) return current;
      const index = merge && current.index > 0 ? current.index : current.index + 1;
      return { drafts: [...current.drafts.slice(0, index), next], index };
    });
  }
  function recordMarks(update: (previous: VisualMark[]) => VisualMark[], merge = false) {
    record(previous => {
      const marks = update(previous.marks);
      return marks === previous.marks ? previous : { ...previous, marks };
    }, merge);
  }
  function recordMark(change: MarkChange) {
    commentEditing.current = undefined;
    recordMarks(previous => replaceMark(previous, change));
  }
  function removeMark(index: number) {
    if (busy || active.current) return;
    commentEditing.current = undefined;
    setSelected(undefined); setHovered(undefined);
    frame.current?.focus({ preventScroll: true });
    recordMarks(previous => {
      const removed = previous[index];
      if (!removed) return previous;
      const number = removed.type !== 'text' ? removed.number : undefined;
      return previous.filter((_, i) => i !== index).map(mark =>
        number !== undefined && mark.type !== 'text' && mark.number !== undefined && mark.number > number
          ? { ...mark, number: mark.number - 1 } : mark);
    });
  }
  function clearMarks() {
    if (busy || active.current) return;
    commentEditing.current = undefined;
    cancelLabel.current = true;
    setLabel(undefined); setSelected(undefined); setHovered(undefined); setError('');
    frame.current?.focus({ preventScroll: true });
    cancelLabel.current = false;
    record(previous => previous.marks.length || previous.text ? { marks: [], text: '' } : previous);
  }
  function advanceNumber(index: number) {
    if (busy || active.current) return;
    commentEditing.current = undefined;
    recordMarks(previous => {
      const moved = previous[index];
      const number = moved?.type !== 'text' ? moved?.number : undefined;
      if (number === undefined) return previous;
      const next = previous.findIndex(mark => mark.type !== 'text' && mark.number === number + 1);
      if (next >= 0) return previous.map((mark, i) =>
        i === index ? { ...mark, number: number + 1 } : i === next ? { ...mark, number } : mark);
      if (number === 1) return previous;
      return previous.map((mark, i) => mark.type !== 'text' && mark.number !== undefined
        ? { ...mark, number: i === index ? 1 : mark.number + 1 } : mark);
    });
  }
  function editComment(index: number, text: string) {
    const comment = text.replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F\uFFFE\uFFFF]/g, '');
    const mark = marks[index];
    if (!mark || mark.type === 'text' || (mark.comment ?? '') === comment) return;
    const merge = commentEditing.current === index;
    commentEditing.current = index;
    recordMarks(previous => {
      const mark = previous[index];
      return !mark || mark.type === 'text' || (mark.comment ?? '') === comment ? previous
        : replaceMark(previous, { index, mark: { ...mark, comment } });
    }, merge);
  }
  function stepHistory(step: -1 | 1, focusCanvas = false) {
    if (busy || active.current) return;
    if (focusCanvas) frame.current?.focus({ preventScroll: true });
    commentEditing.current = undefined;
    setSelected(undefined); setHovered(undefined);
    setError('');
    setHistory(current => {
      const index = current.index + step;
      return index >= 0 && index < current.drafts.length ? { ...current, index } : current;
    });
  }
  function historyShortcut(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229 ||
      event.altKey || !(event.ctrlKey || event.metaKey)) return;
    const key = event.key.toLowerCase();
    if (key !== 'z' && key !== 'y') return;
    const step = key === 'y' || event.shiftKey ? 1 : -1;
    // Text fields keep their own typing history.
    if (event.target === labelInput.current || event.target instanceof HTMLTextAreaElement) return;
    event.preventDefault(); event.stopPropagation();
    stepHistory(step);
  }
  function placeLabel() {
    const change = label && confirmLabel(label, cancelLabel.current);
    cancelLabel.current = false;
    if (change) recordMark(change);
    setLabel(undefined);
  }
  const pointsAvailable = Math.min(4096, 20000 - marks.reduce((count, mark) => count + mark.points.length, 0));
  function point(event: MouseEvent<HTMLDivElement>, rect = event.currentTarget.getBoundingClientRect()): Point {
    return { x: Math.min(1, Math.max(0, (event.clientX - rect.x) / rect.width)), y: Math.min(1, Math.max(0, (event.clientY - rect.y) / rect.height)) };
  }
  function pick(event: MouseEvent<HTMLDivElement>, at: Point) {
    const context = canvas.current?.getContext('2d');
    return context ? hitMark(context, marks, at, event.currentTarget.getBoundingClientRect().width, tool === 'move') : -1;
  }
  function controlBounds(mark: VisualMark) {
    const bounds = markBounds(mark);
    const context = mark.type === 'text' && canvas.current?.getContext('2d');
    const caption = context ? captionBounds(context, mark) : undefined;
    if (context && caption) {
      bounds.right = Math.max(bounds.right, caption.right / context.canvas.width);
      bounds.bottom = Math.max(bounds.bottom, caption.bottom / context.canvas.height);
    }
    return bounds;
  }
  function hoverMark(event: PointerEvent<HTMLDivElement>) {
    if (busy || label || event.pointerType === 'touch') return;
    if (onComment(event.target)) { setHovered(undefined); return; }
    const controls = markControls(event.target);
    const dimensions = event.currentTarget.getBoundingClientRect();
    const pointAt = point(event, dimensions);
    const index = controls ? Number(controls.dataset.markIndex) : pick(event, pointAt);
    setHovered(previous => {
      const kept = previous && marks[previous.index];
      const next = index >= 0 ? { index, onMark: !controls }
        : previous && kept && withinVisualMarkControls(kept, pointAt, dimensions, controlBounds(kept))
          ? { index: previous.index, onMark: false } : undefined;
      return previous?.index === next?.index && previous?.onMark === next?.onMark ? previous : next;
    });
  }
  function start(event: PointerEvent<HTMLDivElement>) {
    if (busy || event.button !== 0 || !event.isPrimary || active.current || event.target === labelInput.current || onComment(event.target)) return;
    const origin = point(event);
    const id = event.pointerId;
    const handle = markHandle(event.target);
    const controls = handle && markControls(event.target);
    const index = controls ? Number(controls.dataset.markIndex) : pick(event, origin);
    const mark = marks[index];
    if (mark) {
      frame.current?.focus({ preventScroll: true });
      if (label) return;
      setSelected(index);
      active.current = handle ? { id, origin, kind: 'resize', index, mark, handle }
        : { id, origin, kind: 'move', index, mark, bounds: controlBounds(mark) };
      setPending({ index, mark });
    } else {
      setSelected(undefined);
      if (tool === 'move') { frame.current?.focus({ preventScroll: true }); return; }
      const newLabel = confirmedLabel?.index === undefined ? confirmedLabel : undefined;
      if (marks.length + Number(Boolean(newLabel)) >= 100 || pointsAvailable - (newLabel?.mark.points.length ?? 0) < (tool === 'text' ? 1 : 2)) {
        setError('这张截图的标记数量已满，请保存批注或撤销部分标记。'); return;
      }
      if (tool === 'text') {
        event.preventDefault();
        if (label) placeLabel();
        setLabel({ mark: { type: 'text', points: [origin], text: '', color: ink }, text: '' });
        return;
      }
      frame.current?.focus({ preventScroll: true });
      if (label) return;
      active.current = { id, origin, kind: 'draw', mark: { type: tool, points: [origin], color: ink } };
    }
    event.currentTarget.setPointerCapture(id);
  }
  function change(event: PointerEvent<HTMLDivElement>, done: boolean) {
    const gesture = active.current;
    if (!gesture) { if (!done) hoverMark(event); return; }
    if (gesture.id !== event.pointerId) return;
    const dimensions = event.currentTarget.getBoundingClientRect();
    const end = point(event, dimensions);
    if (done) { active.current = null; setPending(undefined); }
    if (gesture.kind !== 'draw') {
      const delta = { x: end.x - gesture.origin.x, y: end.y - gesture.origin.y };
      let mark = gesture.mark;
      if (gesture.kind === 'resize') {
        mark = resizeVisualMark(mark, gesture.handle, delta, dimensions);
      } else {
        const { left, right, top, bottom } = gesture.bounds;
        const dx = Math.max(-left, Math.min(1 - right, delta.x)), dy = Math.max(-top, Math.min(1 - bottom, delta.y));
        if (Math.hypot(dx, dy) > .001) mark = { ...mark, points: mark.points.map(p => ({
          x: Math.min(1, Math.max(0, p.x + dx)), y: Math.min(1, Math.max(0, p.y + dy)),
        })) };
      }
      const update = { index: gesture.index, mark };
      if (!done) setPending(update);
      else {
        const inside = event.clientX >= dimensions.left && event.clientX <= dimensions.right
          && event.clientY >= dimensions.top && event.clientY <= dimensions.bottom;
        setHovered(event.pointerType !== 'touch' && inside && withinVisualMarkControls(mark, end, dimensions, controlBounds(mark))
          ? { index: gesture.index, onMark: true } : undefined);
        if (mark !== gesture.mark) recordMark(update);
      }
      return;
    }
    const previous = gesture.mark.points;
    const points = gesture.mark.type === 'pen'
      ? [...(previous.length < pointsAvailable ? previous : previous.filter((_, index) => index % 2 === 0)), end]
      : [gesture.origin, end];
    const mark = { ...gesture.mark, points };
    gesture.mark = mark;
    if (!done) { setPending({ mark }); return; }
    if (!points.some(p => Math.hypot(p.x - points[0].x, p.y - points[0].y) > .002)) return;
    setHovered(event.pointerType === 'touch' ? undefined : { index: marks.length, onMark: true });
    if (!addComments) recordMark({ mark });
    else {
      const number = marks.reduce((highest, item) => item.type === 'text' ? highest : Math.max(highest, item.number ?? 0), 0) + 1;
      recordMark({ mark: { ...mark, number } });
      setFocusComment(marks.length);
    }
  }
  function cancelGesture(event: PointerEvent<HTMLDivElement>) {
    if (active.current?.id !== event.pointerId) return;
    active.current = null;
    setPending(undefined);
    setHovered(undefined);
  }
  async function finish(attach: boolean) {
    setBusy(true); setError('');
    try {
      const submitted = confirmedLabel ? replaceMark(marks, confirmedLabel) : marks;
      const input = { ...view, text: draft.text.trim(),
        marks: submitted.map(mark => mark.type === 'text' || mark.comment === undefined ? mark : { ...mark, comment: mark.comment.trim() || undefined }) };
      if (actions) {
        const previous = saved.current;
        const note = previous?.draft === draft && previous.label === label ? previous.note : await actions.save(input);
        saved.current = { draft, label, note };
        if (attach) await actions.attach?.(note);
      } else await submitFile!(input);
      ref.current?.close();
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }
  const valid = !busy && (marks.length > 0 || Boolean(confirmedLabel || draft.text.trim()));
  const size = markSize(view.width, view.height);
  const preview = label ? { mark: { ...label.mark, text: label.text.trim() }, index: label.index } : pending;
  const caption = label && preview && markCaption(preview.mark, size.width, size.height);
  const currentInk = selectedMark ? markInk(selectedMark) : ink;
  const movingMark = pending?.index === undefined ? undefined : pending;
  const controlIndex = movingMark?.index ?? hovered?.index ?? selected;
  const controlMark = movingMark?.mark ?? (controlIndex !== undefined ? marks[controlIndex] : undefined);
  const aspect = imageViewport?.aspect ?? view.width / view.height;
  const frameStyle = imageViewport ? {
    transform: `translate(${imageViewport.pan.x}px, ${imageViewport.pan.y}px) scale(var(--preview-scale))`,
    '--preview-scale': imageViewport.zoom / 100,
    '--aspect': aspect,
  } as CSSProperties : { aspectRatio: aspect, '--aspect': aspect } as CSSProperties;
  return <PaneDialog dialogRef={ref} withinPreview className="visual-note-dialog visual-note-editor" data-image-viewport={imageViewport ? '' : undefined}
    aria-label={uiText("画面批注")} onCancel={e => { if (busy) e.preventDefault(); }} onClose={close}
    onKeyDown={historyShortcut} onPointerDown={e => e.stopPropagation()} onPointerUp={e => e.stopPropagation()} onPointerMove={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
    <header><div className="visual-note-toolbar" role="toolbar" aria-label={uiText("批注工具")}>
      {([['move', '选择并移动', 'pointer'], ['rect', '矩形', 'square'], ['arrow', '箭头', 'arrow'], ['pen', '画笔', 'edit']] as const).map(([id, label, icon]) =>
        <button key={id} type="button" className="plain-icon" title={uiText(label)} aria-label={uiText(label)} aria-pressed={tool === id} disabled={busy}
          onClick={() => { setTool(id); setSelected(undefined); }}><Icon name={icon} /></button>)}
      <button type="button" className="plain-icon" title={uiText("文字")} aria-label={uiText("文字")} aria-pressed={tool === 'text'}
        disabled={busy} onClick={() => { setTool('text'); setSelected(undefined); }}><span className="visual-note-type-icon" aria-hidden="true">T</span></button>
      <label className="visual-note-color-picker" title={uiText("批注颜色")}>
        <span className="visual-note-color-swatch" style={{ backgroundColor: currentInk }} aria-hidden="true" />
        <Icon name="down" />
        <input type="color" aria-label={uiText("批注颜色")} disabled={busy} value={currentInk}
          onChange={event => {
            const color = event.target.value;
            if (!selectedMark) setInk(color);
            else if (color !== currentInk) recordMark({ index: selected, mark: { ...selectedMark, color } });
          }} />
      </label>
      <button type="button" className="plain-icon" title={uiText("撤销 (Ctrl+Z)")} aria-label={uiText("撤销")} aria-keyshortcuts="Control+Z Meta+Z"
        disabled={busy || history.index === 0 && !confirmedLabel} onClick={() => stepHistory(-1, true)}><Icon name="undo" /></button>
      <button type="button" className="plain-icon" title={uiText("重做 (Ctrl+Shift+Z / Ctrl+Y)")} aria-label={uiText("重做")}
        aria-keyshortcuts="Control+Shift+Z Control+Y Meta+Shift+Z Meta+Y" disabled={busy || history.index === history.drafts.length - 1 || Boolean(confirmedLabel)}
        onClick={() => stepHistory(1, true)}><Icon name="redo" /></button>
    </div><div className="visual-note-toolbar">
      <button type="button" className="plain" disabled={!valid} onClick={clearMarks}>{uiText("清除批注")}</button>
      <label className="visual-note-append">
        <input type="checkbox" checked={addComments} disabled={busy} onChange={event => setAddComments(event.target.checked)} />{uiText("追加批注")}</label>
      <button type="button" className="plain-icon" aria-label={uiText("关闭批注")} disabled={busy} onClick={() => ref.current?.close()}><Icon name="close" /></button>
    </div></header>
    <div className={imageViewport ? `visual-note-stage preview-canvas ${imageViewport.backdrop}` : 'visual-note-stage'}
      style={viewportInset ? { position: 'absolute', inset: viewportInset } : undefined}>
      <div ref={frame} tabIndex={-1} className={imageViewport ? 'visual-note-frame image-frame' : 'visual-note-frame'} data-tool={tool}
        data-mark-cursor={movingMark && active.current?.kind === 'move' ? 'grabbing' : hovered?.onMark ? 'move' : undefined}
        data-mark-resize={movingMark && active.current?.kind === 'resize' ? active.current.handle : undefined}
        style={frameStyle}
        onPointerDown={start} onPointerMove={event => change(event, false)} onPointerUp={event => change(event, true)}
        onPointerLeave={() => setHovered(undefined)}
        onDoubleClick={event => {
          if (tool !== 'move' || busy || event.target === labelInput.current || onComment(event.target)) return;
          const index = pick(event, point(event));
          const mark = marks[index];
          if (mark?.type === 'text' || mark?.type === 'rect' && mark.text !== undefined) {
            setSelected(undefined);
            setLabel({ index, mark, text: mark.text ?? '' });
          }
        }}
        onPointerCancel={cancelGesture} onLostPointerCapture={cancelGesture}>
      <img src={view.image} alt={uiText("已冻结的预览画面")} /><MarkLayer canvasRef={canvas} width={view.width} height={view.height}
        marks={preview ? replaceMark(marks, preview) : marks} selection={label ? undefined : selected} />
      {!label && controlMark && controlIndex !== undefined && <VisualMarkControls mark={controlMark} index={controlIndex}
        bounds={controlBounds(controlMark)} remove={() => removeMark(controlIndex)} showDelete={!movingMark && hovered?.index === controlIndex} disabled={busy} />}
      <MarkBadges marks={movingMark ? replaceMark(marks, movingMark) : marks} {...size}
        change={editComment} advance={advanceNumber} end={() => { commentEditing.current = undefined; }} disabled={busy}
        focusIndex={focusComment} finishFocus={finishCommentFocus} />
      {label && caption && <input ref={labelInput} autoFocus className="visual-note-text-entry" aria-label={uiText("画面上的文字")}
        placeholder={label.mark.type === 'rect' ? uiText("输入框选标注") : uiText("输入文字")} maxLength={maxMarkText} disabled={busy} value={label.text}
        style={{ '--label-x': caption.x / size.width * 100 + '%', '--label-y': caption.y / size.height * 100 + '%',
          '--label-font': caption.size / size.width, '--label-color': markInk(label.mark) } as CSSProperties}
        onChange={event => setLabel({ ...label, text: event.target.value.replace(/[\p{Cc}\uFFFE\uFFFF]/gu, '') })}
        onBlur={placeLabel} onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === 'Enter' || event.key === 'Escape') {
            event.preventDefault(); event.stopPropagation();
            cancelLabel.current = event.key === 'Escape';
            frame.current?.focus({ preventScroll: true });
          }
        }} />}
    </div></div>
    <footer>
      {error && <p role="alert" className="error">{uiText(error)}</p>}
      <div className="visual-note-buttons">{actions && <button type="button" disabled={!valid} onClick={() => void finish(false)}>{uiText("保存批注")}</button>}
        {(actions?.attach || submitFile) && <button type="button" className="primary" disabled={!valid} onClick={() => void finish(true)}>{uiText("引用到会话")}</button>}</div>
    </footer>
  </PaneDialog>;
}
