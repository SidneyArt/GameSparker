import { chromaKeyEdgeParameters, chromaKeyParameters, type ImageChromaKeyOptions } from './chroma-key.ts';
import { seekVideo, waitForVideo } from './video-source.ts';

const unsupported = '当前浏览器无法导出带透明通道的 WebM。';
const encodingError = '无法编码透明视频。';

const vertexSource = `#version 300 es
out vec2 uv;
void main() {
  vec2 pos = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(pos * 2.0 - 1.0, 0, 1);
  uv = vec2(pos.x, 1.0 - pos.y);
}`;

const fboVertexSource = `#version 300 es
out vec2 uv;
void main() {
  vec2 pos = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(pos * 2.0 - 1.0, 0, 1);
  uv = pos;
}`;

const fragmentSource = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 result;
uniform sampler2D source;
uniform vec3 keyColor;
uniform float cutoff;
uniform float feather;
uniform vec2 texelSize;
uniform int edgeMode;
uniform int edgeWidth;
uniform vec3 edgeColor;

float computeMatte(vec4 pixel) {
  float distanceFromKey = distance(pixel.rgb, keyColor) / sqrt(3.0);
  float mask = distanceFromKey <= cutoff ? 0.0 : (feather > 0.0 ? smoothstep(cutoff, cutoff + feather, distanceFromKey) : 1.0);
  return pixel.a * mask;
}

float sampleMatte(vec2 coord, out vec4 pixel) {
  if (coord.x < 0.0 || coord.x > 1.0 || coord.y < 0.0 || coord.y > 1.0) {
    pixel = vec4(0.0);
    return 0.0;
  }
  pixel = texture(source, coord);
  return computeMatte(pixel);
}

void main() {
  vec4 pixel = texture(source, uv);
  float matte = computeMatte(pixel);

  if (edgeMode == 0) {
    result = vec4(matte == 0.0 ? vec3(0.0) : pixel.rgb, matte);
    return;
  }

  if (edgeMode == 1) {
    if (matte == 0.0) { result = vec4(0.0); return; }
    vec3 origDiff = pixel.rgb - keyColor;
    vec3 bestColor = pixel.rgb;
    float bestCoverage = 1.0;
    float bestErr = (14.0 / 255.0) * (14.0 / 255.0);
    bool found = false;
    for (int dy = -1; dy <= 1; dy++) {
      for (int dx = -1; dx <= 1; dx++) {
        if (dx == 0 && dy == 0) continue;
        vec4 outPx;
        float outMatte = sampleMatte(uv - vec2(float(dx), float(dy)) * texelSize, outPx);
        if (outMatte > 0.0 || outPx.a == 0.0) continue;
        for (int s = 1; s <= 2; s++) {
          vec4 inPx;
          float inMatte = sampleMatte(uv + vec2(float(dx * s), float(dy * s)) * texelSize, inPx);
          if (inMatte == 0.0) break;
          if (abs(inMatte - inPx.a) > 0.004) continue;
          vec3 inDiff = inPx.rgb - keyColor;
          float lenSq = dot(inDiff, inDiff);
          if (lenSq < (32.0 / 255.0) * (32.0 / 255.0)) continue;
          float mixVal = dot(origDiff, inDiff) / lenSq;
          if (mixVal <= 0.0 || mixVal > 0.88) continue;
          vec3 errVec = origDiff - mixVal * inDiff;
          float err = dot(errVec, errVec);
          if (err >= bestErr) continue;
          bestErr = err;
          bestColor = inPx.rgb;
          bestCoverage = mixVal;
          found = true;
        }
      }
    }
    if (!found) { result = vec4(pixel.rgb, matte); return; }
    float nextAlpha = feather > 0.0 ? min(matte, pixel.a * bestCoverage) : (bestCoverage >= 0.5 ? matte : 0.0);
    result = nextAlpha == 0.0 ? vec4(0.0) : vec4(bestColor, nextAlpha);
    return;
  }

  if (matte < 0.5) { result = vec4(0.0); return; }
  bool isEdge = false;
  int r2 = edgeWidth * edgeWidth;
  for (int dy = -16; dy <= 16; dy++) {
    if (abs(dy) > edgeWidth) continue;
    for (int dx = -16; dx <= 16; dx++) {
      if (dx * dx + dy * dy > r2) continue;
      if (dx == 0 && dy == 0) continue;
      vec4 nPx;
      if (sampleMatte(uv + vec2(float(dx), float(dy)) * texelSize, nPx) < 0.5) {
        isEdge = true;
        break;
      }
    }
    if (isEdge) break;
  }

  if (edgeMode == 2) {
    result = isEdge ? vec4(0.0) : vec4(pixel.rgb, 1.0);
  } else if (edgeMode == 3) {
    result = isEdge ? vec4(edgeColor, 1.0) : vec4(pixel.rgb, 1.0);
  } else {
    result = vec4(pixel.rgb, isEdge ? 0.5 : 1.0);
  }
}`;

const neighborFragmentSource = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 result;
uniform sampler2D pass1;
uniform vec2 texelSize;
uniform int edgeWidth;

void main() {
  vec4 center = texture(pass1, uv);
  if (center.a < 0.25) { result = vec4(0.0); return; }
  if (center.a > 0.75) { result = vec4(center.rgb, 1.0); return; }
  int reach = min(edgeWidth * 2, 16);
  int reachSq = reach * reach;
  int bestDistSq = reachSq + 1;
  vec3 bestColor = center.rgb;
  bool found = false;
  for (int dy = -16; dy <= 16; dy++) {
    if (abs(dy) > reach) continue;
    for (int dx = -16; dx <= 16; dx++) {
      int distSq = dx * dx + dy * dy;
      if (distSq == 0 || distSq > reachSq || distSq >= bestDistSq) continue;
      vec2 coord = uv + vec2(float(dx), float(dy)) * texelSize;
      if (coord.x < 0.0 || coord.x > 1.0 || coord.y < 0.0 || coord.y > 1.0) continue;
      vec4 donor = texture(pass1, coord);
      if (donor.a > 0.75) {
        bestDistSq = distSq;
        bestColor = donor.rgb;
        found = true;
      }
    }
  }
  result = vec4(found ? bestColor : center.rgb, 1.0);
}`;

