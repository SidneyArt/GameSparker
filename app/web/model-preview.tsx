import { uiText } from './language.ts';
import { AnnotationButton, VisualNoteList, captureLayers, viewCanvas, type AnnotationActions } from './visual-annotation.tsx';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CSSProperties, PointerEvent, ReactNode } from 'react';
import { Vector3 } from 'three';
import type { Texture } from 'three';
import type { VisualNote } from '../shared/visual-annotations.ts';
import type { Version } from '../shared/contracts.ts';
import { describeError } from './api.ts';
import { readBrowserPreference, writeBrowserPreference } from './browser-preferences.ts';
import { Icon } from './workspace-chrome.tsx';
import { ModelPassPicker } from './model-pass-picker.tsx';
import { ModelOrientation } from './model-orientation.tsx';
import { downloadModelFile, ModelInspectionTools, ModelMeasurements } from './model-inspection-tools.tsx';
import { breakdownTilt, channelBoundary, defaultModelFov, defaultModelNavigation, loadModel, modelBackgrounds, ModelScene, passes } from './model-scene.ts';
import type { MaterialSlot, MeasurementSnap, ModelMesh, ModelNavigation, ModelPass, ModelProjection, Surface } from './model-scene.ts';
import { desktop, unlimitedDesktopAssets } from './desktop.ts';
import type { Theme } from './desktop.ts';

const passKeys = Object.keys(passes) as ModelPass[];
const views = {
  perspective: ['透视', [.7, .45, 1]], front: ['前', [0, 0, 1]], back: ['后', [0, 0, -1]],
  left: ['左', [-1, 0, 0]], right: ['右', [1, 0, 0]], top: ['上', [0, 1, .0001]], bottom: ['下', [0, -1, .0001]],
} as const;
const sections = [['meshes', '网格', 'box'],
  ['materials', '材质', 'layers'], ['lighting', '灯光', 'sun'], ['tools', '工具', 'ruler']] as const;
const defaultBreakdown: ModelPass[] = ['base', 'normal', 'metalness', 'roughness', 'wireframe'];
type Measurement = {
  points: ReadonlyMap<number, Vector3>;
  segments: (readonly [number, number])[];
  nextId: number;
  tail?: number;
};
const emptyMeasurement = (): Measurement => ({ points: new Map(), segments: [], nextId: 0 });
const backgrounds = [['theme', '跟随主题'], ['#313641', '蓝灰'], ['#6a6c74', '中灰'], ['#f1f0ed', '浅灰'], ['#191b1e', '炭黑']] as const;
const hdriPresets = [
  ['studio_small_03', '摄影棚'],
  ['kloofendal_43d_clear_puresky', '晴朗天空'],
  ['venice_sunset', '威尼斯日落'],
] as const;
const mapSlots: [MaterialSlot, string][] = [
  ['map', '基础颜色'], ['normalMap', '法线'], ['roughnessMap', '粗糙度'], ['metalnessMap', '金属度'],
  ['emissiveMap', '自发光'], ['alphaMap', '透明度'], ['aoMap', '环境遮蔽'],
  ['specularIntensityMap', '镜面反射强度'], ['specularColorMap', '镜面反射颜色'],
  ['clearcoatMap', '清漆'], ['clearcoatRoughnessMap', '清漆粗糙度'], ['clearcoatNormalMap', '清漆法线'],
  ['transmissionMap', '透射'], ['thicknessMap', '厚度'], ['sheenColorMap', '织物光泽颜色'], ['sheenRoughnessMap', '织物光泽粗糙度'],
  ['anisotropyMap', '各向异性'], ['iridescenceMap', '虹彩'],
];
const modelNavigationKey = 'gamesparker:model-navigation';
function loadNavigation(): ModelNavigation {
  try {
    const stored = JSON.parse(readBrowserPreference(modelNavigationKey) ?? '{}');
    const number = (value: unknown) => typeof value === 'number' && value >= .1 && value <= 3 ? value : 1;
    return { pan: number(stored.pan), rotate: number(stored.rotate), zoom: number(stored.zoom),
      panButton: stored.panButton === 'middle' ? 'middle' : 'right', rightButton: stored.rightButton !== false, doubleClick: stored.doubleClick !== false };
  } catch { return defaultModelNavigation; }
}

function Slider({ label, name = label, value, min = 0, max = 1, step = .01, change }: {
  label: string; name?: string; value: number; min?: number; max?: number; step?: number; change(value: number): void;
}) {
  return <label className="model-slider"><span>{uiText(label)}</span><output>{Number(value.toFixed(2))}</output>
    <input type="range" aria-label={uiText(name)} min={min} max={max} step={step} value={value} onChange={event => change(+event.target.value)} />
  </label>;
}

function ModelCanvas({ version, versioned = true, theme, ready, pick, center, measuring, focusable, children }: {
  version: Version; versioned?: boolean; theme: Theme; ready(scene?: ModelScene): void; pick?(x: number, y: number): void;
  center?(x: number, y: number): void; measuring?: boolean; focusable?: boolean; children?: ReactNode;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const currentTheme = useRef(theme);
  useEffect(() => { currentTheme.current = theme; }, [theme]);
  const press = useRef<{ x: number; y: number }>(null);
  const [status, setStatus] = useState('');
  const [visiblePasses, setVisiblePasses] = useState<ModelPass[]>([]);
  useEffect(() => {
    const request = new AbortController();
    let scene: ModelScene | undefined;
    void loadModel(version, request.signal).then(model => {
      if (request.signal.aborted || !canvas.current) return;
      scene = new ModelScene(canvas.current, model, currentTheme.current);
      scene.onBreakdownChange = setVisiblePasses;
      ready(scene);
      setStatus('ready');
    }).catch(cause => { if (!request.signal.aborted) setStatus(describeError(cause)); });
    return () => { request.abort(); scene?.dispose(); ready(); };
  }, [version.id, version.fileUrl, version.mime, ready]);
  return <div className="model-canvas-area">
    <canvas ref={canvas} aria-label={versioned ? uiText("V{0} 3D 模型", version.ordinal) : version.filename + uiText(" 3D 模型")} data-measuring={measuring || undefined}
      tabIndex={focusable ? 0 : undefined}
      onDoubleClick={event => center?.(event.clientX, event.clientY)}
      onPointerDown={event => { press.current = event.button === 0 && event.isPrimary ? { x: event.clientX, y: event.clientY } : null; }}
      onPointerCancel={() => { press.current = null; }} onPointerUp={event => {
        const start = press.current;
        press.current = null;
        if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 5) pick?.(event.clientX, event.clientY);
      }} />
    {status !== 'ready' && <p className={status ? 'error model-status' : 'model-status'} role={status ? 'alert' : 'status'}>{status || uiText("正在读取 3D 模型…")}</p>}
    {visiblePasses.length > 1 && <ChannelStrips active={visiblePasses} />}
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
    {channels.length ? <><div className="model-setting-heading"><strong>{uiText("UV 展开")}</strong>
      <select aria-label={uiText("UV 通道")} value={channel} onChange={event => setChannel(event.target.value)}>
        {channels.map(name => <option key={name} value={name}>UV {name === 'uv' ? 1 : +name.slice(2) + 1}</option>)}
      </select></div>
      <canvas ref={canvas} width="360" height="360" aria-label={uiText("UV 展开图")} />
      {texture && <label className="model-check"><input type="checkbox" checked={showTexture && textureMatches} disabled={!textureMatches}
        onChange={event => setShowTexture(event.target.checked)} />{uiText("叠加基础颜色贴图")}</label>}
    </> : <p className="muted">{uiText("此网格没有 UV 通道。")}</p>}
  </div>;
}

