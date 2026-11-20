import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CSSProperties, PointerEvent, ReactNode } from 'react';
import { Spherical, Vector3 } from 'three';
import type { Texture } from 'three';
import type { Version } from '../shared/contracts.ts';
import { describeError } from './api.ts';
import { Icon } from './workspace-chrome.tsx';
import { breakdownTilt, defaultModelFov, loadModel, ModelScene, passes } from './model-scene.ts';
import type { MaterialSlot, ModelMesh, ModelPass, ModelProjection, Surface } from './model-scene.ts';

const passKeys = Object.keys(passes) as ModelPass[];
const views = {
  perspective: ['透视', [.7, .45, 1]], front: ['前', [0, 0, 1]], back: ['后', [0, 0, -1]],
  left: ['左', [-1, 0, 0]], right: ['右', [1, 0, 0]], top: ['上', [0, 1, .0001]], bottom: ['下', [0, -1, .0001]],
} as const;
const sections = [['meshes', '网格', 'box'],
  ['materials', '材质', 'layers'], ['lighting', '灯光', 'sun']] as const;
const defaultBreakdown: ModelPass[] = ['base', 'normal', 'roughness', 'wireframe'];
const backgrounds = [['#313641', '蓝灰'], ['#6a6c74', '中灰'], ['#f1f0ed', '浅灰'], ['#191b1e', '炭黑']] as const;
const hdriPresets = [
  ['studio_small_03', '摄影棚'],
  ['kloofendal_43d_clear_puresky', '晴朗天空'],
  ['venice_sunset', '威尼斯日落'],
] as const;
const mapSlots: [MaterialSlot, string][] = [
  ['map', '基础颜色'], ['normalMap', '法线'], ['roughnessMap', '粗糙度'], ['metalnessMap', '金属度'],
  ['emissiveMap', '自发光'], ['alphaMap', '透明度'], ['aoMap', '环境遮蔽'],
];

function Slider({ label, value, min = 0, max = 1, step = .01, change }: {
  label: string; value: number; min?: number; max?: number; step?: number; change(value: number): void;
}) {
  return <label className="model-slider"><span>{label}</span><output>{Number(value.toFixed(2))}</output>
    <input type="range" aria-label={label} min={min} max={max} step={step} value={value} onChange={event => change(+event.target.value)} />
  </label>;
}

function ModelCanvas({ version, ready, pick, children }: {
  version: Version; ready(scene?: ModelScene): void; pick?(x: number, y: number): void; children?: ReactNode;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const press = useRef<{ x: number; y: number }>(null);
  const [status, setStatus] = useState('');
  useEffect(() => {
    const request = new AbortController();
    let scene: ModelScene | undefined;
    void loadModel(version, request.signal).then(({ object, clips }) => {
      if (request.signal.aborted || !canvas.current) return;
      scene = new ModelScene(canvas.current, object, clips, !version.mime.includes('gltf'));
      ready(scene);
      setStatus('ready');
    }).catch(cause => { if (!request.signal.aborted) setStatus(describeError(cause)); });
    return () => { request.abort(); scene?.dispose(); ready(); };
  }, [version.id, version.fileUrl, version.mime, ready]);
  return <div className="model-canvas-area">
    <canvas ref={canvas} aria-label={`V${version.ordinal} 3D 模型`}
      onPointerDown={event => { press.current = event.button === 0 && event.isPrimary ? { x: event.clientX, y: event.clientY } : null; }}
      onPointerCancel={() => { press.current = null; }} onPointerUp={event => {
        const start = press.current;
        press.current = null;
        if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 5) pick?.(event.clientX, event.clientY);
      }} />
    {status !== 'ready' && <p className={status ? 'error model-status' : 'model-status'} role={status ? 'alert' : 'status'}>{status || '正在读取 3D 模型…'}</p>}
    {children}
  </div>;
}

