import { useEffect, useRef, useState } from 'react';
import type { MouseEvent, PointerEvent } from 'react';
import type { Asset, Reference } from '../shared/contracts.ts';
import type { AssetSelectionMode } from './asset-browser.tsx';
import type { AssetSelectionRect } from './asset-window.ts';

interface Drag {
  scroll: HTMLDivElement;
  pointer: number;
  start: { x: number; y: number };
  point: { x: number; y: number };
  anchor: { x: number; y: number };
  selected: ReadonlyMap<string, Reference>;
  mode: AssetSelectionMode;
  active: boolean;
}
const clamp = (value: number, max: number) => Math.max(0, Math.min(max, value));

function box(drag: Drag) {
  const { scroll } = drag;
  const view = scroll.getBoundingClientRect();
  const x = drag.point.x - view.left - scroll.clientLeft;
  const y = drag.point.y - view.top - scroll.clientTop;
  const endX = scroll.scrollLeft + clamp(x, scroll.clientWidth);
  const endY = scroll.scrollTop + clamp(y, scroll.clientHeight);
  return {
    rect: { left: Math.min(drag.anchor.x, endX), right: Math.max(drag.anchor.x, endX),
      top: Math.min(drag.anchor.y, endY), bottom: Math.max(drag.anchor.y, endY) },
    y,
  };
}

export function useAssetMarquee(selected: ReadonlyMap<string, Reference>, hitTest: (rect: AssetSelectionRect) => Asset[],
  commit: (assets: Asset[], mode: AssetSelectionMode) => void, collection: unknown, layout: string, count: number, thumb: number) {
  const [preview, setPreview] = useState<{ rect: AssetSelectionRect; ids: Set<string> }>();
  const drag = useRef<Drag | undefined>(undefined);
  const frame = useRef(0);
  const swallowClick = useRef(false);
  const hit = useRef(hitTest);
  hit.current = hitTest;

  function cancel() {
    const current = drag.current;
    drag.current = undefined;
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    if (!current) return;
    swallowClick.current = current.active;
    if (current.scroll.hasPointerCapture(current.pointer)) current.scroll.releasePointerCapture(current.pointer);
    if (current.active) setPreview(undefined);
  }

  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (event.key !== 'Escape' || !drag.current?.active) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
    window.addEventListener('keydown', key, true);
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('blur', cancel);
      cancel();
    };
  }, [collection, layout, count, thumb]);

  function paint() {
    frame.current = 0;
    const current = drag.current;
    if (!current?.active) return;
    const { rect, y } = box(current);
    const ids = current.mode === 'replace' ? new Set<string>() : new Set(current.selected.keys());
    for (const asset of hit.current(rect)) {
      if (current.mode === 'toggle' && ids.has(asset.id)) ids.delete(asset.id);
      else ids.add(asset.id);
    }
    setPreview({ rect, ids });
    const { scroll } = current;
    const edge = Math.min(scroll.clientHeight / 4, 35);
    const distance = y < edge ? y - edge : Math.max(0, y - scroll.clientHeight + edge);
    const offset = scroll.scrollTop;
    if (distance) scroll.scrollTop += Math.sign(distance) * Math.min(26, Math.max(1, Math.abs(distance) / 2.2));
    if (offset !== scroll.scrollTop) schedule();
  }

  function schedule() { if (!frame.current && drag.current?.active) frame.current = requestAnimationFrame(paint); }

  return { preview, handlers: {
    onPointerDown(event: PointerEvent<HTMLDivElement>) {
      swallowClick.current = false;
      if (!event.isPrimary || event.button !== 0 || event.pointerType !== 'mouse' ||
        !(event.target instanceof Element) ||
        event.target.closest('[data-entry-index], thead, button, input, textarea, select, a, [contenteditable="true"]')) return;
      const scroll = event.currentTarget, bounds = scroll.getBoundingClientRect();
      const x = event.clientX - bounds.left - scroll.clientLeft, y = event.clientY - bounds.top - scroll.clientTop;
      if (x < 0 || x >= scroll.clientWidth || y < 0 || y >= scroll.clientHeight) return;
      const point = { x: event.clientX, y: event.clientY };
      drag.current = { scroll, pointer: event.pointerId, start: point, point,
        anchor: { x: x + scroll.scrollLeft, y: y + scroll.scrollTop },
        selected, mode: event.shiftKey ? 'add' : event.ctrlKey || event.metaKey ? 'toggle' : 'replace', active: false };
      scroll.setPointerCapture(event.pointerId);
    },
    onPointerMove(event: PointerEvent<HTMLDivElement>) {
      const current = drag.current;
      if (!current || current.pointer !== event.pointerId) return;
      current.point = { x: event.clientX, y: event.clientY };
      current.active ||= Math.hypot(current.point.x - current.start.x, current.point.y - current.start.y) >= 5;
      if (current.active) event.preventDefault();
      schedule();
    },
    onPointerUp(event: PointerEvent<HTMLDivElement>) {
      const current = drag.current;
      if (!current || current.pointer !== event.pointerId) return;
      if (current.active) {
        current.point = { x: event.clientX, y: event.clientY };
        commit(hit.current(box(current).rect), current.mode);
      }
      cancel();
    },
    onPointerCancel: cancel,
    onLostPointerCapture: cancel,
    onScroll: schedule,
    onClickCapture(event: MouseEvent<HTMLDivElement>) {
      if (!swallowClick.current || !event.detail) return;
      swallowClick.current = false;
      event.stopPropagation();
    },
  } };
}
