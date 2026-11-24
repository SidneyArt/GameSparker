import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import sharp from 'sharp';
import { rasterThumbnail } from '../server/raster-thumbnail.ts';
import { needsRasterThumbnail } from '../shared/media.ts';

test('large raster thumbnails bound download dimensions, preserve alpha, and share concurrent renders', async () => {
  const asset = await sharp({ create: { width: 2400, height: 1800, channels: 4, background: '#365994aa' } }).png().toBuffer();
  const digest = randomUUID();
  let reads = 0;
  const load = async () => { reads++; return asset; };
  assert.equal(needsRasterThumbnail('image/png', 2400, 1800), true);
  assert.equal(needsRasterThumbnail('image/png', 256, 256), false);
  assert.equal(needsRasterThumbnail('application/x-aseprite', 2400, 1800), false);
  const [first, second] = await Promise.all([rasterThumbnail(digest, load, 'image/png'), rasterThumbnail(digest, load, 'image/png')]);
  assert.equal(reads, 1);
  assert.equal(first, second);
  assert.equal(first.mime, 'image/webp');
  const result = await sharp(first.bytes).metadata();
  assert.deepEqual([result.width, result.height, result.hasAlpha], [512, 384, true]);
  assert.ok(first.bytes.length < asset.length / 10);
});
