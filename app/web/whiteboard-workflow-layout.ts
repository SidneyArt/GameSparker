import type { WhiteboardNode } from '../shared/whiteboard.ts';
import type { Point } from './whiteboard-geometry.ts';

type Bounds = Point & { width: number; height: number };

export function boardSpace(nodes: WhiteboardNode[], position: Point, width: number, height: number): Point {
  const gap = 22;
  const x = Math.round(position.x), base = Math.round(position.y);
  let y = base;
  for (const other of nodes.filter(node => x < node.x + node.width + gap && x + width + gap > node.x).sort((a, b) => a.y - b.y)) {
    if (y + height + gap <= other.y) break;
    if (y < other.y + other.height + gap) y = Math.ceil(other.y + other.height + gap);
  }
  return { x, y };
}

export function boardNeighbors(nodes: WhiteboardNode[], ids: Iterable<string>, fallback: Point): Point {
  const sources = new Set(ids);
  const selected = nodes.filter(node => sources.has(node.id));
  if (!selected.length) return fallback;
  const enclosing = nodes.filter(node => node.type === 'group' && selected.some(source => inside(node, source)));
  return { x: Math.max(...selected.concat(enclosing).map(node => node.x + node.width)) + 72,
    y: Math.min(...selected.map(node => node.y)) };
}

function inside(outer: Bounds, inner: Bounds) {
  return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width
    && inner.y + inner.height <= outer.y + outer.height;
}

export function workflowOutputSizes(outputs: { width?: number; height?: number; file: File }[], columns?: number) {
  const maxColumns = Math.min(outputs.length, columns ?? (outputs.length > 12 ? 6 : 4));
  const sizes = outputs.map(item => {
    const width = outputs.length > 1 ? 192 : 328;
    const ratio = item.width && item.height ? item.height / item.width : .6;
    return { width, height: item.file.type.startsWith('audio/') ? 112 : Math.min(width + 44, Math.max(120, Math.round(width * ratio) + 30)) };
  });
  const spacing = 24;
  const rowHeight = Math.max(...sizes.map(item => item.height)) + spacing;
  const step = sizes[0].width + spacing;
  return { width: maxColumns * step - spacing, height: Math.ceil(outputs.length / maxColumns) * rowHeight - spacing,
    boxes: sizes.map((size, index) => ({ ...size, x: index % maxColumns * step, y: Math.floor(index / maxColumns) * rowHeight })) };
}