function MeshControls({ scene, active, index, select, highlight, setHighlight, showMaterial, rotateModel }: {
  scene: ModelScene; active: boolean; index: number; select(index: number): void; highlight: boolean; setHighlight(value: boolean): void;
  showMaterial(index: number): void; rotateModel(axis?: 'x' | 'y' | 'z'): void;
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
  if (!selected) return <p className="empty-note">{uiText("没有可查看的网格。")}</p>;
  const label = (mesh: ModelMesh, row: number) => mesh.name || uiText('网格 {0}', row + 1);
  const vertices = selected.geometry.getAttribute('position').count;
  const triangles = Math.floor((selected.geometry.getIndex()?.count ?? vertices) / 3);
  const original = scene.original.get(selected);
  const materials = Array.isArray(original) ? [...new Set(original)] : original ? [original] : [];
  const material = materials[0];
  const visibleRows = scene.meshes.map((mesh, row) => ({ mesh, row })).filter(({ mesh, row }) => label(mesh, row).toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    <div className="model-setting-heading"><strong>{uiText("对象列表")}</strong><small>{scene.meshes.length}{" " + uiText("个网格")}</small></div>
    <label className="model-lookup"><Icon name="search" /><input type="search" aria-label={uiText("查找网格")} placeholder={uiText("查找网格")} value={query} onChange={event => setQuery(event.target.value)} /></label>
    <div className="model-objects">{visibleRows.map(({ mesh, row }) => <div key={mesh.uuid} className="model-object">
      <button className="plain" aria-pressed={row === index} title={label(mesh, row)} onClick={() => select(row)}><Icon name="box" /><span className="truncate">{label(mesh, row)}</span></button>
      <label className="model-visibility" title={hidden.has(row) ? uiText("显示网格") : uiText("隐藏网格")}><input type="checkbox" aria-label={uiText("显示 ") + label(mesh, row)}
        checked={isolated ? row === index : !hidden.has(row)} disabled={isolated} onChange={event => {
          const next = new Set(hidden);
          if (event.target.checked) next.delete(row); else next.add(row);
          setHidden(next);
        }} /><Icon name="eye" /></label>
    </div>)}{!visibleRows.length && <small className="model-no-matches">{uiText("没有匹配的网格")}</small>}</div>
    <div className="model-inline-actions">
      <button className="plain" aria-pressed={isolated} onClick={() => setIsolated(!isolated)}><Icon name="eye" />{isolated ? uiText("退出隔离") : uiText("隔离所选")}</button>
      <button className="plain" onClick={() => scene.focusMesh(selected)}><Icon name="square" />{uiText("聚焦")}</button>
    </div>
    <label className="model-check"><input type="checkbox" checked={highlight} onChange={event => setHighlight(event.target.checked)} />{uiText("高亮选中网格")}</label>
    <details className="disclosure model-maps">
      <summary>{uiText("模型朝向")}</summary>
      <div className="model-inline-actions">
        {(['x', 'y', 'z'] as const).map(axis => <button className="plain" type="button" key={axis}
          aria-label={uiText("绕 {0} 轴旋转 90 度", axis.toUpperCase())} onClick={() => rotateModel(axis)}>{axis.toUpperCase()} +90°</button>)}
        <button type="button" className="plain" onClick={() => rotateModel()}>{uiText("复位")}</button>
      </div>
    </details>
    <dl className="model-mesh-stats"><div><dt>{uiText("顶点")}</dt><dd>{vertices.toLocaleString()}</dd></div><div><dt>{uiText("三角面")}</dt><dd>{triangles.toLocaleString()}</dd></div></dl>
    {materials.length > 0 && <div className="model-mesh-materials">
      {materials.map(item => {
        const surface = scene.surfaces.indexOf(item as Surface);
        return <button className="plain" key={item.uuid} type="button" onClick={() => showMaterial(surface)} title={uiText("查看网格材质")}>
          <Icon name="layers" /><span className="truncate">{item.name || uiText("材质 {0}", surface + 1)}</span>
        </button>;
      })}
    </div>}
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

const materialPresets = [
  ['哑光', { roughness: .85, metalness: 0, clearcoat: 0, transmission: 0 }],
  ['抛光金属', { roughness: .2, metalness: 1, clearcoat: 0, transmission: 0 }],
  ['清漆', { roughness: .35, metalness: 0, clearcoat: 1, clearcoatRoughness: .15, transmission: 0 }],
  ['玻璃', { roughness: .05, metalness: 0, clearcoat: 0, transmission: 1, ior: 1.5 }],
] as const;
const physicalSliders = [
  ['镜面反射强度', 'specularIntensity', 0, 1], ['折射率', 'ior', 1, 2.333],
  ['清漆', 'clearcoat', 0, 1], ['清漆粗糙度', 'clearcoatRoughness', 0, 1],
  ['透射', 'transmission', 0, 1], ['透射厚度', 'thickness', 0, 5],
  ['织物光泽', 'sheen', 0, 1], ['织物光泽粗糙度', 'sheenRoughness', 0, 1],
  ['各向异性', 'anisotropy', 0, 1], ['各向异性旋转', 'anisotropyRotation', 0, 2 * Math.PI],
  ['虹彩', 'iridescence', 0, 1],
] as const;

function MaterialControls({ scene, theme, index, select, active, edited }: {
  scene: ModelScene; theme: Theme; index: number; select(index: number): void; active: boolean; edited(): void;
}) {
  const [revision, redraw] = useState(0);
  const [error, setError] = useState('');
  const [highlight, setHighlight] = useState(false);
  const [pending, setPending] = useState(false);
  const surface = scene.surfaces[index];
  const sample = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    scene.selectedSurface = active && highlight ? surface : undefined;
    scene.requestRender();
    return () => { scene.selectedSurface = undefined; scene.requestRender(); };
  }, [scene, surface, active, highlight]);
  useEffect(() => {
    if (!active || !surface || !sample.current) return;
    const frame = requestAnimationFrame(() => { if (sample.current) scene.drawMaterial(surface, sample.current); });
    return () => cancelAnimationFrame(frame);
  }, [scene, surface, active, revision, theme]);
  if (!surface) return <p className="empty-note">{uiText("模型没有材质。")}</p>;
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
    <div className="model-setting-heading"><strong>{uiText("材质属性")}</strong><small>{scene.surfaces.length}{" " + uiText("个材质")}</small></div>
    <div className="model-material-picker">
      <canvas className="model-material-sample" ref={sample} width="144" height="144" aria-label={uiText("材质球预览")} />
      <div>
        <label className="field">{uiText("材质")}<select value={index} onChange={event => select(+event.target.value)}>
          {scene.surfaces.map((item, row) => <option key={item.uuid} value={row}>{item.name || uiText("材质 {0}", row + 1)}</option>)}
        </select></label>
        {surface.isMeshPhysicalMaterial && <label className="field">{uiText("预设")}<select aria-label={uiText("材质预设")} value="" onChange={event => {
          const preset = materialPresets[+event.target.value];
          change(material => { Object.assign(material, preset[1]); });
        }}><option value="" disabled>{uiText("选择预设")}</option>{materialPresets.map(([name], row) => <option key={name} value={row}>{uiText(name)}</option>)}</select></label>}
      </div>
    </div>
    <label className="model-check"><input type="checkbox" checked={highlight} onChange={event => setHighlight(event.target.checked)} />{uiText("高亮选中材质")}</label>
    {surface.color && <label className="model-color">{uiText("基础颜色")}<input type="color" value={'#' + surface.color.getHexString()} onChange={event => change(material => { material.color.set(event.target.value); })} /></label>}
    {surface.emissive && <><label className="model-color">{uiText("自发光颜色")}<input type="color" value={'#' + surface.emissive.getHexString()}
      onChange={event => change(material => { material.emissive.set(event.target.value); })} /></label>
      <Slider label={uiText("自发光强度")} value={surface.emissiveIntensity} max={Math.max(5, surface.emissiveIntensity)} change={value => change(material => { material.emissiveIntensity = value; })} /></>}
    {surface.normalScale && <>
      <Slider label={uiText("法线强度")} value={Math.abs(surface.normalScale.x)} max={Math.max(3, Math.abs(surface.normalScale.x))}
        change={value => change(material => { material.normalScale.set(material.normalScale.x < 0 ? -value : value, material.normalScale.y < 0 ? -value : value); })} />
      {surface.normalMap && <label className="model-check"><input type="checkbox" checked={surface.normalScale.y < 0}
        onChange={event => change(material => { material.normalScale.y = Math.abs(material.normalScale.y) * (event.target.checked ? -1 : 1); })} />{uiText("翻转法线 Y")}</label>}
    </>}
    {surface.isMeshStandardMaterial && <><Slider label={uiText("粗糙度")} value={surface.roughness} change={value => change(material => { material.roughness = value; })} />
      <Slider label={uiText("金属度")} value={surface.metalness} change={value => change(material => { material.metalness = value; })} />
      {surface.aoMap && <Slider label={uiText("环境遮蔽强度")} value={surface.aoMapIntensity} max={2} change={value => change(material => { material.aoMapIntensity = value; })} />}
    </>}
    <Slider label={uiText("不透明度")} value={surface.opacity} change={value => change(material => {
      material.opacity = value; material.transparent ||= value < 1; material.needsUpdate = true;
    })} />
    <label className="field">{uiText("透明模式")}<select value={surface.transparent ? 'blend' : surface.alphaTest ? 'mask' : 'opaque'} onChange={event => {
      const mode = event.target.value;
      change(material => { material.transparent = mode === 'blend'; material.alphaTest = mode === 'mask' ? .5 : 0; material.needsUpdate = true; });
    }}><option value="opaque">{uiText("不透明")}</option><option value="mask">{uiText("裁切")}</option><option value="blend">{uiText("混合")}</option></select></label>
    {!surface.transparent && surface.alphaTest > 0 && <Slider label={uiText("透明裁切阈值")} min={.01} value={surface.alphaTest}
      change={value => change(material => { material.alphaTest = value; })} />}
    {surface.isMeshPhysicalMaterial && <details className="disclosure model-maps">
      <summary>{uiText("高级材质")}</summary>
      {physicalSliders.map(([label, key, min, max]) => <Slider key={key} label={uiText(label)} min={min} max={Math.max(max, surface[key])}
        value={surface[key]} change={value => change(material => { material[key] = value; })} />)}
      <label className="model-color">{uiText("镜面反射颜色")}<input type="color" value={'#' + surface.specularColor.getHexString()}
        onChange={event => change(material => { material.specularColor.set(event.target.value); })} /></label>
      <label className="model-color">{uiText("织物光泽颜色")}<input type="color" value={'#' + surface.sheenColor.getHexString()}
        onChange={event => change(material => { material.sheenColor.set(event.target.value); })} /></label>
    </details>}
    {surface.isMeshStandardMaterial && <details className="disclosure model-maps">
      <summary>{uiText("材质贴图") + " "}<small>{mapSlots.filter(([slot]) => surface[slot]).length} / {mapSlots.length}</small></summary>
      {mapSlots.map(([slot, label]) => {
        const texture = surface[slot];
        const image = texture?.image as { width?: number; height?: number } | undefined;
        return <div className="model-map" key={slot}>
        <TextureBadge texture={texture} />
        <span>{uiText(label)}<small>{image?.width ? `${image.width} × ${image.height}` : uiText("无贴图")}</small></span>
        <label className="button model-upload">{uiText("替换")}<input type="file" aria-label={uiText("替换{0}贴图", uiText(label))} accept="image/png,image/jpeg,image/webp"
          disabled={pending} onChange={event => { const file = event.target.files?.[0]; if (file) void replace(slot, file); event.target.value = ''; }} /></label>
        <button className="plain-icon" title={uiText("移除贴图")} aria-label={uiText("移除{0}贴图", uiText(label))} disabled={pending || !surface[slot]} onClick={() => void replace(slot)}><Icon name="close" /></button>
      </div>;
      })}
      <div className="model-map"><span>{uiText("细节法线")}</span>
        <label className="button model-upload">{uiText("替换")}<input type="file" aria-label={uiText("替换细节法线贴图")} accept="image/png,image/jpeg,image/webp"
          disabled={pending} onChange={event => { const file = event.target.files?.[0]; if (file) void loadDetail(file); event.target.value = ''; }} /></label>
        <button className="plain-icon" aria-label={uiText("移除细节法线贴图")} disabled={pending || detailStrength === undefined}
          onClick={() => { scene.clearDetailNormal(surface); redraw(value => value + 1); edited(); }}><Icon name="close" /></button>
      </div>
      {detailStrength !== undefined && <Slider label={uiText("细节法线强度")} value={detailStrength} max={2} change={value => {
        try { scene.blendDetailNormal(surface, value); setError(''); redraw(previous => previous + 1); edited(); }
        catch (cause) { setError(describeError(cause)); }
      }} />}
    </details>}
    {error && <p className="error" role="alert">{uiText(error)}</p>}
    <button type="button" disabled={pending} onClick={() => { scene.resetMaterial(surface); redraw(value => value + 1); edited(); }}><Icon name="refresh" />{uiText("重置选中材质")}</button>
  </>;
}

const defaultLighting = {
  intensity: 2.4, angle: 40, elevation: 49, keyColor: '#fff6e5', shadows: false, ambient: 1.2, sky: '#e0edff', ground: '#4f4956',
  environment: 1, rotation: 0, background: false, canvasColor: 'theme',
};

function LightControls({ targets }: { targets: ModelScene[] }) {
  const [lighting, setLighting] = useState(defaultLighting);
  const [hdr, setHdr] = useState<File | string>();
  const [error, setError] = useState('');
  const { intensity, angle, elevation, keyColor, shadows, ambient, sky, ground, environment, rotation, background, canvasColor } = lighting;
  const update = (values: Partial<typeof defaultLighting>) => setLighting(current => ({ ...current, ...values }));
  useEffect(() => {
    for (const stage of targets) {
      stage.key.intensity = intensity;
      stage.key.color.set(keyColor);
      stage.setLightAngle(angle, elevation);
      stage.ambient.intensity = ambient;
      stage.ambient.color.set(sky);
      stage.ambient.groundColor.set(ground);
      stage.scene.environmentIntensity = environment; stage.rotateEnvironment(rotation);
      stage.showEnvironment(background, canvasColor, typeof hdr === 'string' ? `/hdri/${hdr}.jpg` : undefined);
      stage.setShadows(shadows);
      stage.requestRender();
    }
  }, [targets, intensity, angle, elevation, keyColor, ambient, sky, ground, environment, rotation, background, canvasColor, shadows, hdr]);
  useEffect(() => {
    let current = true;
    const source = typeof hdr === 'string' ? `/hdri/${hdr}.hdr` : hdr;
    void Promise.all(targets.map(stage => stage.setEnvironment(source))).catch(cause => {
      if (current) setError(describeError(cause));
    });
    return () => { current = false; };
  }, [targets, hdr]);
  function load(file?: File) {
    setError('');
    if (!unlimitedDesktopAssets && file && file.size > 32 * 1024 ** 2) {
      setError('HDRI 文件上限为 32 MiB。');
      return;
    }
    setHdr(file);
  }
  return <>
    <div className="model-setting-heading"><strong>{uiText("场景灯光")}</strong></div>
    <label className="field">{uiText("底色")}<select value={canvasColor} onChange={event => update({ canvasColor: event.target.value })}>
      {backgrounds.map(([color, label]) => <option key={color} value={color}>{uiText(label)}</option>)}
    </select></label>
    <section className="model-setting-group">
      <div className="model-setting-heading"><strong>{uiText("方向光")}</strong></div>
      <label className="model-color">{uiText("颜色")}<input type="color" aria-label={uiText("方向光颜色")} value={keyColor} onChange={event => update({ keyColor: event.target.value })} /></label>
      <Slider label={uiText("强度")} name="方向光强度" value={intensity} max={8} change={value => update({ intensity: value })} />
      <Slider label={uiText("水平角度")} name="方向光水平角度" value={angle} max={360} step={1} change={value => update({ angle: value })} />
      <Slider label={uiText("高度角度")} name="方向光高度角度" value={elevation} min={-85} max={85} step={1} change={value => update({ elevation: value })} />
      <label className="model-check"><input type="checkbox" checked={shadows} onChange={event => update({ shadows: event.target.checked })} />{uiText("实时阴影")}</label>
    </section>
    <section className="model-setting-group">
      <div className="model-setting-heading"><strong>{uiText("半球光")}</strong></div>
      <Slider label={uiText("强度")} name="半球光强度" value={ambient} max={5} change={value => update({ ambient: value })} />
      <label className="model-color">{uiText("天空颜色")}<input type="color" value={sky} onChange={event => update({ sky: event.target.value })} /></label>
      <label className="model-color">{uiText("地面颜色")}<input type="color" value={ground} onChange={event => update({ ground: event.target.value })} /></label>
    </section>
    <section className="model-setting-group">
      <div className="model-setting-heading"><strong>{uiText("环境光")}</strong></div>
      <Slider label={uiText("强度")} name="环境光强度" value={environment} max={5} change={value => update({ environment: value })} />
      <Slider label={uiText("贴图旋转")} name="环境贴图旋转" value={rotation} max={360} step={1} change={value => update({ rotation: value })} />
      <label className="model-check"><input type="checkbox" checked={background && !!hdr} onChange={event => {
        update({ background: event.target.checked });
        if (event.target.checked && !hdr) setHdr(hdriPresets[0][0]);
      }} />{uiText("显示 HDRI 背景")}</label>
      <label className="field">{uiText("HDRI 环境")}<select value={hdr instanceof File ? 'custom' : hdr ?? ''} onChange={event => {
        setError(''); setHdr(event.target.value || undefined);
      }}>
        <option value="">{uiText("默认环境光")}</option>
        {hdriPresets.map(([id, label]) => <option key={id} value={id}>{uiText(label)}</option>)}
        {hdr instanceof File && <option value="custom">{hdr.name}</option>}
      </select></label>
      <div className="model-tool-actions">
        <label className="button model-upload"><Icon name="import" />{uiText("选择 HDRI")}<input type="file" accept=".hdr" aria-label={uiText("选择 HDRI")} onChange={event => {
          const file = event.target.files?.[0];
          if (file) void load(file);
          event.target.value = '';
        }} /></label>
        <button type="button" onClick={() => { setLighting(defaultLighting); setHdr(undefined); setError(''); }}><Icon name="refresh" />{uiText("重置灯光")}</button>
      </div>
    </section>
    {error && <p className="error" role="alert">{uiText(error)}</p>}
  </>;
}

function ChannelStrips({ active }: { active: ModelPass[] }) {
  return <div className="model-passes" aria-hidden="true" style={{ '--model-slice-tilt': breakdownTilt + 'deg' } as CSSProperties}>{active.map((key, index) =>
    <div key={key} className="model-slice" style={{ left: channelBoundary(index, active.length) * 100 + '%' }}><span>{uiText(passes[key])}</span></div>)}</div>;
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
  return <table className="model-topology" aria-label={uiText("网格统计")} title={uiText("按导入后的三角网格统计，UV 为第一套纹理坐标")}>
    <thead><tr><th scope="col">{uiText("网格统计")}</th><th scope="col">{uiText("总计")}</th><th scope="col">{uiText("选中")}</th></tr></thead>
    <tbody>{topologyLabels.map((label, index) => <tr key={label}><th scope="row">{uiText(label)}</th>
      <td>{total[index].toLocaleString()}</td><td>{(counts[index] ?? 0).toLocaleString()}</td></tr>)}</tbody>
  </table>;
}

function AnimationControls({ scene }: { scene: ModelScene }) {
  const [clip, setClip] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [frames, setFrames] = useState(false);
  const [fps, setFps] = useState(30);
  const [speed, setSpeed] = useState(1);
  const duration = scene.clips[clip]?.duration ?? 0;
  useEffect(() => { scene.chooseClip(clip, setTime); setPlaying(false); }, [scene, clip]);
  useEffect(() => { scene.setPlaybackSpeed(speed); }, [scene, speed, clip]);
  function toggle() { scene.play(!playing); setPlaying(!playing); }
  function step(delta: number) {
    scene.play(false); setPlaying(false);
    scene.seek((Math.round(time * fps) + delta) / fps);
  }
  return <div className="model-animation">
    <div className="model-animation-transport">
      <select aria-label={uiText("动画片段")} value={clip} onChange={event => setClip(+event.target.value)}>
        {scene.clips.map((item, index) => <option key={item.uuid} value={index}>{item.name || uiText("动画 {0}", index + 1)}</option>)}</select>
      <button className="plain-icon" aria-label={playing ? uiText("暂停动画") : uiText("播放动画")} onClick={toggle}><Icon name={playing ? 'pause' : 'play'} /></button>
      <input type="range" aria-label={uiText("动画进度")} min={0} max={frames ? Math.ceil(duration * fps) : duration} step={frames ? 1 : '.01'}
        value={frames ? Math.round(time * fps) : time} onChange={event => scene.seek(+event.target.value / (frames ? fps : 1))} />
      <output>{time.toFixed(2)} s</output>
      <select aria-label={uiText("播放速度")} value={speed} onChange={event => setSpeed(+event.target.value)}>
        {[.25, .5, 1, 1.5, 2].map(value => <option key={value} value={value}>{value}×</option>)}
      </select>
    </div>
    <div className="model-animation-frames">
      <label className="model-check"><input type="checkbox" checked={frames} onChange={event => setFrames(event.target.checked)} />{uiText("逐帧预览")}</label>
      {frames && <>
        <button className="plain-icon" aria-label={uiText("上一帧")} title={uiText("上一帧")} disabled={time <= 0} onClick={() => step(-1)}><Icon name="arrow" className="back-arrow" /></button>
        <output>{uiText("帧") + " "}{Math.round(time * fps) + 1}</output>
        <button className="plain-icon" aria-label={uiText("下一帧")} title={uiText("下一帧")} disabled={time >= duration} onClick={() => step(1)}><Icon name="arrow" /></button>
        <select aria-label={uiText("逐帧采样率")} value={fps} onChange={event => setFps(+event.target.value)}>
          {[24, 30, 60].map(value => <option key={value} value={value}>{value} fps</option>)}
        </select>
      </>}
    </div>
  </div>;
}

export default function ModelPreview({ version, versioned = true, theme, comparing, versions, inspector, toolsVisible, showTools, onCompare, onExit, onPictures, save, annotationActions, candidateMode, annotationRequest, desktopPresentation }: {
  version: Version; versioned?: boolean; theme: Theme; comparing: Version | null; versions: Version[]; onCompare(version: Version): void; onExit(): void;
  inspector: HTMLElement | null; toolsVisible: boolean; showTools(): void;
  onPictures?(version: Version, views: string[]): void;
  save?(data: Blob, filename: string): Promise<void>;
  annotationActions?: AnnotationActions; candidateMode?: 'inline' | 'pane'; annotationRequest?(): void;
  desktopPresentation?: boolean;
}) {
  const inlineCandidate = candidateMode === 'inline';
  const [main, setMain] = useState<ModelScene>();
  const [other, setOther] = useState<ModelScene>();
  const [section, setSection] = useState<(typeof sections)[number][0]>('meshes');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [projection, setProjection] = useState<ModelProjection>('perspective');
  const [fov, setFov] = useState(defaultModelFov);
  const [navigation, setNavigation] = useState(loadNavigation);
  const [showStats, setShowStats] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const settingsPanel = useRef<HTMLDivElement>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const [pass, setPass] = useState<ModelPass>('shaded');
  const [isBreakdown, setBreakdown] = useState(false);
  const [passOptions, setPassOptions] = useState(() => [...defaultBreakdown, ...passKeys.filter(key => !defaultBreakdown.includes(key))]
    .map(key => ({ key, enabled: defaultBreakdown.includes(key) })));
  const breakdownPasses = useMemo(() => passOptions.filter(option => option.enabled).map(option => option.key), [passOptions]);
  const [meshIndex, setMeshIndex] = useState(0);
  const [materialIndex, setMaterialIndex] = useState(0);
  const [highlightSelection, setHighlightSelection] = useState(true);
  const [grid, setGrid] = useState(true);
  const [wireOverlay, setWireOverlay] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [doubleSided, setDoubleSided] = useState(false);
  const [measuring, setMeasuring] = useState(false);
  const [measurement, setMeasurement] = useState(emptyMeasurement);
  const [measurementSnap, setMeasurementSnap] = useState<MeasurementSnap>('face');
  const [reflections, setReflections] = useState(false);
  const [synchronized, setSynchronized] = useState(true);
  const [comparisonMode, setComparisonMode] = useState<'split' | 'overlay' | 'wipe'>('split');
  const [comparisonLevel, setComparisonLevel] = useState(50);
  const [error, setError] = useState('');
  const [edited, setEdited] = useState(false);
  const [saving, setSaving] = useState(false);
  const readyMain = useCallback((scene?: ModelScene) => { setMain(scene); setMeasurement(emptyMeasurement()); }, []);
  const readyOther = useCallback((scene?: ModelScene) => setOther(scene), []);
  const sentPictures = useRef(new Set<string>());
  const targets = useMemo(() => [main, other].filter((scene): scene is ModelScene => Boolean(scene)), [main, other]);
  const exitWindowFullscreen = useCallback(() => {
    const element = viewport.current;
    if (!element?.matches(':popover-open')) return false;
    element.hidePopover();
    element.removeAttribute('popover');
    setFullscreen(false);
    return true;
  }, []);
  const finishMeasurement = useCallback(() => {
    setMeasurement(previous => {
      const { tail } = previous;
      if (tail === undefined) return previous;
      if (previous.segments.some(segment => segment.includes(tail))) return { ...previous, tail: undefined };
      const points = new Map(previous.points);
      points.delete(tail);
      return { ...previous, points, tail: undefined };
    });
  }, []);
  useEffect(() => { for (const stage of targets) stage.setTheme(theme); }, [targets, theme]);
  useEffect(() => { if (inlineCandidate) setSettingsOpen(false); }, [inlineCandidate]);
  useEffect(() => {
    for (const stage of targets) stage.setNavigation(navigation);
    writeBrowserPreference(modelNavigationKey, JSON.stringify(navigation));
  }, [targets, navigation]);
  useEffect(() => {
    const update = () => setFullscreen(document.fullscreenElement === viewport.current);
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);
  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented || settingsOpen || document.querySelector('.visual-note-dialog[open]')) return;
      const element = viewport.current;
      if (!inlineCandidate && measuring && measurement.tail !== undefined && element?.getClientRects().length) {
        const target = event.target;
        if (target instanceof Element && !element.contains(target)) {
          const pane = target.closest('.pane-content');
          if ((pane && pane !== element.closest('.pane-content')) || target.closest('input, textarea, [contenteditable]')) return;
        }
        if ([...document.querySelectorAll('dialog[open], :popover-open')].some(overlay => !overlay.contains(element))) return;
        finishMeasurement();
      } else if (!exitWindowFullscreen()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [settingsOpen, inlineCandidate, measuring, measurement.tail, finishMeasurement, exitWindowFullscreen]);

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
      event.preventDefault();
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
      const { scene, version: item } = source;
      if (!scene || !item || (item.thumbnailUrl && !item.modelThumbnailNeedsRefresh) || sentPictures.current.has(item.id)) continue;
      sentPictures.current.add(item.id);
      try { onPictures(item, scene.catalogPictures()); }
      catch { /* A cover capture can be retried the next time the model opens. */ }
    }
  }, [version, comparing, main, other, onPictures]);

  useEffect(() => {
    for (const stage of [main, other]) {
      if (!stage) continue;
      stage.pass = pass;
      stage.setBreakdown(isBreakdown ? breakdownPasses : []);
      stage.grid.visible = grid;
      stage.wireOverlay = wireOverlay;
      stage.setDoubleSided(doubleSided);
      stage.controls.autoRotate = rotating && (!synchronized || stage === main);
      stage.requestRender();
    }
  }, [main, other, pass, isBreakdown, breakdownPasses, grid, wireOverlay, doubleSided, rotating, synchronized]);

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

  function camera(view: keyof typeof views) {
    setRotating(false);
    for (const stage of targets) {
      stage.controls.autoRotate = false;
      stage.resetCamera(new Vector3(...views[view][1]));
    }
  }
  function chooseCamera(index: number) {
    if (!main) return;
    setRotating(false);
    main.controls.autoRotate = false;
    const settings = main.useModelCamera(index);
    setProjection(settings.projection);
    setFov(settings.fov);
  }
  function selectMesh(index: number) {
    setMeshIndex(index);
    if (highlightSelection) main?.highlightMesh(main.meshes[index]);
  }
  function pick(x: number, y: number) {
    if (!main) return;
    if (measuring) {
      const point = main.measurePoint(x, y, measurementSnap);
      if (point) setMeasurement(previous => {
        const from = previous.tail;
        if (from !== undefined && previous.points.get(from)?.equals(point)) return previous;
        const id = previous.nextId;
        return { points: new Map(previous.points).set(id, point), nextId: id + 1, tail: id,
          segments: from === undefined ? previous.segments : [...previous.segments, [from, id]] };
      });
      return;
    }
    if (!toolsVisible || section !== 'meshes') return;
    const mesh = main.pick(x, y);
    if (mesh) selectMesh(main.meshes.findIndex(item => item === mesh));
  }
  function moveMeasurement(id: number, point: Vector3) {
    setMeasurement(previous => previous.points.has(id)
      ? { ...previous, points: new Map(previous.points).set(id, point) } : previous);
  }
  function removeMeasurement(id: number) {
    setMeasurement(previous => {
      const removed = previous.segments.find(([, end]) => end === id);
      if (!removed) return previous;
      const segments = previous.segments.filter(([, end]) => end !== id);
      const kept = new Set(segments.flat());
      let tail = previous.tail;
      if (tail === id) tail = kept.has(removed[0]) ? removed[0] : undefined;
      else if (tail !== undefined) kept.add(tail);
      const points = new Map([...previous.points].filter(([key]) => kept.has(key)));
      return { ...previous, segments, points, tail };
    });
  }
  function moveWipe(event: PointerEvent<HTMLDivElement>) {
    const bounds = event.currentTarget.parentElement!.getBoundingClientRect();
    if (bounds.width) setComparisonLevel(Math.min(100, Math.max(0, Math.round((event.clientX - bounds.left) / bounds.width * 100))));
  }
  async function snapshot(longEdge?: number, sampling?: number) {
    if (!main) return;
    setError('');
    try {
      const blob = await main.capture(longEdge, sampling);
      if (!blob) throw new Error('无法生成截图。');
      downloadModelFile(blob, version.filename.replace(/\.[^.]+$/, '') + uiText(longEdge ? '-高清.png' : '-预览.png'));
    } catch (cause) { setError(describeError(cause)); }
  }

  function captureAnnotation() {
    if (!main || (comparing && !other)) throw new Error('请等待模型加载完成。');
    setBreakdown(false);
    const canvases = (comparing ? [main, other!] : [main]).map((scene, i) => {
      scene.setBreakdown([], true);
      const visible = scene.renderer.domElement;
      const bounds = visible.getBoundingClientRect();
      const image = viewCanvas(visible.width, visible.height);
      const ctx = image.getContext('2d')!;
      scene.copyFrame(ctx);
      const pane = visible.parentElement!;
      ctx.save();
      ctx.scale(image.width / bounds.width, image.height / bounds.height);
      ctx.translate(-bounds.x, -bounds.y);
      for (const selector of ['.model-version', '.model-topology']) {
        const badge = pane.querySelector<HTMLElement>(selector);
        if (!badge) continue;
        const box = badge.getBoundingClientRect(), style = getComputedStyle(badge);
        ctx.fillStyle = style.backgroundColor; ctx.fillRect(box.x, box.y, box.width, box.height);
        for (const label of badge.matches('span') ? [badge] : badge.querySelectorAll<HTMLElement>('output,td,th')) {
          const rect = label.getBoundingClientRect(), labelStyle = getComputedStyle(label);
          ctx.font = labelStyle.font; ctx.fillStyle = labelStyle.color; ctx.textBaseline = 'middle';
          ctx.fillText(label.textContent || '', rect.x + parseFloat(labelStyle.paddingLeft), rect.y + rect.height / 2);
        }
      }
      ctx.restore();
      const edge = bounds.width * comparisonLevel / 100;
      return { image, bounds, alpha: i && comparisonMode === 'overlay' ? comparisonLevel / 100 : 1,
        clip: i && comparisonMode === 'wipe' ? new DOMRect(bounds.x + edge, bounds.y, bounds.width - edge, bounds.height) : undefined };
    });
    const first = canvases[0].bounds, last = canvases[canvases.length - 1].bounds;
    const area = new DOMRect(first.x, first.y, Math.max(first.right, last.right) - first.x, Math.max(first.bottom, last.bottom) - first.y);
    const frame = viewport.current!.getBoundingClientRect();
    const viewportInset = [(area.top - frame.top) / frame.height, (frame.right - area.right) / frame.width,
      (frame.bottom - area.bottom) / frame.height, (area.left - frame.left) / frame.width].map(value => `${value * 100}%`).join(' ');
    const pose = main.pose();
    const selection = new Vector3().copy(pose.direction).toArray().map(value => value.toFixed(2)).join(', ');
    const source = [version.filename, 'V' + version.ordinal, comparing && uiText('对比 V{0}', comparing.ordinal) + ' · ' +
      uiText(({ split: '并排', wipe: '擦拭', overlay: '叠加' })[comparisonMode]), uiText(passes[pass]),
      uiText(projection === 'orthographic' ? '正交' : '透视'), uiText('视角 ({0})', selection),
      main.animationPosition && main.animationPosition.name + ' · ' + uiText('{0} 秒', main.animationPosition.time.toFixed(3))].filter(Boolean).join(' · ');
    return { ...captureLayers(area, canvases, source, modelBackgrounds[theme]), viewportInset };
  }

  async function toggleFullscreen() {
    const element = viewport.current;
    if (!element || exitWindowFullscreen()) return;
    try {
      if (document.fullscreenElement === element) {
        await document.exitFullscreen();
      } else if (desktop || !document.fullscreenEnabled) {
        // Keep the WebGL canvas mounted and let the viewport cover the workspace below the native title bar.
        element.setAttribute('popover', 'manual');
        element.showPopover();
        setFullscreen(true);
      } else await element.requestFullscreen();
    } catch (cause) {
      element.removeAttribute('popover');
      setError(describeError(cause));
    }
  }

  async function saveMaterialVersion() {
    if (!main || !save || saving) return;
    setSaving(true); setError('');
    try { await save(await main.exportModel(), version.filename.replace(/\.[^.]+$/, '') + '.glb'); }
    catch (cause) { setError(describeError(cause)); }
    finally { setSaving(false); }
  }

  return <div className="model-preview">
    {error && <p className="error model-inline-error" role="alert">{uiText(error)}</p>}
    <div className="model-body" data-annotation-viewport="scene" ref={viewport} style={{ '--model-viewport-background': modelBackgrounds[theme] } as CSSProperties}>
      <div className={comparing ? 'model-views model-compare' : 'model-views'} data-compare={comparing ? comparisonMode : undefined}
        style={{ '--compare-level': comparisonLevel + '%' } as CSSProperties}>
        <div className="model-pane">
          <ModelCanvas key={version.id} version={version} versioned={versioned} theme={theme} ready={readyMain}
            pick={inlineCandidate ? undefined : pick} measuring={!inlineCandidate && measuring} focusable={candidateMode === 'pane'}
            center={navigation.doubleClick && (inlineCandidate || !measuring) ? (x, y) => main?.centerOnPoint(x, y) : undefined}>
            {comparing && <span className="model-version">V{version.ordinal}</span>}
            {main && !inlineCandidate && showStats && <TopologyStats scene={main} selected={meshIndex} />}
            {main && !inlineCandidate && measuring && <ModelMeasurements scene={main} points={measurement.points} segments={measurement.segments}
              move={moveMeasurement} remove={removeMeasurement} tail={measurement.tail} clear={finishMeasurement}
              snap={measurementSnap} onSnapChange={setMeasurementSnap} beginMove={() => { setRotating(false); main.pauseOrbit(); }}
              units={version.mime.includes('gltf') ? 'm' : '模型单位'} />}
          </ModelCanvas>
          {main && !inlineCandidate && main.clips.length > 0 && <AnimationControls key={'animation-' + version.id} scene={main} />}
        </div>
        {comparing && <div className="model-pane">
          <ModelCanvas key={comparing.id} version={comparing} theme={theme} ready={readyOther}
            center={navigation.doubleClick ? (x, y) => other?.centerOnPoint(x, y) : undefined}>
            <span className="model-version">V{comparing.ordinal}</span>
          </ModelCanvas>
          {other && other.clips.length > 0 && <AnimationControls key={'animation-' + comparing.id} scene={other} />}
        </div>}
        {comparing && comparisonMode === 'wipe' && <div className="model-wipe" aria-hidden="true" onPointerDown={event => {
          event.currentTarget.setPointerCapture(event.pointerId); moveWipe(event);
        }} onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) moveWipe(event); }}><Icon name="split" /></div>}
      </div>
      {!inlineCandidate && <><div className="model-viewport-actions" role="group" aria-label={uiText("视口工具")}>
        <button ref={settingsButton} className="plain-icon" disabled={!main} aria-label={uiText("视图设置")} title={uiText("视图设置")}
          aria-expanded={settingsOpen} onClick={() => setSettingsOpen(open => !open)}><Icon name="settings" /></button>
        <button className="plain-icon" disabled={!main} aria-label={uiText("截图")} title={uiText("截图")} onClick={() => void snapshot()}><Icon name="camera" /></button>
        <AnnotationButton actions={annotationActions} showUnavailable={desktopPresentation}
          disabled={!main || Boolean(comparing && !other)} capture={captureAnnotation} openRequest={annotationRequest} />
        <button className="plain-icon" disabled={!main} aria-label={uiText("多通道效果预览")} title={uiText("多通道效果预览")} aria-pressed={isBreakdown}
          onClick={() => setBreakdown(active => !active)}><Icon name="channelStrips" /></button>
        <button className="plain-icon" disabled={!main} aria-label={uiText("两点测量")} title={uiText("两点测量")} aria-pressed={measuring}
          onClick={() => setMeasuring(active => !active)}><Icon name="ruler" /></button>
        <button type="button" className="plain-icon" disabled={!main} aria-label={uiText("地面网格")} title={grid ? uiText("隐藏地面网格") : uiText("显示地面网格")}
          aria-pressed={grid} onClick={() => setGrid(visible => !visible)}><Icon name="groundGrid" /></button>
        <button type="button" className="plain-icon" disabled={!main} aria-label={uiText("叠加线框")} title={uiText("叠加线框")}
          aria-pressed={wireOverlay} onClick={() => setWireOverlay(visible => !visible)}><Icon name="wireOverlay" /></button>
      </div>
      {main && <ModelOrientation scene={main} stopRotation={() => setRotating(false)} resetCamera={() => camera('perspective')} />}
        {settingsOpen && <div ref={settingsPanel} className="model-settings model-viewport-settings" role="region" aria-label={uiText("视图设置")}>
          <div className="model-setting-heading"><strong>{uiText("视图设置")}</strong></div>
          <label className="field">{uiText("相机投影")}<select value={projection} onChange={event => setProjection(event.target.value as ModelProjection)}>
            <option value="perspective">{uiText("透视")}</option><option value="orthographic">{uiText("正交")}</option>
          </select></label>
          {projection === 'perspective' && <Slider label={uiText("相机 FOV（°）")} min={15} max={100} step={1} value={fov} change={setFov} />}
          <label className="field">{uiText("相机视角")}<select defaultValue="" onChange={event => {
            camera(event.target.value as keyof typeof views); event.target.value = '';
          }}><option value="" disabled>{uiText("切换视角")}</option>{Object.entries(views).map(([key, [label]]) =>
            <option key={key} value={key}>{uiText(label)}</option>)}</select></label>
          {main && main.cameras.length > 0 && <label className="field">{uiText("模型内置相机")}<select value="" onChange={event => chooseCamera(+event.target.value)}>
            <option value="" disabled>{uiText("选择相机")}</option>
            {main.cameras.map((item, index) => <option key={item.uuid} value={index}>{item.name || uiText("相机 {0}", index + 1)}</option>)}
          </select></label>}
          <label className="model-check"><input type="checkbox" checked={rotating} onChange={event => setRotating(event.target.checked)} />{uiText("自动旋转")}</label>
          <label className="model-check"><input type="checkbox" checked={showStats} onChange={event => setShowStats(event.target.checked)} />{uiText("显示网格统计")}</label>
          {!candidateMode && <button type="button" className="plain" onClick={() => void toggleFullscreen()}>
            <Icon name="square" />{fullscreen ? uiText("退出全屏") : uiText("全屏预览")}
          </button>}
          <details className="disclosure model-camera-settings">
            <summary>{uiText("相机操作")}</summary>
            <Slider label={uiText("平移灵敏度")} value={navigation.pan} min={.1} max={3} step={.05} change={pan => setNavigation(current => ({ ...current, pan }))} />
            <Slider label={uiText("旋转灵敏度")} value={navigation.rotate} min={.1} max={3} step={.05} change={rotate => setNavigation(current => ({ ...current, rotate }))} />
            <Slider label={uiText("缩放灵敏度")} value={navigation.zoom} min={.1} max={3} step={.05} change={zoom => setNavigation(current => ({ ...current, zoom }))} />
            <label className="field">{uiText("鼠标平移按键")}<select value={navigation.panButton} onChange={event => {
              const panButton = event.target.value === 'middle' ? 'middle' : 'right';
              setNavigation(current => ({ ...current, panButton }));
            }}><option value="right">{uiText("右键")}</option><option value="middle">{uiText("中键")}</option></select></label>
            <label className="model-check"><input type="checkbox" checked={navigation.rightButton}
              onChange={event => setNavigation(current => ({ ...current, rightButton: event.target.checked }))} />{uiText("启用右键操作")}</label>
            <label className="model-check"><input type="checkbox" checked={navigation.doubleClick}
              onChange={event => setNavigation(current => ({ ...current, doubleClick: event.target.checked }))} />{uiText("双击将点击位置移到中心")}</label>
            <button type="button" className="plain" onClick={() => setNavigation(defaultModelNavigation)}>{uiText("恢复默认相机操作")}</button>
          </details>
          <label className="field">{uiText("显示通道")}<select aria-label={uiText("显示通道")} value={pass} onChange={event => setPass(event.target.value as ModelPass)}>
            {passKeys.map(key => <option key={key} value={key}>{uiText(passes[key])}</option>)}</select></label>
          <div className="model-setting-heading"><strong>{uiText("多通道效果预览")}</strong></div>
          <ModelPassPicker options={passOptions} selected={breakdownPasses} change={setPassOptions} />
          <div className="model-setting-heading"><strong>{uiText("渲染特性")}</strong></div>
          <label className="model-check"><input type="checkbox" checked={doubleSided} onChange={event => setDoubleSided(event.target.checked)} />{uiText("双面显示")}</label>
          <label className="model-check"><input type="checkbox" checked={pass === 'wireframe'} disabled={isBreakdown}
            onChange={event => setPass(event.target.checked ? 'wireframe' : 'shaded')} />{uiText("显示线框")}</label>
          <label className="model-check"><input type="checkbox" checked={pass === 'uv'} disabled={isBreakdown}
            onChange={event => setPass(event.target.checked ? 'uv' : 'shaded')} />{uiText("UV 棋盘检查")}</label>
          <label className="model-check"><input type="checkbox" checked={reflections && projection === 'perspective'}
            disabled={isBreakdown || pass !== 'shaded' || projection === 'orthographic'}
            onChange={event => setReflections(event.target.checked)} />{uiText("屏幕空间反射")}</label>
          {versioned && versions.length > 1 && <div className="model-compare-controls">
            <label className="field">{uiText("版本对比")}<select aria-label={uiText("对比版本")} value={comparing?.id ?? ''} onChange={event => {
                const next = versions.find(item => item.id === event.target.value);
                if (next) onCompare(next); else onExit();
              }}><option value="">{uiText("关闭对比")}</option>{versions.filter(item => item.id !== version.id).map(item =>
                  <option key={item.id} value={item.id}>V{item.ordinal}</option>)}</select>
            </label>
            {comparing && <>
              <select aria-label={uiText("版本对比方式")} value={comparisonMode} onChange={event => {
                const mode = event.target.value as typeof comparisonMode;
                setComparisonMode(mode);
                if (mode !== 'split') setSynchronized(true);
              }}><option value="split">{uiText("并排")}</option><option value="overlay">{uiText("叠加")}</option><option value="wipe">{uiText("擦拭")}</option></select>
              <button className="plain" disabled={comparisonMode !== 'split'} aria-pressed={synchronized}
                onClick={() => setSynchronized(!synchronized)}>{uiText("同步视角")}</button>
              {comparisonMode !== 'split' && <Slider label={comparisonMode === 'overlay' ? uiText("叠加透明度") : uiText("擦拭分界线")}
                min={0} max={100} step={1} value={comparisonLevel} change={setComparisonLevel} />}
            </>}
          </div>}
          {!candidateMode && !fullscreen && <button className="plain" onClick={() => { setSettingsOpen(false); setSection('tools'); showTools(); }}><Icon name="ruler" />{uiText("预览工具")}</button>}
        </div>}
      </>}
    </div>
    {main && inspector && createPortal(<div className="model-controls" aria-label={uiText("3D 查看器设置")}>
        <div className="model-tabs" aria-label={uiText("3D 查看器面板")}>{sections.map(([key, label, icon]) => <button className="plain" key={key}
          aria-pressed={section === key} onClick={() => setSection(key)}><Icon name={icon} />{uiText(label)}</button>)}</div>
        <div className="model-settings" hidden={section !== 'meshes'}><MeshControls key={version.id} scene={main} index={meshIndex} select={selectMesh}
          showMaterial={index => { setMaterialIndex(index); setSection('materials'); }}
          rotateModel={axis => { main.rotateModel(axis); setMeasurement(emptyMeasurement()); }}
          highlight={highlightSelection} setHighlight={value => { setHighlightSelection(value); if (!value) main.highlightMesh(); }}
          active={section === 'meshes' && toolsVisible} /></div>
        <div className="model-settings" hidden={section !== 'materials'}><MaterialControls key={version.id} scene={main} theme={theme} index={materialIndex} select={setMaterialIndex}
          active={section === 'materials' && toolsVisible} edited={() => setEdited(true)} />
          {edited && (save || desktopPresentation) && <button className="primary" disabled={!save || saving}
            title={!save ? uiText('当前工程处于只读状态。') : undefined}
            onClick={save ? () => void saveMaterialVersion() : undefined}>{versioned ? uiText("保存材质为新版本") : uiText("保存文件")}</button>}
        </div>
        <div className="model-settings" hidden={section !== 'lighting'}><LightControls key={version.id} targets={targets} /></div>
        <div className="model-settings" hidden={section !== 'tools'}><ModelInspectionTools key={version.id} scene={main} version={version} snapshot={snapshot} /></div>
    </div>, inspector)}
  </div>;
}

