import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import type { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import type { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import type { SSRPass } from 'three/addons/postprocessing/SSRPass.js';
import type { Version } from '../shared/contracts.ts';

export const passes = {
  shaded: '材质', base: '基础颜色', normal: '法线', roughness: '粗糙度', metalness: '金属度', emissive: '自发光',
  opacity: '不透明度', wireframe: '线框', uv: 'UV 棋盘', id: '材质 ID', glossiness: '光泽度', matcap: 'MatCap', specular: '镜面反射 F0',
};
export type ModelPass = keyof typeof passes;
type DrawPass = ModelPass | 'wire-fill';
export type ModelPose = { direction: THREE.Vector3; distance: number; target: THREE.Vector3 };
export type ModelProjection = 'perspective' | 'orthographic';
export const defaultModelFov = 42;
export type ModelMesh = THREE.Mesh<THREE.BufferGeometry, THREE.Material | THREE.Material[]>;
export type MaterialSlot = 'map' | 'normalMap' | 'roughnessMap' | 'metalnessMap' | 'emissiveMap' | 'alphaMap' | 'aoMap';
export type Surface = THREE.MeshStandardMaterial;
export const breakdownTilt = 12;
// Each selected pass ends at a labeled divider. The final strip shows the current material view.
export function channelBoundary(index: number, count: number) { return (index + 1) / (count + 1); }
type DetailNormal = { base: THREE.Texture | null; detail: ImageBitmap; strength: number };

export async function loadModel(version: Pick<Version, 'fileUrl' | 'mime'>, signal: AbortSignal) {
  const response = await fetch(version.fileUrl, { signal });
  if (!response.ok) throw new Error('无法读取 3D 模型文件。');
  const buffer = await response.arrayBuffer();
  const manager = new THREE.LoadingManager().setURLModifier(url => {
    if (/^(?:blob:|data:)/i.test(url)) return url;
    manager.itemError(url);
    return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==';
  });
  switch (version.mime) {
    case 'model/gltf-binary':
    case 'model/gltf+json': {
      const { DRACOLoader } = await import('three/addons/loaders/DRACOLoader.js');
      const draco = new DRACOLoader().setWorkerLimit(2);
      try {
        const gltf = await new GLTFLoader(manager).setDRACOLoader(draco).setMeshoptDecoder(MeshoptDecoder).parseAsync(buffer, '');
        return { object: gltf.scene, clips: gltf.animations };
      } finally { draco.dispose(); }
    }
    case 'model/fbx': {
      const object = new FBXLoader(manager).parse(buffer, '');
      return { object, clips: object.animations };
    }
    case 'model/obj':
      return { object: new OBJLoader(manager).parse(new TextDecoder().decode(buffer)), clips: [] };
    case 'model/stl': {
      const geometry = new STLLoader(manager).parse(buffer);
      const object = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: 0xadb9ca, vertexColors: Boolean(geometry.getAttribute('color')) }));
      return { object, clips: [] };
    }
    default: throw new Error('此模型格式暂无法预览。');
  }
}

function texturePattern(kind: 'uv' | 'matcap') {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const context = canvas.getContext('2d')!;
  if (kind === 'uv') {
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      context.fillStyle = (x + y) % 2 ? '#becbde' : '#546989';
      context.fillRect(x * 16, y * 16, 16, 16);
    }
  } else {
    const light = context.createRadialGradient(45, 35, 4, 64, 68, 71);
    for (const [offset, color] of [[0, '#fff3d6'], [.25, '#a1b8d5'], [.58, '#3c546e'], [.84, '#151f32'], [1, '#637c95']] as const) light.addColorStop(offset, color);
    context.fillStyle = light;
    context.fillRect(0, 0, 128, 128);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function channelMaterial(texture: THREE.Texture | null, value: number, channel: 'r' | 'g' | 'b' | 'a', invert = false) {
  const material = new THREE.MeshBasicMaterial({ color: texture ? 0xffffff : new THREE.Color().setScalar(invert ? 1 - value : value), map: texture });
  if (texture) {
    const expression = invert ? `1.0 - (texel.${channel} * ${value.toFixed(5)})` : `texel.${channel} * ${value.toFixed(5)}`;
    material.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>',
        `vec4 texel = texture2D(map, vMapUv); diffuseColor.rgb *= vec3(${expression});`);
    };
    material.customProgramCacheKey = () => expression;
  }
  return material;
}

