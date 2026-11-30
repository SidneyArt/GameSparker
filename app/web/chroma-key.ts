import type { ImagePixels, ProcessedImage } from './image-processing.ts';
import { visitStroke } from './image-outline.ts';

export const chromaKeyPresets = { green: '#00ff00', purple: '#a000ff' } as const;
export type ChromaKeyOptions = { color: string; tolerance: number; feather: number };
export const defaultChromaKey: ChromaKeyOptions = { color: chromaKeyPresets.green, tolerance: 20, feather: 10 };
export type ChromaKeyEdge = { enabled: boolean; mode: 'auto' | 'inset' | 'solid' | 'neighbor'; width: number; color: string };
export type ImageChromaKeyOptions = ChromaKeyOptions & { edge?: ChromaKeyEdge };
export const defaultChromaKeyEdge: ChromaKeyEdge = { enabled: true, mode: 'auto', width: 1, color: '#302820' };
export const maxChromaKeyEdgeWidth = 16;

export function chromaKeyParameters({ color, tolerance, feather }: ChromaKeyOptions) {
  const rgb = Number.parseInt(color.slice(1), 16);
  return {
    color: [(rgb >> 16 & 255) / 255, (rgb >> 8 & 255) / 255, (rgb & 255) / 255] as const,
    cutoff: tolerance / 100,
    feather: feather / 100,
  };
}

export function chromaKeyEdgeParameters(edge?: ChromaKeyEdge) {
  const active = edge ?? defaultChromaKeyEdge;
  if (!active.enabled) return { mode: 0 as const, width: 1, color: [0, 0, 0] as const };
  if (active.mode === 'auto') return { mode: 1 as const, width: 1, color: [0, 0, 0] as const };
  if (!Number.isInteger(active.width) || active.width < 1 || active.width > maxChromaKeyEdgeWidth
      || (active.mode === 'solid' && !/^#[\da-f]{6}$/i.test(active.color))) {
    throw new RangeError('Invalid chroma key edge settings');
  }
  const mode = active.mode === 'inset' ? 2 as const : active.mode === 'solid' ? 3 as const : 4 as const;
  const rgb = active.mode === 'solid'
    ? [1, 3, 5].map(start => parseInt(active.color.slice(start, start + 2), 16) / 255) as unknown as readonly [number, number, number]
    : ([0, 0, 0] as const);
  return { mode, width: active.width, color: rgb };
}

const adjacentPixels = [[-1, 0], [1, 0], [0, -1], [0, 1]] as const;
const contourDirections = [...adjacentPixels, [-1, -1], [1, -1], [-1, 1], [1, 1]] as const;

function cleanKeyContour(source: ImagePixels, data: Uint8ClampedArray, key: readonly number[], soften: boolean) {
  const { width, height, data: original } = source;
  // Keep the matte fixed while processing, so a cleaned pixel cannot move the contour again.
  const alpha = new Uint8Array(width * height);
  for (let pixel = 0; pixel < alpha.length; pixel++) alpha[pixel] = data[pixel * 4 + 3];

  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const pixel = y * width + x;
    if (!alpha[pixel]) continue;
    const i = pixel * 4;
    const r = original[i] - key[0], g = original[i + 1] - key[1], b = original[i + 2] - key[2];
    let sample = -1, coverage = 1, bestError = 14 ** 2;
    for (const [dx, dy] of contourDirections) {
      const outsideX = x - dx, outsideY = y - dy;
      if (outsideX < 0 || outsideX >= width || outsideY < 0 || outsideY >= height) continue;
      const outside = outsideY * width + outsideX;
      if (alpha[outside] || !original[outside * 4 + 3]) continue;
      for (let step = 1; step <= 2; step++) {
        const insideX = x + dx * step, insideY = y + dy * step;
        if (insideX < 0 || insideX >= width || insideY < 0 || insideY >= height) break;
        const inside = insideY * width + insideX;
        const offset = inside * 4;
        if (!alpha[inside]) break;
        if (alpha[inside] !== original[offset + 3]) continue;
        const inR = original[offset] - key[0], inG = original[offset + 1] - key[1], inB = original[offset + 2] - key[2];
        const lengthSquared = inR ** 2 + inG ** 2 + inB ** 2;
        if (lengthSquared < 32 ** 2) continue;
        // Accept only colors consistent with a blend of the nearby foreground and the key color.
        const mix = (r * inR + g * inG + b * inB) / lengthSquared;
        if (mix <= 0 || mix > 0.88) continue;
        const error = (r - mix * inR) ** 2 + (g - mix * inG) ** 2 + (b - mix * inB) ** 2;
        if (error >= bestError) continue;
        bestError = error;
        sample = offset;
        coverage = mix;
      }
    }
    if (sample < 0) continue;
    const nextAlpha = soften ? Math.min(alpha[pixel], Math.round(original[i + 3] * coverage))
      : coverage >= 0.5 ? alpha[pixel] : 0;
    if (!nextAlpha) data.fill(0, i, i + 4);
    else {
      data.set(original.subarray(sample, sample + 3), i);
      data[i + 3] = nextAlpha;
    }
  }
}

