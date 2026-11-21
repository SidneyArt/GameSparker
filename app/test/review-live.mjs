import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { unzipSync } from 'fflate';
import sharp from 'sharp';

// Both identities must be members of an isolated verification instance.
const base = process.env.GAMESPARKER_TEST_URL ?? 'http://127.0.0.1:18870';
const ownerToken = process.env.GAMESPARKER_TEST_TOKEN;
const reviewerLogin = process.env.GAMESPARKER_TEST_REVIEWER;
const hash = data => createHash('sha256').update(data).digest('hex');
assert(ownerToken && reviewerLogin, 'Set the verification owner token and reviewer identity.');

async function call(path, { reviewer = false, body, status = 200, binary = false } = {}) {
  const headers = reviewer ? {} : { Authorization: 'Bearer ' + ownerToken };
  if (body) headers['Content-Type'] = Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json';
  const response = await fetch(base + '/api' + path, {
    method: body ? 'POST' : 'GET', headers,
    body: body && (Buffer.isBuffer(body) ? body : JSON.stringify(body)),
    signal: AbortSignal.timeout(45_000),
  });
  const value = binary ? Buffer.from(await response.arrayBuffer()) : await response.json();
  assert.equal(response.status, status, path + ' ' + JSON.stringify(binary ? response.status : value));
  return value;
}

const directory = '/gamesparker-review-test/' + randomUUID();
const location = { host: { kind: 'local' }, directory, svnUrl: 'https://svn.example.test/verification' };
const project = await call('/projects', { body: { name: 'GameSparker 评审验收 ' + new Date().toISOString(), location }, status: 201 });
const root = '/projects/' + project.id;
await call(root + '/members', { body: { login: reviewerLogin } });
assert.equal((await call('/bootstrap', { reviewer: true })).projects.find(item => item.id === project.id).role, 'reviewer');

const source = await readFile(new URL('../examples/waystone.png', import.meta.url));
const revised = await sharp(source).resize(80, 80, { kernel: 'nearest' }).png().toBuffer();
const query = extras => '?' + new URLSearchParams({ operationId: randomUUID(), filename: 'shop.png', folder: 'verify/review', ...extras });
const version = ref => root + '/assets/' + ref.assetId + '/versions/' + ref.versionId;
const asset = ref => root + '/assets/' + ref.assetId;
const initial = await call(root + '/assets' + query(), { body: source, status: 201 });

const send = { action: 'pending', note: '请检查商店图标。', reviewer: reviewerLogin };
await call(version(initial) + '/review', { body: send });
await call(version(initial) + '/publish', { body: {}, status: 409 });
await call(version(initial) + '/review', { body: { action: 'approved', note: '尝试自审' }, status: 403 });
const note = await call(version(initial) + '/comments', { reviewer: true, body: { text: '请保留亮点并把画布扩到 80 px。' } });
const rejected = await call(version(initial) + '/review', { reviewer: true, body: { action: 'changes', note: '请修改画布大小。' } });
assert.equal(rejected.state, 'changes');
assert.equal(rejected.deliveryId, null);
await call(version(initial) + '/review', { body: send, status: 409 });
assert.equal((await call(root + '/deliveries')).length, 0);

const next = await call(asset(initial) + '/versions' + query({ baseVersionId: initial.versionId }), { body: revised, status: 201 });
await call(version(next) + '/review', { body: { ...send, note: '已调整为 80 × 80，请复核。' } });
await call(version(next) + '/publish', { reviewer: true, body: {}, status: 403 });
const approve = { reviewer: true, body: { action: 'approved', note: '画布和亮点通过。' } };
const approved = await call(version(next) + '/review', approve);
assert.equal(approved.state, 'approved');
assert.equal(approved.deliveryId, null);
assert.deepEqual(await call(version(next) + '/review', approve), approved);
assert.equal((await call(root + '/deliveries')).length, 0);
await call(version(next) + '/publish', { reviewer: true, body: {}, status: 403 });
await call(root + '/deliveries', { body: { id: randomUUID(), references: [next] }, status: 409 });

const reviews = await call(root + '/reviews', { reviewer: true });
const first = reviews.find(item => item.versionId === initial.versionId);
const latest = reviews.find(item => item.versionId === next.versionId);
assert.deepEqual(first.events.map(item => item.action), ['pending', 'changes']);
assert.equal(first.current, false);
assert.equal(latest.assignedToYou, true);
assert.deepEqual(latest.events.map(item => item.action), ['pending', 'approved']);
assert.equal(latest.version.baseId, initial.versionId);
assert.equal(latest.version.state, 'draft');
assert.equal(latest.version.sha256, hash(revised));
assert.equal((await call(version(initial) + '/comments'))[0].id, note.id);
assert.equal((await call(version(next) + '/comments')).length, 0);
assert.equal(hash(await call(version(initial) + '/file', { binary: true })), hash(source));

