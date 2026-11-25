import assert from 'node:assert/strict';
import pg from 'pg';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';

// Run against an isolated verification instance.
const base = process.env.GAMESPARKER_TEST_URL ?? 'http://127.0.0.1:18870';
const ownerToken = process.env.GAMESPARKER_TEST_TOKEN;
const hash = data => createHash('sha256').update(data).digest('hex');
async function call(path, { body, status = 200, binary = false } = {}) {
  const headers = ownerToken ? { Authorization: 'Bearer ' + ownerToken } : {};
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

const location = { host: { kind: 'local' }, directory: '/gamesparker-personal-test/' + randomUUID(), svnUrl: 'https://svn.example.test/verification' };
const project = await call('/projects', { body: { name: '个人工程入库验收', location }, status: 201 });
const root = '/projects/' + project.id;
const file = await readFile(new URL('./fixtures/media/test-crystal.png', import.meta.url));
const revised = await sharp(file).resize(80, 80, { kernel: 'nearest' }).png().toBuffer();
const query = extras => '?' + new URLSearchParams({ operationId: randomUUID(), filename: 'stone.png', folder: 'verify', ...extras });
const version = ref => root + '/assets/' + ref.assetId + '/versions/' + ref.versionId;
const first = await call(root + '/assets' + query(), { body: file, status: 201 });
await call(version(first) + '/comments', { body: { text: '保留高光并扩大画布。' } });
const latest = await call(root + '/assets/' + first.assetId + '/versions' + query({ baseVersionId: first.versionId }), { body: revised, status: 201 });
await call(version(first) + '/publish', { body: {}, status: 409 });
await Promise.all([1, 2].map(async () => {
  const published = await call(version(latest) + '/publish', { body: {} });
  assert.equal(published.version.state, 'published');
  assert.equal(published.version.id, latest.versionId);
}));
assert.equal(hash(await call(version(latest) + '/file', { binary: true })), hash(revised));
const exported = await fetch(base + '/api' + version(latest) + '/file?download=1', {
  headers: ownerToken ? { Authorization: 'Bearer ' + ownerToken } : {},
});
assert.equal(exported.status, 200);
assert.match(exported.headers.get('content-disposition'), /attachment;.*stone\.png/);
assert.equal(hash(Buffer.from(await exported.arrayBuffer())), hash(revised));
assert.equal((await call(version(first) + '/comments'))[0].text, '保留高光并扩大画布。');
await call(root + '/members', { body: { login: 'another-user' }, status: 404 });
await call(root + '/reviews', { status: 404 });
await call(version(latest) + '/review', { body: { action: 'pending', note: '...' }, status: 404 });
if (process.env.GAMESPARKER_TEST_DATABASE_URL) {
  const db = new pg.Pool({ connectionString: process.env.GAMESPARKER_TEST_DATABASE_URL });
  try {
    for (const state of ['pending', 'changes', 'approved']) {
      const ref = await call(root + '/assets' + query({ filename: state + '.png' }), { body: file, status: 201 });
      await db.query('INSERT INTO reviews (version_id, reviewer, state) VALUES ($1,$2,$3)', [ref.versionId, 'historical-reviewer', state]);
      const { version: published } = await call(version(ref) + '/publish', { body: {} });
      assert.equal(published.state, 'published');
      assert.equal(published.reviewState, undefined);
      const stored = await db.query('SELECT state,delivery_id FROM reviews WHERE version_id=$1', [ref.versionId]);
      assert.deepEqual(stored.rows, [{ state, delivery_id: null }]);
    }
    const foreign = await call('/projects', { body: { name: '历史评审成员权限验收',
      location: { ...location, directory: location.directory + '-foreign' } }, status: 201 });
    const foreignRoot = '/projects/' + foreign.id;
    const historicalFile = await call(foreignRoot + '/assets' + query(), { body: file, status: 201 });
    const foreignVersion = foreignRoot + '/assets/' + historicalFile.assetId + '/versions/' + historicalFile.versionId;
    const annotation = await call(foreignVersion + '/comments', { body: { text: '原有个人批注' } });
    await db.query("UPDATE project_members SET role='reviewer' WHERE project_id=$1 AND role='owner'", [foreign.id]);
    await db.query("INSERT INTO project_members(project_id,login,role) VALUES ($1,$2,'owner')", [foreign.id, 'fixture-owner-' + foreign.id]);
    const listing = (await call('/bootstrap')).projects;
    assert(listing.some(item => item.id === project.id));
    assert(!listing.some(item => item.id === foreign.id));
    await call(foreignRoot + '/gallery', { status: 404 });
    await call(foreignVersion + '/file?download=1', { status: 404 });
    await call(foreignVersion + '/comments', { status: 404 });
    await call(foreignVersion + '/comments', { body: { text: '新的批注' }, status: 404 });
    const history = await db.query('SELECT id FROM comments WHERE version_id=$1', [historicalFile.versionId]);
    assert.deepEqual(history.rows, [{ id: annotation.id }]);
  } finally { await db.end(); }
}
console.log('Verified personal publishing, concurrency, stale version protection, original annotations and retired review routes.');
