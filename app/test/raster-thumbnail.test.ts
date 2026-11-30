import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

test('raster reads are bounded and queued work is skipped when every requester leaves', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'gamesparker-raster-'));
  const path = join(directory, 'asset');
  t.after(async () => { await unlink(path); await rmdir(directory); });
  const bytes = await sharp({ create: { width: 800, height: 560, channels: 3, background: '#365994' } }).png().toBuffer();
  await writeFile(path, bytes);

  const started = Promise.withResolvers<void>();
  const unblock = Promise.withResolvers<void>();
  let reads = 0;
  const load = async () => {
    if (++reads === 3) started.resolve();
    await unblock.promise;
    return bytes;
  };
  const active = Array.from({ length: 3 }, () => rasterThumbnail(randomUUID(), load, 'image/png'));
  await started.promise;
  let skipped = 0;
  const abandoned = assert.rejects(rasterThumbnail(randomUUID(), async () => {
    skipped++;
    return bytes;
  }, 'image/png', () => false), { statusCode: 499 });
  const digest = randomUUID();
  const noLongerVisible = rasterThumbnail(digest, () => path, 'image/png', () => false);
  const stillVisible = rasterThumbnail(digest, () => path, 'image/png');
  assert.equal(reads, 3);
  unblock.resolve();
  await Promise.all([...active, abandoned]);
  assert.equal(skipped, 0);
  const preview = await stillVisible;
  assert.equal(await noLongerVisible, preview);
  const { width, height } = await sharp(preview.bytes).metadata();
  assert.deepEqual([width, height], [512, 358]);
});
