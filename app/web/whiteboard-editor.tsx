import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent, ReactNode } from 'react';
import type { WhiteboardDocument, WhiteboardEdge, WhiteboardNode, WhiteboardSide } from '../shared/whiteboard.ts';
import { operationId } from './api.ts';
import { Icon } from './workspace-chrome.tsx';
import type { IconName } from './workspace-chrome.tsx';
import './whiteboard-editor.css';

type Point = { x: number; y: number };
type Camera = Point & { zoom: number };
type Selection = { type: 'node' | 'edge'; id: string };
type Gesture = { pointerId: number; start: Point } & (
  | { kind: 'pan'; camera: Camera }
  | { kind: 'move' | 'resize'; node: WhiteboardNode }
  | { kind: 'wire'; node: WhiteboardNode; side: WhiteboardSide; reconnect?: { id: string; end: 'from' | 'to' } }
);
interface WhiteboardEditorProps {
  board: WhiteboardDocument;
  onChange(next: WhiteboardDocument, group?: string): void;
  undo?(): void;
  redo?(): void;
  readOnly: boolean;
  onAddFiles(point: Point): void;
  onDropFiles(transfer: DataTransfer, point: Point): void;
  renderFile(node: Extract<WhiteboardNode, { type: 'file' }>): ReactNode;
}

const sides: WhiteboardSide[] = ['top', 'right', 'bottom', 'left'];
const sideLabels = { top: '上', right: '右', bottom: '下', left: '左' };
const directions = { top: { x: 0, y: -1 }, right: { x: 1, y: 0 }, bottom: { x: 0, y: 1 }, left: { x: -1, y: 0 } };
const palette = [
  ['1', '#d86370', '红色'], ['2', '#db914e', '橙色'], ['3', '#c7a84e', '黄色'],
  ['4', '#5fa87c', '绿色'], ['5', '#52a6b6', '青色'], ['6', '#a085ca', '紫色'],
] as const;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const clampZoom = (zoom: number) => clamp(zoom, 0.12, 3);
const editableElement = 'input, textarea, select, [contenteditable="true"]';
function acceptsFiles(transfer: DataTransfer) {
  return transfer.types.includes('Files') || transfer.types.includes('application/x-gamesparker-ref');
}

