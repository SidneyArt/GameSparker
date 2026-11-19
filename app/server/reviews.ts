import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { Reference } from '../shared/contracts.ts';
import { requireProject } from './access.ts';
import { AppError } from './config.ts';
import { transaction } from './database.ts';
import type { Executor } from './database.ts';
import { loadVersion } from './library.ts';

type ReviewState = 'pending' | 'changes' | 'approved';

export async function listReviews(db: Executor, projectId: string) {
  const rows = (await db.query<Reference & { reviewer: string; state: ReviewState; updatedAt: string }>(`
    SELECT a.id AS "assetId",r.version_id AS "versionId",r.reviewer,r.state,r.updated_at AS "updatedAt"
    FROM reviews r JOIN asset_versions v ON v.id=r.version_id JOIN assets a ON a.id=v.asset_id
    WHERE a.project_id=$1 ORDER BY r.updated_at DESC`, [projectId])).rows;
  return Promise.all(rows.map(async row => ({
    ...row, ...await loadVersion(db, projectId, row),
    events: (await db.query('SELECT id,action,actor,text,created_at AS "createdAt" FROM review_events WHERE version_id=$1 ORDER BY created_at,id', [row.versionId])).rows,
  })));
}

export async function reviewAction(pool: pg.Pool, projectId: string, actor: string, ref: Reference, state: ReviewState, text: string, reviewer?: string) {
  return transaction(pool, async db => {
    await requireProject(db, projectId, actor, state === 'pending' ? 'owner' : 'reviewer');
    await loadVersion(db, projectId, ref);
    await db.query('SELECT id FROM asset_versions WHERE id=$1 FOR UPDATE', [ref.versionId]);
    const old = (await db.query<{ state: ReviewState; reviewer: string }>('SELECT state,reviewer FROM reviews WHERE version_id=$1', [ref.versionId])).rows[0];
    if (state === 'pending') {
      if (!reviewer || reviewer === actor) throw new AppError(400, '请选择项目中的评审人。');
      await requireProject(db, projectId, reviewer, 'reviewer');
      if (old && old.state !== 'changes') throw new AppError(409, '当前版本已送审。');
      await db.query(`INSERT INTO reviews(version_id,reviewer,state) VALUES ($1,$2,'pending')
        ON CONFLICT (version_id) DO UPDATE SET state='pending',reviewer=EXCLUDED.reviewer,updated_at=now()`, [ref.versionId, reviewer]);
    } else {
      if (!old || old.reviewer !== actor) throw new AppError(403, '当前账号没有接到这份评审。');
      if (old.state !== 'pending') throw new AppError(409, '该评审已处理。');
      await db.query('UPDATE reviews SET state=$2,updated_at=now() WHERE version_id=$1', [ref.versionId, state]);
    }
    await db.query('INSERT INTO review_events(id,version_id,action,actor,text) VALUES ($1,$2,$3,$4,$5)', [randomUUID(), ref.versionId, state, actor, text]);
  });
}
