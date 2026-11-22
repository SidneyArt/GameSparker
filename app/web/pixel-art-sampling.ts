import type { PixelArtAlgorithm, PixelArtColor, PixelArtSource } from './pixel-art-engine.ts';

const linear = Float64Array.from({ length: 256 }, (_, value) => {
  const srgb = value / 255;
  return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
});

function toSrgb(value: number) {
  return 255 * (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055);
}

type Block = { left: number; top: number; right: number; bottom: number };
type ColorSampler = (block: Block) => PixelArtColor | undefined;

function sampleBlocks(source: PixelArtSource, size: number, width: number, height: number, linearLight: boolean, color?: ColorSampler) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const top = y * size;
    const bottom = Math.min(top + size, source.height);
    for (let x = 0; x < width; x++) {
      const left = x * size;
      const right = Math.min(left + size, source.width);
      let red = 0, green = 0, blue = 0, alpha = 0;
      for (let row = top; row < bottom; row++) {
        for (let index = (row * source.width + left) * 4; index < (row * source.width + right) * 4; index += 4) {
          const coverage = source.data[index + 3];
          if (!coverage) continue;
          const r = source.data[index], g = source.data[index + 1], b = source.data[index + 2];
          red += (linearLight ? linear[r] : r) * coverage;
          green += (linearLight ? linear[g] : g) * coverage;
          blue += (linearLight ? linear[b] : b) * coverage;
          alpha += coverage;
        }
      }
      const offset = (y * width + x) * 4;
      data[offset + 3] = alpha / ((right - left) * (bottom - top));
      if (!data[offset + 3]) continue;
      const sampled = color?.({ left, top, right, bottom });
      if (sampled) data.set(sampled, offset);
      else {
        data[offset] = linearLight ? toSrgb(red / alpha) : red / alpha;
        data[offset + 1] = linearLight ? toSrgb(green / alpha) : green / alpha;
        data[offset + 2] = linearLight ? toSrgb(blue / alpha) : blue / alpha;
      }
    }
  }
  return data;
}

function centerOffset(source: PixelArtSource, { left, top, right, bottom }: Block) {
  return (Math.floor((top + bottom) / 2) * source.width + Math.floor((left + right) / 2)) * 4;
}

function nearestSample(source: PixelArtSource, centered: boolean): ColorSampler {
  return block => {
    const { data, width } = source;
    const offset = centered ? centerOffset(source, block) : (block.top * width + block.left) * 4;
    if (data[offset + 3]) return [data[offset], data[offset + 1], data[offset + 2]];
  };
}

const labBoundary = (6 / 29) ** 3;
const labCurve = (value: number) => value > labBoundary ? Math.cbrt(value) : value * (841 / 108) + 4 / 29;
const inverseLabCurve = (value: number) => value > 6 / 29 ? value ** 3 : (value - 4 / 29) * (108 / 841);

function labRgb(lightness: number, a: number, b: number): PixelArtColor {
  const mid = (lightness + 16) / 116;
  const x = 0.95047 * inverseLabCurve(mid + a / 500);
  const y = inverseLabCurve(mid);
  const z = 1.08883 * inverseLabCurve(mid - b / 200);
  return [toSrgb(3.2404542 * x - 1.5371385 * y - 0.4985314 * z),
    toSrgb(-0.9692660 * x + 1.8760108 * y + 0.0415560 * z),
    toSrgb(0.0556434 * x - 0.2040259 * y + 1.0572252 * z)];
}

// PixelOE's center and contrast modes use median Lab chroma and select the lightness independently.
function labSample(source: PixelArtSource, size: number, contrast: boolean): ColorSampler {
  const capacity = Math.min(size, source.width) * Math.min(size, source.height);
  const l = new Float64Array(capacity), a = new Float64Array(capacity), b = new Float64Array(capacity);
  const { data, width } = source;
  return block => {
    const { left, top, right, bottom } = block;
    const center = centerOffset(source, block);
    let count = 0, mean = 0, centerLightness: number | undefined;
    for (let y = top; y < bottom; y++) {
      for (let index = (y * width + left) * 4; index < (y * width + right) * 4; index += 4) {
        if (!data[index + 3]) continue;
        const r = linear[data[index]], g = linear[data[index + 1]], blue = linear[data[index + 2]];
        const x = labCurve((0.4124564 * r + 0.3575761 * g + 0.1804375 * blue) / 0.95047);
        const y = labCurve(0.2126729 * r + 0.7151522 * g + 0.0721750 * blue);
        const z = labCurve((0.0193339 * r + 0.1191920 * g + 0.9503041 * blue) / 1.08883);
        l[count] = 116 * y - 16;
        a[count] = 500 * (x - y);
        b[count] = 200 * (y - z);
        if (index === center) centerLightness = l[count];
        mean += l[count++];
      }
    }
    const index = (count - 1) >> 1;
    const lightness = l.subarray(0, count).sort();
    const median = lightness[index];
    let value = centerLightness ?? median;
    if (contrast) {
      const darkest = lightness[0], brightest = lightness[count - 1];
      mean /= count;
      if (median < mean && brightest - median > median - darkest) value = darkest;
      else if (median > mean && brightest - median < median - darkest) value = brightest;
    }
    return labRgb(value, a.subarray(0, count).sort()[index], b.subarray(0, count).sort()[index]);
  };
}

