import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { AgentWorker, createConversation, enqueueRun, getRun } from '../server/agent.ts';
import { TurnMeasurements } from '../server/agent-metrics.ts';
import { AgentSettings } from '../server/agent-settings.ts';
import { CodexRuntime } from '../server/codex-runtime.ts';
import { AppError, readConfig } from '../server/config.ts';
import { openDesktopDatabase } from '../server/database.ts';
import { FileObjects } from '../server/files.ts';

async function until<T>(read: () => T | Promise<T>) {
  const expires = Date.now() + 8000;
  do {
    const result = await read();
    if (result) return result;
    await wait(30);
  } while (Date.now() < expires);
  assert.fail('The expected Agent state did not arrive.');
}

test('a waiting conversation leaves other Agent sessions free and resumes its queue in order', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'gamesparker-agent-concurrency-'));
  const db = await openDesktopDatabase(directory);
  const owner = 'fixture-owner';
  const config = readConfig({ DATABASE_URL: 'postgres://unused.invalid/fixture', GAMESPARKER_OWNER: owner, GAMESPARKER_DATA_DIR: directory });
  const settings = new AgentSettings(config);
  const errors: unknown[] = [];
  const worker = new AgentWorker(db.pool, new FileObjects(directory), config, settings, error => errors.push(error));
  t.after(async () => {
    await worker.stop();
    await db.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const starts: string[] = [];
  const failure = new AppError(502, 'Fixture turn failed.');
  t.mock.method(CodexRuntime.prototype, 'run', async (options: Parameters<CodexRuntime['run']>[0]) => {
    const prompt = options.userText!;
    const threadId = basename(options.directory);
    starts.push(prompt);
    await options.rememberThread(threadId);
    if (prompt === 'A1') assert.equal(await options.sink.approve?.({ title: 'Fixture approval' }), true);
    if (prompt === 'A2') {
      assert.equal(options.threadId, threadId);
      throw failure;
    }
    if (prompt === 'B2') await wait(30_000, undefined, { signal: options.signal });
    options.sink.text(prompt);
    return { model: 'fixture', checkpoint: { threadId, turnId: prompt }, metrics: new TurnMeasurements().snapshot() };
  });

  const projectId = randomUUID();
  await db.pool.query("INSERT INTO projects(id,name,created_by,quota_bytes) VALUES($1,'Fixture',$2,1048576)", [projectId, owner]);
  await db.pool.query("INSERT INTO project_members(project_id,login,role) VALUES($1,$2,'owner')", [projectId, owner]);
  const a = await createConversation(db.pool, projectId, owner, 'codex');
  const b = await createConversation(db.pool, projectId, owner, 'codex');
  const send = (conversationId: string, prompt: string, queue = false) => enqueueRun(db.pool, projectId, owner, conversationId,
    randomUUID(), prompt, [], undefined, config, settings, undefined, undefined, [], [], undefined, undefined, undefined, queue);
  const read = (id: string) => getRun(db.pool, projectId, owner, id);
  const first = await send(a.id, 'A1');
  const second = await send(a.id, 'A2', true);
  const third = await send(a.id, 'A3', true);
  const parallel = await send(b.id, 'B1');

  await worker.start();
  const approval = await until(() => worker.pendingApprovals(first.id)?.[0]);
  await until(async () => (await read(parallel.id)).status === 'succeeded');
  assert.deepEqual([...starts].sort(), ['A1', 'B1']);
  assert.equal((await read(second.id)).status, 'queued');
  assert.equal((await read(third.id)).status, 'queued');
  const stopped = await send(b.id, 'B2');
  await until(() => starts.includes('B2'));
  assert.throws(() => worker.respondToApproval(stopped.id, approval.id, true), { statusCode: 409 });
  await worker.cancel(stopped.id);
  assert.equal((await read(stopped.id)).status, 'cancelled');
  assert.equal(worker.pendingApprovals(first.id)?.[0]?.id, approval.id);
  worker.respondToApproval(first.id, approval.id, true);
  await until(async () => (await read(third.id)).status === 'succeeded');
  assert.equal((await read(first.id)).status, 'succeeded');
  assert.equal((await read(second.id)).status, 'failed');
  assert.deepEqual(starts.slice(2), ['B2', 'A2', 'A3']);
  assert.deepEqual(errors, [failure]);
});
