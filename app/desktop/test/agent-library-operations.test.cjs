const assert = require('node:assert/strict');
const { execFile, fork, spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { mkdtemp, mkdir, readFile, realpath, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { promisify } = require('node:util');
const test = require('node:test');
const { EventEmitter, once } = require('node:events');
const { registerLocalAgent } = require('../local-agent.cjs');
const { localProjectLibrary } = require('../local-project-library.cjs');
const { ProjectDirectories } = require('../project-directories.cjs');
const { VersionFolders } = require('../version-folders.cjs');
const { agentVersionOperation } = require('../vcs-command.cjs');

const exec = promisify(execFile);

test('Codex preparation opens the workspace channel and allows retry after a connection failure', async t => {
  const projectId = randomUUID(), runId = randomUUID();
  const workspace = new URL('https://workspace.gamesparker.invalid');
  const window = new EventEmitter(), handlers = new Map();
  let attempts = 0;
  registerLocalAgent({ app: { isPackaged: false, getPath: tmpdir }, window, workspace,
    fromWorkspace: () => true, directoryFor: () => tmpdir(),
    ipcMain: { handle: (name, handler) => handlers.set(name, handler), removeHandler: name => handlers.delete(name) },
    request: async url => {
      assert.equal(url, `${workspace.origin}/api/projects/${projectId}/desktop-agent/${runId}`);
      attempts++;
      return Response.json({ error: 'Workspace unavailable' }, { status: 503 });
    },
  });
  t.after(() => window.emit('closed'));
  const prepare = () => handlers.get('desktop:agent:prepare')({}, projectId, runId, { runner: 'codex', permissionMode: 'default' });
  await assert.rejects(prepare(), { message: 'Workspace unavailable' });
  await assert.rejects(prepare(), { message: 'Workspace unavailable' });
  assert.equal(attempts, 2);
});

async function fixture(t, svn = false) {
  const temporary = await realpath(await mkdtemp(path.join(tmpdir(), 'gs-agent-files-')));
  t.after(() => rm(temporary, { recursive: true, force: true, maxRetries: 4 }));
  const directory = path.join(temporary, 'project');
  await mkdir(directory);
  const repo = path.join(temporary, 'svn');
  if (svn) await exec('svnadmin', ['create', repo]);
  const location = { host: { kind: 'local' }, directory, svnUrl: svn ? pathToFileURL(repo).href : null };
  const projectId = randomUUID();
  const manager = new ProjectDirectories(new VersionFolders(path.join(temporary, 'links.json')), async () => location);
  const choice = await manager.choose(directory);
  const ready = await manager.prepare({ ...location, choiceId: choice.id, initializeGit: !svn });
  location.svnUrl = ready.location.svnUrl;
  await manager.bind(projectId, ready.id);
  const { agentRepository } = await import('../../server/agent-library-operations.ts');
  const call = query => agentRepository(location, query, async (provider, operation) => {
    const { action, value } = agentVersionOperation(provider, operation);
    return manager.vcs(projectId, provider, action, value, directory);
  });
  return { temporary, manager, projectId, directory, location, call };
}

test('Agent Git actions select literal files and preserve unrelated staged changes', async t => {
  const { directory, call } = await fixture(t);
  const git = async (...args) => (await exec('git', args, { cwd: directory })).stdout;
  await git('config', 'user.name', 'Fixture');
  await git('config', 'user.email', 'fixture@example.invalid');
  await git('commit', '--allow-empty', '-m', 'Initial');
  await mkdir(path.join(directory, 'icons'));
  const selected = 'icons/icon[2].md', other = 'icons/icon2.md';
  for (const file of [selected, other]) await writeFile(path.join(directory, file), file);
  const changes = await call({ operation: 'status' });
  assert.deepEqual(changes.changes.map(item => item.path).sort(), [selected, other].sort());
  await assert.rejects(call({ operation: 'stage', paths: ['icons'] }), /具体/);
  await call({ operation: 'stage', paths: [other, selected] });
  await call({ operation: 'unstage', paths: [selected] });
  assert.equal((await git('diff', '--cached', '--name-only')).trim(), other);
  await call({ operation: 'stage', paths: [selected] });
  await call({ operation: 'commit', paths: [selected], message: 'Only selected asset' });
  assert.equal((await git('show', '--format=', '--name-only', 'HEAD')).trim(), selected);
  assert.equal((await git('diff', '--cached', '--name-only')).trim(), other);
  await call({ operation: 'commitStaged', message: 'Commit staged asset' });
  assert.equal((await git('show', '--format=', '--name-only', 'HEAD')).trim(), other);
  assert.throws(() => agentVersionOperation('git', { operation: 'stage', paths: ['.git/config'] }), /具体/);
  assert.throws(() => agentVersionOperation('git', { operation: 'stage', paths: ['../outer.md'] }), /具体/);
});

test('Agent SVN additions and selected commits preserve other changes and literal @ signs',
  { skip: spawnSync('svnadmin', ['--version', '--quiet']).status !== 0 }, async t => {
    const { directory, call } = await fixture(t, true);
    const selected = 'icon@2.md', other = 'other.md';
    for (const file of [selected, other]) await writeFile(path.join(directory, file), file);
    await call({ operation: 'stage', paths: [selected, other] });
    await call({ operation: 'commit', message: 'selected asset', paths: [selected] });
    const status = await call({ operation: 'status' });
    assert.deepEqual(status.changes.map(row => [row.path, row.workingCopy]), [[other, 'added']]);
    await writeFile(path.join(directory, selected), 'updated');
    assert.match((await call({ operation: 'diff', paths: [selected] })).output, /updated/);
    await assert.rejects(call({ operation: 'commitStaged', message: 'invalid for SVN' }), /不支持/);
  });

test('Agent rename and delete validate the latest revision, persist to the project and allow a lost acknowledgement to be replayed', async t => {
  const { temporary, directory, manager, projectId, location } = await fixture(t);
  const { openDesktopDatabase } = await import('../../server/database.ts');
  const { createProject, gallery, saveAsset } = await import('../../server/library.ts');
  const { changeAgentAsset } = await import('../../server/agent-library-operations.ts');
  const { FileObjects, sha256 } = await import('../../server/files.ts');
  const database = await openDesktopDatabase(temporary);
  try {
    const pool = database.pool, files = new FileObjects(path.join(temporary, 'objects')), owner = 'asset-owner';
    const library = localProjectLibrary(manager);
    await createProject(pool, owner, 'Temporary', { id: projectId, location });
    const stage = async (name, content, base) => saveAsset(pool, files, {
      projectId, actor: owner, operationId: randomUUID(), filename: name, folder: 'docs', bytes: Buffer.from(content),
      reuseExactPath: true, base, writeDesktop: (relative, sha256, previous, bytes) =>
        library.writeAgentAsset(projectId, directory, { relative, sha256, previous, data: bytes.toString('base64') }),
    });
    const first = await stage('before.md', 'first'), second = await stage('before.md', 'second', first);
    await stage('taken.md', 'taken');
    const runId = randomUUID();
    const change = (versionId, source, newName) => changeAgentAsset(pool, projectId, owner, runId, versionId, source, newName,
      input => library.changeEntry(projectId, input, directory));
    await assert.rejects(change(first.versionId, 'docs/before.md', 'outdated.md'), /已有变化/);
    await assert.rejects(change(second.versionId, 'docs/before.md', 'taken.md'), /同名/);
    await assert.rejects(change(second.versionId, 'docs/before.md', '../escape.md'), /有效/);
    await change(second.versionId, 'docs/before.md', 'after.md');
    await change(second.versionId, 'docs/before.md', 'after.md');
    await change(second.versionId, 'docs/after.md', 'before.md');
    await change(second.versionId, 'docs/before.md', 'after.md');
    assert.equal(await readFile(path.join(directory, 'docs', 'after.md'), 'utf8'), 'second');
    assert.deepEqual((await gallery(pool, projectId)).assets.map(asset => asset.latest.filename).sort(), ['after.md', 'taken.md']);
    const { changeLibraryEntry } = await import('../../server/library-entries.ts');
    const move = { operationId: randomUUID(), source: 'docs/after.md', target: 'after.md',
      file: { assetId: second.assetId, versionId: second.versionId, sha256: sha256(Buffer.from('second')) } };
    const applyMove = input => changeLibraryEntry(pool, projectId, owner, input, {
      changeDesktop: input => library.changeEntry(projectId, input, directory),
    });
    await assert.rejects(applyMove({ ...move, target: 'missing/after.md' }), /找不到目标文件夹/);
    await assert.rejects(applyMove({ ...move, target: 'different.md' }), /保留原文件名/);
    await applyMove(move);
    await applyMove(move);
    assert.equal(await readFile(path.join(directory, 'after.md'), 'utf8'), 'second');
    assert.equal((await gallery(pool, projectId)).assets.find(asset => asset.id === second.assetId).folder, '');
    await assert.rejects(readFile(path.join(directory, 'docs', 'after.md')), { code: 'ENOENT' });
    await applyMove({ ...move, operationId: randomUUID(), source: 'after.md', target: 'docs/after.md' });
    assert.equal(await readFile(path.join(directory, 'docs', 'after.md'), 'utf8'), 'second');
    const moved = (await gallery(pool, projectId)).assets.find(asset => asset.id === second.assetId);
    assert.equal(moved.folder, 'docs');
    assert.equal(moved.latest.id, second.versionId);
    await change(second.versionId, 'docs/after.md');
    await change(second.versionId, 'docs/after.md');
    assert.deepEqual((await gallery(pool, projectId)).assets.map(asset => asset.latest.filename), ['taken.md']);
    await assert.rejects(readFile(path.join(directory, 'docs', 'after.md')), { code: 'ENOENT' });
  } finally { await database.close(); }
});

test('candidate save receipts follow the local disk write, including conflicts, retries and image/game previews', { timeout: 60_000 }, async t => {
  const { temporary, projectId, directory, manager, location } = await fixture(t);
  const { openDesktopDatabase } = await import('../../server/database.ts');
  const { createProject, saveAsset } = await import('../../server/library.ts');
  const { AgentStage } = await import('../../server/agent-stage.ts');
  const { appendOutputs } = await import('../../server/agent-outputs.ts');
  const { FileObjects, sha256 } = await import('../../server/files.ts');
  const database = await openDesktopDatabase(temporary);
  const runId = randomUUID(), conversation = randomUUID(), actor = 'local-owner', files = new FileObjects(path.join(temporary, 'objects'));
  const modelDir = path.join(temporary, 'agent-runs', runId);
  const png = await require('sharp')({ create: { width: 3, height: 3, channels: 3, background: '#226699' } }).png().toBuffer();
  const stage = await AgentStage.prepare(modelDir, [], files);
  const original = '<html>original</html>', updated = '<html>replacement</html>';
  let base, game, candidate, image;
  try {
    const { pool } = database;
    await createProject(pool, actor, 'Test', { id: projectId, location });
    await pool.query("INSERT INTO conversations(id,project_id,login,runner) VALUES($1,$2,$3,'pi')", [conversation, projectId, actor]);
    await pool.query("INSERT INTO agent_runs(id,conversation_id,runner,state,prompt,references_snapshot) VALUES($1,$2,'pi','succeeded','save','[]')", [runId, conversation]);
    base = await saveAsset(pool, files, { projectId, actor, filename: 'game.html', folder: '', bytes: Buffer.from(original), operationId: randomUUID() });
    await writeFile(path.join(directory, 'game.html'), original);
    game = await stage.writeHtmlGame('game.html', updated, base);
    candidate = await stage.writeResource('notes.md', Buffer.from('generated'), () => '');
    image = await stage.createOutput(async (output, id) => {
      await writeFile(output.candidatePath(), png);
      return { id, kind: 'image', image: { filename: 'icon.png', sha256: sha256(png), bytes: png.length } };
    });
    await appendOutputs(pool, runId, [candidate, game, image]);
  } finally { await database.close(); }

  const workspace = new URL('https://workspace.gamesparker.invalid'), token = randomUUID();
  const server = fork(path.resolve(__dirname, '../../server/index.ts'), [], { stdio: ['ignore','ignore','pipe','ipc'],
    env: { ...process.env, GAMESPARKER_DATA_DIR: temporary, GAMESPARKER_OWNER: undefined, GAMESPARKER_ORIGIN: workspace.origin,
      GAMESPARKER_DESKTOP_WORKSPACE_TOKEN: token, GAMESPARKER_TRIAL_SECRET: undefined } });
  let logs = '';
  server.stderr.on('data', chunk => { logs = (logs + chunk).slice(-1000); });
  const stopped = once(server, 'exit');
  const window = new EventEmitter();
  try {
    const address = await Promise.race([once(server, 'message').then(([value]) => value), stopped.then(() => { throw Error(logs); })]);
    let loseResponse = true;
    const request = async (url, options) => {
      const target = new URL(url);
      const result = await fetch(address + target.pathname + target.search,
        { ...options, headers: { ...options?.headers, 'x-gamesparker-workspace-token': token } });
      if (loseResponse && target.pathname.endsWith('/output-file/save') && result.ok) {
        loseResponse = false;
        await result.text();
        throw new Error('Lost acknowledgement');
      }
      return result;
    };
    const handlers = new Map();
    registerLocalAgent({ app: { isPackaged: false, getPath: () => temporary }, workspace, request, window,
      fromWorkspace: () => true, ipcMain: { handle: (key, fn) => handlers.set(key, fn), removeHandler: key => handlers.delete(key) },
      directoryFor: id => manager.probeLocal(id), writeAsset: localProjectLibrary(manager).writeAgentAsset });
    const save = (kind, output, filename, base) => handlers.get('desktop:agent:saveOutput')({}, projectId, runId, kind, output.id, { folder: '', filename, base });
    const getRun = async () => (await request(workspace.origin + '/api/projects/' + projectId + '/runs/' + runId)).json();
    const legacy = await request(workspace.origin + '/api/projects/' + projectId + '/runs/' + runId + '/output-file/save?output=' + candidate.id,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder: '', filename: 'old-client.md' }) });
    assert.equal(legacy.status, 409);
    assert.equal((await getRun()).outputs.find(row => row.id === candidate.id).file.saved, undefined);
    const notes = path.join(directory, 'notes.md');
    await writeFile(notes, 'independently created');
    assert.equal((await save('file', candidate, 'notes.md')).status, 409);
    assert.equal(await readFile(notes, 'utf8'), 'independently created');
    assert.equal((await getRun()).outputs.find(row => row.id === candidate.id).file.saved, undefined);
    const file = await save('file', candidate, 'saved.md');
    assert(file.ref?.versionId, JSON.stringify(file));
    assert.equal(loseResponse, false);
    assert.equal(await readFile(path.join(directory, 'saved.md'), 'utf8'), 'generated');
    assert.equal((await getRun()).outputs.find(row => row.id === candidate.id).file.saved.versionId, file.ref.versionId);
    await writeFile(path.join(directory, 'saved.md'), 'edited after saving');
    assert.equal((await save('file', candidate, 'saved.md')).status, 409);
    assert.equal(await readFile(path.join(directory, 'saved.md'), 'utf8'), 'edited after saving');
    assert((await save('image', image, 'icon.png')).ref?.assetId);
    assert.deepEqual(await readFile(path.join(directory, 'icon.png')), png);
    const html = path.join(directory, 'game.html');
    await writeFile(html, 'external edit');
    assert.equal((await save('game', game, 'game.html', base)).status, 409);
    assert.equal(await readFile(html, 'utf8'), 'external edit');
    assert.equal((await getRun()).outputs.find(row => row.id === game.id).game.saved, undefined);
    await writeFile(html, original);
    assert.equal((await save('game', game, 'game.html', base)).ref?.assetId, base.assetId);
    assert.equal(await readFile(html, 'utf8'), updated);
  } finally {
    window.emit('closed');
    if (server.connected) server.disconnect();
    const shutdown = setTimeout(() => server.kill('SIGKILL'), 2500);
    try { await stopped; } finally { clearTimeout(shutdown); }
  }
});
