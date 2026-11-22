import { PaneDialog } from './pane-dialog.tsx';
import { useEffect, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import type { VisualMark, VisualNote, VisualNoteInput } from '../shared/visual-annotations.ts';
import { maxAgentAttachmentBytes } from '../shared/contracts.ts';
import { markColor, markFontSize, markPath, markStroke, maxMarkText } from '../shared/visual-annotations.ts';
import { describeError } from './api.ts';
import { Icon } from './workspace-chrome.tsx';
import './visual-annotation.css';

export interface AnnotationActions {
  save(input: VisualNoteInput): Promise<VisualNote>;
  notes?: VisualNote[];
  attach?(note: VisualNote): void | Promise<void>;
}

export type FrozenView = Pick<VisualNoteInput, 'source' | 'image' | 'width' | 'height'> & { viewportInset?: string };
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

export async function captureWholeImage(url: string, source: string): Promise<FrozenView> {
  const image = new Image();
  image.src = url;
  await image.decode();
  const canvas = viewCanvas(image.naturalWidth, image.naturalHeight);
  const context = canvas.getContext('2d')!;
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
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

function drawMarks(ctx: CanvasRenderingContext2D, marks: VisualMark[]) {
  const { width, height } = ctx.canvas;
  ctx.lineWidth = markStroke(width, height);
  ctx.strokeStyle = markColor; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const size = markFontSize(width, height);
  ctx.font = size + 'px sans-serif'; ctx.textBaseline = 'alphabetic'; ctx.fillStyle = markColor;
  for (const mark of marks) {
    if (mark.type === 'text') {
      const anchor = mark.points[0];
      if (anchor) ctx.fillText(mark.text, anchor.x * width, anchor.y * height + size);
    } else if (mark.points.length > 1) ctx.stroke(new Path2D(markPath(mark, width, height)));
  }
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
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('无法生成批注截图。');
  return annotationAttachment(blob, '画面批注');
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

function MarkLayer({ width, height, marks }: { width: number; height: number; marks: VisualMark[] }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const size = markSize(width, height);
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (ctx) { ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height); drawMarks(ctx, marks); }
  }, [marks, width, height]);
  return <canvas ref={canvas} width={size.width} height={size.height} aria-hidden="true" />;
}