const confirmations = await Promise.all([1, 2].map(() => call(version(next) + '/publish', { body: {} })));
assert(confirmations.every(result => result.version.state === 'published'));
const receipts = await call(root + '/deliveries');
assert.equal(receipts.length, 1);
assert.equal(receipts[0].id, (await call(version(next) + '/review', approve)).deliveryId);
const receiptPath = root + '/deliveries/' + receipts[0].id;
await call(receiptPath + '/verify', { reviewer: true, body: {}, status: 403 });
const verified = await call(receiptPath + '/verify', { body: {} });
assert.equal(verified.engineCheck.count, 1);
const zip = unzipSync(await call(receiptPath + '/zip', { reviewer: true, binary: true }));
const [pinned] = JSON.parse(Buffer.from(zip['manifest.json']).toString()).assets;
assert.equal(pinned.versionId, next.versionId);
assert.equal(hash(zip[pinned.path]), hash(revised));

const direct = await call(root + '/assets' + query({ filename: 'optional.png' }), { body: await sharp(source).resize(72, 72).png().toBuffer(), status: 201 });
assert.equal((await call(version(direct) + '/publish', { body: {} })).version.state, 'published');
const approvedUpdate = await call(asset(direct) + '/versions' + query({ baseVersionId: direct.versionId }), { body: revised, status: 201 });
await call(version(approvedUpdate) + '/review', { body: send });
await call(version(approvedUpdate) + '/review', approve);
const queued = (await call(root + '/gallery')).assets.find(item => item.id === direct.assetId);
assert.equal(queued.publishedId, direct.versionId);
assert.equal(queued.latest.reviewState, 'approved');
assert.equal(queued.latest.id, approvedUpdate.versionId);
assert.equal(queued.latest.state, 'draft');
await call(asset(direct) + '/versions' + query({ baseVersionId: approvedUpdate.versionId }), { body: source, status: 201 });
await call(version(approvedUpdate) + '/publish', { body: {}, status: 409 });
assert.equal((await call(root + '/gallery')).assets.find(item => item.id === direct.assetId).publishedId, direct.versionId);

const jpg = await call(root + '/assets' + query({ filename: 'review.jpg' }), { body: await sharp(source).jpeg().toBuffer(), status: 201 });
await call(version(jpg) + '/review', { body: send });
const blocked = await call(version(jpg) + '/review', approve);
assert.equal(blocked.state, 'approved');
assert.equal(blocked.deliveryId, null);
assert.match(blocked.deliveryError, /PNG/);
assert.equal((await call(version(jpg) + '/publish', { body: {} })).version.state, 'published');
assert.equal((await call(root + '/deliveries')).length, 1);

console.log('Verified author/reviewer: V1 comment and changes → V2 approval → explicit confirmation → ZIP hash → Godot', verified.engineCheck.engine);
console.log('Verified concurrent confirmation, stale approval, optional review and non-PNG delivery status', project.id);

const local = await call('/projects', { body: { name: '当前文件评审验收', location: { ...location, directory: directory + '-files', svnUrl: null } }, status: 201 });
const localRoot = '/projects/' + local.id;
const file = ref => localRoot + '/assets/' + ref.assetId + '/versions/' + ref.versionId;
const pack = (ref, id = randomUUID(), status = 200) => call(localRoot + '/deliveries', { body: { id, references: [ref] }, status });
await call(localRoot + '/members', { body: { login: reviewerLogin } });
const original = await call(localRoot + '/assets' + query(), { body: source, status: 201 });
await call(file(original) + '/publish', { body: {} });
const beforeEdit = await pack(original);
await call(file(original) + '/review', { body: send });
await pack(original, randomUUID(), 409);
await call(file(original) + '/review', { reviewer: true, body: { action: 'changes', note: '请调整尺寸。' } });
await pack(original, randomUUID(), 409);
const current = await call(localRoot + '/assets/' + original.assetId + '/versions' + query({ baseVersionId: original.versionId }), { body: revised, status: 201 });
await pack(original, randomUUID(), 409);
assert.equal((await pack(original, beforeEdit.id)).id, beforeEdit.id);
await call(file(current) + '/review', { body: send });
await call(file(current) + '/review', approve);
const currentReceipt = await pack(current);
const currentImage = currentReceipt.manifest.assets[0];
assert.equal(currentImage.versionId, current.versionId);
assert.equal(currentImage.sha256, hash(revised));
const currentZip = unzipSync(await call(localRoot + '/deliveries/' + currentReceipt.id + '/zip', { binary: true }));
assert.equal(hash(currentZip[currentImage.path]), hash(revised));
console.log('Verified current file review, stale references, delivery replay and updated ZIP content', local.id);
