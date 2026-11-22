import type { WhiteboardDrawingNode, WhiteboardGroupNode, WhiteboardNode, WhiteboardShape } from '../shared/whiteboard.ts';

export type Point = { x: number; y: number };
export const resizeHandles = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const;
export type ResizeHandle = typeof resizeHandles[number];

export function drawingPath(node: WhiteboardDrawingNode): Point[] {
  return node.points?.map(([x, y]) => ({ x: node.width * x, y: node.height * y })) ?? [];
}

export function drawingCornerRadius(width: number, height: number) {
  return Math.min(10, width / 6, height / 6);
}

export function drawingArrowhead(start: Point, end: Point): Point[] {
  const dx = end.x - start.x, dy = end.y - start.y;
  const angle = Math.atan2(dy, dx);
  const length = Math.min(13, Math.hypot(dx, dy) / 2);
  const arm = (offset: number) => ({
    x: end.x - length * Math.cos(angle + offset),
    y: end.y - length * Math.sin(angle + offset),
  });
  return [arm(-.46), end, arm(.46)];
}

export function resizeNode(node: WhiteboardNode, handle: ResizeHandle, dx: number, dy: number,
  proportional: boolean, centered: boolean): WhiteboardNode {
  const horizontal = handle.includes('w') ? -1 : handle.includes('e') ? 1 : 0;
  const vertical = handle.includes('n') ? -1 : handle.includes('s') ? 1 : 0;
  const factor = centered ? 2 : 1;
  const minWidth = node.type === 'drawing' ? 2 : 80, minHeight = node.type === 'drawing' ? 2 : 40;
  let width = node.width + horizontal * dx * factor, height = node.height + vertical * dy * factor;
  if (proportional) {
    const scale = horizontal && vertical ? (width * node.width + height * node.height) / (node.width ** 2 + node.height ** 2)
      : horizontal ? width / node.width : height / node.height;
    const clamped = Math.max(scale, minWidth / node.width, minHeight / node.height);
    width = node.width * clamped;
    height = node.height * clamped;
  }
  width = Math.max(minWidth, Math.round(width));
  height = Math.max(minHeight, Math.round(height));
  const x = centered || !horizontal ? node.x + (node.width - width) / 2 : horizontal < 0 ? node.x + node.width - width : node.x;
  const y = centered || !vertical ? node.y + (node.height - height) / 2 : vertical < 0 ? node.y + node.height - height : node.y;
  return { ...node, x: Math.round(x), y: Math.round(y), width, height };
}

export function groupContains(group: WhiteboardGroupNode, node: WhiteboardNode) {
  if (group.id === node.id || (node.type === 'group' && node.width * node.height >= group.width * group.height)) return false;
  return group.x <= node.x && group.y <= node.y && group.x + group.width >= node.x + node.width && group.y + group.height >= node.y + node.height;
}

export function drawingNode(id: string, shape: WhiteboardShape, points: Point[], proportional = false, centered = false): WhiteboardDrawingNode {
  let outline = points;
  if (shape !== 'freehand') {
    const first = points[0], last = points.at(-1)!;
    let dx = last.x - first.x, dy = last.y - first.y;
    if (proportional && (shape === 'line' || shape === 'arrow')) {
      const step = Math.PI / 4, length = Math.hypot(dx, dy);
      const angle = Math.round(Math.atan2(dy, dx) / step) * step;
      dx = length * Math.cos(angle); dy = length * Math.sin(angle);
    } else if (proportional) {
      const side = Math.max(Math.abs(dx), Math.abs(dy));
      dx = Math.sign(dx || 1) * side; dy = Math.sign(dy || 1) * side;
    }
    outline = [
      centered ? { x: first.x - dx, y: first.y - dy } : first,
      { x: first.x + dx, y: first.y + dy },
    ];
  }
  const bounds = outline.reduce((box, point) => ({
    left: Math.min(box.left, point.x), top: Math.min(box.top, point.y),
    right: Math.max(box.right, point.x), bottom: Math.max(box.bottom, point.y),
  }), { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity });
  const x = Math.floor(bounds.left), y = Math.floor(bounds.top);
  const width = Math.max(2, Math.ceil(bounds.right) - x), height = Math.max(2, Math.ceil(bounds.bottom) - y);
  const path = shape === 'freehand' || shape === 'line' || shape === 'arrow'
    ? outline.map(point => [Number(((point.x - x) / width).toFixed(4)), Number(((point.y - y) / height).toFixed(4))] as [number, number])
    : undefined;
  return { id, type: 'drawing', shape, x, y, width, height, ...(path && { points: path }) };
}
