import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempDisposable } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { createCompetitionApp } from '../server/competition.ts';

test('the Studio gateway can create and save, and a new instance restores the project, image and browser session', async () => {
  await using root = await mkdtempDisposable(join(tmpdir(), 'studio-checkpoint-test-'));
  const origin = 'https://studio.example.invalid';
  const checkpointDir = join(root.path, 'persistent');
  const start = (directory: string) => createCompetitionApp({ dist: false,
    studio: { origin, checkpointDir, dataDir: join(root.path, directory) } });
  const host = { host: 'container.example.invalid', 'sec-fetch-site': 'same-origin' };
  const projectId = randomUUID();
  const path = '/api/projects/' + projectId + '/assets';
  const image = await sharp({ create: { width: 8, height: 8, channels: 4, background: '#abc7ff' } }).png().toBuffer();
  const first = await start('first');
  let cookie: string;
  let file: string;
  try {
    const bootstrap = await first.inject({ url: '/api/bootstrap', headers: host });
    const workspace = bootstrap.json();
    assert.equal(workspace.canCreate, true);
    cookie = String(bootstrap.headers['set-cookie']).split(';')[0];
    assert.match(cookie, /^__Host-gs-studio-session=/);
    const headers = { ...host, origin, cookie };
    const template = workspace.projects.find((project: { templateId?: string }) => project.templateId === 'pixel-farm');
    assert(template);
    const preview = '/api/projects/' + template.id + '/preview';
    const rail = await first.inject({ url: preview + '?rail=1', headers });
    assert.equal(rail.statusCode, 200);
    assert.equal((await sharp(rail.rawPayload).metadata()).height, 128);
    const custom = await first.inject({ method: 'PUT', url: preview,
      headers: { ...headers, 'content-type': 'application/octet-stream' }, payload: image });
    assert.equal(custom.statusCode, 200, custom.payload);
    const customRail = await first.inject({ url: preview + '?rail=1', headers });
    const customPreview = await first.inject({ url: preview, headers });
    assert.equal(customRail.statusCode, 200);
    assert.deepEqual(customRail.rawPayload, customPreview.rawPayload);
    const create = await first.inject({ method: 'POST', url: '/api/projects',
      headers, payload: { id: projectId, name: 'Checkpoint verification' } });
    assert.equal(create.statusCode, 201, create.payload);
    const save = await first.inject({ method: 'POST', url: path + '?filename=checkpoint.png&operationId=' + randomUUID(),
      headers: { ...headers, 'content-type': 'image/png' }, payload: image });
    assert.equal(save.statusCode, 201, save.payload);
    const saved = save.json();
    file = path + '/' + saved.assetId + '/versions/' + saved.versionId + '/file';
    const denied = await first.inject({ method: 'POST', url: '/api/projects',
      headers: { ...headers, origin: 'https://other.example.invalid', 'sec-fetch-site': 'cross-site' },
      payload: { id: randomUUID(), name: 'Cross origin' } });
    assert.equal(denied.statusCode, 403);
  } finally { await first.close(); }

  const restarted = await start('second');
  try {
    const headers = { ...host, cookie };
    const bootstrap = await restarted.inject({ url: '/api/bootstrap', headers });
    assert.equal(bootstrap.json().canCreate, true);
    assert.equal(bootstrap.headers['set-cookie'], undefined);
    assert(bootstrap.json().projects.some((project: { id: string }) => project.id === projectId));
    const saved = await restarted.inject({ url: file, headers });
    assert.equal(saved.statusCode, 200, saved.payload);
    assert.deepEqual(saved.rawPayload, image);
  } finally { await restarted.close(); }
});
