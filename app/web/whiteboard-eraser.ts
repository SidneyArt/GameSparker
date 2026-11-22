import { defaultWhiteboardStrokeWidth } from '../shared/whiteboard.ts';
import type { WhiteboardDrawingNode } from '../shared/whiteboard.ts';
import { drawingArrowhead, drawingCornerRadius, drawingPath } from './whiteboard-geometry.ts';
import type { Point } from './whiteboard-geometry.ts';

export const eraserRadius = 8;

function arc(center: Point, rx: number, ry: number, start: number, sweep: number, zoom: number): Point[] {
  // More of the curve is needed to describe its outline accurately at high zoom.
  const segments = Math.min(512, Math.max(4, Math.ceil(sweep * Math.sqrt(Math.max(rx, ry) * zoom))));
  return Array.from({ length: segments + 1 }, (_, index) => {
    const angle = start + sweep * index / segments;
    return { x: center.x + rx * Math.cos(angle), y: center.y + ry * Math.sin(angle) };
  });
}

function outlines(node: WhiteboardDrawingNode, zoom: number): Point[][] {
  const { width, height, shape } = node;
  if (shape === 'ellipse') {
    return [arc({ x: width / 2, y: height / 2 }, width / 2, height / 2, 0, 2 * Math.PI, zoom)];
  }
  if (shape === 'diamond') {
    return [[{ x: width / 2, y: 0 }, { x: width, y: height / 2 }, { x: width / 2, y: height },
      { x: 0, y: height / 2 }, { x: width / 2, y: 0 }]];
  }
  if (shape === 'rectangle') {
    const radius = drawingCornerRadius(width, height), quarter = Math.PI / 2;
    const corners = [{ x: width - radius, y: radius }, { x: width - radius, y: height - radius },
      { x: radius, y: height - radius }, { x: radius, y: radius }];
    const path = corners.flatMap((corner, index) => arc(corner, radius, radius, (index - 1) * quarter, quarter, zoom));
    return [[...path, path[0]]];
  }
  const path = drawingPath(node);
  return shape === 'arrow' && path.length >= 2 ? [path, drawingArrowhead(path[0], path[1])] : [path];
}

export function eraserTarget(node: WhiteboardDrawingNode, zoom: number) {
  return { node, outlines: outlines(node, zoom), radius: eraserRadius / zoom + (node.strokeWidth ?? defaultWhiteboardStrokeWidth) / 2 };
}

export type EraserTarget = ReturnType<typeof eraserTarget>;

export function clipEraserSweep(from: Point, to: Point, minimum: Point, maximum: Point): [Point, Point] | undefined {
  const delta = { x: to.x - from.x, y: to.y - from.y };
  let entry = 0, exit = 1;
  for (const axis of ['x', 'y'] as const) {
    if (!delta[axis]) {
      if (from[axis] < minimum[axis] || from[axis] > maximum[axis]) return;
      continue;
    }
    const near = (minimum[axis] - from[axis]) / delta[axis], far = (maximum[axis] - from[axis]) / delta[axis];
    entry = Math.max(entry, Math.min(near, far));
    exit = Math.min(exit, Math.max(near, far));
    if (entry > exit) return;
  }
  const at = (position: number) => ({ x: from.x + delta.x * position, y: from.y + delta.y * position });
  return [entry ? at(entry) : from, exit === 1 ? to : at(exit)];
}

function distanceSquared(point: Point, start: Point, end: Point): number {
  const dx = end.x - start.x, dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  const proj = lengthSquared ? ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared : 0;
  const t = Math.min(1, Math.max(0, proj));
  return (point.x - start.x - dx * t) ** 2 + (point.y - start.y - dy * t) ** 2;
}

function touchesSegment(from: Point, to: Point, first: Point, second: Point, radiusSquared: number): boolean {
  const dx = to.x - from.x, dy = to.y - from.y;
  const ex = second.x - first.x, ey = second.y - first.y;
  const cross = dx * ey - dy * ex;
  if (cross) {
    const x = first.x - from.x, y = first.y - from.y;
    const t = (x * ey - y * ex) / cross, u = (x * dy - y * dx) / cross;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return true;
  }
  return distanceSquared(from, first, second) <= radiusSquared || distanceSquared(to, first, second) <= radiusSquared
    || distanceSquared(first, from, to) <= radiusSquared || distanceSquared(second, from, to) <= radiusSquared;
}

export function sweepHitsDrawing(target: EraserTarget, from: Point, to: Point): boolean {
  const { node, radius } = target;
  // Arrow arms can extend past the bounds of the straight shaft.
  const margin = radius + (node.shape === 'arrow' ? 13 : 0);
  if (Math.max(from.x, to.x) < node.x - margin || Math.min(from.x, to.x) > node.x + node.width + margin
    || Math.max(from.y, to.y) < node.y - margin || Math.min(from.y, to.y) > node.y + node.height + margin) return false;
  const start = { x: from.x - node.x, y: from.y - node.y }, end = { x: to.x - node.x, y: to.y - node.y };
  return target.outlines.some(path => path.some((point, index) =>
    index > 0 && touchesSegment(start, end, path[index - 1], point, radius ** 2)));
}
