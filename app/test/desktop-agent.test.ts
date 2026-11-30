import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { DesktopAgents } from '../server/desktop-agent.ts';
import { projectRunsOnDesktop } from '../shared/contracts.ts';

async function nextPacket(replies: AsyncIterator<string>) {
  while (true) {
    const line = await replies.next();
    assert(!line.done);
    if (line.value) return JSON.parse(line.value);
  }
}

test('a local turn receives streamed replies and callbacks only through its own desktop connection', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const agents = new DesktopAgents();
  t.after(() => agents.stop());
  const scope = { projectId: 'local-project', login: 'owner' };
  const key = 'key-from-client';
  const channel = agents.open('run', scope, key, 'device-id', true);
  assert.throws(() => agents.get('run', scope, 'wrong key'), /桌面客户端/);
  assert.throws(() => agents.get('run', { ...scope, login: 'someone-else' }, key), /桌面客户端/);
  assert.throws(() => agents.get('run', { ...scope, projectId: 'other-project' }, key), /桌面客户端/);
  assert.equal(agents.get('run', scope, key), channel);
  const replies = createInterface({ input: channel.packets })[Symbol.asyncIterator]();
  const read = () => nextPacket(replies);
  const reply = (frame: object) => channel.receive(Buffer.from(JSON.stringify(frame) + '\n'));
  const profile = channel.profile();
  const describe = await read();
  assert.equal(describe.method, 'describe');
  reply({ id: describe.id, result: { agentPermissions: true } });
  const { destination, transport } = await profile;
  assert.equal(destination, 'desktop:device-id');
  assert.equal(transport, channel);
  channel.accept();
  t.mock.timers.tick(20 * 60_000);
  assert.equal(agents.get('run', scope, key), channel);

  const stream: unknown[] = [];
  const result = channel.request(destination, 'turn', { runner: 'deepseek-harness' }, {
    onEvent: (_event, value) => { stream.push(value); },
    onCall: async (call, name) => {
      assert.equal(call, 'tool');
      assert.equal(name, 'save_asset_edit');
      await channel.writeAsset('docs/notes.md', 'a'.repeat(64), 'b'.repeat(64), Buffer.from('updated'), AbortSignal.timeout(5000));
      return 'fixture asset saved';
    },
  });
  const turn = await read();
  assert.equal(turn.method, 'turn');
  reply({ requestId: turn.id, event: 'text', value: 'Windows' });
  reply({ requestId: turn.id, call: 'tool', name: 'save_asset_edit', callId: 'tool-1' });
  const write = await read();
  assert.equal(write.method, 'writeAsset');
  assert.equal(write.params.relative, 'docs/notes.md');
  assert.equal(Buffer.from(write.params.data, 'base64').toString(), 'updated');
  reply({ id: write.id, result: null });
  assert.deepEqual(await read(), { callId: 'tool-1', result: 'fixture asset saved' });
  reply({ requestId: turn.id, event: 'text', value: ' project' });
  reply({ id: turn.id, result: { model: 'DeepSeek Flash' } });
  assert.deepEqual(await result, { model: 'DeepSeek Flash' });
  assert.deepEqual(stream, ['Windows', ' project']);
  agents.close('run');
  assert.throws(() => agents.get('run', scope, key), /桌面客户端/);
  await assert.rejects(channel.request(destination, 'turn', {}), /本机 Agent 连接已断开/);
});

test('large HTML writes carry a scoped transfer ID instead of embedding the file in an Agent frame', async t => {
  const agents = new DesktopAgents();
  t.after(() => agents.stop());
  const scope = { projectId: 'fixture-project', login: 'owner' };
  const channel = agents.open('run', scope, 'fixture-key', 'fixture-device', true, true, false, true);
  const other = agents.open('other', scope, 'other-key', 'fixture-device', true, true, false, true);
  const messages = createInterface({ input: channel.packets })[Symbol.asyncIterator]();
  const html = Buffer.alloc(49 * 1024 ** 2);
  const pending = channel.writeAsset('game.html', 'a'.repeat(64), null, html, AbortSignal.timeout(10000));
  const packet = await nextPacket(messages);
  assert.equal(packet.method, 'writeAsset');
  assert.equal(packet.params.data, undefined);
  assert.equal(channel.assetTransfer(packet.params.transfer), html);
  assert.throws(() => other.assetTransfer(packet.params.transfer), /找不到/);
  channel.receive(Buffer.from(JSON.stringify({ id: packet.id, result: null }) + '\n'));
  await pending;
  assert.throws(() => channel.assetTransfer(packet.params.transfer), /找不到/);
});

test('both a bound Windows directory and the materialized example use the desktop host', () => {
  assert(projectRunsOnDesktop({ location: { host: { kind: 'local' }, directory: 'C:/fixture', svnUrl: null } }));
  assert(projectRunsOnDesktop({ location: null, localSample: true }));
  assert(!projectRunsOnDesktop({ location: null, localSample: false }));
  assert(!projectRunsOnDesktop({ location: { host: { kind: 'ssh', destination: 'example' }, directory: '/fixture', svnUrl: null } }));
});

test('a pending native question leaves the desktop Agent event stream responsive', { timeout: 5000 }, async t => {
  const channels = new DesktopAgents();
  t.after(() => channels.stop());
  const channel = channels.open('question-run', { projectId: 'fixture-project', login: 'owner' }, 'key-from-client', 'fixture-device');
  channel.accept();
  const messages = createInterface({ input: channel.packets })[Symbol.asyncIterator]();
  const read = () => nextPacket(messages);
  const reply = (frame: object) => channel.receive(Buffer.from(JSON.stringify(frame) + '\n'));
  const answers = Promise.withResolvers<object>();
  const started = Promise.withResolvers<void>();
  const childReceived = Promise.withResolvers<void>();
  const events: string[] = [];
  const request = channel.request('desktop:fixture-device', 'turn', { runner: 'codex' }, {
    onCall: async call => { assert.equal(call, 'input'); started.resolve(); return answers.promise; },
    onEvent: event => {
      events.push(event);
      if (event === 'subagent') childReceived.resolve();
      if (event === 'inputCancelled') answers.resolve({});
    },
  });
  const turn = await read();
  reply({ requestId: turn.id, call: 'input', callId: 'question-1' });
  await started.promise;
  reply({ requestId: turn.id, event: 'subagent', value: { id: 'child' } });
  await childReceived.promise;
  reply({ requestId: turn.id, event: 'inputCancelled', value: 'question-key' });
  assert.deepEqual(await read(), { callId: 'question-1', result: {} });
  reply({ id: turn.id, result: { model: 'fixture' } });
  await request;
  assert.ok(events.includes('subagent'));
  assert.ok(events.includes('inputCancelled'));
});