function createShaderProgram(gl: WebGL2RenderingContext, vSrc: string, fSrc: string) {
  const program = gl.createProgram();
  if (!program) throw new Error('无法初始化视频去底预览。');
  function compile(kind: number, source: string) {
    const shader = gl.createShader(kind)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program!, shader);
    return shader;
  }
  const vertex = compile(gl.VERTEX_SHADER, vSrc);
  const fragment = compile(gl.FRAGMENT_SHADER, fSrc);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    throw new Error('无法初始化视频去底预览。');
  }
  return program;
}

export function videoChromaRenderer(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: false, preserveDrawingBuffer: true });
  if (!gl) throw new Error('无法初始化视频去底预览。');
  const context = gl;
  const program1 = createShaderProgram(gl, vertexSource, fragmentSource);
  let program2: WebGLProgram | undefined;
  try {
    program2 = createShaderProgram(gl, fboVertexSource, neighborFragmentSource);
  } catch (error) {
    gl.deleteProgram(program1);
    throw error;
  }
  const sourceTexture = gl.createTexture();
  let pass1Texture: WebGLTexture | null = null;
  let pass1Fbo: WebGLFramebuffer | null = null;
  let fboWidth = 0;
  let fboHeight = 0;

  function configureTexture(tex: WebGLTexture, filter: number) {
    context.bindTexture(context.TEXTURE_2D, tex);
    context.texParameteri(context.TEXTURE_2D, context.TEXTURE_MIN_FILTER, filter);
    context.texParameteri(context.TEXTURE_2D, context.TEXTURE_MAG_FILTER, filter);
    context.texParameteri(context.TEXTURE_2D, context.TEXTURE_WRAP_S, context.CLAMP_TO_EDGE);
    context.texParameteri(context.TEXTURE_2D, context.TEXTURE_WRAP_T, context.CLAMP_TO_EDGE);
  }

  function ensureIntermediate(width: number, height: number) {
    if (pass1Fbo && pass1Texture && fboWidth === width && fboHeight === height) return;
    if (!pass1Texture) pass1Texture = context.createTexture();
    if (!pass1Fbo) pass1Fbo = context.createFramebuffer();
    if (!pass1Texture || !pass1Fbo) throw new Error('无法初始化视频去底预览。');
    configureTexture(pass1Texture, context.NEAREST);
    context.texImage2D(context.TEXTURE_2D, 0, context.RGBA8, width, height, 0, context.RGBA, context.UNSIGNED_BYTE, null);
    context.bindFramebuffer(context.FRAMEBUFFER, pass1Fbo);
    context.framebufferTexture2D(context.FRAMEBUFFER, context.COLOR_ATTACHMENT0, context.TEXTURE_2D, pass1Texture, 0);
    context.bindFramebuffer(context.FRAMEBUFFER, null);
    fboWidth = width;
    fboHeight = height;
  }

  function dispose() {
    if (pass1Texture) context.deleteTexture(pass1Texture);
    if (pass1Fbo) context.deleteFramebuffer(pass1Fbo);
    context.deleteTexture(sourceTexture);
    context.deleteProgram(program1);
    if (program2) context.deleteProgram(program2);
  }

  if (!sourceTexture) { dispose(); throw new Error('无法初始化视频去底预览。'); }
  configureTexture(sourceTexture, gl.LINEAR);

  const uKey = gl.getUniformLocation(program1, 'keyColor');
  const uCutoff = gl.getUniformLocation(program1, 'cutoff');
  const uFeather = gl.getUniformLocation(program1, 'feather');
  const uTexel1 = gl.getUniformLocation(program1, 'texelSize');
  const uEdgeMode = gl.getUniformLocation(program1, 'edgeMode');
  const uEdgeWidth = gl.getUniformLocation(program1, 'edgeWidth');
  const uEdgeColor = gl.getUniformLocation(program1, 'edgeColor');
  const uSource1 = gl.getUniformLocation(program1, 'source');

  const uPass1 = gl.getUniformLocation(program2, 'pass1');
  const uTexel2 = gl.getUniformLocation(program2, 'texelSize');
  const uEdgeWidth2 = gl.getUniformLocation(program2, 'edgeWidth');
  const maximum = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;

  return { dispose, draw(video: HTMLVideoElement, options: ImageChromaKeyOptions) {
    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
    const { videoWidth: width, videoHeight: height } = video;
    if (context.isContextLost()) throw new Error('无法初始化视频去底预览。');
    if (width > maximum || height > maximum) throw new Error('视频尺寸超出当前设备的处理范围。');
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width; canvas.height = height;
    }
    const { color, cutoff, feather } = chromaKeyParameters(options);
    const edge = chromaKeyEdgeParameters(options.edge);
    context.activeTexture(context.TEXTURE0);
    context.bindTexture(context.TEXTURE_2D, sourceTexture);
    context.texImage2D(context.TEXTURE_2D, 0, context.RGBA, context.RGBA, context.UNSIGNED_BYTE, video);

    context.useProgram(program1);
    context.uniform1i(uSource1, 0);
    context.uniform3f(uKey, ...color);
    context.uniform1f(uCutoff, cutoff);
    context.uniform1f(uFeather, feather);
    context.uniform2f(uTexel1, 1 / width, 1 / height);
    context.uniform1i(uEdgeMode, edge.mode);
    context.uniform1i(uEdgeWidth, edge.width);
    context.uniform3f(uEdgeColor, edge.color[0], edge.color[1], edge.color[2]);
    context.viewport(0, 0, width, height);

    if (edge.mode === 4) {
      ensureIntermediate(width, height);
      context.bindFramebuffer(context.FRAMEBUFFER, pass1Fbo);
      context.drawArrays(context.TRIANGLES, 0, 3);

      context.bindFramebuffer(context.FRAMEBUFFER, null);
      context.useProgram(program2!);
      context.activeTexture(context.TEXTURE0);
      context.bindTexture(context.TEXTURE_2D, pass1Texture);
      context.uniform1i(uPass1, 0);
      context.uniform2f(uTexel2, 1 / width, 1 / height);
      context.uniform1i(uEdgeWidth2, edge.width);
      context.drawArrays(context.TRIANGLES, 0, 3);
    } else {
      context.bindFramebuffer(context.FRAMEBUFFER, null);
      context.drawArrays(context.TRIANGLES, 0, 3);
    }
    context.flush();
  } };
}

