import { uiText } from './language.ts';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent, ReactNode } from 'react';
import { defaultWhiteboardStrokeWidth, maxDrawingPoints, whiteboardShapes } from '../shared/whiteboard.ts';
import type { WhiteboardDocument, WhiteboardEdge, WhiteboardFileNode, WhiteboardGenerationNode, WhiteboardGenerator, WhiteboardGroupNode, WhiteboardNode, WhiteboardShape, WhiteboardSide } from '../shared/whiteboard.ts';
import { BoardMarkdown, BoardTextEditor } from './whiteboard-markdown.tsx';
import { operationId } from './api.ts';
import { Icon } from './workspace-chrome.tsx';
import type { IconName } from './workspace-chrome.tsx';
import { displayColor, DrawingStrokeControls, drawingTools, palette, WhiteboardDrawing } from './whiteboard-drawing.tsx';
import type { DrawingStyle } from './whiteboard-drawing.tsx';
import { clipEraserSweep, eraserRadius, eraserTarget, sweepHitsDrawing } from './whiteboard-eraser.ts';
import type { EraserTarget } from './whiteboard-eraser.ts';
import { drawingNode, groupContains, resizeHandles, resizeNode } from './whiteboard-geometry.ts';
import type { Point, ResizeHandle } from './whiteboard-geometry.ts';
import './whiteboard-editor.css';

export type Insertion = Point & { from?: { id: string; side: WhiteboardSide }; notes?: boolean };
export type BoardFocus = { ids: string[]; select: boolean };
export function insertionOrigin(point: Insertion, width: number, height: number): Point {
  const side = point.from?.side;
  if (!side) return { x: Math.round(point.x), y: Math.round(point.y) };
  const x = side === 'left' ? width : side === 'right' ? 0 : width / 2;
  const y = side === 'top' ? height : side === 'bottom' ? 0 : height / 2;
  return { x: Math.round(point.x - x), y: Math.round(point.y - y) };
}
export function connectInsertion(board: WhiteboardDocument, point: Insertion, nodes: WhiteboardNode[]) {
  const source = point.from && board.nodes.find(node => node.id === point.from!.id);
  if (!source || !point.from) return board.edges;
  const { side } = point.from;
  return [...board.edges, ...nodes.map(node => ({
    id: operationId(), fromNode: source.id, fromSide: side,
    toNode: node.id, toSide: nearestSide(node, port(source, side))
  }))];
}
type Camera = Point & { zoom: number };
type Selection = { type: 'node' | 'edge'; id: string };
type Gesture = { pointerId: number; start: Point } & (
  | { kind: 'pan'; camera: Camera; right?: boolean; dragged?: boolean }
  | { kind: 'box'; origin: Point; initial: string[] }
  | { kind: 'move' | 'resize'; node: WhiteboardNode; handle?: ResizeHandle; ids: string[] }
  | { kind: 'draw'; id: string; shape: WhiteboardShape; points: Point[]; style: DrawingStyle }
  | { kind: 'erase'; last?: Point; targets: EraserTarget[]; erased: Set<string> }
  | { kind: 'wire'; node: WhiteboardNode; side: WhiteboardSide; reconnect?: { id: string; end: 'from' | 'to' } }
);
interface WhiteboardEditorProps {
  board: WhiteboardDocument;
  onChange(next: WhiteboardDocument, group?: string): void;
  undo?(): void;
  redo?(): void;
  readOnly: boolean;
  desktopPresentation?: boolean;
  onAddFiles(point: Insertion): void;
  onDropFiles(transfer: DataTransfer, point: Point): void;
  renderFile(node: WhiteboardFileNode, readOnly: boolean, selected: boolean): ReactNode;
  renderGeneration?(node: WhiteboardGenerationNode, selected: boolean, readOnly: boolean): ReactNode;
  onSelectionChange?(nodes: WhiteboardNode[]): void;
  renderSelection?(nodes: WhiteboardNode[]): ReactNode;
  renderCreation?(point: Insertion): ReactNode;
  openFile?(node: WhiteboardFileNode, readOnly: boolean): boolean;
  onTemplates?(point: Insertion): void;
  generationActions?: readonly { tool: WhiteboardGenerator; name: string; icon: IconName }[];
  onCreateGeneration?(tool: WhiteboardGenerator, point: Insertion): void;
  focus?: BoardFocus;
}

const sides: WhiteboardSide[] = ['top', 'right', 'bottom', 'left'];
const sideLabels = { top: '上', right: '右', bottom: '下', left: '左' };
const directions = { top: { x: 0, y: -1 }, right: { x: 1, y: 0 }, bottom: { x: 0, y: 1 }, left: { x: -1, y: 0 } };
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const clampZoom = (zoom: number) => clamp(zoom, 0.12, 3);
const editableElement = 'input, textarea, select, [contenteditable="true"]';
function acceptsFiles(transfer: DataTransfer) {
  return transfer.types.includes('Files') || transfer.types.includes('application/x-gamesparker-ref');
}

function port(node: WhiteboardNode, side: WhiteboardSide): Point {
  const direction = directions[side];
  return { x: node.x + (direction.x + 1) * node.width / 2, y: node.y + (direction.y + 1) * node.height / 2 };
}
function nearestSide(node: WhiteboardNode, point: Point) {
  const distance = (side: WhiteboardSide) => { const p = port(node, side); return Math.hypot(p.x - point.x, p.y - point.y); };
  return sides.reduce((best, side) => distance(side) < distance(best) ? side : best);
}
function curve(a: Point, b: Point, from: WhiteboardSide, to?: WhiteboardSide) {
  const length = clamp(Math.hypot(b.x - a.x, b.y - a.y) / 2.5, 36, 240);
  const out = directions[from], incoming = to ? directions[to] : { x: 0, y: 0 };
  const c = { x: a.x + out.x * length, y: a.y + out.y * length };
  const d = { x: b.x + incoming.x * length, y: b.y + incoming.y * length };
  return {
    path: 'M ' + a.x + ' ' + a.y + ' C ' + c.x + ' ' + c.y + ' ' + d.x + ' ' + d.y + ' ' + b.x + ' ' + b.y,
    middle: { x: (a.x + 3 * c.x + 3 * d.x + b.x) / 8, y: (a.y + 3 * c.y + 3 * d.y + b.y) / 8 },
  };
}
function nodeStyle(node: WhiteboardNode) {
  return { left: node.x, top: node.y, width: node.width, height: node.height, '--wb-object-color': displayColor(node.color) } as CSSProperties;
}
function fitCamera(nodes: WhiteboardNode[], width: number, height: number): Camera {
  if (!nodes.length) return { x: width / 2, y: height / 2, zoom: 1 };
  const bounds = nodes.reduce((r, n) => ({
    left: Math.min(r.left, n.x), top: Math.min(r.top, n.y),
    right: Math.max(r.right, n.x + n.width), bottom: Math.max(r.bottom, n.y + n.height),
  }), { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity });
  const zoom = clampZoom(Math.min(1, (width - Math.min(width / 3, 112)) / Math.max(1, bounds.right - bounds.left),
    (height - Math.min(height / 3, 140)) / Math.max(1, bounds.bottom - bounds.top)));
  return { x: (width - (bounds.left + bounds.right) * zoom) / 2, y: (height - (bounds.top + bounds.bottom) * zoom) / 2, zoom };
}
function zoomAround(camera: Camera, zoom: number, point: Point): Camera {
  const next = clampZoom(zoom), ratio = next / camera.zoom;
  return { zoom: next, x: point.x - (point.x - camera.x) * ratio, y: point.y - (point.y - camera.y) * ratio };
}
function Tool({ title, icon, onClick, active, disabled }: {
  title: string; icon: IconName; onClick(): void; active?: boolean; disabled?: boolean;
}) {
  return <button type="button" title={title} aria-label={title} aria-pressed={active} disabled={disabled} onClick={onClick}>
    <Icon name={icon} />
  </button>;
}

