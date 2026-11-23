import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { DesktopAgents } from '../server/desktop-agent.ts';
import { projectRunsOnDesktop } from '../shared/contracts.ts';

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
  async function nextPacket() {
    while (true) {
      const line = await replies.next();
      assert(!line.done);
      if (line.value) return JSON.parse(line.value);
    }
  }
  const reply = (frame: object) => channel.receive(Buffer.from(JSON.stringify(frame) + '\n'));
  const profile = channel.profile();
  const describe = await nextPacket();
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
  const turn = await nextPacket();
  assert.equal(turn.method, 'turn');
  reply({ requestId: turn.id, event: 'text', value: 'Windows' });
  reply({ requestId: turn.id, call: 'tool', name: 'save_asset_edit', callId: 'tool-1' });
  const write = await nextPacket();
  assert.equal(write.method, 'writeAsset');
  assert.equal(write.params.relative, 'docs/notes.md');
  assert.equal(Buffer.from(write.params.data, 'base64').toString(), 'updated');
  reply({ id: write.id, result: null });
  assert.deepEqual(await nextPacket(), { callId: 'tool-1', result: 'fixture asset saved' });
  reply({ requestId: turn.id, event: 'text', value: ' project' });
  reply({ id: turn.id, result: { model: 'DeepSeek Flash' } });
  assert.deepEqual(await result, { model: 'DeepSeek Flash' });
  assert.deepEqual(stream, ['Windows', ' project']);
  agents.close('run');
  assert.throws(() => agents.get('run', scope, key), /桌面客户端/);
  await assert.rejects(channel.request(destination, 'turn', {}), /本机 Agent 连接已断开/);
});

test('both a bound Windows directory and the materialized example use the desktop host', () => {
  assert(projectRunsOnDesktop({ location: { host: { kind: 'local' }, directory: 'C:/fixture', svnUrl: null } }));
  assert(projectRunsOnDesktop({ location: null, localSample: true }));
  assert(!projectRunsOnDesktop({ location: null, localSample: false }));
  assert(!projectRunsOnDesktop({ location: { host: { kind: 'ssh', destination: 'example' }, directory: '/fixture', svnUrl: null } }));
});
