import test from 'node:test';
import assert from 'node:assert/strict';
import { chromaKeyEdgeParameters, chromaKeyPresets, defaultChromaKeyEdge, removeChromaKey } from '../web/chroma-key.ts';
import { frameTimes, insertFrameTime, latestFrameTime, moveFrameTime } from '../web/video-frame-selection.ts';

test('chroma key removes the selected backdrop and preserves foreground and existing alpha', () => {
  const source = { width: 4, height: 1, data: new Uint8ClampedArray([
    0, 255, 0, 255, 160, 0, 255, 255, 35, 65, 110, 120, 255, 0, 0, 0,
  ]) };
  const alpha = (color: string) => [...removeChromaKey(source, { color, tolerance: 0, feather: 0 }).data]
    .filter((_, index) => index % 4 === 3);
  assert.deepEqual(alpha(chromaKeyPresets.green), [0, 255, 120, 0]);
  assert.deepEqual(alpha(chromaKeyPresets.purple), [255, 0, 120, 0]);
  assert.deepEqual(alpha('#23416e'), [255, 255, 0, 0]);
  assert.equal(source.data[3], 255);
});

test('chroma key feathers the foreground edge without restoring existing transparency', () => {
  const { data } = removeChromaKey({ width: 1, height: 1, data: new Uint8ClampedArray([0, 220, 0, 130]) },
    { color: chromaKeyPresets.green, tolerance: 0, feather: 16 });
  assert.ok(data[3] > 0 && data[3] < 130);
});

test('chroma key cleans backdrop spill along the contour and preserves green foreground pixels', () => {
  const pixel = (r: number, g: number, b: number, a = 255) => [r, g, b, a];
  const green = pixel(0, 255, 0), fringe = pixel(72, 122, 30), bark = pixel(120, 34, 50);
  const leaf = pixel(92, 164, 34), brightLeaf = pixel(115, 214, 52);
  const source = { width: 6, height: 1, data: new Uint8ClampedArray([
    ...green, ...fringe, ...bark, ...leaf, ...brightLeaf, ...brightLeaf,
  ]) };
  const { data } = removeChromaKey(source, { color: chromaKeyPresets.green, tolerance: 20, feather: 10 });
  assert.deepEqual([...data.slice(0, 4)], [0, 0, 0, 0]);
  assert.deepEqual([...data.slice(4, 8)], pixel(120, 34, 50, 153));
  assert.deepEqual([...data.slice(8)], [...bark, ...leaf, ...brightLeaf, ...brightLeaf]);
  const off = removeChromaKey(source, { color: chromaKeyPresets.green, tolerance: 20, feather: 10,
    edge: { ...defaultChromaKeyEdge, enabled: false } });
  assert.deepEqual([...off.data.slice(4, 8)], fringe);
});

test('hard chroma key modes remove or replace the exact inward band without repainting the interior', () => {
  const width = 9, height = 9;
  const backdrop = [0, 255, 0, 255], spill = [28, 148, 12, 255], foliage = [93, 150, 24, 255];
  const transparent = [0, 0, 0, 0], opaqueColor = [17, 34, 51, 255];
  const depth = (x: number, y: number) => Math.min(x, y, width - 1 - x, height - 1 - y);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    data.set(depth(x, y) === 0 ? backdrop : depth(x, y) <= 2 ? spill : foliage, (y * width + x) * 4);
  }
  const source = { width, height, data };
  const base = { color: chromaKeyPresets.green, tolerance: 20, feather: 0 };
  const trim = removeChromaKey(source, { ...base, edge: { ...defaultChromaKeyEdge, mode: 'inset', width: 2 } });
  const solid = removeChromaKey(source, { ...base, edge: { ...defaultChromaKeyEdge, mode: 'solid', width: 2, color: '#112233' } });
  assert.deepEqual([trim.width, trim.height, solid.width, solid.height], [width, height, width, height]);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const index = (y * width + x) * 4;
    const distance = depth(x, y);
    assert.deepEqual([...trim.data.slice(index, index + 4)], distance <= 2 ? transparent : foliage);
    assert.deepEqual([...solid.data.slice(index, index + 4)], distance === 0 ? transparent : distance <= 2 ? opaqueColor : foliage);
  }
  assert.deepEqual([...source.data.slice((width + 1) * 4, (width + 2) * 4)], spill);
});

test('solid chroma key cleanup keeps holes transparent and reaches the canvas boundary', () => {
  const data = new Uint8ClampedArray(5 * 5 * 4);
  for (let offset = 0; offset < data.length; offset += 4) data.set([190, 70, 16, 255], offset);
  data.set([95, 138, 8, 10], 12 * 4);
  const result = removeChromaKey({ width: 5, height: 5, data }, { color: chromaKeyPresets.green, tolerance: 0, feather: 0,
    edge: { ...defaultChromaKeyEdge, mode: 'solid', color: '#000000' } });
  const pixel = (index: number) => [...result.data.slice(index * 4, index * 4 + 4)];
  assert.deepEqual(pixel(0), [0, 0, 0, 255]);
  assert.deepEqual(pixel(7), [0, 0, 0, 255]);
  assert.deepEqual(pixel(12), [0, 0, 0, 0]);
  assert.deepEqual(pixel(6), [190, 70, 16, 255]);
});

