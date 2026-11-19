import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { unzipSync } from 'fflate';
import sharp from 'sharp';

// Run against an isolated verification database. Both backends perform real inference.
const base = process.env.GAMESPARKER_TEST_URL ?? 'http://127.0.0.1:18770';
const output = process.env.GAMESPARKER_TEST_OUTPUT;
const backends = process.env.GAMESPARKER_TEST_IMAGE_BACKENDS?.split(',') ?? ['local', 'codex'];
const resume = process.env.GAMESPARKER_TEST_IMAGE_RESUME?.split('/');
const token = process.env.GAMESPARKER_TEST_TOKEN;
const headers = token ? { Authorization: 'Bearer ' + token } : {};
const hash = value => createHash('sha256').update(value).digest('hex');

async function api(path, body, status = 200) {
  const response = await fetch(base + '/api' + path, {
    method: body ? 'POST' : 'GET',
    headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const value = await response.json();
  assert.equal(response.status, status, path + ' returned ' + JSON.stringify(value));
  return value;
}

async function file(url) {
  const response = await fetch(base + url, { headers, signal: AbortSignal.timeout(30_000) });
  assert(response.ok, url + ' returned ' + response.status);
  return Buffer.from(await response.arrayBuffer());
}

const caps = await api('/capabilities');
assert(caps.godot.available);
for (const backend of backends) {
  assert(caps[backend === 'codex' ? 'codexImage' : 'localImage'].available, backend + ' is unavailable');
}
if (output) await mkdir(output, { recursive: true });
assert(!resume || (resume.length === 2 && backends.length === 1), 'Resume expects one backend and projectId/runId');
const project = resume ? { id: resume[0] } : await api('/projects', { name: 'deployment_host 图像模板验收 ' + new Date().toISOString() }, 201);
const root = '/projects/' + project.id;
const version = ref => root + '/assets/' + ref.assetId + '/versions/' + ref.versionId;
const reference = ({ assetId, versionId }) => ({ assetId, versionId });

async function createIcon(conversation, backend, mode, prompt, references, comment, previousRun) {
  const payload = { id: randomUUID(), prompt, references, imageTask: { template: 'item-icon-v1', backend, mode } };
  const start = root + '/conversations/' + conversation.id + '/runs';
  let run = previousRun ?? await api(start, payload, 202);
  if (!previousRun) assert.equal((await api(start, payload, 202)).id, run.id);
  assert.deepEqual(run.imageTask, payload.imageTask);
  assert.deepEqual(run.references.map(reference), references.map(reference));
  if (comment) assert(run.references[0].comments.some(item => item.id === comment.id && item.region.w === .35));
  const endpoint = root + '/runs/' + run.id;
  console.log('Started', backend, mode, run.id);
  const deadline = Date.now() + 390_000;
  while (['running', 'queued'].includes(run.status) && Date.now() < deadline) {
    await delay(900);
    run = await api(endpoint);
  }
  if (run.imageGeneration) {
    const original = await file(run.imageGeneration.original.fileUrl);
    assert.equal(hash(original), run.imageGeneration.original.sha256);
    if (output) await writeFile(join(output, backend + '-' + mode + '-original.png'), original);
    for (const previous of run.imageGeneration.previous ?? []) {
      assert(previous.error && previous.attempt < run.imageGeneration.attempt);
      assert.equal(hash(await file(previous.original.fileUrl)), previous.original.sha256);
    }
  }
  assert.equal(run.status, 'succeeded', JSON.stringify({ error: run.error, tools: run.tools }));
  assert(run.imageGeneration?.model && run.imageGeneration?.prompt);
  assert.equal(run.model, run.imageGeneration.model);
  if (backend === 'local') assert(Number.isInteger(run.imageGeneration.seed) && run.imageGeneration.revision);
  else assert(run.imageGeneration.providerRef);
  assert(run.tools.some(event => event.name === 'validate_candidate' && event.phase === 'finished'));
  const png = await file(run.candidate.fileUrl);
  assert.equal(hash(png), run.candidate.sha256);
  assert.notEqual(run.candidate.sha256, run.imageGeneration.original.sha256);
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height, info.channels], [256, 256, 4]);
  let visible = 0;
  for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
    const alpha = data[(y * 256 + x) * 4 + 3];
    if (x < 12 || y < 12 || x >= 244 || y >= 244) assert.equal(alpha, 0);
    if (alpha) visible++;
  }
  assert(visible > 900);
  if (output) await writeFile(join(output, backend + '-' + mode + '-candidate.png'), png);
  console.log('Candidate', backend, mode, run.model, run.candidate.sha256, visible, 'attempt', run.imageGeneration.attempt ?? 1);
  return { run, endpoint };
}

for (const backend of backends) {
  const previousRun = resume ? await api(root + '/runs/' + resume[1]) : undefined;
  const conversation = previousRun ? { id: previousRun.conversationId } : await api(root + '/conversations', { runner: 'pi' });
  const initial = await createIcon(conversation, backend, 'generate',
    backend === 'local' ? '一个黄铜露营提灯，青绿色玻璃，粗深色像素轮廓。' : 'A brass camping lantern with teal glass and a dark pixel outline.', [], undefined, previousRun);
  const filename = backend + '_lantern.png';
  const save = { folder: 'verify/icons', filename };
  const first = reference(await api(initial.endpoint + '/save', save));
  assert.deepEqual(reference(await api(initial.endpoint + '/save', save)), first);
  await api(version(first) + '/publish', {});
  const commentPath = version(first) + '/comments';
  const comment = (await api(commentPath)).find(item => item.number === 1) ?? await api(commentPath, {
    text: '将灯罩玻璃改为紫色，保留黄铜外框。',
    region: { x: .30, y: .24, w: .35, h: .45 },
  });
  const edit = await createIcon(conversation, backend, 'edit',
    'Apply annotation 1. Change the lantern glass to vivid violet. Preserve the brass frame and the lantern silhouette.', [first], comment);
  assert.notEqual(edit.run.imageGeneration.original.sha256, initial.run.imageGeneration.original.sha256);
  await api(edit.endpoint + '/save', { ...save, base: { ...first, versionId: randomUUID() } }, 400);
  const latest = await api(edit.endpoint + '/save', { ...save, base: first });
  assert.equal(latest.assetId, first.assetId);
  const versions = await api(root + '/assets/' + latest.assetId + '/versions');
  assert.equal(versions[0].id, latest.versionId);
  assert.equal(versions[0].baseId, first.versionId);
  assert.equal(versions[0].state, 'draft');
  assert.equal(hash(await file('/api' + version(first) + '/file')), initial.run.candidate.sha256);
  await api(version(latest) + '/publish', {});
  const delivery = await api(root + '/deliveries', { id: randomUUID(), references: [latest] });
  const verified = await api(root + '/deliveries/' + delivery.id + '/verify', {});
  assert.equal(verified.engineCheck.count, 1);
  const zip = unzipSync(new Uint8Array(await file('/api' + root + '/deliveries/' + delivery.id + '/zip')));
  const [manifest] = JSON.parse(Buffer.from(zip['manifest.json']).toString('utf8')).assets;
  assert.equal(manifest.versionId, latest.versionId);
  assert.equal(hash(zip[manifest.path]), edit.run.candidate.sha256);
  console.log('Verified', backend, 'draft → published V2 → ZIP → Godot', verified.engineCheck.engine, delivery.id);
}
