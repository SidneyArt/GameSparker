import { useRef, useState } from 'react';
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

export function CropSource({ src, width, height, crop, disabled, onChange }: CropProps & { src: string }) {
  const start = useRef<{ id: number; x: number; y: number }>(undefined);
  const [draft, setDraft] = useState<ImageCrop>();
  const box = draft ?? crop;
  function point(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: Math.min(width, Math.max(0, Math.round((event.clientX - rect.left) * width / rect.width))),
      y: Math.min(height, Math.max(0, Math.round((event.clientY - rect.top) * height / rect.height))),
    };
  }
  function bounds(event: PointerEvent<HTMLDivElement>) {
    const from = start.current;
    if (from?.id !== event.pointerId) return;
    const to = point(event);
    if (from.x === to.x && from.y === to.y) return;
    const x = Math.min(width - 1, from.x, to.x);
    const y = Math.min(height - 1, from.y, to.y);
    return { x, y, width: Math.max(1, Math.max(from.x, to.x) - x), height: Math.max(1, Math.max(from.y, to.y) - y) };
  }
  function cancel(event: PointerEvent<HTMLDivElement>) {
    if (start.current?.id !== event.pointerId) return;
    start.current = undefined;
    setDraft(undefined);
  }

  return <div className="pixel-art-fit-frame image-crop-source" style={{ '--pixel-art-aspect': width / height } as CSSProperties}
    data-disabled={disabled || undefined} onPointerDown={event => {
      if (disabled || event.button !== 0 || !event.isPrimary || start.current) return;
      start.current = { id: event.pointerId, ...point(event) };
      event.currentTarget.setPointerCapture(event.pointerId);
    }} onPointerMove={event => {
      if (start.current?.id === event.pointerId) setDraft(bounds(event));
    }} onPointerUp={event => {
      const next = bounds(event);
      cancel(event);
      if (next && !disabled) onChange(next);
    }} onLostPointerCapture={cancel} onPointerCancel={cancel}>
    <img src={src} alt={uiText('原图预览')} draggable={false} />
    <div className="image-crop-box" aria-hidden="true" style={{
      left: box.x / width * 100 + '%', top: box.y / height * 100 + '%',
      width: box.width / width * 100 + '%', height: box.height / height * 100 + '%',
    }} />
  </div>;
}