function UvPreview({ mesh, texture, active }: { mesh: ModelMesh; texture?: Texture | null; active: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const channels = ['uv', 'uv1', 'uv2', 'uv3'].filter(name => mesh.geometry.hasAttribute(name));
  const [channel, setChannel] = useState(channels[0] ?? '');
  const [showTexture, setShowTexture] = useState(false);
  const textureMatches = Boolean(texture && texture.channel === (channel === 'uv' ? 0 : +channel.slice(2)));
  useEffect(() => {
    if (!active) return;
    const ctx = canvas.current?.getContext('2d');
    const uv = mesh.geometry.getAttribute(channel);
    if (!ctx || !uv) return;
    const size = 360, inset = 12;
    const tile = size - 2 * inset;
    const index = mesh.geometry.getIndex();
    const cardinality = index?.count ?? uv.count;
    const stride = Math.max(1, Math.ceil(cardinality / 300_000)) * 3;
    ctx.clearRect(0, 0, size, size);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      ctx.fillStyle = (x + y) % 2 ? '#263043' : '#202939';
      ctx.fillRect(inset + x * tile / 8, inset + y * tile / 8, tile / 8, tile / 8);
    }
    if (showTexture && textureMatches && texture) {
      const picture = texture.image;
      if (picture instanceof HTMLImageElement || picture instanceof HTMLCanvasElement || picture instanceof ImageBitmap) {
        ctx.save();
        if (!texture.flipY) { ctx.translate(0, size); ctx.scale(1, -1); }
        ctx.drawImage(picture, inset, inset, tile, tile);
        ctx.restore();
      }
    }
    ctx.strokeStyle = '#586a86';
    ctx.lineWidth = 1;
    ctx.strokeRect(inset, inset, tile, tile);
    let offset = 0;
    let frame = requestAnimationFrame(drawTriangles);
    function drawTriangles() {
      if (!ctx || !uv) return;
      const endOfFrame = Math.min(cardinality, offset + stride * 2_048);
      const deadline = performance.now() + 6;
      ctx.save();
      ctx.beginPath(); ctx.rect(inset, inset, tile, tile); ctx.clip();
      ctx.strokeStyle = showTexture ? '#e7f7ff' : '#8fbcff';
      ctx.lineWidth = .55;
      // A single path covering a dense UV map can block Canvas2D tessellation for seconds.
      do {
        const endOfBatch = Math.min(endOfFrame, offset + stride * 128);
        ctx.beginPath();
        for (; offset + 2 < cardinality && offset < endOfBatch; offset += stride) {
          for (let vertex = 0; vertex < 3; vertex++) {
            const coordinate = index?.getX(offset + vertex) ?? offset + vertex;
            const x = inset + uv.getX(coordinate) * tile;
            const y = size - inset - uv.getY(coordinate) * tile;
            if (vertex === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.closePath();
        }
        ctx.stroke();
      } while (offset + 2 < cardinality && offset < endOfFrame && performance.now() < deadline);
      ctx.restore();
      if (offset + 2 < cardinality) frame = requestAnimationFrame(drawTriangles);
    }
    return () => cancelAnimationFrame(frame);
  }, [active, mesh, channel, showTexture, texture, textureMatches]);
  return <div className="model-uv">
    {channels.length ? <><div className="model-setting-heading"><strong>UV 展开</strong>
      <select aria-label="UV 通道" value={channel} onChange={event => setChannel(event.target.value)}>
        {channels.map(name => <option key={name} value={name}>UV {name === 'uv' ? 1 : +name.slice(2) + 1}</option>)}
      </select></div>
      <canvas ref={canvas} width="360" height="360" aria-label="UV 展开图" />
      {texture && <label className="model-check"><input type="checkbox" checked={showTexture && textureMatches} disabled={!textureMatches}
        onChange={event => setShowTexture(event.target.checked)} />叠加基础颜色贴图</label>}
    </> : <p className="muted">此网格没有 UV 通道。</p>}
  </div>;
}

function MeshControls({ scene, active, index, select, highlight, setHighlight }: {
  scene: ModelScene; active: boolean; index: number; select(index: number): void; highlight: boolean; setHighlight(value: boolean): void;
}) {
  const [hidden, setHidden] = useState(() => new Set(scene.meshes.flatMap((mesh, row) => mesh.visible ? [] : [row])));
  const [isolated, setIsolated] = useState(false);
  const [query, setQuery] = useState('');
  const selected = scene.meshes[index];
  useEffect(() => {
    scene.meshes.forEach((mesh, row) => { mesh.visible = isolated ? row === index : !hidden.has(row); });
    scene.requestRender();
  }, [scene, index, hidden, isolated]);
  useEffect(() => {
    if (active) document.querySelector('.model-object [aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active, index]);
  if (!selected) return <p className="empty-note">没有可查看的网格。</p>;
  const label = (mesh: ModelMesh, row: number) => mesh.name || `网格 ${row + 1}`;
  const vertices = selected.geometry.getAttribute('position').count;
  const triangles = Math.floor((selected.geometry.getIndex()?.count ?? vertices) / 3);
  const original = scene.original.get(selected);
  const material = Array.isArray(original) ? original[0] : original;
  const visibleRows = scene.meshes.map((mesh, row) => ({ mesh, row })).filter(({ mesh, row }) => label(mesh, row).toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    <div className="model-setting-heading"><strong>对象列表</strong><small>{scene.meshes.length} 个网格</small></div>
    <label className="model-lookup"><Icon name="search" /><input type="search" aria-label="查找网格" placeholder="查找网格" value={query} onChange={event => setQuery(event.target.value)} /></label>
    <div className="model-objects">{visibleRows.map(({ mesh, row }) => <div key={mesh.uuid} className="model-object">
      <button className="plain" aria-pressed={row === index} title={label(mesh, row)} onClick={() => select(row)}><Icon name="box" /><span className="truncate">{label(mesh, row)}</span></button>
      <label className="model-visibility" title={hidden.has(row) ? '显示网格' : '隐藏网格'}><input type="checkbox" aria-label={'显示 ' + label(mesh, row)}
        checked={isolated ? row === index : !hidden.has(row)} disabled={isolated} onChange={event => {
          const next = new Set(hidden);
          if (event.target.checked) next.delete(row); else next.add(row);
          setHidden(next);
        }} /><Icon name="eye" /></label>
    </div>)}{!visibleRows.length && <small className="model-no-matches">没有匹配的网格</small>}</div>
    <div className="model-inline-actions">
      <button className="plain" aria-pressed={isolated} onClick={() => setIsolated(!isolated)}><Icon name="eye" />{isolated ? '退出隔离' : '隔离所选'}</button>
      <button className="plain" onClick={() => scene.focusMesh(selected)}><Icon name="square" />聚焦</button>
    </div>
    <label className="model-check"><input type="checkbox" checked={highlight} onChange={event => setHighlight(event.target.checked)} />高亮选中网格</label>
    <dl className="model-mesh-stats"><div><dt>顶点</dt><dd>{vertices.toLocaleString()}</dd></div><div><dt>三角面</dt><dd>{triangles.toLocaleString()}</dd></div></dl>
    <UvPreview key={selected.uuid} mesh={selected} texture={(material as Surface | undefined)?.map} active={active} />
  </>;
}

function TextureBadge({ texture }: { texture?: Texture | null }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const image = texture?.image;
  useEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (!context) return;
    context.clearRect(0, 0, 32, 32);
    if (image instanceof HTMLImageElement || image instanceof HTMLCanvasElement || image instanceof ImageBitmap) {
      context.drawImage(image, 0, 0, 32, 32);
    }
  }, [image]);
  return <div className="model-texture-badge" aria-hidden="true">
    {texture ? <canvas ref={canvas} width="32" height="32" /> : <Icon name="image" />}
  </div>;
}

function MaterialControls({ scene, active, edited }: { scene: ModelScene; active: boolean; edited(): void }) {
  const [index, setIndex] = useState(0);
  const [, redraw] = useState(0);
  const [error, setError] = useState('');
  const [highlight, setHighlight] = useState(false);
  const [pending, setPending] = useState(false);
  const surface = scene.surfaces[index];
  useEffect(() => {
    scene.selectedSurface = active && highlight ? surface : undefined;
    scene.requestRender();
    return () => { scene.selectedSurface = undefined; scene.requestRender(); };
  }, [scene, surface, active, highlight]);
  if (!surface) return <p className="empty-note">模型没有材质。</p>;
  function change(update: (surface: Surface) => void) {
    update(surface);
    scene.invalidate(surface);
    redraw(value => value + 1);
    edited();
  }
  async function replace(slot: MaterialSlot, file?: File) {
    setError(''); setPending(true);
    try { await scene.materialTexture(surface, slot, file); redraw(value => value + 1); edited(); }
    catch (cause) { setError(describeError(cause)); }
    finally { setPending(false); }
  }
  async function loadDetail(file: File) {
    setError(''); setPending(true);
    try { await scene.detailNormal(surface, file); redraw(value => value + 1); edited(); }
    catch (cause) { setError(describeError(cause)); }
    finally { setPending(false); }
  }
  const detailStrength = scene.detailNormalStrength(surface);
  return <>
    <div className="model-setting-heading"><strong>材质属性</strong><small>{scene.surfaces.length} 个材质</small></div>
    <label className="field model-material-pick">材质<select value={index} onChange={event => setIndex(+event.target.value)}>
      {scene.surfaces.map((item, row) => <option key={item.uuid} value={row}>{item.name || `材质 ${row + 1}`}</option>)}
    </select></label>
    <label className="model-check"><input type="checkbox" checked={highlight} onChange={event => setHighlight(event.target.checked)} />高亮选中材质</label>
    {surface.color && <label className="model-color">基础颜色<input type="color" value={'#' + surface.color.getHexString()} onChange={event => change(material => { material.color.set(event.target.value); })} /></label>}
    {surface.emissive && <><label className="model-color">自发光颜色<input type="color" value={'#' + surface.emissive.getHexString()}
      onChange={event => change(material => { material.emissive.set(event.target.value); })} /></label>
      <Slider label="自发光强度" value={surface.emissiveIntensity} max={Math.max(5, surface.emissiveIntensity)} change={value => change(material => { material.emissiveIntensity = value; })} /></>}
    {surface.normalScale && <Slider label="法线强度" value={surface.normalScale.x} min={-2} max={3} change={value => change(material => { material.normalScale.setScalar(value); })} />}
    {surface.isMeshStandardMaterial && <><Slider label="粗糙度" value={surface.roughness} change={value => change(material => { material.roughness = value; })} />
      <Slider label="金属度" value={surface.metalness} change={value => change(material => { material.metalness = value; })} />
      {surface.aoMap && <Slider label="环境遮蔽强度" value={surface.aoMapIntensity} max={2} change={value => change(material => { material.aoMapIntensity = value; })} />}
    </>}
    <Slider label="不透明度" value={surface.opacity} change={value => change(material => {
      material.opacity = value; material.transparent ||= value < 1; material.needsUpdate = true;
    })} />
    {surface.isMeshStandardMaterial && <details className="disclosure model-maps">
      <summary>材质贴图 <small>{mapSlots.filter(([slot]) => surface[slot]).length} / {mapSlots.length}</small></summary>
      {mapSlots.map(([slot, label]) => {
        const texture = surface[slot];
        const image = texture?.image as { width?: number; height?: number } | undefined;
        return <div className="model-map" key={slot}>
        <TextureBadge texture={texture} />
        <span>{label}<small>{image?.width ? `${image.width} × ${image.height}` : '无贴图'}</small></span>
        <label className="button model-upload">替换<input type="file" aria-label={`替换${label}贴图`} accept="image/png,image/jpeg,image/webp"
          disabled={pending} onChange={event => { const file = event.target.files?.[0]; if (file) void replace(slot, file); event.target.value = ''; }} /></label>
        <button className="plain-icon" title="移除贴图" aria-label={`移除${label}贴图`} disabled={pending || !surface[slot]} onClick={() => void replace(slot)}><Icon name="close" /></button>
      </div>;
      })}
      <div className="model-map"><span>细节法线</span>
        <label className="button model-upload">替换<input type="file" aria-label="替换细节法线贴图" accept="image/png,image/jpeg,image/webp"
          disabled={pending} onChange={event => { const file = event.target.files?.[0]; if (file) void loadDetail(file); event.target.value = ''; }} /></label>
        <button className="plain-icon" aria-label="移除细节法线贴图" disabled={pending || detailStrength === undefined}
          onClick={() => { scene.clearDetailNormal(surface); redraw(value => value + 1); edited(); }}><Icon name="close" /></button>
      </div>
      {detailStrength !== undefined && <Slider label="细节法线强度" value={detailStrength} max={2} change={value => {
        try { scene.blendDetailNormal(surface, value); setError(''); redraw(previous => previous + 1); edited(); }
        catch (cause) { setError(describeError(cause)); }
      }} />}
    </details>}
    {error && <p className="error" role="alert">{error}</p>}
    <button type="button" disabled={pending} onClick={() => { scene.resetMaterial(surface); redraw(value => value + 1); edited(); }}><Icon name="refresh" />重置选中材质</button>
  </>;
}

function LightControls({ targets }: { targets: ModelScene[] }) {
  const [intensity, setIntensity] = useState(2.4);
  const [ambient, setAmbient] = useState(1.2);
  const [environment, setEnvironment] = useState(1);
  const [angle, setAngle] = useState(40);
  const [rotation, setRotation] = useState(0);
  const [background, setBackground] = useState(false);
  const [canvasColor, setCanvasColor] = useState<string>(backgrounds[0][0]);
  const [shadows, setShadows] = useState(false);
  const [hdr, setHdr] = useState<File | string>();
  const [error, setError] = useState('');
  const [environmentRevision, setEnvironmentRevision] = useState(0);
  useEffect(() => {
    for (const stage of targets) {
      stage.key.intensity = intensity; stage.setLightAngle(angle); stage.ambient.intensity = ambient;
      stage.scene.environmentIntensity = environment; stage.rotateEnvironment(rotation);
      stage.showEnvironment(background, canvasColor); stage.renderer.shadowMap.enabled = shadows;
      stage.requestRender();
    }
  }, [targets, intensity, angle, ambient, environment, rotation, background, canvasColor, shadows, environmentRevision]);
  useEffect(() => {
    let current = true;
    const source = typeof hdr === 'string' ? `/hdri/${hdr}.hdr` : hdr;
    void Promise.all(targets.map(stage => stage.setEnvironment(source))).then(() => {
      if (current) setEnvironmentRevision(revision => revision + 1);
    }).catch(cause => { if (current) setError(describeError(cause)); });
    return () => { current = false; };
  }, [targets, hdr]);
  function load(file?: File) {
    setError('');
    if (file && file.size > 32 * 1024 ** 2) {
      setError('HDRI 文件上限为 32 MiB。');
      return;
    }
    setHdr(file);
  }
  return <>
    <div className="model-setting-heading"><strong>场景灯光</strong></div>
    <label className="field">底色<select value={canvasColor} onChange={event => setCanvasColor(event.target.value)}>
      {backgrounds.map(([color, label]) => <option key={color} value={color}>{label}</option>)}
    </select></label>
    <Slider label="方向光强度" value={intensity} max={8} change={setIntensity} />
    <Slider label="方向光角度" value={angle} max={360} step={1} change={setAngle} />
    <Slider label="半球光强度" value={ambient} max={5} change={setAmbient} />
    <Slider label="环境光强度" value={environment} max={5} change={setEnvironment} />
    <Slider label="环境贴图旋转" value={rotation} max={360} step={1} change={setRotation} />
    <label className="model-check"><input type="checkbox" checked={shadows} onChange={event => setShadows(event.target.checked)} />实时阴影</label>
    <label className="model-check"><input type="checkbox" checked={background && !!hdr} onChange={event => {
      setBackground(event.target.checked);
      if (event.target.checked && !hdr) setHdr(hdriPresets[0][0]);
    }} />显示 HDRI 背景</label>
    <label className="field">HDRI 环境<select value={hdr instanceof File ? 'custom' : hdr ?? ''} onChange={event => {
      setError(''); setHdr(event.target.value || undefined);
    }}>
      <option value="">默认环境光</option>
      {hdriPresets.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      {hdr instanceof File && <option value="custom">{hdr.name}</option>}
    </select></label>
    <label className="button model-upload"><Icon name="import" />选择 HDRI<input type="file" accept=".hdr" aria-label="选择 HDRI" onChange={event => {
      const file = event.target.files?.[0];
      if (file) void load(file);
      event.target.value = '';
    }} /></label>
    {error && <p className="error" role="alert">{error}</p>}
  </>;
}

// A bevel gives each edge and corner its own visible, clickable surface.
const cubeHalf = 24;
const cubeInset = 19;
const cubeVertices: Vector3[] = [];
for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) {
  cubeVertices.push(new Vector3(x * cubeHalf, y * cubeInset, z * cubeInset),
    new Vector3(x * cubeInset, y * cubeHalf, z * cubeInset), new Vector3(x * cubeInset, y * cubeInset, z * cubeHalf));
}

function cubeFacet(x: number, y: number, z: number) {
  const names = [x < 0 ? 'left' : x > 0 ? 'right' : '', y < 0 ? 'bottom' : y > 0 ? 'top' : '',
    z < 0 ? 'back' : z > 0 ? 'front' : ''].filter(Boolean) as (Exclude<keyof typeof views, 'perspective'>)[];
  const kind = ['面', '边', '顶点'][names.length - 1];
  const direction = new Vector3(x, y, z).normalize();
  // SVG coordinates point down on Y. Order the polygon around its outward normal.
  const axis = new Vector3(x, -y, z);
  const vertices = cubeVertices.filter(point => point.dot(axis) === cubeHalf + (names.length - 1) * cubeInset);
  const normal = axis.normalize();
  const right = x || z ? new Vector3(normal.z, 0, -normal.x).normalize() : new Vector3(1, 0, 0);
  const down = normal.clone().cross(right);
  const center = vertices.reduce((sum, vertex) => sum.add(vertex), new Vector3()).divideScalar(vertices.length);
  const angle = (vertex: Vector3) => {
    const offset = vertex.clone().sub(center);
    return Math.atan2(offset.dot(down), offset.dot(right));
  };
  vertices.sort((a, b) => angle(a) - angle(b));
  const light = y * .15 - x * .09 + z * .06 + .5;
  return { id: names.join('-'), label: names.map(name => views[name][0]).join('') + kind,
    direction, vertices, normal, center, right, down, light, rank: names.length, face: names.length === 1 };
}

const cubeFacets: ReturnType<typeof cubeFacet>[] = [];
for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) for (const z of [-1, 0, 1]) {
  if (x || y || z) cubeFacets.push(cubeFacet(x, y, z));
}
cubeFacets.sort((a, b) => a.rank - b.rank);

// The compass lies on the model's XZ plane just below the cube (SVG Y points down).
const ringRadius = 39;
const ringHeight = 29;
function ringPoint(angle: number, radius: number, y = ringHeight) {
  return new Vector3(Math.sin(angle) * radius, y, -Math.cos(angle) * radius);
}
const ringSegments = Array.from({ length: 48 }, (_, i) => {
  const angle = Math.PI * i / 24;
  const next = Math.PI * (i + 1) / 24;
  const outer = ringPoint(angle, ringRadius);
  const end = ringPoint(next, ringRadius);
  return { surface: [outer, end, ringPoint(next, 34), ringPoint(angle, 34)].map(v => v.x + ',' + v.z).join(' '),
    normal: ringPoint((angle + next) / 2, 1, 0),
    rim: [outer, end, ringPoint(next, ringRadius, ringHeight + 2), ringPoint(angle, ringRadius, ringHeight + 2)] };
});
const bearings = ['N', 'E', 'S', 'W'].map((label, i) => ({ label, position: ringPoint(i * Math.PI / 2, 45) }));

function Orientation({ scene, stopRotation, resetCamera }: { scene: ModelScene; stopRotation(): void; resetCamera(): void }) {
  const cube = useRef<SVGSVGElement>(null);
  const compass = useRef<SVGSVGElement>(null);
  const suppressClick = useRef(false);
  const gesture = useRef<{ id: number; x: number; y: number; orbit: Spherical; dragged: boolean; ring: boolean; bearing: number } | null>(null);
  const { controls } = scene;
  useEffect(() => {
    let lastPitch: number, lastYaw: number;
    function align() {
      const pitch = controls.getPolarAngle() - Math.PI / 2;
      const yaw = controls.getAzimuthalAngle();
      if (pitch === lastPitch && yaw === lastYaw) return;
      lastPitch = pitch;
      lastYaw = yaw;
      // Project the bevels once per camera change. The SVG paths are also the hit areas.
      const horizontal = new Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
      const toward = new Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
      const vertical = toward.clone().cross(horizontal);
      const points = (vertices: Vector3[]) => vertices.map(v => v.dot(horizontal) + ',' + v.dot(vertical)).join(' ');
      cubeFacets.forEach((facet, index) => {
        const group = cube.current?.children[index];
        if (!group) return;
        const visible = facet.normal.dot(toward) > .001;
        group.setAttribute('display', visible ? 'inline' : 'none');
        if (!visible) return;
        const outline = points(facet.vertices);
        group.firstElementChild?.setAttribute('points', outline);
        group.querySelector('.model-facet-hit')?.setAttribute('points', outline);
        if (facet.face) {
          const matrix = [facet.right.dot(horizontal), facet.right.dot(vertical), facet.down.dot(horizontal),
            facet.down.dot(vertical), facet.center.dot(horizontal), facet.center.dot(vertical)];
          group.querySelector('text')?.setAttribute('transform', 'matrix(' + matrix.join(' ') + ')');
        }
      });
      if (compass.current) {
        const [rims, surface, labels] = compass.current.children;
        // All top segments share a plane. This same camera basis also flips the
        // compass over when the camera passes underneath the model.
        surface.setAttribute('transform', `matrix(${horizontal.x} ${vertical.x} ${horizontal.z} ${vertical.z} 0 ${ringHeight * vertical.y})`);
        ringSegments.forEach((segment, i) => {
          const visible = segment.normal.dot(toward) > 0;
          rims.children[i].setAttribute('display', visible ? 'inline' : 'none');
          if (visible) rims.children[i].setAttribute('points', points(segment.rim));
        });
        bearings.forEach(({ position }, i) => {
          const farSide = position.x * toward.x + position.z * toward.z < -1;
          labels.children[i].setAttribute('display', farSide && Math.abs(toward.y) < .12 ? 'none' : 'inline');
          labels.children[i].setAttribute('x', String(position.dot(horizontal)));
          labels.children[i].setAttribute('y', String(position.dot(vertical)));
        });
      }
    }
    align();
    controls.addEventListener('change', align);
    return () => controls.removeEventListener('change', align);
  }, [controls]);

  function aim(offset: Vector3) {
    scene.camera.position.copy(controls.target).add(offset);
    controls.update();
  }
  function ringBearing(x: number, y: number, orbit: Spherical) {
    const bounds = compass.current!.getBoundingClientRect();
    const dx = x - bounds.left - bounds.width / 2;
    const dy = y - bounds.top - bounds.height / 2 - ringHeight * Math.sin(orbit.phi);
    return Math.atan2(dy / Math.cos(orbit.phi), dx);
  }
  function pauseOrbit() {
    controls.autoRotate = false;
    stopRotation();
    // Flush any damping left by a canvas drag before taking over the camera.
    const damping = controls.enableDamping;
    controls.enableDamping = false;
    controls.update();
    controls.enableDamping = damping;
  }
  return <div className="model-orientation" role="group" aria-label="视角方块" aria-description="拖动旋转，点击面、边或顶点对齐视角"
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0) return;
      suppressClick.current = false;
      pauseOrbit();
      const orbit = new Spherical().setFromVector3(scene.camera.position.clone().sub(controls.target));
      const target = event.target as Element;
      const ring = !!compass.current?.contains(target);
      gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, dragged: false, orbit, ring,
        bearing: ring ? ringBearing(event.clientX, event.clientY, orbit) : 0 };
      (ring ? event.currentTarget : target).setPointerCapture(event.pointerId);
    }}
    onPointerMove={event => {
      const start = gesture.current;
      if (!start || start.id !== event.pointerId) return;
      const dx = event.clientX - start.x, dy = event.clientY - start.y;
      if (!start.dragged && Math.hypot(dx, dy) < 4) return;
      start.dragged = true;
      const orbit = start.orbit.clone();
      if (start.ring && Math.abs(Math.cos(orbit.phi)) > .15) {
        orbit.theta += ringBearing(event.clientX, event.clientY, orbit) - start.bearing;
      } else {
        orbit.theta -= dx * .012;
        if (!start.ring) orbit.phi = Math.max(0, Math.min(Math.PI, orbit.phi - dy * .012));
      }
      aim(new Vector3().setFromSpherical(orbit.makeSafe()));
    }}
    onPointerUp={event => {
      if (gesture.current?.id !== event.pointerId) return;
      suppressClick.current = gesture.current.dragged;
      gesture.current = null;
    }}
    onLostPointerCapture={() => { gesture.current = null; }}
    onPointerCancel={() => { gesture.current = null; }}>
    <button type="button" className="plain-icon model-orientation-home" aria-label="重置相机" title="重置相机"
      onPointerDown={event => event.stopPropagation()} onClick={resetCamera}><Icon name="home" /></button>
    <svg className="model-orientation-ring" ref={compass} viewBox="-50 -50 100 100" aria-hidden="true">
      <g className="model-compass-rim">{ringSegments.map((_, i) => <polygon key={i} />)}</g>
      <g className="model-compass-surface">{ringSegments.map((segment, i) => <polygon key={i} points={segment.surface} />)}</g>
      <g>{bearings.map(({ label }) => <text key={label} textAnchor="middle" dy=".32em">{label}</text>)}</g>
    </svg>
    <svg className="model-orientation-cube" ref={cube} viewBox="-40 -40 80 80">{cubeFacets.map(facet => {
      function snap() {
        pauseOrbit();
        aim(facet.direction.clone().multiplyScalar(scene.camera.position.distanceTo(controls.target)));
      }
      const corner = facet.rank === 3;
      return <g key={facet.id} role="button" tabIndex={0} data-face={facet.id} data-corner={corner || undefined} aria-label={facet.label + '视角'}
        style={{ '--facet-light': facet.light } as CSSProperties}
        onClick={event => { if (!event.detail || !suppressClick.current) snap(); }}
        onKeyDown={event => {
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); snap(); }
        }}>
        <polygon />{!corner && <title>{facet.label}</title>}
        {!facet.face && <polygon className="model-facet-hit" />}
        {facet.face && <text textAnchor="middle" dy=".32em">{facet.id}</text>}
        {corner && <text className="model-corner-label" aria-hidden="true" textAnchor="middle" y="68">{facet.label}</text>}
      </g>;
    })}</svg>
  </div>;
}

