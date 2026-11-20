import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { unzipSync } from 'fflate';
import { exampleAssetFilename, exampleProjectName } from '../shared/contracts.ts';

// This check writes to a verification database. It calls real configured providers and Godot.
const base = process.env.GAMESPARKER_TEST_URL ?? 'http://127.0.0.1:18770';
const token = process.env.GAMESPARKER_TEST_TOKEN;
const auth = token ? { Authorization: `Bearer ${token}` } : {};
const requireRepair = process.env.GAMESPARKER_TEST_REQUIRE_REPAIR === 'true';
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
assert.equal((await request('/health')).status, 'ok');
const caps = await request('/capabilities');
console.log('Capabilities', Object.fromEntries(Object.entries(caps).map(([k, value]) => [k, value.available])));
assert(caps.pi.available && caps.vision.available && caps.godot.available);
const setup = await request('/onboarding', 'PUT', { status: 'pending', step: 'connect', runner: 'pi' });
assert.deepEqual((await request('/bootstrap')).setup, setup);
const tutorial = await request('/projects', 'POST', { tutorial: true });
const tutorialGallery = await request(`/projects/${tutorial.id}/gallery`);
if (tutorial.name === exampleProjectName) {
  const filenames = new Set(tutorialGallery.assets.map(item => item.latest.filename));
  for (const filename of ['camp_lantern.glb', 'coin_chime.wav', 'ember_loop.aseprite', 'ember_loop.png',
    'forest_leaf.png', 'forest_rain.wav', 'media_guide.md', 'river_crossing.mp4', 'trail_ember.png', 'trail_marker.obj', exampleAssetFilename]) {
    assert(filenames.has(filename), `Missing tutorial sample ${filename}`);
  }
} else {
  assert(tutorialGallery.assets.some(item => item.latest.filename === 'regular_07.png'));
}
const project = await request('/projects', 'POST', { name: `集成验证 ${new Date().toISOString()}` });
const prefix = `/projects/${project.id}`;
const existingTags = new Set((await request(prefix + '/gallery')).tags.map(tag => tag.id));

async function upload(name) {
  const bytes = await readFile(new URL('../examples/' + name, import.meta.url));
  const query = new URLSearchParams({ operationId: randomUUID(), filename: name, folder: 'verify/input' });
  const ref = await request(`${prefix}/assets?${query}`, 'POST', bytes, true);
  assert.deepEqual(await request(`${prefix}/assets?${query}`, 'POST', bytes, true), ref);
  return ref;
}
function versionPath(ref) { return `${prefix}/assets/${ref.assetId}/versions/${ref.versionId}`; }

const fire = await upload('trail_ember.png');
const tagged = await until(async () => (await request(`${prefix}/gallery`)).assets.find(asset => asset.id === fire.assetId),
  asset => ['matched', 'empty', 'failed'].includes(asset?.tagStatus), 100);
console.log('Automatic tagging', tagged.tagStatus, tagged.tags.map(tag => tag.name));
assert.equal(tagged.tagStatus, 'matched');
assert(tagged.tags.some(tag => tag.name === '透明背景'));
assert(tagged.tags.every(tag => existingTags.has(tag.id)));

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

const sample = await upload(exampleAssetFilename);
const comment = await request(versionPath(sample) + '/comments', 'POST', { text: '验收第 1 处，保留右下角亮色。', region: { x: .25, y: .25, w: .25, h: .25 } });
assert.equal(comment.number, 1);

const runners = process.env.GAMESPARKER_TEST_RUNNERS?.split(',') ?? ['pi', 'codex'];
for (const runner of runners) {
  assert(caps[runner]?.available, `${runner} did not pass the live capability check`);
  const conversation = await request(`${prefix}/conversations`, 'POST', { runner });
  const builtIn = runner !== 'codex';
  const prompt = builtIn
    ? [
      '本轮要验收检查、修正、复检的完整记录。先调用 get_asset_version 读取引用素材。',
      '首次 run_action 用 width=64、height=64、padding=4 保存待检初稿。',
      '下一步直接用 validate_candidate 检查最终规格 width=80、height=80、requireTransparent=true、padding=4，保留实际检查结果。',
      '收到检查不通过的结果再改成 80×80，用上面的最终规格复检。',
    ].join(' ')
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
  if (builtIn && requireRepair) assert(result.tools.some(tool => tool.name === 'validate_candidate' && tool.detail?.includes('需要调整后重新检查')));
  const source = await fetch(base + '/api' + prefix + `/runs/${run.id}/candidate`, { headers: auth });
  assert.equal(createHash('sha256').update(Buffer.from(await source.arrayBuffer())).digest('hex'), result.candidate.sha256);
  const saved = await request(`${prefix}/runs/${run.id}/save`, 'POST', { folder: 'verify/outputs', filename: `${runner}_candidate.png` });
  console.log('Godot imported candidate', runner, await publishAndCheck(saved));
  if (runner === 'pi-local') {
    const count = (await request(prefix + '/gallery')).assets.length;
    async function assertCount(prompt, reference, expected) {
      const id = randomUUID();
      await request(`${prefix}/conversations/${conversation.id}/runs`, 'POST', { id, prompt, references: [reference] });
      const reply = await until(() => request(`${prefix}/runs/${id}`), item => !['queued', 'running'].includes(item.status), 160);
      assert.equal(reply.status, 'succeeded', reply.error);
      assert.match(reply.answer, new RegExp(`\\b${expected}\\s*(?:个|项|份)`));
      console.log('Project asset count after changing reference', expected, reply.answer);
    }
    await assertCount('你能看到我的资产会有多少资源吗？请用数字回答项目总数。', sample, count);
    assert.equal((await upload('forest_leaf.png')).deduplicated, false);
    await assertCount('现在呢？', fire, count + 1);
  }
}
