import assert from 'node:assert/strict';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import sharp from 'sharp';
import { asepriteImage, asepriteInfo } from '../server/aseprite.ts';
import { inspectMedia, readByteRange } from '../server/media.ts';

function chunk(kind: number, content: Buffer) {
  const header = Buffer.alloc(6);
  header.writeUInt32LE(content.length + 6);
  header.writeUInt16LE(kind, 4);
  return Buffer.concat([header, content]);
}

function frame(duration: number, chunks: Buffer[]) {
  const header = Buffer.alloc(16);
  header.writeUInt32LE(16 + chunks.reduce((total, chunk) => total + chunk.length, 0));
  header.writeUInt16LE(0xf1fa, 4);
  header.writeUInt16LE(chunks.length, 6);
  header.writeUInt16LE(duration, 8);
  return Buffer.concat([header, ...chunks]);
}

test('Aseprite frames composite compressed pixels and linked cels at their own offsets', async () => {
  const layer = Buffer.alloc(16);
  layer.writeUInt16LE(1);
  layer[12] = 255;
  const cel = Buffer.alloc(20);
  cel[6] = 255;
  cel.writeUInt16LE(2, 7);
  cel.writeUInt16LE(1, 16);
  cel.writeUInt16LE(1, 18);
  const linked = Buffer.alloc(18);
  linked.writeInt16LE(1, 2);
  linked[6] = 255;
  linked.writeUInt16LE(1, 7);
  const red = [235, 83, 73, 255];
  const first = frame(110, [chunk(0x2004, layer), chunk(0x2005, Buffer.concat([cel, deflateSync(Buffer.from(red))]))]);
  const second = frame(250, [chunk(0x2005, linked)]);
  const header = Buffer.alloc(128);
  header.writeUInt32LE(header.length + first.length + second.length);
  header.writeUInt16LE(0xa5e0, 4);
  header.writeUInt16LE(2, 6);
  header.writeUInt16LE(2, 8);
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(1, 14);
  const sprite = Buffer.concat([header, first, second]);
  assert.deepEqual(asepriteInfo(sprite).frames.map(frame => frame.duration), [110, 250]);
  assert.equal((await inspectMedia(sprite, 'hero.aseprite')).width, 2);
  const pixels = await sharp(await asepriteImage(sprite, 1)).raw().toBuffer();
  assert.deepEqual([...pixels], [0, 0, 0, 0, ...red]);
});

test('media imports distinguish file contents and accept an empty Markdown version', async () => {
  assert.equal((await inspectMedia(Buffer.alloc(0), 'blank.md')).mime, 'text/markdown');
  await assert.rejects(inspectMedia(Buffer.from([0xfa, 0xfa]), 'text.md'), /无法识别/);
  await assert.rejects(inspectMedia(Buffer.from('ordinary text'), 'broken.wav'), /无法识别/);
  await assert.rejects(inspectMedia(Buffer.from(JSON.stringify({
    asset: { version: '2.0' }, meshes: [{}], images: [{ uri: 'texture.png' }],
  })), 'external.gltf'), /内嵌纹理/);
});

test('range requests support suffixes, clamp end offsets, and reject unsatisfiable requests', () => {
  assert.deepEqual(readByteRange('bytes=-20', 100), { start: 80, end: 99 });
  assert.deepEqual(readByteRange('bytes=70-123', 100), { start: 70, end: 99 });
  assert.deepEqual(readByteRange('bytes=4-', 100), { start: 4, end: 99 });
  for (const invalid of ['bytes=100-', 'bytes=-0', 'bytes=4-2', 'bytes=1-2,6-7']) assert.equal(readByteRange(invalid, 100), undefined);
});