function ChannelStrips({ active }: { active: ModelPass[] }) {
  return <div className="model-passes" aria-hidden="true" style={{ '--model-slice-tilt': breakdownTilt + 'deg' } as CSSProperties}>{active.map((key, index) =>
    <div key={key} className="model-slice" style={{ left: index / active.length * 100 + '%' }}><span>{passes[key]}</span></div>)}</div>;
}

const topologyLabels = ['顶点', '边', '面', '三角面', 'UV'];
const topologyCache = new WeakMap<ModelMesh['geometry'], number[]>();

function topology(mesh: ModelMesh) {
  const { geometry } = mesh;
  const cached = topologyCache.get(geometry);
  if (cached) return cached;
  const vertices = geometry.getAttribute('position').count;
  const index = geometry.getIndex();
  const faces = Math.floor((index?.count ?? vertices) / 3);
  const edges = new Set<number>();
  if (index) {
    const add = (a: number, b: number) => edges.add(Math.min(a, b) * vertices + Math.max(a, b));
    for (let offset = 0; offset < faces * 3; offset += 3) {
      const a = index.getX(offset), b = index.getX(offset + 1), c = index.getX(offset + 2);
      add(a, b); add(b, c); add(c, a);
    }
  }
  const counts = [vertices, index ? edges.size : faces * 3, faces, faces, geometry.getAttribute('uv')?.count ?? 0];
  topologyCache.set(geometry, counts);
  return counts;
}

