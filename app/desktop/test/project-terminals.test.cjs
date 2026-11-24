const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const test = require('node:test');
const { sshTerminalLocation } = require('../project-terminals.cjs');

test('SSH terminals use the selected desktop destination and an owned project path', async () => {
  const id = randomUUID();
  const managed = randomUUID();
  const location = { host: { kind: 'ssh', destination: 'native' }, directory: "/home/user/素材'项目" };
  const client = { destination: 'ssh://user@shared-host:2222', catalog: async () => ({ aliases: ['native'], projects: [
    { id, role: 'owner', location }, { id: managed, role: 'owner' },
  ] }) };
  const host = { kind: 'ssh', destination: client.destination };
  assert.deepEqual(await sshTerminalLocation(client, id), { host, directory: location.directory });
  assert.deepEqual(await sshTerminalLocation(client, managed), { host, directory: null });
  await assert.rejects(sshTerminalLocation(client, randomUUID()), /不允许/);
  location.host.destination = 'another-host';
  await assert.rejects(sshTerminalLocation(client, id), /另一台主机/);
});
