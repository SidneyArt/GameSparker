import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentOutput, AgentRun } from '../shared/contracts.ts';
import type { CandidateKind } from '../shared/visual-annotations.ts';
import { AppError } from './config.ts';
import type { Executor } from './database.ts';
import { sha256 } from './files.ts';

export function outputDirectory(directory: string, id: string) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) throw new Error('Invalid Agent output identifier.');
  return join(directory, 'outputs', id);
}

export function findOutput<K extends CandidateKind>(outputs: AgentOutput[] | undefined, kind: K, id?: string) {
  return outputs?.findLast((item): item is Extract<AgentOutput, { kind: K }> => item.kind === kind && (!id || item.id === id));
}

export async function readOutputFile(directory: string, filename: string, digest: string) {
  const bytes = await readFile(join(directory, filename));
  if (sha256(bytes) !== digest) throw new AppError(409, '候选文件校验失败，请重新打开。');
  return bytes;
}

export const outputFields = `COALESCE((SELECT jsonb_agg(o.data ORDER BY o.position) FROM agent_outputs o WHERE o.run_id=r.id), '[]'::jsonb) AS outputs`;

export const savedAssetFields = `COALESCE((SELECT jsonb_agg(to_jsonb(saved) ORDER BY saved.filename, saved.folder) FROM (
  SELECT DISTINCT ON (v.asset_id) v.asset_id AS "assetId",v.id AS "versionId",v.filename,a.folder,COALESCE(v.mime,f.mime) AS mime
  FROM asset_versions v JOIN assets a ON a.id=v.asset_id JOIN file_objects f ON f.sha256=v.sha256
  WHERE v.provenance ? 'runId' AND v.provenance->>'runId'=r.id::text AND a.deleted_at IS NULL
  ORDER BY v.asset_id,v.ordinal DESC
) saved), '[]'::jsonb) AS "savedAssets"`;

export function appendOutputs(db: Executor, runId: string, outputs: AgentOutput[]) {
  return db.query(`INSERT INTO agent_outputs(id,run_id,position,data)
    SELECT (item->>'id')::uuid,$1,(existing.last+position)::integer,item
    FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS items(item,position)
    CROSS JOIN (SELECT COALESCE(MAX(position),0) AS last FROM agent_outputs WHERE run_id=$1) existing`,
  [runId, JSON.stringify(outputs)]);
}

export function outputFor<K extends CandidateKind>(run: AgentRun, kind: K, id: string) {
  const output = findOutput(run.outputs, kind, id);
  if (!output) throw new AppError(404, '找不到此候选文件。');
  return output;
}

export function selectOutput<K extends CandidateKind>(run: AgentRun, kind: K, id?: string) {
  if (id) return outputFor(run, kind, id);
  const legacy = { image: run.candidate, model: run.blenderModel, game: run.htmlGame, file: undefined }[kind];
  return legacy ? undefined : findOutput(run.outputs, kind);
}

export function updateOutputField(db: Executor, runId: string, outputId: string, key: 'image' | 'model' | 'game' | 'file',
  field: 'saved' | 'fbx', value: unknown) {
  return db.query(`UPDATE agent_outputs SET data=jsonb_set(data,ARRAY[$3,$4]::text[],$5::jsonb)
    WHERE run_id=$1 AND id=$2 AND data->>'kind'=$3`, [runId, outputId, key, field, JSON.stringify(value)]);
}
