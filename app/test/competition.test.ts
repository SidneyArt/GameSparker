import assert from 'node:assert/strict';
import { mkdir, mkdtempDisposable, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { brotliCompressSync, brotliDecompressSync, gzipSync, gunzipSync } from 'node:zlib';
import sharp from 'sharp';
import { readTemplateFiles, templateIds } from '../desktop/project-templates.cjs';
import type { Gallery, Project, Reference } from '../shared/contracts.ts';
import { parseWhiteboard } from '../shared/whiteboard.ts';
import { createCompetitionApp } from '../server/competition.ts';
import { sha256 } from '../server/files.ts';
import { layoutKey, readLayout } from '../web/workspace-layout.ts';

test('the anonymous competition workspace exposes exactly three immutable playable template projects', async context => {
  const dist = await mkdtempDisposable(join(tmpdir(), 'gamesparker-competition-dist-'));
  context.after(() => dist.remove());
  await mkdir(join(dist.path, '.git'));
  await writeFile(join(dist.path, '.git', 'config'), 'not a public file');
  await mkdir(join(dist.path, 'assets'));
  const script = Buffer.from('console.log("studio");\n'.repeat(128));
  const scriptPath = 'assets/test-abc123XY.js';
  await Promise.all([
    writeFile(join(dist.path, 'index.html'), '<!doctype html>'),
    writeFile(join(dist.path, scriptPath), script),
    writeFile(join(dist.path, scriptPath + '.br'), brotliCompressSync(script)),
    writeFile(join(dist.path, scriptPath + '.gz'), gzipSync(script)),
  ]);
  const app = await createCompetitionApp({ dist: dist.path });
  context.after(() => app.close());

  for (const [encoding, decode] of [
    ['br', brotliDecompressSync], ['gzip', gunzipSync], ['identity', (bytes: Buffer) => bytes],
  ] as const) {
    const resource = await app.inject({ url: '/' + scriptPath, headers: { 'accept-encoding': encoding } });
    assert.equal(resource.statusCode, 200);
    assert.equal(resource.headers['content-encoding'], encoding === 'identity' ? undefined : encoding);
    assert.match(String(resource.headers.vary), /accept-encoding/i);
    assert.equal(resource.headers['cache-control'], 'public, max-age=31536000, immutable');
    assert.deepEqual(decode(resource.rawPayload), script);
  }
  assert.equal((await app.inject('/' + scriptPath + '.br')).statusCode, 404);
  assert.equal((await app.inject('/')).headers['cache-control'], 'public, max-age=0');

  const response = await app.inject('/api/bootstrap');
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['set-cookie'], undefined);
  assert.match(String(response.headers['content-security-policy']), /frame-ancestors 'self' https:\/\/modelscope\.cn https:\/\/\*\.modelscope\.cn/);
  const bootstrap = response.json<{ competition: boolean; canCreate: boolean; projects: (Project & { templateId: string; entry: Reference })[] }>();
  assert.equal(bootstrap.competition, true);
  assert.equal(bootstrap.canCreate, false);
  assert.deepEqual(bootstrap.projects.map(project => project.templateId), templateIds);
  assert.equal(new Set(bootstrap.projects.map(project => project.id)).size, templateIds.length);
  assert.deepEqual((await app.inject({ url: '/api/bootstrap', headers: { cookie: 'gs_trial=ignored' } })).json(), bootstrap);

  const replica = await createCompetitionApp({ dist: false });
  context.after(() => replica.close());
  const replicaProjects = (await replica.inject('/api/bootstrap')).json<typeof bootstrap>().projects;
  assert.deepEqual(replicaProjects.map(({ id, entry }) => ({ id, entry })), bootstrap.projects.map(({ id, entry }) => ({ id, entry })));
  const describeAssets = (rows: Gallery['assets']) => rows.map(({ id, latest }) =>
    [id, latest.id, latest.fileUrl, latest.sha256]).sort((left, right) => left[0].localeCompare(right[0]));

  for (const { id, name, role, location, templateId, entry, iconRevision } of bootstrap.projects) {
    assert.equal(role, 'reviewer');
    assert.equal(location, undefined);
    const base = '/api/projects/' + id;
    assert.deepEqual((await app.inject(base + '/connection')).json(), { source: 'service', state: 'connected' });
    const icon = await app.inject(base + '/preview?v=' + iconRevision);
    assert.equal(icon.headers['content-type'], 'image/webp');
    assert.equal(iconRevision, sha256(icon.rawPayload));
    const { width, height } = await sharp(icon.rawPayload).metadata();
    assert.equal(Math.max(width, height), 128);
    assert(width > height);
    const railIcon = await app.inject(base + '/preview?v=' + iconRevision + '&rail=1');
    assert.equal(railIcon.statusCode, 200);
    const railSize = await sharp(railIcon.rawPayload).metadata();
    assert.equal(railSize.width, 128);
    assert.equal(railSize.height, 128);

    const catalog = await app.inject(base + '/gallery');
    assert.equal(catalog.statusCode, 200);
    const { assets } = catalog.json<Gallery>();
    const replicaAssets = (await replica.inject(base + '/gallery')).json<Gallery>().assets;
    assert.deepEqual(describeAssets(replicaAssets), describeAssets(assets));
    const originals = await readTemplateFiles(templateId);
    const galleryPaths = new Set(assets.map(({ folder, latest }) => folder ? folder + '/' + latest.filename : latest.filename));
    assert(originals.every(({ relative }) => galleryPaths.has(relative)), name + ' preserves all template assets');
    const html = originals.find(({ relative }) => relative === 'index.html');
    assert(html);
    const gamePath = base + '/assets/' + entry.assetId + '/versions/' + entry.versionId;
    const playable = await app.inject(gamePath + '/html-preview');
    assert.equal(playable.statusCode, 200);
    assert.deepEqual(playable.rawPayload, html.bytes);
    const onReplica = await replica.inject(gamePath + '/html-preview');
    assert.equal(onReplica.statusCode, 200);
    assert.deepEqual(onReplica.rawPayload, playable.rawPayload);
    assert.match(String(playable.headers['content-security-policy']), /^sandbox allow-scripts;.*connect-src 'none';.*frame-ancestors 'self' https:\/\/modelscope\.cn/);
    const original = await app.inject({ method: 'HEAD', url: gamePath + '/file' });
    assert.equal(original.headers['content-disposition'], "attachment; filename*=UTF-8''index.html");
    assert.equal(Number(original.headers['content-length']), html.bytes.length);
    const audio = assets.find(asset => asset.latest.mime === 'audio/mpeg');
    assert(audio);
    const range = await app.inject({ url: audio.latest.fileUrl, headers: { range: 'bytes=0-9' } });
    assert.equal(range.statusCode, 206);
    assert.equal(range.rawPayload.length, 10);
    assert.equal(range.headers['content-range'], 'bytes 0-9/' + audio.latest.bytes);

    if (templateId === 'pixel-farm') {
      const board = assets.find(asset => asset.latest.filename === '像素农场素材工作板.canvas');
      assert(board);
      const document = parseWhiteboard((await app.inject(board.latest.fileUrl)).payload);
      assert.equal(document.nodes.length, 4);
      assert.equal(document.edges.length, 3);
      assert(document.nodes.every(node => node.type === 'file' && assets.some(asset =>
        asset.id === node.assetId && asset.latest.id === node.versionId)));
    }
    const update = await app.inject({ method: 'POST', url: base + '/assets', payload: { demo: 'unchanged' } });
    assert.equal(update.statusCode, 405);
    assert.deepEqual((await app.inject(base + '/conversations')).json(), []);
    assert.equal((await app.inject({ method: 'POST', url: base + '/conversations', payload: { runner: 'pi' } })).statusCode, 405);
    assert.equal((await app.inject({ method: 'POST', url: base + '/directory/vcs', payload: { provider: 'git', action: 'init' } })).statusCode, 405);
    assert.equal((await app.inject(base + '/gallery')).payload, catalog.payload);
  }

  assert.equal((await app.inject('/api/agent-settings/providers')).statusCode, 404);
  const localCapabilities = await app.inject('/api/hosts/local/capabilities');
  assert.equal(localCapabilities.statusCode, 200);
  assert.deepEqual(localCapabilities.json(), (await app.inject('/api/capabilities')).json());
  assert.equal((await app.inject('/server/competition.ts')).statusCode, 404);
  const hidden = await app.inject('/.git/config');
  assert.equal(hidden.statusCode, 404);
  assert.doesNotMatch(hidden.payload, /not a public file/);
  const [first, second] = bootstrap.projects;
  assert.equal((await app.inject('/api/projects/' + second.id + '/assets/' + first.entry.assetId + '/versions/' +
    first.entry.versionId + '/file')).statusCode, 404);
});

test('Studio starts with the desktop tabs and restores layout only for the same template install', () => {
  const project = '3625c442-0660-5e1c-9ed9-2d97b574d4b7';
  const browser = 'ce35d444-c3ac-4f56-a794-9a0e2c620e33';
  const stored = JSON.stringify({ revision: 'current', left: { ids: ['agent'] }, right: { ids: ['assets', 'versions', browser], active: browser },
    browsers: [{ id: browser }], focus: 'right', width: 460 });
  const storage = { getItem(key: string) { return key === layoutKey(project) ? stored : null; } };
  const defaults = readLayout(project, storage, 'replacement');
  assert.deepEqual(defaults.left.ids, ['agent']);
  assert.deepEqual(defaults.right.ids, ['assets', 'versions']);
  assert.deepEqual(defaults.browsers, []);
  const current = readLayout(project, storage, 'current');
  assert.equal(current.width, 460);
  assert.equal(current.right.active, browser);
});
