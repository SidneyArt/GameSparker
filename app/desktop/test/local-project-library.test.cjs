const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, truncate, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { tmpdir } = require('node:os');
const test = require('node:test');
const { ProjectDirectories } = require('../project-directories.cjs');
const { VersionFolders } = require('../version-folders.cjs');
const { localProjectLibrary } = require('../local-project-library.cjs');
const { fingerprintLocalAsset, maxAssetBytes } = require('../local-save.cjs');

const hash = bytes => createHash('sha256').update(bytes).digest('hex');

test('local entry edits preserve file bytes, refuse collisions, and move whole folders to trash', async t => {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), 'gamesparker-entry-test-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const project = randomUUID();
  const library = localProjectLibrary({ link: () => ({ host: { kind: 'local' }, directory }),
    folders: { withManagedLink: (_id, work) => work() } }, 'https://workspace.example');
  await library.mkdir(project, '素材/场景');
  await writeFile(path.join(directory, '素材', '场景', '笔记.md'), '原文');
  await writeFile(path.join(directory, '素材', '场景', '原始文件.bin'), '未入库文件');
  const file = { source: '素材/场景/笔记.md', target: '素材/场景/设定.md',
    file: { sha256: hash('原文') }, operationId: randomUUID() };
  await assert.rejects(library.changeEntry(project, { ...file, file: { sha256: hash('旧稿') } }), /已有变化/);
  await library.changeEntry(project, file);
  await library.changeEntry(project, file);
  await library.mkdir(project, '占用');
  await assert.rejects(library.changeEntry(project, { source: '素材', target: '占用', operationId: randomUUID() }), /同名/);
  await library.changeEntry(project, { source: '素材', target: '美术', operationId: randomUUID() });
  const remove = { source: '美术', operationId: randomUUID() };
  await library.changeEntry(project, remove);
  await library.changeEntry(project, remove);
  const trashed = path.join(directory, '.gamesparker-trash', remove.operationId, '美术', '场景');
  assert.equal(await readFile(path.join(trashed, '设定.md'), 'utf8'), '原文');
  assert.equal(await readFile(path.join(trashed, '原始文件.bin'), 'utf8'), '未入库文件');
  assert.deepEqual((await library.catalog(project)).files, []);
});

test('zero-length Markdown is still an indexed project file', async t => {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), 'gamesparker-empty-note-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const library = localProjectLibrary({ link: () => ({ host: { kind: 'local' }, directory }) }, 'https://workspace.example');
  await writeFile(path.join(directory, 'empty.md'), '');
  await writeFile(path.join(directory, 'broken.png'), '');
  const fingerprint = hash('');
  assert.deepEqual((await library.catalog('fixture')).files, [{ relative: 'empty.md', sha256: fingerprint }]);
  assert.equal((await library.read('fixture', 'empty.md', fingerprint)).length, 0);
});

test('catalog hashes the entire file across chunks and refreshes files with newer content', async t => {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), 'gamesparker-asset-fingerprint-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const library = localProjectLibrary({ link: () => ({ host: { kind: 'local' }, directory }) }, 'https://workspace.example');
  const relative = '大素材.mp4';
  const filename = path.join(directory, relative);
  const oversized = path.join(directory, 'oversized.mp4');
  const chunkSize = 256 * 1024;
  const content = Buffer.alloc(chunkSize * 2 + 17, 0x6a);
  content[chunkSize] = 0xf5;
  content[2 * chunkSize] = 0xa1;
  await writeFile(filename, content);
  await writeFile(oversized, '');
  await truncate(oversized, maxAssetBytes + 1);
  const large = { relative: 'oversized.mp4', sha256: hash(Buffer.alloc(maxAssetBytes + 1)) };
  const firstDigest = hash(content);
  assert.deepEqual((await library.catalog('fixture')).files, [large, { relative, sha256: firstDigest }]);
  assert.deepEqual(await library.read('fixture', relative, firstDigest), content);

  const oldStat = await lstat(filename, { bigint: true });
  const updated = Buffer.concat([content, Buffer.from([0xd2])]);
  await writeFile(filename, updated);
  await assert.rejects(fingerprintLocalAsset(filename, oldStat), /已有变化/);
  const nextDigest = hash(updated);
  assert.deepEqual((await library.catalog('fixture')).files, [large, { relative, sha256: nextDigest }]);
  assert.deepEqual(await library.read('fixture', relative, nextDigest), updated);
});

