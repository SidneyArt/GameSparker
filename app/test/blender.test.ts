import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import pg from 'pg';
import { Mesh, MeshPhongMaterial } from 'three';
import { AgentWorker, editLatestRun, enqueueRun, getRun } from '../server/agent.ts';
import { requireProject } from '../server/access.ts';
import { remoteAgentCapabilities, type RemoteRunProfile } from '../server/agent-host.ts';
import { openDatabase } from '../server/database.ts';
import { FileObjects } from '../server/files.ts';
import { createProject, saveAsset, saveBlenderAssets, saveBlenderFiles, updateProjectSettings } from '../server/library.ts';
import { createVisualNote } from '../server/visual-annotations.ts';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AgentSettings } from '../server/agent-settings.ts';
import { decodeBlenderResult, listBlenderInputs, probeBlender, runBlender } from '../server/blender.ts';
import { inspectMedia, modelSceneTerms } from '../server/media.ts';
import { readConfig } from '../server/config.ts';
import { projectSettingsUpdate } from '../server/project-location.ts';
import { loadModel, previewPhongMaterial } from '../web/model-scene.ts';

async function host(directory: string) {
  const settings = new AgentSettings(readConfig({ DATABASE_URL: 'postgres://unused/production', GAMESPARKER_DATA_DIR: directory }));
  await settings.load();
  return settings;
}

test('Blender project settings accept built-in switches and describe remote host readiness', () => {
  assert.deepEqual(projectSettingsUpdate.parse({ plugins: { blender: false } }), { plugins: { blender: false } });
  assert.equal(projectSettingsUpdate.safeParse({ plugins: { custom: true } }).success, false);
  const description = { pi: null, 'pi-local': null, codex: { available: true } };
  assert.equal(remoteAgentCapabilities(description).blender?.available, false);
  assert.equal(remoteAgentCapabilities({ ...description, blender: true }).blender?.available, true);
});

const pluginTestDatabase = process.env.GAMESPARKER_TEST_DATABASE_URL;
test('explicit Blender selection persists through replay and editing and respects project and host availability',
  { skip: !pluginTestDatabase && 'Set GAMESPARKER_TEST_DATABASE_URL to a dedicated test database' }, async () => {
    const schema = 'blender_plugin_test_' + randomUUID().replaceAll('-', '');
    const admin = new pg.Pool({ connectionString: pluginTestDatabase });
    const url = new URL(pluginTestDatabase!);
    url.searchParams.set('options', '-csearch_path=' + schema);
    const config = readConfig({ DATABASE_URL: url.href });
    const settings = new AgentSettings(config);
    const projectId = randomUUID(), conversationId = randomUUID(), runId = randomUUID();
    const owner = 'blender-plugin-owner';
    const remote: RemoteRunProfile = { destination: 'test', description: {
      blender: true, pi: null, 'pi-local': null, codex: { available: true },
    } };
    let db: pg.Pool | undefined;
    try {
      await admin.query('CREATE SCHEMA ' + schema);
      const pool = db = await openDatabase(url.href);
      await pool.query("INSERT INTO projects(id,name,created_by,quota_bytes) VALUES($1,'Temporary',$2,1048576)", [projectId, owner]);
      await pool.query("INSERT INTO project_members(project_id,login,role) VALUES($1,$2,'owner')", [projectId, owner]);
      await pool.query("INSERT INTO conversations(id,project_id,login,runner) VALUES($1,$2,$3,'codex')", [conversationId, projectId, owner]);
      const enqueue = (id: string, profile: RemoteRunProfile, plugin?: 'blender') => enqueueRun(pool, projectId, owner, conversationId,
        id, 'Model a stool', [], undefined, config, settings, undefined, undefined, [], [], profile, plugin);
      assert.deepEqual((await requireProject(pool, projectId, owner)).plugins, { blender: true });
      await assert.rejects(enqueue(runId, { ...remote, description: { ...remote.description, blender: false } }, 'blender'), { statusCode: 503 });
      assert.equal((await enqueue(runId, remote, 'blender')).plugin, 'blender');
      assert.equal((await enqueue(runId, remote, 'blender')).id, runId);
      await assert.rejects(enqueue(runId, remote), /任务编号已使用/);
      await pool.query("UPDATE agent_runs SET state='succeeded' WHERE id=$1", [runId]);
      const edit = (source: string, plugin?: 'blender' | null) => editLatestRun(pool, projectId, owner, conversationId, source,
        randomUUID(), 'Raise the seat', config, settings, remote, plugin);
      const inherited = await edit(runId);
      assert.equal(inherited.plugin, 'blender');
      await pool.query("UPDATE agent_runs SET state='succeeded' WHERE id=$1", [inherited.id]);
      assert.deepEqual((await updateProjectSettings(pool, projectId, owner, { plugins: { blender: false } })).plugins, { blender: false });
      await assert.rejects(enqueue(randomUUID(), remote, 'blender'), { statusCode: 409 });
      await assert.rejects(edit(inherited.id), { statusCode: 409 });
      assert.equal((await edit(inherited.id, null)).plugin, null);
    } finally {
      await db?.end();
      await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
      await admin.end();
    }
  });

