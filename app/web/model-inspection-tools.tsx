import { uiText } from './language.ts';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { Plane, Raycaster, Vector2, Vector3 } from 'three';
import type { Version } from '../shared/contracts.ts';
import { describeError } from './api.ts';
import type { GifMessage } from './model-gif.worker.ts';
import type { MeasurementSnap, ModelScene } from './model-scene.ts';
import { Icon } from './workspace-chrome.tsx';

export function downloadModelFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function recordViewport(scene: ModelScene, fps: number, request: { controller: AbortController; stopped: boolean }) {
  const { signal } = request.controller;
  const worker = new Worker(new URL('./model-gif.worker.ts', import.meta.url), { type: 'module' });
  const canvas = document.createElement('canvas');
  const viewport = scene.renderer.domElement;
  const scale = Math.min(1, 480 / Math.max(viewport.width, viewport.height));
  const width = canvas.width = Math.max(1, Math.round(viewport.width * scale));
  const height = canvas.height = Math.max(1, Math.round(viewport.height * scale));
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  function send(message: GifMessage, transfer: Transferable[] = []) {
    return new Promise<ArrayBuffer | null>((resolve, reject) => {
      signal.throwIfAborted();
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      worker.onmessage = event => { signal.removeEventListener('abort', abort); resolve(event.data); };
      worker.onerror = () => { signal.removeEventListener('abort', abort); reject(new Error('无法编码 GIF。')); };
      worker.postMessage(message, transfer);
    });
  }
  try {
    const started = performance.now();
    let capturedAt = started;
    const interval = 1000 / fps;
    do {
      signal.throwIfAborted();
      scene.copyFrame(context);
      const frame = context.getImageData(0, 0, width, height).data.buffer;
      await new Promise(resolve => setTimeout(resolve, Math.max(0, capturedAt + interval - performance.now())));
      const nextAt = performance.now();
      await send({ frame, width, height, delay: Math.min(1000, nextAt - capturedAt) }, [frame]);
      capturedAt = nextAt;
    } while (!request.stopped && capturedAt - started < 10_000);
    const GIF = await send({ finish: true });
    if (!GIF) throw new Error('无法生成 GIF。');
    return new Blob([GIF], { type: 'image/gif' });
  } finally { worker.terminate(); }
}

