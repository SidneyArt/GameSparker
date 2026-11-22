export type PixelArtPalette = 'original' | 4 | 8 | 16 | 32 | 64;
export type PixelArtColor = [red: number, green: number, blue: number];
export type PixelArtSource = { width: number; height: number; data: Uint8ClampedArray };
export type PixelArtOptions = { pixelSize: number; palette: PixelArtPalette; dither: boolean };
export type PixelArtResult = {
  width: number;
  height: number;
  data: Uint8ClampedArray<ArrayBuffer>;
  colors: PixelArtColor[];
};
export type PixelArtWorkerRequest = { type: 'source'; source: PixelArtSource }
  | { type: 'convert'; id: number; options: PixelArtOptions };
export type PixelArtWorkerReply = { id: number; result: PixelArtResult } | { id: number; error: string };

const linear = Float64Array.from({ length: 256 }, (_, value) => {
  const srgb = value / 255;
  return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
});

function toSrgb(value: number) {
  return 255 * (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055);
}

function sampleBlocks(source: PixelArtSource, pixelSize: number, width: number, height: number) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const top = y * pixelSize;
    const bottom = Math.min(top + pixelSize, source.height);
    for (let x = 0; x < width; x++) {
      const left = x * pixelSize;
      const right = Math.min(left + pixelSize, source.width);
      let red = 0, green = 0, blue = 0, alpha = 0;
      for (let row = top; row < bottom; row++) {
        for (let index = (row * source.width + left) * 4; index < (row * source.width + right) * 4; index += 4) {
          const coverage = source.data[index + 3];
          if (!coverage) continue;
          red += linear[source.data[index]] * coverage;
          green += linear[source.data[index + 1]] * coverage;
          blue += linear[source.data[index + 2]] * coverage;
          alpha += coverage;
        }
      }
      const offset = (y * width + x) * 4;
      data[offset + 3] = alpha / ((right - left) * (bottom - top));
      if (data[offset + 3]) {
        data[offset] = toSrgb(red / alpha);
        data[offset + 1] = toSrgb(green / alpha);
        data[offset + 2] = toSrgb(blue / alpha);
      }
    }
  }
  return data;
}

type Sample = { color: PixelArtColor; weight: number };

function colorBox(samples: Sample[]) {
  let weight = 0;
  const sum = [0, 0, 0];
  const squares = [0, 0, 0];
  for (const sample of samples) {
    weight += sample.weight;
    for (let channel = 0; channel < 3; channel++) {
      const value = sample.color[channel];
      sum[channel] += value * sample.weight;
      squares[channel] += value * value * sample.weight;
    }
  }
  const color: PixelArtColor = [Math.round(sum[0] / weight), Math.round(sum[1] / weight), Math.round(sum[2] / weight)];
  const variation = squares.map((square, channel) => Math.max(0, square - sum[channel] ** 2 / weight));
  const axis = variation.indexOf(Math.max(...variation));
  return { samples, weight, color, axis, error: variation[0] + variation[1] + variation[2] };
}

function choosePalette(data: Uint8ClampedArray, limit: number): PixelArtColor[] {
  const exact = new Map<number, Sample>();
  const exactLimit = 16 * limit;
  for (let offset = 0; offset < data.length && exact.size <= exactLimit; offset += 4) {
    const weight = data[offset + 3];
    if (!weight) continue;
    const red = data[offset], green = data[offset + 1], blue = data[offset + 2];
    const key = red << 16 | green << 8 | blue;
    const sample = exact.get(key);
    if (sample) sample.weight += weight;
    else exact.set(key, { color: [red, green, blue], weight });
  }
  if (exact.size <= limit) return [...exact.values()].map(sample => sample.color);
  const samples = exact.size <= exactLimit ? [...exact.values()] : colorHistogram(data);

  // Weighted median cut, prioritizing the box with the most color error.
  const boxes = [colorBox(samples)];
  while (boxes.length < limit) {
    let splitIndex = -1;
    for (let i = 0; i < boxes.length; i++) {
      if (boxes[i].samples.length > 1 && (splitIndex < 0 || boxes[i].error > boxes[splitIndex].error)) splitIndex = i;
    }
    if (splitIndex < 0) break;
    const box = boxes[splitIndex];
    box.samples.sort((left, right) => left.color[box.axis] - right.color[box.axis]);
    let middle = 1, weight = box.samples[0].weight;
    while (middle < box.samples.length - 1 && weight < box.weight / 2) {
      weight += box.samples[middle].weight;
      middle++;
    }
    boxes.splice(splitIndex, 1, colorBox(box.samples.slice(0, middle)), colorBox(box.samples.slice(middle)));
  }
  return boxes.map(box => box.color);
}

