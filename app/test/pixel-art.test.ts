import assert from 'node:assert/strict';
import { test } from 'node:test';
import { convertPixelArt } from '../web/pixel-art-engine.ts';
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
