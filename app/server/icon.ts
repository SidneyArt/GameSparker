import sharp from 'sharp';
import { iconTemplate } from '../shared/contracts.ts';
import { AppError } from './config.ts';

const { size: iconSize, padding: iconPadding } = iconTemplate;

export function removeFlatMatte(rgba: Buffer, width: number, height: number, reduceMagentaSpill = false) {
  const edge: number[] = [];
  for (let x = 0; x < width; x++) edge.push(x, (height - 1) * width + x);
  for (let y = 1; y < height - 1; y++) edge.push(y * width, y * width + width - 1);
  const buckets = new Map<number, { count: number; red: number; green: number; blue: number }>();
  for (const pixel of edge) {
    const i = pixel * 4, [red, green, blue] = rgba.subarray(i, i + 3);
    const key = ((red >> 5) << 6) | ((green >> 5) << 3) | (blue >> 5);
    const bucket = buckets.get(key) ?? { count: 0, red: 0, green: 0, blue: 0 };
    bucket.count++; bucket.red += red; bucket.green += green; bucket.blue += blue;
    buckets.set(key, bucket);
  }
  const matte = [...buckets.values()].reduce((best, current) => current.count > best.count ? current : best);
  const red = matte.red / matte.count, green = matte.green / matte.count, blue = matte.blue / matte.count;
  const magenta = red - green > 70 && blue - green > 60;
  const threshold = (magenta ? 80 : 50) ** 2;
  function distanceSquared(pixel: number) {
    const i = pixel * 4;
    return (rgba[i] - red) ** 2 + (rgba[i + 1] - green) ** 2 + (rgba[i + 2] - blue) ** 2;
  }
  if (edge.filter(pixel => distanceSquared(pixel) <= threshold).length < edge.length * 0.65) {
    throw new AppError(422, '原图边缘的底色不够统一。请调整提示词，让主体位于纯色背景上后重试。');
  }

  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let length = 0;
  function enqueue(pixel: number) {
    if (visited[pixel]) return;
    visited[pixel] = 1;
    if (distanceSquared(pixel) <= threshold) queue[length++] = pixel;
  }
  for (const pixel of edge) enqueue(pixel);
  for (let start = 0; start < length; start++) {
    const pixel = queue[start], x = pixel % width;
    rgba[pixel * 4 + 3] = 0;
    if (x > 0) enqueue(pixel - 1);
    if (x < width - 1) enqueue(pixel + 1);
    if (pixel >= width) enqueue(pixel - width);
    if (pixel < width * (height - 1)) enqueue(pixel + width);
  }
  // A handle or ring can enclose the same matte without touching the outside.
  const exact = (magenta ? 34 : 20) ** 2;
  for (let pixel = 0; pixel < width * height; pixel++) {
    if (distanceSquared(pixel) <= exact) rgba[pixel * 4 + 3] = 0;
  }
  if (!magenta || !reduceMagentaSpill) return;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = (y * width + x) * 4;
      if (!rgba[i + 3]) continue;
      const adjacentAlpha = Math.min(rgba[i - 1], rgba[i + 7], rgba[i - width * 4 + 3], rgba[i + width * 4 + 3]);
      if (adjacentAlpha) continue;
      const spill = Math.max(0, Math.min(rgba[i], rgba[i + 2]) - rgba[i + 1]);
      rgba[i] -= spill;
      rgba[i + 2] -= spill;
    }
  }
}

export async function prepareIconPng(source: Buffer) {
  const { data, info: { width, height } } = await sharp(source).autoOrient()
    .resize(1024, 1024, { fit: 'inside', withoutEnlargement: true }).toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let clearPixels = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] <= 20) clearPixels++;
  const method = clearPixels >= width * height * 0.005 ? '保留原图透明度' : '移除纯色背景与封闭留空';
  if (clearPixels < width * height * 0.005) removeFlatMatte(data, width, height);

  let left = width, right = -1, top = height, bottom = -1, subjectPixels = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] <= 20) continue;
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = Math.max(bottom, y); subjectPixels++;
    }
  }
  if (subjectPixels < width * height * 0.015 || right <= left || bottom <= top) {
    throw new AppError(422, '去除背景后没有足够的可见主体，请调整主体与底色的配色后重试。');
  }

  const inner = iconSize - iconPadding * 2;
  const padding = { top: iconPadding, bottom: iconPadding, left: iconPadding, right: iconPadding };
  const background = { r: 0, g: 0, b: 0, alpha: 0 };
  const bytes = await sharp(data, { raw: { width, height, channels: 4 } })
    .extract({ left, top, width: right - left + 1, height: bottom - top + 1 })
    .resize(inner, inner, { fit: 'contain', kernel: 'nearest', background })
    .extend({ ...padding, background }).png().toBuffer();

  return { bytes, method };
}

export async function hasTransparentMargin(bytes: Buffer, padding: number) {
  const { data, info: { width, height, channels } } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (channels !== 4 || padding * 2 >= Math.min(width, height)) return false;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const onMargin = x < padding || y < padding || x >= width - padding || y >= height - padding;
      if (onMargin && data[(y * width + x) * 4 + 3] !== 0) return false;
    }
  }
  return true;
}
