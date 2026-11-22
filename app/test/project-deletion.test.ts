import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import pg from 'pg';
import { openDatabase } from '../server/database.ts';
import { deleteProject, issueProjectDeleteChallenge } from '../server/project-deletion.ts';

const connection = process.env.GAMESPARKER_TEST_DATABASE_URL;

test('project deletion requires the current owner confirmation and removes only the chosen project',
  { skip: !connection && 'Set GAMESPARKER_TEST_DATABASE_URL to a dedicated test database' }, async () => {
    const schema = 'project_delete_test_' + randomUUID().replaceAll('-', '');
    const admin = new pg.Pool({ connectionString: connection });
    const url = new URL(connection!);
    url.searchParams.set('options', '-csearch_path=' + schema);
    const projectId = randomUUID(), otherProject = randomUUID();
    const assetId = randomUUID(), otherAsset = randomUUID();
    const versionId = randomUUID(), otherVersion = randomUUID();
    const conversationId = randomUUID(), runId = randomUUID();
    const owner = 'project-owner';
    const digest = 'a'.repeat(64);
    let db: pg.Pool | undefined;
    try {
      await admin.query('CREATE SCHEMA ' + schema);
      const pool = db = await openDatabase(url.href);
      for (const [project, asset, version] of [[projectId, assetId, versionId], [otherProject, otherAsset, otherVersion]]) {
        await pool.query("INSERT INTO projects(id,name,created_by,quota_bytes) VALUES($1,'Temporary',$2,1048576)", [project, owner]);
        await pool.query("INSERT INTO project_members(project_id,login,role) VALUES($1,$2,'owner'),($1,'reviewer','reviewer')", [project, owner]);
        await pool.query("INSERT INTO file_objects(sha256,bytes,mime,width,height,alpha) VALUES($1,3,'text/markdown',0,0,false) ON CONFLICT DO NOTHING", [digest]);
        await pool.query("INSERT INTO assets(id,project_id,name,latest_id) VALUES($1,$2,'Example',$3)", [asset, project, version]);
        await pool.query("INSERT INTO asset_versions(id,asset_id,ordinal,sha256,filename,author) VALUES($1,$2,1,$3,'Example.md',$4)",
          [version, asset, digest, owner]);
      }

      const idle = () => false;
      await assert.rejects(issueProjectDeleteChallenge(pool, projectId, 'reviewer'), { statusCode: 404 });
      const first = await issueProjectDeleteChallenge(pool, projectId, owner);
      const current = await issueProjectDeleteChallenge(pool, projectId, owner);
      assert.match(current.code, /^[A-Z0-9]{6}$/);
      await assert.rejects(deleteProject(pool, projectId, 'reviewer', current, idle), { statusCode: 404 });
      await assert.rejects(deleteProject(pool, otherProject, owner, current, idle), { statusCode: 409 });
      await assert.rejects(deleteProject(pool, projectId, owner, first, idle), { statusCode: 409 });
      const wrongCode = (current.code[0] === 'A' ? 'B' : 'A') + current.code.slice(1);
      await assert.rejects(deleteProject(pool, projectId, owner, { ...current, code: wrongCode }, idle), { statusCode: 400 });
      await pool.query('UPDATE project_delete_challenges SET expires_at=now() WHERE project_id=$1', [projectId]);
      await assert.rejects(deleteProject(pool, projectId, owner, current, idle), { statusCode: 409 });

      const confirmation = await issueProjectDeleteChallenge(pool, projectId, owner);
      await pool.query("INSERT INTO conversations(id,project_id,login,runner) VALUES($1,$2,$3,'pi')", [conversationId, projectId, owner]);
      await pool.query("INSERT INTO agent_runs(id,conversation_id,runner,state,prompt,references_snapshot) VALUES($1,$2,'pi','queued','test','[]')",
        [runId, conversationId]);
      await assert.rejects(deleteProject(pool, projectId, owner, confirmation, idle), /任务在排队或运行/);
      await pool.query("UPDATE agent_runs SET state='succeeded' WHERE id=$1", [runId]);
      await assert.rejects(deleteProject(pool, projectId, owner, confirmation, id => id === runId), /任务在排队或运行/);

      const attempts = await Promise.allSettled([
        deleteProject(pool, projectId, owner, confirmation, idle),
        deleteProject(pool, projectId, owner, confirmation, idle),
      ]);
      assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 1);
      assert.deepEqual((await pool.query('SELECT id FROM projects')).rows, [{ id: otherProject }]);
      assert.deepEqual((await pool.query('SELECT id FROM assets')).rows, [{ id: otherAsset }]);
      assert.deepEqual((await pool.query('SELECT id FROM asset_versions')).rows, [{ id: otherVersion }]);
      assert.deepEqual((await pool.query('SELECT sha256 FROM file_objects')).rows, [{ sha256: digest }]);
      assert.equal((await pool.query('SELECT id FROM conversations')).rowCount, 0);
      assert.equal((await pool.query('SELECT id FROM project_delete_challenges')).rowCount, 0);
    } finally {
      await db?.end();
      await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
      await admin.end();
    }
  });
