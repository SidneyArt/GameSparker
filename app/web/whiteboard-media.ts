import { applyPalette, GIFEncoder, quantize } from 'gifenc';
import type { BoardGenerationReference } from '../shared/whiteboard-generation.ts';
import { boardFrameLimit, boardPixelLimit, boardReferenceLimit, boardReferenceMimes } from '../shared/whiteboard-generation.ts';
import { cropImage, type ImageCrop, type ImagePixels } from './image-processing.ts';
import { convertPixelArt, type PixelArtPalette } from './pixel-art-engine.ts';
import { inspectBoardPixelArt, removeBoardBackground, spriteCells } from './whiteboard-image-ops.ts';
import { readAttachmentData } from './agent-attachment.tsx';

export type BoardMedia = { id: string; name: string; mime: string; url?: string; data?: string; pixel?: boolean };
export type BoardLayer = { x: number; y: number; scale: number; opacity: number; visible: boolean };
export const boardMediaTools = [
  'preview', 'background', 'ai-cutout', 'crop', 'pixel-fix', 'pixel-check', 'grid',
  'gif-extract', 'gif-compose', 'video-compose', 'video-extract', 'layers',
] as const;
export type BoardMediaTool = typeof boardMediaTools[number];
export type LocalBoardMediaTool = Exclude<BoardMediaTool, 'preview' | 'ai-cutout'>;

export function mediaStem(name: string) { return name.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '') || 'Asset'; }
export const decodeBoardBytes = (data: string) => Uint8Array.from(atob(data), char => char.charCodeAt(0));

export async function boardMediaBlob(source: BoardMedia, signal?: AbortSignal) {
  if (source.data !== undefined) return new Blob([decodeBoardBytes(source.data)], { type: source.mime });
  if (!source.url) throw new Error('找不到项目文件');
  const result = await fetch(source.url, { signal });
  if (!result.ok) throw new Error('无法读取白板素材。');
  return result.blob();
}

function dimensions(width: number, height: number, count = 1) {
  if (![width, height].every(value => Number.isInteger(value) && value >= 1 && value <= 8192)
    || width * height * count > boardPixelLimit) throw new Error('处理范围过大，请缩小图片尺寸或减少帧数。');
}

export function boardCanvas(width: number, height: number, read = false) {
  dimensions(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: read });
  if (!context) throw new Error('无法初始化图像处理。');
  return { canvas, context };
}

export async function boardImage(source: BoardMedia, signal?: AbortSignal) {
  const image = await createImageBitmap(await boardMediaBlob(source, signal));
  try {
    const { context } = boardCanvas(image.width, image.height, true);
    context.drawImage(image, 0, 0);
    signal?.throwIfAborted();
    return context.getImageData(0, 0, image.width, image.height);
  } finally { image.close(); }
}

export const canvasBlob = (canvas: HTMLCanvasElement, mime = 'image/png') => new Promise<Blob>((resolve, reject) => {
  canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('无法编码处理后的素材。')), mime);
});

export async function pixelsBlob({ data, width, height }: ImagePixels) {
  const { canvas, context } = boardCanvas(width, height);
  context.putImageData(new ImageData(new Uint8ClampedArray(data), width, height), 0, 0);
  return canvasBlob(canvas);
}

export async function boardReference(source: BoardMedia, signal: AbortSignal): Promise<BoardGenerationReference> {
  let blob = await boardMediaBlob(source, signal);
  let mime = source.mime;
  if (mime.startsWith('image/')) {
    const image = await createImageBitmap(blob);
    try {
      const scale = Math.min(1, 1536 / Math.max(image.width, image.height));
      const { canvas, context } = boardCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      blob = await canvasBlob(canvas, 'image/webp');
      mime = blob.type;
    } finally { image.close(); }
  }
  if (!blob.size || blob.size > boardReferenceLimit) throw new Error('参考素材超过 12 MiB，请缩小文件后重试。');
  if (!(boardReferenceMimes as readonly string[]).includes(mime)) throw new Error('当前生成服务不支持该参考文件格式。');
  signal.throwIfAborted();
  return { mime: mime as BoardGenerationReference['mime'], data: await readAttachmentData(new File([blob], source.name, { type: mime })) };
}