function colorHistogram(data: Uint8ClampedArray) {
  // Bound the histogram to 5 bits per channel. Keep full RGB sums for each representative.
  const histogram = new Map<number, Sample>();
  for (let offset = 0; offset < data.length; offset += 4) {
    const weight = data[offset + 3];
    if (!weight) continue;
    const red = data[offset], green = data[offset + 1], blue = data[offset + 2];
    const key = (red >> 3) << 10 | (green >> 3) << 5 | blue >> 3;
    let sample = histogram.get(key);
    if (!sample) {
      sample = { color: [0, 0, 0], weight: 0 };
      histogram.set(key, sample);
    }
    sample.weight += weight;
    sample.color[0] += red * weight;
    sample.color[1] += green * weight;
    sample.color[2] += blue * weight;
  }
  const samples = [...histogram.values()];
  for (const sample of samples) {
    for (let channel = 0; channel < 3; channel++) sample.color[channel] /= sample.weight;
  }
  return samples;
}

function nearestColor(palette: PixelArtColor[], red: number, green: number, blue: number) {
  let closest = palette[0], best = Infinity;
  for (const color of palette) {
    const meanRed = (red + color[0]) / 2;
    const distance = (2 + meanRed / 256) * (red - color[0]) ** 2 + 4 * (green - color[1]) ** 2
      + (2 + (255 - meanRed) / 256) * (blue - color[2]) ** 2;
    if (distance < best) {
      closest = color;
      best = distance;
    }
  }
  return closest;
}

function limit(value: number) {
  return Math.min(255, Math.max(0, value));
}

function applyPalette(data: Uint8ClampedArray, width: number, height: number, palette: PixelArtColor[], dither: boolean) {
  if (!palette.length) return;
  const cache = new Map<number, PixelArtColor>();
  let current = new Float32Array(width * 3);
  let next = new Float32Array(width * 3);
  for (let y = 0; y < height; y++) {
    const direction = dither && y % 2 ? -1 : 1;
    const first = direction === 1 ? 0 : width - 1;
    for (let x = first; x >= 0 && x < width; x += direction) {
      const offset = (y * width + x) * 4;
      const alpha = data[offset + 3];
      if (!alpha) continue;
      const errorOffset = x * 3;
      const red = limit(data[offset] + current[errorOffset]);
      const green = limit(data[offset + 1] + current[errorOffset + 1]);
      const blue = limit(data[offset + 2] + current[errorOffset + 2]);
      const key = red << 16 | green << 8 | blue;
      const color = (!dither && cache.get(key)) || nearestColor(palette, red, green, blue);
      if (!dither && cache.size < 65_536) cache.set(key, color);
      data[offset] = color[0];
      data[offset + 1] = color[1];
      data[offset + 2] = color[2];
      if (!dither) continue;

      const coverage = alpha / 255;
      const error = [(red - color[0]) * coverage, (green - color[1]) * coverage, (blue - color[2]) * coverage];
      function diffuse(row: Float32Array, targetX: number, targetY: number, weight: number) {
        if (targetX < 0 || targetX >= width || targetY >= height || !data[(targetY * width + targetX) * 4 + 3]) return;
        const target = targetX * 3;
        row[target] += error[0] * weight;
        row[target + 1] += error[1] * weight;
        row[target + 2] += error[2] * weight;
      }
      diffuse(current, x + direction, y, 7 / 16);
      diffuse(next, x - direction, y + 1, 3 / 16);
      diffuse(next, x, y + 1, 5 / 16);
      diffuse(next, x + direction, y + 1, 1 / 16);
    }
    if (dither) {
      [current, next] = [next, current];
      next.fill(0);
    }
  }
}

export function convertPixelArt(source: PixelArtSource, { pixelSize, palette, dither }: PixelArtOptions): PixelArtResult {
  if (!Number.isSafeInteger(source.width) || source.width < 1 || !Number.isSafeInteger(source.height) || source.height < 1
    || source.data.length !== source.width * source.height * 4 || !Number.isSafeInteger(pixelSize) || pixelSize < 1) {
    throw new RangeError('Image dimensions or pixel size are invalid.');
  }
  const width = Math.ceil(source.width / pixelSize);
  const height = Math.ceil(source.height / pixelSize);
  const data = pixelSize === 1 ? source.data.slice() : sampleBlocks(source, pixelSize, width, height);
  for (let offset = 0; offset < data.length; offset += 4) {
    if (!data[offset + 3]) data[offset] = data[offset + 1] = data[offset + 2] = 0;
  }
  const colors = palette === 'original' ? [] : choosePalette(data, palette);
  if (palette !== 'original') applyPalette(data, width, height, colors, dither);
  return { width, height, data, colors };
}
