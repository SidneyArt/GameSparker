import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { agentAttachmentsSchema, prepareAttachments } from '../server/agent-attachments.ts';
import { AgentStage, turnPrompt } from '../server/agent-stage.ts';
import { FileObjects, inspectImage, resizePng } from '../server/files.ts';
import { hasTransparentMargin, prepareIconPng } from '../server/icon.ts';
import { inspectMedia } from '../server/media.ts';
import { workspaceTools } from '../server/agent-tools.ts';
import type pg from 'pg';
import { formatForFilename } from '../shared/media.ts';
import { iconTemplate } from '../shared/contracts.ts';
import type { ReferenceSnapshot } from '../shared/contracts.ts';

test('Desktop game creation accepts HTML above the web asset limit', async t => {
  const root = await mkdtemp(join(tmpdir(), 'gamesparker-large-game-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const desktop = new AgentStage(root, [], undefined, undefined, true);
  const web = new AgentStage(root, []);
  const html = '<html><!--' + 'x'.repeat(25 * 1024 ** 2) + '--></html>';
  await assert.rejects(web.writeHtmlGame('game.html', html), /24 MiB/);
  const owner = { query: async () => ({ rows: [{ role: 'owner' }] }) } as unknown as pg.Pool;
  const tools = workspaceTools(owner, new FileObjects(root), randomUUID(), 'tester', desktop, AbortSignal.timeout(15000),
    false, false, async () => ({ found: false }));
  const create = tools.find(tool => tool.name === 'create_html_game')!;
  const { outputId, sha256 } = (await create.execute({ filename: 'game.html', html })).value as { outputId: string; sha256: string };
  assert.equal((await desktop.readHtmlGame(sha256, outputId)).byteLength, Buffer.byteLength(html));
});

const image = () => sharp({ create: { width: 12, height: 8, channels: 3, background: '#c69e4d' } }).png().toBuffer();

test('the game tool keeps each playable UTF-8 HTML candidate in its own directory', async t => {
  const root = await mkdtemp(join(tmpdir(), 'gamesparker-html-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const stage = new AgentStage(root, []);
  const owner = { query: async () => ({ rows: [{ role: 'owner' }] }) } as unknown as pg.Pool;
  const tools = workspaceTools(owner, new FileObjects(root), randomUUID(), 'tester', stage, AbortSignal.timeout(5000), false, false, async () => ({ found: false }));
  const create = tools.find(tool => tool.name === 'create_html_game')!;
  const html = '<!doctype html><html lang="zh"><title>计数游戏</title><button onclick="this.textContent=Number(this.textContent)+1">0</button>'
    + '<!--' + 'x'.repeat(5 * 1024 ** 2) + '--></html>';
  const first = (await create.execute({ filename: '点击.html', html })).value as { outputId: string; sha256: string };
  const other = '<html><title>第二个游戏</title></html>';
  const second = (await create.execute({ filename: '第二个游戏.html', html: other })).value as typeof first;
  assert.notEqual(first.outputId, second.outputId);
  assert.deepEqual(stage.outputs.map(output => output.id), [first.outputId, second.outputId]);
  const bytes = await stage.readHtmlGame(first.sha256, first.outputId);
  const object = await inspectMedia(bytes, '点击.HTML');
  assert.equal(bytes.toString(), html);
  assert.equal(object.mime, 'text/html');
  assert.equal(formatForFilename('点击.htm')?.[0], 'html');
  assert.equal(first.sha256, object.sha256);
  assert.equal((await stage.readHtmlGame(second.sha256, second.outputId)).toString(), other);
  await assert.rejects(stage.readHtmlGame(second.sha256, first.outputId), /找不到/);
  await assert.rejects(create.execute({ filename: '../outside.html', html }), /文件名/);
  await assert.rejects(create.execute({ filename: 'broken.html', html: 'plain text' }), /HTML 文档/);
  await assert.rejects(inspectMedia(Buffer.from([0xff]), 'broken.html'), /检查格式/);
});

test('Agent tools read and embed a project asset without attaching it or opening the asset panel', async t => {
  const root = await mkdtemp(join(tmpdir(), 'gamesparker-agent-library-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = new FileObjects(root);
  const png = await image();
  const object = await inspectImage(png);
  await files.write(object, png);
  const projectId = randomUUID(), assetId = randomUUID(), versionId = randomUUID();
  const row = { ...object, assetId, id: versionId, name: '营火', filename: 'ember_loop.png', ordinal: 1 };
  const db = { query: async (sql: string, args: unknown[]) => {
    if (sql.includes('m.login=$2')) return { rows: [{ role: 'owner' }] };
    if (sql.includes('FROM comments')) return { rows: [] };
    assert.match(sql, /a.project_id=\$1/);
    return { rows: args[0] === projectId && (!args[1] || args[1] === assetId) && args[2] === versionId ? [row] : [] };
  } } as unknown as pg.Pool;
  const stage = new AgentStage(root, []);
  const tools = workspaceTools(db, files, projectId, 'tester', stage, AbortSignal.timeout(5000), false, false, async () => ({ found: false }));
  const call = (name: string, input: unknown) => tools.find(tool => tool.name === name)!.execute(input);
  assert.deepEqual((await call('read_attachment', { versionId })).value, {
    encoding: 'base64', offset: 0, data: png.toString('base64'), nextOffset: undefined,
  });
  const result = await call('open_asset', { assetId, versionId });
  assert.equal(result.action, undefined);
  assert.equal(result.image?.mimeType, 'image/jpeg');
  assert.equal((result.value as { sha256: string }).sha256, object.sha256);
  assert.deepEqual(await stage.images(), []);
  await assert.rejects(call('open_asset', { assetId: randomUUID(), versionId }), /找不到/);
  await assert.rejects(call('read_attachment', { versionId: randomUUID() }), /找不到/);
  const embedded = (await call('create_html_game', { filename: 'game.html', html: '<html><img src="{{asset:' + versionId + '}}"></html>' }))
    .value as { outputId: string; sha256: string };
  assert.match((await stage.readHtmlGame(embedded.sha256, embedded.outputId)).toString(), /src="data:image\/png;base64,/);
  await stage.releaseLibraryAssets();
  await assert.rejects(readFile(join(root, 'source-' + versionId)), { code: 'ENOENT' });
});

test('external attachments keep their original bytes and only images reach the image input', async t => {
  const root = await mkdtemp(join(tmpdir(), 'gamesparker-attachments-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const png = await image();
  const note = '角色动画约定。'.repeat(700);
  const binary = Buffer.from([0, 1, 2, 255]);
  const inputs = [
    { id: randomUUID(), filename: 'clipboard.png', data: png.toString('base64'), annotation: '1. 修改方框内的颜色' },
    { id: randomUUID(), filename: 'notes.txt', data: Buffer.from(note).toString('base64') },
    { id: randomUUID(), filename: 'data.bin', data: binary.toString('base64') },
  ];
  const files = await prepareAttachments(agentAttachmentsSchema.parse(inputs), randomUUID(), randomUUID(), 'test-owner');
  const stage = await AgentStage.prepare(join(root, 'run'), files.map(({ ref }) => ref), new FileObjects(root), undefined,
    undefined, async ref => files.find(file => file.ref === ref)!.bytes);
  assert.deepEqual(await stage.images(), [{ mimeType: 'image/png', data: png.toString('base64') }]);
  assert.equal(files[0].ref.annotation, inputs[0].annotation);
  assert.match(turnPrompt('核对批注', files.map(({ ref }) => ref), 3), /1\. 修改方框内的颜色/);
  assert.deepEqual(await stage.source(inputs[2].id), binary);
  assert.deepEqual(await stage.readAttachmentText(inputs[1].id, 4000), { text: note.slice(4000), nextOffset: undefined });
  assert.equal(await stage.readAttachmentText(inputs[2].id), undefined);
  assert.match(await stage.attachmentContext(), /角色动画约定/);
  await assert.rejects(stage.requestImage({ brief: 'test', versionId: inputs[2].id }), /请选择图片/);
});

test('mixed library references preserve original files, text and format details', async t => {
  const root = await mkdtemp(join(tmpdir(), 'gamesparker-library-references-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = new FileObjects(join(root, 'objects'));
  const filenames = ['test-crystal.png', 'test-notes.md', 'test-cube.glb', 'test-sprite.aseprite', 'test-tone.wav', 'test-pattern.mp4'];
  const samples = await Promise.all(filenames.map(async filename => {
    const bytes = await readFile(new URL(`./fixtures/media/${filename}`, import.meta.url));
    const object = await inspectMedia(bytes, filename);
    await files.write(object, bytes);
    const id = randomUUID();
    const snapshot: ReferenceSnapshot = { assetId: randomUUID(), versionId: id, name: filename, comments: [], version: {
      ...object, id, filename, ordinal: 1, baseId: null, state: 'published', author: 'test', note: '', createdAt: '', fileUrl: '',
    } };
    return { snapshot, bytes };
  }));
  const [png, markdown, model, sprite, audio, video] = samples;
  const references = samples.map(sample => sample.snapshot);
  const stage = await AgentStage.prepare(join(root, 'run'), references, files);
  assert.deepEqual(await stage.images(), [{ mimeType: 'image/png', data: png.bytes.toString('base64') }]);
  for (const sample of samples) assert.deepEqual(await stage.source(sample.snapshot.versionId), sample.bytes);
  assert.deepEqual(await stage.readAttachmentText(markdown.snapshot.versionId, 8, 20), {
    text: markdown.bytes.toString('utf8').slice(8, 28), nextOffset: 28,
  });
  const context = turnPrompt('查看所选文件', references, 6, [], undefined, await stage.attachmentContext());
  for (const filename of filenames) assert(context.includes(filename));
  assert(context.includes('媒体格式验收'));
  const quote = { ...markdown.snapshot, filename: markdown.snapshot.version.filename, ordinal: 2, startLine: 1, endLine: 1, text: '已选文字' };
  const unversioned = turnPrompt('查看文件', references, 6, [], quote, '', false);
  assert(!unversioned.includes('"version":'));
  assert(unversioned.includes(quote.text) && unversioned.includes(markdown.snapshot.versionId));
  assert(turnPrompt('查看文件', references, 6, [], quote).includes('"version":"V2"'));
  const signal = new AbortController().signal;
  const modelDetails = await stage.formatDetails(model.snapshot.versionId, signal);
  assert(modelDetails && 'sceneElements' in modelDetails);
  assert.match(modelDetails.sceneElements ?? '', /Fixture Cube/i);
  const spriteDetails = await stage.formatDetails(sprite.snapshot.versionId, signal);
  assert(spriteDetails && 'frameCount' in spriteDetails && (spriteDetails.frameCount ?? 0) > 1);
  for (const sample of [model, sprite, audio, video]) {
    assert.equal(await stage.readAttachmentText(sample.snapshot.versionId), undefined);
    const first = await stage.readAttachmentChunk(sample.snapshot.versionId);
    assert.equal(first.encoding, 'base64');
    assert.deepEqual(Buffer.from(first.data, 'base64'), sample.bytes.subarray(0, first.nextOffset));
    const lastOffset = sample.bytes.length - 5;
    const last = await stage.readAttachmentChunk(sample.snapshot.versionId, lastOffset);
    assert.deepEqual(Buffer.from(last.data, 'base64'), sample.bytes.subarray(lastOffset));
    assert.equal(last.nextOffset, undefined);
  }
  await assert.rejects(stage.readAttachmentChunk(randomUUID()), /未授权/);
  await assert.rejects(stage.requestImage({ brief: '参考模型', versionId: model.snapshot.versionId }), /请选择图片/);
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
    assert.deepEqual(await stage.imageRequests(), []);
    const redraw = { brief: '重绘道具', versionId };
    await stage.requestImage(redraw);
    const second = { brief: '另一张道具', filename: 'alternate.png' };
    await stage.requestImage(second);
    assert.deepEqual(await (await AgentStage.load(stage.directory)).imageRequests(), [redraw, second]);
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
