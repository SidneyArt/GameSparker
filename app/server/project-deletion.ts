import { randomInt, randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { requireProject } from './access.ts';
import { AppError } from './config.ts';
import { transaction } from './database.ts';
import type { Executor } from './database.ts';

const codeCharacters = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

async function lockOwnedProject(db: Executor, projectId: string, login: string, deleting: boolean) {
  const locked = await db.query('SELECT id FROM projects WHERE id=$1 FOR ' + (deleting ? 'UPDATE' : 'KEY SHARE'), [projectId]);
  if (!locked.rowCount) throw new AppError(404, '找不到该项目。');
  await requireProject(db, projectId, login, 'owner');
}

export async function issueProjectDeleteChallenge(pool: Pool, projectId: string, login: string) {
  return transaction(pool, async db => {
    await lockOwnedProject(db, projectId, login, false);
    const id = randomUUID();
    const code = Array.from({ length: 6 }, () => codeCharacters[randomInt(codeCharacters.length)]).join('');
    await db.query(`INSERT INTO project_delete_challenges(project_id, login, id, code, expires_at)
      VALUES($1,$2,$3,$4,clock_timestamp()+interval '10 minutes')
      ON CONFLICT(project_id,login) DO UPDATE SET id=EXCLUDED.id,code=EXCLUDED.code,expires_at=EXCLUDED.expires_at`,
    [projectId, login, id, code]);
    return { id, code };
  });
}

export async function deleteProject(pool: Pool, projectId: string, login: string, confirmation: { id: string; code: string },
  isAgentActive: (id: string) => boolean) {
  await transaction(pool, async db => {
    await lockOwnedProject(db, projectId, login, true);
    const { rows: [challenge] } = await db.query<{ code: string }>(
      'SELECT code FROM project_delete_challenges WHERE project_id=$1 AND login=$2 AND id=$3 AND expires_at>clock_timestamp()',
      [projectId, login, confirmation.id]);
    if (!challenge) throw new AppError(409, '验证码已失效，请换一个。');
    if (challenge.code !== confirmation.code) throw new AppError(400, '验证码不匹配。');

    // Run submission locks the conversation before inserting a new run.
    await db.query('SELECT id FROM conversations WHERE project_id=$1 ORDER BY id FOR UPDATE', [projectId]);
    const { rows: runs } = await db.query<{ id: string; active: boolean }>(`SELECT r.id, r.state IN ('queued','running') AS active
      FROM agent_runs r JOIN conversations c ON c.id=r.conversation_id WHERE c.project_id=$1`, [projectId]);
    if (runs.some(run => run.active || isAgentActive(run.id))) {
      throw new AppError(409, '该工程还有 Agent 任务在排队或运行。请先完成或取消任务。');
    }

    await db.query('DELETE FROM assets WHERE project_id=$1', [projectId]);
    await db.query('DELETE FROM projects WHERE id=$1', [projectId]);
  });
}
