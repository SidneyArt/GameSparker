import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { unzipSync } from 'fflate';
import pg from 'pg';
import sharp from 'sharp';

// This suite advances clocks and restarts the isolated deployment_host acceptance instance.
const base = process.env.GAMESPARKER_TEST_URL ?? 'http://127.0.0.1:18975';
const databaseUrl = process.env.DATABASE_URL;
assert.equal(new URL(databaseUrl).pathname, '/gamesparker_trial_acceptance');
assert.equal(base, 'http://127.0.0.1:18975');
const data = process.env.GAMESPARKER_TRIAL_TEST_DATA;
assert(data?.endsWith('/trial-acceptance/trial-data/gamesparker_trial_acceptance'));
const db = new pg.Pool({ connectionString: databaseUrl });
const exec = promisify(execFile);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

class Client {
  cookie = '';
  async call(path, { body, mime, status = 200, binary = false } = {}) {
    const response = await fetch(base + '/api' + path, {
      method: body ? 'POST' : 'GET',
      headers: { ...(this.cookie ? { cookie: this.cookie } : {}), ...(body ? { 'Content-Type': mime ?? 'application/json' } : {}) },
      body: body && (mime ? body : JSON.stringify(body)),
      signal: AbortSignal.timeout(100_000),
    });
    const cookie = response.headers.get('set-cookie');
    if (cookie) this.cookie = cookie.split(';', 1)[0];
    const value = binary ? Buffer.from(await response.arrayBuffer()) : await response.json();
    assert([status].flat().includes(response.status), path + ' returned ' + response.status + ' ' + JSON.stringify(binary ? null : value));
    return value;
  }
}

async function until(read, test, timeout = 45_000) {
  const deadline = Date.now() + timeout;
  let result;
  while (Date.now() < deadline) {
    result = await read();
    if (test(result)) return result;
    await delay(500);
  }
  assert.fail('Timed out: ' + JSON.stringify(result)?.slice(0, 500));
}