export function ModelInspectionTools({ scene, version, snapshot }: {
  scene: ModelScene; version: Version; snapshot(longEdge?: number, sampling?: number): Promise<void>;
}) {
  const [resolution, setResolution] = useState(1024);
  const [sampling, setSampling] = useState(2);
  const [fps, setFps] = useState(15);
  const [busy, setBusy] = useState<'capture' | 'gif' | 'export'>();
  const [error, setError] = useState('');
  const [finishing, setFinishing] = useState(false);
  const recording = useRef<{ controller: AbortController; stopped: boolean } | null>(null);
  const filename = version.filename.replace(/\.[^.]+$/, '');
  useEffect(() => () => recording.current?.controller.abort(), [scene]);
  const stats = useMemo(() => {
    let vertices = 0, triangles = 0;
    for (const mesh of scene.meshes) {
      const count = mesh.geometry.getAttribute('position').count;
      vertices += count;
      triangles += Math.floor((mesh.geometry.getIndex()?.count ?? count) / 3);
    }
    return [['顶点', vertices], ['三角面', triangles], ['网格', scene.meshes.length], ['材质', scene.surfaces.length]] as const;
  }, [scene]);

  async function capture() {
    setBusy('capture');
    try { await snapshot(resolution, sampling); }
    finally { setBusy(undefined); }
  }

  async function record() {
    const request = { controller: new AbortController(), stopped: false };
    recording.current = request;
    setError(''); setBusy('gif');
    try { downloadModelFile(await recordViewport(scene, fps, request), filename + '-预览.gif'); }
    catch (cause) { if (!request.controller.signal.aborted) setError(describeError(cause)); }
    finally { recording.current = null; setFinishing(false); setBusy(undefined); }
  }

  async function exportGlb() {
    setError(''); setBusy('export');
    try { downloadModelFile(await scene.exportModel(true), filename + '.glb'); }
    catch (cause) { setError(describeError(cause)); }
    finally { setBusy(undefined); }
  }

  return <>
    <div className="model-setting-heading"><strong>{uiText("模型统计")}</strong></div>
    <dl className="model-tool-stats">{stats.map(([label, value]) => <div key={label}><dt>{uiText(label)}</dt><dd>{value.toLocaleString()}</dd></div>)}</dl>
    <section className="model-setting-group">
      <div className="model-setting-heading"><strong>{uiText("截图")}</strong></div>
      <div className="model-tool-fields">
        <label className="field">{uiText("截图长边")}<select value={resolution} onChange={event => setResolution(+event.target.value)}>
          {[512, 1024, 2048, 3072].map(value => <option key={value} value={value}>{value} px</option>)}
        </select></label>
        <label className="field">{uiText("超采样")}<select value={sampling} onChange={event => setSampling(+event.target.value)}>
          {[1, 2, 3].map(value => <option key={value} value={value}>{value}×</option>)}
        </select></label>
      </div>
      <div className="model-tool-actions">
        <button type="button" disabled={Boolean(busy)} onClick={() => void snapshot()}><Icon name="camera" />{uiText("截取当前视口")}</button>
        <button type="button" disabled={Boolean(busy)} onClick={() => void capture()}><Icon name="camera" />{uiText("高清截图")}</button>
      </div>
    </section>
    <section className="model-setting-group">
      <div className="model-setting-heading"><strong>{uiText("GIF 录制")}</strong></div>
      <div className="model-tool-actions">
        <label className="field">{uiText("帧率")}<select value={fps} disabled={Boolean(busy)} onChange={event => setFps(+event.target.value)}>
          {[5, 10, 15, 20, 24, 30].map(value => <option key={value} value={value}>{value} fps</option>)}
        </select></label>
        <button type="button" disabled={finishing || (Boolean(busy) && busy !== 'gif')} onClick={() => {
          if (recording.current) {
            recording.current.stopped = true;
            setFinishing(true);
          } else void record();
        }}><Icon name={busy === 'gif' ? 'square' : 'play'} />{finishing ? uiText("正在生成 GIF…") : busy === 'gif' ? uiText("停止并下载") : uiText("录制视口")}</button>
      </div>
      {busy === 'gif' && <small className="muted" role="status">{uiText("正在录制，可旋转模型或播放动画。最长 10 秒。")}</small>}
    </section>
    <section className="model-setting-group">
      <div className="model-setting-heading"><strong>{uiText("下载")}</strong></div>
      <div className="model-tool-actions">
        <a className="button" href={version.fileUrl + '?download=1'}><Icon name="download" />{uiText("下载原文件")}</a>
        <button type="button" title={uiText("导出含贴图的 GLB")} aria-label={uiText("导出含贴图的 GLB")}
          disabled={Boolean(busy)} onClick={() => void exportGlb()}><Icon name="download" />{uiText("导出 GLB")}</button>
      </div>
    </section>
    {error && <p className="error" role="alert">{uiText(error)}</p>}
  </>;
}

const measureAxes = ['x', 'y', 'z'] as const;
const snapOptions: Record<MeasurementSnap, string> = { off: '关闭', vertex: '顶点', edge: '边', face: '面' };
type MeasureAxis = typeof measureAxes[number];
type ScreenPoint = { x: number; y: number; visible: boolean };
type AxisGuide = { x: number; y: number; length: number; units: number };
type MeasureGesture = { pointer: number; id: number; origin: Vector3; x: number; y: number; moved: boolean } & (
  { axis: MeasureAxis; guide: AxisGuide } | { axis?: undefined; offsetX: number; offsetY: number; plane: Plane }
);

function projectPoint(point: Vector3, camera: ModelScene['camera'], width: number, height: number): ScreenPoint {
  const ndc = point.clone().project(camera);
  return { x: (ndc.x + 1) * width / 2, y: (1 - ndc.y) * height / 2, visible: ndc.z >= -1 && ndc.z <= 1 };
}

