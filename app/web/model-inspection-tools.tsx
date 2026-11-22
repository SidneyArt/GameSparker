import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Vector3 } from 'three';
import type { Version } from '../shared/contracts.ts';
import { describeError } from './api.ts';
import type { GifMessage } from './model-gif.worker.ts';
import type { ModelScene } from './model-scene.ts';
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
    <div className="model-setting-heading"><strong>模型统计</strong></div>
    <dl className="model-tool-stats">{stats.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value.toLocaleString()}</dd></div>)}</dl>
    <section className="model-setting-group">
      <div className="model-setting-heading"><strong>截图</strong></div>
      <div className="model-tool-fields">
        <label className="field">截图长边<select value={resolution} onChange={event => setResolution(+event.target.value)}>
          {[512, 1024, 2048, 3072].map(value => <option key={value} value={value}>{value} px</option>)}
        </select></label>
        <label className="field">超采样<select value={sampling} onChange={event => setSampling(+event.target.value)}>
          {[1, 2, 3].map(value => <option key={value} value={value}>{value}×</option>)}
        </select></label>
      </div>
      <div className="model-tool-actions">
        <button type="button" disabled={Boolean(busy)} onClick={() => void snapshot()}><Icon name="camera" />截取当前视口</button>
        <button type="button" disabled={Boolean(busy)} onClick={() => void capture()}><Icon name="camera" />高清截图</button>
      </div>
    </section>
    <section className="model-setting-group">
      <div className="model-setting-heading"><strong>GIF 录制</strong></div>
      <div className="model-tool-actions">
        <label className="field">帧率<select value={fps} disabled={Boolean(busy)} onChange={event => setFps(+event.target.value)}>
          {[5, 10, 15, 20, 24, 30].map(value => <option key={value} value={value}>{value} fps</option>)}
        </select></label>
        <button type="button" disabled={finishing || (Boolean(busy) && busy !== 'gif')} onClick={() => {
          if (recording.current) {
            recording.current.stopped = true;
            setFinishing(true);
          } else void record();
        }}><Icon name={busy === 'gif' ? 'square' : 'play'} />{finishing ? '正在生成 GIF…' : busy === 'gif' ? '停止并下载' : '录制视口'}</button>
      </div>
      {busy === 'gif' && <small className="muted" role="status">正在录制，可旋转模型或播放动画。最长 10 秒。</small>}
    </section>
    <section className="model-setting-group">
      <div className="model-setting-heading"><strong>下载</strong></div>
      <div className="model-tool-actions">
        <a className="button" href={version.fileUrl + '?download=1'}><Icon name="download" />下载原文件</a>
        <button type="button" title="导出含贴图的 GLB" aria-label="导出含贴图的 GLB"
          disabled={Boolean(busy)} onClick={() => void exportGlb()}><Icon name="download" />导出 GLB</button>
      </div>
    </section>
    {error && <p className="error" role="alert">{error}</p>}
  </>;
}

export function ModelMeasurements({ scene, points, units, clear }: {
  scene: ModelScene; points: Vector3[]; units: 'm' | '模型单位'; clear(): void;
}) {
  const layer = useRef<SVGSVGElement>(null);
  const first = points[0], second = points[1];
  const distance = first && second ? first.distanceTo(second) : null;
  const text = distance === null ? (first ? '选择第二个测量点' : '点击选取测量点') :
    distance.toLocaleString(undefined, { maximumSignificantDigits: 5 }) + ' ' + units;
  useLayoutEffect(() => {
    const svg = layer.current!;
    function project() {
      const width = svg.clientWidth, height = svg.clientHeight;
      const screen = points.map(point => point.clone().project(scene.camera));
      svg.setAttribute('visibility', screen.some(point => point.z < -1 || point.z > 1) ? 'hidden' : 'visible');
      const [line, ...dots] = svg.children;
      screen.forEach((point, index) => {
        const x = (point.x + 1) * width / 2;
        const y = (1 - point.y) * height / 2;
        dots[index].setAttribute('cx', String(x));
        dots[index].setAttribute('cy', String(y));
        line.setAttribute('x' + (index + 1), String(x));
        line.setAttribute('y' + (index + 1), String(y));
      });
    }
    project();
    scene.controls.addEventListener('change', project);
    const resize = new ResizeObserver(project);
    resize.observe(svg);
    return () => { scene.controls.removeEventListener('change', project); resize.disconnect(); };
  }, [scene, points]);
  return <>
    <svg ref={layer} className="model-measure-lines" aria-hidden="true">
      <line visibility={second ? 'visible' : 'hidden'} />
      {points.map((_, index) => <circle key={index} r="4" />)}
    </svg>
    <div className="model-measure-result"><output>{text}</output>{first && <button className="plain-icon" type="button" onClick={clear}
      aria-label="清除测量" title="清除测量"><Icon name="close" /></button>}</div>
  </>;
}