export function observeVideoFrames(video: HTMLVideoElement, render: () => void, onError: (cause: unknown) => void) {
  let handle: number;
  let time = -1;
  const native = typeof video.requestVideoFrameCallback === 'function';
  function tick() {
    try {
      if (native || time !== video.currentTime) { render(); time = video.currentTime; }
    } catch (cause) { onError(cause); return; }
    schedule();
  }
  function schedule() {
    handle = native ? video.requestVideoFrameCallback(tick) : requestAnimationFrame(tick);
  }
  schedule();
  return () => native ? video.cancelVideoFrameCallback(handle) : cancelAnimationFrame(handle);
}

function recorderOutput(recorder: MediaRecorder) {
  const parts: Blob[] = [];
  return new Promise<Blob>((resolve, reject) => {
    recorder.ondataavailable = event => { if (event.data.size) parts.push(event.data); };
    recorder.onerror = () => reject(new Error(encodingError));
    recorder.onstop = () => parts.length ? resolve(new Blob(parts, { type: 'video/webm' })) : reject(new Error(encodingError));
  });
}

async function testAlphaEncoder(mimeType: string, signal: AbortSignal) {
  const canvas = document.createElement('canvas');
  canvas.width = 32; canvas.height = 16;
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  const stream = canvas.captureStream(0);
  const track = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack;
  const video = document.createElement('video');
  let url: string | undefined;
  try {
    const recorder = new MediaRecorder(stream, { mimeType });
    const output = recorderOutput(recorder);
    void output.catch(() => {});
    try {
      recorder.start();
      for (let index = 0; index < 4; index++) {
        signal.throwIfAborted(); track.requestFrame();
        context.clearRect(0, 0, canvas.width, canvas.height);
        context.fillStyle = '#ff0000'; context.fillRect(0, 0, 12 + index, canvas.height);
        await new Promise(resolve => setTimeout(resolve, 35));
      }
    } finally { if (recorder.state !== 'inactive') recorder.stop(); }
    url = URL.createObjectURL(await output);
    const decoded = waitForVideo(video, 'loadeddata', signal, 4500);
    video.preload = 'auto'; video.muted = true; video.src = url;
    await decoded;
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(video, 0, 0);
    return context.getImageData(6, 8, 1, 1).data[3] > 240 && context.getImageData(26, 8, 1, 1).data[3] < 16;
  } finally {
    track.stop();
    video.removeAttribute('src'); video.load();
    if (url) URL.revokeObjectURL(url);
  }
}

