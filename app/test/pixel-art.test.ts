import assert from 'node:assert/strict';
import { test } from 'node:test';
import { convertPixelArt, pixelArtAlgorithms } from '../web/pixel-art-engine.ts';
import type { PixelArtOptions, PixelArtSource } from '../web/pixel-art-engine.ts';

const options: PixelArtOptions = { pixelSize: 1, palette: 'original', dither: false };

test('pixel blocks preserve partial edges and ignore the colors of fully transparent samples', () => {
  const image: PixelArtSource = {
    width: 3, height: 3,
    data: new Uint8ClampedArray([
      255, 0, 0, 255,      0, 255, 0, 0,        0, 0, 255, 255,
      0, 255, 0, 0,        0, 255, 0, 0,        0, 0, 255, 255,
      0, 255, 0, 128,      0, 255, 0, 128,      255, 0, 0, 0,
    ]),
  };
  const result = convertPixelArt(image, { ...options, pixelSize: 2 });
  assert.deepEqual([result.width, result.height], [2, 2]);
  assert.deepEqual([...result.data], [
    255, 0, 0, 64,       0, 0, 255, 255,
    0, 255, 0, 128,      0, 0, 0, 0,
  ]);
});

test('a source that fits the requested palette keeps its exact colors and alpha', () => {
  const image = { width: 3, height: 1, data: new Uint8ClampedArray([
    201, 121, 244, 255,
    203, 125, 247, 64,
    255, 255, 0, 0,
  ]) };
  const result = convertPixelArt(image, { ...options, palette: 4, dither: true });
  assert.deepEqual(result.colors, [[201, 121, 244], [203, 125, 247]]);
  assert.deepEqual([...result.data], [...image.data.subarray(0, 8), 0, 0, 0, 0]);
  assert.equal(image.data[8], 255);
});

test('palette reduction and dithering are deterministic, preserve alpha, and respect transparent gaps', () => {
  const width = 64;
  const gap = 34;
  const samples = Uint8ClampedArray.from({ length: width * 4 }, (_, index) => {
    const x = index >> 2;
    if (index % 4 === 3) return x === gap ? 0 : x % 7 === 0 ? 127 : 255;
    return Math.round(255 * x / (width - 1));
  });
  const image = { width, height: 1, data: samples };
  const plain = convertPixelArt(image, { ...options, palette: 4 });
  const ditherOptions: PixelArtOptions = { ...options, palette: 4, dither: true };
  const dithered = convertPixelArt(image, ditherOptions);
  assert.deepEqual(dithered, convertPixelArt(image, ditherOptions));
  assert.deepEqual(dithered.colors, plain.colors);
  assert.notDeepEqual(dithered.data, plain.data);
  const colors = new Set<string>();
  for (let x = 0; x < width; x++) {
    const offset = x * 4;
    assert.equal(dithered.data[offset + 3], samples[offset + 3]);
    if (x !== gap) colors.add(String(dithered.data.subarray(offset, offset + 3)));
  }
  assert.equal(colors.size, 4);
  const gapOffset = gap * 4;
  assert.deepEqual([...dithered.data.subarray(gapOffset, gapOffset + 4)], [0, 0, 0, 0]);
  assert.deepEqual(dithered.data.subarray(gapOffset + 4, gapOffset + 8), plain.data.subarray(gapOffset + 4, gapOffset + 8));
});

test('zero dimensions, incomplete RGBA input, and invalid pixel sizes are rejected', () => {
  const image = { width: 1, height: 1, data: new Uint8ClampedArray(4) };
  assert.throws(() => convertPixelArt({ ...image, width: 0 }, options), RangeError);
  assert.throws(() => convertPixelArt({ ...image, height: 2 }, options), RangeError);
  assert.throws(() => convertPixelArt(image, { ...options, pixelSize: 0.5 }), RangeError);
});

test('each sampler preserves the grid and coverage, ignores hidden RGB, and still applies the requested palette', () => {
  const image = {
    width: 7, height: 5,
    data: Uint8ClampedArray.from({ length: 7 * 5 * 4 }, (_, index) => index % 4 === 3 ? [0, 128, 255][(index >> 2) % 3] : (index * 29) % 256),
  };
  const masked = { ...image, data: image.data.map((value, index) => image.data[index | 3] ? value : 0) };
  const settings = { ...options, pixelSize: 2, palette: 4, dither: true } as const;
  const baseline = convertPixelArt(image, settings);
  const alpha = (data: Uint8ClampedArray) => data.filter((_, index) => index % 4 === 3);
  for (const { id } of pixelArtAlgorithms) {
    const result = convertPixelArt(image, { ...settings, algorithm: id });
    assert.deepEqual([result.width, result.height], [4, 3], id);
    assert.deepEqual(alpha(result.data), alpha(baseline.data), id);
    assert(result.colors.length <= 4, id);
    assert.deepEqual(result, convertPixelArt(masked, { ...settings, algorithm: id }), id);
    assert.deepEqual(convertPixelArt(image, { ...options, algorithm: id }).data, masked.data, id);
  }
});

test('resampling uses independent nearest, interpolation, Lanczos and area kernels', () => {
  const image = { width: 7, height: 1, data: new Uint8ClampedArray([0, 0, 0, 240, 20, 20, 100].flatMap(value => [value, value, value, 255])) };
  const channels = (algorithm: PixelArtOptions['algorithm']) => [...convertPixelArt(image, { ...options, pixelSize: 2, algorithm }).data]
    .filter((_, index) => index % 4 === 0);
  assert.deepEqual(channels('nearest'), [0, 0, 20, 100]);
  assert.deepEqual(channels('nearest-exact'), [0, 240, 20, 100]);
  assert.deepEqual(channels('bilinear'), [0, 120, 20, 100]);
  assert.deepEqual(channels('bicubic'), [0, 141, 0, 100]);
  assert.deepEqual(channels('lanczos'), [0, 105, 59, 53]);
  assert.deepEqual(channels('area'), [0, 120, 20, 100]);
  assert.deepEqual(channels('average'), [0, 176, 20, 100]);
});

test('PixelOE controls choose lightness and clusters before the palette remaps colors', () => {
  const image = { width: 3, height: 3, data: new Uint8ClampedArray([30, 30, 30, 30, 140, 30, 240, 30, 30].flatMap(value => [value, value, value, 255])) };
  const convert = (algorithm: PixelArtOptions['algorithm']) => convertPixelArt(image, { ...options, pixelSize: 3, algorithm });
  assert.deepEqual([...convert('center').data], [140, 140, 140, 255]);
  assert.deepEqual([...convert('contrast').data], [30, 30, 30, 255]);
  assert.notDeepEqual(convert('outline').data, convert('contrast').data);

  const chromaticEdge = { width: 3, height: 1, data: new Uint8ClampedArray([255, 0, 0, 255, 255, 0, 0, 255, 0, 255, 0, 255]) };
  const cluster = convertPixelArt(chromaticEdge, { ...options, pixelSize: 3, algorithm: 'k-centroid' });
  assert.deepEqual([...cluster.data], [255, 0, 0, 255]);
});