test('local library indexes, reads and writes HTML above the ordinary asset limit', async t => {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), 'gamesparker-large-html-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const directories = { link: () => ({ host: { kind: 'local' }, directory }),
    folders: { withManagedLink: (_id, work) => work() } };
  const library = localProjectLibrary(directories, 'https://workspace.example');
  const content = Buffer.from('<html><!--' + 'x'.repeat(maxAssetBytes) + '--></html>');
  const relative = 'game.htm', sha256 = hash(content);
  await library.writeAgentAsset('fixture', directory, { relative, sha256, previous: null, data: content });
  assert.deepEqual((await library.catalog('fixture')).files, [{ relative, sha256 }]);
  assert.deepEqual(await library.read('fixture', relative, sha256), content);
});

test('local libraries write and index whiteboards as distinct files and preserve outside edits', async t => {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), 'gamesparker-whiteboards-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const id = randomUUID();
  const directories = { link: () => ({ host: { kind: 'local' }, directory }),
    folders: { withManagedLink: (_id, work) => work() } };
  const fileUrl = '/api/projects/' + id + '/assets/' + randomUUID() + '/versions/' + randomUUID() + '/file';
  const blank = '{"nodes":[],"edges":[]}';
  let content = blank;
  const library = localProjectLibrary(directories, 'https://workspace.example', async () => new Response(content));
  const files = ['白板.canvas', '白板 2.canvas'];
  for (const relative of files) await library.save(id, [{ relative, sha256: hash(blank), previous: null, fileUrl }]);
  assert.deepEqual((await library.catalog(id)).files.map(file => file.relative).sort(), files.sort());
  content = '{"nodes":[{"id":"card","type":"text","text":"文字","x":0,"y":0,"width":100,"height":80}]}';
  await writeFile(path.join(directory, files[0]), '{}');
  assert.deepEqual(await library.save(id, [{ relative: files[0], sha256: hash(content), previous: hash(blank), fileUrl }]), { conflict: files[0] });
  assert.equal((await library.read(id, files[0], hash('{}'))).toString(), '{}');
});