try {
  const owner = new Client(), other = new Client(), reviewer = new Client();
  const firstId = randomUUID(), secondId = randomUUID();
  assert.equal((await owner.call('/bootstrap')).trial.state, 'ready');
  const initial = await owner.call('/trial/start', { body: { id: firstId } });
  const project = initial.projects[0], root = '/projects/' + project.id;
  assert.equal(initial.trial.versions.used, 3);
  assert.equal(initial.trial.modelCalls.used, 0);
  assert.equal((await owner.call('/trial/start', { body: { id: randomUUID() } })).projects[0].id, project.id);
  assert.equal((await new Client().call('/trial/start', { body: { id: firstId } })).projects[0].id, project.id);
  const otherStart = await other.call('/trial/start', { body: { id: secondId } });
  const otherRoot = '/projects/' + otherStart.projects[0].id;
  assert.notEqual(otherRoot, root);
  await new Client().call('/trial/start', { body: { id: randomUUID() }, status: 429 });
  await other.call(root + '/gallery', { status: 404 });
  await new Client().call(root + '/gallery', { status: 401 });
  const caps = await owner.call('/capabilities');
  assert.equal(caps.pi.model, caps['pi-local'].model);
  assert(caps.pi.available && caps.vision.available && caps.localImage.available && caps.godot.available);
  assert(!caps.codex.available && !caps.codexImage.available);

  const baseline = (await owner.call(root + '/gallery')).assets;
  assert.deepEqual(baseline.map(item => item.latest.filename).sort(), ['forest_leaf.png', 'trail_ember.png', 'waystone.png']);
  const sample = baseline.find(item => item.latest.filename === 'waystone.png');
  assert(sample);
  const sampleBytes = await owner.call(root + '/assets/' + sample.id + '/versions/' + sample.latest.id + '/file', { binary: true });
  const uploadedBytes = await sharp(sampleBytes).resize(81, 81, { kernel: 'nearest' }).png().toBuffer();
  const upload = (client, endpoint, bytes, width) => client.call(endpoint + '/assets?' + new URLSearchParams({
    operationId: randomUUID(), filename: 'trial-' + width + '.png',
  }), { body: bytes, mime: 'image/png', status: 201 });
  const uploaded = await upload(owner, root, uploadedBytes, 81);
  const shared = await upload(other, otherRoot, uploadedBytes, 81);
  const tag = await until(async () => (await owner.call(root + '/gallery')).assets.find(item => item.id === uploaded.assetId),
    item => ['matched', 'empty', 'failed'].includes(item.tagStatus));
  assert.equal(tag.tagStatus, 'matched');

  const conversation = await owner.call(root + '/conversations', { body: { runner: 'pi' } });
  const jobUrl = root + '/conversations/' + conversation.id + '/runs';
  const job = async (payload, mayRejectImage = false) => {
    const before = Date.now();
    const initial = await owner.call(jobUrl, { body: payload, status: 202 });
    const replay = await owner.call(jobUrl, { body: payload, status: 202 });
    assert.equal(initial.id, replay.id);
    const run = await until(() => owner.call(root + '/runs/' + initial.id), item => !['queued', 'running'].includes(item.status), 370_000);
    if (mayRejectImage && run.status === 'failed' && run.error?.includes('内容检查拦截')) {
      console.log('Image model rejected this sample; checking the next separate asset brief.');
      return null;
    }
    assert.equal(run.status, 'succeeded', run.error + ' ' + run.tools?.at(-1)?.detail);
    assert(run.candidate?.sha256);
    console.log(run.imageTask?.mode ?? 'pi', Date.now() - before, 'ms', run.model);
    return run;
  };

  const pi = await job({ id: randomUUID(), prompt: '请调用工具读取引用素材。最终 PNG 画布宽高各 80 像素，画布内部留 4 像素透明边距。请先生成 64×64 的初稿，用 80×80 且四周透明留白 4 像素作为目标检查，再把画布改成 80×80 并按同一规则复检。',
    references: [{ assetId: sample.id, versionId: sample.latest.id }] });
  assert.equal(pi.candidate.width, 80);
  const afterPi = await owner.call('/bootstrap');
  assert(pi.candidate.checks.some(check => check.includes('4 px')));
  assert(pi.tools.some(tool => tool.name === 'validate_candidate' && tool.detail?.includes('需要调整后重新检查')));
  assert(afterPi.trial.modelCalls.used >= 3);
  assert.equal(afterPi.trial.modelCalls.reserved, 0);
  const task = { template: 'item-icon-v1', backend: 'local', mode: 'generate' };
  let generated, generatedId, prompt;
  for (const brief of [
    'One shiny green apple with a tiny dark green leaf, hard-edged pixel art',
    'A silver compass with a blue dial and brass rim, pixel art item',
    'A square blue present box tied with a golden ribbon, pixel art item',
  ]) {
    generatedId = randomUUID();
    prompt = brief;
    generated = await job({ id: generatedId, prompt, references: [], imageTask: task }, true);
    if (generated) break;
  }
  assert(generated, 'A real local image candidate is required for the trial proof.');
  assert.equal(generated.candidate.width, 256);
  const candidate = await owner.call(root + '/runs/' + generated.id + '/candidate', { binary: true });
  assert.equal(sha(candidate), generated.candidate.sha256);
  assert.equal((await sharp(candidate).metadata()).hasAlpha, true);
  const first = await owner.call(root + '/runs/' + generated.id + '/save', { body: { folder: 'icons', filename: 'trial_icon.png' } });
  const version = ref => root + '/assets/' + ref.assetId + '/versions/' + ref.versionId;

  const { invite } = await owner.call('/trial/review-invite', { body: {} });
  const joinId = randomUUID();
  const reviewerStart = await reviewer.call('/trial/join', { body: { invite, id: joinId } });
  assert.equal(reviewerStart.projects[0].role, 'reviewer');
  assert.equal(reviewerStart.projects[0].id, project.id);
  await new Client().call('/trial/join', { body: { invite, id: randomUUID() }, status: 410 });
  const members = await owner.call(root + '/members');
  const reviewerLogin = members.find(item => item.role === 'reviewer').login;
  assert(members.every(member => !member.login.includes(firstId)));
  await reviewer.call('/trial/review-invite', { body: {}, status: 403 });
  await owner.call(version(first) + '/review', { body: { action: 'pending', note: '请核对道具边缘。', reviewer: reviewerLogin } });
  await reviewer.call(version(first) + '/comments', { body: { text: '保留透明边缘并把画布大小调整为 192 像素。' } });
  await reviewer.call(version(first) + '/review', { body: { action: 'changes', note: '请调整画布后再次送审。' } });
  const resized = await sharp(candidate).resize(192, 192, { kernel: 'nearest' }).png().toBuffer();
  const updates = await Promise.all([1, 2].map(() => owner.call(root + '/assets/' + first.assetId + '/versions?' + new URLSearchParams({
    operationId: randomUUID(), filename: 'lantern.png', folder: 'icons', baseVersionId: first.versionId,
  }), { body: resized, mime: 'image/png', status: [201, 409] })));
  const accepted = updates.filter(row => row.versionId);
  assert.equal(accepted.length, 1);
  const [second] = accepted;
  const history = await owner.call(root + '/assets/' + first.assetId + '/versions');
  assert.equal(history[0].baseId, first.versionId);
  assert.equal(history[1].sha256, sha(candidate));
  await owner.call(version(second) + '/review', { body: { action: 'pending', note: '已按反馈调整。', reviewer: reviewerLogin } });
  const approved = await reviewer.call(version(second) + '/review', { body: { action: 'approved', note: '确认通过。' } });
  assert.equal(approved.deliveryId, null);
  assert.equal((await owner.call(root + '/deliveries')).length, 0);
  assert.equal((await owner.call(version(second) + '/publish', { body: {} })).version.state, 'published');
  const [receipt] = await owner.call(root + '/deliveries');
  const delivery = root + '/deliveries/' + receipt.id;
  const verified = await owner.call(delivery + '/verify', { body: {} });
  assert.equal(verified.engineCheck.count, 1);
  const zip = unzipSync(await reviewer.call(delivery + '/zip', { binary: true }));
  const manifest = JSON.parse(Buffer.from(zip['manifest.json']).toString());
  assert.equal(manifest.assets[0].versionId, second.versionId);
  assert.equal(sha(zip[manifest.assets[0].path]), sha(resized));
  assert.equal((await owner.call('/bootstrap')).trial.versions.used, 6);
  await owner.call(root + '/assets?' + new URLSearchParams({ operationId: randomUUID(), filename: 'extra.png' }),
    { body: await sharp(candidate).resize(191, 191).png().toBuffer(), mime: 'image/png', status: 409 });

  await until(async () => (await owner.call(root + '/gallery')).assets.find(item => item.id === first.assetId),
    item => ['matched', 'empty', 'failed'].includes(item.tagStatus));
  const usage = (await owner.call('/bootstrap')).trial;
  assert(usage.bytes.used >= candidate.length + resized.length);
  const ledger = (await db.query('SELECT kind,count(*)::integer AS count FROM trial_model_calls WHERE project_id=$1 GROUP BY kind', [project.id])).rows;
  assert(ledger.some(entry => entry.kind === 'image' && entry.count >= 1));
  assert(ledger.some(entry => entry.kind === 'pi' && entry.count >= 2));
  assert(ledger.some(entry => entry.kind === 'tag' && entry.count >= 1));
  await db.query('UPDATE trial_workspaces SET model_limit=(SELECT count(*) FROM trial_model_calls WHERE project_id=$1) WHERE project_id=$1', [project.id]);
  await owner.call(jobUrl, { body: { id: randomUUID(), prompt, references: [], imageTask: task }, status: 429 });
  await owner.call(jobUrl, { body: { id: generatedId, prompt, references: [], imageTask: task }, status: 202 });
  assert.equal((await owner.call('/bootstrap')).trial.modelCalls.used, usage.modelCalls.used);
  const otherBudget = (await other.call('/bootstrap')).trial;
  await db.query('UPDATE projects SET quota_bytes=$2 WHERE id=$1', [otherStart.projects[0].id, otherBudget.bytes.used]);
  const storage = await other.call(otherRoot + '/assets?' + new URLSearchParams({ operationId: randomUUID(), filename: 'storage.png' }),
    { body: resized, mime: 'image/png', status: 409 });
  assert.match(storage.error, /空间不足/);
  assert.equal((await other.call('/bootstrap')).trial.versions.used, otherBudget.versions.used);
  await db.query('UPDATE projects SET quota_bytes=$2 WHERE id=$1', [otherStart.projects[0].id, otherBudget.bytes.limit]);
  console.log('Runtime budgets', JSON.stringify({ bytes: usage.bytes, versions: usage.versions, calls: ledger }));

  await db.query("UPDATE trial_workspaces SET expires_at=clock_timestamp()-interval '1 second' WHERE project_id=$1", [project.id]);
  const readonly = await owner.call('/bootstrap');
  assert.equal(readonly.trial.state, 'expired_readonly');
  assert.equal(readonly.trial.exportUntil, initial.trial.exportUntil);
  await owner.call(root + '/folders', { body: { folder: 'should_not_write' }, status: 409 });
  await reviewer.call(version(second) + '/comments', { body: { text: '只读期间不可写' }, status: 409 });
  const archive = unzipSync(await owner.call(root + '/trial-export', { binary: true }));
  const exported = JSON.parse(Buffer.from(archive['manifest.json']).toString()).versions;
  const saved = exported.find(entry => entry.versionId === second.versionId);
  assert.equal(sha(archive[saved.path]), sha(resized));
  assert.equal(exported.length, 6);

  await db.query("UPDATE trial_workspaces SET export_until=clock_timestamp()-interval '1 second',expires_at=clock_timestamp()-interval '1 minute' WHERE project_id=$1", [project.id]);
  await owner.call(root + '/trial-export', { status: 410 });
  await until(() => owner.call('/bootstrap'), data => data.trial.state === 'reclaiming');
  await access(join(data, 'objects', sha(resized).slice(0, 2), sha(resized)));
  const orphan = Buffer.from('interrupted trial file write ' + randomUUID());
  const detached = join(data, 'objects', sha(orphan).slice(0, 2), sha(orphan));
  await mkdir(dirname(detached), { recursive: true });
  await writeFile(detached, orphan);
  const old = new Date(Date.now() - 90_000);
  await utimes(detached, old, old);
  await exec('systemctl', ['--user', 'restart', 'gamesparker-trial-verify.service']);
  await until(() => owner.call('/health').catch(() => null), result => result?.status === 'ok');
  await until(() => owner.call('/bootstrap'), data => data.trial.state === 'reclaimed', 100_000);
  await assert.rejects(access(join(data, 'objects', sha(resized).slice(0, 2), sha(resized))), { code: 'ENOENT' });
  await assert.rejects(access(join(data, 'agent-runs', generated.id)), { code: 'ENOENT' });
  await assert.rejects(access(detached), { code: 'ENOENT' });
  const remaining = await other.call(otherRoot + '/assets/' + shared.assetId + '/versions/' + shared.versionId + '/file', { binary: true });
  assert.equal(sha(remaining), sha(uploadedBytes));
  assert.equal((await other.call('/bootstrap')).trial.expiresAt, otherStart.trial.expiresAt);
  const replacement = await owner.call('/trial/start', { body: { id: randomUUID() } });
  assert.notEqual(replacement.projects[0].id, project.id);
  console.log('Verified isolated trial, two-role review, Godot', verified.engineCheck.engine, 'read-only export, restart-safe reclaim and shared object retention.');
} finally {
  await db.end();
}