export type BoardOutput = { file: File; width?: number; height?: number; pixel?: boolean };
function output(blob: Blob, name: string, size?: Pick<ImagePixels, 'width' | 'height'>, pixel?: boolean): BoardOutput {
  return { file: new File([blob], name, { type: blob.type }), width: size?.width, height: size?.height, pixel };
}

export async function processBoardImage(tool: 'background' | 'crop' | 'pixel-fix' | 'grid', source: ImagePixels, name: string,
  options: { tolerance: number; crop: ImageCrop; pixelSize: number; palette: PixelArtPalette; columns: number; rows: number; pixel?: boolean }) {
  const stem = mediaStem(name);
  if (tool === 'grid') {
    const cells = spriteCells(source.width, source.height, options.columns, options.rows);
    const files: BoardOutput[] = [];
    for (const [index, cell] of cells.entries()) {
      const pixels = cropImage(source, cell);
      files.push(output(await pixelsBlob(pixels), `${stem}-${String(index + 1).padStart(2, '0')}.png`, pixels, options.pixel));
    }
    return files;
  }
  if (tool === 'pixel-fix') {
    const hardEdges = new Uint8ClampedArray(source.data);
    for (let index = 3; index < hardEdges.length; index += 4) {
      if (hardEdges[index] < 128) hardEdges.fill(0, index - 3, index + 1);
      else hardEdges[index] = 255;
    }
    const fixed = convertPixelArt({ width: source.width, height: source.height, data: hardEdges }, { pixelSize: options.pixelSize, palette: options.palette,
      algorithm: 'nearest-exact', dither: false });
    return [output(await pixelsBlob(fixed), `${stem}-pixel.png`, fixed, true)];
  }
  const pixels = tool === 'background' ? removeBoardBackground(source, options.tolerance) : cropImage(source, options.crop);
  return [output(await pixelsBlob(pixels), `${stem}-${tool === 'background' ? 'cutout' : 'crop'}.png`, pixels, options.pixel)];
}

export { inspectBoardPixelArt };

export function addGifFrame(encoder: ReturnType<typeof GIFEncoder>, { data, width, height }: ImagePixels, delay: number) {
  const rgba = new Uint8ClampedArray(data);
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] < 128) rgba.fill(0, i - 3, i + 1);
  const palette = quantize(rgba, 255);
  const indexes = applyPalette(rgba, palette);
  palette.unshift([0, 0, 0]);
  for (let i = 0; i < indexes.length; i++) indexes[i] = rgba[i * 4 + 3] === 0 ? 0 : indexes[i] + 1;
  encoder.writeFrame(indexes, width, height, { palette, delay, transparent: true, transparentIndex: 0, dispose: 2 });
}

export async function extractBoardGif(source: BoardMedia, signal: AbortSignal) {
  if (!globalThis.ImageDecoder) throw new Error('当前浏览器无法逐帧解码 GIF，请使用 Windows 客户端。');
  const decoder = new ImageDecoder({ type: 'image/gif', data: (await boardMediaBlob(source, signal)).stream() });
  try {
    await decoder.completed;
    const count = decoder.tracks.selectedTrack?.frameCount ?? 0;
    if (!count || count > boardFrameLimit) throw new Error('最多可拆分 100 帧动画。');
    const files: BoardOutput[] = [];
    for (let index = 0; index < count; index++) {
      signal.throwIfAborted();
      const { image } = await decoder.decode({ frameIndex: index });
      try {
        dimensions(image.displayWidth, image.displayHeight, count);
        const { canvas, context } = boardCanvas(image.displayWidth, image.displayHeight);
        context.drawImage(image, 0, 0);
        files.push(output(await canvasBlob(canvas), `${mediaStem(source.name)}-${String(index + 1).padStart(2, '0')}.png`, canvas, source.pixel));
      } finally { image.close(); }
    }
    return files;
  } finally { decoder.close(); }
}