test('local project reads changes, additions and deletions from its bound directory, preserving concurrent edits on save', async t => {
  const temp = await realpath(await mkdtemp(path.join(tmpdir(), 'gamesparker-files-')));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const directory = path.join(temp, 'source');
  await mkdir(directory);
  const id = randomUUID(), origin = 'https://workspace.example';
  const location = { host: { kind: 'local' }, directory, svnUrl: null };
  const links = new VersionFolders(path.join(temp, 'folders.json'));
  const directories = new ProjectDirectories(links, async () => location);
  const chosen = await directories.choose(directory);
  const prepared = await directories.prepare({ ...location, choiceId: chosen.id });
  await directories.bind(id, prepared.id);
  const filename = path.join(directory, '设计.md');
  const fileUrl = '/api/projects/' + id + '/assets/' + randomUUID() + '/versions/' + randomUUID() + '/file';
  const library = localProjectLibrary(directories, origin, async url => {
    assert.equal(url, origin + fileUrl + '?download=1');
    return new Response('编辑结果');
  });
  await library.mkdir(id, '素材/场景');
  await writeFile(filename, '最初设计');
  await symlink(temp, path.join(directory, 'outside'), 'junction');
  await writeFile(path.join(directory, 'ignored.exe'), '');
  assert.deepEqual((await library.catalog(id)).files, [{ relative: '设计.md', sha256: hash('最初设计') }]);
  assert.deepEqual((await library.catalog(id)).folders.sort(), ['素材','素材/场景']);
  await writeFile(filename, '外部编辑');
  assert((await library.read(id, '设计.md', hash('外部编辑'))).equals(Buffer.from('外部编辑')));
  const change = { relative: '设计.md', previous: hash('最初设计'), sha256: hash('编辑结果'), fileUrl };
  assert.deepEqual(await library.save(id, [change]), { conflict: '设计.md' });
  assert.equal(await readFile(filename, 'utf8'), '外部编辑');
  await library.save(id, [{ ...change, previous: hash('外部编辑') }]);
  await library.save(id, [{ ...change, previous: hash('外部编辑') }]); // idempotent after a lost acknowledgement
  assert.equal(await readFile(filename, 'utf8'), '编辑结果');
  const agentEdit = { relative: '设计.md', previous: hash('编辑结果'), sha256: hash('Agent 修改'), data: Buffer.from('Agent 修改').toString('base64') };
  await assert.rejects(library.writeAgentAsset(id, temp, agentEdit), /目录已变更/);
  await assert.rejects(library.writeAgentAsset(id, directory, { ...agentEdit, previous: hash('外部编辑') }), /素材已有变化/);
  await library.writeAgentAsset(id, directory, agentEdit);
  await library.writeAgentAsset(id, directory, agentEdit);
  assert.equal(await readFile(filename, 'utf8'), 'Agent 修改');
  await assert.rejects(library.read(id, 'outside/设计.md', hash('编辑结果')), /符号链接/);
  await assert.rejects(library.mkdir(id, '../escape'), /目录名无效/);
  await assert.rejects(lstat(path.join(temp,'escape')), { code: 'ENOENT' });
  const report = { ...agentEdit, relative: 'docs/结果.md', previous: null };
  await library.writeAgentAsset(id, directory, report);
  await library.writeAgentAsset(id, directory, report);
  const reportFile = path.join(directory, 'docs', '结果.md');
  assert.equal(await readFile(reportFile, 'utf8'), 'Agent 修改');
  await writeFile(reportFile, '用户的新编辑');
  await assert.rejects(library.writeAgentAsset(id, directory, report), /本机目录已有同名文件/);
  assert.equal(await readFile(reportFile, 'utf8'), '用户的新编辑');
  await rm(reportFile);
  await rm(filename);
  assert.deepEqual((await library.catalog(id)).files, []);
  await assert.rejects(library.catalog(randomUUID()), /未绑定/);
});

test('local Blender save rejects unindexed collisions and commits only after both files are verified on disk', async t => {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), 'gamesparker-blender-save-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const id = randomUUID(), runId = randomUUID();
  const directories = { link: () => ({ host: { kind: 'local' }, directory }),
    folders: { withManagedLink: (_id, work) => work() } };
  const files = { glb: Buffer.from('GLB preview'), blend: Buffer.from('Blender scene') };
  const intent = { runId, folder: '', basename: 'Tower', sha256: hash(files.glb), blendSha256: hash(files.blend) };
  const saved = { glb: { assetId: randomUUID(), versionId: randomUUID() }, blend: { assetId: randomUUID(), versionId: randomUUID() } };
  const posted = [];
  let concurrentWrite = false, rejectCommit = false, loseAck = true;
  const origin = 'https://workspace.example';
  const library = localProjectLibrary(directories, origin, async (url, init) => {
    assert(url.startsWith(origin + '/api/projects/' + id + '/runs/' + runId + '/blender-model/'));
    const ext = url.split('/').at(-1);
    if (ext === 'save') {
      const body = JSON.parse(init.body);
      posted.push(body.basename);
      for (const ext of ['glb', 'blend']) assert.deepEqual(await readFile(path.join(directory, body.basename + '.' + ext)), files[ext]);
      if (rejectCommit) return Response.json({ error: '项目空间不足' }, { status: 409 });
      if (loseAck) { loseAck = false; throw new Error('连接中断'); }
      return Response.json(saved);
    }
    if (concurrentWrite && ext === 'blend') await writeFile(path.join(directory,'Race.blend'), '其他进程');
    return new Response(files[ext]);
  });
  await writeFile(path.join(directory,'Tower.blend'), ''); // A zero-byte file is intentionally absent from the catalog.
  assert.equal((await library.catalog(id)).files.length, 0);
  assert.match((await library.saveModel(id,intent,false)).rejected, /同名/);
  assert.deepEqual(posted, []);
  assert.equal(await readFile(path.join(directory,'Tower.blend'),'utf8'), '');
  await assert.rejects(lstat(path.join(directory,'Tower.glb')), { code: 'ENOENT' });
  concurrentWrite = true;
  assert.match((await library.saveModel(id,{ ...intent, basename: 'Race' },false)).rejected, /同名/);
  await assert.rejects(lstat(path.join(directory,'Race.glb')), { code: 'ENOENT' });
  assert.equal(await readFile(path.join(directory,'Race.blend'),'utf8'), '其他进程');
  concurrentWrite = false;
  const renamed = { ...intent, basename: 'Gate' };
  await assert.rejects(library.saveModel(id,renamed,false), /连接中断/);
  assert.deepEqual(await library.saveModel(id,renamed,true), { saved });
  assert.deepEqual(posted, ['Gate','Gate']);
  rejectCommit = true;
  assert.match((await library.saveModel(id,{ ...intent, basename: 'Rejected' },false)).rejected, /空间不足/);
  for (const ext of ['glb','blend']) await assert.rejects(lstat(path.join(directory, 'Rejected.' + ext)), { code: 'ENOENT' });
});

