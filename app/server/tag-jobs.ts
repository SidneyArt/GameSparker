import sharp from 'sharp';
import type pg from 'pg';
import type { ProjectLocation } from '../shared/contracts.ts';
import { AppError } from './config.ts';
import type { FileObjects } from './files.ts';
import { transaction } from './database.ts';
import { listTags } from './library.ts';
import { chargeTrialModel } from './trial-budget.ts';
import { imageMimes } from '../shared/media.ts';

export type ClassifyTags = (location: ProjectLocation | null, image: Buffer, labels: string[], signal: AbortSignal, projectId: string) => Promise<number[]>;

interface TagJob { location: ProjectLocation | null; versionId: string; assetId: string; projectId: string; sha256: string; revision: number; expiresAt: Date | null }

export async function runTagJob(pool: pg.Pool, files: FileObjects, classify: ClassifyTags, signal: AbortSignal) {
  const job = (await pool.query<TagJob>(`WITH next AS (
    SELECT j.version_id FROM tag_jobs j JOIN asset_versions v ON v.id=j.version_id
    JOIN assets a ON a.id=v.asset_id LEFT JOIN trial_workspaces t ON t.project_id=a.project_id
    WHERE j.state='queued' AND (t.id IS NULL OR (t.status='active' AND t.expires_at>clock_timestamp())) ORDER BY j.updated_at
    FOR UPDATE OF j SKIP LOCKED LIMIT 1
  ) UPDATE tag_jobs j SET state='running',error=NULL,updated_at=now()
    FROM next,asset_versions v,assets a JOIN projects p ON p.id=a.project_id LEFT JOIN trial_workspaces t ON t.project_id=a.project_id
    WHERE j.version_id=next.version_id AND v.id=j.version_id AND a.id=v.asset_id
    RETURNING p.location,j.version_id AS "versionId",a.id AS "assetId",a.project_id AS "projectId",v.sha256,j.tag_revision AS revision,t.expires_at AS "expiresAt"`)).rows[0];
  if (!job) return;
  try {
    const tags = (await listTags(pool, job.projectId)).slice(0, 100);
    let matches: typeof tags = [];
    if (tags.length) {
      const image = await sharp(await files.read(job.sha256, job.versionId)).autoOrient().resize(512, 512, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
      if (files.trial) await chargeTrialModel(pool, job.projectId, 'tag');
      const jobSignal = job.expiresAt
        ? AbortSignal.any([signal, AbortSignal.timeout(Math.max(0, Math.min(60_000, job.expiresAt.getTime() - Date.now())))]) : signal;
      const indices = await classify(job.location, image, tags.map(tag => `${tag.group}／${tag.name}`), jobSignal, job.projectId);
      matches = [...new Set(indices)].filter(i => Number.isInteger(i) && i >= 0 && i < tags.length).map(i => tags[i]);
    }
    await transaction(pool, async db => {
      const asset = (await db.query<{ latest_id: string; tag_revision: number }>('SELECT latest_id,tag_revision FROM assets WHERE id=$1 FOR UPDATE', [job.assetId])).rows[0];
      if (!asset || asset.latest_id !== job.versionId || asset.tag_revision !== job.revision || (job.expiresAt && job.expiresAt.getTime() <= Date.now())) {
        await db.query("UPDATE tag_jobs SET state='superseded',updated_at=now() WHERE version_id=$1", [job.versionId]);
        return;
      }
      const ids = matches.map(tag => tag.id);
      await db.query(`INSERT INTO asset_tags(asset_id,tag_id) SELECT $1,id FROM tags
        WHERE project_id=$2 AND id=ANY($3::uuid[]) ON CONFLICT DO NOTHING`, [job.assetId, job.projectId, ids]);
      await db.query('UPDATE tag_jobs SET state=$2,matched=$3,updated_at=now() WHERE version_id=$1', [job.versionId, ids.length ? 'matched' : 'empty', ids]);
    });
  } catch (error) {
    const reason = error instanceof AppError ? error.message : '未能完成图像识别，可重新匹配。';
    await pool.query("UPDATE tag_jobs SET state='failed',error=$2,updated_at=now() WHERE version_id=$1", [job.versionId, reason]);
  }
}

export async function retryTags(pool: pg.Pool, projectId: string, assetId: string) {
  const result = await pool.query(`INSERT INTO tag_jobs(version_id,tag_revision,state)
    SELECT a.latest_id,a.tag_revision,'queued' FROM assets a JOIN asset_versions v ON v.id=a.latest_id
    JOIN file_objects f ON f.sha256=v.sha256 WHERE a.project_id=$1 AND a.id=$2 AND COALESCE(v.mime,f.mime)=ANY($3::text[])
    ON CONFLICT (version_id) DO UPDATE SET state='queued',tag_revision=EXCLUDED.tag_revision,error=NULL,updated_at=now()
    WHERE tag_jobs.state NOT IN ('queued','running')`, [projectId, assetId, imageMimes]);
  if (!result.rowCount) throw new AppError(409, '素材不存在或已在匹配队列中。');
}

export async function startTagWorker(pool: pg.Pool, files: FileObjects, classify: ClassifyTags, onError: (error: unknown) => void) {
  await pool.query("UPDATE tag_jobs SET state='queued' WHERE state='running'");
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  let active: Promise<void> = Promise.resolve();
  const poll = () => {
    active = runTagJob(pool, files, classify, controller.signal).catch(onError).finally(() => {
      if (!controller.signal.aborted) timer = setTimeout(poll, 750);
    });
  };
  poll();
  return async () => { controller.abort(); clearTimeout(timer); await active; };
}
