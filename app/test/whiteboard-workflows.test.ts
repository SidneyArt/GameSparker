import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { AgentSettings } from '../server/agent-settings.ts';
import { readConfig } from '../server/config.ts';
import { boardJobs } from '../server/whiteboard-jobs.ts';
import { inspectMedia } from '../server/media.ts';
import { generateMedia } from '../server/media-generation.ts';
import { parseWhiteboard, type WhiteboardDocument } from '../shared/whiteboard.ts';
import { inspectBoardPixelArt, removeBoardBackground, spriteCells } from '../web/whiteboard-image-ops.ts';
import { WhiteboardSession } from '../web/whiteboard-session.ts';
import { boardNeighbors, boardSpace } from '../web/whiteboard-workflow-layout.ts';
import type { MediaJob } from '../shared/media-services.ts';

test('sprite grid covers uneven source dimensions exactly in reading order', () => {
  const cells = spriteCells(17, 11, 4, 3);
  const visits = new Uint8Array(17 * 11);
  cells.forEach(({ x, y, width, height }) => {
    for (let row = y; row < y + height; row++) for (let column = x; column < x + width; column++) visits[row * 17 + column]++;
  });
  assert.equal(cells.length, 12);
  assert.deepEqual(cells[4], { x: 0, y: 3, width: 4, height: 4 });
  assert.ok(visits.every(value => value === 1));
  assert.throws(() => spriteCells(3, 8, 4, 2));
});

test('edge cutout preserves inset colors and inspection detects partial alpha and isolate pixels', () => {
  const source = { width: 9, height: 9, data: new Uint8ClampedArray(9 * 9 * 4).fill(255) };
  for (let row = 2; row <= 6; row++) for (let column = 2; column <= 6; column++) {
    if (row === 2 || row === 6 || column === 2 || column === 6) source.data.set([34, 57, 83, 255], (row * 9 + column) * 4);
  }
  source.data.set([34, 57, 83, 190], (4 * 9 + 4) * 4);
  const result = removeBoardBackground(source, 24);
  assert.equal(result.data[3], 0);
  assert.equal(result.data[(3 * 9 + 3) * 4 + 3], 255);
  const report = inspectBoardPixelArt(result);
  assert.equal(report.partialAlpha, 1);
  assert.equal(report.outline, 100);
  assert.equal(report.baseline, 6);
  assert.equal(source.data[3], 255);
  const single = { width: 7, height: 7, data: new Uint8ClampedArray(7 * 7 * 4) };
  single.data.set([255, 255, 255, 255], 24 * 4);
  assert.equal(inspectBoardPixelArt(single).isolated, 1);
});

test('generation nodes reopen with the active job and undo does not restore a completed job', async t => {
  const board: WhiteboardDocument = { nodes: [{ id: 'source', type: 'generation', tool: 'video', x: 0, y: 0, width: 320, height: 230,
    prompt: 'Camera dolly', videoMode: 'frames', seconds: 5, ratio: '16:9' }], edges: [] };
  t.mock.method(globalThis, 'fetch', async () => Response.json(board));
  const session = new WhiteboardSession(randomUUID());
  await session.load({ id: 'v1', ordinal: 1, fileUrl: '/board' });
  session.save = async () => 'v2';
  const id = randomUUID();
  session.setGenerationJob('source', id);
  const submitted = parseWhiteboard(JSON.stringify(session.getSnapshot().board));
  assert.equal(submitted.nodes[0].type === 'generation' && submitted.nodes[0].jobId, id);
  assert.throws(() => parseWhiteboard(JSON.stringify({ ...submitted, nodes: [{ ...submitted.nodes[0], videoMode: 'bad' }] })));
  session.setGenerationJob('source', undefined, id);
  const current = session.getSnapshot().board!;
  session.change({ ...current, nodes: [...current.nodes, { id: 'result', type: 'text', text: 'Ready', x: 200, y: 0, width: 150, height: 60 }] });
  session.undo();
  assert.equal(session.getSnapshot().board?.nodes.length, 1);
  const restored = session.getSnapshot().board?.nodes[0];
  assert.ok(restored?.type === 'generation');
  assert.equal(restored.jobId, undefined);
  await session.flush();
});

test('workflow results are placed outside their source group and skip conflicting cards', () => {
  const board = parseWhiteboard(JSON.stringify({ nodes: [
    { id: 'g', type: 'group', x: 0, y: 0, width: 500, height: 450 },
    { id: 's', type: 'file', x: 30, y: 50, width: 100, height: 100, file: 'source.png' },
    { id: 'o', type: 'file', x: 574, y: 0, width: 150, height: 110, file: 'other.png' },
  ], edges: [] }));
  const next = boardNeighbors(board.nodes, ['s'], { x: 0, y: 0 });
  assert.deepEqual(next, { x: 572, y: 50 });
  assert.deepEqual(boardSpace(board.nodes, next, 180, 100), { x: 572, y: 132 });
});

