import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type pg from 'pg';
import { AgentBrowsers } from '../server/agent-browser.ts';
import { AgentStage } from '../server/agent-stage.ts';
import { workspaceTools } from '../server/agent-tools.ts';
import { FileObjects } from '../server/files.ts';
import type { BrowserCommand } from '../shared/browser-control.ts';

test('device and layout tools use the shared preview channel and validate orientation', async () => {
  const commands: BrowserCommand[] = [];
  const pool = { query: async () => ({ rows: [{ role: 'owner' }] }) } as unknown as pg.Pool;
  const tools = workspaceTools(pool, new FileObjects('.'), randomUUID(), 'owner', new AgentStage('.', []),
    new AbortController().signal, false, false, async () => undefined, { browser: {
      async run(command) { commands.push(command); return { value: {} }; },
      async game() { return { filename: 'game.html', previewUrl: '/fixture' }; },
    } });
  const call = (name: string, input: object) => tools.find(tool => tool.name === name)!.execute(input);
  await call('browser_list_devices', {});
  await call('browser_set_device', { device: 'iPhone 17e', orientation: 'landscape' });
  await call('browser_check_layout', {});
  await call('browser_check_layout', { device: 'iPad Mini' });
  await call('browser_set_device', { device: null });
  await assert.rejects(call('browser_check_layout', { orientation: 'portrait' }), /设备名称/);
  await assert.rejects(call('browser_set_device', { device: 'iPad Mini', orientation: 'sideways' }));
  await assert.rejects(call('browser_check_layout', { device: 'iPad Mini', width: 4096 }));
  assert.deepEqual(JSON.parse(JSON.stringify(commands)), [
    { action: 'listDevices' }, { action: 'setDevice', selection: { name: 'iPhone 17e', orientation: 'landscape' } },
    { action: 'checkLayout' }, { action: 'checkLayout', selection: { name: 'iPad Mini' } },
    { action: 'setDevice', selection: { name: null } },
  ]);
});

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
