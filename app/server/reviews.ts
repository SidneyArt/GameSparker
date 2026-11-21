import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { Reference, Review, ReviewOutcome, ReviewState } from '../shared/contracts.ts';
import { projectUsesVersions } from '../shared/contracts.ts';
import { requireProject } from './access.ts';
import { AppError } from './config.ts';
import { transaction } from './database.ts';
import type { Executor } from './database.ts';
import { createDelivery } from './delivery.ts';
import { loadVersion, publishDraft } from './library.ts';

export async function listReviews(db: Executor, projectId: string, login: string): Promise<Review[]> {
  const rows = (await db.query<Omit<Review, 'name' | 'version' | 'events'>>(`
    SELECT a.id AS "assetId",r.version_id AS "versionId",r.reviewer,r.state,
      r.reviewer=$2 AS "assignedToYou",(a.latest_id=r.version_id AND NOT a.host_missing) AS "current",
      r.delivery_id AS "deliveryId",r.delivery_error AS "deliveryError"
    FROM reviews r JOIN asset_versions v ON v.id=r.version_id JOIN assets a ON a.id=v.asset_id
    WHERE a.project_id=$1 ORDER BY r.updated_at DESC`, [projectId, login])).rows;
  return Promise.all(rows.map(async row => ({
    ...row, ...await loadVersion(db, projectId, row),
    events: (await db.query<Review['events'][number]>('SELECT id,action,actor,text,created_at AS "createdAt" FROM review_events WHERE version_id=$1 ORDER BY created_at,id', [row.versionId])).rows,
  })));
}

export async function reviewAction(pool: pg.Pool, projectId: string, actor: string, ref: Reference, state: ReviewState, text: string, reviewer?: string): Promise<ReviewOutcome> {
  return transaction(pool, async db => {
    await db.query('SELECT id FROM projects WHERE id=$1 FOR UPDATE', [projectId]);
    const project = await requireProject(db, projectId, actor, state === 'pending' ? 'owner' : 'reviewer');
    const versioned = projectUsesVersions(project);
    const { version } = await loadVersion(db, projectId, ref);
    const current = (await db.query<{ latest_id: string }>('SELECT latest_id FROM assets WHERE id=$1 AND NOT host_missing', [ref.assetId])).rows[0];
    const old = (await db.query<ReviewOutcome & { reviewer: string }>(
      'SELECT state,reviewer,delivery_id AS "deliveryId",delivery_error AS "deliveryError" FROM reviews WHERE version_id=$1', [ref.versionId])).rows[0];
    if (old?.state === state && old.reviewer === (state === 'pending' ? reviewer : actor)) {
      const last = (await db.query<{ text: string }>(`SELECT text FROM review_events WHERE version_id=$1 AND action=$2 AND actor=$3
        ORDER BY created_at DESC,id DESC LIMIT 1`, [ref.versionId, state, actor])).rows[0];
      if (last?.text === text) return { state, deliveryId: old.deliveryId, deliveryError: old.deliveryError };
    }
    if (state !== 'changes' && current?.latest_id !== ref.versionId) throw new AppError(409, versioned ? '该版本已有更新，请打开最新草稿。' : '文件已更新或移除，请重新打开当前文件。');
    const deliveryError = state === 'approved' && version.mime !== 'image/png' ? versioned ? 'Godot 交付需要 PNG，请另存为 PNG 草稿。' : 'Godot 交付需要 PNG 文件。' : null;
    if (state === 'pending') {
      if (!reviewer || reviewer === actor) throw new AppError(400, '请选择项目中的评审人。');
      await requireProject(db, projectId, reviewer, 'reviewer');
      if (versioned && version.state !== 'draft') throw new AppError(409, '请选择待确认的草稿。');
      if (old) throw new AppError(409, old.state === 'changes' ? '请修改并保存文件后重新送审。' : '该文件已送审。');
      await db.query("INSERT INTO reviews(version_id,reviewer,state) VALUES ($1,$2,'pending')", [ref.versionId, reviewer]);
    } else {
      if (!old || old.reviewer !== actor) throw new AppError(403, '当前账号没有接到这份评审。');
      if (old.state !== 'pending') throw new AppError(409, '该评审已处理。');
      await db.query('UPDATE reviews SET state=$2,delivery_error=$3,updated_at=now() WHERE version_id=$1', [ref.versionId, state, deliveryError]);
    }
    await db.query('INSERT INTO review_events(id,version_id,action,actor,text) VALUES ($1,$2,$3,$4,$5)', [randomUUID(), ref.versionId, state, actor, text]);
    return { state, deliveryId: null, deliveryError };
  });
}

export async function publishVersion(pool: pg.Pool, projectId: string, actor: string, ref: Reference) {
  return transaction(pool, async db => {
    await requireProject(db, projectId, actor, 'owner');
    await publishDraft(db, projectId, ref);
    const result = await loadVersion(db, projectId, ref);
    if (result.version.mime === 'image/png' && result.version.reviewState === 'approved') {
      const unprepared = await db.query('SELECT 1 FROM reviews WHERE version_id=$1 AND delivery_id IS NULL', [ref.versionId]);
      if (unprepared.rowCount) {
        const delivery = await createDelivery(db, projectId, actor, randomUUID(), [ref]);
        await db.query('UPDATE reviews SET delivery_id=$2,delivery_error=NULL WHERE version_id=$1', [ref.versionId, delivery.id]);
      }
    }
    return result;
  });
}
