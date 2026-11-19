import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import sharp from 'sharp';

// Use a verification instance. This creates a source and a receiving project.
const base = process.env.GAMESPARKER_TEST_URL ?? 'http://127.0.0.1:18770';
const token = process.env.GAMESPARKER_TEST_TOKEN;
const auth = token ? { Authorization: 'Bearer ' + token } : {};
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

async function request(path, { body, mime, status = 200, binary = false } = {}) {
  const response = await fetch(base + '/api' + path, {
    method: body ? 'POST' : 'GET',
    headers: { ...auth, ...(body ? { 'Content-Type': mime ?? 'application/json' } : {}) },
    body: body && (mime ? body : JSON.stringify(body)),
    signal: AbortSignal.timeout(30_000),
  });
  const value = binary ? Buffer.from(await response.arrayBuffer()) : await response.json();
  assert.equal(response.status, status, path + ' returned ' + JSON.stringify(binary ? response.status : value));
  return value;
}

const catalog = new URL('../../test-projects/tiny-swords/catalog.json', import.meta.url);
const examples = JSON.parse(await readFile(catalog, 'utf8')).assets;
async function sample(name) {
  return readFile(new URL(examples.find(row => row.localFile.name === name).localFile.url, catalog));
}
const pngs = await Promise.all([sample('regular_07.png'), sample('fire_02.png')]);
const names = ['商店图标', '火焰特效'];
const source = await request('/projects', { body: { name: '交付包源工程 ' + new Date().toISOString() }, status: 201 });
const target = await request('/projects', { body: { name: '交付包接收工程 ' + new Date().toISOString() }, status: 201 });
const root = project => '/projects/' + project.id;
const version = (project, ref) => root(project) + '/assets/' + ref.assetId + '/versions/' + ref.versionId;
const upload = (project, name, bytes, folder = '') => request(root(project) + '/assets?' + new URLSearchParams({
  operationId: randomUUID(), filename: name + '.png', folder,
}), { body: bytes, mime: 'application/octet-stream', status: 201 });

const references = [];
for (const [index, bytes] of pngs.entries()) {
  const ref = await upload(source, names[index], bytes);
  await request(version(source, ref) + '/publish', { body: {} });
  references.push(ref);
}
const delivery = await request(root(source) + '/deliveries', { body: { id: randomUUID(), references } });
const bundle = await request(root(source) + '/deliveries/' + delivery.id + '/zip', { binary: true });
const input = { body: bundle, mime: 'application/zip' };
const folder = 'imports';
const endpoint = root(target) + '/import-package';
const preview = () => request(endpoint + '/check?' + new URLSearchParams({ folder }), input);
const originalPlan = await preview();
assert.equal(originalPlan.sourceProjectId, source.id);
assert.deepEqual(originalPlan.entries.map(entry => entry.name), names);
const operationId = randomUUID();
const commit = (plan, status) => request(endpoint + '?' + new URLSearchParams({
  folder, operationId, confirmation: plan.confirmation,
}), { ...input, status });
const relocated = await sharp(pngs[0]).resize(80, 80).png().toBuffer();
const conflict = await upload(target, names[0], relocated, folder);
await commit(originalPlan, 409);
assert.equal((await request(root(target) + '/gallery')).assets.length, 1);
const confirmedPlan = await preview();
assert.equal(confirmedPlan.entries[0].sourceName, names[0]);
assert.notEqual(confirmedPlan.entries[0].name, names[0]);

const result = await commit(confirmedPlan, 201);
assert.equal(result.packageSha256, digest(bundle));
assert.equal(result.drafts.length, references.length);
assert.deepEqual(await commit(confirmedPlan, 201), result);
const gallery = await request(root(target) + '/gallery');
assert.equal(gallery.assets.length, 3);
assert.equal(gallery.assets.find(item => item.id === conflict.assetId).latest.sha256, digest(relocated));
for (const [index, ref] of result.drafts.entries()) {
  const item = gallery.assets.find(asset => asset.id === ref.assetId);
  assert.notEqual(ref.assetId, references[index].assetId);
  assert.equal(item.name, confirmedPlan.entries[index].name);
  assert.equal(item.latest.state, 'draft');
  assert.equal(item.publishedId, null);
  assert.deepEqual(item.latest.source, {
    projectId: source.id, assetId: references[index].assetId, versionId: references[index].versionId, packageSha256: digest(bundle),
  });
  assert.equal(digest(await request(version(target, ref) + '/file', { binary: true })), digest(pngs[index]));
}
if (process.env.GAMESPARKER_TEST_OUTPUT) await writeFile(process.env.GAMESPARKER_TEST_OUTPUT, bundle);
console.log('Verified real 2-PNG ZIP round trip, stale preview rejection, rename, provenance, and exact replay', target.id, digest(bundle));
