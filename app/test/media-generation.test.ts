import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateMedia } from '../server/media-generation.ts';
import { AgentSettings } from '../server/agent-settings.ts';
import { readConfig } from '../server/config.ts';
import { StudioNetwork } from '../server/studio-network.ts';
import { mediaPresets } from '../shared/media-services.ts';
import type { MediaProvider, MediaUse } from '../shared/media-services.ts';

const asset = 'https://cdn.example.test/file';
test('custom media posts to the configured endpoint and validates the binary result', async () => {
  const id = 'custom-6de574e2-0382-4004-818f-6a421ca687bb';
  const mime = 'image/png';
  const png = Buffer.from([137, 80, 78, 71]);
  const result = await run(id, 'image', 'local-image', [['', new Response(png, { headers: { 'Content-Type': mime } }), 'POST', init => {
    assert.deepEqual(JSON.parse(String(init.body)), { use: 'image', model: 'local-image', prompt: 'example' });
    assert.equal(init.redirect, 'error');
  }]]);
  assert.deepEqual(result, { data: png, mime });
  await assert.rejects(run(id, 'image', 'local-image', [['', Response.json({ unexpected: true }), 'POST']]), /文件类型/);
});

test('custom media can wait on the configured endpoint and read a chunked artifact', async () => {
  const server = createServer((_request, reply) => {
    setTimeout(() => {
      reply.setHeader('Content-Type', 'video/mp4');
      reply.write(Buffer.from([1, 2]));
      reply.end(Buffer.from([3, 4]));
    }, 25);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const url = 'http://127.0.0.1:' + address.port + '/generate';
  const anonymous = new StudioNetwork();
  const trusted = new StudioNetwork([url]);
  try {
    const render = (endpoint: string) => generateMedia({ id: 'custom-6de574e2-0382-4004-818f-6a421ca687bb',
      url: endpoint, key: '', model: 'local-video', voice: '' }, 'video', 'example', { signal: AbortSignal.timeout(1500) });
    await assert.rejects(anonymous.run(() => render(url)), /公网地址/);
    await assert.rejects(trusted.run(() => render(new URL('/different-service', url).href)), /公网地址/);
    const result = await trusted.run(() => render(url));
    assert.deepEqual(result, { data: Buffer.from([1, 2, 3, 4]), mime: 'video/mp4' });
  } finally {
    await Promise.all([anonymous.close(), trusted.close()]);
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

type Step = [path: string, payload: unknown, method: string, check?: (init: RequestInit) => void];
async function run(id: MediaProvider, use: MediaUse, model: string, steps: Step[]) {
  const connection = { id, model, voice: 'speaker', url: 'https://provider.test/api', key: 'test-only' };
  const result = await generateMedia(connection, use, 'example', { pollMs: 0, signal: AbortSignal.timeout(1000),
    fetch: async (url, init) => {
      const step = steps.shift();
      assert.ok(step, 'unexpected request');
      assert.equal(url, connection.url + step[0]); assert.equal(init?.method, step[2]);
      const headers = new Headers(init.headers);
      assert.equal(id === 'elevenlabs' ? headers.get('xi-api-key') : id === 'doubao' ? headers.get('X-Api-Key') : headers.get('Authorization'),
        id === 'elevenlabs' || id === 'doubao' ? 'test-only' : 'Bearer test-only');
      step[3]?.(init);
      return step[1] instanceof Response ? step[1] : Response.json(step[1]);
    } });
  assert.equal(steps.length, 0);
  return result;
}

for (const id of ['byteplus', 'ark', 'minimaxCN', 'minimaxGlobal'] as const) {
  test(id + ' submits once and polls the video task', async () => {
    const mini = id.startsWith('minimax'), model = mediaPresets[id].models.video;
    const path = mini ? '/v2/video_generation' : '/contents/generations/tasks';
    const poll = (mini ? '/v2/query/video_generation' : path) + '/job';
    const result = await run(id, 'video', model, [
      [path, mini ? { task_id: 'job' } : { id: 'job' }, 'POST', init => {
        const body = JSON.parse(String(init.body));
        assert.equal(body.model, model); assert.deepEqual(body.content, [{ type: 'text', text: 'example' }]);
      }],
      [poll, mini ? { task: { status: 'running' } } : { status: 'running' }, 'GET'],
      [poll, mini ? { task: { status: 'succeeded', content: { url: asset } } } : { status: 'succeeded', content: { video_url: asset } }, 'GET'],
    ]);
    assert.deepEqual(result, { url: asset });
  });
}

test('OpenRouter resolves authenticated content without forwarding the key to the CDN', async () => {
  const result = await run('openrouter', 'video', 'test-video', [
    ['/videos', { id: 'job', polling_url: 'https://provider.test/api/status/video-job' }, 'POST'], ['/status/video-job', { status: 'completed' }, 'GET'],
    ['/videos/job/content', Response.redirect(asset), 'GET', init => assert.equal(init.redirect, 'manual')],
  ]);
  assert.deepEqual(result, { url: asset });
});
test('3D providers resolve their own submission, status and GLB protocols', async () => {
  assert.deepEqual(await run('meshy', 'model3d', 'latest', [
    ['/text-to-3d', { result: 'j' }, 'POST', init => assert.deepEqual(JSON.parse(String(init.body)),
      { mode: 'preview', prompt: 'example', ai_model: 'latest' })],
    ['/text-to-3d/j', { status: 'SUCCEEDED', model_urls: { glb: asset } }, 'GET']]), { url: asset });
  assert.deepEqual(await run('tripo', 'model3d', 'm', [
    ['/generation/text-to-model', { code: 0, data: { task_id: 'j' } }, 'POST'],
    ['/tasks/j', { code: 0, data: { status: 'success', output: { model_url: asset } } }, 'GET']]), { url: asset });
  assert.deepEqual(await run('hyper3d', 'model3d', 'Gen-2.5-Medium', [
    ['/rodin', { uuid: 'j', jobs: { subscription_key: 'sub' } }, 'POST', init => assert.equal((init.body as FormData).get('prompt'), 'example')],
    ['/status', { jobs: [{ status: 'Done' }] }, 'POST', init => assert.deepEqual(JSON.parse(String(init.body)), { subscription_key: 'sub' })],
    ['/download', { list: [{ url: asset, name: 'output.glb' }] }, 'POST']]), { url: asset });
  await assert.rejects(run('meshy', 'model3d', 'm', [
    ['/text-to-3d', { result: 'j' }, 'POST'], ['/text-to-3d/j', { status: 'FAILED' }, 'GET']]), /failed/);
});
test('Meshy Smart Topology model IDs send the required model type', async () => {
  for (const model of ['meshy-t2', 'meshy-t2.5']) {
    assert.deepEqual(await run('meshy', 'model3d', model, [
      ['/text-to-3d', { result: 'j' }, 'POST', init => assert.deepEqual(JSON.parse(String(init.body)),
        { mode: 'preview', prompt: 'example', ai_model: model, model_type: 'smart-topology' })],
      ['/text-to-3d/j', { status: 'SUCCEEDED', model_urls: { glb: asset } }, 'GET'],
    ]), { url: asset });
  }
});
test('audio uses provider-specific headers, three output types and the Doubao speech stream', async () => {
  for (const [use, path] of [['speech', '/text-to-speech/speaker'], ['sound', '/sound-generation'], ['music', '/music']] as const) {
    const output = await run('elevenlabs', use, 'm', [[path + '?output_format=mp3_44100_128', new Response('audio'), 'POST']]);
    assert.deepEqual(output, { data: Buffer.from('audio'), mime: 'audio/mpeg' });
  }
  const stream = new Response('{"code":0,"data":"YQ=="}\n{"code":0,"data":"Yg=="}\n{"code":20000000}\n');
  assert.deepEqual(await run('doubao', 'speech', 'seed-tts-2.0', [['/unidirectional', stream, 'POST',
    init => assert.equal(new Headers(init.headers).get('X-Api-Resource-Id'), 'seed-tts-2.0')]]), { data: Buffer.from('ab'), mime: 'audio/mpeg' });
  for (const use of ['music', 'sound'] as const) assert.deepEqual(await run('doubao', use, 'seed-audio-1.0', [
    ['/create', { code: 0, audio: 'YQ==' }, 'POST']]), { data: Buffer.from('a'), mime: 'audio/mpeg' });
});

test('host settings retain scoped keys, route defaults by use and drop disconnected defaults', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'gamesparker-media-settings-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const config = readConfig({ DATABASE_URL: 'postgresql://localhost/test', GAMESPARKER_DATA_DIR: directory });
  const settings = new AgentSettings(config);
  const provider = { enabled: true, voice: '', models: { video: 'video' }, key: 'private-token', url: 'https://example.test/api' };
  await settings.changeGenerator('ark', provider);
  await settings.changeGenerator('openrouter', { ...provider, key: 'router-token' });
  await settings.changeMediaDefault('video', 'ark');
  const reloaded = new AgentSettings(config); await reloaded.load();
  assert.equal(reloaded.generationConnection('video').id, 'ark');
  assert.equal(reloaded.generationConnection('video').key, 'private-token');
  assert.ok(!JSON.stringify(reloaded.mediaCatalog()).includes('token'));
  await reloaded.changeGenerator('ark', { ...provider, key: undefined });
  await assert.rejects(reloaded.changeGenerator('ark', { ...provider, url: 'https://another.test', key: undefined }), /密钥/);
  await reloaded.changeGenerator('ark', null);
  assert.equal(reloaded.mediaCatalog().defaults.video, undefined);
  assert.equal(reloaded.generationConnection('video').id, 'openrouter');
  const custom = 'custom-6de574e2-0382-4004-818f-6a421ca687bb';
  const url = 'http://media-worker.test:8784/generate';
  await reloaded.changeGenerator(custom, { name: 'Image service', enabled: true, voice: '', models: { image: 'example' }, url, key: 'image-key' });
  const connection = reloaded.generationConnection('image', custom);
  const result = await generateMedia(connection, 'image', 'test', { signal: AbortSignal.timeout(1500), fetch: async (target, request) => {
    assert.equal(target, url);
    assert.equal(new Headers(request?.headers).get('Authorization'), 'Bearer image-key');
    return new Response('image', { headers: { 'Content-Type': 'image/png' } });
  } });
  assert.deepEqual(result, { data: Buffer.from('image'), mime: 'image/png' });
});
