const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { sshOperation } = require('../project-ssh.cjs');

test('SSH library entry edits preserve bytes, reject stale files, and put directory trees in trash', { skip: process.platform !== 'linux' }, async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gamesparker-ssh-entry-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(path.join(directory, '旧目录', '子目录'), { recursive: true });
  await writeFile(path.join(directory, '旧目录', '子目录', '原文件.md'), '内容');
  const operationId = '359bb813-a35a-4a2b-9343-2cb457a3e19c';
  const change = value => sshOperation('localhost', 'changeEntry', { directory, operationId, ...value }, true);
  const sha256 = createHash('sha256').update('内容').digest('hex');
  const file = { source: '旧目录/子目录/原文件.md', target: '旧目录/子目录/计划.md', sha256 };
  await assert.rejects(change({ ...file, sha256: 'a'.repeat(64) }), /已有变化/);
  await change(file);
  await change(file);
  await change({ source: '旧目录', target: '新目录' });
  await change({ source: '新目录' });
  await change({ source: '新目录' });
  assert.equal(await readFile(path.join(directory, '.gamesparker-trash', operationId, '新目录', '子目录', '计划.md'), 'utf8'), '内容');
  await assert.rejects(stat(path.join(directory, '新目录')), { code: 'ENOENT' });
});

test('SSH project preparation creates and retries only its own named root', { skip: process.platform !== 'linux' }, async t => {
  const sandbox = await mkdtemp(path.join(tmpdir(), 'gamesparker-project-root-'));
  const directory = path.join(sandbox, 'projects');
  const oldState = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = path.join(sandbox, 'state');
  t.after(async () => {
    if (oldState === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = oldState;
    await rm(sandbox, { recursive: true, force: true });
  });
  await mkdir(directory);
  const request = { directory, projectName: '远程 工程', projectId: 'f7e7c4e6-dc62-4b54-a2c1-2c3bd2a019c7', svnUrl: null };
  const prepare = (overrides = {}) => sshOperation('native', 'prepare', { ...request, ...overrides }, true);
  const root = path.join(directory, request.projectName);
  const expected = { directory: root, svnUrl: null };
  assert.deepEqual(await Promise.all([prepare(), prepare()]), [expected, expected]);
  assert.deepEqual(await prepare({ expectedDirectory: root }), expected);
  assert.deepEqual(await readdir(root), []);
  await assert.rejects(prepare({ projectId: 'c0316e45-4ffc-44e0-8b7a-3b7df3f2dddb' }), /同名/);
  await assert.rejects(prepare({ projectName: 'CON.txt' }), /项目名称/);
  await assert.rejects(prepare({ projectName: 'other', expectedDirectory: root }), /另一个远程工程目录/);
  await mkdir(path.join(directory, 'existing'));
  await writeFile(path.join(directory, 'existing', 'keep.txt'), 'keep');
  await assert.rejects(prepare({ projectName: 'existing' }), /同名/);
  assert.equal(await readFile(path.join(directory, 'existing', 'keep.txt'), 'utf8'), 'keep');
  assert.deepEqual((await readdir(directory)).sort(), ['existing', request.projectName].sort());
});

// Exercise the same Linux worker used over SSH without requiring an SSH daemon.
test('host catalog, revision history, guarded writes, and batch rollback', { skip: process.platform !== 'linux' }, async t => {
  const sandbox = await mkdtemp(path.join(tmpdir(), 'gamesparker-host-test-'));
  const directory = path.join(sandbox, 'project');
  const state = path.join(sandbox, 'state');
  await mkdir(directory);
  const oldState = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = state;
  t.after(async () => {
    if (oldState === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = oldState;
    await rm(sandbox, { recursive: true, force: true });
  });
  const call = (operation, payload = {}) => sshOperation('native', operation, { directory, ...payload }, true);
  const hash = value => createHash('sha256').update(value).digest('hex');
  await mkdir(path.join(directory, 'empty'));
  await writeFile(path.join(directory, 'note.md'), 'old');
  await writeFile(path.join(directory, 'copy.md'), 'old');
  await symlink(state, path.join(directory, 'outside'));
  const first = await call('catalog');
  assert.deepEqual(first.folders, ['empty']);
  assert.deepEqual(first.files.map(file => file.sha256), [hash('old'), hash('old')]);
  const store = path.join(state, 'gamesparker', 'directory-history', hash(directory));
  assert.deepEqual((await readdir(store)).sort(), [hash('old'), 'catalog.json'].sort());
  const before = (await stat(path.join(store, 'catalog.json'))).mtimeMs;
  assert.deepEqual(await call('catalog'), first);
  assert.equal((await stat(path.join(store, 'catalog.json'))).mtimeMs, before);
  await writeFile(path.join(directory, 'note.md'), 'new');
  await assert.rejects(call('read', { relative: 'note.md', sha256: hash('old') }));
  await assert.rejects(call('save', { relative: 'note.md', sha256: hash('app'), previousSha256: hash('old'), bytes: Buffer.from('app') }));
  const next = await call('catalog');
  assert.equal(next.files.find(file => file.relative === 'note.md').sha256, hash('new'));
  assert.equal((await call('revision', { sha256: hash('old') })).toString(), 'old');
  const entry = (relative, content) => ({ relative, sha256: hash(content), bytes: Buffer.from(content).toString('base64') });
  await assert.rejects(call('createFiles', { files: [entry('first.md', 'created'), entry('note.md', 'conflict')] }));
  await assert.rejects(readFile(path.join(directory, 'first.md')), { code: 'ENOENT' });
  assert.equal(await readFile(path.join(directory, 'note.md'), 'utf8'), 'new');
  await assert.rejects(call('read', { relative: '../note.md', sha256: hash('new') }));
  await assert.rejects(call('save', { relative: 'outside/note.md', sha256: hash('bad'), bytes: Buffer.from('bad') }));
});