export function frameTimes(duration: number, start: number, seconds: number, fps: number) {
  if (!Number.isFinite(duration) || start < 0 || start >= duration || !Number.isFinite(seconds) || seconds <= 0
    || !Number.isFinite(fps) || fps < 0.1 || fps > 60) throw new Error('请选择有效的视频时间范围和帧率。');
  const count = Math.ceil(Math.min(seconds, duration - start) * fps - 1e-8);
  if (count < 1 || count > boardFrameLimit) throw new Error('一次最多提取 100 帧，请减少时间范围或帧率。');
  return Array.from({ length: count }, (_, index) => start + index / fps);
}

function mediaEvent(element: HTMLVideoElement, name: string, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
    const cleanup = () => { element.removeEventListener(name, done); element.removeEventListener('error', failed); deadline.removeEventListener('abort', failed); };
    const done = () => { cleanup(); resolve(); };
    const failed = () => { cleanup(); reject(new Error('无法读取或定位视频帧。')); };
    if (deadline.aborted) { failed(); return; }
    element.addEventListener(name, done, { once: true });
    element.addEventListener('error', failed, { once: true });
    deadline.addEventListener('abort', failed, { once: true });
  });
}

export async function extractBoardVideo(source: BoardMedia, times: number[], signal: AbortSignal, jpeg = false) {
  if (!times.length || times.length > boardFrameLimit) throw new Error('请至少选择一帧。');
  const url = source.url ?? URL.createObjectURL(await boardMediaBlob(source, signal));
  const video = document.createElement('video');
  video.preload = 'auto'; video.muted = true; video.playsInline = true;
  const files: BoardOutput[] = [];
  try {
    const ready = mediaEvent(video, 'loadeddata', signal);
    video.src = url;
    await ready;
    dimensions(video.videoWidth, video.videoHeight, times.length);
    const { canvas, context } = boardCanvas(video.videoWidth, video.videoHeight);
    for (const [index, time] of times.entries()) {
      signal.throwIfAborted();
      if (Math.abs(video.currentTime - time) > 0.0001) {
        const sought = mediaEvent(video, 'seeked', signal);
        video.currentTime = time;
        await sought;
      }
      context.drawImage(video, 0, 0);
      files.push(output(await canvasBlob(canvas, jpeg ? 'image/jpeg' : 'image/png'),
        `${mediaStem(source.name)}-${String(index + 1).padStart(2, '0')}.${jpeg ? 'jpg' : 'png'}`, canvas));
    }
    return files;
  } finally { video.removeAttribute('src'); video.load(); if (!source.url) URL.revokeObjectURL(url); }
}

export async function composeBoardLayers(sources: BoardMedia[], layers: BoardLayer[], width: number, height: number, signal: AbortSignal) {
  const { canvas, context } = boardCanvas(width, height);
  for (const [index, source] of sources.entries()) {
    const layer = layers[index];
    if (!layer.visible) continue;
    const image = await createImageBitmap(await boardMediaBlob(source, signal));
    try {
      context.globalAlpha = layer.opacity / 100;
      context.imageSmoothingEnabled = !source.pixel;
      context.drawImage(image, layer.x, layer.y, Math.round(image.width * layer.scale / 100), Math.round(image.height * layer.scale / 100));
    } finally { image.close(); }
  }
  return [output(await canvasBlob(canvas), `${mediaStem(sources[0].name)}-layers.png`, canvas)];
}

export function paintFrame(context: CanvasRenderingContext2D, image: CanvasImageSource & { width: number; height: number }, pixel = false) {
  const { width, height } = context.canvas;
  const scale = Math.min(1, width / image.width, height / image.height);
  const w = Math.round(image.width * scale), h = Math.round(image.height * scale);
  context.clearRect(0, 0, width, height);
  context.imageSmoothingEnabled = !pixel;
  context.drawImage(image, Math.floor((width - w) / 2), Math.floor((height - h) / 2), w, h);
}

