import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { AgentOutput, Candidate, Reference, ReferenceSnapshot } from '../shared/contracts.ts';
import { formatForFilename, imageMimes } from '../shared/media.ts';
import { conversationHistory, visibleHistoryRuns } from './agent-history.ts';
import { allowsOutputWrite, directedOutputTargets, mayPublishFinalOutputs, mayUpdateOutput, outputFilename,
  publishLegacyImage, publishLibraryOutput, resolveLibrarySave, type LibraryPublishScope, type LibrarySaveRequest, type LibrarySaveTarget } from './agent-library-save.ts';
import { outputDirectory, readOutputFile } from './agent-outputs.ts';
import type { AgentStage } from './agent-stage.ts';
import { AppError } from './config.ts';
import type { FileObjects } from './files.ts';

interface LocatedOutput { runId: string; key: string; output: AgentOutput; legacy: boolean }
export interface OutputDestination { outputId: string; folder: string; filename?: string; base?: Reference }
type ExistingAsset = Reference & { filename: string; folder: string; mime: string; fromConversation: boolean };
const nameKey = (name: string) => name.normalize('NFC').toLowerCase();

function payload(output: AgentOutput) {
  if (output.kind === 'game') return output.game;
  if (output.kind === 'model') return output.model;
  if (output.kind === 'file') return output.file;
  return output.image;
}

function summary({ runId, key, output }: LocatedOutput) {
  const { sha256, bytes, saved } = payload(output);
  const source = outputFilename(output);
  const filename = saved ? output.librarySave?.filename ?? source : source;
  return { outputId: key, runId, kind: output.kind, filename, sourceFilename: source !== filename ? source : undefined, bytes, sha256,
    folder: output.librarySave?.folder, saved, temporary: output.temporary, error: output.librarySave?.error };
}

// Older runs keep one candidate of each kind on the run itself. Qualify their
// IDs with the kind so a single turn's game and model are independently addressable.
const historyOutputs = `${conversationHistory}, visible AS (
  SELECT r.id,r.created_at,r.state,r.candidate,r.html_game,r.blender_model ${visibleHistoryRuns}
) SELECT r.id AS "runId",entry.key,entry.output,entry.legacy FROM visible r
CROSS JOIN LATERAL (
  SELECT o.id::text AS key,o.data AS output,o.position,false AS legacy FROM agent_outputs o WHERE o.run_id=r.id
  UNION ALL
  SELECT 'legacy:' || old.kind || ':' || r.id::text,jsonb_build_object('id',r.id,'kind',old.kind,old.kind,old.item,
    'librarySave',old.item->'librarySave'),old.ord,true
  FROM (VALUES ('image',r.candidate,0),('game',r.html_game,-1),('model',r.blender_model,-2)) old(kind,item,ord)
  WHERE r.state='succeeded' AND old.item IS NOT NULL AND old.item<>'null'::jsonb
) entry WHERE ($4::text IS NULL OR entry.key=$4) AND ($5::uuid IS NULL OR r.id=$5)
ORDER BY r.created_at DESC,r.id DESC,entry.position DESC LIMIT $6 OFFSET $7`;

