const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { VersionFolders } = require('../version-folders.cjs');

const hash = bytes => createHash('sha256').update(bytes).digest('hex');

test('version folders keep their baseline and guard the selected local path against stale writes', async t => {
  const sandbox = await mkdtemp(path.join(tmpdir(), 'gamesparker-version-folder-test-'));
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const root = path.join(sandbox, 'local');
  await mkdir(root);
  const local = path.join(root, 'document.md');
  await writeFile(local, 'base');
  const database = path.join(sandbox, 'links.json');
  const registry = new VersionFolders(database);
  const projectId = randomUUID();
  const choice = await registry.choose(root);
  const link = await registry.create({ name: 'Documents', projectId, remote: 'docs', choiceId: choice.id });
  const filename = '/api/projects/' + projectId + '/assets/' + randomUUID() + '/versions/' + randomUUID() + '/file';
  const initial = await registry.scan(link.id);
  assert.equal(initial.entries[0].sha256, hash('base'));
  assert.equal((await registry.read(initial.scanId, 'document.md')).toString(), 'base');
  await assert.rejects(registry.read(initial.scanId, '../links.json'));
  await writeFile(local, 'changed outside the app');
  await assert.rejects(registry.download(initial.scanId, {
    relative: 'document.md', fileUrl: filename, sha256: hash('remote'),
  }, 'https://example.test', () => Promise.resolve(new Response('remote'))), /同步过程中有修改/);
  assert.equal(await readFile(local, 'utf8'), 'changed outside the app');
  await registry.finish(initial.scanId);

  const update = await registry.scan(link.id);
  await registry.download(update.scanId, { relative: 'sub/remote.md', fileUrl: filename, sha256: hash('remote') },
    'https://example.test', () => Promise.resolve(new Response('remote')));
  assert.equal(await readFile(path.join(root, 'sub', 'remote.md'), 'utf8'), 'remote');
  await registry.finish(update.scanId, { 'sub/remote.md': hash('remote') });
  const reopened = new VersionFolders(database);
  await reopened.load();
  assert.equal(reopened.list(projectId)[0].id, link.id);
  const next = await reopened.scan(link.id);
  assert.equal(next.baseline['sub/remote.md'], hash('remote'));
  await reopened.finish(next.scanId);
});

test('Explorer resolves the most specific project link and stays inside its local directory', async t => {
  const sandbox = await realpath(await mkdtemp(path.join(tmpdir(), 'gamesparker-version-explorer-')));
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const root = path.join(sandbox, 'project');
  const modelRoot = path.join(sandbox, 'models');
  const selectedFile = path.join(modelRoot, 'props', 'piece.glb');
  await mkdir(path.join(root, 'models'), { recursive: true });
  await mkdir(path.dirname(selectedFile), { recursive: true });
  await writeFile(selectedFile, 'selected version');
  await symlink(root, path.join(modelRoot, 'outside'), 'junction');
  const registry = new VersionFolders(path.join(sandbox, 'links.json'));
  const projectId = randomUUID();
  await registry.create({ name: 'Root', projectId, remote: '', choiceId: (await registry.choose(root)).id });
  await registry.create({ name: 'Models', projectId, remote: 'models', choiceId: (await registry.choose(modelRoot)).id });

  assert.deepEqual(await registry.explorerTarget(projectId, ''), { path: root });
  assert.deepEqual(await registry.explorerTarget(projectId, 'models/props'), { path: path.dirname(selectedFile) });
  assert.deepEqual(await registry.explorerTarget(projectId, 'models/props', {
    filename: 'piece.glb', sha256: hash('selected version'),
  }), { path: selectedFile });
  assert.deepEqual(await registry.explorerTarget(projectId, 'models/props', {
    filename: 'piece.glb', sha256: hash('a different version'),
  }), { status: 'missing' });
  assert.deepEqual(await registry.explorerTarget(projectId, 'models/props', {
    filename: '../piece.glb', sha256: hash('selected version'),
  }), { status: 'missing' });
  assert.deepEqual(await registry.explorerTarget(projectId, 'models/outside'), { status: 'missing' });
  assert.deepEqual(await registry.explorerTarget(projectId, 'models-extra'), { status: 'missing' });
  assert.deepEqual(await registry.explorerTarget(randomUUID(), 'models'), { status: 'unlinked' });
  await assert.rejects(registry.explorerTarget(projectId, 'models/../props'), /工作区目录无效/);
});
