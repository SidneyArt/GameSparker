import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtempDisposable, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';
import type { InjectOptions } from 'fastify';
import ssh2 from 'ssh2';
import { readTemplateFiles } from '../desktop/project-templates.cjs';
import type { Gallery, Project } from '../shared/contracts.ts';
import { createCompetitionApp } from '../server/competition.ts';
import type { StudioProject } from '../server/studio-projects.ts';

const execute = promisify(execFile);
const available = process.platform !== 'win32' && ['svn', 'svnadmin', 'svnlook', 'ssh', 'ssh-keygen', 'python3']
  .every(name => !spawnSync(name, ['--version'], { windowsHide: true }).error);
const bootstrapWorker = 'import sys,base64;exec(base64.b64decode(sys.stdin.buffer.readline()))';

test('Studio binds and operates a real SVN working copy over SSH', { skip: !available }, async () => {
  await using fixture = await mkdtempDisposable(join(tmpdir(), 'studio-svn-test-'));
  const repository = join(fixture.path, 'repository');
  const checkout = join(fixture.path, 'workspace');
  const secondCopy = join(fixture.path, 'other-copy');
  const seed = join(fixture.path, 'seed');
  const name = '图集@2x.md';
  const repositoryUrl = pathToFileURL(repository).href;
  const trunkUrl = repositoryUrl + '/trunk%23season';
  const original = 'original note\n';
  const unrelated = 'unrelated original\n';
  const changed = 'selected web change\n';
  const command = (file: string, args: string[], cwd = fixture.path) =>
    execute(file, args, { cwd, windowsHide: true, env: { ...process.env, LC_ALL: 'C.UTF-8' } }).then(result => result.stdout);
  const svn = (...args: string[]) => command('svn', args);
  await mkdir(seed);
  await mkdir(checkout);
  await writeFile(join(seed, name), original);
  await writeFile(join(seed, 'Unrelated.md'), unrelated);
  await command('svnadmin', ['create', repository]);
  await svn('import', seed, trunkUrl, '-m', 'Seed fixture');
  await svn('mkdir', repositoryUrl + '/branches', '-m', 'Create fixture branches');

  const privateHostKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1', privateKeyEncoding: { format: 'pem', type: 'sec1' },
    publicKeyEncoding: { format: 'pem', type: 'spki' } }).privateKey;
  const hostKey = ssh2.utils.parseKey(privateHostKey);
  assert(!(hostKey instanceof Error) && !Array.isArray(hostKey));
  let visitorKey: Buffer | undefined;
  const peers = new Set<ssh2.Connection>();
  const server = new ssh2.Server({ hostKeys: [privateHostKey] }, client => {
    peers.add(client);
    client.on('error', () => {});
    client.once('close', () => peers.delete(client));
    client.on('authentication', auth => {
      if (auth.method === 'publickey' && auth.username === 'fixture' && visitorKey?.equals(auth.key.data)) auth.accept();
      else auth.reject(['publickey']);
    });
    client.on('ready', () => client.on('session', accept => accept().on('exec', (open, reject, info) => {
      if (info.command !== 'python3 -c "' + bootstrapWorker + '"') { reject(); return; }
      const channel = open();
      const worker = spawn('python3', ['-c', bootstrapWorker], {
        cwd: fixture.path, windowsHide: true, env: { ...process.env, LC_ALL: 'C' },
      });
      worker.stdin.on('error', () => {});
      channel.pipe(worker.stdin);
      worker.stdout.pipe(channel, { end: false });
      worker.stderr.pipe(channel.stderr, { end: false });
      worker.once('close', code => { channel.exit(code ?? 1); channel.end(); });
      channel.once('close', () => { if (worker.exitCode === null) worker.kill(); });
    })));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address === 'object');
  const destination = `ssh://fixture@127.0.0.1:${address.port}`;
  try {
    const app = await createCompetitionApp({ dist: false, studio: { trustedEndpoints: [`ssh://127.0.0.1:${address.port}/`] } });
    try {
      const origin = 'http://127.0.0.1';
      const headers = { host: '127.0.0.1', origin, 'sec-fetch-site': 'same-origin' };
      const bootstrap = () => app.inject({ url: '/api/bootstrap', headers });
      const cookie = (response: Awaited<ReturnType<typeof bootstrap>>) => String(response.headers['set-cookie']).split(';')[0];
      const owner = cookie(await bootstrap());
      const request = (url: string, method: InjectOptions['method'] = 'GET', payload?: object, session = owner) =>
        app.inject({ url, method, payload, headers: { ...headers, cookie: session } });
      visitorKey = Buffer.from((await request('/api/hosts/ssh-key')).json<{ publicKey: string }>().publicKey.split(' ')[1], 'base64');
      const registered = await request('/api/hosts/ssh', 'PUT', {
        destination, name: 'SVN fixture', hostKey: hostKey.type + ' ' + hostKey.getPublicSSH().toString('base64'),
      });
      assert.equal(registered.statusCode, 200, registered.payload);
      const id = randomUUID();
      const base = '/api/projects/' + id;
      const project = await request('/api/projects', 'POST', { id, name: 'SVN fixture' });
      assert.equal(project.statusCode, 201, project.payload);
      const binding = { host: { kind: 'ssh', destination }, directory: checkout, svnUrl: trunkUrl, name: 'Renamed SVN fixture' };
      const bound = await request(base + '/directory/ssh', 'PUT', binding);
      assert.equal(bound.statusCode, 200, bound.payload);
      assert.equal(bound.json<Project>().location?.directory, checkout);
      assert.equal(bound.json<Project>().name, binding.name);
      const retry = await request(base + '/directory/ssh', 'PUT', binding);
      assert.equal(retry.statusCode, 200, retry.payload);
      assert.equal(retry.json<Project>().name, binding.name);
      assert.equal(await readFile(join(checkout, name), 'utf8'), original);
      const gallery = () => request(base + '/gallery').then(response => response.json<Gallery>());
      assert((await gallery()).assets.some(asset => asset.latest.filename === name));

      async function vcs(action: string, value?: string) {
        const reply = await request(base + '/directory/vcs', 'POST', { provider: 'svn', action, value });
        assert.equal(reply.statusCode, 200, action + ': ' + reply.payload);
        return reply.json<{ output: string }>().output;
      }
      await writeFile(join(checkout, name), changed);
      await writeFile(join(checkout, 'Unrelated.md'), 'unrelated local draft\n');
      assert.match(await vcs('fileStatusChanges'), /path="图集@2x\.md"/);
      assert.match(await vcs('diff', name), /\+selected web change/);
      await vcs('commitSelected', JSON.stringify({ message: 'Commit selected notes', files: [name] }));
      const revision = (await command('svnlook', ['youngest', repository])).trim();
      const contents = (filename: string) => svn('cat', trunkUrl + '/' + encodeURIComponent(filename) + '@');
      assert.equal(await contents(name), changed);
      assert.equal(await contents('Unrelated.md'), unrelated);
      assert.match(await vcs('fileStatusChanges'), /path="Unrelated\.md"/);
      assert.match(await vcs('revisions'), /Commit selected notes/);
      assert.equal((await vcs('repositoryPath')).trim(), '^/trunk%23season');
      assert.match(await vcs('revisionFiles', revision), /\/trunk#season\/图集@2x\.md/);
      assert.match(await vcs('revisionDiff', JSON.stringify({ revision, path: 'trunk#season/' + name })), /\+selected web change/);
      await vcs('discard', 'Unrelated.md');
      assert.equal(await readFile(join(checkout, 'Unrelated.md'), 'utf8'), unrelated);

      await svn('checkout', trunkUrl + '@', secondCopy);
      await writeFile(join(secondCopy, 'Unrelated.md'), 'new remote revision\n');
      await command('svn', ['commit', '-m', 'Remote edit'], secondCopy);
      await vcs('update');
      assert.equal(await readFile(join(checkout, 'Unrelated.md'), 'utf8'), 'new remote revision\n');
      const refreshed = (await gallery()).assets.find(asset => asset.latest.filename === 'Unrelated.md');
      assert(refreshed);
      assert.equal((await request(refreshed.latest.fileUrl)).payload, 'new remote revision\n');
      await vcs('branch', 'season-preview');
      assert.equal(await svn('cat', repositoryUrl + '/branches/season-preview/Unrelated.md'), 'new remote revision\n');
      const visitor = cookie(await bootstrap());
      assert.equal((await request(base + '/directory/vcs', 'POST', { provider: 'svn', action: 'fileStatusChanges' }, visitor)).statusCode, 404);

      const templatesRoot = join(fixture.path, 'templates');
      await mkdir(templatesRoot);
      for (const [templateId, title] of [['pixel-farm', '像素农场'], ['realistic-interior', '窗畔晨昏'], ['cartoon-match', '糖果三消']] as const) {
        const input = { id: randomUUID(), name: title + ' 工作副本', templateId, initializeGit: true,
          location: { host: { kind: 'ssh', destination }, directory: templatesRoot, svnUrl: null } };
        const created = await request('/api/projects', 'POST', input);
        assert.equal(created.statusCode, 201, created.payload);
        const copy = created.json<StudioProject>();
        assert(copy.location && copy.entry);
        assert.equal(copy.templateId, templateId);
        assert.equal(copy.templateDefault, false);
        assert.equal(copy.location.directory, join(templatesRoot, input.name));
        assert.equal(copy.location.svnUrl, null);
        assert.equal((await command('git', ['rev-parse', '--is-inside-work-tree'], copy.location.directory)).trim(), 'true');
        const directory = copy.location.directory;
        const sourceFiles = await readTemplateFiles(templateId);
        await Promise.all(sourceFiles.map(async file => assert.deepEqual(await readFile(join(directory, file.relative)), file.bytes, file.relative)));
        const projectApi = '/api/projects/' + copy.id;
        const assets = (await request(projectApi + '/gallery')).json<Gallery>().assets;
        const entry = assets.find(asset => asset.id === copy.entry?.assetId);
        assert.equal(entry?.latest.id, copy.entry.versionId);
        const preview = await request(projectApi + '/assets/' + copy.entry.assetId + '/versions/' + copy.entry.versionId + '/html-preview');
        assert.equal(preview.statusCode, 200, preview.payload);
        assert.match(preview.payload, new RegExp(title));
        if (templateId === 'pixel-farm') {
          const board = assets.find(asset => asset.latest.filename === '像素农场素材工作板.canvas');
          assert(board);
          const { nodes } = JSON.parse(await readFile(join(directory, board.latest.filename), 'utf8'));
          assert.equal(nodes.length, 4);
          assert(nodes.every((node: { assetId: string; versionId: string }) => assets.some(asset =>
            asset.id === node.assetId && asset.latest.id === node.versionId)));
        }
        const design = join(directory, '游戏设计.md');
        await writeFile(design, '# Edited after creation\n');
        const repeated = await request('/api/projects', 'POST', input);
        assert.equal(repeated.statusCode, 201, repeated.payload);
        assert.deepEqual(repeated.json<StudioProject>().entry, copy.entry);
        assert.equal(await readFile(design, 'utf8'), '# Edited after creation\n');
        assert.equal((await request('/api/projects', 'POST', { ...input, initializeGit: false })).statusCode, 409);
      }
    } finally { await app.close(); }
  } finally {
    for (const client of peers) client.end();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