export class ModelScene {
  readonly meshes: ModelMesh[] = [];
  readonly surfaces: Surface[] = [];
  readonly scene = new THREE.Scene();
  private readonly perspectiveCamera = new THREE.PerspectiveCamera(defaultModelFov, 1, .01, 10000);
  private readonly orthographicCamera = new THREE.OrthographicCamera();
  get camera() { return this.controls.object as THREE.PerspectiveCamera | THREE.OrthographicCamera; }
  readonly renderer: THREE.WebGLRenderer;
  readonly controls: OrbitControls;
  readonly grid: THREE.GridHelper;
  readonly ambient = new THREE.HemisphereLight(0xe0edff, 0x4f4956, 1.2);
  readonly key = new THREE.DirectionalLight(0xfff6e5, 2.4);
  readonly defaultBackground = new THREE.Color(0x313641);
  readonly mixer: THREE.AnimationMixer;
  readonly clips: THREE.AnimationClip[];
  readonly object: THREE.Object3D;
  readonly defaultEnv: THREE.WebGLRenderTarget;
  readonly size: number;
  readonly center: THREE.Vector3;
  private bounds: THREE.Box3;
  readonly original = new Map<ModelMesh, THREE.Material | THREE.Material[]>();
  readonly variants = new Map<THREE.Material, Map<DrawPass, THREE.Material>>();
  private materialDefaults = new Map<Surface, Surface>();
  private extraTextures = new Set<THREE.Texture>();
  private detailNormals = new Map<Surface, DetailNormal>();
  private selectedMaterial = new THREE.MeshBasicMaterial({ color: 0xe86a4b });
  private pulseMaterial = new THREE.MeshBasicMaterial({
    color: 0xffa06a, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  });
  private pulse?: { mesh: ModelMesh; started?: number };
  private raycaster = new THREE.Raycaster();
  private uvTexture = texturePattern('uv');
  private matcap = texturePattern('matcap');
  private sliceScene = new THREE.Scene();
  private sliceMask = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    uniforms: { start: { value: 0 }, end: { value: 1 }, slope: { value: 0 } },
    vertexShader: 'varying vec2 screen; void main() { screen = uv; gl_Position = vec4(position.xy, 0., 1.); }',
    fragmentShader: `varying vec2 screen; uniform float start; uniform float end; uniform float slope;
      void main() {
        float slice = screen.x + (screen.y - .5) * slope;
        if (slice < start || slice >= end) discard;
        gl_FragColor = vec4(0.);
      }`,
    colorWrite: false, depthTest: false, depthWrite: false, stencilWrite: true,
    stencilRef: 1, stencilFunc: THREE.AlwaysStencilFunc, stencilZPass: THREE.ReplaceStencilOp,
  }));
  private environment?: THREE.DataTexture;
  private panorama?: THREE.Texture;
  private panoramaUrl?: string;
  private backgroundVisible = false;
  private observer: ResizeObserver;
  private frame?: number;
  private previous = 0;
  private revealProgress = 0;
  private revealTarget = 0;
  private revealFrame = 0;
  private disposed = false;
  private readonly softwareRendering: boolean;
  private flipTextures: boolean;
  private environmentRequest = 0;
  private syncing = false;
  private action?: THREE.AnimationAction;
  private clipIndex = -1;
  private poseChanged?: (pose: ModelPose) => void;
  private animationChanged?: (time: number) => void;
  private ssr?: { composer: EffectComposer; pass: SSRPass; output: OutputPass };
  private ssrEnabled = false;
  pass: ModelPass = 'shaded';
  private breakdown: ModelPass[] = [];
  onBreakdownChange?: (passes: ModelPass[]) => void;
  selectedSurface?: Surface;

  constructor(canvas: HTMLCanvasElement, object: THREE.Object3D, clips: THREE.AnimationClip[], flipTextures: boolean) {
    this.object = object;
    this.clips = clips;
    this.flipTextures = flipTextures;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, stencil: true });
    const gl = this.renderer.getContext();
    const driver = gl.getExtension('WEBGL_debug_renderer_info');
    const rendererName = driver ? gl.getParameter(driver.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    this.softwareRendering = /swiftshader|llvmpipe|software|basic render|\bwarp\b/i.test(String(rendererName));
    // Refraction samples an extra render of the scene. It does not need the same resolution as the visible canvas.
    this.renderer.transmissionResolutionScale = this.softwareRendering ? .35 : .65;
    this.sliceMask.frustumCulled = false;
    this.sliceScene.add(this.sliceMask);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.shadowMap.enabled = false;
    this.controls = new OrbitControls(this.perspectiveCamera, canvas);
    this.controls.enableDamping = true;
    this.controls.addEventListener('change', () => {
      this.requestRender();
      if (!this.syncing) this.poseChanged?.(this.pose());
    });
    const box = new THREE.Box3().setFromObject(object);
    if (box.isEmpty()) {
      this.controls.dispose(); this.renderer.dispose();
      throw new Error('模型中没有可预览的几何体。');
    }
    this.bounds = box;
    this.center = box.getCenter(new THREE.Vector3());
    this.size = Math.max(box.getSize(new THREE.Vector3()).length(), .001);
    this.grid = new THREE.GridHelper(this.size * 2, 16, 0x7788a3, 0x536074);
    this.grid.position.set(this.center.x, box.min.y, this.center.z);
    this.key.castShadow = true;
    this.key.shadow.camera.left = this.key.shadow.camera.bottom = -this.size;
    this.key.shadow.camera.right = this.key.shadow.camera.top = this.size;
    this.key.shadow.camera.far = this.size * 8;
    this.key.target.position.copy(this.center);
    this.setLightAngle(40);
    this.scene.add(object, this.grid, this.ambient, this.key, this.key.target);
    this.scene.background = this.defaultBackground;
    const converted = new Map<THREE.Material, Surface>();
    const surfaceFor = (material: THREE.Material) => {
      const source = material as THREE.MeshPhongMaterial;
      if (!source.isMeshPhongMaterial) return material;
      const saved = converted.get(source);
      if (saved) return saved;
      const surface = new THREE.MeshStandardMaterial({ name: source.name, color: source.color, map: source.map,
        emissive: source.emissive, emissiveMap: source.emissiveMap, emissiveIntensity: source.emissiveIntensity,
        normalMap: source.normalMap, normalScale: source.normalScale, bumpMap: source.bumpMap, bumpScale: source.bumpScale,
        alphaMap: source.alphaMap, transparent: source.transparent, opacity: source.opacity, side: source.side,
        vertexColors: source.vertexColors, roughness: Math.sqrt(2 / (source.shininess + 2)) });
      converted.set(source, surface);
      source.dispose();
      return surface;
    };
    object.traverse(part => {
      if (!(part as ModelMesh).isMesh) return;
      const mesh = part as ModelMesh;
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(surfaceFor) : surfaceFor(mesh.material);
      mesh.castShadow = mesh.receiveShadow = true;
      this.meshes.push(mesh);
      this.original.set(mesh, mesh.material);
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        if (!this.surfaces.includes(material as Surface)) {
          const surface = material as Surface;
          this.surfaces.push(surface);
          this.materialDefaults.set(surface, surface.clone());
        }
      }
    });
    const studio = new RoomEnvironment();
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.defaultEnv = pmrem.fromScene(studio, 0, .1, 100, { size: this.softwareRendering ? 64 : 128 });
    studio.dispose();
    pmrem.dispose();
    this.scene.environment = this.defaultEnv.texture;
    this.mixer = new THREE.AnimationMixer(object);
    this.mixer.addEventListener('finished', () => this.animationChanged?.(this.action?.time ?? 0));
    if (canvas.clientWidth && canvas.clientHeight) this.perspectiveCamera.aspect = canvas.clientWidth / canvas.clientHeight;
    this.resetCamera();
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(canvas);
    this.resize();
    this.requestRender();
  }

  private resize() {
    const { clientWidth, clientHeight } = this.renderer.domElement;
    if (!clientWidth || !clientHeight) return;
    const pose = this.pose();
    this.perspectiveCamera.aspect = clientWidth / clientHeight;
    this.updateProjection();
    this.controls.maxDistance = this.size * 25 * this.fitScale();
    this.setPose(pose);
    const budget = this.softwareRendering ? 520_000 : 1_500_000;
    const ratio = Math.min(devicePixelRatio, this.softwareRendering ? 1 : 2, Math.sqrt(budget / (clientWidth * clientHeight)));
    this.renderer.setDrawingBufferSize(clientWidth, clientHeight, ratio);
    this.ssr?.composer.setSize(clientWidth, clientHeight);
    this.requestRender();
  }

  private fitScale() { return 1 / Math.min(1, this.perspectiveCamera.aspect); }

  private halfFov() { return Math.tan(THREE.MathUtils.degToRad(this.perspectiveCamera.fov / 2)); }

  private updateProjection() {
    const ortho = this.orthographicCamera;
    ortho.top = this.size * this.fitScale() * this.halfFov();
    ortho.bottom = -ortho.top;
    ortho.right = ortho.top * this.perspectiveCamera.aspect;
    ortho.left = -ortho.right;
    ortho.near = this.perspectiveCamera.near;
    ortho.far = this.perspectiveCamera.far;
    ortho.updateProjectionMatrix();
    this.perspectiveCamera.updateProjectionMatrix();
  }

  setCameraSettings(projection: ModelProjection, fov: number) {
    const pose = this.pose();
    const previousZoom = this.halfFov();
    const next = projection === 'orthographic' ? this.orthographicCamera : this.perspectiveCamera;
    if (this.camera !== next) {
      pose.distance *= previousZoom / Math.tan(THREE.MathUtils.degToRad(fov / 2));
      this.controls.object = next;
      this.controls.minZoom = 1 / 25;
      this.controls.maxZoom = 20;
    }
    this.perspectiveCamera.fov = fov;
    this.updateProjection();
    this.setPose(pose);
  }

  onPose(callback?: (pose: ModelPose) => void) { this.poseChanged = callback; }
  setBreakdown(passes: ModelPass[]) {
    const target = passes.length > 1 ? 1 : 0;
    if (target && this.breakdown !== passes) {
      this.breakdown = passes;
      this.onBreakdownChange?.(passes);
    }
    if (this.revealTarget !== target) {
      this.revealTarget = target;
      this.revealFrame = performance.now();
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) this.revealProgress = target;
    }
    this.requestRender();
  }
  pose(): ModelPose {
    const offset = this.camera.position.clone().sub(this.controls.target);
    return { direction: offset.normalize(), distance: this.camera === this.orthographicCamera ? 1 / this.camera.zoom :
      this.camera.position.distanceTo(this.controls.target) / (this.size * this.fitScale()),
      target: this.controls.target.clone().sub(this.center).divideScalar(this.size) };
  }

  setPose(pose: ModelPose) {
    this.syncing = true;
    this.controls.target.copy(pose.target).multiplyScalar(this.size).add(this.center);
    const orthographic = this.camera === this.orthographicCamera;
    if (orthographic) {
      this.camera.zoom = 1 / pose.distance;
      this.camera.updateProjectionMatrix();
    }
    this.camera.position.copy(pose.direction).multiplyScalar(this.size * (orthographic ? 4 : pose.distance * this.fitScale())).add(this.controls.target);
    this.controls.update();
    this.syncing = false;
    this.requestRender();
  }

  resetCamera(direction = new THREE.Vector3(.7, .45, 1)) {
    this.perspectiveCamera.near = this.size / 350;
    this.perspectiveCamera.far = this.size * 350;
    this.updateProjection();
    this.controls.minDistance = this.size * .05;
    this.controls.maxDistance = this.size * 25 * this.fitScale();
    direction.normalize();
    const right = this.camera.up.clone().cross(direction).normalize();
    const up = direction.clone().cross(right);
    const safeHalfHeight = this.halfFov() * .82;
    const safeHalfWidth = safeHalfHeight * this.perspectiveCamera.aspect;
    const corner = new THREE.Vector3();
    const { min, max } = this.bounds;
    let distance = this.size * .5;
    for (const x of [min.x, max.x]) for (const y of [min.y, max.y]) for (const z of [min.z, max.z]) {
      corner.set(x, y, z).sub(this.center);
      distance = Math.max(distance, (this.camera === this.perspectiveCamera ? corner.dot(direction) : 0) +
        Math.max(Math.abs(corner.dot(right)) / safeHalfWidth, Math.abs(corner.dot(up)) / safeHalfHeight));
    }
    this.setPose({ direction, distance: distance / (this.size * this.fitScale()), target: new THREE.Vector3() });
    this.poseChanged?.(this.pose());
  }

  pick(x: number, y: number) {
    const area = this.renderer.domElement.getBoundingClientRect();
    if (!area.width || !area.height) return;
    this.raycaster.setFromCamera(new THREE.Vector2(
      (x - area.left) / area.width * 2 - 1,
      1 - (y - area.top) / area.height * 2,
    ), this.camera);
    return this.raycaster.intersectObjects(this.meshes.filter(mesh => mesh.visible), false)
      .find(hit => {
        for (let node = hit.object.parent; node; node = node.parent) if (!node.visible) return false;
        return true;
      })?.object as ModelMesh | undefined;
  }

  focusMesh(mesh: ModelMesh) {
    const bounds = new THREE.Box3().setFromObject(mesh, true);
    if (bounds.isEmpty()) return;
    const target = bounds.getCenter(new THREE.Vector3()).sub(this.center).divideScalar(this.size);
    const distance = Math.max(.12, bounds.getSize(new THREE.Vector3()).length() / this.size * 1.55);
    this.setPose({ direction: this.pose().direction, target, distance });
    this.poseChanged?.(this.pose());
  }

  setLightAngle(angle: number) {
    const radians = THREE.MathUtils.degToRad(angle);
    this.key.position.set(Math.cos(radians) * 2, 2.3, Math.sin(radians) * 2).multiplyScalar(this.size).add(this.center);
  }

  async setEnvironment(source?: File | string) {
    const request = ++this.environmentRequest;
    const buffer = typeof source === 'string' ? await fetch(source).then(response => {
      if (!response.ok) throw new Error('无法加载内置 HDRI。');
      return response.arrayBuffer();
    }) : await source?.arrayBuffer();
    if (this.disposed || request !== this.environmentRequest) return;
    const next = buffer ? new HDRLoader().createDataTexture(buffer) : undefined;
    if (next) next.mapping = THREE.EquirectangularReflectionMapping;
    this.environment?.dispose();
    this.environment = next;
    this.scene.environment = next ?? this.defaultEnv.texture;
    this.updateBackground();
  }

  showEnvironment(visible: boolean, background = '#313641', panoramaUrl?: string) {
    this.defaultBackground.set(background);
    this.backgroundVisible = visible;
    const url = visible ? panoramaUrl : undefined;
    if (url !== this.panoramaUrl) {
      this.panoramaUrl = url;
      this.panorama?.dispose();
      this.panorama = undefined;
      if (url) {
        const texture = new THREE.TextureLoader().load(url, () => {
          if (!this.disposed && this.panorama === texture) this.updateBackground();
        });
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.mapping = THREE.EquirectangularReflectionMapping;
        this.panorama = texture;
      }
    }
    this.updateBackground();
  }

  private updateBackground() {
    const texture = this.panorama?.image ? this.panorama : this.environment;
    this.scene.background = this.backgroundVisible && texture ? texture : this.defaultBackground;
    this.requestRender();
  }
  rotateEnvironment(degrees: number) { this.scene.environmentRotation.y = this.scene.backgroundRotation.y = THREE.MathUtils.degToRad(degrees); }

  async reflections(enabled: boolean) {
    this.ssrEnabled = enabled;
    this.requestRender();
    if (!enabled || this.ssr) return;
    const [{ EffectComposer }, { SSRPass }, { OutputPass }] = await Promise.all([
      import('three/addons/postprocessing/EffectComposer.js'), import('three/addons/postprocessing/SSRPass.js'),
      import('three/addons/postprocessing/OutputPass.js'),
    ]);
    if (this.disposed || !this.ssrEnabled || this.ssr) return;
    const { clientWidth, clientHeight } = this.renderer.domElement;
    const composer = new EffectComposer(this.renderer);
    const pass = new SSRPass({ renderer: this.renderer, scene: this.scene, camera: this.perspectiveCamera, width: clientWidth, height: clientHeight,
      selects: this.meshes, groundReflector: null });
    pass.resolutionScale = .5;
    pass.maxDistance = this.size * 2;
    pass.thickness = this.size * .016;
    const output = new OutputPass();
    composer.addPass(pass);
    composer.addPass(output);
    this.ssr = { composer, pass, output };
    this.requestRender();
  }

  chooseClip(index: number, callback: (time: number) => void) {
    this.mixer.stopAllAction();
    this.clipIndex = index;
    this.animationChanged = callback;
    this.action = this.clips[index] && this.mixer.clipAction(this.clips[index]).reset().play();
    if (this.action) this.action.paused = true;
    callback(0);
    this.requestRender();
  }

  play(playing: boolean) {
    if (!this.action) return;
    this.action.paused = !playing;
    this.requestRender();
  }
  seek(time: number) {
    if (!this.action) return;
    this.action.time = THREE.MathUtils.clamp(time, 0, this.clips[this.clipIndex].duration);
    this.mixer.update(0);
    this.animationChanged?.(this.action.time);
    this.requestRender();
  }

  async materialTexture(surface: Surface, slot: MaterialSlot, file?: File) {
    const source = slot === 'normalMap' ? this.detailNormals.get(surface)?.base ?? surface[slot] : surface[slot];
    let texture: THREE.Texture | null = null;
    if (file) {
      const bitmap = await createImageBitmap(file);
      if (this.disposed) { bitmap.close(); return; }
      const flipped = source?.userData.gamesparkerFlipY ?? (source?.flipY || (!source && this.flipTextures));
      const image = document.createElement('canvas');
      const scale = Math.min(1, this.renderer.capabilities.maxTextureSize / Math.max(bitmap.height, bitmap.width));
      image.width = Math.max(1, Math.floor(bitmap.width * scale));
      image.height = Math.max(1, Math.floor(bitmap.height * scale));
      const context = image.getContext('2d')!;
      if (flipped) { context.translate(0, image.height); context.scale(1, -1); }
      context.drawImage(bitmap, 0, 0, image.width, image.height);
      bitmap.close();
      texture = source?.clone() ?? new THREE.Texture();
      texture.source = new THREE.Source(image);
      texture.flipY = false;
      texture.userData = { ...texture.userData, gamesparkerFlipY: flipped };
      texture.needsUpdate = true;
      texture.colorSpace = slot === 'map' || slot === 'emissiveMap' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      this.extraTextures.add(texture);
    }
    if (slot === 'normalMap') this.clearDetailNormal(surface);
    const old = surface[slot];
    surface[slot] = texture;
    surface.needsUpdate = true;
    if (old && this.extraTextures.delete(old)) { old.dispose(); if (old.image instanceof ImageBitmap) old.image.close(); }
    this.invalidate(surface);
  }

  detailNormalStrength(surface: Surface) { return this.detailNormals.get(surface)?.strength; }

  async detailNormal(surface: Surface, file: File) {
    const old = this.detailNormals.get(surface);
    const bitmap = await createImageBitmap(file);
    if (this.disposed) { bitmap.close(); return; }
    const base = old ? old.base : surface.normalMap;
    old?.detail.close();
    this.detailNormals.set(surface, { base, detail: bitmap, strength: old?.strength ?? 1 });
    this.blendDetailNormal(surface, old?.strength ?? 1);
  }

  clearDetailNormal(surface: Surface) {
    const active = this.detailNormals.get(surface);
    if (!active) return;
    active.detail.close();
    this.detailNormals.delete(surface);
    if (surface.normalMap && this.extraTextures.delete(surface.normalMap)) surface.normalMap.dispose();
    surface.normalMap = active.base;
    surface.needsUpdate = true;
    this.invalidate(surface);
  }

  blendDetailNormal(surface: Surface, strength: number) {
    const active = this.detailNormals.get(surface);
    if (!active) return;
    const source = active.base?.image as CanvasImageSource | undefined;
    const originalSize = active.base?.image as { width?: number; height?: number } | undefined;
    const width = Math.min(originalSize?.width ?? active.detail.width, 1024);
    const height = Math.min(originalSize?.height ?? active.detail.height, 1024);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    context.fillStyle = '#8080ff';
    context.fillRect(0, 0, width, height);
    if (source) context.drawImage(source, 0, 0, width, height);
    const base = context.getImageData(0, 0, width, height);
    context.clearRect(0, 0, width, height);
    context.drawImage(active.detail, 0, 0, width, height);
    const detail = context.getImageData(0, 0, width, height).data;
    for (let offset = 0; offset < base.data.length; offset += 4) {
      const x = (base.data[offset] - 128) + (detail[offset] - 128) * strength;
      const y = (base.data[offset + 1] - 128) + (detail[offset + 1] - 128) * strength;
      const z = Math.max(1, (base.data[offset + 2] - 128) * (1 + (detail[offset + 2] / 255 - 1) * strength));
      const scale = 127 / Math.hypot(x, y, z);
      base.data[offset] = 128 + x * scale;
      base.data[offset + 1] = 128 + y * scale;
      base.data[offset + 2] = 128 + z * scale;
    }
    context.putImageData(base, 0, 0);
    const texture = new THREE.CanvasTexture(canvas);
    texture.flipY = active.base?.flipY ?? this.flipTextures;
    if (active.base) {
      texture.offset.copy(active.base.offset); texture.repeat.copy(active.base.repeat);
      texture.rotation = active.base.rotation; texture.channel = active.base.channel;
      texture.wrapS = active.base.wrapS; texture.wrapT = active.base.wrapT;
    }
    if (surface.normalMap && surface.normalMap !== active.base && this.extraTextures.delete(surface.normalMap)) surface.normalMap.dispose();
    this.extraTextures.add(texture);
    surface.normalMap = texture;
    surface.needsUpdate = true;
    active.strength = strength;
    this.invalidate(surface);
  }

  invalidate(surface: THREE.Material) {
    this.variants.get(surface)?.forEach(material => material.dispose());
    this.variants.delete(surface);
    this.requestRender();
  }

  resetMaterial(surface: Surface) {
    const initial = this.materialDefaults.get(surface);
    if (!initial) return;
    this.clearDetailNormal(surface);
    for (const texture of Object.values(surface)) {
      if (texture instanceof THREE.Texture && this.extraTextures.delete(texture)) texture.dispose();
    }
    surface.copy(initial);
    surface.needsUpdate = true;
    this.invalidate(surface);
  }

  async exportModel() {
    const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
    const model = await new GLTFExporter().parseAsync(this.object, { binary: true, onlyVisible: false, animations: this.clips, maxTextureSize: 4096 });
    if (!(model instanceof ArrayBuffer)) throw new Error('无法生成 GLB。');
    return new Blob([model], { type: 'model/gltf-binary' });
  }

  private materialFor(material: THREE.Material, pass: DrawPass) {
    if (pass === 'shaded') return material;
    let saved = this.variants.get(material);
    if (!saved) { saved = new Map(); this.variants.set(material, saved); }
    const existing = saved.get(pass);
    if (existing) return existing;
    const surface = material as Surface;
    let variant: THREE.Material;
    switch (pass) {
      case 'wire-fill': variant = new THREE.MeshBasicMaterial({ color: 0xb8c8d7, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }); break;
      case 'wireframe': variant = new THREE.MeshBasicMaterial({ color: 0x26374d, wireframe: true }); break;
      case 'uv': variant = new THREE.MeshBasicMaterial({ map: this.uvTexture }); break;
      case 'id': variant = new THREE.MeshBasicMaterial({ color: new THREE.Color().setHSL((this.surfaces.indexOf(surface) * .618 + .12) % 1, .67, .53) }); break;
      case 'base': variant = new THREE.MeshBasicMaterial({ map: surface.map ?? null, color: surface.color ?? 0xffffff, vertexColors: surface.vertexColors }); break;
      case 'normal': variant = new THREE.MeshNormalMaterial({ normalMap: surface.normalMap ?? null, normalScale: surface.normalScale }); break;
      case 'roughness': variant = channelMaterial(surface.roughnessMap ?? null, surface.roughness ?? .5, 'g'); break;
      case 'glossiness': variant = channelMaterial(surface.roughnessMap ?? null, surface.roughness ?? .5, 'g', true); break;
      case 'metalness': variant = channelMaterial(surface.metalnessMap ?? null, surface.metalness ?? 0, 'b'); break;
      case 'opacity': variant = channelMaterial(surface.alphaMap ?? surface.map ?? null, surface.opacity, surface.alphaMap ? 'g' : 'a'); break;
      case 'emissive': variant = new THREE.MeshBasicMaterial({ map: surface.emissiveMap ?? null,
        color: surface.emissive?.clone().multiplyScalar(surface.emissiveIntensity) ?? 0x000000 }); break;
      case 'matcap': variant = new THREE.MeshMatcapMaterial({ matcap: this.matcap, normalMap: surface.normalMap ?? null }); break;
      case 'specular': variant = new THREE.MeshBasicMaterial({ color: (surface.color?.clone() ?? new THREE.Color(1, 1, 1))
        .lerp(new THREE.Color(.04, .04, .04), 1 - (surface.metalness ?? 0)) }); break;
    }
    variant.side = material.side;
    variant.toneMapped = false;
    saved.set(pass, variant);
    return variant;
  }

  private assignPass(pass: DrawPass) {
    const output = (item: THREE.Material) => item === this.selectedSurface ? this.selectedMaterial : this.materialFor(item, pass);
    for (const [mesh, material] of this.original) {
      mesh.material = Array.isArray(material) ? material.map(output) : output(material);
    }
  }

  highlightMesh(mesh?: ModelMesh) {
    this.pulse = mesh ? { mesh } : undefined;
    this.requestRender();
  }

  private renderHighlight() {
    if (!this.pulse) return;
    const now = performance.now();
    this.pulse.started ??= now;
    const { mesh, started } = this.pulse;
    const progress = (now - started) / 1000;
    if (progress >= 1) { this.pulse = undefined; return; }
    this.requestRender();
    const material = mesh.material;
    const background = this.scene.background;
    const cameraMask = this.camera.layers.mask;
    const meshMask = mesh.layers.mask;
    if (!(cameraMask & meshMask)) return;
    this.pulseMaterial.opacity = .8 * (1 - progress);
    this.pulseMaterial.side = (Array.isArray(material) ? material[0] : material)?.side ?? THREE.FrontSide;
    mesh.material = this.pulseMaterial;
    this.renderer.autoClear = false;
    this.scene.background = null;
    mesh.layers.set(31);
    this.camera.layers.set(31);
    try { this.renderer.render(this.scene, this.camera); }
    finally {
      mesh.material = material;
      mesh.layers.mask = meshMask;
      this.camera.layers.mask = cameraMask;
      this.scene.background = background;
      this.renderer.autoClear = true;
    }
  }

  private renderModel(pass: ModelPass, stencil = false) {
    for (const layer of pass === 'wireframe' ? ['wire-fill', 'wireframe'] as const : [pass]) {
      this.assignPass(layer);
      if (!stencil) {
        this.renderer.render(this.scene, this.camera);
        continue;
      }
      const materials = new Set(this.meshes.flatMap(mesh => mesh.material));
      const state = [...materials].map(material => ({
        material, stencilWrite: material.stencilWrite, stencilFunc: material.stencilFunc, stencilRef: material.stencilRef,
      }));
      for (const { material } of state) {
        material.stencilWrite = true;
        material.stencilFunc = THREE.EqualStencilFunc;
        material.stencilRef = 1;
      }
      try { this.renderer.render(this.scene, this.camera); }
      finally {
        for (const { material, ...initial } of state) Object.assign(material, initial);
      }
    }
  }

  private renderSlices(passes: ModelPass[]) {
    const renderer = this.renderer;
    const { background } = this.scene;
    const showGrid = this.grid.visible;
    const showObject = this.object.visible;
    this.object.visible = false;
    try { renderer.render(this.scene, this.camera); }
    finally { this.object.visible = showObject; }
    this.grid.visible = false;
    this.scene.background = null;
    renderer.autoClear = false;
    try {
      if (passes.length === 1) {
        this.renderModel(passes[0]);
        return;
      }
      const mask = this.sliceMask.material.uniforms;
      const size = renderer.getSize(new THREE.Vector2());
      mask.slope.value = Math.tan(THREE.MathUtils.degToRad(breakdownTilt)) / this.perspectiveCamera.aspect;
      const overhang = Math.abs(mask.slope.value) / 2;
      const offset = -((1 - this.revealProgress) ** 3) * (1 + 2 * overhang);
      this.renderer.domElement.parentElement?.style.setProperty('--model-slice-offset', offset * 100 + '%');
      renderer.setScissorTest(true);
      const paint = (pass: ModelPass, start: number, end: number) => {
        const left = Math.max(0, Math.floor((start - overhang) * size.x));
        const right = Math.min(size.x, Math.ceil((end + overhang) * size.x));
        if (left >= right) return;
        renderer.setScissor(left, 0, right - left, size.y);
        renderer.clearStencil();
        mask.start.value = start;
        mask.end.value = end;
        renderer.render(this.sliceScene, this.camera);
        this.renderModel(pass, true);
      };
      const boundary = (index: number) => channelBoundary(index, passes.length) + overhang + offset;
      const sweepEdge = boundary(passes.length - 1);
      paint(this.pass, sweepEdge, 2 + overhang);
      for (const [index, pass] of passes.entries()) {
        const start = index === 0 ? -1 - overhang : boundary(index - 1);
        paint(pass, start, boundary(index));
      }
    } finally {
      renderer.setScissorTest(false);
      renderer.autoClear = true;
      this.grid.visible = showGrid;
      this.scene.background = background;
    }
  }

  private render(useEffects = true) {
    try {
      if (this.breakdown.length > 1) {
        this.renderSlices(this.breakdown);
      } else {
        const pass = this.breakdown[0] ?? this.pass;
        if (useEffects && this.ssrEnabled && this.ssr && pass === 'shaded' && this.camera === this.perspectiveCamera) {
          this.assignPass(pass);
          this.ssr.composer.render();
        } else if (pass === 'wireframe') this.renderSlices([pass]);
        else this.renderModel(pass);
      }
      if (useEffects) this.renderHighlight();
    } finally {
      for (const [mesh, material] of this.original) mesh.material = material;
    }
  }

  requestRender() {
    if (!this.disposed && this.frame === undefined) this.frame = requestAnimationFrame(this.draw);
  }

  private draw = (time: number) => {
    this.frame = undefined;
    const delta = this.previous ? Math.min((time - this.previous) / 1000, .1) : 0;
    this.previous = time;
    if (this.action && !this.action.paused) {
      this.mixer.update(delta);
      if (time % 100 < Math.max(delta * 1000, 1)) this.animationChanged?.(this.action.time);
    }
    this.controls.update(delta);
    if (this.revealProgress !== this.revealTarget) {
      const duration = this.revealTarget ? 480 : 320;
      // Keep a slow WebGL frame from skipping the entire sweep.
      const step = THREE.MathUtils.clamp((time - this.revealFrame) / duration, 0, .25);
      this.revealFrame = time;
      this.revealProgress = this.revealTarget ? Math.min(1, this.revealProgress + step) : Math.max(0, this.revealProgress - step);
      if (this.revealProgress !== this.revealTarget) this.requestRender();
    }
    if (!this.revealTarget && this.revealProgress === 0 && this.breakdown.length) {
      this.breakdown = [];
      this.renderer.domElement.parentElement?.style.removeProperty('--model-slice-offset');
      this.onBreakdownChange?.(this.breakdown);
    }
    this.render();
    if (this.controls.autoRotate || (this.action && !this.action.paused)) this.requestRender();
    if (this.frame === undefined) this.previous = 0;
  };

  capture() {
    this.render();
    return new Promise<Blob | null>(resolve => this.renderer.domElement.toBlob(resolve));
  }

  catalogPictures() {
    const previous = { pose: this.pose(), pass: this.pass, breakdown: this.breakdown, grid: this.grid.visible, aspect: this.perspectiveCamera.aspect };
    const restoredSize = this.renderer.getSize(new THREE.Vector2());
    this.renderer.setSize(320, 320, false);
    this.perspectiveCamera.aspect = 1;
    this.updateProjection();
    this.pass = 'shaded';
    this.breakdown = [];
    this.grid.visible = false;
    try {
      return [[.65, .35, 1], [0, 0, 1], [-1, .24, -.7]].map(direction => {
        this.setPose({ direction: new THREE.Vector3(...direction).normalize(), distance: 1.6, target: new THREE.Vector3() });
        this.render(false);
        return this.renderer.domElement.toDataURL('image/jpeg', .87).split(',', 2)[1];
      });
    } finally {
      this.pass = previous.pass;
      this.breakdown = previous.breakdown;
      this.grid.visible = previous.grid;
      this.perspectiveCamera.aspect = previous.aspect;
      this.updateProjection();
      this.setPose(previous.pose);
      this.renderer.setSize(restoredSize.x, restoredSize.y, false);
      this.render();
    }
  }

  dispose() {
    this.disposed = true;
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.observer.disconnect();
    this.controls.dispose();
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.object);
    this.defaultEnv.dispose();
    this.ssr?.pass.dispose();
    this.ssr?.output.dispose();
    this.ssr?.composer.dispose();
    this.environment?.dispose();
    this.panorama?.dispose();
    this.uvTexture.dispose();
    this.matcap.dispose();
    this.sliceMask.geometry.dispose();
    this.sliceMask.material.dispose();
    this.selectedMaterial.dispose();
    this.pulseMaterial.dispose();
    this.variants.forEach(variants => variants.forEach(material => material.dispose()));
    this.detailNormals.forEach(item => item.detail.close());
    const textures = new Set(this.extraTextures);
    for (const material of this.materialDefaults.values()) {
      for (const value of Object.values(material)) if (value instanceof THREE.Texture) textures.add(value);
      material.dispose();
    }
    for (const material of this.surfaces) {
      for (const value of Object.values(material)) if (value instanceof THREE.Texture) textures.add(value);
      material.dispose();
    }
    for (const texture of textures) {
      texture.dispose();
      if (texture.image instanceof ImageBitmap) texture.image.close();
    }
    this.meshes.forEach(mesh => mesh.geometry.dispose());
    this.grid.geometry.dispose();
    (this.grid.material as THREE.Material).dispose();
    this.key.shadow.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}

export async function renderModelPictures(version: Pick<Version, 'fileUrl' | 'mime'>) {
  const { object, clips } = await loadModel(version, AbortSignal.timeout(30_000));
  const canvas = document.createElement('canvas');
  canvas.className = 'model-catalog-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.append(canvas);
  let scene: ModelScene | undefined;
  try {
    scene = new ModelScene(canvas, object, clips, !version.mime.includes('gltf'));
    return scene.catalogPictures();
  } finally {
    scene?.dispose();
    canvas.remove();
  }
}
