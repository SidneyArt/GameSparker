const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { mkdtemp, mkdir, readFile, readdir, realpath, rm, symlink, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { gunzipSync } = require('node:zlib');
const { ProjectDirectories } = require('../project-directories.cjs');
const { VersionFolders } = require('../version-folders.cjs');

async function fixture(t) {
  const temporary = await realpath(await mkdtemp(path.join(tmpdir(), 'gamesparker-project-directories-')));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const directory = path.join(temporary, '示例 project @1');
  await mkdir(directory);
  return { directory, state: path.join(temporary, 'links.json'), temporary };
}

test('creates template files in a new child directory without overwriting an existing project', async t => {
  const { directory, state } = await fixture(t);
  let location;
  const manager = new ProjectDirectories(new VersionFolders(state), async () => location);
  const choice = await manager.choose(directory);
  const spec = { directory, choiceId: choice.id, host: { kind: 'local' }, svnUrl: null, templateId: 'pixel-farm', projectName: '像素农场' };
  await assert.rejects(manager.prepare({ ...spec, projectName: '../other' }), /有效名称/);
  await assert.rejects(manager.prepare({ ...spec, templateId: 'unknown' }), /不存在/);
  const prepared = await manager.prepare(spec);
  location = prepared.location;
  assert.equal(location.directory, path.join(directory, '像素农场'));
  const id = randomUUID();
  await manager.bind(id, prepared.id);
  const entry = path.join(location.directory, 'index.html');
  assert.match(await readFile(entry, 'utf8'), /<title>像素农场<\/title>/);
  const atlas = await readFile(path.join(location.directory, '素材', '农夫与小动物动作图集.png'));
  assert((await readFile(entry, 'utf8')).includes('data:image/png;base64,' + atlas.toString('base64')));
  const audio = path.join(location.directory, 'audio');
  assert.deepEqual((await readdir(audio)).sort(), ['fertilize.mp3', 'harvest.mp3', 'music.mp3', 'plant.mp3', 'purchase.mp3']);
  const music = await readFile(path.join(audio, 'music.mp3'));
  assert((await readFile(entry, 'utf8')).includes('data:audio/mpeg;base64,' + music.toString('base64')));
  assert.deepEqual((await readdir(path.join(location.directory, '素材'))).sort(), [
    '农具与界面图集.png', '农夫与小动物动作图集.png', '农场扩建图集.webp', '斜视地块土壤.webp', '晨光农场.webp',
    '钓鱼池.webp', '苹果树苗.webp',
  ].sort());
  const html = await readFile(entry, 'utf8');
  for (const name of ['钓鱼池.webp', '苹果树苗.webp']) {
    const sprite = await readFile(path.join(location.directory, '素材', name));
    assert(html.includes('data:image/webp;base64,' + sprite.toString('base64')));
  }
  await writeFile(entry, 'user edit');
  await assert.rejects(manager.prepare(spec), /同名/);
  assert.equal(await readFile(entry, 'utf8'), 'user edit');
});

test('detects the bound directory provider and preserves an existing Git branch on initialization', async t => {
  const { directory, state } = await fixture(t);
  const id = randomUUID();
  let location;
  const manager = new ProjectDirectories(new VersionFolders(state), async () => location);
  const pick = async initializeGit => {
    const choice = await manager.choose(directory);
    return manager.prepare({ directory, choiceId: choice.id, host: { kind: 'local' }, svnUrl: null, initializeGit });
  };
  const ready = await pick(false);
  location = ready.location;
  await manager.bind(id, ready.id);
  const run = (action, value) => manager.vcs(id, 'git', action, value);
  const status = async token => JSON.parse((await run('fileStatus', token)).output);
  assert.equal((await status()).repository, 'none');
  await mkdir(path.join(directory, '.svn'));
  assert.equal((await status()).repository, 'unbound-svn');
  await assert.rejects(pick(true), /SVN/);
  await rm(path.join(directory, '.svn'), { recursive: true });
  await pick(true);
  assert.equal((await status()).branch, 'main');
  await run('branch', 'feature/demo');
  await pick(true);
  assert.equal((await status()).branch, 'feature/demo');
  assert.equal((await run('revisions')).output.trim(), '');
  const empty = await status('snapshot');
  assert.equal(gunzipSync(Buffer.from(empty.trackedGzip, 'base64')).length, 0);
  const file = '新素材.md';
  await writeFile(path.join(directory, file), '# Pending change');
  await Promise.all([status(), run('stage', file)]);
  const staged = await status();
  assert.equal(staged.changes, 'A  ' + file + '\0');
  assert.equal(staged.tracked, file + '\0');
  const snapshot = await status(empty.trackedHash);
  assert.notEqual(snapshot.trackedHash, empty.trackedHash);
  assert.equal(gunzipSync(Buffer.from(snapshot.trackedGzip, 'base64')).toString('utf8'), staged.tracked);
  assert.deepEqual(await status(snapshot.trackedHash), {
    trackedHash: snapshot.trackedHash, changes: staged.changes, branch: 'feature/demo',
  });
});

test('a local project needs a directory picked in the app and binds only to the saved location', async t => {
  const { directory, state, temporary } = await fixture(t);
  const folders = new VersionFolders(state);
  const projectId = randomUUID();
  let savedLocation;
  const loadProject = async id => id === projectId ? savedLocation : null;
  const directories = new ProjectDirectories(folders, loadProject, {
    svn: async () => assert.fail('projects without SVN should never invoke it'),
  });
  assert.equal(await directories.probeLocal(projectId), null);
  await writeFile(path.join(directory, 'Read Me.md'), '# Existing files');
  const selection = await directories.choose(directory);
  const input = { host: { kind: 'local' }, directory, svnUrl: null };
  await assert.rejects(directories.prepare(input), /重新选择本机目录/);
  await assert.rejects(directories.prepare({ ...input, directory: temporary, choiceId: selection.id }), /重新选择本机目录/);
  const prepared = await directories.prepare({ ...input, choiceId: selection.id });
  assert.deepEqual(prepared.location, input);
  await assert.rejects(directories.bind(projectId, prepared.id), /与工程配置不一致/);
  savedLocation = prepared.location;
  await directories.bind(projectId, prepared.id);
  await directories.bind(projectId, prepared.id);
  const link = directories.link(projectId);
  assert.equal(link.id, prepared.id);
  const { entries, scanId } = await folders.scan(link.id);
  assert.deepEqual(entries.map(row => row.relative), ['Read Me.md']);
  await folders.finish(scanId);
  await assert.rejects(directories.svn(projectId, 'status'), /尚未配置 SVN/);
  await assert.rejects(folders.remove(link.id), /无法移除/);

  const restarted = new VersionFolders(state);
  await restarted.load();
  const reopened = new ProjectDirectories(restarted, loadProject);
  await reopened.bind(projectId, prepared.id);
  assert.deepEqual(reopened.link(projectId), link);
  assert.equal(await reopened.probeLocal(projectId), directory);
  await rm(directory, { recursive: true });
  await assert.rejects(reopened.probeLocal(projectId), /目录无法打开/);
});

test('local SVN checks the working-copy root and permits deliberate non-recursive add', async t => {
  const { directory, state, temporary } = await fixture(t);
  const url = 'https://svn.example.test/team/assets';
  let configuredUrl = url;
  const projectId = randomUUID();
  const folders = new VersionFolders(state);
  const args = [];
  const directories = new ProjectDirectories(folders, async () => ({ host: { kind: 'local' }, directory, svnUrl: url }), {
    svn: async (call, cwd) => {
      assert.equal(cwd, directory);
      args.push(call);
      const [command, , item] = call;
      if (command === 'info') {
        if (item === 'wc-root') return directory;
        return call.at(-1) === url + '@' ? url : configuredUrl;
      }
      if (command === 'checkout') await mkdir(path.join(directory, '.svn'));
      return 'Working copy ready';
    },
  });
  const selection = await directories.choose(directory);
  const input = { host: { kind: 'local' }, directory, choiceId: selection.id, svnUrl: url };
  await writeFile(path.join(directory, '已有.txt'), 'do not overwrite');
  await assert.rejects(directories.prepare(input), /选择空目录或此仓库已有的工作副本/);
  assert.deepEqual(args, []);
  await rm(path.join(directory, '已有.txt'));
  const prepared = await directories.prepare(input);
  assert.deepEqual(args[1], ['checkout', '--ignore-externals', '--', url + '@', '.']);
  await directories.bind(projectId, prepared.id);

  await mkdir(path.join(directory, '我的素材'));
  await symlink(temporary, path.join(directory, 'outside'), 'junction');
  assert.throws(() => directories.svn(projectId, 'add', '../links.json'), /工程内的相对路径/);
  assert.throws(() => directories.svn(projectId, 'add', '.svn'), /工程内的相对路径/);
  await assert.rejects(directories.svn(projectId, 'add', 'outside'), /普通文件或文件夹/);
  const { scanId } = await folders.scan(prepared.id);
  await assert.rejects(directories.svn(projectId, 'update'), /正在操作/);
  await directories.vcs(projectId, 'svn', 'fileStatusChanges');
  assert.deepEqual(args.at(-1), ['status','--xml','--no-ignore','--ignore-externals','--','.']);
  await directories.vcs(projectId, 'svn', 'fileStatus');
  assert.deepEqual(args.at(-1), ['status','--xml','--verbose','--no-ignore','--ignore-externals','--','.']);
  await folders.finish(scanId);
  await directories.svn(projectId, 'add', '我的素材');
  assert.deepEqual(args.at(-1), ['add', '--force', '--depth', 'empty', '--parents', '--', path.join(directory, '我的素材') + '@']);
  await directories.svn(projectId, 'commit', '明确提交');
  assert.deepEqual(args.at(-1), ['commit', '-m', '明确提交', '--', '.']);
  configuredUrl = 'https://svn.example.test/somewhere-else';
  await assert.rejects(directories.svn(projectId, 'update'), /仓库已变更/);
  assert(!args.some(([command]) => command === 'update'));
});

test('SVN settings cannot rebind the directory and preserve its sync baseline', async t => {
  const { directory, state } = await fixture(t);
  const projectId = randomUUID();
  const file = 'source.md';
  const hash = '1'.repeat(64);
  const url = 'https://svn.example.test/team/assets';
  const folders = new VersionFolders(state);
  let location = { host: { kind: 'local' }, directory, svnUrl: null };
  const directories = new ProjectDirectories(folders, async () => location, {
    svn: async ([command, , item], cwd) => {
      assert.equal(cwd, directory);
      if (command === 'info') return item === 'wc-root' ? directory : url;
      if (command === 'checkout') await mkdir(path.join(directory, '.svn'));
      return '';
    },
  });
  await assert.rejects(directories.prepareSvn(projectId, url), /重新选择本机目录/);
  const choice = await directories.choose(directory);
  const initial = await directories.prepare({ ...location, choiceId: choice.id });
  await directories.bind(projectId, initial.id);
  const prepared = await directories.prepareSvn(projectId, url);
  await assert.rejects(directories.bind(projectId, prepared.id), /与工程配置不一致/);
  location = prepared.location;
  await writeFile(path.join(directory, file), '# Existing file');
  const active = await folders.scan(initial.id);
  await assert.rejects(directories.bind(projectId, prepared.id), /正在操作/);
  await folders.finish(active.scanId, { [file]: hash });
  await directories.bind(projectId, prepared.id);
  await directories.bind(projectId, prepared.id);
  await assert.rejects(directories.bind(randomUUID(), prepared.id), /准备信息无效/);
  assert.equal(directories.link(projectId).id, initial.id);
  assert.equal(directories.link(projectId).svnUrl, url);
  const result = await folders.scan(initial.id);
  assert.equal(result.baseline[file], hash);
  await folders.finish(result.scanId);

  const disabled = await directories.prepareSvn(projectId, null);
  location = disabled.location;
  await assert.rejects(directories.svn(projectId, 'update'), /设置已更新/);
  await directories.bind(projectId, disabled.id);
  assert.equal(directories.link(projectId).svnUrl, null);
  const other = await directories.choose(path.dirname(directory));
  const replacement = await directories.prepare({ ...location, directory: other.directory, choiceId: other.id });
  location = replacement.location;
  await assert.rejects(directories.bind(projectId, replacement.id), /不能替换/);
  assert.equal(directories.link(projectId).directory, directory);
});