function axisGuides(point: Vector3, camera: ModelScene['camera'], width: number, height: number) {
  const origin = projectPoint(point, camera, width, height);
  const ndc = point.clone().project(camera);
  const units = ndc.add(new Vector3(0, 2 / height, 0)).unproject(camera).distanceTo(point);
  const guides = new Map<MeasureAxis, AxisGuide>();
  for (const axis of measureAxes) {
    const step = units * 8;
    const shifted = point.clone();
    shifted[axis] += step;
    const projected = projectPoint(shifted, camera, width, height);
    const dx = projected.x - origin.x, dy = projected.y - origin.y;
    const length = Math.hypot(dx, dy);
    // An end-on axis has no useful screen direction. Give it a short drag handle for depth editing.
    const fallback = { x: [1, 0], y: [0, -1], z: [-Math.SQRT1_2, Math.SQRT1_2] }[axis];
    const projectedAxis = length > 1 && projected.visible;
    const [x, y] = projectedAxis ? [dx / length, dy / length] : fallback;
    const overlapping = [...guides.values()].filter(other => x * other.x + y * other.y > .93).length;
    guides.set(axis, { x, y, length: 43 + overlapping * 22, units: projectedAxis ? step / length : units });
  }
  return guides;
}

function setMeasureLine(line: Element, start: { x: number; y: number }, end: { x: number; y: number }) {
  line.setAttribute('x1', String(start.x)); line.setAttribute('y1', String(start.y));
  line.setAttribute('x2', String(end.x)); line.setAttribute('y2', String(end.y));
}

