import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { unzipSync } from 'fflate';

// This check writes to a verification database. It calls real configured providers and Godot.
const base = process.env.GAMESPARKER_TEST_URL ?? 'http://127.0.0.1:18770';
const token = process.env.GAMESPARKER_TEST_TOKEN;
const auth = token ? { Authorization: `Bearer ${token}` } : {};
async function request(path, method = 'GET', data, raw = false) {
  const res = await fetch(base + '/api' + path, {
    method, headers: { ...auth, ...(data ? { 'content-type': raw ? 'application/octet-stream' : 'application/json' } : {}) },
    body: data && (raw ? data : JSON.stringify(data)),
  });
  const value = await res.json();
  assert(res.ok, `${method} ${path} returned ${res.status}: ${JSON.stringify(value)}`);
  return value;
}
async function until(read, accepts, attempts) {
  let result;
  for (let attempt = 0; attempt < attempts; attempt++) {
    result = await read();
    if (accepts(result)) return result;
    await delay(750);
  }
  throw Error(`Timed out: ${JSON.stringify(result).slice(0, 650)}`);
}
async function readSample(name) {
  const catalog = new URL('../../test-projects/tiny-swords/catalog.json', import.meta.url);
  const item = JSON.parse(await readFile(catalog, 'utf8')).assets.find(row => row.localFile.name === name);
  assert(item, `Missing ${name}`);
  return readFile(new URL(item.localFile.url, catalog));
}

assert.equal((await request('/health')).status, 'ok');
const caps = await request('/capabilities');
console.log('Capabilities', Object.fromEntries(Object.entries(caps).map(([k, value]) => [k, value.available])));
assert(caps.pi.available && caps.vision.available && caps.godot.available);
const setup = await request('/onboarding', 'PUT', { status: 'pending', step: 'connect', runner: 'pi' });
assert.deepEqual((await request('/bootstrap')).setup, setup);
const tutorial = await request('/projects', 'POST', { name: 'Tiny Swords · 入门工程', tutorial: true });
assert((await request(`/projects/${tutorial.id}/gallery`)).assets.some(item => item.latest.filename === 'regular_07.png'));
const project = await request('/projects', 'POST', { name: `deployment_host 验证 ${new Date().toISOString()}` });
const prefix = `/projects/${project.id}`;

async function upload(name) {
  const bytes = await readSample(name);
  const query = new URLSearchParams({ operationId: randomUUID(), filename: name, folder: 'verify/input' });
  const ref = await request(`${prefix}/assets?${query}`, 'POST', bytes, true);
  assert.deepEqual(await request(`${prefix}/assets?${query}`, 'POST', bytes, true), ref);
  return ref;
}
function versionPath(ref) { return `${prefix}/assets/${ref.assetId}/versions/${ref.versionId}`; }

const fire = await upload('fire_02.png');
const tagged = await until(async () => (await request(`${prefix}/gallery`)).assets.find(asset => asset.id === fire.assetId),
  asset => ['matched', 'empty', 'failed'].includes(asset?.tagStatus), 100);
console.log('Automatic tagging', tagged.tagStatus, tagged.tags.map(tag => tag.name));
assert.equal(tagged.tagStatus, 'matched');
assert(tagged.tags.some(tag => ['特效', '像素画'].includes(tag.name)));

async function publishAndCheck(ref) {
  await request(versionPath(ref) + '/publish', 'POST', {});
  const delivery = await request(`${prefix}/deliveries`, 'POST', { id: randomUUID(), references: [ref] });
  const receipt = await request(`${prefix}/deliveries/${delivery.id}/verify`, 'POST', {});
  assert.equal(receipt.engineCheck.count, 1);
  const response = await fetch(base + '/api' + prefix + `/deliveries/${delivery.id}/zip`, { headers: auth });
  assert(response.ok);
  const zip = unzipSync(new Uint8Array(await response.arrayBuffer()));
  const manifest = JSON.parse(Buffer.from(zip['manifest.json']).toString('utf8'));
  const [asset] = manifest.assets;
  assert.equal(asset.versionId, ref.versionId);
  assert.equal(createHash('sha256').update(zip[asset.path]).digest('hex'), asset.sha256);
  return receipt.engineCheck.engine;
}
console.log('Godot imported original PNG', await publishAndCheck(fire));

const sample = await upload('regular_07.png');
const comment = await request(versionPath(sample) + '/comments', 'POST', { text: '验收第 1 处，保留右下角亮色。', region: { x: .25, y: .25, w: .25, h: .25 } });
assert.equal(comment.number, 1);

const runners = process.env.GAMESPARKER_TEST_RUNNERS?.split(',') ?? ['pi', 'codex'];
for (const runner of runners) {
  assert(caps[runner]?.available, `${runner} did not pass the live capability check`);
  const conversation = await request(`${prefix}/conversations`, 'POST', { runner });
  const builtIn = runner !== 'codex';
  const prompt = builtIn
    ? '请调用工具读取引用素材。最终 PNG 画布宽高各 80 像素，画布内部留 4 像素透明边距。请先生成 64×64 的初稿，用 80×80 且四周透明留白 4 像素作为目标检查，再把画布改成 80×80 并按同一规则复检。'
    : '请通过 GameSparker MCP 读取指定版本。最终 PNG 画布宽高各 96 像素，内部有 6 像素透明边距。调用 run_action 处理并调用 validate_candidate 检查 96×96、透明和 6 像素边距。请说明文件哈希的前六位。';
  const run = await request(`${prefix}/conversations/${conversation.id}/runs`, 'POST', { id: randomUUID(), prompt, references: [sample] });
  assert(run.references[0].comments.some(item => item.id === comment.id));
  console.log('Started', runner, run.id);
  const result = await until(() => request(`${prefix}/runs/${run.id}`), item => !['queued', 'running'].includes(item.status), 255);
  console.log('Result', runner, result.status, { error: result.error, tools: result.tools.map(tool => tool.name), width: result.candidate?.width, answer: result.answer.slice(0, 180) });
  assert.equal(result.status, 'succeeded');
  assert.equal(result.candidate.width, builtIn ? 80 : 96);
  assert(result.candidate.checks.some(check => check.includes(builtIn ? '4 px' : '6 px')));
  if (runner === 'pi-local') assert.equal(result.model, caps['pi-local'].model);
  if (builtIn) assert(result.tools.some(tool => tool.name === 'validate_candidate' && tool.detail?.includes('需要调整后重新检查')));
  const source = await fetch(base + '/api' + prefix + `/runs/${run.id}/candidate`, { headers: auth });
  assert.equal(createHash('sha256').update(Buffer.from(await source.arrayBuffer())).digest('hex'), result.candidate.sha256);
  const saved = await request(`${prefix}/runs/${run.id}/save`, 'POST', { folder: 'verify/outputs', filename: `${runner}_candidate.png` });
  console.log('Godot imported candidate', runner, await publishAndCheck(saved));
}