test('project GIF validation preserves frame dimensions independently of still image editing', async () => {
  const gif = Buffer.from('R0lGODlhAQABAIABAAAAAP///yH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==', 'base64');
  const image = await inspectMedia(gif, 'animation.gif');
  assert.equal(image.mime, 'image/gif');
  assert.equal(image.width, 1);
  assert.equal(image.height, 1);
  await assert.rejects(inspectMedia(Buffer.from('GIF89a'), 'bad.gif'));
});

test('board jobs dispatch ordered references and support idempotent reads and file download', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'gamesparker-board-job-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const config = readConfig({ DATABASE_URL: 'postgresql://localhost/test', GAMESPARKER_DATA_DIR: directory });
  const media = await sharp({ create: { width: 12, height: 12, channels: 4, background: '#22af92' } }).png().toBuffer();
  const received: Record<string, unknown>[] = [];
  const server = createServer(async (request, response) => {
    const body: Buffer[] = [];
    for await (const chunk of request) body.push(chunk);
    received.push(JSON.parse(Buffer.concat(body).toString()));
    response.writeHead(200, { 'Content-Type': 'image/png' }).end(media);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const settings = new AgentSettings(config);
  const provider = 'custom-' + randomUUID() as `custom-${string}`;
  await settings.changeGenerator(provider, { name: 'Fixture', url: `http://127.0.0.1:${address.port}/generate`,
    models: { image: 'fixture-image' }, enabled: true, voice: '' });
  const id = randomUUID(), input = { id, use: 'image', provider, ratio: '4:3', style: 'sprite-sheet', prompt: 'Draw the next frame',
    references: [{ mime: 'image/png', data: media.toString('base64') }] };
  assert.equal((await boardJobs(config, settings, 'POST', '/board-jobs', input) as MediaJob).state, 'running');
  await boardJobs(config, settings, 'POST', '/board-jobs', input);
  let job: MediaJob | undefined;
  for (let i = 0; i < 80; i++) {
    job = await boardJobs(config, settings, 'GET', `/board-jobs/${id}`) as MediaJob;
    if (job.state !== 'running') break;
    await delay(25);
  }
  assert.equal(job?.state, 'done', job?.message);
  assert.equal(received.length, 1);
  assert.equal(received[0].aspectRatio, input.ratio);
  assert.deepEqual(received[0].references, input.references);
  const chunk = await boardJobs(config, settings, 'GET', `/board-jobs/${id}/0`) as { data: string };
  assert.deepEqual(Buffer.from(chunk.data, 'base64'), media);
  await assert.rejects(boardJobs(config, settings, 'POST', '/board-jobs', { ...input, id: randomUUID(), use: 'speech' }), { statusCode: 400 });
});

test('3D animation sends the original GLB to rigging and preserves selected action order', async () => {
  const original = Buffer.from('glTF-board-fixture').toString('base64');
  const visited: string[] = [];
  const request: typeof fetch = async (source, init) => {
    const path = new URL(String(source)).pathname;
    visited.push(path);
    if (path.endsWith('/rigging')) {
      const body = JSON.parse(String(init?.body));
      assert.equal(body.model_url, 'data:application/octet-stream;base64,' + original);
      assert.equal(body.animation_type, 'quadruped');
      return Response.json({ result: 'rig-id' });
    }
    if (path.endsWith('/rig-id')) return Response.json({ status: 'SUCCEEDED' });
    if (path.endsWith('/animations')) {
      assert.deepEqual(JSON.parse(String(init?.body)), { rig_task_id: 'rig-id', action_ids: [87, 3] });
      return Response.json({ result: 'animation-id' });
    }
    return Response.json({ status: 'SUCCEEDED', result: { animation_glb_url: 'https://assets.example.test/animated.glb' } });
  };
  const result = await generateMedia({ id: 'meshy', url: 'https://api.meshy.ai/openapi/v2', key: 'fixture', model: 'latest', voice: '' }, 'model3d', '', {
    signal: AbortSignal.timeout(1000), pollMs: 1, fetch: request,
    board: { id: randomUUID(), use: 'animate3d', provider: 'meshy', prompt: '', actions: [87, 3], rig: 'quadruped',
      references: [{ mime: 'model/gltf-binary', data: original }] },
  });
  assert.deepEqual(result, { url: 'https://assets.example.test/animated.glb' });
  assert.deepEqual(visited, ['/openapi/v1/rigging', '/openapi/v1/rigging/rig-id', '/openapi/v1/animations', '/openapi/v1/animations/animation-id']);
});
