const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createLocalSample } = require('../project-sample.cjs');
const { VersionFolders } = require('../version-folders.cjs');

const origin = 'https://sample.example';
const workspaceKey = 'workspace-key';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function fixture(t) {
  const userData = await realpath(await mkdtemp(path.join(tmpdir(), 'gamesparker-sample-')));
  t.after(() => rm(userData, { recursive: true, force: true }));
  const registryPath = path.join(userData, 'links.json');
  const folders = new VersionFolders(registryPath);
  const projectId = randomUUID();
  const directory = path.join(userData, 'samples', workspaceKey, projectId);
  const projectPath = '/api/projects/' + projectId;
  const requests = [];
  const assets = [];
  const bodies = new Map();
  const bootstrap = { canCreate: true, projects: [{ id: projectId, tutorial: true, role: 'owner', location: null }] };
  const load = async url => {
    requests.push(url);
    if (url === origin + '/api/bootstrap') return Response.json(bootstrap);
    if (url === origin + projectPath + '/gallery') return Response.json({ assets });
    assert(bodies.has(url), 'requested an unexpected URL: ' + url);
    return new Response(bodies.get(url));
  };
  const sample = createLocalSample(folders, { userData, workspaceKey, origin, load });
  const asset = (folder, filename, data) => {
    const fileUrl = projectPath + '/assets/' + randomUUID() + '/versions/' + randomUUID() + '/file';
    const url = origin + fileUrl + '?download=1';
    assets.push({ folder, latest: { filename, sha256: hash(data), bytes: Buffer.byteLength(data), fileUrl } });
    bodies.set(url, data);
    return url;
  };
  return { userData, folders, registryPath, projectId, directory, requests, bootstrap, asset, bodies, load, sample };
}

test('a sample is materialized once into a verified local directory while retaining different local bytes', async t => {
  const { userData, folders, registryPath, projectId, directory, requests, asset, load, sample } = await fixture(t);
  await mkdir(path.join(directory, 'source'), { recursive: true });
  await writeFile(path.join(directory, 'source', 'notes.md'), 'local edits');
  const kept = asset('source', 'notes.md', 'server copy');
  const seeded = asset('source', 'tutorial.md', 'tutorial');
  asset('', 'blank.md', '');
  const legacy = path.join(userData, 'legacy');
  await mkdir(legacy);
  const oldLink = await folders.create({ name: 'Legacy', projectId, remote: '', choiceId: (await folders.choose(legacy)).id });

  const local = { host: { kind: 'local' }, directory, svnUrl: null };
  assert.deepEqual(await Promise.all([sample(projectId), sample(projectId)]), [local, local]);
  assert.equal(requests.filter(url => url.endsWith('/gallery')).length, 1);
  assert.equal(requests.filter(url => url === seeded).length, 1);
  assert(!requests.includes(kept));
  assert.equal(await readFile(path.join(directory, 'source', 'notes.md'), 'utf8'), 'local edits');
  assert.equal(await readFile(path.join(directory, 'source', 'tutorial.md'), 'utf8'), 'tutorial');
  assert.equal(await readFile(path.join(directory, 'blank.md'), 'utf8'), '');
  assert.deepEqual(await folders.explorerTarget(projectId, ''), { path: directory });
  assert(folders.list(projectId).some(link => link.id === oldLink.id));

  const reopened = new VersionFolders(registryPath);
  await reopened.load();
  const { scanId, baseline } = await reopened.scan(reopened.managedLink(projectId).id);
  assert.deepEqual(baseline, { 'source/tutorial.md': hash('tutorial'), 'blank.md': hash('') });
  await reopened.finish(scanId);
  assert.deepEqual(await createLocalSample(reopened, { userData, workspaceKey, origin, load })(projectId), local);
  assert.equal(requests.filter(url => url.endsWith('/gallery')).length, 1);
});

test('a failed download leaves the tutorial unlinked and the next attempt reuses safe files', async t => {
  const { folders, projectId, directory, requests, asset, bodies, sample } = await fixture(t);
  const first = asset('', 'first.md', 'first');
  const second = asset('', 'second.md', 'second');
  bodies.set(second, 'broken');
  await assert.rejects(sample(projectId), /无法准备示例素材：second\.md/);
  assert.equal(folders.managedLink(projectId), null);
  assert.equal(await readFile(path.join(directory, 'first.md'), 'utf8'), 'first');
  bodies.set(second, 'second');
  await sample(projectId);
  assert.equal(requests.filter(url => url === first).length, 1);
  assert.equal(await readFile(path.join(directory, 'second.md'), 'utf8'), 'second');
});

test('a missing app-owned sample root can be set up again without changing a custom link', async t => {
  const owned = await fixture(t);
  owned.asset('', 'original.md', 'original');
  await owned.sample(owned.projectId);
  await rename(owned.directory, owned.directory + '-moved');
  owned.asset('', 'new.md', 'new');
  assert.equal((await owned.sample(owned.projectId)).directory, owned.directory);
  assert.equal(await readFile(path.join(owned.directory + '-moved', 'original.md'), 'utf8'), 'original');
  const { scanId, baseline } = await owned.folders.scan(owned.folders.managedLink(owned.projectId).id);
  assert.deepEqual(baseline, { 'new.md': hash('new'), 'original.md': hash('original') });
  await owned.folders.finish(scanId);

  const custom = await fixture(t);
  const customDirectory = path.join(custom.userData, 'custom');
  await mkdir(customDirectory);
  await custom.folders.bind(randomUUID(), custom.projectId, { host: { kind: 'local' }, directory: customDirectory, svnUrl: null });
  await rename(customDirectory, customDirectory + '-moved');
  await assert.rejects(custom.sample(custom.projectId), { code: 'ENOENT' });
  assert.equal(custom.folders.managedLink(custom.projectId).directory, customDirectory);
});

test('a sample only downloads for the workspace owner and rejects writes through a directory link', async t => {
  const { userData, folders, projectId, directory, requests, bootstrap, asset, sample } = await fixture(t);
  const project = bootstrap.projects[0];
  project.role = 'reviewer';
  await assert.rejects(sample(projectId), /仅当前账号/);
  assert.deepEqual(requests, [origin + '/api/bootstrap']);
  await assert.rejects(readFile(path.join(userData, 'links.json')), { code: 'ENOENT' });

  project.role = 'owner';
  await mkdir(directory, { recursive: true });
  const outside = path.join(userData, 'outside');
  await mkdir(outside);
  await symlink(outside, path.join(directory, 'linked'), 'junction');
  const url = asset('linked', 'unsafe.md', 'unsafe');
  await assert.rejects(sample(projectId), /无法准备示例素材/);
  assert(!requests.includes(url));
  assert.equal(folders.managedLink(projectId), null);
  await assert.rejects(readFile(path.join(outside, 'unsafe.md')), { code: 'ENOENT' });
});