test('local Blender saves only the selected file and recovers FBX from the acknowledged export', async t => {
  const temp = await realpath(await mkdtemp(path.join(tmpdir(), 'gamesparker-model-format-')));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const directory = path.join(temp, 'source');
  await mkdir(directory);
  const id = randomUUID(), runId = randomUUID(), origin = 'https://workspace.example';
  const location = { host: { kind: 'local' }, directory, svnUrl: null };
  const directories = new ProjectDirectories(new VersionFolders(path.join(temp, 'folders.json')), async () => location);
  const chosen = await directories.choose(directory);
  const prepared = await directories.prepare({ ...location, choiceId: chosen.id });
  await directories.bind(id, prepared.id);
  const files = { blend: Buffer.from('original scene'), fbx: Buffer.from('exported model') };
  const intent = { runId, folder: '', basename: 'Tower', sha256: hash(Buffer.from('GLB')), blendSha256: hash(files.blend) };
  const saved = {}, writes = [];
  let ready = false, exports = 0, loseAck = true;
  const library = localProjectLibrary(directories, origin, async (url, init) => {
    const action = url.split('/').at(-1);
    if (action === 'prepare-fbx') {
      const { data } = JSON.parse(init.body);
      if (data) {
        assert.equal(data, files.fbx.toString('base64'));
        ready = true;
      }
      return Response.json({ fbx: ready ? { sha256: hash(files.fbx), bytes: files.fbx.length } : null });
    }
    if (action === 'save') {
      const { format, basename, localWritten } = JSON.parse(init.body);
      assert(localWritten);
      assert.deepEqual(await readFile(path.join(directory, basename + '.' + format)), files[format]);
      writes.push(format);
      saved[format] ??= { assetId: randomUUID(), versionId: randomUUID() };
      if (format === 'fbx' && loseAck) { loseAck = false; throw new Error('连接中断'); }
      return Response.json(saved);
    }
    assert(action in files, action);
    return new Response(files[action]);
  }, async bytes => {
    assert.deepEqual(bytes, files.blend);
    exports++;
    return files.fbx.toString('base64');
  });
  const source = await library.saveModel(id, { ...intent, format: 'blend' }, false, true);
  assert.deepEqual(Object.keys(source.saved), ['blend']);
  await assert.rejects(lstat(path.join(directory, 'Tower.glb')), { code: 'ENOENT' });
  await assert.rejects(lstat(path.join(directory, 'Tower.fbx')), { code: 'ENOENT' });
  const fbxIntent = { ...intent, basename: 'Tower export', format: 'fbx' };
  await assert.rejects(library.saveModel(id, fbxIntent, false, true), /连接中断/);
  assert.deepEqual(await library.saveModel(id, fbxIntent, true, true), { saved });
  assert.deepEqual(writes, ['blend', 'fbx', 'fbx']);
  assert.equal(exports, 1);
  assert.deepEqual(await readFile(path.join(directory, 'Tower.blend')), files.blend);
  await assert.rejects(lstat(path.join(directory, 'Tower export.blend')), { code: 'ENOENT' });
});

