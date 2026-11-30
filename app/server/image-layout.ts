import sharp from 'sharp';
import type { Version } from '../shared/contracts.ts';
import type { ImageRequest } from './agent-stage.ts';
import { AppError } from './config.ts';
import { removeFlatMatte } from './icon.ts';

const modelSize = 512;
const transparent = { r: 0, g: 0, b: 0, alpha: 0 };
const rgba = { channels: 4 as const, background: transparent };

export function localImageLayout(request: ImageRequest, reference?: Pick<Version, 'width' | 'height' | 'alpha'>) {
  const ratio = reference ? reference.width / reference.height : 0;
  const inferred = Number.isInteger(ratio) && ratio >= 2 && ratio <= 16
    && /序列|逐帧|精灵表|sprite[-\s]+(?:sheet|strip)|\b(?:animation frames|frame strip|\d+\s+frames)\b/i.test(request.brief) ? ratio : 1;
  const frames = request.frames ?? inferred;
  const width = request.width ?? reference?.width ?? (frames > 1 ? 64 * frames : modelSize);
  const height = request.height ?? reference?.height ?? (frames > 1 ? 64 : modelSize);
  if (width > 2048 || height > 2048 || width % frames) {
    throw new AppError(422, '请指定不超过 2048 像素的宽和高，并确保序列图宽度能被帧数整除。');
  }
  const frameWidth = width / frames;
  const columns = frames === 1 ? 1 : frames <= 4 ? 2 : 4;
  const rows = Math.ceil(frames / columns);
  const gutter = frames === 1 ? 24 : 12;
  const scale = Math.min((modelSize / columns - gutter) / frameWidth, (modelSize / rows - gutter) / height);
  const tileWidth = Math.max(1, Math.floor(frameWidth * scale));
  const tileHeight = Math.max(1, Math.floor(height * scale));
  const left = Math.floor((modelSize - columns * tileWidth - (columns - 1) * gutter) / 2);
  const top = Math.floor((modelSize - rows * tileHeight - (rows - 1) * gutter) / 2);
  // Pack a wide strip into a contact sheet to keep each cell large enough for the model.
  const tiles = Array.from({ length: frames }, (_, index) => ({
    left: left + (index % columns) * (tileWidth + gutter), top: top + Math.floor(index / columns) * (tileHeight + gutter),
    width: tileWidth, height: tileHeight,
  }));
  return { width, height, frameWidth, columns, rows, tiles, transparent: request.transparent ?? reference?.alpha ?? (frames > 1) };
}

type Layout = ReturnType<typeof localImageLayout>;

export async function packLocalReference(source: Buffer, layout: Layout) {
  const { tiles, width, height, frameWidth } = layout;
  const strip = await sharp(source).autoOrient().resize(width, height, { fit: 'fill', kernel: 'nearest' }).png().toBuffer();
  const cells = await Promise.all(tiles.map(async ({ left, top, width: tileWidth, height: tileHeight }, index) => ({
    input: await sharp(strip).extract({ left: index * frameWidth, top: 0, width: frameWidth, height })
      .resize(tileWidth, tileHeight, { fit: 'fill', kernel: 'nearest' }).png().toBuffer(),
    left, top,
  })));
  return sharp({ create: { width: modelSize, height: modelSize, ...rgba } }).composite(cells).png().toBuffer();
}

export async function restoreLocalCanvas(source: Buffer, layout: Layout) {
  const { data, info: { width, height } } = await sharp(source).ensureAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  if (width !== modelSize || height !== modelSize) throw new AppError(502, '图像模型返回了意外的画布尺寸。');
  if (layout.transparent) removeFlatMatte(data, width, height, true);

  const cells = await Promise.all(layout.tiles.map(async (tile, index) => ({
    input: await sharp(data, { raw: { width, height, channels: 4 } }).extract(tile)
      .resize(layout.frameWidth, layout.height, { fit: 'fill', kernel: 'nearest' }).png().toBuffer(),
    left: index * layout.frameWidth, top: 0,
  })));
  const png = await sharp({ create: { width: layout.width, height: layout.height, ...rgba } }).composite(cells).png().toBuffer();
  if (!(await sharp(png).stats()).channels[3].max) throw new AppError(422, '生成图去除底色后没有可见内容，请重试。');
  return png;
}

export async function visibleLocalFrames(source: Buffer, frames: number) {
  const { data, info: { width, height } } = await sharp(source).autoOrient().ensureAlpha().toColourspace('srgb').raw()
    .toBuffer({ resolveWithObject: true });
  const visible = Array<boolean>(frames).fill(false);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 20) visible[Math.floor(x * frames / width)] = true;
    }
  }
  return visible;
}
