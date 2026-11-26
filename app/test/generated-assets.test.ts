import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { generatedAssets } from '../server/agent-generated-assets.ts';
import { getRun } from '../server/agent.ts';
import { allowsOutputWrite, directedOutputTargets, maySaveAllOutputs } from '../server/agent-library-save.ts';
import { appendOutputs } from '../server/agent-outputs.ts';
import { AgentStage } from '../server/agent-stage.ts';
import { workspaceTools } from '../server/agent-tools.ts';
import { openDesktopDatabase } from '../server/database.ts';
import { FileObjects, sha256 } from '../server/files.ts';
import { gallery, saveAsset } from '../server/library.ts';
import type { Reference } from '../shared/contracts.ts';

test('mixed save instructions retain per-file choices and never become a blanket fallback', () => {
  assert(allowsOutputWrite('不要覆写，给我这批另存', false));
  assert(!allowsOutputWrite('不要覆写，给我这批另存', true));
  assert(allowsOutputWrite('把第一张保存到项目，剩下的只预览', false));
  assert(!allowsOutputWrite('先给我看看，不要保存到项目', false));
  assert(allowsOutputWrite('用这张替掉旧图', true));
  assert(!allowsOutputWrite('帮我画一张图', true));
  const create = '能不能帮我把这两张存到 icons/？';
  assert(allowsOutputWrite(create, false));
  assert.deepEqual(directedOutputTargets(create, false), [{ folder: 'icons' }]);
  for (const replace of ['可以帮我用这张覆盖 icons/shield.png 吗？', '能不能替我覆盖 icons/shield.png吗？']) {
    assert(allowsOutputWrite(replace, true));
    assert.deepEqual(directedOutputTargets(replace, true), [{ folder: 'icons', filename: 'shield.png' }]);
  }
  for (const question of ['请问怎么保存到 icons/？', '我想知道能不能帮我覆盖 icons/shield.png？',
    '能否做到把这张保存到 icons/？', '支持覆盖 icons/shield.png 吗？']) {
    assert(!allowsOutputWrite(question, false) && !allowsOutputWrite(question, true));
  }
  assert(!maySaveAllOutputs('画出整组图标，仅保存前两张到资源库'));
  assert(!maySaveAllOutputs('保存一份到资源库，其余的稍后决定'));
  assert(maySaveAllOutputs('全部放到资源库'));
});

