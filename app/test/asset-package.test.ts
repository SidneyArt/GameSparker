import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { zipSync, strToU8 } from 'fflate';
import sharp from 'sharp';
import { deliverySchema, godotAssetPath, readAssetPackage } from '../server/asset-package.ts';
import { sha256 } from '../server/files.ts';

async function packageExample() {
  const image = await sharp({ create: { width: 16, height: 20, channels: 4, background: '#17aa66ee' } }).png().toBuffer();
  const assetId = randomUUID();
  const manifest = {
    schema: deliverySchema, projectId: randomUUID(), assets: [{
      assetId, versionId: randomUUID(), path: godotAssetPath(assetId), ordinal: 2, name: '商店道具',
      sha256: sha256(image), bytes: image.length, width: 16, height: 20,
    }],
  };
  return { image, manifest, path: manifest.assets[0].path };
}

test('delivery package accepts stored and deflated PNGs plus standard archive directories', async () => {
  const { image, manifest, path } = await packageExample();
  for (const level of [0, 6] as const) {
    const zip = Buffer.from(zipSync({
      'manifest.json': strToU8(JSON.stringify(manifest)), [path]: image,
      'assets/': new Uint8Array(), 'assets/gamesparker/': new Uint8Array(),
    }, { level }));
    const pack = await readAssetPackage(zip);
    assert.equal(pack.sourceProjectId, manifest.projectId);
    assert.equal(pack.packageSha256, sha256(zip));
    assert.deepEqual(pack.entries[0].bytes, image);
    assert.equal(pack.entries[0].object.alpha, true);
  }
});

test('delivery import rejects unknown files, nonregular entries and wrong hashes', async () => {
  const { image, manifest, path } = await packageExample();
  const input = { 'manifest.json': strToU8(JSON.stringify(manifest)), [path]: image };
  await assert.rejects(readAssetPackage(Buffer.from(zipSync({ ...input, 'other.png': image }))), /未登记文件/);
  await assert.rejects(readAssetPackage(Buffer.from(zipSync({
    ...input, [path]: [image, { os: 3, attrs: 0xa1ff0000 }],
  }))), /普通文件/);
  manifest.assets[0].sha256 = '0'.repeat(64);
  await assert.rejects(readAssetPackage(Buffer.from(zipSync({ ...input, 'manifest.json': strToU8(JSON.stringify(manifest)) }))), /哈希或尺寸/);
});