const interiorPixel = 1;
const edgePixel = 2;
const paintedPixel = 3;

function extendInteriorColors({ width, height, data }: ProcessedImage, mask: Uint8Array, edgeCount: number, edgeWidth: number) {
  const queue = new Uint32Array(edgeCount);
  let tail = 0;
  function paint(pixel: number, donor: number) {
    const sample = donor * 4;
    data.copyWithin(pixel * 4, sample, sample + 4);
    mask[pixel] = paintedPixel;
    queue[tail++] = pixel;
  }

  // Seed the extension only with colors from beyond the cleanup band.
  for (let pixel = 0; pixel < mask.length; pixel++) {
    if (mask[pixel] !== edgePixel) continue;
    const x = pixel % width, y = Math.floor(pixel / width);
    for (const [dx, dy] of adjacentPixels) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const donor = ny * width + nx;
      if (mask[donor] !== interiorPixel) continue;
      paint(pixel, donor);
      break;
    }
  }

  // Grow one pixel at a time within the silhouette. Allow enough steps to round a corner without
  // pulling color along long, thin features that have no clean interior nearby.
  for (let head = 0, distance = 1; head < tail && distance < edgeWidth * 2; distance++) {
    const layerEnd = tail;
    while (head < layerEnd) {
      const donor = queue[head++];
      const x = donor % width, y = Math.floor(donor / width);
      for (const [dx, dy] of adjacentPixels) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const pixel = ny * width + nx;
        if (mask[pixel] === edgePixel) paint(pixel, donor);
      }
    }
  }
}

function finishHardContour(image: ProcessedImage, edge: ChromaKeyEdge) {
  const { width, height, data } = image;
  if (!Number.isInteger(edge.width) || edge.width < 1 || edge.width > maxChromaKeyEdgeWidth
      || (edge.mode === 'solid' && !/^#[\da-f]{6}$/i.test(edge.color))) {
    throw new RangeError('Invalid chroma key edge settings');
  }
  let peakAlpha = 0;
  for (let offset = 3; offset < data.length; offset += 4) peakAlpha = Math.max(peakAlpha, data[offset]);
  if (!peakAlpha) return;
  // Match the outline tool's silhouette cutoff and freeze the mask before editing any pixels.
  const threshold = Math.max(8, Math.ceil(peakAlpha / 2));
  const mask = new Uint8Array(width * height);
  let foregroundCount = 0;
  for (let pixel = 0; pixel < mask.length; pixel++) {
    const offset = pixel * 4;
    if (data[offset + 3] >= threshold) {
      mask[pixel] = interiorPixel;
      foregroundCount++;
    } else data.fill(0, offset, offset + 4);
  }
  const rgb = edge.mode === 'solid' ? [1, 3, 5].map(start => parseInt(edge.color.slice(start, start + 2), 16)) : undefined;
  let edgeCount = 0;
  // Use the same inward distance as the outline tool, including a transparent border at the canvas edge.
  visitStroke(width + 2, height + 2, 0, edge.width,
    (x, y) => x === 0 || x > width || y === 0 || y > height || !mask[(y - 1) * width + x - 1],
    (x, y) => {
      const pixel = (y - 1) * width + x - 1;
      if (edge.mode === 'neighbor') {
        mask[pixel] = edgePixel;
        edgeCount++;
        return;
      }
      const offset = pixel * 4;
      if (rgb) {
        data.set(rgb, offset);
        data[offset + 3] = 255;
      } else data.fill(0, offset, offset + 4);
    });
  if (edgeCount > 0 && edgeCount < foregroundCount) extendInteriorColors(image, mask, edgeCount, edge.width);
}

export function removeChromaKey(source: ImagePixels, options: ImageChromaKeyOptions): ProcessedImage {
  const { width, height } = source;
  const { color, cutoff, feather } = chromaKeyParameters(options);
  const [red, green, blue] = color.map(channel => channel * 255);
  const scaleSquared = 3 * 255 ** 2;
  const cutoffSquared = cutoff ** 2 * scaleSquared;
  const edgeSquared = (cutoff + feather) ** 2 * scaleSquared;
  const data = new Uint8ClampedArray(source.data);
  for (let i = 0; i < data.length; i += 4) {
    const distanceSquared = (data[i] - red) ** 2 + (data[i + 1] - green) ** 2 + (data[i + 2] - blue) ** 2;
    if (distanceSquared <= cutoffSquared) data[i + 3] = 0;
    else if (distanceSquared < edgeSquared) {
      const fraction = (Math.sqrt(distanceSquared / scaleSquared) - cutoff) / feather;
      data[i + 3] *= fraction * fraction * (3 - 2 * fraction);
    }
    if (!data[i + 3]) data.fill(0, i, i + 3);
  }
  const result = { data, width, height };
  const edge = options.edge ?? defaultChromaKeyEdge;
  if (edge.enabled) {
    if (edge.mode === 'auto') cleanKeyContour(source, data, [red, green, blue], feather > 0);
    else finishHardContour(result, edge);
  }
  return result;
}