export function WhiteboardEditor({ board, onChange, undo, redo, readOnly: restrictedEditing, desktopPresentation = false, onAddFiles, onDropFiles, renderFile,
  renderGeneration, renderSelection, renderCreation, onSelectionChange, openFile, onTemplates, generationActions, onCreateGeneration, focus }: WhiteboardEditorProps) {
  const [locked, setLocked] = useState(false);
  const [groupView, setGroupView] = useState(() => new Map<string, boolean>());
  const restricted = restrictedEditing || desktopPresentation;
  const readOnly = restricted || locked;
  const showContextMenu = !restricted || desktopPresentation;
  const [snapGrid, setSnapGrid] = useState(false);
  const [snapObjects, setSnapObjects] = useState(false);
  const [multiple, setMultiple] = useState<string[]>([]);
  const [box, setBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const surface = useRef<HTMLDivElement>(null);
  const eraserCursor = useRef<HTMLSpanElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const initialized = useRef(false);
  const lastFocus = useRef<BoardFocus>(undefined);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [camera, setCamera] = useState<Camera>({ x: 0, y: 0, zoom: 1 });
  const [tool, setTool] = useState<'select' | 'pan' | 'eraser' | WhiteboardShape>('select');
  const [erasedPreview, setErasedPreview] = useState<ReadonlySet<string>>();
  const [spacePan, setSpacePan] = useState(false);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<WhiteboardNode | null>(null);
  const [wire, setWire] = useState<{ from: Point; to: Point; side: WhiteboardSide; toSide?: WhiteboardSide } | null>(null);
  const [selection, select] = useState<Selection | null>(null);
  const [editing, setEditing] = useState<Selection | null>(null);
  const [menu, setMenu] = useState<{ local: Point; world: Insertion } | null>(null);
  const menuElement = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = menuElement.current;
    if (!element || !menu) return;
    element.style.left = Math.max(4, Math.min(menu.local.x, size.width - element.offsetWidth - 4)) + 'px';
    element.style.top = Math.max(4, Math.min(menu.local.y, size.height - element.offsetHeight - 4)) + 'px';
  }, [menu, size]);
  const [showColors, setShowColors] = useState(false);
  const [drawingStyle, setDrawingStyle] = useState<DrawingStyle>({});
  const markerId = useId().replace(/[^\w-]/g, '');
  const panMode = tool === 'pan' || spacePan;
  const drawingMode = !readOnly && tool !== 'select' && tool !== 'pan' && tool !== 'eraser' && !panMode ? tool : undefined;
  const eraserMode = !readOnly && tool === 'eraser' && !panMode;
  const collapsed = useMemo(() => board.nodes.filter((node): node is WhiteboardGroupNode => node.type === 'group'
    && Boolean((readOnly ? groupView.get(node.id) : undefined) ?? node.collapsed))
    .sort((a, b) => b.width * b.height - a.width * a.height), [board.nodes, groupView, readOnly]);
  const hiddenBy = useMemo(() => {
    const owners = new Map<string, string>();
    for (const node of board.nodes) {
      const group = collapsed.find(item => groupContains(item, node) && (item.collapsedNodes?.includes(node.id) ?? true));
      if (group) owners.set(node.id, group.id);
    }
    return owners;
  }, [board.nodes, collapsed]);
  const collapsedIds = new Set(collapsed.map(node => node.id));
  const drawingDraft = gesture.current?.kind === 'draw' && preview?.type === 'drawing' ? preview : undefined;
  const renderedNodes = board.nodes.filter(node => !hiddenBy.has(node.id)).map(node => {
    const moving = gesture.current;
    let positioned = node;
    if (preview?.id === node.id) positioned = preview;
    else if (preview && moving?.kind === 'move' && moving.ids.includes(node.id)) {
      positioned = { ...node, x: node.x + preview.x - moving.node.x, y: node.y + preview.y - moving.node.y };
    }
    return collapsedIds.has(node.id) ? { ...positioned, width: Math.min(positioned.width, 230), height: 38 } : positioned;
  });
  const byId = new Map(renderedNodes.map(node => [node.id, node]));
  const selectedNode = selection?.type === 'node' ? byId.get(selection.id) : undefined;
  const selectedEdge = selection?.type === 'edge' ? board.edges.find(edge => edge.id === selection.id) : undefined;
  const renderedEdges = board.edges.flatMap(edge => {
    const sourceGroup = hiddenBy.get(edge.fromNode), targetGroup = hiddenBy.get(edge.toNode);
    if ((sourceGroup || targetGroup) && (sourceGroup ?? edge.fromNode) === (targetGroup ?? edge.toNode)) return [];
    const source = byId.get(sourceGroup ?? edge.fromNode), target = byId.get(targetGroup ?? edge.toNode);
    if (!source || !target) return [];
    const from = (sourceGroup ? undefined : edge.fromSide) ?? nearestSide(source, { x: target.x + target.width / 2, y: target.y + target.height / 2 });
    const a = port(source, from), to = (targetGroup ? undefined : edge.toSide) ?? nearestSide(target, a), b = port(target, to);
    return [{ edge, source, target, from, to, a, b, ...curve(a, b, from, to) }];
  });
  const pendingFrom = menu?.world.from && byId.get(menu.world.from.id);
  const visibleWire = wire ?? (pendingFrom && menu?.world.from ? {
    from: port(pendingFrom, menu.world.from.side), side: menu.world.from.side, to: menu.world, toSide: undefined
  } : null);
  const selectedLine = renderedEdges.find(({ edge }) => edge.id === selectedEdge?.id);

  useLayoutEffect(() => {
    const el = surface.current!;
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (!initialized.current && size.width && size.height) {
      initialized.current = true;
      setCamera(fitCamera(renderedNodes, size.width, size.height));
    }
  }, [size, renderedNodes]);
  useLayoutEffect(() => {
    if (!focus || focus === lastFocus.current || !size.width || !size.height) return;
    const nodes = focus.ids.flatMap(id => byId.get(id) ?? []);
    if (!nodes.length) return;
    lastFocus.current = focus;
    setTool('select');
    choose(focus.select && nodes.length === 1 ? { type: 'node', id: nodes[0].id } : null);
    if (focus.select && nodes.length > 1) setMultiple(nodes.map(node => node.id));
    setCamera(fitCamera(nodes, size.width, size.height));
  }, [focus, size, byId]);
  useEffect(() => {
    const el = surface.current!;
    function wheel(event: WheelEvent) {
      const target = event.target as Element;
      const toolbar = target.closest<HTMLElement>('.wb-main-tools, .wb-selection-tools');
      if (toolbar && !target.closest('.tool-menu') && !event.ctrlKey && !event.deltaX
        && toolbar.scrollWidth > toolbar.clientWidth) {
        event.preventDefault();
        const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? toolbar.clientWidth : 1;
        toolbar.scrollLeft += event.deltaY * unit;
        return;
      }
      if (target.closest('[data-wb-ui], [data-wb-control], ' + editableElement) || gesture.current) return;
      event.preventDefault();
      const rect = el.getBoundingClientRect(), point = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientHeight : 1);
      setMenu(null);
      setCamera(view => event.shiftKey ? { ...view, x: view.x - (event.deltaX || delta) }
        : zoomAround(view, view.zoom * Math.exp(-clamp(delta, -250, 250) * .002), point));
    }
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, []);
  useEffect(() => {
    if (!menu) return;
    const dismiss = (event: globalThis.PointerEvent) => {
      if (!(event.target as Element).closest('[data-wb-menu]')) setMenu(null);
    };
    document.addEventListener('pointerdown', dismiss, true);
    return () => document.removeEventListener('pointerdown', dismiss, true);
  }, [menu]);
  useEffect(() => {
    if (!readOnly) return;
    gesture.current = null;
    setErasedPreview(undefined);
    setEntry(null); setPastePoint(null); setBox(null); setPreview(null); setWire(null); setBusy(false); setEditing(null); setMenu(null); setShowColors(false);
  }, [readOnly]);

  function localPoint(clientX: number, clientY: number) {
    const rect = surface.current!.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  }
  function world(point: Point) { return { x: (point.x - camera.x) / camera.zoom, y: (point.y - camera.y) / camera.zoom }; }
  function center() { return { x: size.width / 2, y: size.height / 2 }; }
  function focusCanvas() { surface.current?.focus({ preventScroll: true }); }
  function choose(value: Selection | null) {
    setMultiple([]); select(value); setEditing(null); setMenu(null); setShowColors(false);
  }
  function stepHistory(step?: () => void) {
    if (readOnly || !step) return;
    gesture.current = null; setBox(null); setBusy(false); setPreview(null); setWire(null);
    setErasedPreview(undefined);
    choose(null); step(); focusCanvas();
  }
  function changeNode(id: string, update: Partial<Pick<WhiteboardNode, 'x' | 'y' | 'width' | 'height' | 'color'>>) {
    if (!readOnly) onChange({ ...board, nodes: board.nodes.map(node => node.id === id ? { ...node, ...update } : node) });
  }
  function changeEdge(id: string, update: Partial<Pick<WhiteboardEdge, 'label' | 'color'>>, group?: string) {
    if (!readOnly) onChange({ ...board, edges: board.edges.map(edge => edge.id === id ? { ...edge, ...update } : edge) }, group);
  }
  function addText(point: Insertion, text = '') {
    if (readOnly) return;
    const node: WhiteboardNode = { id: operationId(), type: 'text', text, ...insertionOrigin(point, 244, 132), width: 244, height: 132 };
    const next: Selection = { type: 'node', id: node.id };
    onChange({ ...board, nodes: [...board.nodes, node], edges: connectInsertion(board, point, [node]) }); choose(next); if (!text) setEditing(next);
  }
  function addToolbarText() {
    setTool('select');
    const middle = world(center());
    const point = { x: Math.round(middle.x - 122), y: Math.round(middle.y - 66) };
    const occupied = new Set(board.nodes.map(node => Math.round(node.x) + ',' + Math.round(node.y)));
    while (occupied.has(point.x + ',' + point.y)) { point.x += 30; point.y += 30; }
    const right = (point.x + 244) * camera.zoom + camera.x;
    const bottom = (point.y + 132) * camera.zoom + camera.y;
    if (right > size.width - 12 || bottom > size.height - 55) {
      setCamera({ ...camera, x: size.width / 2 - (point.x + 122) * camera.zoom, y: size.height / 2 - (point.y + 66) * camera.zoom });
    }
    addText(point);
  }
  function removeSelection() {
    if (readOnly) return;
    if (multiple.length) {
      onChange({ ...board, nodes: board.nodes.filter(n => !multiple.includes(n.id)), edges: board.edges.filter(e => !multiple.includes(e.fromNode) && !multiple.includes(e.toNode)) });
      choose(null); return;
    }
    if (!selection) return;
    const { type, id } = selection;
    onChange(type === 'node' ? { ...board, nodes: board.nodes.filter(node => node.id !== id), edges: board.edges.filter(edge => edge.fromNode !== id && edge.toNode !== id) }
      : { ...board, edges: board.edges.filter(edge => edge.id !== id) });
    choose(null); focusCanvas();
  }
  function start(event: PointerEvent, value: Gesture, capturer: Element = event.target as Element) {
    if (gesture.current) return;
    gesture.current = value;
    capturer.setPointerCapture(event.pointerId);
    setMenu(null); focusCanvas();
  }
  function connectionTarget(clientX: number, clientY: number, sourceId: string) {
    const target = document.elementFromPoint(clientX, clientY);
    const card = target?.closest<HTMLElement>('[data-wb-node]');
    const node = card && surface.current?.contains(card) && byId.get(card.dataset.wbNode!);
    if (!node || node.id === sourceId) return;
    const exact = target?.closest<HTMLElement>('[data-wb-port]')?.dataset.wbPort as WhiteboardSide | undefined;
    return { node, side: exact ?? nearestSide(node, world(localPoint(clientX, clientY))) };
  }
  function trace(g: Extract<Gesture, { kind: 'draw' }>, event: PointerEvent) {
    const point = world(localPoint(event.clientX, event.clientY));
    const last = g.points.at(-1)!;
    if (g.shape !== 'freehand') g.points[1] = point;
    else if (Math.hypot(point.x - last.x, point.y - last.y) * camera.zoom >= .75) {
      if (g.points.length === maxDrawingPoints) g.points[g.points.length - 1] = point;
      else g.points.push(point);
    }
    return { ...drawingNode(g.id, g.shape, g.points, event.shiftKey, event.altKey), ...g.style };
  }
  function updateEraserCursor(event: PointerEvent) {
    const cursor = eraserCursor.current;
    if (!cursor) return;
    const { x, y } = localPoint(event.clientX, event.clientY);
    const overControl = (event.target as Element).closest('[data-wb-ui], button, a, audio, video, ' + editableElement);
    cursor.hidden = Boolean(overControl || x < 0 || y < 0 || x > size.width || y > size.height);
    cursor.style.left = x + 'px';
    cursor.style.top = y + 'px';
  }
  function sweepEraser(g: Extract<Gesture, { kind: 'erase' }>, event: PointerEvent) {
    const count = g.erased.size;
    const { left, top } = surface.current!.getBoundingClientRect();
    const minimum = world({ x: 0, y: 0 }), maximum = world({ x: size.width, y: size.height });
    const samples = event.nativeEvent.getCoalescedEvents?.() ?? [];
    for (const sample of [...samples, event]) {
      const end = world({ x: sample.clientX - left, y: sample.clientY - top });
      const start = g.last ?? end;
      if (g.last && start.x === end.x && start.y === end.y) continue;
      g.last = end;
      const clipped = clipEraserSweep(start, end, minimum, maximum);
      if (!clipped) continue;
      for (const target of g.targets) {
        if (!g.erased.has(target.node.id) && sweepHitsDrawing(target, clipped[0], clipped[1])) g.erased.add(target.node.id);
      }
    }
    return g.erased.size > count;
  }
  function move(event: PointerEvent) {
    const g = gesture.current;
    if (eraserMode && (!g || g.kind === 'erase')) updateEraserCursor(event);
    if (!g || g.pointerId !== event.pointerId) return;
    if (g.kind === 'erase') {
      if (sweepEraser(g, event)) setErasedPreview(new Set(g.erased));
      return;
    }
    const dx = event.clientX - g.start.x, dy = event.clientY - g.start.y;
    if (!dx && !dy) return;
    setBusy(true);
    if (g.kind === 'box') {
      const p = world(localPoint(event.clientX, event.clientY));
      const left = Math.min(g.origin.x, p.x), top = Math.min(g.origin.y, p.y);
      const right = Math.max(g.origin.x, p.x), bottom = Math.max(g.origin.y, p.y);
      setBox({ left: left * camera.zoom + camera.x, top: top * camera.zoom + camera.y, width: (right - left) * camera.zoom, height: (bottom - top) * camera.zoom });
      setMultiple([...new Set([...g.initial, ...renderedNodes.filter(n => n.x < right && n.y < bottom && n.x + n.width > left && n.y + n.height > top).map(n => n.id)])]);
    } else if (g.kind === 'pan') {
      if (g.right && !g.dragged && Math.hypot(dx, dy) < 4) return;
      g.dragged = true;
      setCamera({ ...g.camera, x: g.camera.x + dx, y: g.camera.y + dy });
    } else if (g.kind === 'wire') {
      const target = connectionTarget(event.clientX, event.clientY, g.node.id);
      setWire({ from: port(g.node, g.side), side: g.side, to: target ? port(target.node, target.side) : world(localPoint(event.clientX, event.clientY)), toSide: target?.side });
    } else if (g.kind === 'draw') {
      setPreview(trace(g, event));
    } else if (!readOnly) setPreview(position(g, dx, dy, event));
  }
  function position(g: Extract<Gesture, { kind: 'move' | 'resize' }>, dx: number, dy: number,
    modifiers: Pick<PointerEvent, 'shiftKey' | 'altKey'>) {
    if (!dx && !dy) return g.node;
    const x = dx / camera.zoom, y = dy / camera.zoom;
    const n = g.kind === 'resize'
      ? resizeNode(g.node, g.handle ?? 'se', x, y, modifiers.shiftKey, modifiers.altKey)
      : { ...g.node, x: Math.round(g.node.x + x), y: Math.round(g.node.y + y) };
    if (g.kind === 'move') {
      for (const axis of ['x', 'y'] as const) {
        if (snapGrid) n[axis] = Math.round(n[axis] / 24) * 24;
        if (snapObjects) {
          const near = board.nodes.find(other => !g.ids.includes(other.id) && Math.abs(n[axis] - other[axis]) * camera.zoom < 6);
          if (near) n[axis] = near[axis];
        }
      }
    }
    return n;
  }
  function openMenu(clientX: number, clientY: number, target: Element | null) {
    const local = localPoint(clientX, clientY);
    const card = target?.closest<HTMLElement>('[data-wb-node]')?.dataset.wbNode;
    const edge = target?.closest<HTMLElement>('[data-wb-edge]')?.dataset.wbEdge;
    if (!card || !multiple.includes(card)) choose(card ? { type: 'node', id: card } : edge ? { type: 'edge', id: edge } : null);
    setMenu({ world: world(local), local }); focusCanvas();
  }
  function finish(event: PointerEvent, canceled = false) {
    const g = gesture.current;
    if (!g || event.pointerId !== g.pointerId) return;
    gesture.current = null; setPreview(null); setWire(null); setBusy(false);
    setBox(null);
    if (g.kind === 'erase') {
      setErasedPreview(undefined);
      if (canceled && eraserCursor.current) eraserCursor.current.hidden = true;
      if (canceled || readOnly) return;
      updateEraserCursor(event);
      sweepEraser(g, event);
      if (g.erased.size) onChange({ ...board, nodes: board.nodes.filter(node => !g.erased.has(node.id)),
        edges: board.edges.filter(edge => !g.erased.has(edge.fromNode) && !g.erased.has(edge.toNode)) });
      return;
    }
    if (canceled) return;
    if (g.kind === 'pan') {
      if (g.right && !g.dragged && Math.hypot(event.clientX - g.start.x, event.clientY - g.start.y) < 4) openMenu(event.clientX, event.clientY, document.elementFromPoint(event.clientX, event.clientY));
      return;
    }
    if (g.kind === 'box') {
      if (multiple.length === 1) choose({ type: 'node', id: multiple[0] });
      return;
    }
    if (readOnly) return;
    if (g.kind === 'draw') {
      if (g.points.length < 3 && Math.hypot(event.clientX - g.start.x, event.clientY - g.start.y) < 3) return;
      const node = trace(g, event);
      if (node.points && node.points.length < 2) return;
      onChange({ ...board, nodes: [...board.nodes, node] });
      if (g.shape !== 'freehand') { setTool('select'); choose({ type: 'node', id: node.id }); }
      return;
    }
    if (g.kind === 'wire') {
      const target = connectionTarget(event.clientX, event.clientY, g.node.id);
      if (!target) {
        const local = localPoint(event.clientX, event.clientY);
        const under = document.elementFromPoint(event.clientX, event.clientY);
        if (!g.reconnect && surface.current?.contains(under) && !under?.closest('[data-wb-node],[data-wb-ui]')) {
          choose(null); setMenu({ local, world: { ...world(local), from: { id: g.node.id, side: g.side } } });
        }
        return;
      }
      if (g.reconnect) {
        const { id, end } = g.reconnect;
        const endpoint = end === 'from' ? { fromNode: target.node.id, fromSide: target.side } : { toNode: target.node.id, toSide: target.side };
        onChange({ ...board, edges: board.edges.map(edge => edge.id === id ? { ...edge, ...endpoint } : edge) });
        return;
      }
      const edge: WhiteboardEdge = { id: operationId(), fromNode: g.node.id, fromSide: g.side, toNode: target.node.id, toSide: target.side };
      onChange({ ...board, edges: [...board.edges, edge] }); choose({ type: 'edge', id: edge.id });
    } else {
      const n = position(g, event.clientX - g.start.x, event.clientY - g.start.y, event);
      if (n.x !== g.node.x || n.y !== g.node.y || n.width !== g.node.width || n.height !== g.node.height) {
        onChange({ ...board, nodes: board.nodes.map(old => old.id === n.id ? { ...old, x: n.x, y: n.y, width: n.width, height: n.height } : g.kind === 'move' && g.ids.includes(old.id) ? { ...old, x: old.x + n.x - g.node.x, y: old.y + n.y - g.node.y } : old) });
      }
    }
  }
  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (gesture.current || event.button > 2) return;
    const el = event.target as Element;
    if (el.closest('[data-wb-ui], [data-wb-control], ' + editableElement)) return;
    const base = { pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY } };
    if (panMode || event.button !== 0) {
      event.preventDefault();
      if (eraserCursor.current) eraserCursor.current.hidden = true;
      start(event, { ...base, kind: 'pan', camera, right: event.button === 2 }, surface.current!);
      return;
    }
    if (eraserMode) {
      if (el.closest('button, a, audio, video')) return;
      event.preventDefault();
      choose(null);
      const targets = renderedNodes.flatMap(node => node.type === 'drawing' ? [eraserTarget(node, camera.zoom)] : []);
      const erasing = { ...base, kind: 'erase' as const, targets, erased: new Set<string>() };
      start(event, erasing, surface.current!);
      updateEraserCursor(event);
      if (sweepEraser(erasing, event)) setErasedPreview(new Set(erasing.erased));
      return;
    }
    if (drawingMode && !el.closest('button, a, audio, video')) {
      choose(null);
      start(event, { ...base, kind: 'draw', id: operationId(), shape: drawingMode,
        points: [world(localPoint(event.clientX, event.clientY))], style: drawingStyle }, surface.current!);
      return;
    }
    const end = el.closest<HTMLElement>('[data-wb-end]')?.dataset.wbEnd;
    if (!readOnly && selectedLine && (end === 'from' || end === 'to')) {
      const node = end === 'from' ? selectedLine.target : selectedLine.source;
      const side = end === 'from' ? selectedLine.to : selectedLine.from;
      start(event, { ...base, kind: 'wire', node, side, reconnect: { id: selectedLine.edge.id, end } }, surface.current!);
      setWire({ from: port(node, side), to: end === 'from' ? selectedLine.a : selectedLine.b, side });
      return;
    }
    const card = el.closest<HTMLElement>('[data-wb-node]'), node = card && byId.get(card.dataset.wbNode!);
    if (node) {
      const side = el.closest<HTMLElement>('[data-wb-port]')?.dataset.wbPort as WhiteboardSide | undefined;
      const resize = el.closest<HTMLElement>('[data-wb-resize]')?.dataset.wbResize as ResizeHandle | undefined;
      if (!side && !resize && el.closest('button, a, audio, video')) return;
      if (el.closest('[data-wb-group-title]')) { choose({ type: 'node', id: node.id }); return; }
      if (event.shiftKey && !resize && !side) {
        event.preventDefault();
        const prior = multiple.length ? multiple : selectedNode ? [selectedNode.id] : [];
        const ids = prior.includes(node.id) ? prior.filter(id => id !== node.id) : [...prior, node.id];
        choose(ids.length === 1 ? { type: 'node', id: ids[0] } : null);
        if (ids.length > 1) setMultiple(ids);
        return;
      }
      const ids = multiple.includes(node.id) ? [...multiple] : [node.id];
      const original = board.nodes.find(item => item.id === node.id)!;
      for (const item of board.nodes) {
        if (item.type === 'group' && ids.includes(item.id)) {
          ids.push(...((item.collapsed ? item.collapsedNodes : undefined)
            ?? board.nodes.filter(child => groupContains(item, child)).map(child => child.id)));
        }
      }
      if (!multiple.includes(node.id) || side || resize) choose({ type: 'node', id: node.id });
      if (!readOnly) {
        if (side) {
          start(event, { ...base, kind: 'wire', node, side });
          setWire({ from: port(node, side), to: port(node, side), side });
        } else start(event, { ...base, kind: resize ? 'resize' : 'move', node: original, ids, handle: resize }, card!);
      }
      return;
    }
    const edgeId = el.closest<HTMLElement>('[data-wb-edge]')?.dataset.wbEdge;
    if (edgeId) { choose({ type: 'edge', id: edgeId }); focusCanvas(); return; }
    const initial = event.shiftKey ? multiple.concat(selectedNode ? [selectedNode.id] : []) : [];
    choose(null); start(event, { ...base, kind: 'box', origin: world(localPoint(event.clientX, event.clientY)), initial }, surface.current!);
  }
  const [pastePoint, setPastePoint] = useState<Point | null>(null);
  const [entry, setEntry] = useState<{ kind: 'link' | 'group'; point: Insertion } | null>(null);
  function createExtra(kind: 'link' | 'group', point: Insertion) { setMenu(null); setEntry({ kind, point }); }
  function finishEditing() { setEditing(null); focusCanvas(); }
  function toggleGroup(id: string) {
    const next = !collapsedIds.has(id);
    if (readOnly) setGroupView(view => new Map(view).set(id, next));
    else onChange({ ...board, nodes: board.nodes.map(node => node.id === id && node.type === 'group'
      ? { ...node, collapsed: next, collapsedNodes: next ? board.nodes.filter(item => groupContains(node, item)).map(item => item.id) : undefined }
      : node) });
    choose({ type: 'node', id });
  }
  const selectedNodes = multiple.flatMap(id => byId.get(id) ?? []);
  const selectionNodes = selectedNode ? [selectedNode] : selectedNodes;
  const reportedSelection = useRef('');
  useEffect(() => {
    if (busy || !onSelectionChange) return;
    const key = JSON.stringify(selectionNodes.map(node => node.id).sort());
    if (key === reportedSelection.current) return;
    reportedSelection.current = key;
    onSelectionChange(selectionNodes);
  }, [busy, onSelectionChange, selectionNodes]);
  const selectedDrawings = selectionNodes.filter(node => node.type === 'drawing');
  const firstDrawing = selectedDrawings[0];
  const drawingColor = selectedDrawings.every(node => displayColor(node.color) === displayColor(firstDrawing?.color))
    ? firstDrawing?.color : null;
  const firstWidth = firstDrawing?.strokeWidth ?? defaultWhiteboardStrokeWidth;
  const drawingWidth = selectedDrawings.every(node => (node.strokeWidth ?? defaultWhiteboardStrokeWidth) === firstWidth)
    ? firstWidth : null;
  function updateDrawingStyle(style: DrawingStyle, group?: string) {
    if (readOnly || !selectedDrawings.length) return;
    const ids = new Set(selectedDrawings.map(node => node.id));
    const nodes = board.nodes.map(node => {
      if (node.type !== 'drawing' || !ids.has(node.id)) return node;
      const updated = { ...node, ...style };
      return updated.color === node.color && updated.strokeWidth === node.strokeWidth ? node : updated;
    });
    if (nodes.some((node, index) => node !== board.nodes[index])) {
      onChange({ ...board, nodes }, group && 'drawing-' + group + ':' + [...ids].join(','));
    }
  }
  const bounds = selectedNodes.length ? selectedNodes.reduce((r, n) => ({
    left: Math.min(r.left, n.x), top: Math.min(r.top, n.y), right: Math.max(r.right, n.x + n.width), bottom: Math.max(r.bottom, n.y + n.height)
  }), { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity }) : undefined;
  function align(side: WhiteboardSide) {
    if (!bounds || readOnly || selectedNodes.length < 2) return;
    const positions = new Map<string, Point>();
    for (const node of selectedNodes) {
      const x = side === 'left' ? bounds.left : side === 'right' ? bounds.right - node.width : node.x;
      const y = side === 'top' ? bounds.top : side === 'bottom' ? bounds.bottom - node.height : node.y;
      positions.set(node.id, { x, y });
    }
    for (const group of selectedNodes) {
      if (group.type !== 'group') continue;
      const position = positions.get(group.id)!;
      const members = group.collapsed ? group.collapsedNodes : undefined;
      for (const child of board.nodes) {
        if (positions.has(child.id) || !(members ? members.includes(child.id) : groupContains(group, child))) continue;
        positions.set(child.id, { x: child.x + position.x - group.x, y: child.y + position.y - group.y });
      }
    }
    if (!board.nodes.some(n => positions.has(n.id) && (positions.get(n.id)!.x !== n.x || positions.get(n.id)!.y !== n.y))) return;
    onChange({ ...board, nodes: board.nodes.map(n => positions.has(n.id) ? { ...n, ...positions.get(n.id)! } : n) });
  }
  const selectedPos = bounds ? { x: (bounds.left + bounds.right) / 2, y: bounds.top } : selectedNode
    ? { x: selectedNode.x + selectedNode.width / 2, y: selectedNode.y } : selectedLine?.middle;
  const selectionTopGap = 12 + (selectedNode?.type === 'group' ? 25 : 0);
  const selectionBottom = bounds?.bottom ?? (selectedNode ? selectedNode.y + selectedNode.height : selectedPos?.y ?? 0);
  const currentColor = selectedNode?.color ?? selectedEdge?.color;
  const canEdit = !!selectedEdge || selectedNode?.type === 'text' || selectedNode?.type === 'group';
  const editLabel = selectedEdge ? '编辑连线文字' : selectedNode?.type === 'group' ? '重命名分组' : '编辑文字';
  const transform = 'translate(' + camera.x + 'px,' + camera.y + 'px) scale(' + camera.zoom + ')';
  function beginEdit() { if (canEdit && !readOnly) { setShowColors(false); setEditing(selection); } }
  function updateColor(color?: string) {
    if (multiple.length) onChange({ ...board, nodes: board.nodes.map(n => multiple.includes(n.id) ? { ...n, color } : n) });
    if (selectedNode) changeNode(selectedNode.id, { color });
    if (selectedEdge) changeEdge(selectedEdge.id, { color });
    setShowColors(false); focusCanvas();
  }

  return <div ref={surface} className="wb-editor" tabIndex={0} aria-label={uiText("白板画布")}
    data-pan={panMode || undefined} data-busy={busy || undefined} data-wiring={!!wire || undefined} data-drawing={drawingMode}
    data-erasing={eraserMode || undefined}
    onPointerDown={pointerDown} onPointerMove={move} onPointerUp={event => finish(event)} onPointerCancel={event => finish(event, true)}
    onLostPointerCapture={event => finish(event, true)}
    onPointerLeave={() => { if (eraserCursor.current) eraserCursor.current.hidden = true; }}
    onDoubleClick={event => {
      const el = event.target as Element;
      if (panMode || drawingMode || eraserMode || el.closest('[data-wb-ui], [data-wb-control], button:not([data-wb-edge]), a, audio, video, ' + editableElement)) return;
      const nodeId = el.closest<HTMLElement>('[data-wb-node]')?.dataset.wbNode;
      const edgeId = el.closest<HTMLElement>('[data-wb-edge]')?.dataset.wbEdge;
      if (nodeId) {
        const node = byId.get(nodeId);
        if (node?.type === 'file' && openFile?.(node, readOnly)) return;
        if (!readOnly && (node?.type === 'text' || (node?.type === 'group' && el.closest('[data-wb-group-title]')))) {
          const sel: Selection = { type: 'node', id: nodeId }; choose(sel); setEditing(sel);
        }
      } else if (!readOnly && edgeId) { const sel: Selection = { type: 'edge', id: edgeId }; choose(sel); setEditing(sel); }
      else if (!readOnly) addText(world(localPoint(event.clientX, event.clientY)));
    }}
    onContextMenu={event => {
      if ((event.target as Element).closest(editableElement)) return;
      event.preventDefault();
      if (showContextMenu && event.nativeEvent.detail === 0 && event.clientX === 0 && event.clientY === 0) {
        const rect = surface.current!.getBoundingClientRect(); openMenu(rect.left + size.width / 2, rect.top + size.height / 2, null);
      }
    }}
    onDragOver={event => {
      if (!acceptsFiles(event.dataTransfer)) return;
      event.preventDefault(); event.dataTransfer.dropEffect = readOnly ? 'none' : 'copy';
    }}
    onDrop={event => {
      if (!acceptsFiles(event.dataTransfer)) return;
      event.preventDefault(); event.stopPropagation(); setMenu(null);
      if (!readOnly) onDropFiles(event.dataTransfer, world(localPoint(event.clientX, event.clientY)));
    }}
    onPaste={event => {
      if (readOnly || (event.target as Element).closest(editableElement)) return;
      const data = event.clipboardData, point = world(center());
      if (data.files.length) onDropFiles(data, point);
      else if (data.getData('text/plain')) addText(point, data.getData('text/plain'));
      else return;
      event.preventDefault();
    }}
    onKeyDown={event => {
      if (event.key === 'Escape' && (entry || pastePoint)) { setEntry(null); setPastePoint(null); focusCanvas(); return; }
      if (event.nativeEvent.isComposing || (event.target as Element).closest('[data-scrollable], ' + editableElement)) return;
      const key = event.key.toLowerCase();
      const alignment = { arrowleft: 'left', arrowright: 'right', arrowup: 'top', arrowdown: 'bottom' } as const;
      const side = alignment[key as keyof typeof alignment];
      if (!readOnly && !busy && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && side && selectedNodes.length > 1) {
        event.preventDefault(); event.stopPropagation();
        align(side);
      } else if (!readOnly && (event.ctrlKey || event.metaKey) && !event.altKey && (key === 'z' || key === 'y')) {
        event.preventDefault(); event.stopPropagation();
        stepHistory(key === 'y' || event.shiftKey ? redo : undo);
      } else if (event.key === 'Escape') {
        gesture.current = null; setBox(null); setBusy(false); setPreview(null); setWire(null); setErasedPreview(undefined); choose(null); setTool('select'); focusCanvas();
      } else if (event.code === 'Space' && !(event.target as Element).closest('button')) {
        event.preventDefault(); setSpacePan(true);
      } else if (!readOnly && (event.key === 'Delete' || event.key === 'Backspace') && (selection || multiple.length)) {
        event.preventDefault(); removeSelection();
      } else if (event.key === 'Enter' && (event.target === surface.current || (event.target as Element).matches('[data-wb-node], [data-wb-edge]'))) {
        event.preventDefault();
        if (selectedNode?.type === 'file') openFile?.(selectedNode, readOnly);
        else beginEdit();
      }
    }}
    onKeyUp={event => { if (event.code === 'Space') setSpacePan(false); }}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setSpacePan(false); }}>
    {eraserMode && <span className="wb-eraser-cursor" ref={eraserCursor} hidden aria-hidden="true"
      style={{ width: eraserRadius * 2, height: eraserRadius * 2 }} />}
    <svg className="wb-edges" width="100%" height="100%" aria-label={uiText("节点连线")}>
      <defs><marker id={markerId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
        <path d="M0 0 L10 5 L0 10 Z" fill="context-stroke" />
      </marker></defs>
      <g transform={'translate(' + camera.x + ' ' + camera.y + ') scale(' + camera.zoom + ')'}>
        {renderedEdges.map(({ edge, path }) => <g key={edge.id} data-wb-edge={edge.id} className="wb-edge" data-selected={selectedEdge?.id === edge.id || undefined}
          tabIndex={0} role="button" aria-label={uiText("连线") + (edge.label ? ' ' + edge.label : '')} onFocus={() => choose({ type: 'edge', id: edge.id })}
          style={{ '--wb-object-color': displayColor(edge.color) } as CSSProperties}>
          <path className="wb-edge-hit" d={path} />
          <path className="wb-edge-line" d={path} markerEnd={edge.toEnd !== 'none' ? 'url(#' + markerId + ')' : undefined}
            markerStart={edge.fromEnd === 'arrow' ? 'url(#' + markerId + ')' : undefined} />
        </g>)}
        {visibleWire && <path className="wb-wire" d={curve(visibleWire.from, visibleWire.to, visibleWire.side, visibleWire.toSide).path} />}
      </g>
    </svg>
    <div className="wb-world" style={{ transform, '--wb-zoom': camera.zoom } as CSSProperties}>
      {renderedNodes.map(node => <article className="wb-node" key={node.id} data-wb-node={node.id} data-kind={node.type}
        tabIndex={0} onFocus={event => { if (event.target === event.currentTarget && !multiple.includes(node.id)) choose({ type: 'node', id: node.id }); }}
        data-selected={selectedNode?.id === node.id || multiple.includes(node.id) || undefined}
        data-resize-selected={selectedNode?.id === node.id || undefined}
        data-collapsed={collapsedIds.has(node.id) || undefined}
        data-erased-preview={erasedPreview?.has(node.id) || undefined}
        aria-label={node.type === 'text' ? uiText("文字节点") : node.type === 'file' ? node.file : node.type === 'link' ? node.url : node.type === 'group'
          ? node.label || uiText("分组") : node.type === 'generation' ? node.title || uiText('生成节点') : drawingTools[node.shape].title}
        style={nodeStyle(node)}>
        {node.type === 'text' ? editing?.type === 'node' && editing.id === node.id && !readOnly
          ? <BoardTextEditor text={node.text} finish={finishEditing} onBlur={() => setEditing(null)} onChange={text => {
            onChange({ ...board, nodes: board.nodes.map(n => n.id === node.id ? { ...node, text } : n) }, 'text:' + node.id);
            }} />
          : <div className="wb-text" data-empty={!node.text || undefined}>{node.text ? <BoardMarkdown text={node.text} /> : uiText("双击输入文字…")}</div>
          : node.type === 'link' ? <a className="wb-web-link" href={node.url} target="_blank" rel="noreferrer">{node.url}</a>
          : node.type === 'group' ? <>
            <header className="wb-group-header">
              <button type="button" className="plain-icon" aria-expanded={!collapsedIds.has(node.id)}
                title={collapsedIds.has(node.id) ? uiText("展开分组") : uiText("折叠分组")}
                aria-label={collapsedIds.has(node.id) ? uiText("展开分组") : uiText("折叠分组")}
                onClick={() => toggleGroup(node.id)}><Icon name={collapsedIds.has(node.id) ? 'plus' : 'minus'} /></button>
              {editing?.id === node.id && !readOnly
                ? <input autoFocus aria-label={uiText("分组标题")} value={node.label ?? ''} onChange={event => {
                  onChange({ ...board, nodes: board.nodes.map(item => item.id === node.id ? { ...item, label: event.target.value } : item) }, 'group:' + node.id);
                }} onBlur={() => setEditing(null)} onKeyDown={event => {
                  if (!event.nativeEvent.isComposing && (event.key === 'Enter' || event.key === 'Escape')) finishEditing();
                }} />
                : <span data-wb-group-title title={uiText("双击重命名分组")}>{node.label || uiText("分组")}</span>}
            </header>
            {collapsedIds.has(node.id) && <span className="wb-group-summary">
              {[...hiddenBy.values()].filter(id => id === node.id).length}{" " + uiText("个节点")}</span>}
          </> : node.type === 'drawing' ? <WhiteboardDrawing node={node} />
          : node.type === 'generation' ? renderGeneration?.(node, selectedNode?.id === node.id, readOnly)
          : <div className="wb-file">{renderFile(node, readOnly, selectedNode?.id === node.id || multiple.includes(node.id))}</div>}
        {!readOnly && sides.map(side => <button key={side} type="button" tabIndex={-1} className={'wb-port wb-port-' + side}
          data-wb-port={side} title={uiText("从") + sideLabels[side] + uiText("侧拖出连线")} aria-label={sideLabels[side] + uiText("侧连接点")} />)}
        {!readOnly && !collapsedIds.has(node.id) && resizeHandles.map(handle => <button key={handle} type="button" className="wb-resize" data-wb-resize={handle} tabIndex={-1}
          title={uiText("拖动调整大小 · Shift 等比 · Alt 从中心")} aria-label={uiText("调整节点大小 ") + handle} />)}
      </article>)}
      {drawingDraft && <div className="wb-drawing-draft" style={nodeStyle(drawingDraft)}><WhiteboardDrawing node={drawingDraft} /></div>}
      {selectedLine && !readOnly && !wire && !editing && (['from', 'to'] as const).map(end => {
        const point = end === 'from' ? selectedLine.a : selectedLine.b;
        const label = end === 'from' ? '拖动更换连线起点' : '拖动更换连线终点';
        return <button type="button" key={end} className="wb-end" data-wb-end={end} tabIndex={-1} aria-label={label} title={label} style={{ left: point.x, top: point.y }} />;
      })}
      {renderedEdges.map(({ edge, middle }) => editing?.type === 'edge' && editing.id === edge.id && !readOnly
        ? <input key={edge.id} autoFocus aria-label={uiText("连线文字")} className="wb-edge-input" placeholder={uiText("连线文字")} style={{ left: middle.x, top: middle.y }} value={edge.label ?? ''}
          onChange={event => changeEdge(edge.id, { label: event.target.value }, 'label:' + edge.id)} onBlur={() => setEditing(null)}
          onKeyDown={event => { if (!event.nativeEvent.isComposing && ['Enter', 'Escape'].includes(event.key)) finishEditing(); }} />
        : edge.label && <button type="button" key={edge.id} data-wb-edge={edge.id} className="wb-edge-label" style={{ left: middle.x, top: middle.y }}>{edge.label}</button>)}
    </div>
    {!board.nodes.length && <div className="wb-empty"><Icon name="grid" /><span>{readOnly ? uiText("白板为空") : uiText("双击添加文字，或拖入文件")}</span></div>}
    <div className="wb-side-tools">
      <div className="wb-tools wb-zoom" data-wb-ui role="toolbar" aria-label={uiText("白板缩放")}>
        <Tool title={uiText("放大")} icon="plus" onClick={() => setCamera(view => zoomAround(view, view.zoom * 1.25, center()))} />
        <button type="button" className="wb-zoom-reset" title={uiText("恢复到 100%")} aria-label={uiText("恢复到 100%")}
          aria-description={uiText("当前缩放 ") + Math.round(camera.zoom * 100) + '%'}
          onClick={() => setCamera(view => zoomAround(view, 1, center()))}>
          <Icon name="reload" />{Math.round(camera.zoom * 100)}%
        </button>
        <Tool title={uiText("缩小")} icon="minus" onClick={() => setCamera(view => zoomAround(view, view.zoom / 1.25, center()))} />
        <Tool title={uiText("适应画布")} icon="fullscreen" onClick={() => setCamera(fitCamera(renderedNodes, size.width, size.height))} />
      </div>
      {(!readOnly || desktopPresentation) && <div className="wb-tools wb-history" data-wb-ui role="toolbar" aria-label={uiText("白板编辑历史")}>
        <Tool title={uiText("撤销")} icon="undo" disabled={readOnly || !undo} onClick={() => stepHistory(undo)} />
        <Tool title={uiText("重做")} icon="redo" disabled={readOnly || !redo} onClick={() => stepHistory(redo)} />
      </div>}
    </div>
    <div className="wb-tools wb-main-tools" data-wb-ui role="toolbar" aria-label={uiText("白板工具")}>
      <Tool title={uiText("选择")} icon="pointer" active={tool === 'select'} onClick={() => setTool('select')} />
      <Tool title={uiText("平移画布（空格）")} icon="hand" active={tool === 'pan'} onClick={() => { choose(null); setTool('pan'); }} />
      {(!readOnly || desktopPresentation) && <>
        <i aria-hidden="true" />
        <fieldset className="wb-creation-tools" disabled={readOnly}>{renderCreation?.(world(center()))}</fieldset>
        {onTemplates && <Tool title={uiText('素材模板')} icon="layers" onClick={() => { setTool('select'); onTemplates(world(center())); }} />}
        <fieldset className="wb-creation-tools" disabled={readOnly}>
          <i aria-hidden="true" />
          {whiteboardShapes.map(shape => <Tool key={shape} {...drawingTools[shape]} active={tool === shape}
            onClick={() => { choose(null); setTool(tool === shape ? 'select' : shape); }} />)}
          <Tool title={uiText("橡皮擦")} icon="eraser" active={tool === 'eraser'}
            onClick={() => { choose(null); setTool(tool === 'eraser' ? 'select' : 'eraser'); }} />
          <DrawingStrokeControls title={uiText("新绘制样式")} {...drawingStyle}
            onChange={style => setDrawingStyle(current => ({ ...current, ...style }))} />
          <i aria-hidden="true" />
          <Tool title={uiText("添加文字节点")} icon="document" onClick={addToolbarText} />
          <Tool title={uiText("添加文件")} icon="folder" onClick={() => { setTool('select'); onAddFiles(world(center())); }} />
        </fieldset>
      </>}
    </div>
    {selectedPos && !readOnly && !editing && !menu && !busy && !wire && !panMode && !drawingMode && !eraserMode && <BoardSelectionBar
      size={size} x={selectedPos.x * camera.zoom + camera.x} top={selectedPos.y * camera.zoom + camera.y - selectionTopGap}
      bottom={selectionBottom * camera.zoom + camera.y + 12}>
      {renderSelection?.(selectionNodes)}
      <div className="wb-tools wb-selection-arrange" role="toolbar" aria-label={uiText("选中项工具")}>
        {multiple.length > 1 && <>
          <Tool title={uiText("将所选节点分组")} icon="grid" onClick={() => createExtra('group', world(center()))} />
          <Tool title={uiText("左对齐")} icon="alignLeft" onClick={() => align('left')} />
          <Tool title={uiText("顶端对齐")} icon="alignTop" onClick={() => align('top')} />
        </>}
        {canEdit && <Tool title={editLabel} icon="edit" onClick={beginEdit} />}
        {firstDrawing && <DrawingStrokeControls title={uiText("笔迹样式")} color={drawingColor} strokeWidth={drawingWidth} onChange={updateDrawingStyle} />}
        {(!firstDrawing || selectedDrawings.length !== selectionNodes.length) &&
          <Tool title={uiText("颜色")} icon="colorWheel" active={showColors} onClick={() => setShowColors(old => !old)} />}
        <Tool title={selectedEdge ? uiText("删除连线") : selectedNode?.type === 'group' ? uiText('取消分组') : uiText("删除节点")}
          icon={selectedNode?.type === 'group' ? 'layers' : 'trash'} onClick={removeSelection} />
      </div>
      {showColors && <div className="wb-colors" role="group" aria-label={uiText("选择颜色")}>
        <button type="button" title={uiText("默认颜色")} aria-label={uiText("默认颜色")} aria-pressed={!currentColor} onClick={() => updateColor()} />
        {palette.map(([key, color, name]) => <button type="button" key={key} title={name} aria-label={name} aria-pressed={currentColor === key} style={{ backgroundColor: color }} onClick={() => updateColor(key)} />)}
      </div>}
    </BoardSelectionBar>}
    {entry && !readOnly && <form data-wb-ui className="wb-entry" onSubmit={e => {
      e.preventDefault();
      const value = String(new FormData(e.currentTarget).get('value')).trim();
      const wrap = entry.kind === 'group' && bounds;
      const width = wrap ? wrap.right - wrap.left + 48 : entry.kind === 'group' ? 440 : 270;
      const height = wrap ? wrap.bottom - wrap.top + 72 : entry.kind === 'group' ? 280 : 90;
      const origin = wrap ? { x: wrap.left - 24, y: wrap.top - 48 } : insertionOrigin(entry.point, width, height);
      const node: WhiteboardNode = {
        id: operationId(), ...origin, width, height,
        ...(entry.kind === 'link' ? { type: 'link', url: value } : { type: 'group', label: value })
      };
      onChange({ ...board, nodes: node.type === 'group' ? [node, ...board.nodes] : [...board.nodes, node], edges: connectInsertion(board, entry.point, [node]) });
      choose({ type: 'node', id: node.id }); setEntry(null);
    }}>
      <label>{entry.kind === 'link' ? uiText("网页地址") : uiText("分组名称")}<input autoFocus name="value" type={entry.kind === 'link' ? 'url' : 'text'} pattern={entry.kind === 'link' ? 'https?://.+' : undefined} required /></label>
      <button type="submit"><Icon name="plus" />{uiText("添加")}</button>
      <button type="button" onClick={() => setEntry(null)}><Icon name="close" />{uiText("取消")}</button>
    </form>}
    {pastePoint && !readOnly && <div data-wb-ui className="wb-entry"><textarea autoFocus aria-label={uiText("粘贴到画布")} placeholder={uiText("按 Ctrl / ⌘ + V 粘贴文字或文件")} onPaste={e => {
      const files = e.clipboardData.files; const text = e.clipboardData.getData('text/plain');
      if (files.length) onDropFiles(e.clipboardData, pastePoint); else if (text) addText(pastePoint, text);
      e.preventDefault(); setPastePoint(null);
    }} /><button type="button" onClick={() => setPastePoint(null)}><Icon name="close" />{uiText("取消")}</button></div>}
    {bounds && multiple.length > 1 && !box && <div className="wb-marquee wb-selection-bounds" style={{ left: bounds.left * camera.zoom + camera.x, top: bounds.top * camera.zoom + camera.y, width: (bounds.right - bounds.left) * camera.zoom, height: (bounds.bottom - bounds.top) * camera.zoom }} />}
    {box && <div className="wb-marquee" style={box} />}
    {menu && showContextMenu && <div ref={menuElement} className="wb-menu" data-wb-menu data-wb-ui role="menu" aria-label={uiText("白板菜单")}
      style={{ left: menu.local.x, top: menu.local.y }}>
      {locked ? null : selection || multiple.length ? <>{canEdit && <button type="button" role="menuitem" disabled={readOnly}
        onClick={() => { setMenu(null); beginEdit(); }}><Icon name="edit" />{editLabel}</button>}
        <button type="button" role="menuitem" disabled={readOnly} onClick={removeSelection}><Icon name="trash" />{selectedEdge ? uiText("删除连线") : uiText("删除节点")}</button></>
        : <><button type="button" role="menuitem" disabled={readOnly} onClick={() => { setTool('select'); addText(menu.world); }}><Icon name="document" />{uiText("添加文字节点")}</button>
          <button type="button" role="menuitem" disabled={readOnly} onClick={readOnly ? undefined : () => { setMenu(null); setTool('select'); onAddFiles(menu.world); }}><Icon name="folder" />{uiText("添加媒体或其他文件")}</button>
          <button role="menuitem" disabled={readOnly} onClick={readOnly ? undefined : () => { onAddFiles({ ...menu.world, notes: true }); setMenu(null); }}><Icon name="bookOpen" />{uiText("添加笔记")}</button>
          {(onCreateGeneration || desktopPresentation) && generationActions?.map(({ tool, name, icon }) => <button key={tool}
            type="button" role="menuitem" disabled={readOnly || !onCreateGeneration}
            onClick={() => { onCreateGeneration?.(tool, menu.world); setMenu(null); }}><Icon name={icon} />{uiText(name)}</button>)}
          {onTemplates && !menu.world.from && <button type="button" role="menuitem" onClick={() => {
            focusCanvas(); onTemplates(menu.world); setMenu(null);
          }}><Icon name="layers" />{uiText('素材模板')}</button>}
          <button role="menuitem" disabled={readOnly} onClick={readOnly ? undefined : () => createExtra('link', menu.world)}><Icon name="globe" />{uiText("添加网页")}</button>
          <button role="menuitem" disabled={readOnly} onClick={readOnly ? undefined : () => createExtra('group', menu.world)}><Icon name="grid" />{uiText("创建分组")}</button></>}
      {!locked && !menu.world.from && <><hr /><button role="menuitem" disabled={readOnly || !undo} onClick={() => stepHistory(undo)}><Icon name="undo" />{uiText("撤销")}</button>
        <button role="menuitem" disabled={readOnly} onClick={readOnly ? undefined : () => { setPastePoint(menu.world); setMenu(null); }}><Icon name="document" />{uiText("粘贴")}</button>
        <hr /><button type="button" role="menuitemcheckbox" aria-checked={snapGrid} disabled={readOnly} onClick={() => { setSnapGrid(!snapGrid); setMenu(null); }}>
          <Icon name="grid" />{uiText("对齐网格")}{snapGrid && <Icon className="wb-menu-check" name="check" />}
        </button>
        <button type="button" role="menuitemcheckbox" aria-checked={snapObjects} disabled={readOnly} onClick={() => { setSnapObjects(!snapObjects); setMenu(null); }}>
          <Icon name="magnet" />{uiText("对齐物体")}{snapObjects && <Icon className="wb-menu-check" name="check" />}
        </button></>}
      {!menu.world.from && <button type="button" role="menuitemcheckbox" aria-checked={readOnly} disabled={restricted}
        onClick={restricted ? undefined : () => { choose(null); setLocked(!locked); }}>
        <Icon name="lock" />{uiText("只读")}{readOnly && <Icon className="wb-menu-check" name="check" />}
      </button>}
    </div>}
  </div>;
}

function BoardSelectionBar({ size, x, top, bottom, children }: { size: { width: number; height: number }; x: number; top: number; bottom: number; children: ReactNode }) {
  const element = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const bar = element.current!;
    function position() {
      const width = bar.offsetWidth, height = bar.offsetHeight;
      const minTop = Math.min(58, Math.max(6, size.height - height - 24));
      const maxTop = Math.max(minTop, size.height - height - 12);
      bar.style.left = clamp(x - width / 2, 8, Math.max(8, size.width - width - 8)) + 'px';
      const y = top - height >= minTop ? top - height : bottom <= maxTop && bottom >= minTop ? bottom : minTop;
      bar.style.top = clamp(y, minTop, maxTop) + 'px';
    }
    position();
    const resize = new ResizeObserver(position);
    resize.observe(bar);
    return () => resize.disconnect();
  }, [x, top, bottom, size]);
  return <div ref={element} className="wb-selection-tools" data-wb-ui>{children}</div>;
}
