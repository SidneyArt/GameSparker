import assert from 'node:assert/strict';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import sharp from 'sharp';
import { asepriteImage, asepriteInfo } from '../server/aseprite.ts';
import { inspectMedia, readByteRange } from '../server/media.ts';
import { modelCover } from '../server/model-previews.ts';
import { formatForFilename, mediaKind } from '../shared/media.ts';
import { parseWhiteboard, whiteboardMime } from '../shared/whiteboard.ts';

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

test('whiteboards preserve drawings, text, arbitrary files and labelled edges and reject damaged graphs', async () => {
  const text = { id: 'n1', type: 'text', text: '场景设计', x: -152, y: 40, width: 240, height: 112 };
  const file = { id: 'n2', type: 'file', file: '资料/source.bin', mime: 'application/octet-stream', data: 'AAEC',
    x: 40, y: -90.5, width: 200, height: 150 };
  const edge = { id: 'line', fromNode: 'n1', toNode: 'n2', fromSide: 'right', toSide: 'top', label: '参考' };
  const link = { id: 'n3', type: 'link', url: 'https://obsidian.md/', x: 0, y: 0, width: 200, height: 100 };
  const group = { id: 'n4', type: 'group', label: '参考资料', x: -200, y: -200, width: 600, height: 600, collapsed: true, collapsedNodes: ['n1'] };
  const drawing = { id: 'n5', type: 'drawing', shape: 'arrow', x: 100, y: 100, width: 20, height: 60, points: [[1, 0], [0, 1]] };
  const styledDrawing = { ...drawing, id: 'n6', color: '#176c9a', strokeWidth: 7 };
  const doc = { nodes: [group, text, file, link, drawing, styledDrawing], edges: [edge], metadata: { revision: 1 } };
  const src = JSON.stringify(doc);
  assert.deepEqual(parseWhiteboard(src), doc);
  assert.deepEqual(parseWhiteboard('\uFEFF{}'), { nodes: [], edges: [] });
  assert.equal((await inspectMedia(Buffer.from(src), '规划.CANVAS')).mime, whiteboardMime);
  assert.equal(mediaKind(formatForFilename('规划.canvas')![1]), 'whiteboard');
  for (const bad of [
    { nodes: [text, text] },
    { nodes: [{ ...link, url: 'javascript:void(0)' }] },
    { nodes: [{ ...file, data: '!!!!' }] },
    { nodes: [{ ...drawing, points: [[2, 0], [0, 1]] }] },
    { nodes: [{ ...drawing, strokeWidth: 0 }] },
    { nodes: [{ ...drawing, strokeWidth: '7' }] },
    { nodes: [{ ...text, width: 0 }] },
    { nodes: [text], edges: [edge] },
    { nodes: [text, file], edges: [{ ...edge, fromSide: 'unknown' }] },
  ]) {
    await assert.rejects(inspectMedia(Buffer.from(JSON.stringify(bad)), 'broken.canvas'), /无法识别/);
  }
});

test('model covers fit the transparent silhouette and preserve the antialiased edge color', async () => {
  const source = await sharp({ create: { width: 60, height: 24, channels: 4, background: { r: 214, g: 171, b: 96, alpha: .5 } } })
    .extend({ top: 22, bottom: 34, left: 20, right: 59, background: '#00000000' }).png().toBuffer();
  const { data, info } = await sharp(await modelCover(source)).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], [72, 30]);
  assert.equal(data[3], 0);
  const subject = (3 * info.width + 6) * 4;
  assert.deepEqual([...data.subarray(subject, subject + 4)], [214, 171, 96, 128]);
});

test('legacy JPEG covers recover edge opacity from the old matte', async () => {
  const width = 96, height = 80;
  const data = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const inside = y >= 25 && y < 53 && x >= 27 && x <= 68;
    const edge = x === 27 || x === 68;
    const color = inside ? edge ? [140, 132, 123] : [230, 210, 181] : [50, 54, 65];
    data.set(color, (y * width + x) * 3);
  }
  const jpeg = await sharp(data, { raw: { width, height, channels: 3 } }).jpeg({ quality: 100, chromaSubsampling: '4:4:4' }).toBuffer();
  const { data: framed, info } = await sharp(await modelCover(jpeg)).raw().toBuffer({ resolveWithObject: true });
  const row = Math.floor(info.height / 2) * info.width * 4;
  const edge = framed.subarray(row, row + info.width * 4).findIndex((value, index) => index % 4 === 3 && value > 0);
  assert(edge > 3);
  assert(framed[row + edge] > 105 && framed[row + edge] < 155, 'the mixed edge is partially transparent');
  assert(framed[row + edge - 3] > 215, 'the edge uses the subject color rather than the JPEG backdrop');
});