function TopologyStats({ scene, selected }: { scene: ModelScene; selected: number }) {
  const total = useMemo(() => {
    const sum = topologyLabels.map(() => 0);
    for (const mesh of scene.meshes) topology(mesh).forEach((count, index) => { sum[index] += count; });
    return sum;
  }, [scene]);
  const mesh = scene.meshes[selected];
  const counts = mesh ? topology(mesh) : [];
  return <table className="model-topology" aria-label="网格统计" title="按导入后的三角网格统计，UV 为第一套纹理坐标">
    <thead><tr><th scope="col">网格统计</th><th scope="col">总计</th><th scope="col">选中</th></tr></thead>
    <tbody>{topologyLabels.map((label, index) => <tr key={label}><th scope="row">{label}</th>
      <td>{total[index].toLocaleString()}</td><td>{(counts[index] ?? 0).toLocaleString()}</td></tr>)}</tbody>
  </table>;
}

function AnimationControls({ scene }: { scene: ModelScene }) {
  const [clip, setClip] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  useEffect(() => { scene.chooseClip(clip, setTime); setPlaying(false); }, [scene, clip]);
  function toggle() { scene.play(!playing); setPlaying(!playing); }
  return <div className="model-animation">
    <select aria-label="动画片段" value={clip} onChange={event => setClip(+event.target.value)}>
      {scene.clips.map((item, index) => <option key={item.uuid} value={index}>{item.name || `动画 ${index + 1}`}</option>)}</select>
    <button className="plain-icon" aria-label={playing ? '暂停动画' : '播放动画'} onClick={toggle}><Icon name={playing ? 'pause' : 'play'} /></button>
    <input type="range" aria-label="动画进度" min={0} max={scene.clips[clip]?.duration ?? 0} step=".01" value={time} onChange={event => scene.seek(+event.target.value)} />
    <output>{time.toFixed(2)} s</output>
  </div>;
}