export function VisualNoteViewer({ note, close }: { note: VisualNote; close(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  return <PaneDialog dialogRef={ref} withinPreview className="visual-note-dialog" onClose={close} aria-label="查看画面批注">
    <header><strong>画面批注</strong><button type="button" className="plain-icon" aria-label="关闭批注" onClick={() => ref.current?.close()}><Icon name="close" /></button></header>
    <div className="visual-note-stage"><div className="visual-note-frame" style={{ aspectRatio: note.width / note.height, '--aspect': note.width / note.height } as React.CSSProperties}>
      <img src={note.imageUrl} alt={note.source} /><MarkLayer width={note.width} height={note.height} marks={note.marks} />
    </div></div><footer><small>{note.source}</small>{note.text && <p>{note.text}</p>}</footer>
  </PaneDialog>;
}

export function VisualNoteList({ actions, notes = actions?.notes }: { actions?: AnnotationActions; notes?: VisualNote[] }) {
  const [selected, setSelected] = useState<VisualNote>();
  const [error, setError] = useState('');
  if (!notes?.length) return null;
  return <div className="visual-note-list">
    {notes.map((note, index) => <div key={note.id}>
      <button type="button" onClick={() => setSelected(note)} title={note.source}>{'批注 ' + (index + 1)}{note.text ? ' · ' + note.text : ''}</button>
      {actions?.attach && <button type="button" title="引用到会话" aria-label={'引用批注 ' + (index + 1)} onClick={async () => {
        try { setError(''); await actions.attach?.(note); } catch (cause) { setError(describeError(cause)); }
      }}><Icon name="link" /></button>}
    </div>)}
    {error && <p role="alert" className="error">{error}</p>}
    {selected && <VisualNoteViewer note={selected} close={() => setSelected(undefined)} />}
  </div>;
}

export function AnnotationButton({ capture, actions, submitFile, disabled, initialText, importSource }: {
  capture(): Promise<FrozenView> | FrozenView; actions?: AnnotationActions;
  submitFile?(input: VisualNoteInput): Promise<void>; disabled?: boolean; initialText?: string; importSource?: string;
}) {
  const [editing, setEditing] = useState<{ view: FrozenView; actions?: AnnotationActions; submitFile?: typeof submitFile; initialText?: string }>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  if (!actions && !submitFile) return null;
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
  return <><button type="button" className="plain-icon visual-note-trigger" title="画面批注" aria-label="画面批注" disabled={disabled || loading} onClick={() => void open()}><Icon name="edit" /></button>
    {importSource && <><button type="button" className="plain-icon" title="导入截图批注" aria-label="导入截图批注" disabled={loading} onClick={() => fileInput.current?.click()}><Icon name="upload" /></button>
      <input ref={fileInput} hidden type="file" aria-label="选择批注截图" accept="image/png,image/jpeg,image/webp" onChange={event => {
        const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; void importImage(file);
      }} /></>}
    {error && <span className="visual-note-error" role="alert">{error}<button aria-label="关闭提示" onClick={() => setError('')}>×</button></span>}
    {editing && <NoteEditor {...editing} close={() => setEditing(undefined)} />}</>;
}

function NoteEditor({ view: { viewportInset, ...view }, actions, submitFile, close, initialText = '' }: {
  view: FrozenView; actions?: AnnotationActions; submitFile?(input: VisualNoteInput): Promise<void>; initialText?: string; close(): void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [marks, setMarks] = useState<VisualMark[]>([]);
  const [tool, setTool] = useState<VisualMark['type']>('rect');
  const [text, setText] = useState(initialText);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<VisualMark>();
  const [label, setLabel] = useState<Extract<VisualMark, { type: 'text' }>>();
  const labelInput = useRef<HTMLInputElement>(null);
  const active = useRef<{ id: number; mark: Exclude<VisualMark, { type: 'text' }> } | null>(null);
  const saved = useRef<VisualNote | undefined>(undefined);
  const placedLabel = label?.text.trim() ? { ...label, text: label.text.trim() } : undefined;
  function placeLabel() {
    if (placedLabel) {
      setMarks(items => [...items, placedLabel]); saved.current = undefined;
    }
    setLabel(undefined);
  }
  const pointsAvailable = Math.min(4096, 20000 - marks.reduce((count, mark) => count + mark.points.length, 0));
  function point(event: PointerEvent<HTMLDivElement>): Point {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (event.clientX - rect.x) / rect.width)), y: Math.min(1, Math.max(0, (event.clientY - rect.y) / rect.height)) };
  }
  function change(event: PointerEvent<HTMLDivElement>, done = false) {
    const path = active.current;
    if (!path || path.id !== event.pointerId) return;
    const end = point(event);
    const old = path.mark.points;
    const points = path.mark.type === 'pen' ? (old.length < pointsAvailable ? [...old, end] : [...old.filter((_, index) => index % 2 === 0), end]) : [old[0], end];
    path.mark = { ...path.mark, points };
    if (done) {
      if (points.some(p => Math.hypot(p.x - points[0].x, p.y - points[0].y) > .002)) {
        setMarks(values => [...values, path.mark]); saved.current = undefined;
      }
      active.current = null; setPending(undefined);
    } else setPending(path.mark);
  }
  async function finish(attach: boolean) {
    setBusy(true); setError('');
    try {
      const input = { ...view, marks: placedLabel ? [...marks, placedLabel] : marks, text: text.trim() };
      if (actions) {
        const note = saved.current ?? await actions.save(input);
        saved.current = note;
        if (attach) await actions.attach?.(note);
      } else await submitFile!(input);
      ref.current?.close();
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }
  const valid = !busy && (marks.length > 0 || Boolean(placedLabel || text.trim()));
  return <PaneDialog dialogRef={ref} withinPreview className="visual-note-dialog" aria-label="画面批注" onCancel={e => { if (busy) e.preventDefault(); }} onClose={close}
    onPointerDown={e => e.stopPropagation()} onPointerUp={e => e.stopPropagation()} onPointerMove={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
    <header><div className="visual-note-toolbar" role="toolbar" aria-label="批注工具">
      {([['rect', '矩形', 'square'], ['arrow', '箭头', 'arrow'], ['pen', '画笔', 'edit']] as const).map(([id, label, icon]) =>
        <button key={id} type="button" className="plain-icon" title={label} aria-label={label} aria-pressed={tool === id} disabled={busy} onClick={() => setTool(id)}><Icon name={icon} /></button>)}
      <button type="button" className="plain-icon" title="文字" aria-label="文字" aria-pressed={tool === 'text'}
        disabled={busy} onClick={() => setTool('text')}><span className="visual-note-type-icon" aria-hidden="true">T</span></button>
      <button type="button" className="plain-icon" title="撤销" aria-label="撤销" disabled={busy || !marks.length && !placedLabel} onClick={() => { setMarks(list => list.slice(0, -1)); saved.current = undefined; }}><Icon name="history" /></button>
    </div><button type="button" className="plain-icon" aria-label="关闭批注" disabled={busy} onClick={() => ref.current?.close()}><Icon name="close" /></button></header>
    <div className="visual-note-stage" style={viewportInset ? { position: 'absolute', inset: viewportInset } : undefined}>
      <div className="visual-note-frame" data-tool={tool} style={{ aspectRatio: view.width / view.height, '--aspect': view.width / view.height } as React.CSSProperties}
      onPointerDown={event => {
        if (busy || event.button !== 0 || !event.isPrimary || active.current || event.target === labelInput.current) return;
        if (marks.length + Number(Boolean(placedLabel)) >= 100 || pointsAvailable - Number(Boolean(placedLabel)) < (tool === 'text' ? 1 : 2)) {
          setError('这张截图的标记数量已满，请保存批注或撤销部分标记。'); return;
        }
        if (tool === 'text') {
          event.preventDefault();
          if (label) placeLabel();
          setLabel({ type: 'text', points: [point(event)], text: '' });
          labelInput.current?.focus();
          return;
        }
        event.currentTarget.setPointerCapture(event.pointerId);
        active.current = { id: event.pointerId, mark: { type: tool, points: [point(event)] } };
      }} onPointerMove={event => change(event)} onPointerUp={event => change(event, true)}
      onPointerCancel={() => { active.current = null; setPending(undefined); }}>
      <img src={view.image} alt="已冻结的预览画面" /><MarkLayer width={view.width} height={view.height} marks={pending ? [...marks, pending] : marks} />
      {label && <input ref={labelInput} autoFocus className="visual-note-text-entry" aria-label="画面上的文字" placeholder="输入文字"
        maxLength={maxMarkText} value={label.text} style={{ '--label-x': label.points[0].x * 100 + '%', '--label-y': label.points[0].y * 100 + '%' } as React.CSSProperties}
        onChange={event => { setLabel({ ...label, text: event.target.value }); saved.current = undefined; }}
        onBlur={placeLabel} onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === 'Enter' || event.key === 'Escape') {
            event.preventDefault(); event.stopPropagation();
            if (event.key === 'Enter') placeLabel(); else setLabel(undefined);
          }
        }} />}
    </div></div>
    <footer><small>{view.source}</small>
      <textarea rows={2} maxLength={1000} aria-label="批注说明" placeholder="描述需要调整的地方…" disabled={busy} value={text} onChange={e => { setText(e.target.value); saved.current = undefined; }} />
      {error && <p role="alert" className="error">{error}</p>}
      <div className="visual-note-buttons">{actions && <button type="button" disabled={!valid} onClick={() => void finish(false)}>保存批注</button>}
        {(actions?.attach || submitFile) && <button type="button" className="primary" disabled={!valid} onClick={() => void finish(true)}>引用到会话</button>}</div>
    </footer>
  </PaneDialog>;
}
