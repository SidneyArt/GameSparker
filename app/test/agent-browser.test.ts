import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { AgentBrowsers } from '../server/agent-browser.ts';

test('browser commands are delivered in order to the originating desktop only', async () => {
  const browsers = new AgentBrowsers();
  const turn = { projectId: randomUUID(), login: 'owner', conversationId: randomUUID() };
  const key = randomUUID(), id = randomUUID();
  await browsers.withRun(id, turn, key, async () => ({ status: 'queued' }));
  assert.equal(browsers.forClient(id, turn.projectId, turn.login, randomUUID()), undefined);
  assert.equal(browsers.forClient(id, turn.projectId, 'different-owner', key), undefined);
  assert.equal(browsers.forTurn(id, { ...turn, conversationId: randomUUID() }), undefined);
  const agent = browsers.forTurn(id, turn);
  const desktop = browsers.forClient(id, turn.projectId, turn.login, key);
  assert(agent && desktop);
  const signal = new AbortController().signal;
  const first = agent.execute({ action: 'snapshot' }, signal);
  const second = agent.execute({ action: 'click', target: { ref: 'e1' } }, signal);
  const { request } = await desktop.next(signal);
  assert.equal(request?.command.action, 'snapshot');
  const following = desktop.next(signal);
  desktop.reply(randomUUID(), { value: { ignored: true } });
  desktop.reply(request!.id, { value: { elements: ['e1'] } });
  assert.deepEqual(await first, { value: { elements: ['e1'] } });
  const next = (await following).request;
  assert.deepEqual(next?.command, { action: 'click', target: { ref: 'e1' } });
  desktop.reply(request!.id, { value: { ignored: true } });
  desktop.reply(next!.id, { value: { performed: 'click' } });
  assert.deepEqual(await second, { value: { performed: 'click' } });
  const waiting = desktop.next(signal);
  browsers.close(id);
  assert.deepEqual(await waiting, { done: true });
});

test('a cancelled browser command is removed before the desktop can claim it', async () => {
  const browsers = new AgentBrowsers();
  const turn = { projectId: randomUUID(), login: 'owner', conversationId: randomUUID() };
  const id = randomUUID();
  await browsers.withRun(id, turn, randomUUID(), async () => ({ status: 'queued' }));
  const channel = browsers.forTurn(id, turn)!;
  const controller = new AbortController();
  const command = channel.execute({ action: 'press', key: 'Space' }, controller.signal);
  controller.abort();
  await assert.rejects(command, { name: 'AbortError' });
  const waiting = channel.next(AbortSignal.timeout(500));
  browsers.close(id);
  assert.deepEqual(await waiting, { done: true });
});
