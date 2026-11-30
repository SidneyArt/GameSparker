import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { ungroupedTagGroup, type Tag } from '../shared/contracts.ts';
import { AppError } from './config.ts';
import { transaction, type Executor } from './database.ts';

const tagFields = 'id,name,group_name AS "group"';
type TagInput = Pick<Tag, 'name' | 'group'>;

export async function listTagGroups(db: Executor, projectId: string) {
  const { rows } = await db.query<{ name: string }>(`SELECT name FROM tag_groups WHERE project_id=$1
    UNION SELECT group_name AS name FROM tags WHERE project_id=$1 ORDER BY name`, [projectId]);
  return rows.map(group => group.name);
}

function changeTags<T>(pool: pg.Pool, projectId: string, change: (db: Executor) => Promise<T>) {
  return transaction(pool, async db => {
    if (!(await db.query('SELECT id FROM projects WHERE id=$1 FOR UPDATE', [projectId])).rowCount) {
      throw new AppError(404, '找不到该项目。');
    }
    return change(db);
  });
}

async function rememberGroup(db: Executor, projectId: string, name: string) {
  await db.query('INSERT INTO tag_groups (project_id,name) VALUES ($1,$2) ON CONFLICT DO NOTHING', [projectId, name]);
}

export function createProjectTag(pool: pg.Pool, projectId: string, { name, group }: TagInput) {
  return changeTags(pool, projectId, async db => {
    if (Number((await db.query('SELECT count(*) FROM tags WHERE project_id=$1', [projectId])).rows[0].count) >= 100) {
      throw new AppError(409, '每个项目最多 100 个标签。');
    }
    await rememberGroup(db, projectId, group);
    return (await db.query<Tag>(`INSERT INTO tags (id,project_id,name,group_name) VALUES ($1,$2,$3,$4) RETURNING ${tagFields}`,
      [randomUUID(), projectId, name, group])).rows[0];
  });
}

export function updateProjectTag(pool: pg.Pool, projectId: string, tagId: string, { name, group }: TagInput) {
  return changeTags(pool, projectId, async db => {
    const { rows: [tag] } = await db.query<Tag>(`UPDATE tags SET name=$3,group_name=$4 WHERE project_id=$1 AND id=$2 RETURNING ${tagFields}`,
      [projectId, tagId, name, group]);
    if (!tag) throw new AppError(404, '找不到该标签。');
    await rememberGroup(db, projectId, group);
    return tag;
  });
}

export function deleteProjectTag(pool: pg.Pool, projectId: string, tagId: string) {
  return changeTags(pool, projectId, async db => {
    const removed = await db.query('DELETE FROM tags WHERE project_id=$1 AND id=$2', [projectId, tagId]);
    if (!removed.rowCount) throw new AppError(404, '找不到该标签。');
  });
}

function checkGroupName(groups: string[], name: string) {
  if (name === ungroupedTagGroup || groups.includes(name)) throw new AppError(409, '已有同名标签分组。');
}

export function createTagGroup(pool: pg.Pool, projectId: string, name: string) {
  return changeTags(pool, projectId, async db => {
    checkGroupName(await listTagGroups(db, projectId), name);
    await rememberGroup(db, projectId, name);
  });
}

export function renameTagGroup(pool: pg.Pool, projectId: string, previous: string, name: string) {
  return changeTags(pool, projectId, async db => {
    const groups = await listTagGroups(db, projectId);
    if (previous === ungroupedTagGroup || !groups.includes(previous)) throw new AppError(404, '找不到可编辑的标签分组。');
    if (name === previous) return;
    checkGroupName(groups, name);
    await db.query('UPDATE tags SET group_name=$3 WHERE project_id=$1 AND group_name=$2', [projectId, previous, name]);
    await db.query('DELETE FROM tag_groups WHERE project_id=$1 AND name=$2', [projectId, previous]);
    await rememberGroup(db, projectId, name);
  });
}

export function deleteTagGroup(pool: pg.Pool, projectId: string, name: string) {
  return changeTags(pool, projectId, async db => {
    if (name === ungroupedTagGroup) throw new AppError(400, '无法删除未分组。');
    const moved = await db.query('UPDATE tags SET group_name=$3 WHERE project_id=$1 AND group_name=$2', [projectId, name, ungroupedTagGroup]);
    const removed = await db.query('DELETE FROM tag_groups WHERE project_id=$1 AND name=$2', [projectId, name]);
    if (!moved.rowCount && !removed.rowCount) throw new AppError(404, '找不到可编辑的标签分组。');
  });
}
