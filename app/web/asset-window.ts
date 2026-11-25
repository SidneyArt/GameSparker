import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

const overscan = 3;
type Layout = 'grid' | 'list';

interface Geometry {
  columns: number;
  rowSize: number;
  gap: number;
  origin: number;
  height: number;
  expandedRow: number;
  expansionHeight: number;
}

interface Viewport {
  layout: Layout;
  geometry: Geometry;
  first: number;
  last: number;
}

export type AssetSlice = { start: number; end: number } | { space: number };

export function assetSlices(count: number, columns: number, first: number, last: number,
  rowSize: number, gap: number, pins: number[]): AssetSlice[] {
  const rows = Math.ceil(count / columns);
  if (!rows) return [];
  const start = Math.min(rows - 1, first);
  const end = Math.max(start + 1, Math.min(rows, last));
  const intervals = [{ start, end }, ...pins.filter(index => index >= 0 && index < count).map(index => {
    const row = Math.floor(index / columns);
    return { start: row, end: row + 1 };
  })].sort((a, b) => a.start - b.start);
  const merged: typeof intervals = [];
  for (const interval of intervals) {
    const prior = merged.at(-1);
    if (prior && prior.end >= interval.start) prior.end = Math.max(prior.end, interval.end);
    else merged.push(interval);
  }
  const result: AssetSlice[] = [];
  let cursor = 0;
  const space = (size: number) => {
    if (size > 0) result.push({ space: size * (rowSize + gap) - gap });
  };
  for (const interval of merged) {
    space(interval.start - cursor);
    result.push({ start: interval.start * columns, end: Math.min(count, interval.end * columns) });
    cursor = interval.end;
  }
  space(rows - cursor);
  return result;
}

export function useAssetWindow(scrollRef: RefObject<HTMLDivElement | null>, layout: Layout, thumb: number, enabled: boolean,
  expansion?: { row: number; content: RefObject<HTMLElement | null> }) {
  const expandedRow = expansion?.row ?? -1;
  const expandedContent = expansion?.content;
  const collection = useRef<HTMLElement | null>(null);
  const [viewport, setViewport] = useState<Viewport>();
  const refresh = useRef<() => void>(() => {});
  const setCollection = useCallback((node: HTMLElement | null) => { collection.current = node; }, []);

  useLayoutEffect(() => {
    const scroll = scrollRef.current, surface = collection.current;
    if (!enabled || !scroll || !surface) return;
    let geometry: Geometry | undefined;
    let frame = 0;

    function update() {
      if (!geometry) return;
      const current = geometry;
      const pitch = current.rowSize + current.gap;
      const offset = scroll!.scrollTop - current.origin;
      const expansionStart = (current.expandedRow + 1) * pitch;
      const rowOffset = (position: number) => position - Math.min(current.expansionHeight, Math.max(0, position - expansionStart));
      const first = Math.max(0, Math.floor(rowOffset(offset) / pitch) - overscan);
      const last = Math.max(first + 1, Math.ceil(rowOffset(offset + current.height) / pitch) + overscan);
      setViewport(previous => previous?.layout === layout && previous.first === first && previous.last === last &&
        previous.geometry.columns === current.columns && previous.geometry.rowSize === current.rowSize && previous.geometry.gap === current.gap &&
        previous.geometry.origin === current.origin && previous.geometry.height === current.height &&
        previous.geometry.expandedRow === current.expandedRow && previous.geometry.expansionHeight === current.expansionHeight
        ? previous : { layout, first, last, geometry: current });
    }

    function measure() {
      const style = getComputedStyle(surface!);
      const rowSize = surface!.querySelector<HTMLElement>('[data-entry-index]')?.getBoundingClientRect().height;
      if (!rowSize || !scroll!.clientHeight) return;
      const columns = layout === 'grid' ? Math.max(1, style.gridTemplateColumns.trim().split(/\s+/).length) : 1;
      geometry = { columns, rowSize, gap: parseFloat(style.rowGap) || 0, height: scroll!.clientHeight, expandedRow,
        expansionHeight: expandedRow < 0 ? 0 : expandedContent?.current?.getBoundingClientRect().height ?? 0,
        origin: scroll!.scrollTop + surface!.getBoundingClientRect().top - scroll!.getBoundingClientRect().top
          - scroll!.clientTop + (parseFloat(style.paddingTop) || 0) };
      update();
    }

    function queue() {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; update(); });
    }

    const observer = new ResizeObserver(measure);
    observer.observe(scroll);
    observer.observe(surface);
    scroll.addEventListener('scroll', queue, { passive: true });
    refresh.current = measure;
    measure();
    return () => {
      refresh.current = () => {};
      scroll.removeEventListener('scroll', queue);
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [enabled, layout, thumb, scrollRef, expandedRow, expandedContent]);

  const current = enabled && viewport?.layout === layout ? viewport : undefined;
  const scrollTo = (index: number, centered: boolean) => {
    const scroll = scrollRef.current, dimensions = current?.geometry;
    if (!scroll || !dimensions) return;
    const { columns, rowSize, gap, origin, height, expandedRow, expansionHeight } = dimensions;
    const row = Math.floor(index / columns);
    const rowTop = origin + row * (rowSize + gap) + (row > expandedRow ? expansionHeight : 0);
    if (centered) scroll.scrollTop = rowTop - (height - rowSize) / 2;
    else if (rowTop < scroll.scrollTop) scroll.scrollTop = rowTop;
    else if (rowTop + rowSize > scroll.scrollTop + height) scroll.scrollTop = rowTop + rowSize - height;
    refresh.current();
  };

  return { setCollection, scrollTo, slices(count: number, pins: number[]) {
    if (!enabled) return [{ start: 0, end: count }];
    const { columns, rowSize, gap } = current?.geometry ?? { columns: 1, rowSize: layout === 'grid' ? thumb * .8 + 40 : 35 + (thumb - 104) * .3, gap: 0 };
    return assetSlices(count, columns, current?.first ?? 0, current?.last ?? 48, rowSize, gap, pins);
  } };
}
