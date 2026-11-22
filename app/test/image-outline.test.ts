import test from 'node:test';
import assert from 'node:assert/strict';
import { expandImageOutline } from '../web/image-outline.ts';

test('expands into transparent padding using the chosen outline color and radius', () => {
  const source = { width: 2, height: 1, data: new Uint8ClampedArray([45, 92, 137, 255, 173, 28, 8, 128]) };
  const result = expandImageOutline(source, { color: '#f5c020', width: 2 });
  const pixel = (x: number, y: number) => Array.from(result.data.subarray((y * result.width + x) * 4, (y * result.width + x + 1) * 4));
  assert.deepEqual([result.width, result.height], [6, 5]);
  assert.deepEqual(pixel(0, 2), [245, 192, 32, 255]);
  assert.deepEqual(pixel(5, 2), [245, 192, 32, 128]);
  assert.deepEqual(pixel(0, 0), [0, 0, 0, 0]);
  assert.deepEqual(pixel(2, 2), [45, 92, 137, 255]);
  assert.deepEqual(pixel(3, 2), [173, 28, 8, 128]);
});

test('ignores hidden RGB values in fully transparent pixels', () => {
  const result = expandImageOutline({ width: 1, height: 1, data: new Uint8ClampedArray([200, 100, 50, 0]) }, { color: '#ffffff', width: 1 });
  assert.deepEqual(result.data, new Uint8ClampedArray(3 * 3 * 4));
});