export function AgentModelPreview({ version, theme, active, expanded, expand, close, canAnnotate, annotationActions, notes }: {
  version: Version; theme: Theme; active: boolean; expanded: boolean; expand(): void; close(): void; canAnnotate: boolean;
  annotationActions?: AnnotationActions; notes?: VisualNote[];
}) {
  const card = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const expandButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [mount] = useState(() => {
    const element = document.createElement('div');
    element.className = 'agent-model-mount';
    return element;
  });
  const [inView, setInView] = useState(false);
  const [annotate, setAnnotate] = useState(false);
  const clearAnnotationRequest = useCallback(() => setAnnotate(false), []);
  const inPane = active && expanded;
  useEffect(() => {
    const element = card.current;
    if (!element) return;
    const observer = new IntersectionObserver(([entry]) => setInView(entry.isIntersecting));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const viewer = surface.current;
    if (!active || inPane || !viewer) return;
    // OrbitControls zooms on the canvas. The rest of the preview also keeps wheel input inside the card.
    const keepWheel = (event: WheelEvent) => event.preventDefault();
    viewer.addEventListener('wheel', keepWheel, { passive: false });
    return () => viewer.removeEventListener('wheel', keepWheel);
  }, [active, inPane]);
  useLayoutEffect(() => {
    const host = inPane ? card.current?.closest('.agent-session') : card.current;
    if (!host) return;
    // Move the portal host so resizing the preview keeps the same WebGL canvas and camera.
    mount.dataset.expanded = String(inPane);
    host.append(mount);
    if (inPane) closeButton.current?.focus({ preventScroll: true });
  }, [inPane, mount]);
  useLayoutEffect(() => () => mount.remove(), [mount]);
  useEffect(() => {
    const viewer = surface.current;
    if (!inPane || !viewer) return;

    const dismiss = (event: globalThis.PointerEvent) => {
      if (!event.isPrimary || event.button !== 0 || event.composedPath().includes(viewer)
        || document.querySelector('dialog[open], :popover-open')) return;
      clearAnnotationRequest();
      close();
    };
    document.addEventListener('pointerdown', dismiss, true);
    return () => document.removeEventListener('pointerdown', dismiss, true);
  }, [inPane, clearAnnotationRequest, close]);

  function collapse() {
    clearAnnotationRequest();
    close();
    requestAnimationFrame(() => expandButton.current?.focus({ preventScroll: true }));
  }

  return <div className="agent-model-preview" ref={card}>{createPortal(
    <div className="agent-model-view" ref={surface} style={{ '--model-viewport-background': modelBackgrounds[theme] } as CSSProperties}
      role={inPane ? 'dialog' : undefined} aria-label={inPane ? uiText("模型候选预览") : undefined}
      onKeyDown={event => {
        if (!inPane || event.defaultPrevented || event.key !== 'Escape') return;
        event.preventDefault(); event.stopPropagation(); collapse();
      }}>
      {active && (inView || inPane) && <ModelPreview version={version} versioned={false} theme={theme} comparing={null} versions={[version]}
        onCompare={() => {}} onExit={() => {}} inspector={null} toolsVisible={false} showTools={() => {}}
        candidateMode={inPane ? 'pane' : 'inline'} annotationActions={annotationActions}
        annotationRequest={inPane && annotate ? clearAnnotationRequest : undefined} />}
      {inPane ? <button ref={closeButton} type="button" className="plain agent-model-close" title={uiText("取消预览 · Esc")} onClick={collapse}>{uiText("取消预览")}</button>
        : <div className="model-viewport-actions agent-model-expand">
        {canAnnotate && <button type="button" className="plain-icon" aria-label={uiText("画面批注")} title={uiText("画面批注")} onClick={() => {
          setAnnotate(true); expand();
        }}><Icon name="edit" /></button>}
        <button ref={expandButton} type="button" className="plain-icon" aria-label={uiText("全屏预览")} title={uiText("全屏预览")} onClick={expand}><Icon name="fullscreen" /></button>
      </div>}
      {inPane && <VisualNoteList actions={annotationActions} notes={notes} />}
    </div>, mount)}
  </div>;
}
