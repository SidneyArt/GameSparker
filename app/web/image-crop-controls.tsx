import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CSSProperties, PointerEvent } from 'react';
import type { ImageCrop } from './image-processing.ts';
import { uiText } from './language.ts';

type CropProps = {
  width: number; height: number; crop: ImageCrop; disabled: boolean;
  onChange(crop: ImageCrop): void;
};

function CropField({ label, value, min, max, disabled, onChange }: {
  label: string; value: number; min: number; max: number; disabled: boolean;
  onChange(value: number): void;
}) {
  const [draft, setDraft] = useState<string>();
  return <label>{label}<input type="number" inputMode="numeric" min={min} max={max} step={1} disabled={disabled}
    value={draft ?? value} onChange={event => {
      const { value, valueAsNumber, validity } = event.currentTarget;
      setDraft(value);
      if (validity.valid && Number.isInteger(valueAsNumber)) onChange(valueAsNumber);
    }} onBlur={() => setDraft(undefined)} onKeyDown={event => {
      if (event.key === 'Enter') event.currentTarget.blur();
    }} /></label>;
}

export function CropFields({ width, height, crop, disabled, onChange }: CropProps) {
  return <div className="image-crop-fields" role="group" aria-label={uiText('裁剪范围')}>
    <CropField label="X" value={crop.x} min={0} max={width - 1} disabled={disabled}
      onChange={x => onChange({ ...crop, x, width: Math.min(crop.width, width - x) })} />
    <CropField label="Y" value={crop.y} min={0} max={height - 1} disabled={disabled}
      onChange={y => onChange({ ...crop, y, height: Math.min(crop.height, height - y) })} />
    <CropField label={uiText('宽度')} value={crop.width} min={1} max={width - crop.x} disabled={disabled}
      onChange={width => onChange({ ...crop, width })} />
    <CropField label={uiText('高度')} value={crop.height} min={1} max={height - crop.y} disabled={disabled}
      onChange={height => onChange({ ...crop, height })} />
    <button type="button" disabled={disabled} onClick={() => onChange({ x: 0, y: 0, width, height })}>{uiText('重置')}</button>
  </div>;
}

const handles = ['top', 'bottom', 'left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right'] as const;
type CropAction = 'draw' | 'move' | typeof handles[number];
type Point = { x: number; y: number };
type CropDrag = { id: number; start: Point; crop: ImageCrop; action: CropAction };

const arrowOffsets: Partial<Record<string, Point>> = {
  ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 },
};
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function moveCrop(crop: ImageCrop, dx: number, dy: number, width: number, height: number): ImageCrop {
  return { ...crop, x: clamp(crop.x + dx, 0, width - crop.width), y: clamp(crop.y + dy, 0, height - crop.height) };
}

function dragCrop({ start, action, crop }: CropDrag, point: Point, width: number, height: number): ImageCrop {
  const dx = Math.round(point.x - start.x), dy = Math.round(point.y - start.y);
  const right = crop.x + crop.width, bottom = crop.y + crop.height;
  if (action === 'move') return moveCrop(crop, dx, dy, width, height);
  if (action === 'draw') {
    const x = Math.min(width - 1, Math.round(Math.min(start.x, point.x)));
    const y = Math.min(height - 1, Math.round(Math.min(start.y, point.y)));
    return {
      x, y,
      width: Math.max(1, Math.round(Math.max(start.x, point.x)) - x),
      height: Math.max(1, Math.round(Math.max(start.y, point.y)) - y),
    };
  }
  const x = action.includes('left') ? clamp(crop.x + dx, 0, right - 1) : crop.x;
  const y = action.includes('top') ? clamp(crop.y + dy, 0, bottom - 1) : crop.y;
  const endX = action.includes('right') ? clamp(right + dx, x + 1, width) : right;
  const endY = action.includes('bottom') ? clamp(bottom + dy, y + 1, height) : bottom;
  return { x, y, width: endX - x, height: endY - y };
}

export function constrainCropAspect(crop: ImageCrop, width: number, height: number, aspect: number, axis: 'width' | 'height') {
  const targetWidth = axis === 'width' ? crop.width : crop.height * aspect;
  const nextWidth = clamp(Math.round(Math.min(targetWidth, height * aspect)), 1, width);
  const nextHeight = clamp(Math.round(nextWidth / aspect), 1, height);
  return { x: clamp(crop.x, 0, width - nextWidth), y: clamp(crop.y, 0, height - nextHeight), width: nextWidth, height: nextHeight };
}

const lensSize = 15;
type LensSample = { pixel: Point; cursor: Point };

function CropMagnifier({ image, pixel, cursor }: LensSample & { image: HTMLImageElement | null }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    if (!image?.complete || !image.naturalWidth) return;
    const ctx = canvas.current?.getContext('2d');
    if (!ctx) return;
    const center = Math.floor(lensSize / 2);
    ctx.clearRect(0, 0, lensSize, lensSize);
    ctx.drawImage(image, center - pixel.x, center - pixel.y);
  }, [image, pixel.x, pixel.y]);
  const left = cursor.x + 146 <= innerWidth ? cursor.x + 14 : Math.max(4, cursor.x - 146);
  const top = cursor.y + 169 <= innerHeight ? cursor.y + 14 : Math.max(4, cursor.y - 169);
  return createPortal(<div className="image-crop-magnifier" style={{ left, top }} aria-hidden="true">
    <div className="image-crop-magnifier-pixels">
      <canvas ref={canvas} width={lensSize} height={lensSize} />
    </div>
    <span>{pixel.x}, {pixel.y} px</span>
  </div>, image?.closest(':modal') ?? document.fullscreenElement ?? document.body);
}