function distance(color: PixelArtColor, r: number, g: number, b: number) {
  return (color[0] - r) ** 2 + (color[1] - g) ** 2 + (color[2] - b) ** 2;
}

// Adapt PixelOE's k-centroid rule to RGBA. Seed from real colors to keep hue-only edges distinct.
function centroidSample(source: PixelArtSource): ColorSampler {
  const { data, width } = source;
  return ({ left, top, right, bottom }) => {
    const high: PixelArtColor = [0, 0, 0], low: PixelArtColor = [255, 255, 255], mean: PixelArtColor = [0, 0, 0];
    let sum = 0;
    for (let y = top; y < bottom; y++) {
      for (let index = (y * width + left) * 4; index < (y * width + right) * 4; index += 4) {
        const weight = data[index + 3];
        if (!weight) continue;
        sum += weight;
        for (let channel = 0; channel < 3; channel++) {
          const value = data[index + channel];
          high[channel] = Math.max(high[channel], value);
          low[channel] = Math.min(low[channel], value);
          mean[channel] += value * weight;
        }
      }
    }
    if (distance(high, ...low) === 0) return high;
    const range = high.map((value, channel) => value - low[channel]);
    const axis = range.indexOf(Math.max(...range));
    let highSeed = -1, lowSeed = -1;
    for (let y = top; y < bottom && (highSeed < 0 || lowSeed < 0); y++) {
      for (let index = (y * width + left) * 4; index < (y * width + right) * 4; index += 4) {
        if (!data[index + 3]) continue;
        if (highSeed < 0 && data[index + axis] === high[axis]) highSeed = index;
        if (lowSeed < 0 && data[index + axis] === low[axis]) lowSeed = index;
      }
    }
    for (let channel = 0; channel < 3; channel++) {
      high[channel] = data[highSeed + channel];
      low[channel] = data[lowSeed + channel];
    }
    for (let step = 0; step < 4; step++) {
      const highSum = [0, 0, 0], lowSum = [0, 0, 0];
      let highWeight = 0, lowWeight = 0;
      for (let y = top; y < bottom; y++) {
        for (let index = (y * width + left) * 4; index < (y * width + right) * 4; index += 4) {
          const weight = data[index + 3];
          if (!weight) continue;
          const r = data[index], g = data[index + 1], b = data[index + 2];
          const nearerHigh = distance(high, r, g, b) <= distance(low, r, g, b);
          const row = nearerHigh ? highSum : lowSum;
          row[0] += r * weight;
          row[1] += g * weight;
          row[2] += b * weight;
          if (nearerHigh) highWeight += weight;
          else lowWeight += weight;
        }
      }
      if (!highWeight || !lowWeight) return [mean[0] / sum, mean[1] / sum, mean[2] / sum];
      let movement = 0;
      for (let channel = 0; channel < 3; channel++) {
        const nextHigh = highSum[channel] / highWeight, nextLow = lowSum[channel] / lowWeight;
        movement = Math.max(movement, Math.abs(nextHigh - high[channel]), Math.abs(nextLow - low[channel]));
        high[channel] = nextHigh;
        low[channel] = nextLow;
      }
      if (movement < 1) break;
    }
    const r = mean[0] / sum, g = mean[1] / sum, b = mean[2] / sum;
    return distance(high, r, g, b) <= distance(low, r, g, b) ? high : low;
  };
}

function expandOutline(source: PixelArtSource, size: number): PixelArtSource {
  const { data, width, height } = source;
  const output = data.slice();
  const values = new Uint8Array(width * height);
  for (let i = 0; i < values.length; i++) {
    const offset = i * 4;
    values[i] = (54 * data[offset] + 183 * data[offset + 1] + 19 * data[offset + 2]) >> 8;
  }
  const radius = Math.max(1, Math.min(3, Math.round(size / 6)));
  const neighborhood = new Uint8Array(9);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const pixel = y * width + x, offset = pixel * 4;
      if (!data[offset + 3]) continue;
      let darkest = pixel, brightest = pixel, count = 0;
      for (let dy = -radius; dy <= radius; dy += radius) {
        const row = y + dy;
        if (row < 0 || row >= height) continue;
        for (let dx = -radius; dx <= radius; dx += radius) {
          const column = x + dx, sample = row * width + column;
          if (column < 0 || column >= width || !data[sample * 4 + 3]) continue;
          const lightness = values[sample];
          neighborhood[count++] = lightness;
          if (lightness < values[darkest]) darkest = sample;
          if (lightness > values[brightest]) brightest = sample;
        }
      }
      // Blend the local erosion and dilation by edge polarity, leaving weak texture mostly alone.
      const dark = values[darkest], bright = values[brightest];
      if (bright - dark < 24) continue;
      const median = neighborhood.subarray(0, count).sort()[(count - 1) >> 1];
      const erode = 1 / (1 + Math.exp(-((median / 255 - .5) * 10 + (2 * median - dark - bright) * 3 / 255)));
      const amount = Math.min(1, (bright - dark - 24) / 64) * .65;
      for (let channel = 0; channel < 3; channel++) {
        const expanded = data[darkest * 4 + channel] * erode + data[brightest * 4 + channel] * (1 - erode);
        output[offset + channel] = data[offset + channel] * (1 - amount) + expanded * amount;
      }
    }
  }
  return { width, height, data: output };
}