function displayColor(value?: string) {
  return palette.find(([key]) => key === value)?.[1] ?? (/^#[\da-f]{6}$/i.test(value ?? '') ? value : undefined);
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
function adjustNode(node: WhiteboardNode, kind: 'move' | 'resize', dx: number, dy: number): WhiteboardNode {
  return kind === 'move' ? { ...node, x: Math.round(node.x + dx), y: Math.round(node.y + dy) }
    : { ...node, width: Math.max(120, Math.round(node.width + dx)), height: Math.max(64, Math.round(node.height + dy)) };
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
function Tool({ title, icon, children, onClick, active, disabled }: {
  title: string; icon?: IconName; children?: ReactNode; onClick(): void; active?: boolean; disabled?: boolean;
}) {
  return <button type="button" title={title} aria-label={title} aria-pressed={active} disabled={disabled} onClick={onClick}>
    {icon && <Icon name={icon} />}{children}
  </button>;
}

export function WhiteboardEditor({ board, onChange, undo, redo, readOnly, onAddFiles, onDropFiles, renderFile }: WhiteboardEditorProps) {
  const surface = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const initialized = useRef(false);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [camera, setCamera] = useState<Camera>({ x: 0, y: 0, zoom: 1 });
  const [tool, setTool] = useState<'select' | 'pan'>('select');
  const [spacePan, setSpacePan] = useState(false);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<WhiteboardNode | null>(null);
  const [wire, setWire] = useState<{ from: Point; to: Point; side: WhiteboardSide; toSide?: WhiteboardSide } | null>(null);
  const [selection, select] = useState<Selection | null>(null);
  const [editing, setEditing] = useState<Selection | null>(null);
  const [menu, setMenu] = useState<{ local: Point; world: Point } | null>(null);
  const [showColors, setShowColors] = useState(false);
  const markerId = useId().replace(/[^\w-]/g, '');
  const panMode = tool === 'pan' || spacePan;
  const renderedNodes = preview ? board.nodes.map(node => node.id === preview.id ? preview : node) : board.nodes;
  const byId = new Map(renderedNodes.map(node => [node.id, node]));
  const selectedNode = selection?.type === 'node' ? byId.get(selection.id) : undefined;
  const selectedEdge = selection?.type === 'edge' ? board.edges.find(edge => edge.id === selection.id) : undefined;
  const renderedEdges = board.edges.flatMap(edge => {
    const source = byId.get(edge.fromNode), target = byId.get(edge.toNode);
    if (!source || !target) return [];
    const from = edge.fromSide ?? nearestSide(source, { x: target.x + target.width / 2, y: target.y + target.height / 2 });
    const a = port(source, from), to = edge.toSide ?? nearestSide(target, a), b = port(target, to);
    return [{ edge, source, target, from, to, a, b, ...curve(a, b, from, to) }];
  });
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
      setCamera(fitCamera(board.nodes, size.width, size.height));
    }
  }, [size, board.nodes]);
  useEffect(() => {
    const el = surface.current!;
    function wheel(event: WheelEvent) {
      if ((event.target as Element).closest('[data-wb-ui], ' + editableElement) || gesture.current) return;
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
    setPreview(null); setWire(null); setBusy(false); setEditing(null); setMenu(null); setShowColors(false);
  }, [readOnly]);

  function localPoint(clientX: number, clientY: number) {
    const rect = surface.current!.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  }
  function world(point: Point) { return { x: (point.x - camera.x) / camera.zoom, y: (point.y - camera.y) / camera.zoom }; }
  function center() { return { x: size.width / 2, y: size.height / 2 }; }
  function focusCanvas() { surface.current?.focus({ preventScroll: true }); }
  function choose(value: Selection | null) {
    select(value); setEditing(null); setMenu(null); setShowColors(false);
  }
  function stepHistory(step?: () => void) {
    if (readOnly || !step) return;
    gesture.current = null; setBusy(false); setPreview(null); setWire(null);
    choose(null); step(); focusCanvas();
  }
  function changeNode(id: string, update: Partial<Pick<WhiteboardNode, 'x' | 'y' | 'width' | 'height' | 'color'>>) {
    if (!readOnly) onChange({ ...board, nodes: board.nodes.map(node => node.id === id ? { ...node, ...update } : node) });
  }
  function changeEdge(id: string, update: Partial<Pick<WhiteboardEdge, 'label' | 'color'>>, group?: string) {
    if (!readOnly) onChange({ ...board, edges: board.edges.map(edge => edge.id === id ? { ...edge, ...update } : edge) }, group);
  }
  function addText(point: Point) {
    if (readOnly) return;
    const node: WhiteboardNode = { id: operationId(), type: 'text', text: '', x: Math.round(point.x), y: Math.round(point.y), width: 244, height: 132 };
    const next: Selection = { type: 'node', id: node.id };
    onChange({ ...board, nodes: [...board.nodes, node] }); choose(next); setEditing(next);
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
    if (readOnly || !selection) return;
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
  function move(event: PointerEvent) {
    const g = gesture.current;
    if (!g || g.pointerId !== event.pointerId) return;
    const dx = event.clientX - g.start.x, dy = event.clientY - g.start.y;
    if (!dx && !dy) return;
    setBusy(true);
    if (g.kind === 'pan') setCamera({ ...g.camera, x: g.camera.x + dx, y: g.camera.y + dy });
    else if (g.kind === 'wire') {
      const target = connectionTarget(event.clientX, event.clientY, g.node.id);
      setWire({ from: port(g.node, g.side), side: g.side, to: target ? port(target.node, target.side) : world(localPoint(event.clientX, event.clientY)), toSide: target?.side });
    } else if (!readOnly) setPreview(adjustNode(g.node, g.kind, dx / camera.zoom, dy / camera.zoom));
  }
  function finish(event: PointerEvent, canceled = false) {
    const g = gesture.current;
    if (!g || event.pointerId !== g.pointerId) return;
    gesture.current = null; setPreview(null); setWire(null); setBusy(false);
    if (canceled || readOnly || g.kind === 'pan') return;
    if (g.kind === 'wire') {
      const target = connectionTarget(event.clientX, event.clientY, g.node.id);
      if (!target || !board.nodes.some(node => node.id === g.node.id)) return;
      if (g.reconnect) {
        const { id, end } = g.reconnect;
        const endpoint = end === 'from' ? { fromNode: target.node.id, fromSide: target.side } : { toNode: target.node.id, toSide: target.side };
        onChange({ ...board, edges: board.edges.map(edge => edge.id === id ? { ...edge, ...endpoint } : edge) });
        return;
      }
      const edge: WhiteboardEdge = { id: operationId(), fromNode: g.node.id, fromSide: g.side, toNode: target.node.id, toSide: target.side };
      onChange({ ...board, edges: [...board.edges, edge] }); choose({ type: 'edge', id: edge.id });
    } else {
      const n = adjustNode(g.node, g.kind, (event.clientX - g.start.x) / camera.zoom, (event.clientY - g.start.y) / camera.zoom);
      if (n.x !== g.node.x || n.y !== g.node.y || n.width !== g.node.width || n.height !== g.node.height) {
        changeNode(n.id, { x: n.x, y: n.y, width: n.width, height: n.height });
      }
    }
  }
  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (gesture.current || (event.button !== 0 && event.button !== 1)) return;
    const el = event.target as Element;
    if (el.closest('[data-wb-ui], ' + editableElement)) return;
    const base = { pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY } };
    if (panMode || event.button === 1) { event.preventDefault(); start(event, { ...base, kind: 'pan', camera }); return; }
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
      const resize = el.closest('[data-wb-resize]');
      if (!side && !resize && el.closest('button, a, audio, video')) return;
      choose({ type: 'node', id: node.id });
      if (!readOnly) {
        if (side) {
          start(event, { ...base, kind: 'wire', node, side });
          setWire({ from: port(node, side), to: port(node, side), side });
        } else start(event, { ...base, kind: resize ? 'resize' : 'move', node });
      }
      return;
    }
    const edgeId = el.closest<HTMLElement>('[data-wb-edge]')?.dataset.wbEdge;
    if (edgeId) { choose({ type: 'edge', id: edgeId }); focusCanvas(); return; }
    choose(null); start(event, { ...base, kind: 'pan', camera });
  }
  function finishEditing() { setEditing(null); focusCanvas(); }
  const selectedPos = selectedNode ? { x: selectedNode.x + selectedNode.width / 2, y: selectedNode.y } : selectedLine?.middle;
  const currentColor = selectedNode?.color ?? selectedEdge?.color;
  const canEdit = !!selectedEdge || selectedNode?.type === 'text';
  const transform = 'translate(' + camera.x + 'px,' + camera.y + 'px) scale(' + camera.zoom + ')';
  const gridSize = camera.zoom < .45 ? 72 : 24;
  function beginEdit() { if (canEdit && !readOnly) { setShowColors(false); setEditing(selection); } }
  function updateColor(color?: string) {
    if (selectedNode) changeNode(selectedNode.id, { color });
    if (selectedEdge) changeEdge(selectedEdge.id, { color });
    setShowColors(false); focusCanvas();
  }

  return <div ref={surface} className="wb-editor" tabIndex={0} aria-label="白板画布"
    data-pan={panMode || undefined} data-busy={busy || undefined} data-wiring={!!wire || undefined}
    style={{ backgroundSize: (gridSize * camera.zoom) + 'px ' + (gridSize * camera.zoom) + 'px', backgroundPosition: camera.x + 'px ' + camera.y + 'px' }}
    onPointerDown={pointerDown} onPointerMove={move} onPointerUp={event => finish(event)} onPointerCancel={event => finish(event, true)}
    onLostPointerCapture={event => finish(event, true)}
    onDoubleClick={event => {
      const el = event.target as Element;
      if (readOnly || panMode || el.closest('[data-wb-ui], button:not([data-wb-edge]), a, audio, video, ' + editableElement)) return;
      const nodeId = el.closest<HTMLElement>('[data-wb-node]')?.dataset.wbNode;
      const edgeId = el.closest<HTMLElement>('[data-wb-edge]')?.dataset.wbEdge;
      if (nodeId) {
        if (byId.get(nodeId)?.type === 'text') { const sel: Selection = { type: 'node', id: nodeId }; choose(sel); setEditing(sel); }
      } else if (edgeId) { const sel: Selection = { type: 'edge', id: edgeId }; choose(sel); setEditing(sel); }
      else addText(world(localPoint(event.clientX, event.clientY)));
    }}
    onContextMenu={event => {
      if ((event.target as Element).closest(editableElement)) return;
      event.preventDefault();
      if (readOnly) return;
      const local = localPoint(event.clientX, event.clientY);
      const el = event.target as Element;
      const nodeId = el.closest<HTMLElement>('[data-wb-node]')?.dataset.wbNode;
      const edgeId = el.closest<HTMLElement>('[data-wb-edge]')?.dataset.wbEdge;
      choose(nodeId ? { type: 'node', id: nodeId } : edgeId ? { type: 'edge', id: edgeId } : null);
      setMenu({ world: world(local), local }); focusCanvas();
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
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || (event.target as Element).closest(editableElement)) return;
      const key = event.key.toLowerCase();
      if (!readOnly && (event.ctrlKey || event.metaKey) && !event.altKey && (key === 'z' || key === 'y')) {
        event.preventDefault(); event.stopPropagation();
        stepHistory(key === 'y' || event.shiftKey ? redo : undo);
      } else if (event.key === 'Escape') {
        gesture.current = null; setBusy(false); setPreview(null); setWire(null); choose(null); focusCanvas();
      } else if (event.code === 'Space' && !(event.target as Element).closest('button')) {
        event.preventDefault(); setSpacePan(true);
      } else if (!readOnly && (event.key === 'Delete' || event.key === 'Backspace') && selection) {
        event.preventDefault(); removeSelection();
      } else if (event.key === 'Enter' && (event.target === surface.current || (event.target as Element).matches('[data-wb-node], [data-wb-edge]'))) {
        event.preventDefault(); beginEdit();
      }
    }}
    onKeyUp={event => { if (event.code === 'Space') setSpacePan(false); }}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setSpacePan(false); }}>
    <svg className="wb-edges" width="100%" height="100%" aria-label="节点连线">
      <defs><marker id={markerId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
        <path d="M0 0 L10 5 L0 10 Z" fill="context-stroke" />
      </marker></defs>
      <g transform={'translate(' + camera.x + ' ' + camera.y + ') scale(' + camera.zoom + ')'}>
        {renderedEdges.map(({ edge, path }) => <g key={edge.id} data-wb-edge={edge.id} className="wb-edge" data-selected={selectedEdge?.id === edge.id || undefined}
          tabIndex={0} role="button" aria-label={'连线' + (edge.label ? ' ' + edge.label : '')} onFocus={() => choose({ type: 'edge', id: edge.id })}
          style={{ '--wb-object-color': displayColor(edge.color) } as CSSProperties}>
          <path className="wb-edge-hit" d={path} />
          <path className="wb-edge-line" d={path} markerEnd={edge.toEnd !== 'none' ? 'url(#' + markerId + ')' : undefined}
            markerStart={edge.fromEnd === 'arrow' ? 'url(#' + markerId + ')' : undefined} />
        </g>)}
        {wire && <path className="wb-wire" d={curve(wire.from, wire.to, wire.side, wire.toSide).path} />}
      </g>
    </svg>
    <div className="wb-world" style={{ transform }}>
      {renderedNodes.map(node => <article className="wb-node" key={node.id} data-wb-node={node.id} data-kind={node.type}
        tabIndex={0} onFocus={event => { if (event.target === event.currentTarget) choose({ type: 'node', id: node.id }); }}
        data-selected={selectedNode?.id === node.id || undefined} aria-label={node.type === 'text' ? '文字节点' : node.file}
        style={{ left: node.x, top: node.y, width: node.width, height: node.height, '--wb-object-color': displayColor(node.color) } as CSSProperties}>
        {node.type === 'text' ? editing?.type === 'node' && editing.id === node.id && !readOnly
          ? <textarea autoFocus spellCheck={false} aria-label="编辑文字节点" placeholder="输入文字…" value={node.text}
            onChange={event => onChange({ ...board, nodes: board.nodes.map(n => n.id === node.id ? { ...node, text: event.target.value } : n) }, 'text:' + node.id)}
            onBlur={() => setEditing(null)} onKeyDown={event => {
              if (!event.nativeEvent.isComposing && (event.key === 'Escape' || (event.key === 'Enter' && (event.ctrlKey || event.metaKey)))) finishEditing();
            }} />
          : <div className="wb-text" data-empty={!node.text || undefined}>{node.text || '双击输入文字…'}</div>
          : <div className="wb-file">{renderFile(node)}</div>}
        {!readOnly && sides.map(side => <button key={side} type="button" tabIndex={-1} className={'wb-port wb-port-' + side}
          data-wb-port={side} title={'从' + sideLabels[side] + '侧拖出连线'} aria-label={sideLabels[side] + '侧连接点'} />)}
        {!readOnly && selectedNode?.id === node.id && <button type="button" className="wb-resize" data-wb-resize tabIndex={-1} title="拖动调整节点大小" aria-label="调整节点大小" />}
      </article>)}
      {selectedLine && !readOnly && !wire && !editing && (['from', 'to'] as const).map(end => {
        const point = end === 'from' ? selectedLine.a : selectedLine.b;
        const label = end === 'from' ? '拖动更换连线起点' : '拖动更换连线终点';
        return <button type="button" key={end} className="wb-end" data-wb-end={end} tabIndex={-1} aria-label={label} title={label} style={{ left: point.x, top: point.y }} />;
      })}
      {renderedEdges.map(({ edge, middle }) => editing?.type === 'edge' && editing.id === edge.id && !readOnly
        ? <input key={edge.id} autoFocus aria-label="连线文字" className="wb-edge-input" placeholder="连线文字" style={{ left: middle.x, top: middle.y }} value={edge.label ?? ''}
          onChange={event => changeEdge(edge.id, { label: event.target.value }, 'label:' + edge.id)} onBlur={() => setEditing(null)}
          onKeyDown={event => { if (!event.nativeEvent.isComposing && ['Enter', 'Escape'].includes(event.key)) finishEditing(); }} />
        : edge.label && <button type="button" key={edge.id} data-wb-edge={edge.id} className="wb-edge-label" style={{ left: middle.x, top: middle.y }}>{edge.label}</button>)}
    </div>
    {!board.nodes.length && <div className="wb-empty"><Icon name="grid" /><span>{readOnly ? '白板为空' : '双击添加文字，或拖入文件'}</span></div>}
    <div className="wb-side-tools">
      <div className="wb-tools wb-zoom" data-wb-ui role="toolbar" aria-label="白板缩放">
        <Tool title="放大" icon="plus" onClick={() => setCamera(view => zoomAround(view, view.zoom * 1.25, center()))} />
        <Tool title="恢复到 100%" onClick={() => setCamera(view => zoomAround(view, 1, center()))}>{Math.round(camera.zoom * 100)}%</Tool>
        <Tool title="缩小" onClick={() => setCamera(view => zoomAround(view, view.zoom / 1.25, center()))}>−</Tool>
        <Tool title="适应画布" icon="fullscreen" onClick={() => setCamera(fitCamera(board.nodes, size.width, size.height))} />
      </div>
      {!readOnly && <div className="wb-tools wb-history" data-wb-ui role="toolbar" aria-label="白板编辑历史">
        <Tool title="撤销" icon="undo" disabled={!undo} onClick={() => stepHistory(undo)} />
        <Tool title="重做" icon="redo" disabled={!redo} onClick={() => stepHistory(redo)} />
      </div>}
    </div>
    <div className="wb-tools wb-dock" data-wb-ui role="toolbar" aria-label="白板工具">
      <Tool title="选择" icon="pointer" active={tool === 'select'} onClick={() => setTool('select')} />
      <Tool title="平移画布（空格）" active={tool === 'pan'} onClick={() => { choose(null); setTool('pan'); }}>
        <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 13V6a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-6a1.5 1.5 0 0 1 3 0v7-4a1.5 1.5 0 0 1 3 0v6c0 5-2.5 8-7 8-2.6 0-4.5-1.4-6-3.5l-4-5a1.5 1.5 0 0 1 2.2-2z" /></svg>
      </Tool>
      {!readOnly && <><i /><Tool title="添加文字节点" icon="document" onClick={addToolbarText} />
        <Tool title="添加文件" icon="folder" onClick={() => { setTool('select'); onAddFiles(world(center())); }} /></>}
    </div>
    {selectedPos && !readOnly && !editing && !menu && !busy && !wire && !panMode && <div className="wb-selection-tools" data-wb-ui
      style={{ left: clamp(selectedPos.x * camera.zoom + camera.x, 76, size.width - 76), top: clamp(selectedPos.y * camera.zoom + camera.y - 12, 45, size.height - 50) }}>
      <div className="wb-tools" role="toolbar" aria-label="选中项工具">
        {canEdit && <Tool title={selectedEdge ? '编辑连线文字' : '编辑文字'} icon="edit" onClick={beginEdit} />}
        <Tool title="颜色" icon="colorWheel" active={showColors} onClick={() => setShowColors(old => !old)} />
        <Tool title={selectedEdge ? '删除连线' : '删除节点'} icon="trash" onClick={removeSelection} />
      </div>
      {showColors && <div className="wb-colors" role="group" aria-label="选择颜色">
        <button type="button" title="默认颜色" aria-label="默认颜色" aria-pressed={!currentColor} onClick={() => updateColor()} />
        {palette.map(([key, color, name]) => <button type="button" key={key} title={name} aria-label={name} aria-pressed={currentColor === key} style={{ backgroundColor: color }} onClick={() => updateColor(key)} />)}
      </div>}
    </div>}
    {menu && !readOnly && <div className="wb-menu" data-wb-menu data-wb-ui role="menu" aria-label="白板菜单"
      style={{ left: clamp(menu.local.x, 6, size.width - 163), top: clamp(menu.local.y, 6, size.height - 89) }}>
      {selection ? <>{canEdit && <button type="button" role="menuitem" onClick={() => { setMenu(null); beginEdit(); }}><Icon name="edit" />{selectedEdge ? '编辑连线文字' : '编辑文字'}</button>}
        <button type="button" role="menuitem" onClick={removeSelection}><Icon name="trash" />{selectedEdge ? '删除连线' : '删除节点'}</button></>
        : <><button type="button" role="menuitem" onClick={() => { setTool('select'); addText(menu.world); }}><Icon name="document" />添加文字节点</button>
          <button type="button" role="menuitem" onClick={() => { setMenu(null); setTool('select'); onAddFiles(menu.world); }}><Icon name="folder" />添加文件</button></>}
    </div>}
  </div>;
}