test('local Blender overwrite preserves the confirmed path and restores the original after a rejected retry', async t => {
  const temp = await realpath(await mkdtemp(path.join(tmpdir(), 'gamesparker-model-overwrite-')));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const directory = path.join(temp, 'project');
  const backups = path.join(temp, 'pending');
  const folder = '模型/道具';
  const parent = path.join(directory, folder);
  await mkdir(parent, { recursive: true });
  const id = randomUUID(), runId = randomUUID(), origin = 'https://workspace.example';
  const directories = { link: () => ({ host: { kind: 'local' }, directory }),
    folders: { withManagedLink: (_id, work) => work() } };
  const original = Buffer.from('former model'), replacement = Buffer.from('candidate FBX');
  const filename = 'Oak stool.FBX', target = path.join(parent, filename);
  const overwrite = { assetId: randomUUID(), versionId: randomUUID(), sha256: hash(original), filename };
  const intent = { runId, folder, basename: 'oak stool', format: 'fbx', sha256: hash('preview'), blendSha256: hash('scene') };
  const saved = { fbx: { assetId: overwrite.assetId, versionId: randomUUID() } };
  let response = 'lost', imports = 0;
  const createLibrary = () => localProjectLibrary(directories, origin, async (url, init) => {
    const action = url.split('/').at(-1);
    if (action === 'prepare-fbx') return Response.json({ fbx: { sha256: hash(replacement) } });
    if (action === 'fbx') { imports++; return new Response(replacement); }
    assert.equal(action, 'save');
    const request = JSON.parse(init.body);
    assert.deepEqual(request, { folder, basename: intent.basename, format: 'fbx', localWritten: true, overwrite });
    assert.deepEqual(await readFile(target), replacement);
    if (response === 'lost') throw new Error('连接中断');
    if (response === 'outside-change') await writeFile(target, '其他进程');
    if (response !== 'saved') return Response.json({ error: '素材版本已改变' }, { status: 409 });
    return Response.json(saved);
  }, undefined, backups);

  await writeFile(target, original);
  const confirmed = { ...intent, overwrite };
  assert.match((await createLibrary().saveModel(id, { ...confirmed, overwrite: { ...overwrite, sha256: hash('stale') } }, false, true)).rejected,
    /已有变化/);
  assert.match((await createLibrary().saveModel(id, { ...confirmed, overwrite: { ...overwrite, filename: 'Different.fbx' } }, false, true)).rejected,
    /无效/);
  assert.deepEqual(await readFile(target), original);
  assert.equal(imports, 0);

  await assert.rejects(createLibrary().saveModel(id, confirmed, false, true), /连接中断/);
  assert.deepEqual(await readFile(target), replacement);
  assert.equal((await readdir(backups)).length, 1);
  response = 'rejected';
  assert.match((await createLibrary().saveModel(id, confirmed, true, true)).rejected, /版本已改变/);
  assert.deepEqual(await readFile(target), original);
  assert.deepEqual(await readdir(backups), []);
  assert.equal(imports, 1);

  response = 'outside-change';
  assert.match((await createLibrary().saveModel(id, confirmed, false, true)).rejected, /版本已改变/);
  assert.equal(await readFile(target, 'utf8'), '其他进程');
  await writeFile(target, original);
  response = 'saved';
  assert.deepEqual(await createLibrary().saveModel(id, confirmed, false, true), { saved });
  assert.deepEqual(await createLibrary().saveModel(id, confirmed, true, true), { saved });
  assert.deepEqual(await readdir(parent), [filename]);
  assert.deepEqual(await readdir(backups), []);
});
