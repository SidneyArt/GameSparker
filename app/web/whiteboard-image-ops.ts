import type { ImagePixels, ProcessedImage } from './image-processing.ts';

/** Integer boundaries cover every pixel, including uneven last rows/columns. */
export function spriteCells(width: number, height: number, columns: number, rows: number) {
  if (![columns, rows].every(value => Number.isInteger(value) && value >= 1 && value <= 10)
    || columns * rows < 2 || columns > width || rows > height) throw new Error('宫格尺寸必须小于或等于源图片尺寸。');
  return Array.from({ length: columns * rows }, (_, index) => {
    const column = index % columns, row = Math.floor(index / columns);
    const x = Math.floor(column * width / columns), y = Math.floor(row * height / rows);
    return { x, y, width: Math.floor((column + 1) * width / columns) - x,
      height: Math.floor((row + 1) * height / rows) - y };
  });
}

/** Remove only edge-connected background, keeping enclosed foreground colors intact. */
export function removeBoardBackground({ data, width, height }: ImagePixels, tolerance: number): ProcessedImage {
  const pixels = width * height;
  const output = new Uint8ClampedArray(data);
  const visited = new Uint8Array(pixels);
  const queue = new Uint32Array(pixels);
  const swatches: number[] = [];
  const corners = [0, width - 1, (height - 1) * width, pixels - 1];
  for (const index of corners) if (data[index * 4 + 3] > 240) swatches.push(index * 4);
  const threshold = 3 * tolerance * tolerance;
  let head = 0, tail = 0;
  function add(index: number) {
    if (visited[index]) return;
    visited[index] = 1;
    const offset = index * 4;
    if (data[offset + 3] <= 8 || swatches.some(sample =>
      (data[offset] - data[sample]) ** 2 + (data[offset + 1] - data[sample + 1]) ** 2
        + (data[offset + 2] - data[sample + 2]) ** 2 <= threshold)) queue[tail++] = index;
  }
  for (let x = 0; x < width; x++) { add(x); add((height - 1) * width + x); }
  for (let y = 1; y < height - 1; y++) { add(y * width); add(y * width + width - 1); }
  while (head < tail) {
    const index = queue[head++];
    output.fill(0, index * 4, index * 4 + 4);
    if (index % width) add(index - 1);
    if ((index + 1) % width) add(index + 1);
    if (index >= width) add(index - width);
    if (index < pixels - width) add(index + width);
  }
  return { width, height, data: output };
}

function edgeBands(data: Uint8ClampedArray, fast: number, slow: number, step: number, crossStep: number) {
  const bands = new Float64Array(fast);
  const stride = Math.max(1, Math.floor(slow / 192));
  for (let cross = 0; cross < slow; cross += stride) {
    for (let i = 1; i < fast; i++) {
      const b = (cross * crossStep + i * step) * 4, a = b - step * 4;
      const alpha = Math.max(data[a + 3], data[b + 3]);
      bands[i] += Math.abs(data[a + 3] - data[b + 3]) * 2
        + alpha / 255 * (Math.abs(data[a] - data[b]) + Math.abs(data[a + 1] - data[b + 1]) + Math.abs(data[a + 2] - data[b + 2]));
    }
  }
  return bands;
}

export function inferBoardPixelSize({ data, width, height }: ImagePixels) {
  const axes = [edgeBands(data, width, height, 1, width), edgeBands(data, height, width, width, 1)];
  const maximum = Math.min(32, Math.floor(Math.min(width, height) / 8));
  for (let size = maximum; size > 1; size--) {
    const aligned = axes.every(axis => {
      const phases = new Float64Array(size);
      for (let i = 1; i < axis.length; i++) phases[i % size] += axis[i];
      const total = phases.reduce((sum, value) => sum + value, 0);
      return total > 0 && phases[0] / total >= 0.68;
    });
    if (aligned) return size;
  }
  return 1;
}

export function logicalBoardPixels(source: ImagePixels, step: number) {
  const width = Math.ceil(source.width / step), height = Math.ceil(source.height / step);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const sourceX = Math.min(source.width - 1, x * step + Math.floor(step / 2));
    const sourceY = Math.min(source.height - 1, y * step + Math.floor(step / 2));
    const offset = (sourceY * source.width + sourceX) * 4;
    data.set(source.data.subarray(offset, offset + 4), (y * width + x) * 4);
  }
  return { width, height, data };
}

export function inspectBoardPixelArt(source: ImagePixels) {
  const scale = inferBoardPixelSize(source);
  const { width, height, data } = scale === 1 ? source : logicalBoardPixels(source, scale);
  const colors = new Set<number>();
  let partialAlpha = 0, transparent = 0, isolated = 0, outline = 0, perimeter = 0;
  let baseline = -1, minX = width, maxX = -1;
  function opaque(x: number, y: number) {
    return x >= 0 && x < width && y >= 0 && y < height && data[(y * width + x) * 4 + 3] >= 128;
  }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const offset = (y * width + x) * 4, alpha = data[offset + 3];
    if (alpha > 0 && alpha < 255) partialAlpha++;
    if (alpha < 128) { transparent++; continue; }
    const [r, g, b] = [data[offset], data[offset + 1], data[offset + 2]];
    if (colors.size < 4097) colors.add(r * 65536 + g * 256 + b);
    baseline = y; minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    const neighbors = Number(opaque(x - 1, y)) + Number(opaque(x + 1, y)) + Number(opaque(x, y - 1)) + Number(opaque(x, y + 1));
    if (neighbors === 4) continue;
    perimeter++;
    if (r * 0.2126 + g * 0.7152 + b * 0.0722 < 86) outline++;
    if (!neighbors && !opaque(x - 1, y - 1) && !opaque(x + 1, y - 1)
      && !opaque(x - 1, y + 1) && !opaque(x + 1, y + 1)) isolated++;
  }
  return { width, height, scale, colors: colors.size, partialAlpha, transparent, isolated, baseline,
    outline: perimeter ? Math.round(outline * 100 / perimeter) : 0,
    center: maxX < 0 ? undefined : Math.round((minX + maxX - width + 1) / 2) };
}