let alphaCodec: string | undefined;
async function alphaMime(signal: AbortSignal) {
  if (alphaCodec) return alphaCodec;
  if (typeof MediaRecorder === 'undefined' || !HTMLCanvasElement.prototype.captureStream) throw new Error(unsupported);
  for (const mime of ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus']) {
    if (!MediaRecorder.isTypeSupported(mime)) continue;
    const supported = await testAlphaEncoder(mime, signal).catch(() => false);
    signal.throwIfAborted();
    if (supported) return alphaCodec = mime;
  }
  throw new Error(unsupported);
}

export async function encodeChromaVideo(video: HTMLVideoElement, canvas: HTMLCanvasElement, render: () => void,
  signal: AbortSignal, progress: (time: number) => void) {
  type CaptureVideo = HTMLVideoElement & { captureStream?(): MediaStream; mozCaptureStream?(): MediaStream };
  const source = video as CaptureVideo;
  const capture = source.captureStream ?? source.mozCaptureStream;
  if (!capture) throw new Error(unsupported);
  const mimeType = await alphaMime(signal);
  const restoredTime = video.currentTime;
  const cleanup = new AbortController();
  const active = AbortSignal.any([signal, cleanup.signal]);
  let capturedSource: MediaStream | undefined;
  let capturedCanvas: MediaStream | undefined;
  let stopWatching: (() => void) | undefined;
  let recorder: MediaRecorder | undefined;
  const restoredMuted = video.muted;
  video.pause();
  video.muted = true;
  try {
    await seekVideo(video, 0, active);
    render();
    capturedSource = capture.call(source);
    capturedCanvas = canvas.captureStream(0);
    const track = capturedCanvas.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack;
    recorder = new MediaRecorder(new MediaStream([track, ...capturedSource.getAudioTracks()]), { mimeType });
    const output = recorderOutput(recorder);
    const ended = waitForVideo(video, 'ended', active);
    void ended.catch(() => {});
    void output.catch(() => {});
    let failFrame!: (cause: unknown) => void;
    const frameError = new Promise<never>((_, reject) => { failFrame = reject; });
    function recordFrame() { track.requestFrame(); render(); progress(video.currentTime); }
    recorder.start();
    video.addEventListener('waiting', () => { if (recorder?.state === 'recording') recorder.pause(); }, { signal: active });
    video.addEventListener('playing', () => { if (recorder?.state === 'paused') recorder.resume(); }, { signal: active });
    recordFrame();
    stopWatching = observeVideoFrames(video, recordFrame, failFrame);
    await Promise.race([video.play().then(() => ended), frameError, output.then(() => { throw new Error(encodingError); })]);
    recorder.stop();
    const blob = await output;
    active.throwIfAborted();
    return blob;
  } finally {
    cleanup.abort(); stopWatching?.();
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    capturedCanvas?.getTracks().forEach(track => track.stop());
    capturedSource?.getTracks().forEach(track => track.stop());
    video.pause();
    video.muted = restoredMuted;
    if (video.isConnected) video.currentTime = restoredTime;
  }
}
