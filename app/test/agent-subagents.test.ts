import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { TurnInputs } from '../server/agent-input.ts';
import { AgentWorker, createConversation, listConversations, listSubagents } from '../server/agent.ts';
import { AgentSettings } from '../server/agent-settings.ts';
import { CodexSubagents } from '../server/codex-subagents.ts';
import { readConfig } from '../server/config.ts';
import { openDesktopDatabase } from '../server/database.ts';
import { FileObjects } from '../server/files.ts';
import { agentProgressCursor, agentProgressSince, applyAgentProgress } from '../shared/agent-progress.ts';
import type { AgentSubagent } from '../shared/contracts.ts';

test('native delegation keeps nested child events and excludes other threads', () => {
  const published: AgentSubagent[] = [];
  const tracker = new CodexSubagents('parent', child => published.push(child));
  const emit = (threadId: string, method: string, params: object) => tracker.observe(method, { threadId, ...params }, 'turn');
  emit('foreign', 'item/agentMessage/delta', { itemId: 'answer', delta: 'another conversation' });
  emit('child', 'item/agentMessage/delta', { itemId: 'answer', delta: 'Found ' });
  emit('parent', 'item/completed', { turnId: 'old-turn', item: { type: 'subAgentActivity', kind: 'started', agentThreadId: 'old-child' } });
  emit('parent', 'item/completed', { turnId: 'turn', item: { type: 'collabAgentToolCall', tool: 'spawnAgent', senderThreadId: 'parent',
    receiverThreadIds: ['child'], prompt: 'Review the fixtures' } });
  emit('child', 'thread/started', { thread: { id: 'child', parentThreadId: 'parent', agentNickname: 'reviewer' } });
  emit('child', 'item/started', { item: { type: 'subAgentActivity', kind: 'started', agentThreadId: 'nested', agentPath: '/root/reviewer/nested' } });
  emit('child', 'item/agentMessage/delta', { itemId: 'answer', delta: 'the fixture' });
  emit('child', 'item/completed', { item: { id: 'answer', type: 'agentMessage', text: 'Found the fixture' } });
  emit('child', 'item/agentMessage/delta', { itemId: 'answer', delta: 'late duplicate' });
  emit('nested', 'turn/completed', { turn: { id: 'nested-turn', status: 'failed', error: { message: 'Fixture error' } } });
  emit('parent', 'item/completed', { turnId: 'turn', item: { type: 'collabAgentToolCall', tool: 'wait', agentsStates: {
    child: { status: 'completed', message: 'Found the fixture' }, foreign: { status: 'completed', message: 'another conversation' },
  } } });
  tracker.close();
  assert.deepEqual(published.map(({ id, parentId, name, status }) => ({ id, parentId, name, status })), [
    { id: 'child', parentId: undefined, name: 'reviewer', status: 'completed' },
    { id: 'nested', parentId: 'child', name: 'nested', status: 'failed' },
  ]);
  assert.deepEqual(published[0].entries, [{ id: 'answer', kind: 'message', text: 'Found the fixture' }]);
  const initial = { answer: '', tools: [], subagents: [published[0]] };
  const current = { ...initial, subagents: published };
  const delta = agentProgressSince(current, agentProgressCursor(initial), true);
  assert.deepEqual(delta?.subagents, [published[1]]);
  assert.deepEqual(applyAgentProgress(initial, delta!).subagents, published);
  assert.equal(agentProgressSince(current, agentProgressCursor(initial), false), undefined);
});

test('native questions accept only valid choices and clear on cancellation', async () => {
  const controller = new AbortController();
  const inputs = new TurnInputs(controller.signal);
  const key = randomUUID();
  const intent = { key, subagentId: 'reviewer', questions: [
    { id: 'scope', header: 'Scope', question: 'What should I check?', options: [{ label: 'Assets', description: 'Check the library' }] },
    { id: 'notes', question: 'Any extra details?', options: null, isSecret: true },
  ] };
  const result = inputs.request(intent);
  const [request] = inputs.current();
  assert.equal(request.subagentId, 'reviewer');
  assert.throws(() => inputs.respond(request.id, { scope: 'Invalid', notes: 'private fixture' }), { statusCode: 400 });
  assert.equal(inputs.current().length, 1);
  inputs.respond(request.id, { scope: 'Assets', notes: 'private fixture' });
  assert.deepEqual(await result, { scope: { answers: ['Assets'] }, notes: { answers: ['private fixture'] } });
  assert.deepEqual(inputs.current(), []);
  const expired = inputs.request(intent);
  inputs.cancel(key);
  assert.deepEqual(await expired, {});
  const interrupted = inputs.request({ ...intent, key: randomUUID() });
  controller.abort();
  assert.deepEqual(await interrupted, {});
  assert.deepEqual(inputs.current(), []);
});

test('conversation activity and subagent history are scoped to the conversation owner', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gamesparker-subagents-'));
  const db = await openDesktopDatabase(directory);
  const config = readConfig({ DATABASE_URL: 'postgres://unused.invalid/unused', GAMESPARKER_DATA_DIR: directory });
  const worker = new AgentWorker(db.pool, new FileObjects(directory), config, new AgentSettings(config), error => { throw error; });
  try {
    const projectId = randomUUID();
    const login = 'fixture-owner';
    await db.pool.query("INSERT INTO projects(id,name,created_by,quota_bytes) VALUES($1,'Fixture',$2,1048576)", [projectId, login]);
    const { id } = await createConversation(db.pool, projectId, login, 'codex');
    const child = { id: 'child', name: 'Reviewer', status: 'failed', entries: [{ kind: 'message', id: 'reply', text: 'Fixture' }] };
    await db.pool.query(`INSERT INTO agent_runs(id,conversation_id,runner,state,prompt,references_snapshot,subagents)
      VALUES($1,$2,'codex','failed','Parent prompt','[]',$3)`, [randomUUID(), id, JSON.stringify([child])]);
    assert.equal((await listConversations(db.pool, projectId, login, worker))[0].activity, 'failed');
    assert.deepEqual(await listSubagents(db.pool, worker, projectId, login, id), { agents: [child], waiting: [], active: false });
    assert.deepEqual(await listSubagents(db.pool, worker, projectId, 'other-user', id), { agents: [], waiting: [], active: false });
    await db.pool.query(`INSERT INTO agent_runs(id,conversation_id,runner,state,prompt,references_snapshot) VALUES($1,$2,'codex','queued','Later prompt','[]')`,
      [randomUUID(), id]);
    const [conversation] = await listConversations(db.pool, projectId, login, worker);
    assert.equal(conversation.activity, 'queued');
    assert.equal(conversation.hasPendingRuns, true);
  } finally {
    await db.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
