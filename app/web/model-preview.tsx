import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Vector3 } from 'three';
import type { Version } from '../shared/contracts.ts';
import { describeError } from './api.ts';
import { Icon } from './workspace-chrome.tsx';
import { loadModel, ModelScene, passes } from './model-scene.ts';
import type { MaterialSlot, ModelMesh, ModelPass, Surface } from './model-scene.ts';

const passKeys = Object.keys(passes) as ModelPass[];
const views = {
  perspective: ['透视', [.7, .45, 1]], front: ['前', [0, 0, 1]], back: ['后', [0, 0, -1]],
  left: ['左', [-1, 0, 0]], right: ['右', [1, 0, 0]], top: ['上', [0, 1, .0001]], bottom: ['下', [0, -1, .0001]],
} as const;
const sections = [['view', '视图'], ['meshes', '网格'], ['materials', '材质'], ['lighting', '灯光']] as const;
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

function ModelCanvas({ version, ready }: { version: Version; ready(scene?: ModelScene): void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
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
    <canvas ref={canvas} aria-label={`V${version.ordinal} 3D 模型`} />
    {status !== 'ready' && <p className={status ? 'error model-status' : 'model-status'} role={status ? 'alert' : 'status'}>{status || '正在读取 3D 模型…'}</p>}
  </div>;
}

function UvPreview({ mesh }: { mesh: ModelMesh }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const channels = ['uv', 'uv1', 'uv2', 'uv3'].filter(name => mesh.geometry.hasAttribute(name));
  const [channel, setChannel] = useState(channels[0] ?? '');
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    const uv = mesh.geometry.getAttribute(channel);
    if (!ctx || !uv) return;
    const size = 240, inset = 8;
    const index = mesh.geometry.getIndex();
    const cardinality = index?.count ?? uv.count;
    ctx.clearRect(0, 0, size, size);
    ctx.strokeStyle = '#40526b';
    ctx.strokeRect(inset, inset, size - 2 * inset, size - 2 * inset);
    ctx.beginPath();
    ctx.strokeStyle = '#a4ccff';
    ctx.lineWidth = .55;
    const stride = Math.max(1, Math.ceil(cardinality / 300_000)) * 3;
    for (let offset = 0; offset + 2 < cardinality; offset += stride) {
      for (let vertex = 0; vertex < 3; vertex++) {
        const coordinate = index?.getX(offset + vertex) ?? offset + vertex;
        const x = inset + uv.getX(coordinate) * (size - 2 * inset);
        const y = size - inset - uv.getY(coordinate) * (size - 2 * inset);
        if (vertex === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
    }
    ctx.stroke();
  }, [mesh, channel]);
  return <div className="model-uv">
    {channels.length ? <><label className="field">UV 通道<select value={channel} onChange={event => setChannel(event.target.value)}>
      {channels.map((name, index) => <option key={name} value={name}>UV {index + 1}</option>)}</select></label>
      <canvas ref={canvas} width="240" height="240" aria-label="UV 展开图" /></> : <p className="muted">此网格没有 UV 通道。</p>}
  </div>;
}

function MeshControls({ scene, active }: { scene: ModelScene; active: boolean }) {
  const [index, setIndex] = useState(0);
  const [hidden, setHidden] = useState<Set<number>>(() => new Set());
  const [highlight, setHighlight] = useState(false);
  const selected = scene.meshes[index];
  useEffect(() => {
    scene.selected = selected;
    scene.highlight = highlight && active;
    return () => { scene.highlight = false; };
  }, [scene, selected, highlight, active]);
  if (!selected) return <p className="empty-note">没有可查看的网格。</p>;
  const label = (mesh: ModelMesh, row: number) => mesh.name || `网格 ${row + 1}`;
  const vertices = selected.geometry.getAttribute('position').count;
  const triangles = Math.floor((selected.geometry.getIndex()?.count ?? vertices) / 3);
  return <>
    <div className="model-objects">{scene.meshes.map((mesh, row) => <div key={mesh.uuid} className="model-object">
      <button className="plain truncate" aria-pressed={row === index} onClick={() => setIndex(row)}>{label(mesh, row)}</button>
      <label className="model-visibility" title={hidden.has(row) ? '显示网格' : '隐藏网格'}><input type="checkbox" aria-label={'显示 ' + label(mesh, row)}
        checked={!hidden.has(row)} onChange={event => {
          mesh.visible = event.target.checked;
          const next = new Set(hidden);
          if (mesh.visible) next.delete(row); else next.add(row);
          setHidden(next);
        }} /><Icon name="eye" /></label>
    </div>)}</div>
    <label className="model-check"><input type="checkbox" checked={highlight} onChange={event => setHighlight(event.target.checked)} />高亮选中网格</label>
    <dl className="file-facts"><dt>顶点</dt><dd>{vertices.toLocaleString()}</dd><dt>三角面</dt><dd>{triangles.toLocaleString()}</dd></dl>
    <UvPreview key={selected.uuid} mesh={selected} />
  </>;
}

function MaterialControls({ scene, active, edited }: { scene: ModelScene; active: boolean; edited(): void }) {
  const [index, setIndex] = useState(0);
  const [, redraw] = useState(0);
  const [error, setError] = useState('');
  const [highlight, setHighlight] = useState(false);
  const surface = scene.surfaces[index];
  useEffect(() => {
    scene.selectedSurface = active && highlight ? surface : undefined;
    return () => { scene.selectedSurface = undefined; };
  }, [scene, surface, active, highlight]);
  if (!surface) return <p className="empty-note">模型没有材质。</p>;
  function change(update: (surface: Surface) => void) {
    update(surface);
    scene.invalidate(surface);
    redraw(value => value + 1);
    edited();
  }
  async function replace(slot: MaterialSlot, file?: File) {
    setError('');
    try { await scene.materialTexture(surface, slot, file); redraw(value => value + 1); edited(); }
    catch (cause) { setError(describeError(cause)); }
  }
  async function loadDetail(file: File) {
    setError('');
    try { await scene.detailNormal(surface, file); redraw(value => value + 1); edited(); }
    catch (cause) { setError(describeError(cause)); }
  }
  const detailStrength = scene.detailNormalStrength(surface);
  return <>
    <label className="field">材质<select value={index} onChange={event => setIndex(+event.target.value)}>
      {scene.surfaces.map((item, row) => <option key={item.uuid} value={row}>{item.name || `材质 ${row + 1}`}</option>)}
    </select></label>
    <label className="model-check"><input type="checkbox" checked={highlight} onChange={event => setHighlight(event.target.checked)} />高亮选中材质</label>
    {surface.color && <label className="model-color">基础颜色<input type="color" value={'#' + surface.color.getHexString()} onChange={event => change(material => { material.color.set(event.target.value); })} /></label>}
    {surface.emissive && <><label className="model-color">自发光颜色<input type="color" value={'#' + surface.emissive.getHexString()}
      onChange={event => change(material => { material.emissive.set(event.target.value); })} /></label>
      <Slider label="自发光强度" value={surface.emissiveIntensity} max={Math.max(5, surface.emissiveIntensity)} change={value => change(material => { material.emissiveIntensity = value; })} /></>}
    {surface.normalScale && <Slider label="法线强度" value={surface.normalScale.x} min={-2} max={3} change={value => change(material => { material.normalScale.setScalar(value); })} />}
    {surface.isMeshStandardMaterial && <><Slider label="粗糙度" value={surface.roughness} change={value => change(material => { material.roughness = value; })} />
      <Slider label="金属度" value={surface.metalness} change={value => change(material => { material.metalness = value; })} /></>}
    <Slider label="不透明度" value={surface.opacity} change={value => change(material => {
      material.opacity = value; material.transparent ||= value < 1; material.needsUpdate = true;
    })} />
    {surface.isMeshStandardMaterial && <details className="disclosure model-maps"><summary>材质贴图</summary>
      {mapSlots.map(([slot, label]) => <div className="model-map" key={slot}>
        <span>{label}</span><small>{surface[slot] ? '已加载' : '无贴图'}</small>
        <label className="button model-upload">替换<input type="file" aria-label={`替换${label}贴图`} accept="image/png,image/jpeg,image/webp"
          onChange={event => { const file = event.target.files?.[0]; if (file) void replace(slot, file); event.target.value = ''; }} /></label>
        <button className="plain-icon" title="移除贴图" aria-label={`移除${label}贴图`} disabled={!surface[slot]} onClick={() => void replace(slot)}><Icon name="close" /></button>
      </div>)}
      <div className="model-map"><span>细节法线</span>
        <label className="button model-upload">替换<input type="file" aria-label="替换细节法线贴图" accept="image/png,image/jpeg,image/webp"
          onChange={event => { const file = event.target.files?.[0]; if (file) void loadDetail(file); event.target.value = ''; }} /></label>
        <button className="plain-icon" aria-label="移除细节法线贴图" disabled={detailStrength === undefined}
          onClick={() => { scene.clearDetailNormal(surface); redraw(value => value + 1); edited(); }}><Icon name="close" /></button>
      </div>
      {detailStrength !== undefined && <Slider label="细节法线强度" value={detailStrength} max={2} change={value => {
        try { scene.blendDetailNormal(surface, value); setError(''); redraw(previous => previous + 1); edited(); }
        catch (cause) { setError(describeError(cause)); }
      }} />}
    </details>}
    {error && <p className="error" role="alert">{error}</p>}
    <button type="button" onClick={() => { scene.resetMaterial(surface); redraw(value => value + 1); edited(); }}>重置选中材质</button>
  </>;
}

function LightControls({ targets }: { targets: ModelScene[] }) {
  const [intensity, setIntensity] = useState(2.4);
  const [ambient, setAmbient] = useState(1.2);
  const [environment, setEnvironment] = useState(1);
  const [angle, setAngle] = useState(40);
  const [rotation, setRotation] = useState(0);
  const [background, setBackground] = useState(false);
  const [shadows, setShadows] = useState(false);
  const [hdr, setHdr] = useState<File>();
  const [error, setError] = useState('');
  useEffect(() => {
    for (const stage of targets) {
      stage.key.intensity = intensity; stage.setLightAngle(angle); stage.ambient.intensity = ambient;
      stage.scene.environmentIntensity = environment; stage.rotateEnvironment(rotation);
      stage.showEnvironment(background); stage.renderer.shadowMap.enabled = shadows;
    }
  }, [targets, intensity, angle, ambient, environment, rotation, background, shadows]);
  async function load(file?: File) {
    setError('');
    try {
      if (file && file.size > 32 * 1024 ** 2) throw new Error('HDRI 文件上限为 32 MiB。');
      await Promise.all(targets.map(async stage => { await stage.setEnvironment(file); stage.showEnvironment(background); }));
      setHdr(file);
    } catch (cause) { setError(describeError(cause)); }
  }
  return <>
    <Slider label="方向光强度" value={intensity} max={8} change={setIntensity} />
    <Slider label="方向光角度" value={angle} max={360} step={1} change={setAngle} />
    <Slider label="半球光强度" value={ambient} max={5} change={setAmbient} />
    <Slider label="环境光强度" value={environment} max={5} change={setEnvironment} />
    <Slider label="环境贴图旋转" value={rotation} max={360} step={1} change={setRotation} />
    <label className="model-check"><input type="checkbox" checked={shadows} onChange={event => setShadows(event.target.checked)} />实时阴影</label>
    <label className="model-check"><input type="checkbox" checked={background} onChange={event => setBackground(event.target.checked)} />显示 HDRI 背景</label>
    <label className="button model-upload">选择 HDRI<input type="file" accept=".hdr" aria-label="选择 HDRI" onChange={event => {
      const file = event.target.files?.[0];
      if (file) void load(file);
      event.target.value = '';
    }} /></label>
    {hdr && <div className="row"><small className="truncate" title={hdr.name}>{hdr.name}</small><button onClick={() => void load()}>恢复默认环境</button></div>}
    {error && <p className="error" role="alert">{error}</p>}
  </>;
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

export default function ModelPreview({ version, comparing, versions, onCompare, onExit, onPictures, save }: {
  version: Version; comparing: Version | null; versions: Version[]; onCompare(version: Version): void; onExit(): void;
  onPictures?(version: Version, views: string[]): void;
  save?(data: Blob, filename: string): Promise<void>;
}) {
  const [main, setMain] = useState<ModelScene>();
  const [other, setOther] = useState<ModelScene>();
  const [section, setSection] = useState<(typeof sections)[number][0]>('view');
  const [pass, setPass] = useState<ModelPass>('shaded');
  const [isBreakdown, setBreakdown] = useState(false);
  const [breakdownPasses, setBreakdownPasses] = useState<ModelPass[]>(['base','normal','roughness','wireframe']);
  const [grid, setGrid] = useState(true);
  const [rotating, setRotating] = useState(false);
  const [reflections, setReflections] = useState(false);
  const [synchronized, setSynchronized] = useState(true);
  const [comparisonMode, setComparisonMode] = useState<'split' | 'overlay' | 'wipe'>('split');
  const [comparisonLevel, setComparisonLevel] = useState(50);
  const [settingsOpen, setSettingsOpen] = useState(true);
  const [error, setError] = useState('');
  const [edited, setEdited] = useState(false);
  const [saving, setSaving] = useState(false);
  const readyMain = useCallback((scene?: ModelScene) => setMain(scene), []);
  const readyOther = useCallback((scene?: ModelScene) => setOther(scene), []);
  const sentPictures = useRef(new Set<string>());
  const activePasses = isBreakdown ? breakdownPasses : [];
  const targets = [main, other].filter((scene): scene is ModelScene => Boolean(scene));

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
      stage.breakdown = isBreakdown ? breakdownPasses : [];
      stage.grid.visible = grid;
      stage.controls.autoRotate = rotating && (!synchronized || stage === main);
    }
  }, [main, other, pass, isBreakdown, breakdownPasses, grid, rotating, synchronized]);

  useEffect(() => {
    for (const stage of [main, other]) if (stage) void stage.reflections(reflections).catch(cause => { setError(describeError(cause)); setReflections(false); });
  }, [main, other, reflections]);

  useEffect(() => {
    if (!main || !other || !synchronized) return;
    other.setPose(main.pose());
    main.onPose(pose => other.setPose(pose));
    other.onPose(pose => main.setPose(pose));
    return () => { main.onPose(); other.onPose(); };
  }, [main, other, synchronized]);

  function camera(view: keyof typeof views) { for (const stage of targets) stage.resetCamera(new Vector3(...views[view][1])); }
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
    <div className="preview-tools model-toolbar">
      <button className="plain" disabled={!main} onClick={() => camera('perspective')}>重置相机</button>
      <select aria-label="相机视角" disabled={!main} defaultValue="" onChange={event => {
        camera(event.target.value as keyof typeof views); event.target.value = '';
      }}><option value="" disabled>视角</option>{Object.entries(views).map(([key, [label]]) => <option key={key} value={key}>{label}</option>)}</select>
      <button className="plain" aria-pressed={grid} onClick={() => setGrid(!grid)}>网格</button>
      <button className="plain" aria-pressed={rotating} onClick={() => setRotating(!rotating)}>自动旋转</button>
      <button className="plain" disabled={!main} onClick={() => void snapshot()}><Icon name="image" />截图</button>
      {save && edited && <button className="primary" disabled={saving} onClick={() => void saveMaterialVersion()}>保存材质为新版本</button>}
      <select className="edge" aria-label="对比版本" value={comparing?.id ?? ''} disabled={versions.length < 2} onChange={event => {
        const next = versions.find(item => item.id === event.target.value);
        if (next) onCompare(next); else onExit();
      }}><option value="">对比版本</option>{versions.filter(item => item.id !== version.id).map(item => <option key={item.id} value={item.id}>V{item.ordinal}</option>)}</select>
      {comparing && <>
        <select aria-label="版本对比方式" value={comparisonMode} onChange={event => {
          const mode = event.target.value as typeof comparisonMode;
          setComparisonMode(mode);
          if (mode !== 'split') setSynchronized(true);
        }}><option value="split">并排</option><option value="overlay">叠加</option><option value="wipe">擦拭</option></select>
        <button className="plain" disabled={comparisonMode !== 'split'} aria-pressed={synchronized} onClick={() => setSynchronized(!synchronized)}>同步视角</button>
        {comparisonMode !== 'split' && <input type="range" aria-label={comparisonMode === 'overlay' ? '叠加透明度' : '擦拭分界线'}
          min={0} max={100} value={comparisonLevel} onChange={event => setComparisonLevel(+event.target.value)} />}
      </>}
      <button className="plain-icon" aria-label="3D 查看器设置" aria-expanded={settingsOpen} onClick={() => setSettingsOpen(!settingsOpen)}><Icon name="settings" /></button>
    </div>
    {error && <p className="error model-inline-error" role="alert">{error}</p>}
    <div className="model-body">
      <div className={comparing ? 'model-views model-compare' : 'model-views'} data-compare={comparing ? comparisonMode : undefined}
        style={{ '--compare-level': comparisonLevel + '%' } as CSSProperties}>
        <div className="model-pane">
          <ModelCanvas key={version.id} version={version} ready={readyMain} />
          {comparing && <span className="model-version">V{version.ordinal}</span>}
          {activePasses.length > 1 && <div className="model-passes" aria-hidden="true">{activePasses.map(key => <span key={key}>{passes[key]}</span>)}</div>}
          {main && main.clips.length > 0 && <AnimationControls key={version.id} scene={main} />}
        </div>
        {comparing && <div className="model-pane">
          <ModelCanvas key={comparing.id} version={comparing} ready={readyOther} />
          <span className="model-version">V{comparing.ordinal}</span>
          {activePasses.length > 1 && <div className="model-passes" aria-hidden="true">{activePasses.map(key => <span key={key}>{passes[key]}</span>)}</div>}
          {other && other.clips.length > 0 && <AnimationControls key={comparing.id} scene={other} />}
        </div>}
      </div>
      {main && <aside className="model-controls" aria-label="3D 查看器设置" hidden={!settingsOpen}>
        <div className="model-tabs">{sections.map(([key, label]) => <button className="plain" key={key}
          aria-pressed={section === key} onClick={() => setSection(key)}>{label}</button>)}</div>
        <div className="model-settings" hidden={section !== 'view'}>
          <label className="field">显示通道<select aria-label="显示通道" value={pass} onChange={event => setPass(event.target.value as ModelPass)}>
            {passKeys.map(key => <option key={key} value={key}>{passes[key]}</option>)}</select></label>
          <label className="model-check"><input type="checkbox" checked={isBreakdown} onChange={event => setBreakdown(event.target.checked)} />并列显示材质通道</label>
          <label className="model-check"><input type="checkbox" checked={reflections} disabled={isBreakdown || pass !== 'shaded'}
            onChange={event => setReflections(event.target.checked)} />屏幕空间反射</label>
          {isBreakdown && <div className="model-pass-picker">{passKeys.map(key => <label className="model-check" key={key}>
            <input type="checkbox" checked={breakdownPasses.includes(key)}
              disabled={!breakdownPasses.includes(key) && breakdownPasses.length >= 5}
              onChange={event => setBreakdownPasses(event.target.checked ? [...breakdownPasses, key] : breakdownPasses.filter(item => item !== key))} />{passes[key]}</label>)}</div>}
        </div>
        <div className="model-settings" hidden={section !== 'meshes'}><MeshControls key={version.id} scene={main} active={section === 'meshes' && settingsOpen} /></div>
        <div className="model-settings" hidden={section !== 'materials'}><MaterialControls key={version.id} scene={main}
          active={section === 'materials' && settingsOpen} edited={() => setEdited(true)} /></div>
        <div className="model-settings" hidden={section !== 'lighting'}><LightControls key={version.id} targets={targets} /></div>
      </aside>}
    </div>
  </div>;
}