test('neighbor edge cleanup extends the nearby interior colors into both edge layers', () => {
  const width = 13, height = 9;
  const backdrop = [0, 255, 0, 255], spill = [28, 148, 12, 255];
  const left = [190, 70, 16, 255], right = [87, 128, 20, 220], island = [132, 84, 90, 255];
  const data = new Uint8ClampedArray(width * height * 4);
  const offset = (x: number, y: number) => (y * width + x) * 4;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const depth = Math.min(x, y, 10 - x, 8 - y);
    data.set(depth <= 0 ? backdrop : depth <= 2 ? spill : x < 5 ? left : right, offset(x, y));
  }
  data.set(backdrop, offset(5, 4));
  data.set(island, offset(11, 4));
  const result = removeChromaKey({ width, height, data }, { color: chromaKeyPresets.green, tolerance: 20, feather: 0,
    edge: { ...defaultChromaKeyEdge, mode: 'neighbor', width: 2 } });
  const pixel = (x: number, y: number) => [...result.data.slice(offset(x, y), offset(x, y) + 4)];
  assert.deepEqual([result.width, result.height], [width, height]);
  assert.deepEqual(pixel(1, 1), left);
  assert.deepEqual(pixel(2, 4), left);
  assert.deepEqual(pixel(3, 3), left);
  assert.deepEqual(pixel(7, 3), right);
  assert.deepEqual(pixel(8, 4), right);
  assert.deepEqual(pixel(9, 4), right);
  assert.deepEqual(pixel(5, 4), [0, 0, 0, 0]);
  assert.deepEqual(pixel(10, 4), [0, 0, 0, 0]);
  assert.deepEqual(pixel(11, 4), island);
});

test('neighbor edge cleanup does not carry distant colors along a thin attached detail', () => {
  const width = 9, height = 13;
  const backdrop = [0, 255, 0, 255], body = [156, 80, 36, 255], detail = [194, 101, 42, 255];
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const color = y >= 1 && y <= 7 && x >= 1 && x <= 7 ? body : y >= 8 && y <= 11 && x === 4 ? detail : backdrop;
    data.set(color, (y * width + x) * 4);
  }
  const result = removeChromaKey({ width, height, data }, { color: chromaKeyPresets.green, tolerance: 20, feather: 0,
    edge: { ...defaultChromaKeyEdge, mode: 'neighbor' } });
  const pixel = (y: number) => [...result.data.slice((y * width + 4) * 4, (y * width + 5) * 4)];
  assert.deepEqual(pixel(8), body);
  assert.deepEqual(pixel(9), body);
  assert.deepEqual(pixel(10), detail);
  assert.deepEqual(pixel(11), detail);
});

test('chromaKeyEdgeParameters encodes disabled, edge modes, and validates width and color', () => {
  assert.deepEqual(chromaKeyEdgeParameters({ ...defaultChromaKeyEdge, enabled: false }), { mode: 0, width: 1, color: [0, 0, 0] });
  assert.deepEqual(chromaKeyEdgeParameters({ ...defaultChromaKeyEdge, enabled: true, mode: 'auto' }), { mode: 1, width: 1, color: [0, 0, 0] });
  assert.deepEqual(chromaKeyEdgeParameters({ ...defaultChromaKeyEdge, enabled: true, mode: 'inset', width: 3 }), { mode: 2, width: 3, color: [0, 0, 0] });
  assert.deepEqual(chromaKeyEdgeParameters({ ...defaultChromaKeyEdge, enabled: true, mode: 'solid', width: 2, color: '#ff0000' }), { mode: 3, width: 2, color: [1, 0, 0] });
  assert.deepEqual(chromaKeyEdgeParameters({ ...defaultChromaKeyEdge, enabled: true, mode: 'neighbor', width: 2 }), { mode: 4, width: 2, color: [0, 0, 0] });
  assert.throws(() => chromaKeyEdgeParameters({ ...defaultChromaKeyEdge, enabled: true, mode: 'inset', width: 0 }), RangeError);
  assert.throws(() => chromaKeyEdgeParameters({ ...defaultChromaKeyEdge, enabled: true, mode: 'solid', width: 2, color: 'bad' }), RangeError);
});

test('video markers sample the selected range and cannot cross adjacent frames', () => {
  const times = frameTimes(2, .5, 3, 4);
  assert.deepEqual(times, [.5, .75, 1, 1.25, 1.5, 1.75]);
  assert.equal(moveFrameTime(times, 1, .2, 2), .501);
  assert.equal(moveFrameTime(times, 1, 1.9, 2), .999);
  assert.equal(moveFrameTime(times, 5, 3, 2), latestFrameTime(2));
  assert.deepEqual(insertFrameTime(times, .9, 2), { index: 2, time: .9 });
  assert.equal(insertFrameTime(times, 1, 2), undefined);
  assert.throws(() => frameTimes(2, NaN, 1, 8));
  assert.throws(() => frameTimes(10, 0, 10, 60));
});
