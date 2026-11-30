import { uiText } from './language.ts';
import { useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { passes } from './model-scene.ts';
import type { ModelPass } from './model-scene.ts';

type PassOption = { key: ModelPass; enabled: boolean };
const keyOffsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -2, ArrowDown: 2 };

export function ModelPassPicker({ options, selected, change }: {
  options: PassOption[]; selected: ModelPass[]; change(options: PassOption[]): void;
}) {
  const press = useRef<{ id: number; key: ModelPass; x: number; y: number } | null>(null);
  const dragged = useRef(false);
  const [over, setOver] = useState<ModelPass | null>(null);

  function move(from: ModelPass, to: ModelPass) {
    if (from === to) return;
    const next = options.slice();
    const destination = next.findIndex(option => option.key === to);
    const [option] = next.splice(next.findIndex(item => item.key === from), 1);
    next.splice(destination, 0, option);
    change(next);
  }
  function targetAt(event: PointerEvent<HTMLDivElement>) {
    const row = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-channel]');
    return row && event.currentTarget.contains(row) ? row.dataset.channel as ModelPass : null;
  }
  function clear() {
    press.current = null;
    setOver(null);
  }
  const fromIndex = options.findIndex(option => option.key === press.current?.key);
  return <div className="model-pass-picker" role="group" aria-label={uiText("多通道效果预览")}
    onPointerMove={event => {
      const start = press.current;
      if (!start || event.pointerId !== start.id) return;
      if (!dragged.current && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 5) return;
      dragged.current = true;
      setOver(targetAt(event));
    }}
    onPointerUp={event => {
      const start = press.current;
      if (!start || event.pointerId !== start.id) return;
      const target = targetAt(event);
      if (dragged.current && target) move(start.key, target);
      clear();
    }}
    onPointerCancel={clear} onLostPointerCapture={clear}
    onClickCapture={event => {
      if (dragged.current && event.detail) { event.preventDefault(); event.stopPropagation(); }
    }}>
    {options.map(({ key, enabled }, index) => <div className="model-pass-option" key={key} data-channel={key}
      data-insert={over === key && fromIndex !== index ? (fromIndex < index ? 'after' : 'before') : undefined}
      onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary) return;
        dragged.current = false;
        press.current = { id: event.pointerId, key, x: event.clientX, y: event.clientY };
        (event.target as Element).setPointerCapture(event.pointerId);
      }}>
      <button className="model-pass-grip" type="button" aria-label={uiText('调整{0}顺序', uiText(passes[key]))}
        title={uiText("拖动排序，也可使用方向键")} onKeyDown={event => {
          const offset = keyOffsets[event.key];
          if (!offset) return;
          event.preventDefault();
          const target = options[index + offset];
          if (target) move(key, target.key);
        }} />
      <label className="model-check">
        <input type="checkbox" aria-label={uiText(passes[key])} checked={enabled}
          disabled={enabled ? selected.length <= 2 : selected.length >= 5}
          onChange={event => change(options.map(option => option.key === key ? { key, enabled: event.target.checked } : option))} />
        {uiText(passes[key])}{enabled && <small aria-hidden="true">{selected.indexOf(key) + 1}</small>}
      </label>
    </div>)}
  </div>;
}