test('final outputs save automatically, keep only the latest revision, and respect the project target', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gamesparker-final-outputs-'));
  const database = await openDesktopDatabase(root);
  try {
    const { pool } = database;
    const projectId = randomUUID(), conversationId = randomUUID(), actor = 'tester';
    const files = new FileObjects(join(root, 'files'));
    const resources = () => gallery(pool, projectId).then(result => result.assets);
    await pool.query("INSERT INTO projects(id,name,created_by,quota_bytes) VALUES($1,'Test',$2,4096000)", [projectId, actor]);
    await pool.query("INSERT INTO project_members VALUES($1,$2,'owner')", [projectId, actor]);
    await pool.query("INSERT INTO conversations(id,project_id,login,runner) VALUES($1,$2,$3,'pi')", [conversationId, projectId, actor]);
    const dir = (id: string) => join(root, id);
    const signal = new AbortController().signal;
    async function turn(prompt: string) {
      const runId = randomUUID();
      await pool.query("UPDATE agent_runs SET state='succeeded' WHERE conversation_id=$1 AND state='running'", [conversationId]);
      await pool.query("INSERT INTO agent_runs(id,conversation_id,runner,state,prompt,references_snapshot) VALUES($1,$2,'pi','running',$3,'[]')", [runId, conversationId, prompt]);
      const stage = await AgentStage.prepare(dir(runId), [], files);
      const service = generatedAssets(pool, files, { projectId, actor, runId }, conversationId, stage, dir, async () => prompt, signal);
      const text = (name: string, content: string, temporary = false) => stage.writeResource(name, Buffer.from(content), () => '', temporary);
      return { runId, stage, service, text };
    }
    const original = await saveAsset(pool, files, { projectId, actor, folder: 'docs', filename: 'level.md', bytes: Buffer.from('User level'), operationId: randomUUID() });
    const batch = await turn('写几份新的关卡说明。');
    const old = await batch.text('level.md', 'old draft');
    const final = await batch.text('level.md', 'final level description');
    await batch.text('scratch.md', 'scratch', true);
    const dedicated = await batch.text('arrival.md', 'Arrival');
    await batch.service.save({ outputId: dedicated.id, folder: 'design', filename: 'arrival.md' });
    await batch.text('return.md', 'Return');
    assert.equal((await batch.service.finish(null)).changed, true);
    assert.equal(batch.stage.outputs.find(row => row.id === old.id)?.librarySave, undefined);
    assert.equal(batch.stage.outputs.find(row => row.id === final.id)?.librarySave?.filename, 'level1.md');
    const first = await resources();
    assert.deepEqual(first.map(item => item.folder + '/' + item.latest.filename).sort(), ['design/arrival.md', 'docs/level.md', 'docs/level1.md', 'docs/return.md']);
    const level = first.find(item => item.latest.filename === 'level1.md')!;
    assert.equal(level.latest.sha256, final.file.sha256);
    assert.equal(first.find(item => item.id === original.assetId)?.latest.id, original.versionId);
    assert.equal((await getRun(pool, projectId, actor, batch.runId)).savedAssets?.length, 3);
    const edited = await turn('继续迭代关卡说明。');
    const changed = await edited.text('level1.md', 'revised level description');
    await edited.service.finish(null);
    assert.equal((await resources()).find(item => item.id === level.id)?.latest.sha256, changed.file.sha256);
    assert.equal((await resources()).length, 4);
    const review = await turn('先只预览，暂不保存。');
    await review.text('review.md', 'for review');
    assert.equal((await review.service.finish(null)).changed, false);
    assert.equal((await resources()).length, 4);
    const raster = { width: 3, height: 3, channels: 3, background: 'blue' } as const;
    const photo = await saveAsset(pool, files, { projectId, actor, folder: 'photos', filename: 'scene.jpg',
      bytes: await sharp({ create: raster }).jpeg().toBuffer(), operationId: randomUUID() });
    const image = await turn('把颜色调亮一点。');
    await image.stage.replaceCandidate(await sharp({ create: { ...raster, background: 'yellow' } }).png().toBuffer());
    await image.stage.validate(3, 3, false);
    const imageResult = await image.service.finish({ ...(await image.stage.candidate())!, fileUrl: '',
      source: { assetId: photo.assetId, versionId: photo.versionId, filename: 'scene.jpg', mime: 'image/jpeg' } }, true);
    assert.equal(imageResult.candidate?.saved?.assetId, photo.assetId);
    const updatedPhoto = (await resources()).find(item => item.id === photo.assetId)!;
    assert.equal(updatedPhoto.latest.filename, 'scene.jpg');
    assert.notEqual(updatedPhoto.latest.id, photo.versionId);
    assert.equal((await sharp(await files.read(updatedPhoto.latest.sha256, updatedPhoto.latest.id)).metadata()).format, 'jpeg');
    const game = await saveAsset(pool, files, { projectId, actor, folder: 'games', filename: 'original.html',
      bytes: Buffer.from('<html>Original</html>'), operationId: randomUUID() });
    const revisions = await turn('继续迭代原游戏。');
    const gameBase = { assetId: game.assetId, versionId: game.versionId };
    await revisions.stage.writeHtmlGame('mock-up.html', '<html>First edit</html>', gameBase);
    const lastGame = await revisions.stage.writeHtmlGame('final.html', '<html>Final edit</html>', gameBase);
    assert((await revisions.service.finish(null)).changed);
    const newestGame = (await resources()).find(item => item.id === game.assetId)!;
    assert.equal(newestGame.latest.filename, 'original.html');
    assert.equal(newestGame.latest.ordinal, 2);
    assert.equal(newestGame.latest.sha256, lastGame.game.sha256);
  } finally {
    await database.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('current, historical and legacy candidates are readable and writable only in the visible conversation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gamesparker-output-test-'));
  const database = await openDesktopDatabase(root);
  try {
    const { pool } = database;
    const projectId = randomUUID(), actor = 'tester', conversationId = randomUUID(), other = randomUUID();
    const previous = randomUUID(), runId = randomUUID();
    await pool.query("INSERT INTO projects(id,name,created_by,quota_bytes) VALUES($1,'Test',$2,4096000)", [projectId, actor]);
    await pool.query("INSERT INTO project_members VALUES($1,$2,'owner')", [projectId, actor]);
    await pool.query("INSERT INTO conversations(id,project_id,login,runner) VALUES($1,$3,$4,'pi'),($2,$3,$4,'pi')", [conversationId, other, projectId, actor]);
    await pool.query("INSERT INTO agent_runs(id,conversation_id,runner,state,prompt,references_snapshot) VALUES($1,$3,'pi','succeeded','old','[]'),($2,$3,'pi','running','new','[]')",
      [previous, runId, conversationId]);
    const dir = (id: string) => join(root, id);
    const files = new FileObjects(join(root, 'files'));
    const old = await AgentStage.prepare(dir(previous), [], files);
    const original = await old.writeResource('guide.md', Buffer.from('original draft'), () => '');
    await appendOutputs(pool, previous, [original]);
    const html = Buffer.from('<html>legacy preview</html>');
    await writeFile(join(old.directory, 'game.html'), html);
    await pool.query('UPDATE agent_runs SET html_game=$2 WHERE id=$1', [previous, { filename: 'old.html', sha256: sha256(html), bytes: html.length }]);
    const stage = await AgentStage.prepare(dir(runId), [], files);
    const draft = await stage.writeResource('guide.md', Buffer.from('revised draft'), () => '');
    const scope = { projectId, actor, runId };
    const signal = new AbortController().signal;
    let prompt = '保存用户选择的文件，覆写现有指引';
    const candidates = generatedAssets(pool, files, scope, conversationId, stage, dir, async () => prompt, signal);
    const tools = workspaceTools(pool, files, projectId, actor, stage, signal, false, true, async () => ({}), { generated: candidates });
    const save = tools.find(tool => tool.name === 'save_output_to_library')!;
    const listed = (await candidates.list(0)).outputs;
    assert.deepEqual(listed.map(row => row.outputId), [draft.id, original.id, 'legacy:game:' + previous]);
    assert.equal((await stage.source(await candidates.pin(listed[2].outputId))).toString(), html.toString());
    assert.equal((await stage.source(await candidates.pin(original.id))).toString(), 'original draft');
    const unrelated = generatedAssets(pool, files, scope, other, stage, dir, async () => '保存', signal);
    await assert.rejects(unrelated.pin(original.id), /会话/);
    const saved = await candidates.save({ outputId: original.id, folder: 'docs', filename: 'design.md' });
    assert(saved.saved && 'versionId' in saved.saved);
    const base: Reference = { assetId: saved.saved.assetId, versionId: saved.saved.versionId };
    const listedSaved = (await candidates.list(0, previous)).outputs[0];
    assert.deepEqual(listedSaved.saved, saved.saved);
    assert.equal(listedSaved.filename, 'design.md');
    assert.equal(listedSaved.folder, 'docs');
    const destination = { outputId: draft.id, folder: 'docs', filename: 'design.md', base };
    for (const instruction of ['帮我画一张图', '把说明保存为新文件到资源库的 docs/new.md', '将新图覆盖 docs/other.md']) {
      prompt = instruction;
      await assert.rejects(save.execute(destination), /确认|路径/);
      assert.equal((await pool.query('SELECT latest_id FROM assets WHERE id=$1', [base.assetId])).rows[0].latest_id, base.versionId);
    }
    prompt = '保存用户选择的文件，覆写现有指引';
    const conflict = await candidates.save({ outputId: draft.id, folder: 'docs', filename: 'design.md' });
    assert.match(conflict.error!, /同名/);
    const moved = await candidates.save({ ...destination, folder: 'wrong-folder' });
    assert.match(moved.error!, /位置/);
    prompt = '可以帮我把这份覆盖 docs/design.md吗？';
    await assert.rejects(save.execute({ ...destination, filename: 'wrong.md' }), /路径/);
    const updated = await candidates.save(destination);
    assert(updated.saved && 'versionId' in updated.saved);
    assert.equal(updated.saved.assetId, base.assetId);
    assert.notEqual(updated.saved.versionId, base.versionId);
    assert.deepEqual((await candidates.save(destination)).saved, updated.saved);
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM asset_versions')).rows[0].count, 2);
    const restore = { outputId: original.id, folder: 'docs', filename: 'design.md',
      base: { assetId: base.assetId, versionId: updated.saved.versionId } };
    const restored = (await save.execute(restore)).value as { saved: Reference };
    assert.notEqual(restored.saved.versionId, base.versionId);
    assert.equal((await pool.query('SELECT sha256 FROM asset_versions WHERE id=$1', [restored.saved.versionId])).rows[0].sha256, original.file.sha256);
    const stale = (await save.execute(destination)).value as { error: string; saved?: Reference };
    assert(!stale.saved && stale.error);
    assert.equal((await pool.query('SELECT latest_id FROM assets WHERE id=$1', [base.assetId])).rows[0].latest_id, restored.saved.versionId);
    prompt = '另存到资源库的 docs/copy.md，其余只预览。';
    const copy = (await save.execute({ outputId: original.id, folder: 'docs', filename: 'copy.md' })).value as { saved: Reference };
    assert.notEqual(copy.saved.assetId, base.assetId);
    await assert.rejects(save.execute({ outputId: draft.id, folder: 'drafts', filename: 'wrong.md' }), /路径/);
    prompt = '保存到资源库的 games/old-game.html';
    await save.execute({ outputId: listed[2].outputId, folder: 'games', filename: 'old-game.html' });
    assert.equal((await candidates.list(0, previous)).outputs[1].filename, 'old-game.html');
    await pool.query("INSERT INTO folders(project_id,path) VALUES($1,'docs/reserved.md')", [projectId]);
    prompt = '保存到资源库的 docs/reserved.md';
    const reserved = (await save.execute({ outputId: draft.id, folder: 'docs', filename: 'reserved.md' })).value as { error: string; saved?: Reference };
    assert(!reserved.saved && reserved.error.includes('文件夹'));
  } finally {
    await database.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