export default function ModelPreview({ version, comparing, versions, inspector, toolsVisible, showTools, onCompare, onExit, onPictures, save }: {
  version: Version; comparing: Version | null; versions: Version[]; onCompare(version: Version): void; onExit(): void;
  inspector: HTMLElement | null; toolsVisible: boolean; showTools(): void;
  onPictures?(version: Version, views: string[]): void;
  save?(data: Blob, filename: string): Promise<void>;
}) {
  const [main, setMain] = useState<ModelScene>();
  const [other, setOther] = useState<ModelScene>();
  const [section, setSection] = useState<(typeof sections)[number][0]>('meshes');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [projection, setProjection] = useState<ModelProjection>('perspective');
  const [fov, setFov] = useState(defaultModelFov);
  const [showStats, setShowStats] = useState(false);
  const settingsPanel = useRef<HTMLDivElement>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const [pass, setPass] = useState<ModelPass>('shaded');
  const [isBreakdown, setBreakdown] = useState(false);
  const [breakdownPasses, setBreakdownPasses] = useState(defaultBreakdown);
  const [meshIndex, setMeshIndex] = useState(0);
  const [highlightSelection, setHighlightSelection] = useState(true);
  const [grid, setGrid] = useState(true);
  const [rotating, setRotating] = useState(false);
  const [reflections, setReflections] = useState(false);
  const [synchronized, setSynchronized] = useState(true);
  const [comparisonMode, setComparisonMode] = useState<'split' | 'overlay' | 'wipe'>('split');
  const [comparisonLevel, setComparisonLevel] = useState(50);
  const [error, setError] = useState('');
  const [edited, setEdited] = useState(false);
  const [saving, setSaving] = useState(false);
  const readyMain = useCallback((scene?: ModelScene) => setMain(scene), []);
  const readyOther = useCallback((scene?: ModelScene) => setOther(scene), []);
  const sentPictures = useRef(new Set<string>());
  const activePasses = isBreakdown ? breakdownPasses : [];
  const targets = useMemo(() => [main, other].filter((scene): scene is ModelScene => Boolean(scene)), [main, other]);

  useEffect(() => {
    if (!settingsOpen) return;
    settingsPanel.current?.querySelector('select')?.focus({ preventScroll: true });
    function dismiss(event: globalThis.PointerEvent) {
      const target = event.target as Node;
      if (!settingsPanel.current?.contains(target) && !settingsButton.current?.contains(target)) setSettingsOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setSettingsOpen(false);
      settingsButton.current?.focus();
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', escape, true);
    };
  }, [settingsOpen]);

  useEffect(() => {
    const sources = [{ version, scene: main }, { version: comparing, scene: other }];
    if (!onPictures) return;
    for (const source of sources) {
      if (!source.scene || !source.version || source.version.thumbnailUrl || sentPictures.current.has(source.version.id)) continue;
      const views = source.scene.catalogPictures();
      sentPictures.current.add(source.version.id);
      onPictures(source.version, views);
    }
  }, [version, comparing, main, other, onPictures]);

  useEffect(() => {
    for (const stage of [main, other]) {
      if (!stage) continue;
      stage.pass = pass;
      stage.setBreakdown(isBreakdown ? breakdownPasses : []);
      stage.grid.visible = grid;
      stage.controls.autoRotate = rotating && (!synchronized || stage === main);
      stage.requestRender();
    }
  }, [main, other, pass, isBreakdown, breakdownPasses, grid, rotating, synchronized]);

  useEffect(() => {
    for (const stage of targets) stage.setCameraSettings(projection, fov);
  }, [targets, projection, fov]);

  useEffect(() => {
    for (const stage of targets) void stage.reflections(reflections && projection === 'perspective').catch(cause => {
      setError(describeError(cause)); setReflections(false);
    });
  }, [targets, reflections, projection]);

  useEffect(() => {
    if (!main || !other || !synchronized) return;
    other.setPose(main.pose());
    main.onPose(pose => other.setPose(pose));
    other.onPose(pose => main.setPose(pose));
    return () => { main.onPose(); other.onPose(); };
  }, [main, other, synchronized]);

  function camera(view: keyof typeof views) { for (const stage of targets) stage.resetCamera(new Vector3(...views[view][1])); }
  function selectMesh(index: number) {
    setMeshIndex(index);
    if (highlightSelection) main?.highlightMesh(main.meshes[index]);
  }
  function pick(x: number, y: number) {
    if (!toolsVisible || section !== 'meshes' || !main) return;
    const mesh = main.pick(x, y);
    if (mesh) selectMesh(main.meshes.indexOf(mesh));
  }
  function moveWipe(event: PointerEvent<HTMLDivElement>) {
    const bounds = event.currentTarget.parentElement!.getBoundingClientRect();
    if (bounds.width) setComparisonLevel(Math.min(100, Math.max(0, Math.round((event.clientX - bounds.left) / bounds.width * 100))));
  }
  async function snapshot() {
    if (!main) return;
    setError('');
    try {
      const blob = await main.capture();
      if (!blob) throw new Error('无法生成截图。');
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url; link.download = version.filename.replace(/\.[^.]+$/, '') + '-预览.png';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) { setError(describeError(cause)); }
  }

  async function saveMaterialVersion() {
    if (!main || !save || saving) return;
    setSaving(true); setError('');
    try { await save(await main.exportModel(), version.filename.replace(/\.[^.]+$/, '') + '.glb'); }
    catch (cause) { setError(describeError(cause)); }
    finally { setSaving(false); }
  }

  return <div className="model-preview">
    {error && <p className="error model-inline-error" role="alert">{error}</p>}
    <div className="model-body">
      <div className={comparing ? 'model-views model-compare' : 'model-views'} data-compare={comparing ? comparisonMode : undefined}
        style={{ '--compare-level': comparisonLevel + '%' } as CSSProperties}>
        <div className="model-pane">
          <ModelCanvas key={version.id} version={version} ready={readyMain} pick={pick}>
            {comparing && <span className="model-version">V{version.ordinal}</span>}
            {activePasses.length > 1 && <ChannelStrips active={activePasses} />}
            {main && showStats && <TopologyStats scene={main} selected={meshIndex} />}
          </ModelCanvas>
          {main && main.clips.length > 0 && <AnimationControls key={version.id} scene={main} />}
        </div>
        {comparing && <div className="model-pane">
          <ModelCanvas key={comparing.id} version={comparing} ready={readyOther}>
            <span className="model-version">V{comparing.ordinal}</span>
            {activePasses.length > 1 && <ChannelStrips active={activePasses} />}
          </ModelCanvas>
          {other && other.clips.length > 0 && <AnimationControls key={comparing.id} scene={other} />}
        </div>}
        {comparing && comparisonMode === 'wipe' && <div className="model-wipe" aria-hidden="true" onPointerDown={event => {
          event.currentTarget.setPointerCapture(event.pointerId); moveWipe(event);
        }} onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) moveWipe(event); }}><Icon name="split" /></div>}
      </div>
      <div className="model-viewport-actions" role="group" aria-label="视口工具">
        <button ref={settingsButton} className="plain-icon" disabled={!main} aria-label="视图设置" title="视图设置"
          aria-expanded={settingsOpen} onClick={() => setSettingsOpen(open => !open)}><Icon name="settings" /></button>
        <button className="plain-icon" disabled={!main} aria-label="截图" title="截图" onClick={() => void snapshot()}><Icon name="camera" /></button>
        <button className="plain-icon" disabled={!main} aria-label="材质通道斜切" title="材质通道斜切" aria-pressed={isBreakdown}
          onClick={() => setBreakdown(active => !active)}><Icon name="channelStrips" /></button>
      </div>
      {main && <Orientation scene={main} stopRotation={() => setRotating(false)} resetCamera={() => camera('perspective')} />}
        {settingsOpen && <div ref={settingsPanel} className="model-settings model-viewport-settings" role="region" aria-label="视图设置">
          <div className="model-setting-heading"><strong>视图设置</strong></div>
          <label className="field">相机投影<select value={projection} onChange={event => setProjection(event.target.value as ModelProjection)}>
            <option value="perspective">透视</option><option value="orthographic">正交</option>
          </select></label>
          {projection === 'perspective' && <Slider label="相机 FOV（°）" min={15} max={100} step={1} value={fov} change={setFov} />}
          <label className="field">相机视角<select defaultValue="" onChange={event => {
            camera(event.target.value as keyof typeof views); event.target.value = '';
          }}><option value="" disabled>切换视角</option>{Object.entries(views).map(([key, [label]]) =>
            <option key={key} value={key}>{label}</option>)}</select></label>
          <label className="model-check"><input type="checkbox" checked={grid} onChange={event => setGrid(event.target.checked)} />地面网格</label>
          <label className="model-check"><input type="checkbox" checked={rotating} onChange={event => setRotating(event.target.checked)} />自动旋转</label>
          <label className="model-check"><input type="checkbox" checked={showStats} onChange={event => setShowStats(event.target.checked)} />显示网格统计</label>
          <label className="field">显示通道<select aria-label="显示通道" value={pass} onChange={event => setPass(event.target.value as ModelPass)}>
            {passKeys.map(key => <option key={key} value={key}>{passes[key]}</option>)}</select></label>
          <div className="model-setting-heading"><strong>斜切通道</strong></div>
          <div className="model-pass-picker" aria-label="斜切通道">{passKeys.map(key => <label className="model-check" key={key}>
            <input type="checkbox" aria-label={passes[key]} checked={breakdownPasses.includes(key)}
              disabled={breakdownPasses.includes(key) ? breakdownPasses.length <= 2 : breakdownPasses.length >= 5}
              onChange={event => setBreakdownPasses(event.target.checked ? [...breakdownPasses, key] : breakdownPasses.filter(item => item !== key))} />
            {passes[key]}{breakdownPasses.includes(key) && <small aria-hidden="true">{breakdownPasses.indexOf(key) + 1}</small>}</label>)}</div>
          <label className="model-check"><input type="checkbox" checked={reflections && projection === 'perspective'}
            disabled={isBreakdown || pass !== 'shaded' || projection === 'orthographic'}
            onChange={event => setReflections(event.target.checked)} />屏幕空间反射</label>
          {versions.length > 1 && <div className="model-compare-controls">
            <label className="field">版本对比
              <select aria-label="对比版本" value={comparing?.id ?? ''} onChange={event => {
                const next = versions.find(item => item.id === event.target.value);
                if (next) onCompare(next); else onExit();
              }}><option value="">关闭对比</option>{versions.filter(item => item.id !== version.id).map(item =>
                  <option key={item.id} value={item.id}>V{item.ordinal}</option>)}</select>
            </label>
            {comparing && <>
              <select aria-label="版本对比方式" value={comparisonMode} onChange={event => {
                const mode = event.target.value as typeof comparisonMode;
                setComparisonMode(mode);
                if (mode !== 'split') setSynchronized(true);
              }}><option value="split">并排</option><option value="overlay">叠加</option><option value="wipe">擦拭</option></select>
              <button className="plain" disabled={comparisonMode !== 'split'} aria-pressed={synchronized}
                onClick={() => setSynchronized(!synchronized)}>同步视角</button>
              {comparisonMode !== 'split' && <Slider label={comparisonMode === 'overlay' ? '叠加透明度' : '擦拭分界线'}
                min={0} max={100} step={1} value={comparisonLevel} change={setComparisonLevel} />}
            </>}
          </div>}
          {!toolsVisible && <button className="plain" onClick={() => { setSettingsOpen(false); showTools(); }}><Icon name="layers" />模型面板</button>}
        </div>}
    </div>
    {main && inspector && createPortal(<div className="model-controls" aria-label="3D 查看器设置">
        <div className="model-tabs" aria-label="3D 查看器面板">{sections.map(([key, label, icon]) => <button className="plain" key={key}
          aria-pressed={section === key} onClick={() => setSection(key)}><Icon name={icon} />{label}</button>)}</div>
        <div className="model-settings" hidden={section !== 'meshes'}><MeshControls key={version.id} scene={main} index={meshIndex} select={selectMesh}
          highlight={highlightSelection} setHighlight={value => { setHighlightSelection(value); if (!value) main.highlightMesh(); }}
          active={section === 'meshes' && toolsVisible} /></div>
        <div className="model-settings" hidden={section !== 'materials'}><MaterialControls key={version.id} scene={main}
          active={section === 'materials' && toolsVisible} edited={() => setEdited(true)} />
          {save && edited && <button className="primary" disabled={saving} onClick={() => void saveMaterialVersion()}>保存材质为新版本</button>}
        </div>
        <div className="model-settings" hidden={section !== 'lighting'}><LightControls key={version.id} targets={targets} /></div>
    </div>, inspector)}
  </div>;
}
