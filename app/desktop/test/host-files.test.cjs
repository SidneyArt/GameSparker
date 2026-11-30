const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { once } = require('node:events');
const { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { setTimeout: sleep } = require('node:timers/promises');
const { promisify } = require('node:util');
const { sshOperation } = require('../project-ssh.cjs');

test('SSH connection checks and catalog reads do not wait on unrelated directory locks', {
  skip: process.platform !== 'linux', timeout: 15_000,
}, async t => {
  const sandbox = await mkdtemp(path.join(tmpdir(), 'gamesparker-host-lock-'));
  const directory = path.join(sandbox, 'project');
  await mkdir(directory);
  const oldState = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = path.join(sandbox, 'state');
  t.after(async () => {
    if (oldState === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = oldState;
    await rm(sandbox, { recursive: true, force: true });
  });
  await writeFile(path.join(directory, 'note.md'), 'working copy');
  for (const [lock, operation] of [['LOCK_EX', 'probe'], ['LOCK_SH', 'catalog']]) {
    const script = [
      'import fcntl,os,sys',
      'directory=os.open(sys.argv[1],os.O_RDONLY | os.O_DIRECTORY)',
      'fcntl.flock(directory,getattr(fcntl,sys.argv[2]))',
      'print("locked",flush=True)',
      'sys.stdin.buffer.read(1)',
      'os.close(directory)',
    ].join('\n');
    const holder = spawn('python3', ['-c', script, directory, lock]);
    const exited = once(holder, 'close');
    let request;
    const deadline = new AbortController();
    try {
      await Promise.race([once(holder.stdout, 'data'), exited.then(() => { throw Error('Directory lock fixture exited'); })]);
      request = sshOperation('native', operation, { directory }, true);
      const timeout = Symbol('blocked');
      const result = await Promise.race([request, sleep(1500, timeout, { signal: deadline.signal })]);
      assert.notEqual(result, timeout, operation + ' waited for ' + lock);
      if (operation === 'probe') assert.equal(typeof result.hostname, 'string');
      else assert.deepEqual(result.files.map(file => file.relative), ['note.md']);
    } finally {
      deadline.abort();
      holder.stdin.end();
      await Promise.allSettled([exited, request]);
    }
  }
});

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

test('host catalog continues when a file disappears during the scan', { skip: process.platform !== 'linux' }, async t => {
  const sandbox = await mkdtemp(path.join(tmpdir(), 'gamesparker-host-scan-'));
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const directory = path.join(sandbox, 'project');
  await mkdir(directory);
  await writeFile(path.join(directory, 'keep.md'), 'keep');
  await writeFile(path.join(directory, 'removed.md'), 'removed');
  const script = [
    'import json,os,runpy,sys',
    'execute=runpy.run_path(sys.argv[1])["execute"]',
    'original=execute.__globals__["read_regular"]',
    'def read(directory,name):',
    ' if name == "removed.md": os.unlink(name,dir_fd=directory)',
    ' return original(directory,name)',
    'execute.__globals__["read_regular"]=read',
    'print(json.dumps(execute({"operation":"catalog","payload":{"directory":sys.argv[2]},"extensions":[".md"]})))',
  ].join('\n');
  const { stdout } = await promisify(execFile)('python3', ['-c', script, path.join(__dirname, '../project-ssh-worker.py'), directory], {
    env: { ...process.env, XDG_STATE_HOME: path.join(sandbox, 'state') },
  });
  assert.deepEqual(JSON.parse(stdout).files.map(file => file.relative), ['keep.md']);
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

test('desktop SSH file operations accept large assets while bounded scans skip them', { skip: process.platform !== 'linux' }, async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'gamesparker-large-host-file-'));
  const state = await mkdtemp(path.join(tmpdir(), 'gamesparker-large-host-state-'));
  const oldState = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = state;
  t.after(async () => {
    if (oldState === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = oldState;
    await Promise.all([directory, state].map(folder => rm(folder, { recursive: true, force: true })));
  });
  const bytes = Buffer.alloc(25 * 1024 ** 2, 7);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const asset = { relative: 'large.wav', sha256 };
  const call = (operation, payload = {}, range, unlimited = true) =>
    sshOperation('fixture', operation, { directory, ...payload }, true, range, unlimited);

  await assert.rejects(call('save', { ...asset, bytes }, undefined, false), /24 MiB/);
  await call('save', { ...asset, bytes });
  const desktop = await call('catalog');
  assert.equal(desktop.files.find(file => file.relative === asset.relative).bytes, bytes.length);
  assert.deepEqual(await call('catalog', {}, undefined, false), { files: [], folders: [], oversized: [asset.relative] });
  assert.deepEqual(await call('catalog'), desktop);
  await assert.rejects(call('read', asset, undefined, false));
  assert.deepEqual(await call('read', asset), bytes);
  const range = { start: bytes.length - 100, end: bytes.length - 1 };
  assert.deepEqual(await call('read', asset, range), bytes.subarray(range.start));
  assert.deepEqual(await call('revision', { sha256 }, range), bytes.subarray(range.start));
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
  const call = (operation, payload = {}, range) => sshOperation('native', operation, { directory, ...payload }, true, range);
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
  const media = Buffer.alloc(192 * 1024);
  for (let offset = 0; offset < media.length; offset++) media[offset] = offset % 251;
  const wav = path.join(directory, '音频.wav');
  await writeFile(wav, media);
  await call('catalog');
  const range = { start: 63 * 1024 + 13, end: 129 * 1024 + 23 };
  const audio = { relative: '音频.wav', sha256: hash(media) };
  assert.deepEqual(await call('read', audio), media);
  assert.deepEqual(await call('read', audio, range), media.subarray(range.start, range.end + 1));
  assert.deepEqual(await call('revision', { sha256: audio.sha256 }, range), media.subarray(range.start, range.end + 1));
  media[media.length - 1] ^= 1;
  await writeFile(wav, media);
  await assert.rejects(call('read', audio, range), { statusCode: 409 });
  await assert.rejects(call('read', { ...audio, relative: 'missing.wav' }, range), { statusCode: 404 });

  await assert.rejects(call('read', { relative: '../note.md', sha256: hash('new') }));
  await assert.rejects(call('save', { relative: 'outside/note.md', sha256: hash('bad'), bytes: Buffer.from('bad') }));
});