export function generatedAssets(pool: pg.Pool, files: FileObjects, scope: LibraryPublishScope, conversationId: string,
  stage: AgentStage, runDirectory: (id: string) => string, userInstructions: () => Promise<string>, signal: AbortSignal) {
  const current = (output: AgentOutput): LocatedOutput => ({ runId: scope.runId, key: output.id, output, legacy: false });
  const historical = async (key: string | null, run: string | null, limit: number, offset: number) =>
    (await pool.query<LocatedOutput>(historyOutputs, [scope.projectId, scope.actor, conversationId, key, run, limit, offset])).rows;
  async function locate(key: string) {
    const now = stage.outputs.find(output => output.id === key);
    if (now) return current(now);
    const [prior] = await historical(key, null, 1, 0);
    if (!prior) throw new AppError(404, '当前会话中找不到这个生成结果。');
    return prior;
  }
  const pinned = new Map<string, string>();
  const explicitlyHandled = new Set<string>();
  function sourceFormat(output: AgentOutput, filename?: string) {
    return output.kind === 'image' && filename && imageMimes.includes(formatForFilename(filename)?.[1] ?? '')
      ? filename : outputFilename(output);
  }

  async function save(input: OutputDestination) {
    signal.throwIfAborted();
    const found = await locate(input.outputId);
    const { output, runId, legacy, key } = found;
    const prompt = await userInstructions();
    const allowed = input.base ? mayUpdateOutput(prompt) : mayPublishFinalOutputs(prompt) && runId === scope.runId;
    if (!allowed && !allowsOutputWrite(prompt, Boolean(input.base))) throw new AppError(400, '请先确认本轮需要保存或覆盖生成结果。');
    const name = sourceFormat(output, input.filename);
    const destinations = directedOutputTargets(prompt, Boolean(input.base));
    const target = resolveLibrarySave(destinations.length ? destinations : [{}], name, output.kind === 'model', input);
    if (!target) throw new AppError(400, '目标与用户指定的路径或生成文件的格式不匹配。');
    explicitlyHandled.add(key);
    const next = await publishLibraryOutput(pool, files, { ...scope, ...(scope.runId !== runId && { sourceRunId: runId }) },
      runDirectory(runId), output, { ...target, base: input.base, numberOnConflict: !input.base && !input.filename && !destinations.some(item => item.filename) },
      signal, Boolean(input.base || destinations.some(item => item.filename)), legacy);
    // A failed retry must not relabel an already saved item with its unsuccessful destination.
    if (next.librarySave?.error && output.librarySave && payload(output).saved) {
      next.librarySave = { ...output.librarySave, error: next.librarySave.error };
    }
    if (runId === scope.runId) {
      const index = stage.outputs.findIndex(item => item.id === key);
      stage.outputs[index] = next;
    } else if (legacy) {
      const field = output.kind === 'image' ? 'candidate' : output.kind === 'game' ? 'html_game' : 'blender_model';
      await pool.query(`UPDATE agent_runs SET ${field}=${field} || $2::jsonb WHERE id=$1`, [runId,
        JSON.stringify({ saved: payload(next).saved, librarySave: next.librarySave })]);
    } else {
      // Only merge save metadata. Other requests can export formats or add notes while this tool runs.
      await pool.query(`UPDATE agent_outputs SET data=jsonb_set(data || $3::jsonb,ARRAY[$4::text],
        (data->$4) || CASE WHEN $5::jsonb IS NULL THEN '{}'::jsonb ELSE
        jsonb_build_object('saved',COALESCE(data->$4->'saved','{}'::jsonb) || $5::jsonb) END)
        WHERE run_id=$1 AND id=$2`, [runId, key, JSON.stringify({ librarySave: next.librarySave }), output.kind,
        JSON.stringify(payload(next).saved) ?? null]);
    }
    const result = summary({ ...found, output: next });
    return result.error ? { ...result, saved: undefined } : result;
  }

  async function finish(candidate: Candidate | null, imageEdit = false) {
    signal.throwIfAborted();
    const prompt = await userInstructions();
    if (!mayPublishFinalOutputs(prompt)) return { candidate, changed: false };
    const latest = new Map<string, AgentOutput>();
    for (const output of stage.outputs) {
      if (!output.temporary) latest.set(nameKey(outputFilename(output)), output);
    }
    const namedUpdates = directedOutputTargets(prompt, true);
    const creations = directedOutputTargets(prompt, false);
    const single = latest.size + Number(Boolean(candidate)) === 1;
    const updating = mayUpdateOutput(prompt, imageEdit);
    const { rows: assets } = updating ? await pool.query<ExistingAsset>(`SELECT a.id AS "assetId",v.id AS "versionId",a.folder,v.filename,
      COALESCE(v.mime,f.mime) AS mime,EXISTS (SELECT 1 FROM agent_runs p WHERE p.conversation_id=$2
      AND p.id::text=v.provenance->>'runId') AS "fromConversation"
      FROM assets a JOIN asset_versions v ON v.id=a.latest_id JOIN file_objects f ON f.sha256=v.sha256
      WHERE a.project_id=$1 AND a.deleted_at IS NULL AND NOT a.host_missing`, [scope.projectId, conversationId]) : { rows: [] };
    const byId = new Map(assets.map(asset => [asset.assetId, asset]));
    const byPath = (request: LibrarySaveRequest) => assets.filter(asset =>
      request.filename && (request.folder === undefined || asset.folder === request.folder) && nameKey(asset.filename) === nameKey(request.filename));

    function targetFor(name: string, type: 'image' | 'model' | 'file' | 'game', source?: Reference): LibrarySaveTarget | undefined {
      if (updating && !source && !creations.length && !namedUpdates.length) {
        const pinned = stage.references.filter(ref => !ref.external && !ref.candidateRunId && nameKey(ref.version.filename) === nameKey(name));
        const previous = assets.filter(asset => asset.fromConversation && nameKey(asset.filename) === nameKey(name));
        if (pinned.length > 1 || !pinned.length && previous.length > 1) return;
        source = pinned[0] ?? previous[0];
      }
      const sourceAsset = source && byId.get(source.assetId);
      const named = namedUpdates.filter(item => single || item.filename && (
        nameKey(item.filename) === nameKey(name) || sourceAsset && nameKey(item.filename) === nameKey(sourceAsset.filename)
          && (item.folder === undefined || item.folder === sourceAsset.folder)));
      if (updating && (named.length || source && !creations.length && !namedUpdates.length)) {
        const targets = named.flatMap(byPath);
        const asset = named.length ? targets.length === 1 ? targets[0] : undefined : sourceAsset;
        if (!asset) return;
        const format = type === 'image' && imageMimes.includes(asset.mime) ? asset.filename : name;
        const target = resolveLibrarySave([{ folder: asset.folder, filename: asset.filename }], format, type === 'model', undefined, true);
        if (target) return { ...target, base: { assetId: asset.assetId,
          versionId: source?.assetId === asset.assetId ? source.versionId : asset.versionId } };
        return;
      }
      if (namedUpdates.length && updating && !creations.length) return;
      const matched = creations.filter(item => single || !item.filename || nameKey(item.filename) === nameKey(name));
      const requests = creations.length ? matched : [{}];
      const destination = requests.length === 1 ? requests[0].filename : undefined;
      const format = type === 'image' && destination && imageMimes.includes(formatForFilename(destination)?.[1] ?? '') ? destination : name;
      const target = resolveLibrarySave(requests, format, type === 'model', undefined, single);
      if (target) return { ...target, numberOnConflict: !requests.some(item => item.filename) };
    }

    let changed = false;
    const failure = (name: string) => ({ folder: '', filename: name, error: '无法确定唯一的保存位置，请让 Agent 按准确路径重试。' });
    const writes = new Map<string, { index: number; output: AgentOutput; name: string; target?: LibrarySaveTarget }>();
    for (const [index, output] of stage.outputs.entries()) {
      signal.throwIfAborted();
      const name = outputFilename(output);
      if (latest.get(nameKey(name)) !== output || explicitlyHandled.has(output.id) || payload(output).saved) continue;
      const source = output.kind === 'game' ? output.game.basedOn : output.kind === 'image' ? output.image.source : undefined;
      const target = targetFor(name, output.kind, source);
      // Native image generation and HTML experimentation can submit several names
      // for an edit. Only write the last result for that exact library asset.
      writes.set(target?.base ? 'base:' + target.base.assetId : output.id, { index, output, name, target });
    }
    for (const { index, output, name, target } of writes.values()) {
      signal.throwIfAborted();
      const saved = target ? await publishLibraryOutput(pool, files, scope, stage.directory, output, target, signal,
        Boolean(target.base || creations.some(item => item.filename === target.filename))) : { ...output, librarySave: failure(name) };
      stage.outputs[index] = saved;
      changed ||= Boolean(payload(saved).saved && (saved.kind !== 'model' || Object.keys(saved.model.saved!).length));
    }
    if (candidate) {
      signal.throwIfAborted();
      const filename = candidate.filename ?? `图像-${scope.runId.slice(0, 8)}.png`;
      const target = targetFor(filename, 'image', candidate.source);
      if (target?.base && writes.has('base:' + target.base.assetId)) return { candidate: null, changed };
      const saved = target ? await publishLegacyImage(pool, files, scope, stage.directory, candidate.sha256, target)
        : { librarySave: failure(filename) };
      candidate = { ...candidate, ...saved, filename };
      changed ||= Boolean(candidate.saved);
    }
    return { candidate, changed };
  }

  return {
    finish,
    async list(offset: number, runId?: string) {
      const now = runId && runId !== scope.runId ? [] : [...stage.outputs].reverse().map(current);
      const page = now.slice(offset, offset + 33);
      if (page.length < 33 && runId !== scope.runId) {
        page.push(...await historical(null, runId ?? null, 33 - page.length, Math.max(0, offset - now.length)));
      }
      return { outputs: page.slice(0, 32).map(summary), nextOffset: page.length > 32 ? offset + 32 : undefined };
    },
    async pin(key: string) {
      const previous = pinned.get(key);
      if (previous) return previous;
      const { output, legacy, runId } = await locate(key);
      const directory = legacy ? runDirectory(runId) : outputDirectory(runDirectory(runId), output.id);
      const stagedName = { game: 'game.html', image: 'candidate.png', file: 'file', model: 'model.glb' }[output.kind];
      const filename = outputFilename(output);
      const data = payload(output);
      const versionId = legacy ? randomUUID() : output.id;
      const ref: ReferenceSnapshot = { assetId: runId, versionId, candidateRunId: runId, candidateOutputId: legacy ? undefined : output.id,
        name: filename, comments: [], version: { id: versionId, ordinal: 1, baseId: null, state: 'draft', filename,
          mime: formatForFilename(filename)![1], bytes: data.bytes, sha256: data.sha256,
          width: 'width' in data ? data.width : 0, height: 'height' in data ? data.height : 0,
          alpha: 'alpha' in data && data.alpha, author: 'Agent', note: '', createdAt: '', fileUrl: '' } };
      await stage.pinLibraryAsset(ref, { read: () => readOutputFile(directory, stagedName, data.sha256) }, signal);
      pinned.set(key, versionId);
      return versionId;
    },
    save,
  };
}