type Filter = 'bilinear' | 'bicubic' | 'lanczos';
type Span = { first: number; weights: Float64Array };

function sinc(x: number) { return x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x); }

function filterWeight(filter: Filter, distance: number) {
  const t = Math.abs(distance);
  if (filter === 'bilinear') return Math.max(0, 1 - t);
  if (filter === 'lanczos') return t < 3 ? sinc(t) * sinc(t / 3) : 0;
  if (t >= 2) return 0;
  const a = -.75;
  return t < 1 ? ((a + 2) * t - (a + 3)) * t * t + 1 : ((a * t - 5 * a) * t + 8 * a) * t - 4 * a;
}

function filterSpans(length: number, cells: number, size: number, filter: Filter): Span[] {
  return Array.from({ length: cells }, (_, i) => {
    const begin = i * size, end = Math.min(length, begin + size);
    const center = (begin + end - 1) / 2;
    const scale = filter === 'lanczos' ? size : 1;
    const support = filter === 'lanczos' ? 3 * scale : filter === 'bicubic' ? 2 : 1;
    const first = Math.max(0, Math.ceil(center - support));
    const last = Math.min(length - 1, Math.floor(center + support));
    const weights = Float64Array.from({ length: last - first + 1 }, (_, index) => filterWeight(filter, (first + index - center) / scale));
    return { first, weights };
  });
}

function filteredColors(source: PixelArtSource, pixels: Uint8ClampedArray<ArrayBuffer>, size: number, width: number, height: number, filter: Filter) {
  const horizontal = filterSpans(source.width, width, size, filter);
  const vertical = filterSpans(source.height, height, size, filter);
  const rows = new Map<number, Float64Array>();
  const sums = new Float64Array(width * 4);
  function horizontalRow(y: number) {
    const row = new Float64Array(width * 4);
    for (let x = 0; x < width; x++) {
      const { first, weights } = horizontal[x];
      const out = x * 4;
      for (let tap = 0; tap < weights.length; tap++) {
        const i = (y * source.width + first + tap) * 4;
        const weight = weights[tap] * source.data[i + 3];
        row[out] += source.data[i] * weight;
        row[out + 1] += source.data[i + 1] * weight;
        row[out + 2] += source.data[i + 2] * weight;
        row[out + 3] += weight;
      }
    }
    return row;
  }
  // Cache only the scanlines in the current vertical window, including for large Lanczos reductions.
  for (let y = 0; y < height; y++) {
    const { first, weights } = vertical[y];
    for (const line of rows.keys()) if (line < first) rows.delete(line);
    sums.fill(0);
    for (let tap = 0; tap < weights.length; tap++) {
      const line = first + tap;
      let row = rows.get(line);
      if (!row) {
        row = horizontalRow(line);
        rows.set(line, row);
      }
      for (let i = 0; i < sums.length; i++) sums[i] += row[i] * weights[tap];
    }
    for (let i = 0; i < sums.length; i += 4) {
      const offset = y * sums.length + i, coverage = sums[i + 3];
      if (pixels[offset + 3] && coverage > 1e-6) {
        pixels[offset] = sums[i] / coverage;
        pixels[offset + 1] = sums[i + 1] / coverage;
        pixels[offset + 2] = sums[i + 2] / coverage;
      }
    }
  }
  return pixels;
}

export function samplePixelArt(source: PixelArtSource, size: number, width: number, height: number, algorithm: PixelArtAlgorithm) {
  switch (algorithm) {
    case 'outline': {
      const expanded = expandOutline(source, size);
      return sampleBlocks(expanded, size, width, height, true, labSample(expanded, size, true));
    }
    case 'contrast': case 'center':
      return sampleBlocks(source, size, width, height, true, labSample(source, size, algorithm === 'contrast'));
    case 'k-centroid':
      return sampleBlocks(source, size, width, height, true, centroidSample(source));
    case 'nearest': case 'nearest-exact':
      return sampleBlocks(source, size, width, height, true, nearestSample(source, algorithm === 'nearest-exact'));
    case 'bilinear': case 'bicubic': case 'lanczos':
      return filteredColors(source, sampleBlocks(source, size, width, height, true), size, width, height, algorithm);
    default:
      return sampleBlocks(source, size, width, height, algorithm !== 'area');
  }
}