export function ModelMeasurements({ scene, points, segments, tail, units, snap, onSnapChange, beginMove, move, remove, clear }: {
  scene: ModelScene; points: ReadonlyMap<number, Vector3>; segments: readonly (readonly [number, number])[];
  tail?: number;
  units: 'm' | '模型单位'; snap: MeasurementSnap; onSnapChange(value: MeasurementSnap): void;
  beginMove?(): void; move(id: number, point: Vector3): void; remove(endId: number): void; clear(): void;
}) {
  const layer = useRef<SVGSVGElement>(null);
  const results = useRef(new Map<number, HTMLDivElement>());
  const gesture = useRef<MeasureGesture | undefined>(undefined);
  const [selected, setSelected] = useState<number>();
  const active = selected === undefined ? undefined : points.get(selected);
  const hasPending = tail !== undefined && !segments.some(segment => segment.includes(tail));
  useEffect(() => {
    if (selected !== undefined && !points.has(selected)) setSelected(undefined);
    if (gesture.current && !points.has(gesture.current.id)) gesture.current = undefined;
  }, [points, selected]);

  useLayoutEffect(() => {
    const svg = layer.current!;
    function project() {
      const width = svg.clientWidth, height = svg.clientHeight;
      if (!width || !height) return;
      scene.camera.updateMatrixWorld();
      const screen = new Map([...points].map(([id, point]) => [id, projectPoint(point, scene.camera, width, height)]));
      const lines = svg.querySelectorAll<SVGLineElement>(':scope > line');
      segments.forEach(([from, to], index) => {
        const first = screen.get(from), second = screen.get(to);
        const visible = Boolean(first?.visible && second?.visible);
        const line = lines[index], result = results.current.get(to);
        line.setAttribute('visibility', visible ? 'visible' : 'hidden');
        if (result) result.style.visibility = visible ? 'visible' : 'hidden';
        if (!visible || !first || !second) return;
        setMeasureLine(line, first, second);
        if (result) {
          const halfWidth = result.offsetWidth / 2 + 3;
          result.style.left = `${Math.max(halfWidth, Math.min(width - halfWidth, (first.x + second.x) / 2))}px`;
          result.style.top = `${Math.max(result.offsetHeight + 3, Math.min(height - 3, (first.y + second.y) / 2 - 9))}px`;
        }
      });
      const endpoints = svg.querySelectorAll<SVGGElement>('.model-measure-endpoint');
      endpoints.forEach(group => {
        const point = screen.get(Number(group.dataset.endpoint))!;
        const [hit, dot] = group.children;
        group.setAttribute('visibility', point.visible ? 'visible' : 'hidden');
        dot.setAttribute('visibility', point.visible ? 'visible' : 'hidden');
        hit.setAttribute('x', String(point.x - 10)); hit.setAttribute('y', String(point.y - 10));
        dot.setAttribute('cx', String(point.x)); dot.setAttribute('cy', String(point.y));
      });
      const anchor = selected === undefined ? undefined : screen.get(selected);
      const gizmo = svg.querySelector<SVGGElement>('.model-measure-gizmo');
      if (!gizmo || !active || !anchor) return;
      gizmo.setAttribute('visibility', anchor.visible ? 'visible' : 'hidden');
      if (!anchor.visible) return;
      for (const [axis, guide] of axisGuides(active, scene.camera, width, height)) {
        const group = gizmo.querySelector(`g[data-axis="${axis}"]`)!;
        const [line, arrow, target, label] = group.children;
        const end = { x: anchor.x + guide.x * guide.length, y: anchor.y + guide.y * guide.length };
        const shoulder = { x: end.x - guide.x * 8, y: end.y - guide.y * 8 };
        setMeasureLine(line, anchor, shoulder);
        setMeasureLine(target, { x: end.x - guide.x * 17, y: end.y - guide.y * 17 }, end);
        arrow.setAttribute('d', `M${end.x},${end.y}L${shoulder.x - guide.y * 4},${shoulder.y + guide.x * 4}L${shoulder.x + guide.y * 4},${shoulder.y - guide.x * 4}Z`);
        label.setAttribute('x', String(end.x + guide.x * 10)); label.setAttribute('y', String(end.y + guide.y * 10));
      }
    }
    project();
    scene.controls.addEventListener('change', project);
    const resize = new ResizeObserver(project);
    resize.observe(svg);
    return () => { scene.controls.removeEventListener('change', project); resize.disconnect(); };
  }, [scene, points, segments, selected, active]);

  function start(event: PointerEvent<SVGElement>, id: number, axis?: MeasureAxis) {
    if (!event.isPrimary || event.button !== 0 || gesture.current) return;
    event.preventDefault(); event.stopPropagation();
    beginMove?.();
    const bounds = layer.current!.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const { camera } = scene;
    camera.updateMatrixWorld();
    const origin = points.get(id)!.clone();
    const common = { id, origin, pointer: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
    if (axis) {
      const guide = axisGuides(origin, camera, bounds.width, bounds.height).get(axis)!;
      gesture.current = { ...common, axis, guide };
    } else {
      const screen = projectPoint(origin, camera, bounds.width, bounds.height);
      const plane = new Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new Vector3()), origin);
      gesture.current = { ...common, offsetX: event.clientX - bounds.left - screen.x, offsetY: event.clientY - bounds.top - screen.y, plane };
    }
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function drag(event: PointerEvent<SVGElement>) {
    const start = gesture.current;
    if (!start || start.pointer !== event.pointerId || !points.has(start.id)) return;
    event.stopPropagation();
    const dx = event.clientX - start.x, dy = event.clientY - start.y;
    if (!start.moved && Math.hypot(dx, dy) < 3) return;
    start.moved = true;
    const bounds = layer.current!.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const { camera } = scene;
    if (start.axis) {
      const axis = start.axis, guide = start.guide;
      const point = start.origin.clone();
      point[axis] += (dx * guide.x + dy * guide.y) * guide.units;
      if (snap !== 'off') {
        const screen = projectPoint(point, camera, bounds.width, bounds.height);
        const hit = scene.measurePoint(bounds.left + screen.x, bounds.top + screen.y, snap, false);
        if (hit && Math.abs(hit[axis] - point[axis]) < guide.units * 14) {
          const snapped = point.clone();
          snapped[axis] = hit[axis];
          const projected = projectPoint(snapped, camera, bounds.width, bounds.height);
          if (projected.visible && Math.hypot(projected.x - screen.x, projected.y - screen.y) < 14) point[axis] = hit[axis];
        }
      }
      move(start.id, point);
    } else {
      const x = event.clientX - start.offsetX, y = event.clientY - start.offsetY;
      if (snap !== 'off') {
        const hit = scene.measurePoint(x, y, snap, false);
        if (hit) move(start.id, hit);
      } else {
        const ray = new Raycaster();
        ray.setFromCamera(new Vector2((x - bounds.left) / bounds.width * 2 - 1, 1 - (y - bounds.top) / bounds.height * 2), camera);
        const hit = ray.ray.intersectPlane(start.plane, new Vector3());
        if (hit) move(start.id, hit);
      }
    }
  }

  function finish(event: PointerEvent<SVGElement>) {
    const start = gesture.current;
    if (!start || start.pointer !== event.pointerId) return;
    event.stopPropagation();
    if (!start.axis && !start.moved) setSelected(current => current === start.id ? undefined : start.id);
    gesture.current = undefined;
  }

  function cancel(event: PointerEvent<SVGElement>) {
    if (gesture.current?.pointer === event.pointerId) gesture.current = undefined;
  }

  return <>
    <svg ref={layer} className="model-measure-lines" aria-label={uiText("距离测量")}>
      {segments.map(([, to]) => <line key={to} data-segment={to} />)}
      {[...points.keys()].map((id, index) => <g key={id} className="model-measure-endpoint" data-endpoint={id}
        onPointerDown={event => start(event, id)} onPointerMove={drag} onPointerUp={finish} onPointerCancel={cancel} onLostPointerCapture={cancel}>
        <rect className="model-measure-point-hit" width="20" height="20" />
        <circle r="4" data-point={id} role="button" tabIndex={0} aria-label={uiText("测量点 {0}", index + 1)} aria-pressed={active !== undefined && selected === id}
          onKeyDown={event => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault(); event.stopPropagation();
            setSelected(current => current === id ? undefined : id);
          }} />
      </g>)}
      {active && selected !== undefined && <g className="model-measure-gizmo">
        {measureAxes.map(axis => <g key={axis} className="model-measure-axis" data-axis={axis}>
          <line className="model-measure-axis-shaft" /><path className="model-measure-axis-arrow" />
          <line className="model-measure-axis-hit" data-axis={axis} role="button" tabIndex={0}
            aria-label={uiText("沿 {0} 轴移动测量点", axis.toUpperCase())} aria-keyshortcuts="ArrowUp ArrowRight ArrowDown ArrowLeft"
            onPointerDown={event => start(event, selected, axis)} onPointerMove={drag} onPointerUp={finish} onPointerCancel={cancel} onLostPointerCapture={cancel}
            onKeyDown={event => {
              const direction = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[event.key];
              if (direction === undefined) return;
              event.preventDefault(); event.stopPropagation();
              beginMove?.();
              const point = active.clone();
              point[axis] += direction * scene.size / 100;
              move(selected, point);
            }} />
          <text className="model-measure-axis-letter" aria-hidden="true">{axis.toUpperCase()}</text>
        </g>)}
      </g>}
    </svg>
    {segments.map(([from, to]) => <div key={to} className="model-measure-result" data-distance="" data-segment={to}
      ref={element => { if (element) results.current.set(to, element); else results.current.delete(to); }}>
      <output>{points.get(from)!.distanceTo(points.get(to)!).toLocaleString(undefined, { maximumSignificantDigits: 5 })} {uiText(units)}</output>
      <button className="plain-icon" type="button" onClick={() => remove(to)} aria-label={uiText("删除测量线段")} title={uiText("删除测量线段")}><Icon name="close" /></button>
    </div>)}
    <div className="model-measure-toolbar">
      {(tail === undefined || hasPending) && <span>{hasPending ? uiText("选择下一个测量点") : uiText("点击选取测量点")}</span>}
      {hasPending && <button className="plain-icon" type="button" onClick={clear} aria-label={uiText("清除待连接的测量点")} title={uiText("清除待连接的测量点")}><Icon name="close" /></button>}
      <label>{uiText("吸附")}<select value={snap} onChange={event => onSnapChange(event.target.value as MeasurementSnap)}>
        {Object.entries(snapOptions).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
      </select></label>
    </div>
  </>;
}