export async function composeBoardFrames(sources: BoardMedia[], fps: number, format: 'gif' | 'video', signal: AbortSignal) {
  if (sources.length < 2 || sources.length > boardFrameLimit || !Number.isFinite(fps) || fps < 1 || fps > 60)
    throw new Error('请选择 2 到 100 张图片，帧率须在 1 到 60 之间。');
  const frames: ImageBitmap[] = [];
  try {
    let pixels = 0;
    for (const source of sources) {
      signal.throwIfAborted();
      const frame = await createImageBitmap(await boardMediaBlob(source, signal));
      frames.push(frame);
      pixels += frame.width * frame.height;
      if (pixels > boardPixelLimit) throw new Error('处理范围过大，请缩小图片尺寸或减少帧数。');
    }
    let width = Math.max(...frames.map(frame => frame.width)), height = Math.max(...frames.map(frame => frame.height));
    if (format === 'video') {
      const scale = Math.min(1, 1920 / Math.max(width, height));
      width = Math.max(2, Math.round(width * scale / 2) * 2);
      height = Math.max(2, Math.round(height * scale / 2) * 2);
    }
    dimensions(width, height, frames.length);
    const { canvas, context } = boardCanvas(width, height, format === 'gif');
    if (format === 'video') {
      const video = await recordBoardFrames(context, frames, sources, fps, signal);
      return [output(video, `${mediaStem(sources[0].name)}-animation.${video.type.includes('mp4') ? 'mp4' : 'webm'}`, canvas)];
    }
    const gif = GIFEncoder();
    for (const [index, frame] of frames.entries()) {
      signal.throwIfAborted();
      paintFrame(context, frame, sources[index].pixel);
      const delay = 10 * (Math.round((index + 1) * 100 / fps) - Math.round(index * 100 / fps));
      addGifFrame(gif, context.getImageData(0, 0, width, height), delay);
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    gif.finish();
    return [output(new Blob([gif.bytes()], { type: 'image/gif' }), `${mediaStem(sources[0].name)}-animation.gif`, canvas, sources.every(source => source.pixel))];
  } finally { for (const frame of frames) frame.close(); }
}

async function recordBoardFrames(context: CanvasRenderingContext2D, frames: ImageBitmap[], sources: BoardMedia[], fps: number, signal: AbortSignal) {
  const mimeType = ['video/mp4;codecs=avc1.42001f', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8']
    .find(type => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type));
  if (!mimeType) throw new Error('当前浏览器无法编码视频，请使用 Windows 客户端。');
  const stream = context.canvas.captureStream(0);
  const track = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack;
  try {
    const recorder = new MediaRecorder(stream, { mimeType });
    const chunks: Blob[] = [];
    const finished = new Promise<Blob>((resolve, reject) => {
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onstop = () => chunks.length ? resolve(new Blob(chunks, { type: mimeType.split(';')[0] })) : reject(new Error('无法编码处理后的素材。'));
      recorder.onerror = () => reject(new Error('无法编码处理后的素材。'));
    });
    recorder.start();
    let index = 0;
    const draw = () => {
      paintFrame(context, frames[index], sources[index].pixel);
      context.globalCompositeOperation = 'destination-over';
      context.fillStyle = '#000'; context.fillRect(0, 0, context.canvas.width, context.canvas.height);
      context.globalCompositeOperation = 'source-over';
      track.requestFrame(); index++;
    };
    draw();
    const timer = setInterval(() => {
      if (recorder.state === 'inactive') return;
      if (index === frames.length) recorder.stop();
      else draw();
    }, Math.max(16, 1000 / fps));
    const abort = () => { if (recorder.state !== 'inactive') recorder.stop(); };
    signal.addEventListener('abort', abort, { once: true });
    try { const blob = await finished; signal.throwIfAborted(); return blob; }
    finally { clearInterval(timer); signal.removeEventListener('abort', abort); }
  } finally { track.stop(); }
}
