import test from 'node:test';
import assert from 'node:assert/strict';
import { expandImageOutline } from '../web/image-outline.ts';

test('expands into transparent padding using the chosen outline color and radius', () => {
  const source = { width: 2, height: 1, data: new Uint8ClampedArray([45, 92, 137, 255, 173, 28, 8, 128]) };
  const result = expandImageOutline(source, { color: '#f5c020', width: 2 });
  const pixel = (x: number, y: number) => Array.from(result.data.subarray((y * result.width + x) * 4, (y * result.width + x + 1) * 4));
  assert.deepEqual([result.width, result.height], [6, 5]);
  assert.deepEqual(pixel(0, 2), [245, 192, 32, 255]);
  assert.deepEqual(pixel(5, 2), [245, 192, 32, 255]);
  assert.deepEqual(pixel(0, 0), [0, 0, 0, 0]);
  assert.deepEqual(pixel(2, 2), [45, 92, 137, 255]);
  assert.deepEqual(pixel(3, 2), [173, 28, 8, 128]);
});

test('faint alpha in the canvas does not swallow or spread the outline', () => {
  const source = { width: 5, height: 5, data: new Uint8ClampedArray(5 * 5 * 4) };
  for (let i = 0; i < source.data.length; i += 4) source.data.set([0, 0, 0, 3], i);
  source.data.set([52, 90, 167, 253], (2 * 5 + 2) * 4);
  source.data.set([0, 0, 0, 64], (2 * 5 + 3) * 4);
  const result = expandImageOutline(source, { color: '#ffffff', width: 1 });
  const pixel = (x: number, y: number) => Array.from(result.data.subarray((y * result.width + x) * 4, (y * result.width + x + 1) * 4));
  assert.deepEqual(pixel(3, 3), [52, 90, 167, 253]);
  assert.deepEqual(pixel(3, 2), [252, 252, 252, 255]);
  assert.deepEqual(pixel(4, 3), [191, 191, 191, 255]);
  assert.deepEqual(pixel(2, 2), [0, 0, 0, 3]);
  assert.deepEqual(pixel(0, 0), [0, 0, 0, 0]);
});

test('solid outlines use the exact chosen color over partially transparent edges', () => {
  const source = { width: 3, height: 1, data: new Uint8ClampedArray([52, 90, 167, 255, 5, 120, 227, 96, 73, 32, 17, 3]) };
  const result = expandImageOutline(source, { color: '#f5c020', width: 1, solidColor: true });
  const pixel = (x: number, y: number) => Array.from(result.data.subarray((y * result.width + x) * 4, (y * result.width + x + 1) * 4));
  assert.deepEqual(pixel(1, 1), [52, 90, 167, 255]);
  assert.deepEqual(pixel(2, 1), [245, 192, 32, 255]);
  assert.deepEqual(pixel(1, 0), [245, 192, 32, 255]);
  assert.deepEqual(pixel(3, 1), [73, 32, 17, 3]);
});

test('ignores hidden RGB values in fully transparent pixels', () => {
  const result = expandImageOutline({ width: 1, height: 1, data: new Uint8ClampedArray([200, 100, 50, 0]) }, { color: '#ffffff', width: 1 });
  assert.deepEqual(result.data, new Uint8ClampedArray(3 * 3 * 4));
});

test('shifted outlines paint on both sides and pad by the remaining outward width', () => {
  const original = [52, 90, 167, 255], ink = [245, 192, 32, 255];
  const source = { width: 5, height: 5, data: new Uint8ClampedArray(Array.from({ length: 25 }, () => original).flat()) };
  const result = expandImageOutline(source, { color: '#f5c020', width: 2, inwardOffset: 1, solidColor: true });
  assert.deepEqual([result.width, result.height], [7, 7]);
  const row = 3 * result.width * 4;
  assert.deepEqual(Array.from(result.data.subarray(row, row + result.width * 4)), [ink, ink, original, original, original, ink, ink].flat());
});

test('an offset greater than the outline width positions the stroke fully inside the canvas', () => {
  const original = [52, 90, 167, 255], ink = [245, 192, 32, 255];
  const source = { width: 5, height: 5, data: new Uint8ClampedArray(Array.from({ length: 25 }, () => original).flat()) };
  const result = expandImageOutline(source, { color: '#f5c020', width: 1, inwardOffset: 2 });
  assert.deepEqual([result.width, result.height], [5, 5]);
  const row = 2 * result.width * 4;
  assert.deepEqual(Array.from(result.data.subarray(row, row + result.width * 4)), [original, ink, original, ink, original].flat());
  const trimmed = expandImageOutline(source, { color: '#f5c020', width: 1, inwardOffset: 2, trimOutside: true });
  const clear = [0, 0, 0, 0];
  assert.deepEqual(Array.from(trimmed.data.subarray(row, row + trimmed.width * 4)), [clear, ink, original, ink, clear].flat());
});

test('trimming removes faint exterior pixels and keeps a stroke that extends beyond the silhouette', () => {
  const solid = [52, 90, 167, 255], faded = [255, 0, 0, 3], ink = [245, 192, 32, 255];
  const width = 7;
  const source = { width, height: 7, data: new Uint8ClampedArray(width * 7 * 4) };
  for (let y = 2; y <= 4; y++) for (let x = 2; x <= 4; x++) source.data.set(solid, (y * width + x) * 4);
  source.data.set(faded, (3 * width) * 4);
  const options = { color: '#f5c020', width: 2, inwardOffset: 1 };
  const clean = expandImageOutline(source, { ...options, trimOutside: true });
  const original = expandImageOutline(source, options);
  const at = (image: typeof clean, x: number) => [...image.data.subarray((4 * image.width + x) * 4, (4 * image.width + x + 1) * 4)];
  assert.deepEqual(at(clean, 1), [0, 0, 0, 0]);
  assert.deepEqual(at(original, 1), faded);
  assert.deepEqual(at(clean, 2), ink);
  assert.deepEqual(at(clean, 4), solid);
  assert.deepEqual(expandImageOutline(source, { ...options, inwardOffset: 0, trimOutside: true }),
    expandImageOutline(source, { ...options, inwardOffset: 0 }));
});
