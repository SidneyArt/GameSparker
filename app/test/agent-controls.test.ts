import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { AgentWorker, createConversation, editLatestRun, enqueueRun, forkConversation, listConversations, listRuns,
  updateConversation, updateConversationGoal, updateGoalProgress } from '../server/agent.ts';
import type { RemoteRunProfile } from '../server/agent-host.ts';
import { AgentSettings } from '../server/agent-settings.ts';
import { readConfig } from '../server/config.ts';
import { openDatabase } from '../server/database.ts';
import { FileObjects } from '../server/files.ts';
import type { GoalStage } from '../shared/contracts.ts';

const database = process.env.GAMESPARKER_TEST_DATABASE_URL;
test('goals belong to one conversation and Plan and skill selections survive a turn and its edit',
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
      pi: null, 'pi-local': null, codex: { available: true, skills: true }, agentPermissions: true,
    } };
    let db: pg.Pool | undefined;
    try {
      await admin.query('CREATE SCHEMA ' + schema);
      const pool = db = await openDatabase(url.href);
      await pool.query("INSERT INTO projects(id,name,created_by,quota_bytes) VALUES($1,'Temporary',$2,1048576)", [projectId, owner]);
      await pool.query("INSERT INTO project_members(project_id,login,role) VALUES($1,$2,'owner')", [projectId, owner]);
      const { id } = await createConversation(pool, projectId, owner, 'codex');
      const other = await createConversation(pool, projectId, owner, 'codex');
      const goal = 'Build a sprite set with three checked sizes';
      const set = await updateConversationGoal(pool, projectId, owner, id, { action: 'set', objective: goal });
      assert(set.goal?.id);
      assert.deepEqual(set.goal, { id: set.goal.id, objective: goal, status: 'active' });
      const paused = await updateConversationGoal(pool, projectId, owner, id, { action: 'pause' });
      assert.deepEqual(paused.goal, { ...set.goal, status: 'paused' });
      assert.equal((await listConversations(pool, projectId, owner)).find(item => item.id === other.id)?.goal, null);
      await assert.rejects(updateConversationGoal(pool, projectId, 'other-user', id, { action: 'resume' }), { statusCode: 404 });
      await assert.rejects(updateConversationGoal(pool, projectId, owner, other.id, { action: 'resume' }), { statusCode: 409 });
      assert.equal((await updateConversationGoal(pool, projectId, owner, id, { action: 'resume' })).goal?.status, 'active');
      const plan = await updateConversation(pool, projectId, owner, id, { planMode: true, permissionMode: 'full-access' });
      assert.equal(plan.planMode, true);
      assert.equal(plan.goal?.objective, goal);

      const skillId = 'a'.repeat(64);
      const runId = randomUUID();
      const enqueue = (skill?: string) => enqueueRun(pool, projectId, owner, id, runId, 'Inspect the asset library', [], undefined,
        config, settings, undefined, undefined, [], [], remote, undefined, skill);
      const run = await enqueue(skillId);
      assert.equal(run.planMode, true);
      assert.equal(run.permissionMode, 'default');
      assert.equal(run.skillId, skillId);
      assert.equal((await enqueue(skillId)).id, run.id);
      await assert.rejects(enqueue('b'.repeat(64)), { statusCode: 409 });
      await pool.query("UPDATE agent_runs SET state='succeeded',answer='Plan steps' WHERE id=$1", [runId]);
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

      const progressRun = { ...scope, conversationId: id, id: edit.id, goal: set.goal };
      const stages: GoalStage[] = [{ step: 'Build sprites', status: 'in_progress' }, { step: 'Verify sizes', status: 'pending' }];
      await assert.rejects(updateGoalProgress(pool, progressRun, stages, false), { statusCode: 409 });
      await pool.query("UPDATE agent_runs SET state='running' WHERE id=$1", [edit.id]);
      await assert.rejects(updateGoalProgress(pool, progressRun, stages, false), { statusCode: 409 });
      await pool.query('UPDATE agent_runs SET plan_mode=false WHERE id=$1', [edit.id]);
      await assert.rejects(updateGoalProgress(pool, progressRun, stages, true), { statusCode: 400 });
      assert.deepEqual((await updateGoalProgress(pool, progressRun, stages, false)).stages, stages);

      const inProgress = await updateConversationGoal(pool, projectId, owner, id, { action: 'set', objective: goal });
      assert.deepEqual(inProgress.goal?.stages, stages);
      assert.equal(inProgress.goal?.id, set.goal.id);
      await updateConversationGoal(pool, projectId, owner, id, { action: 'pause' });
      await assert.rejects(updateGoalProgress(pool, progressRun, stages, false), { statusCode: 409 });
      await updateConversationGoal(pool, projectId, owner, id, { action: 'resume' });
      const verified: GoalStage[] = stages.map(stage => ({ ...stage, status: 'completed' }));
      assert.equal((await updateGoalProgress(pool, progressRun, verified, true)).status, 'completed');
      assert.equal((await listConversations(pool, projectId, owner)).find(item => item.id === id)?.goal?.status, 'completed');

      assert.equal((await updateConversationGoal(pool, projectId, owner, id, { action: 'clear' })).goal, null);
      const reset = await updateConversationGoal(pool, projectId, owner, id, { action: 'set', objective: goal });
      assert.notEqual(reset.goal?.id, set.goal.id);
      await assert.rejects(updateGoalProgress(pool, progressRun, stages, false), { statusCode: 409 });
      await updateConversation(pool, projectId, owner, id, { archived: true });
      await assert.rejects(updateConversationGoal(pool, projectId, owner, id, { action: 'set', objective: goal }), { statusCode: 409 });

      const draft = 'Keep the unsent draft';
      await pool.query('UPDATE conversations SET goal=$2,draft=$3 WHERE id=$1',
        [other.id, { objective: goal, status: 'active' }, draft]);
      const legacy = await updateConversationGoal(pool, projectId, owner, other.id, { action: 'resume' });
      assert(legacy.goal?.id);
      const goalId = legacy.goal.id;
      const enqueueGoal = (id: string, target = goalId, prompt = goal) => enqueueRun(pool, projectId, owner, other.id, id,
        prompt, [], undefined, config, settings, undefined, undefined, [], [], remote, undefined, undefined, true, target);
      await assert.rejects(enqueueGoal(randomUUID(), randomUUID()), { statusCode: 409 });
      await assert.rejects(enqueueGoal(randomUUID(), goalId, 'Old objective'), { statusCode: 409 });
      await updateConversation(pool, projectId, owner, other.id, { planMode: true });
      await assert.rejects(enqueueGoal(randomUUID()), { statusCode: 409 });
      await updateConversation(pool, projectId, owner, other.id, { planMode: false });
      const preceding = await enqueueRun(pool, projectId, owner, other.id, randomUUID(), 'Finish this turn first', [], undefined,
        config, settings, undefined, undefined, [], [], remote);
      await updateConversation(pool, projectId, owner, other.id, { draft });
      const linked = await enqueueGoal(randomUUID());
      assert.equal(linked.goalId, goalId);
      assert.equal(linked.queuedByUser, true);
      assert.equal((await enqueueGoal(linked.id)).id, linked.id);
      await assert.rejects(enqueueGoal(randomUUID()), { statusCode: 409 });
      await assert.rejects(worker.changeQueuedRun(scope, linked.id, 'Rewrite the queued objective'), { statusCode: 409 });
      assert.equal((await listConversations(pool, projectId, owner)).find(item => item.id === other.id)?.draft, draft);
      await updateConversationGoal(pool, projectId, owner, other.id, { action: 'pause' });
      await worker.stopInactiveGoalRuns(scope, other.id);
      assert.deepEqual((await listRuns(pool, projectId, owner, other.id)).map(run => [run.id, run.status]),
        [[preceding.id, 'queued'], [linked.id, 'cancelled']]);
      await assert.rejects(enqueueGoal(randomUUID()), { statusCode: 409 });
      await updateConversationGoal(pool, projectId, owner, other.id, { action: 'resume' });
      assert.equal((await enqueueGoal(randomUUID())).goalId, goalId);
    } finally {
      await db?.end();
      await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
      await admin.end();
    }
  });
