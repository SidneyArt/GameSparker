import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { localImageLayout, packLocalReference, restoreLocalCanvas, visibleLocalFrames } from '../server/image-layout.ts';

test('round-trips a wide transparent effect strip through a contact sheet in frame order', async () => {
  const background = { r: 0, g: 0, b: 0, alpha: 0 };
  const dimensions = { width: 512, height: 64, alpha: true };
  const layout = localImageLayout({ brief: '按参考图生成一张扬尘特效序列图。' }, dimensions);
  assert.deepEqual([layout.columns, layout.rows, layout.tiles.length], [4, 2, 8]);
  const cells = await Promise.all(layout.tiles.map(async (_, index) => ({
    input: await sharp({ create: { width: 16, height: 12, channels: 4, background: { r: 30, g: 75 + 20 * index, b: 25 } } }).png().toBuffer(),
    left: index * 64 + 24, top: 26,
  })));
  const strip = await sharp({ create: { width: 512, height: 64, channels: 4, background } }).composite(cells).png().toBuffer();
  const packed = await packLocalReference(strip, layout);
  const original = await sharp(packed).flatten({ background: '#ff00ff' }).png().toBuffer();
  const output = await restoreLocalCanvas(original, layout);
  const { data, info } = await sharp(output).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height, info.channels], [512, 64, 4]);
  for (let i = 0; i < 8; i++) {
    const center = (32 * 512 + i * 64 + 32) * 4;
    assert.deepEqual([...data.subarray(center, center + 4)], [30, 75 + 20 * i, 25, 255]);
    assert.equal(data[i * 64 * 4 + 3], 0);
  }
});

test('keeps a panorama whole and rejects a strip with unequal cell widths', () => {
  const panorama = { width: 512, height: 64, alpha: false };
  const layout = localImageLayout({ brief: 'Paint a mountain panorama.' }, panorama);
  assert.equal(layout.tiles.length, 1);
  assert.equal(layout.transparent, false);
  assert.throws(() => localImageLayout({ brief: 'Animation strip', width: 510, frames: 8 }), /帧数整除/);
});

test('detects sparse particles and fully transparent frames separately', async () => {
  const pixels = Buffer.alloc(12 * 4 * 4);
  pixels[(12 + 3) * 4 + 3] = 200;
  pixels[(2 * 12 + 11) * 4 + 3] = 25;
  const strip = await sharp(pixels, { raw: { width: 12, height: 4, channels: 4 } }).png().toBuffer();
  assert.deepEqual(await visibleLocalFrames(strip, 3), [true, false, true]);
});