test('Blender host settings default off, survive reload and confine browsing to the project', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'gamesparker-blender-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const settings = await host(directory);
  assert.equal(settings.blender().enabled, false);
  const scope = { projectDirectory: directory };
  await assert.rejects(listBlenderInputs(settings, scope), /关闭/);
  await settings.changeBlender({ enabled: true, executable: '' });
  const reloaded = await host(directory);
  await writeFile(join(directory, 'unindexed'), 'ordinary project file');
  assert((await listBlenderInputs(reloaded, scope)).entries.some(item => item.name === 'unindexed'));
  for (const path of ['../', 'C:\\Windows', '/etc']) await assert.rejects(listBlenderInputs(reloaded, { ...scope, path }), /相对路径/);
  await assert.rejects(runBlender(reloaded, { operations: [{ action: 'python', name: 'invalid' }] }, new AbortController().signal), /建模操作/);
});

test('Blender exports editable scene pairs and FBX, imports project models and continues a prior scene', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'gamesparker-blender-model-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const settings = await host(directory);
  await settings.changeBlender({ enabled: true, executable: '' });
  if (!(await probeBlender(settings.blender())).available) { t.skip('Blender executable unavailable'); return; }
  const signal = AbortSignal.timeout(150_000);
  const first = await decodeBlenderResult(await runBlender(settings, {
    operations: [{ action: 'cube', name: 'Tower', scale: [1, 1, 2], color: [0.4,0.6,0.8], bevel: 0.05 }],
  }, signal));
  assert.match(modelSceneTerms(first.glb, 'model/gltf-binary')!, /Tower/);
  const original = { filename: 'original.blend', data: first.blend.toString('base64') };
  const exportResult = await runBlender(settings, { source: original, operations: [], exportFbx: true }, signal);
  assert(exportResult.fbx);
  const fbx = Buffer.from(exportResult.fbx, 'base64');
  assert.equal((await inspectMedia(fbx, 'Tower.fbx')).mime, 'model/fbx');
  const loadFbx = (bytes: Buffer) => loadModel({ mime: 'model/fbx', fileUrl: 'data:application/octet-stream;base64,' + bytes.toString('base64') }, signal);
  const model = await loadFbx(fbx);
  assert.equal(model.blenderFbx, true);
  const materials: MeshPhongMaterial[] = [];
  model.object.traverse(part => {
    if (part instanceof Mesh && part.material instanceof MeshPhongMaterial) materials.push(part.material);
  });
  assert.equal(materials.length, 1);
  const [phong] = materials;
  const preview = previewPhongMaterial(phong, model.blenderFbx);
  const gltf = JSON.parse(first.glb.toString('utf8', 20, 20 + first.glb.readUInt32LE(12)));
  const pbr = gltf.materials[0].pbrMetallicRoughness;
  assert(preview.color.toArray().every((channel, index) => Math.abs(channel - pbr.baseColorFactor[index]) < 1e-4));
  assert(Math.abs(preview.roughness - pbr.roughnessFactor) < 1e-4);

  const otherExporter = Buffer.from(fbx);
  const creator = 'Blender (stable FBX IO)';
  for (let offset = otherExporter.indexOf(creator); offset !== -1; offset = otherExporter.indexOf(creator, offset + creator.length)) {
    otherExporter.write('Other', offset);
  }
  const other = await loadFbx(otherExporter);
  assert.equal(other.blenderFbx, false);
  const genericPreview = previewPhongMaterial(phong, other.blenderFbx);
  assert.deepEqual(genericPreview.color.toArray(), phong.color.toArray());
  assert.equal(genericPreview.roughness, Math.sqrt(2 / (phong.shininess + 2)));
  const importedFbx = await decodeBlenderResult(await runBlender(settings, {
    source: { filename: 'Tower.fbx', data: exportResult.fbx }, operations: [],
  }, signal));
  assert.match(modelSceneTerms(importedFbx.glb, 'model/gltf-binary')!, /Tower/);
  const next = await decodeBlenderResult(await runBlender(settings, {
    source: { filename: 'prior.blend', data: first.blend.toString('base64') },
    operations: [{ action: 'modify', target: 'Tower', name: 'Gate', location: [2,0,0] }],
  }, signal));
  assert.match(modelSceneTerms(next.glb, 'model/gltf-binary')!, /Gate/);
  assert.notEqual(next.glbInfo.sha256, first.glbInfo.sha256);
  await writeFile(join(directory, 'skyline'), first.glb);
  const imported = await decodeBlenderResult(await runBlender(settings, {
    projectDirectory: directory, projectPath: 'skyline', operations: [],
  }, signal));
  assert.match(modelSceneTerms(imported.glb, 'model/gltf-binary')!, /Tower/);

  await writeFile(join(directory, 'marker.obj'), 'mtllib surface.mtl\no Sign\nv 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 0 1\nusemtl Panel\nf 1/1 2/2 3/3\n');
  await writeFile(join(directory, 'surface.mtl'), 'newmtl Panel\nKd 1 1 1\nmap_Kd albedo.png\n');
  await sharp({ create: { width: 4, height: 4, channels: 3, background: '#a23e08' } }).png().toFile(join(directory, 'albedo.png'));
  const textured = await decodeBlenderResult(await runBlender(settings, {
    projectDirectory: directory, projectPath: 'marker.obj', operations: [],
  }, signal));
  const scene = JSON.parse(textured.glb.toString('utf8', 20, 20 + textured.glb.readUInt32LE(12)));
  assert(scene.images.some((image: { bufferView?: number }) => typeof image.bufferView === 'number'));
  await rm(join(directory, 'albedo.png'));
  await assert.rejects(runBlender(settings, { projectDirectory: directory, projectPath: 'marker.obj', operations: [] }, signal),
    /依赖|贴图/);
  const connection = process.env.GAMESPARKER_TEST_DATABASE_URL;
  await t.test('paired and independent saves keep candidate notes and handle concurrent retry and filename collisions',
    { skip: !connection && 'Set GAMESPARKER_TEST_DATABASE_URL to a dedicated test database' }, async checks => {
      const schema = 'blender_test_' + randomUUID().replaceAll('-', '');
      const admin = new pg.Pool({ connectionString: connection });
      await admin.query('CREATE SCHEMA ' + schema);
      const url = new URL(connection!);
      url.searchParams.set('options', '-csearch_path=' + schema);
      const db = await openDatabase(url.href);
      const files = new FileObjects(join(directory, 'objects'));
      const actor = 'blender-test-' + randomUUID();
      try {
        const project = await createProject(db, files, actor, 'Blender save', 150 * 1024 ** 2);
        const chat = randomUUID(), runId = randomUUID(), other = randomUUID(), localRun = randomUUID(), separate = randomUUID();
        await db.query("INSERT INTO conversations(id,project_id,login,runner) VALUES($1,$2,$3,'pi')", [chat, project.id, actor]);
        const candidate = { filename: 'Tower.glb', bytes: first.glb.length, sha256: first.glbInfo.sha256,
          blendBytes: first.blend.length, blendSha256: first.blendInfo.sha256 };
        for (const run of [runId,other,localRun,separate]) await db.query("INSERT INTO agent_runs(id,conversation_id,runner,state,prompt,references_snapshot,blender_model)"
          + " VALUES($1,$2,'pi','succeeded','build','[]',$3)", [run, chat, candidate]);
        const image = await sharp({ create: { width: 8, height: 8, channels: 4, background: 'white' } }).png().toBuffer();
        const note = await createVisualNote(db, project.id, actor, { width: 8, height: 8, text: 'Shorten the tower', marks: [],
          source: 'front view', image: 'data:image/png;base64,' + image.toString('base64') }, { runId, kind: 'model' });
        const save = (run: string, stem = 'Tower') => saveBlenderAssets(db, files, project.id, actor, run, '', stem, first.glb, first.blend);
        const [one, two] = await Promise.all([save(runId), save(runId)]);
        assert.deepEqual(one, two);
        const notes = await db.query('SELECT visual_note_id FROM comments WHERE version_id=$1', [one.glb.versionId]);
        assert.deepEqual(notes.rows, [{ visual_note_id: note.id }]);
        const later = await createVisualNote(db, project.id, actor, { width: 8, height: 8, text: 'After saving', marks: [],
          source: 'side view', image: 'data:image/png;base64,' + image.toString('base64') }, { runId, kind: 'model' });
        assert.equal((await db.query('SELECT id FROM comments WHERE version_id=$1 AND visual_note_id=$2', [one.glb.versionId,later.id])).rowCount, 1);
        await assert.rejects(save(other), /同名/);
        assert.equal((await db.query('SELECT 1 FROM assets WHERE project_id=$1', [project.id])).rowCount, 2);
        assert.deepEqual(await files.read(first.glbInfo.sha256), first.glb);
        assert.deepEqual(await files.read(first.blendInfo.sha256), first.blend);
        await save(other, 'Tower copy');
        await assert.rejects(save(other,'Another filename'), /其他文件名/);

        const worker = new AgentWorker(db, files, readConfig({ DATABASE_URL: url.href, GAMESPARKER_DATA_DIR: directory }),
          settings, error => { throw error; });
        await mkdir(worker.directory(separate), { recursive: true });
        await writeFile(join(worker.directory(separate), 'model.glb'), first.glb);
        await writeFile(join(worker.directory(separate), 'model.blend'), first.blend);
        const run = await getRun(db, project.id, actor, separate);
        const source = await worker.saveBlender(run, project, actor, '', 'Editable tower', false, 'blend');
        assert.deepEqual(Object.keys(source), ['blend']);
        assert.equal((await db.query('SELECT 1 FROM assets WHERE project_id=$1', [project.id])).rowCount, 5);
        const fbxSaved = await worker.saveBlender(run, project, actor, '', 'Tower interchange', false, 'fbx');
        const prepared = await getRun(db, project.id, actor, separate);
        const fbxBytes = await worker.readBlender(prepared, 'fbx');
        assert.deepEqual(fbxBytes, await files.read(prepared.blenderModel!.fbx!.sha256));
        assert.deepEqual(fbxSaved, await worker.saveBlender(prepared, project, actor, '', 'Tower interchange', false, 'fbx'));
        const glbSave = () => worker.saveBlender(prepared, project, actor, '', 'Tower preview', false, 'glb');
        const [glbSaved, retried] = await Promise.all([glbSave(), glbSave()]);
        assert.deepEqual(glbSaved, retried);
        assert.deepEqual(glbSaved.blend, source.blend);
        assert.deepEqual(glbSaved.fbx, fbxSaved.fbx);
        const versions = [glbSaved.glb!.versionId, glbSaved.fbx!.versionId].sort();
        const attached = await createVisualNote(db, project.id, actor, { width: 8, height: 8, text: 'Use this view', marks: [],
          source: 'front view', image: 'data:image/png;base64,' + image.toString('base64') }, { runId: separate, kind: 'model' });
        const linked = await db.query('SELECT version_id FROM comments WHERE visual_note_id=$1 ORDER BY version_id', [attached.id]);
        assert.deepEqual(linked.rows.map(row => row.version_id), versions);
        await worker.stop();

        await db.query('UPDATE projects SET location=$2 WHERE id=$1', [project.id,
          { host: { kind: 'local' }, directory, svnUrl: null }]);
        // Another window scans the physical GLB during the short interval before the desktop confirms the pair.
        const physical = await saveAsset(db, files, { projectId: project.id, actor, folder: '', filename: 'Local.glb',
          bytes: first.glb, preservePath: true, operationId: randomUUID() });
        await assert.rejects(save(localRun,'Local'), /桌面客户端/);
        const adopted = await saveBlenderAssets(db, files, project.id, actor, localRun, '', 'Local', first.glb, first.blend, true);
        assert.equal(adopted.glb.versionId, physical.versionId);
        assert.equal((await db.query('SELECT 1 FROM assets WHERE project_id=$1', [project.id])).rowCount, 9);

        await checks.test('a tutorial sample with a desktop copy accepts model saves from that desktop', async () => {
          const sample = await createProject(db, files, actor, 'Sample save', 150 * 1024 ** 2);
          const sampleChat = randomUUID(), sampleRun = randomUUID();
          await db.query('UPDATE projects SET tutorial=true WHERE id=$1', [sample.id]);
          await db.query("INSERT INTO conversations(id,project_id,login,runner) VALUES($1,$2,$3,'pi')", [sampleChat, sample.id, actor]);
          await db.query("INSERT INTO agent_runs(id,conversation_id,runner,state,prompt,references_snapshot,blender_model)"
            + " VALUES($1,$2,'pi','succeeded','build','[]',$3)", [sampleRun, sampleChat, candidate]);
          const saveSample = (localWritten: boolean) =>
            saveBlenderFiles(db, files, sample.id, actor, sampleRun, '', 'Sample tower', [['fbx', fbx]], localWritten);
          await assert.rejects(saveSample(true), { statusCode: 409 });
          await db.query('UPDATE projects SET local_sample=true WHERE id=$1', [sample.id]);
          await assert.rejects(saveSample(false), /桌面客户端/);
          const saved = await saveSample(true);
          assert(saved.fbx);
          assert.deepEqual(await saveSample(true), saved);
        });

        await checks.test('confirmed model overwrites are scoped to the selected directory, filename and version', async () => {
          const target = await createProject(db, files, actor, 'Model overwrite', 150 * 1024 ** 2);
          const conversation = randomUUID();
          const hostedRun = randomUUID(), localOverwriteRun = randomUUID();
          await db.query("INSERT INTO conversations(id,project_id,login,runner) VALUES($1,$2,$3,'pi')", [conversation, target.id, actor]);
          for (const id of [hostedRun, localOverwriteRun]) await db.query(`INSERT INTO agent_runs(id,conversation_id,runner,state,prompt,references_snapshot,blender_model)
            VALUES($1,$2,'pi','succeeded','build','[]',$3)`, [id, conversation, candidate]);

          const filename = 'Tower.GLB';
          const folder = 'models/exports';
          const create = (folder: string) => saveAsset(db, files, { projectId: target.id, actor, folder,
            filename, bytes: first.glb, operationId: randomUUID(), createOnly: true });
          const original = await create(folder);
          const rootFile = await create('');
          const approved = { ...original, filename, sha256: first.glbInfo.sha256 };
          const save = (directory: string, overwrite?: typeof approved) => saveBlenderFiles(db, files, target.id, actor, hostedRun,
            directory, 'tower', [['glb', next.glb]], false, overwrite);
          await assert.rejects(save(folder), /同名/);
          await assert.rejects(save('', approved), /已变更/);
          await assert.rejects(save(folder, { ...approved, filename: 'tower.glb' }), /已变更/);
          await assert.rejects(save(folder, { ...approved, sha256: next.glbInfo.sha256 }), /已变更/);
          await assert.rejects(save(folder, { ...approved, versionId: rootFile.versionId }), /已变更/);
          const updated = await save(folder, approved);
          assert.equal(updated.glb?.assetId, original.assetId);
          assert.notEqual(updated.glb?.versionId, original.versionId);
          assert.deepEqual((await db.query(`SELECT v.id,v.ordinal,v.filename,v.base_id,v.sha256 FROM asset_versions v
            WHERE v.asset_id=$1 ORDER BY ordinal`, [original.assetId])).rows, [
            { id: original.versionId, ordinal: 1, filename, base_id: null, sha256: first.glbInfo.sha256 },
            { id: updated.glb?.versionId, ordinal: 2, filename, base_id: original.versionId, sha256: next.glbInfo.sha256 },
          ]);
          assert.deepEqual(await files.read(first.glbInfo.sha256), first.glb);
          assert.deepEqual(await files.read(next.glbInfo.sha256), next.glb);
          assert.deepEqual(await save(folder, approved), updated);
          assert.equal((await db.query('SELECT latest_id FROM assets WHERE id=$1', [rootFile.assetId])).rows[0].latest_id, rootFile.versionId);
          await assert.rejects(saveBlenderFiles(db, files, target.id, actor, localOverwriteRun, folder, 'Tower',
            [['glb', first.glb]], false, approved), /已变更/);

          const sourceName = 'Tower.BLEND';
          const source = await saveAsset(db, files, { projectId: target.id, actor, folder, filename: sourceName,
            bytes: first.blend, operationId: randomUUID(), createOnly: true });
          const savedSource = await saveBlenderFiles(db, files, target.id, actor, hostedRun, folder, 'Tower', [['blend', next.blend]], false,
            { ...source, filename: sourceName, sha256: first.blendInfo.sha256 });
          assert.equal(savedSource.blend?.assetId, source.assetId);
          assert.notEqual(savedSource.blend?.versionId, source.versionId);

          await db.query('UPDATE projects SET location=$2 WHERE id=$1', [target.id,
            { host: { kind: 'local' }, directory, svnUrl: null }]);
          const indexed = await saveAsset(db, files, { projectId: target.id, actor, folder: '', filename,
            bytes: next.glb, operationId: randomUUID(), base: rootFile });
          const saved = await saveBlenderFiles(db, files, target.id, actor, localOverwriteRun, '', 'Tower', [['glb', next.glb]], true,
            { ...rootFile, filename, sha256: first.glbInfo.sha256 });
          assert.deepEqual(saved.glb, { assetId: rootFile.assetId, versionId: indexed.versionId });
        });
      } finally {
        await db.end();
        await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
        await admin.end();
      }
    });
});