export function CropSource({ src, width, height, crop, disabled, onChange, aspect }: CropProps & { src: string; aspect?: number }) {
  const image = useRef<HTMLImageElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { surface.current?.focus({ preventScroll: true }); }, []);
  const drag = useRef<CropDrag>(undefined);
  const [interaction, setInteraction] = useState<{ box: ImageCrop; lens: LensSample }>();
  const box = interaction?.box ?? crop;
  const movable = box.width < width || box.height < height;

  function toImagePoint(event: PointerEvent<HTMLDivElement>): Point {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: clamp((event.clientX - rect.left) * width / rect.width, 0, width),
      y: clamp((event.clientY - rect.top) * height / rect.height, 0, height),
    };
  }

  function preview(event: PointerEvent<HTMLDivElement>, box: ImageCrop, point: Point) {
    setInteraction({ box, lens: {
      cursor: { x: event.clientX, y: event.clientY },
      pixel: { x: Math.min(width - 1, Math.floor(point.x)), y: Math.min(height - 1, Math.floor(point.y)) },
    } });
  }

  function cancel(pointerId: number) {
    if (drag.current?.id !== pointerId) return;
    drag.current = undefined;
    setInteraction(undefined);
  }

  function resize(active: CropDrag, point: Point) {
    const next = dragCrop(active, point, width, height);
    if (!aspect || active.action === 'move') return next;
    const axis = active.action === 'top' || active.action === 'bottom' || active.action === 'draw' && next.width / next.height < aspect ? 'height' : 'width';
    const constrained = constrainCropAspect(next, width, height, aspect, axis);
    if (!active.action.includes('-')) return constrained;
    const anchorX = active.action.endsWith('left') ? active.crop.x + active.crop.width : active.crop.x;
    const anchorY = active.action.startsWith('top') ? active.crop.y + active.crop.height : active.crop.y;
    const fromLeft = active.action.endsWith('left'), fromTop = active.action.startsWith('top');
    const maxWidth = fromLeft ? anchorX : width - anchorX;
    const maxHeight = fromTop ? anchorY : height - anchorY;
    const resized = constrainCropAspect({ ...next, x: 0, y: 0 }, maxWidth, maxHeight, aspect, axis);
    return { ...resized, x: fromLeft ? anchorX - resized.width : anchorX, y: fromTop ? anchorY - resized.height : anchorY };
  }

  return <div ref={surface} className="pixel-art-fit-frame image-crop-source" style={{ '--pixel-art-aspect': width / height } as CSSProperties}
    data-disabled={disabled || undefined} tabIndex={disabled ? -1 : 0} role="region"
    aria-label={uiText('裁剪框，方向键每次移动 1 像素')} aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown"
    onKeyDown={event => {
      const offset = arrowOffsets[event.key];
      if (disabled || !offset || drag.current || event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      event.stopPropagation();
      const next = moveCrop(crop, offset.x, offset.y, width, height);
      if (next.x !== crop.x || next.y !== crop.y) onChange(next);
    }} onPointerDown={event => {
      if (disabled || event.button !== 0 || !event.isPrimary || drag.current) return;
      event.preventDefault();
      const action = (event.target as HTMLElement).dataset.cropAction as CropAction | undefined;
      const start = toImagePoint(event);
      drag.current = { id: event.pointerId, action: action ?? 'draw', start, crop };
      event.currentTarget.focus({ preventScroll: true });
      event.currentTarget.setPointerCapture(event.pointerId);
      preview(event, crop, start);
    }} onPointerMove={event => {
      if (drag.current?.id !== event.pointerId || disabled) return;
      const point = toImagePoint(event);
      preview(event, resize(drag.current, point), point);
    }} onPointerUp={event => {
      const active = drag.current;
      if (active?.id !== event.pointerId) return;
      const point = toImagePoint(event);
      cancel(event.pointerId);
      const stationary = active.action === 'draw'
        && Math.round(active.start.x) === Math.round(point.x) && Math.round(active.start.y) === Math.round(point.y);
      if (!disabled && !stationary) onChange(resize(active, point));
    }} onLostPointerCapture={event => cancel(event.pointerId)} onPointerCancel={event => cancel(event.pointerId)}>
    <img ref={image} src={src} alt={uiText('原图预览')} draggable={false} />
    <div className="image-crop-box" data-crop-action={movable ? 'move' : undefined} aria-hidden="true" style={{
      left: box.x / width * 100 + '%', top: box.y / height * 100 + '%',
      width: box.width / width * 100 + '%', height: box.height / height * 100 + '%',
    }}>
      {handles.map(edge => <span key={edge} className="image-crop-edge" data-crop-action={edge} />)}
    </div>
    {interaction && !disabled && <CropMagnifier image={image.current} {...interaction.lens} />}
  </div>;
}
