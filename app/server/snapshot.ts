import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import pg from 'pg';
import { z } from 'zod';
import type { AgentOutput, ImageGeneration } from '../shared/contracts.ts';
import { readConfig } from './config.ts';
import { originalImageName } from './files.ts';

const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const runDirectory = z.uuid();
const relativeFile = z.string().refine(value =>
  /^objects\/[a-f0-9]{2}\/[a-f0-9]{64}$/.test(value) ||
  /^agent-runs\/[a-f0-9-]{36}\/(?:candidate\.png|game\.html|model\.(?:glb|fbx|blend)|original-image(?:-[1-3])?)$/.test(value) ||
  /^agent-runs\/[a-f0-9-]{36}\/outputs\/[a-f0-9-]{36}\/(?:file|candidate\.png|game\.html|model\.(?:glb|fbx|blend)|original-image(?:-[1-3])?)$/.test(value));
const fileEntry = z.object({ file: relativeFile, hash: sha256 });
const manifestSchema = z.object({
  schema: z.literal('gamesparker.snapshot.v1'),
  createdAt: z.iso.datetime(),
  dump: sha256,
  files: z.array(fileEntry),
});

async function digest(path: string) {
  if (!(await lstat(path)).isFile()) throw new Error('Snapshot requires a regular file: ' + path);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function assertHash(path: string, expected: string) {
  if (await digest(path) !== expected) throw new Error('File verification failed: ' + path);
}

async function expectedFiles(db: pg.Pool) {
  const invalid = await db.query(`SELECT a.id FROM assets a WHERE NOT EXISTS (
    SELECT 1 FROM asset_versions v WHERE v.id=a.latest_id AND v.asset_id=a.id
  ) OR (a.published_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM asset_versions v WHERE v.id=a.published_id AND v.asset_id=a.id AND v.published_at IS NOT NULL
  )) LIMIT 1`);
  if (invalid.rowCount) throw new Error('Asset current/published version pointers are inconsistent.');
  const objects = (await db.query<{ sha256: string }>('SELECT sha256 FROM file_objects WHERE stored')).rows;
  const runs = (await db.query<{ id: string; candidate_hash: string | null; game_hash: string | null; glb_hash: string | null; fbx_hash: string | null; blend_hash: string | null; image_generation: ImageGeneration | null }>(
    `SELECT id, CASE WHEN state='succeeded' THEN candidate->>'sha256' END AS candidate_hash,to_jsonb(r)->'html_game'->>'sha256' AS game_hash,
      to_jsonb(r)->'blender_model'->>'sha256' AS glb_hash,to_jsonb(r)->'blender_model'->>'blendSha256' AS blend_hash,
      to_jsonb(r)#>>'{blender_model,fbx,sha256}' AS fbx_hash,image_generation
     FROM agent_runs r WHERE candidate IS NOT NULL OR image_generation IS NOT NULL OR to_jsonb(r)->'html_game'->>'sha256' IS NOT NULL OR to_jsonb(r)->'blender_model'->>'sha256' IS NOT NULL`)).rows;
  const files = objects.map(({ sha256: hash }) => ({ file: 'objects/' + hash.slice(0, 2) + '/' + hash, hash }));
  for (const { id, candidate_hash, game_hash, glb_hash, fbx_hash, blend_hash, image_generation } of runs) {
    const dir = 'agent-runs/' + runDirectory.parse(id) + '/';
    if (candidate_hash) files.push({ file: dir + 'candidate.png', hash: candidate_hash });
    if (game_hash) files.push({ file: dir + 'game.html', hash: game_hash });
    if (glb_hash) files.push({ file: dir + 'model.glb', hash: glb_hash });
    if (fbx_hash) files.push({ file: dir + 'model.fbx', hash: fbx_hash });
    if (blend_hash) files.push({ file: dir + 'model.blend', hash: blend_hash });
    if (image_generation) {
      for (const image of [image_generation, ...image_generation.previous ?? []]) {
        files.push({ file: dir + originalImageName(image.attempt), hash: image.original.sha256 });
      }
    }
  }
  const registered = (await db.query<{ exists: boolean }>("SELECT to_regclass('agent_outputs') IS NOT NULL AS exists")).rows[0].exists;
  if (registered) {
    const outputs = (await db.query<{ run_id: string; id: string; data: AgentOutput }>('SELECT run_id,id,data FROM agent_outputs')).rows;
    for (const { run_id, id, data } of outputs) {
      const dir = 'agent-runs/' + runDirectory.parse(run_id) + '/outputs/' + runDirectory.parse(id) + '/';
      if (data.kind === 'image') {
        files.push({ file: dir + 'candidate.png', hash: data.image.sha256 });
        for (const attempt of [data.generation, ...data.generation.previous ?? []]) {
          files.push({ file: dir + originalImageName(attempt.attempt), hash: attempt.original.sha256 });
        }
      } else if (data.kind === 'game') files.push({ file: dir + 'game.html', hash: data.game.sha256 });
      else if (data.kind === 'file') files.push({ file: dir + 'file', hash: data.file.sha256 });
      else {
        files.push({ file: dir + 'model.glb', hash: data.model.sha256 }, { file: dir + 'model.blend', hash: data.model.blendSha256 });
        if (data.model.fbx) files.push({ file: dir + 'model.fbx', hash: data.model.fbx.sha256 });
      }
    }
  }
  const validated = z.array(fileEntry).parse(files);
  if (new Set(validated.map(item => item.file)).size !== validated.length) throw new Error('Duplicate file paths in database.');
  return validated.sort((left, right) => left.file.localeCompare(right.file));
}

async function verifiedManifest(folder: string) {
  const manifest = manifestSchema.parse(JSON.parse(await readFile(join(folder, 'snapshot.json'), 'utf8')));
  if (new Set(manifest.files.map(item => item.file)).size !== manifest.files.length) throw new Error('Duplicate file paths in snapshot.');
  await assertHash(join(folder, 'database.dump'), manifest.dump);
  for (const item of manifest.files) await assertHash(join(folder, 'files', item.file), item.hash);
  return manifest;
}

async function copyVerified(source: string, target: string, hash: string) {
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  await copyFile(source, target, constants.COPYFILE_EXCL);
  await assertHash(target, hash);
}

async function run() {
  const command = z.enum(['idle', 'capture', 'verify-files', 'restore']).parse(process.argv[2]);
  const folder = resolve(process.argv[3] ?? '.');
  if (command === 'verify-files') {
    const manifest = await verifiedManifest(folder);
    console.log('Verified snapshot dump and', manifest.files.length, 'files.');
    return;
  }
  const config = readConfig(process.env);
  const db = new pg.Pool({ connectionString: config.databaseUrl, max: 2, connectionTimeoutMillis: 5000, statement_timeout: 20_000 });
  try {
    if (command === 'idle') {
      const result = await db.query(`SELECT
        EXISTS(SELECT 1 FROM agent_runs WHERE state IN ('running','queued'))
        OR EXISTS(SELECT 1 FROM tag_jobs WHERE state='running') AS busy`);
      if (result.rows[0].busy) throw new Error('GameSparker has active model tasks. Wait for them to finish before backup.');
      return;
    }
    const files = await expectedFiles(db);
    if (command === 'capture') {
      const dump = await digest(join(folder, 'database.dump'));
      for (const item of files) {
        const source = join(config.dataDir, item.file);
        await assertHash(source, item.hash);
        await copyVerified(source, join(folder, 'files', item.file), item.hash);
      }
      const result = { schema: 'gamesparker.snapshot.v1', createdAt: new Date().toISOString(), dump, files };
      await writeFile(join(folder, 'snapshot.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      console.log('Backed up database and', files.length, 'verified files.');
    } else {
      const manifest = await verifiedManifest(folder);
      const hashes = new Map(manifest.files.map(item => [item.file, item.hash]));
      if (files.length !== hashes.size || files.some(item => hashes.get(item.file) !== item.hash)) {
        throw new Error('Restored database does not match the snapshot file index.');
      }
      for (const item of files) await copyVerified(join(folder, 'files', item.file), join(config.dataDir, item.file), item.hash);
      console.log('Restored and verified database version pointers and', files.length, 'files.');
    }
  } finally { await db.end(); }
}

await run();
