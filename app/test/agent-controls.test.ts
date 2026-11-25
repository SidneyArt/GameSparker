import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { AgentWorker, createConversation, editLatestRun, enqueueRun, forkConversation, listConversations, listRuns,
  updateConversation } from '../server/agent.ts';
import type { RemoteRunProfile } from '../server/agent-host.ts';
import { AgentSettings } from '../server/agent-settings.ts';
import { readConfig } from '../server/config.ts';
import { openDatabase } from '../server/database.ts';
import { FileObjects } from '../server/files.ts';

const database = process.env.GAMESPARKER_TEST_DATABASE_URL;
test('native goal runs preserve drafts and ordinary Plan, skill and queue settings',
  { skip: !database && 'Set GAMESPARKER_TEST_DATABASE_URL to a dedicated test database' }, async () => {
    const schema = 'agent_controls_' + randomUUID().replaceAll('-', '');
    const admin = new pg.Pool({ connectionString: database });
    const url = new URL(database!);
    url.searchParams.set('options', '-csearch_path=' + schema);
    const owner = 'controls-owner';
    const config = readConfig({ DATABASE_URL: url.href, GAMESPARKER_OWNER: owner });
    const settings = new AgentSettings(config);
    const projectId = randomUUID();
    const remote: RemoteRunProfile = { destination: 'fixture', description: {
      pi: null, 'pi-local': null, codex: { available: true, skills: true, goals: true }, agentPermissions: true,
    } };
    let db: pg.Pool | undefined;
    try {
      await admin.query('CREATE SCHEMA ' + schema);
      const pool = db = await openDatabase(url.href);
      await pool.query("INSERT INTO projects(id,name,created_by,quota_bytes) VALUES($1,'Temporary',$2,1048576)", [projectId, owner]);
      await pool.query("INSERT INTO project_members(project_id,login,role) VALUES($1,$2,'owner')", [projectId, owner]);
      const { id } = await createConversation(pool, projectId, owner, 'codex');
      const other = await createConversation(pool, projectId, owner, 'codex');
      const readPending = async (conversationId: string) =>
        (await listConversations(pool, projectId, owner)).find(item => item.id === conversationId)?.hasPendingRuns;
      const plan = await updateConversation(pool, projectId, owner, id, { planMode: true, permissionMode: 'full-access' });
      assert.equal(plan.planMode, true);

      const skillId = 'a'.repeat(64);
      const runId = randomUUID();
      const enqueue = (skill?: string) => enqueueRun(pool, projectId, owner, id, runId, 'Inspect the asset library', [], undefined,
        config, settings, undefined, undefined, [], [], remote, undefined, skill);
      const run = await enqueue(skillId);
      assert.equal(run.planMode, true);
      assert.equal(run.permissionMode, 'default');
      assert.equal(run.skillId, skillId);
      assert.equal(await readPending(id), true);
      assert.equal(await readPending(other.id), false);
      assert.equal((await enqueue(skillId)).id, run.id);
      await assert.rejects(enqueue('b'.repeat(64)), { statusCode: 409 });
      await pool.query("UPDATE agent_runs SET state='running' WHERE id=$1", [runId]);
      assert.equal(await readPending(id), true);
      await pool.query("UPDATE agent_runs SET state='succeeded',answer='Plan steps' WHERE id=$1", [runId]);
      assert.equal(await readPending(id), false);
      const fork = await forkConversation(pool, projectId, owner, id, runId, randomUUID());
      assert.equal(fork.goal, null);
      const normal = await updateConversation(pool, projectId, owner, id, { planMode: false });
      assert.equal(normal.planMode, false);
      const edit = await editLatestRun(pool, projectId, owner, id, runId, randomUUID(), 'Inspect two folders',
        config, settings, remote, undefined, null);
      assert.equal(edit.planMode, true);
      assert.equal(edit.skillId, null);
      const scope = { projectId, login: owner };
      const worker = new AgentWorker(pool, new FileObjects(config.dataDir), config, settings, () => {});
      const followup = (prompt: string, queue = false) => enqueueRun(pool, projectId, owner, id, randomUUID(), prompt, [], undefined,
        config, settings, undefined, undefined, [], [], remote, undefined, undefined, queue);
      await assert.rejects(followup('Unsolicited parallel turn'), { statusCode: 409 });
      const queued = await followup('Second turn', true);
      const last = await followup('Third turn', true);
      assert.equal(queued.queuedByUser, true);
      assert.equal(last.queuedByUser, true);
      await assert.rejects(worker.steer(scope, edit.id, { queuedRunId: queued.id }), { statusCode: 409 });
      await assert.rejects(worker.changeQueuedRun(scope, edit.id, 'Cannot edit once admitted'), { statusCode: 409 });
      await assert.rejects(worker.changeQueuedRun({ ...scope, login: 'other-user' }, queued.id), { statusCode: 404 });
      assert.equal((await worker.changeQueuedRun(scope, queued.id, 'Updated second turn'))?.prompt, 'Updated second turn');
      const turns = await listRuns(pool, projectId, owner, id);
      assert.deepEqual(turns.map(item => item.id), [edit.id, queued.id, last.id]);
      await worker.changeQueuedRun(scope, last.id);
      assert.deepEqual((await listRuns(pool, projectId, owner, id)).map(item => item.id), [edit.id, queued.id]);

      const draft = 'Keep the unsent draft';
      const objective = 'Build and verify the sprites';
      await updateConversation(pool, projectId, owner, other.id, { draft, planMode: true });
      const launch = (id: string, profile: RemoteRunProfile = remote) => enqueueRun(pool, projectId, owner, other.id, id,
        objective, [], undefined, config, settings, undefined, undefined, [], [], profile, undefined, undefined, true, 'set');
      await assert.rejects(launch(randomUUID()), { statusCode: 409 });
      await updateConversation(pool, projectId, owner, other.id, { planMode: false });
      await assert.rejects(launch(randomUUID(), { ...remote, description: { ...remote.description, codex: { available: true } } }), { statusCode: 409 });
      const preceding = await enqueueRun(pool, projectId, owner, other.id, randomUUID(), 'Finish this turn first', [], undefined,
        config, settings, undefined, undefined, [], [], remote);
      await updateConversation(pool, projectId, owner, other.id, { draft });
      const linked = await launch(randomUUID());
      assert.equal(linked.goalAction, 'set');
      assert.equal(linked.queuedByUser, true);
      assert.equal((await launch(linked.id)).id, linked.id);
      await assert.rejects(launch(randomUUID()), { statusCode: 409 });
      await assert.rejects(worker.changeQueuedRun(scope, linked.id, 'Rewrite the queued objective'), { statusCode: 409 });
      assert.equal((await listConversations(pool, projectId, owner)).find(item => item.id === other.id)?.draft, draft);
      await worker.cancel(linked.id);
      assert.deepEqual((await listRuns(pool, projectId, owner, other.id)).map(run => [run.id, run.status]),
        [[preceding.id, 'queued'], [linked.id, 'cancelled']]);
      await updateConversation(pool, projectId, owner, other.id, { runner: 'pi' });
      await assert.rejects(launch(randomUUID()), { statusCode: 409 });
    } finally {
      await db?.end();
      await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
      await admin.end();
    }
  });
