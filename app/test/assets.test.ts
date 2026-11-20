import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { agentAttachmentsSchema, prepareAttachments } from '../server/agent-attachments.ts';
import { AgentStage, turnPrompt } from '../server/agent-stage.ts';
import { FileObjects, inspectImage, resizePng } from '../server/files.ts';
import { hasTransparentMargin, prepareIconPng } from '../server/icon.ts';
import { iconTemplate } from '../shared/contracts.ts';
import type { ReferenceSnapshot } from '../shared/contracts.ts';

const image = () => sharp({ create: { width: 12, height: 8, channels: 3, background: '#c69e4d' } }).png().toBuffer();

test('external attachments keep their original bytes and only images reach the image input', async t => {
  const root = await mkdtemp(join(tmpdir(), 'gamesparker-attachments-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const png = await image();
  const note = '角色动画约定。'.repeat(700);
  const binary = Buffer.from([0, 1, 2, 255]);
  const inputs = [
    { id: randomUUID(), filename: 'clipboard.png', data: png.toString('base64') },
    { id: randomUUID(), filename: 'notes.txt', data: Buffer.from(note).toString('base64') },
    { id: randomUUID(), filename: 'data.bin', data: binary.toString('base64') },
  ];
  const files = await prepareAttachments(agentAttachmentsSchema.parse(inputs), randomUUID(), randomUUID(), 'test-owner');
  const stage = await AgentStage.prepare(join(root, 'run'), files.map(({ ref }) => ref), new FileObjects(root), undefined,
    undefined, async ref => files.find(file => file.ref === ref)!.bytes);
  assert.deepEqual(await stage.images(), [{ mimeType: 'image/png', data: png.toString('base64') }]);
  assert.deepEqual(await stage.source(inputs[2].id), binary);
  assert.deepEqual(await stage.readAttachmentText(inputs[1].id, 4000), { text: note.slice(4000), nextOffset: undefined });
  assert.equal(await stage.readAttachmentText(inputs[2].id), undefined);
  assert.match(await stage.attachmentContext(), /角色动画约定/);
  await assert.rejects(stage.requestImage({ brief: 'test', versionId: inputs[2].id }), /请选择图片/);
});

test('icon template clears a matte and verifies the full transparent margins', async () => {
  const source = await sharp({ create: { width: 48, height: 40, channels: 3, background: '#ff00ff' } })
    .composite([{ input: await image(), left: 18, top: 16 }]).png().toBuffer();
  const icon = await prepareIconPng(source);
  const { size, padding } = iconTemplate;
  const object = await inspectImage(icon.bytes);
  assert.deepEqual([object.width, object.height, object.alpha], [size, size, true]);
  assert.equal(await hasTransparentMargin(icon.bytes, padding), true);
  const { data } = await sharp(icon.bytes).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([...data.subarray((128 * size + 128) * 4, (128 * size + 128) * 4 + 4)], [198, 158, 77, 255]);
  assert.equal(await hasTransparentMargin(source, 2), false);
  await assert.rejects(prepareIconPng(await image()), /没有足够的可见主体/);
});

test('icon template removes matte inside a handle and preserves the foreground violet', async () => {
  const tile = (color: string) => sharp({ create: { width: 6, height: 6, channels: 3, background: color } }).png().toBuffer();
  const source = await sharp({ create: { width: 40, height: 40, channels: 3, background: '#ff00ff' } })
    .composite([
      { input: await sharp({ create: { width: 24, height: 24, channels: 3, background: '#c69e4d' } }).png().toBuffer(), left: 8, top: 8 },
      { input: await tile('#ff00ff'), left: 12, top: 12 },
      { input: await tile('#a030ee'), left: 21, top: 21 },
    ]).png().toBuffer();
  const { bytes } = await prepareIconPng(source);
  const { data, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
  const pixel = (x: number, y: number) => [...data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4)];
  assert.equal(pixel(80, 80)[3], 0);
  assert.deepEqual(pixel(171, 171), [160, 48, 238, 255]);
});

test('image inspection detects corrupt bytes and resize validates the actual alpha channel', async () => {
  await assert.rejects(inspectImage(Buffer.from('not a PNG')), /解码/);
  const resized = await resizePng(await image(), 64, 64, 6);
  const object = await inspectImage(resized);
  assert.equal(object.mime, 'image/png');
  assert.equal(object.width, 64);
  assert.equal(object.height, 64);
  assert.equal((await sharp(resized).stats()).isOpaque, false);
});

test('an agent sees the pinned object and must revalidate a changed candidate', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gamesparker-stage-'));
  try {
    const files = new FileObjects(join(root, 'objects'));
    const bytes = await image(), object = await inspectImage(bytes);
    await Promise.all([files.write(object, bytes), files.write(object, bytes)]);
    const versionId = randomUUID();
    const reference: ReferenceSnapshot = { name: '道具', assetId: randomUUID(), versionId, comments: [],
      version: { id: versionId, ordinal: 1, baseId: null, state: 'published', filename: 'icon.png', author: 'test', note: '', createdAt: '', fileUrl: '', ...object } };
    const stage = await AgentStage.prepare(join(root, 'job'), [reference], files);
    assert.throws(() => stage.lookup(randomUUID()), /未授权/);
    await assert.rejects(stage.requestImage({ brief: '重绘道具', versionId: randomUUID() }), /未授权/);
    assert.equal(await stage.imageRequest(), null);
    const redraw = { brief: '重绘道具', versionId };
    await stage.requestImage(redraw);
    await assert.rejects(stage.requestImage({ brief: '覆盖本轮需求' }), /已有图像任务/);
    assert.deepEqual(await (await AgentStage.load(stage.directory)).imageRequest(), redraw);
    await stage.resize(versionId, 32, 32, 4);
    const mismatch = await stage.validate(64, 64, true);
    assert.equal(mismatch.matched, false);
    assert.equal(mismatch.width, 32);
    assert.equal(await stage.candidate(), null);
    const changedTarget = await (await AgentStage.load(stage.directory)).validate(32, 32, false);
    assert.equal(changedTarget.matched, false);
    assert.equal(changedTarget.expected?.width, 64);
    assert.equal(await stage.candidate(), null);
    await stage.resize(versionId, 64, 64, 4);
    assert.equal((await stage.validate(64, 64, true)).matched, true);
    assert.equal((await stage.candidate())?.height, 64);
    await stage.resize(versionId, 48, 48, 4);
    assert.equal(await stage.candidate(), null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a temporary annotation sends the checked candidate pixels and region without using the asset library', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gamesparker-candidate-'));
  try {
    const files = new FileObjects(join(root, 'objects'));
    const bytes = await image();
    const object = await inspectImage(bytes);
    const runId = randomUUID();
    const region = { x: .25, y: .125, w: .5, h: .25 };
    const reference: ReferenceSnapshot = { assetId: runId, versionId: runId, candidateRunId: runId, name: '会话候选图',
      comments: [{ id: randomUUID(), number: 1, text: '调整这里的颜色', region, resolved: false, author: 'test', createdAt: '' }],
      version: { ...object, id: runId, ordinal: 1, baseId: null, state: 'draft', filename: 'candidate.png',
        author: 'test', note: '', createdAt: '', fileUrl: '' } };
    const stage = await AgentStage.prepare(join(root, 'turn'), [reference], files, undefined, async id => {
      assert.equal(id, runId);
      return bytes;
    });
    assert.deepEqual(await stage.images(), [{ mimeType: 'image/png', data: bytes.toString('base64') }]);
    assert.deepEqual(stage.lookup(runId).comments[0].region, region);
    const prompt = turnPrompt('参照批注调整', [reference], 0);
    assert(prompt.includes('会话候选图（临时批注）') && prompt.includes(JSON.stringify(region)));
    await assert.rejects(AgentStage.prepare(join(root, 'corrupt'), [reference], files, undefined,
      async () => Buffer.from('changed')), /failed verification/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
