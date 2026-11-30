import { uiText } from './language.ts';
import { useState } from 'react';
import type { CSSProperties, PointerEvent } from 'react';

interface Color { hue: number; saturation: number; brightness: number }

export const toRgb = (hex: string) => [1, 3, 5].map(start => parseInt(hex.slice(start, start + 2), 16));
const clamp = (value: number) => Math.max(0, Math.min(1, value));

function hexValue(text: string) {
  const value = text.trim().replace(/^#/, '').toLowerCase();
  if (/^[0-9a-f]{6}$/.test(value)) return '#' + value;
  if (/^[0-9a-f]{3}$/.test(value)) return '#' + [...value].map(digit => digit.repeat(2)).join('');
  return undefined;
}

function fromHex(hex: string, previousHue = 0): Color {
  const [r, g, b] = toRgb(hex).map(channel => channel / 255);
  const brightness = Math.max(r, g, b);
  const chroma = brightness - Math.min(r, g, b);
  let hue = previousHue;
  if (chroma) {
    if (brightness === r) hue = ((g - b) / chroma + 6) % 6 * 60;
    else if (brightness === g) hue = ((b - r) / chroma + 2) * 60;
    else hue = ((r - g) / chroma + 4) * 60;
  }
  return { hue, saturation: brightness ? chroma / brightness : 0, brightness };
}

function toHex({ hue, saturation, brightness }: Color) {
  const sector = hue / 60;
  const chroma = brightness * saturation;
  const intermediate = chroma * (1 - Math.abs(sector % 2 - 1));
  const channels = [
    [chroma, intermediate, 0], [intermediate, chroma, 0], [0, chroma, intermediate],
    [0, intermediate, chroma], [intermediate, 0, chroma], [chroma, 0, intermediate],
  ][Math.floor(sector) % 6];
  return '#' + channels.map(channel => Math.round((channel + brightness - chroma) * 255).toString(16).padStart(2, '0')).join('');
}

export function ColorFilter({ initialColor, initialAccuracy, apply }: {
  initialColor: string;
  initialAccuracy: number;
  apply(color: string, accuracy: number): void;
}) {
  const [text, setText] = useState(initialColor);
  const [color, setColor] = useState(() => fromHex(initialColor));
  const [accuracy, setAccuracy] = useState(initialAccuracy);
  const hex = hexValue(text);

  function pick(next: Color) {
    setColor(next);
    setText(toHex(next));
  }
  function pickPoint(event: PointerEvent<HTMLDivElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    pick({ ...color, saturation: clamp((event.clientX - bounds.left) / bounds.width),
      brightness: 1 - clamp((event.clientY - bounds.top) / bounds.height) });
  }

  return <form className="color-filter" style={{ '--hue': color.hue } as CSSProperties} onSubmit={event => {
    event.preventDefault();
    if (hex) apply(hex, accuracy);
  }}>
    <div className="color-plane" tabIndex={0} role="group" aria-label={uiText("饱和度和明度")} title={uiText("方向键调整饱和度和明度")}
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        pickPoint(event);
      }} onPointerMove={event => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) pickPoint(event);
      }} onKeyDown={event => {
        const step = event.shiftKey ? .1 : .02;
        const horizontal = event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0;
        const vertical = event.key === 'ArrowUp' ? step : event.key === 'ArrowDown' ? -step : 0;
        if (!horizontal && !vertical) return;
        event.preventDefault();
        pick({ ...color, saturation: clamp(color.saturation + horizontal), brightness: clamp(color.brightness + vertical) });
      }}>
      <span aria-hidden="true" style={{ left: `${color.saturation * 100}%`, top: `${(1 - color.brightness) * 100}%` }} />
    </div>
    <input className="color-hue" type="range" aria-label={uiText("色相")} min="0" max="360" value={Math.round(color.hue)}
      onChange={event => pick({ ...color, hue: +event.target.value })} />
    <label className="color-value">{uiText("相近颜色")}<span className="filter-swatch" aria-hidden="true" style={{ background: toHex(color) }} />
      <input value={text} aria-invalid={!hex} autoComplete="off" spellCheck={false} placeholder="#RRGGBB"
        onChange={event => {
          const next = event.target.value;
          const value = hexValue(next);
          setText(next);
          if (value) setColor(current => fromHex(value, current.hue));
        }} onBlur={() => { if (hex) setText(hex); }} />
    </label>
    <label className="color-accuracy">
      <span>{uiText("匹配准确度")}</span><small>{accuracy}%</small>
      <input type="range" aria-label={uiText("匹配准确度")} aria-valuetext={accuracy + '%'} min="0" max="100" value={accuracy}
        onChange={event => setAccuracy(+event.target.value)} />
    </label>
    <button type="submit" className="primary" disabled={!hex}>{uiText("应用")}</button>
  </form>;
}
