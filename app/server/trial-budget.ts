import type pg from 'pg';
import type { ReferenceSnapshot, TrialStatus } from '../shared/contracts.ts';
import { AppError } from './config.ts';
import type { Config } from './config.ts';
import { transaction } from './database.ts';
import type { Executor } from './database.ts';
import { storedAttachmentBytes } from './agent-attachments.ts';

export const trialUploadBytes = 12 * 1024 ** 2;
export const trialStageBytes = 12 * 1024 ** 2;
export const versionObjectBytes = `COALESCE((SELECT SUM(f.bytes) FROM file_objects f WHERE EXISTS (
  SELECT 1 FROM asset_versions v JOIN assets a ON a.id=v.asset_id WHERE v.sha256=f.sha256 AND a.project_id=$1)),0)`;
export const reservedStageBytes = `COALESCE((SELECT SUM(r.stage_bytes) FROM agent_runs r
  JOIN conversations c ON c.id=r.conversation_id WHERE c.project_id=$1),0)
  + COALESCE((SELECT SUM(octet_length(c.pi_session)) FROM conversations c WHERE c.project_id=$1),0)
  + ${storedAttachmentBytes}
  + COALESCE((SELECT SUM(octet_length(image)) FROM visual_notes WHERE project_id=$1),0)`;
const versionCount = `(SELECT count(*)::integer FROM asset_versions v JOIN assets a ON a.id=v.asset_id WHERE a.project_id=$1)`;
const modelCount = `(SELECT count(*)::integer FROM trial_model_calls WHERE project_id=$1)`;
const unstartedRuns = `(SELECT count(*)::integer FROM agent_runs r JOIN conversations c ON c.id=r.conversation_id
  WHERE c.project_id=$1 AND r.state IN ('queued','running')
    AND ($2::uuid IS NULL OR r.id<>$2) AND NOT EXISTS (SELECT 1 FROM trial_model_calls WHERE run_id=r.id))`;

type Budget = {
  alive: boolean; state: TrialStatus['state']; expiresAt: string; exportUntil: string;
  used: number; limit: number; versions: number; versionLimit: number; calls: number; reserved: number; modelLimit: number;
};

async function budget(db: Executor, projectId: string, current?: string) {
  return (await db.query<Budget>(`SELECT t.status='active' AND t.expires_at>clock_timestamp() AS alive,
    CASE WHEN t.status='active' AND t.expires_at<=clock_timestamp() THEN 'expired_readonly' ELSE t.status END AS state,
    t.expires_at AS "expiresAt", t.export_until AS "exportUntil",
    (${versionObjectBytes}+${reservedStageBytes})::float8 AS used, p.quota_bytes::float8 AS "limit",
    ${versionCount} AS versions,t.version_limit AS "versionLimit",
    ${modelCount} AS calls,${unstartedRuns} AS reserved,t.model_limit AS "modelLimit"
    FROM trial_workspaces t JOIN projects p ON p.id=t.project_id WHERE p.id=$1`, [projectId, current ?? null])).rows[0];
}

export function trialDefaults(config: Config): TrialStatus {
  const trial = config.trial!;
  return { state: 'ready', activeMinutes: trial.activeMinutes, exportMinutes: trial.exportMinutes,
    bytes: { used: 0, limit: config.quota }, versions: { used: 0, limit: trial.versions },
    modelCalls: { used: 0, reserved: 0, limit: trial.modelCalls } };
}

export async function trialStatus(db: Executor, projectId: string, config: Config): Promise<TrialStatus> {
  const row = await budget(db, projectId);
  if (!row) throw new AppError(410, '试用项目已回收。');
  return { ...trialDefaults(config), state: row.state, expiresAt: row.expiresAt, exportUntil: row.exportUntil,
    bytes: { used: row.used, limit: row.limit }, versions: { used: row.versions, limit: row.versionLimit },
    modelCalls: { used: row.calls, reserved: row.reserved, limit: row.modelLimit } };
}

function requireActive(row: Budget | undefined) {
  if (!row?.alive) throw new AppError(409, '试用已到期，导出期限内可继续查看和下载。');
  return row;
}

// The caller holds the project row lock so simultaneous writes share the same budget.
export async function requireTrialVersions(db: Executor, projectId: string, versions: number) {
  const row = requireActive(await budget(db, projectId));
  if (row.versions + versions > row.versionLimit) throw new AppError(409, '试用的素材版本额度已用完。');
}

export async function reserveTrialRun(db: Executor, projectId: string, references: ReferenceSnapshot[]) {
  const row = requireActive(await budget(db, projectId));
  if (row.calls + row.reserved >= row.modelLimit) throw new AppError(429, '试用的 AI 调用额度已用完。');
  const active = await db.query(`SELECT 1 FROM agent_runs r JOIN conversations c ON c.id=r.conversation_id
    WHERE c.project_id=$1 AND r.state IN ('queued','running') LIMIT 1`, [projectId]);
  if (active.rowCount) throw new AppError(409, '这个试用项目还有任务在排队或运行。');
  const referenceBytes = references.reduce((sum, item) => sum + item.version.bytes, 0);
  if (referenceBytes > trialUploadBytes) throw new AppError(413, '试用任务引用和附件合计上限为 12 MiB。');
  const reserve = trialStageBytes + referenceBytes;
  const attachmentBytes = references.filter(item => item.external && !item.attachmentRunId).reduce((sum, item) => sum + item.version.bytes, 0);
  if (row.used + reserve + attachmentBytes > row.limit) throw new AppError(409, '试用存储空间不足，无法预留模型输出。');
  return reserve;
}

export type ModelCallKind = 'pi' | 'translation' | 'image' | 'tag';
export type ChargeModel = (kind: ModelCallKind) => Promise<void>;

export async function chargeTrialModel(pool: pg.Pool, projectId: string, kind: ModelCallKind, runId?: string) {
  await transaction(pool, async db => {
    await db.query('SELECT id FROM projects WHERE id=$1 FOR UPDATE', [projectId]);
    const row = requireActive(await budget(db, projectId, runId));
    if (runId) {
      const run = await db.query("SELECT 1 FROM agent_runs WHERE id=$1 AND state='running' FOR UPDATE", [runId]);
      if (!run.rowCount) throw new AppError(409, '任务已停止。');
    }
    if (row.calls + row.reserved >= row.modelLimit) throw new AppError(429, '试用的 AI 调用额度已用完。');
    await db.query('INSERT INTO trial_model_calls(project_id,run_id,kind) VALUES ($1,$2,$3)', [projectId, runId ?? null, kind]);
  });
}
