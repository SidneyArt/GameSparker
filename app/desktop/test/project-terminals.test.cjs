const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const { registerProjectTerminals, sshTerminalLocation } = require('../project-terminals.cjs');

test('SSH terminals use the selected desktop destination and an owned project path', async () => {
  const id = randomUUID();
  const managed = randomUUID();
  const location = { host: { kind: 'ssh', destination: 'native' }, directory: "/home/user/素材'项目" };
  let receivedSignal;
  const client = { destination: 'ssh://user@shared-host:2222', async catalog(signal) {
    receivedSignal = signal;
    return { aliases: ['native'], projects: [{ id, role: 'owner', location }, { id: managed, role: 'owner' }] };
  } };
  const host = { kind: 'ssh', destination: client.destination };
  const { signal } = new AbortController();
  assert.deepEqual(await sshTerminalLocation(client, id, signal), { host, directory: location.directory });
  assert.equal(receivedSignal, signal);
  assert.deepEqual(await sshTerminalLocation(client, managed), { host, directory: null });
  await assert.rejects(sshTerminalLocation(client, randomUUID()), /不允许/);
  location.host.destination = 'another-host';
  await assert.rejects(sshTerminalLocation(client, id), /另一台主机/);
});

test('closing a terminal cancels its pending project lookup', async () => {
  const handlers = new Map();
  const window = Object.assign(new EventEmitter(), { webContents: new EventEmitter() });
  const entered = Promise.withResolvers();
  const finishLookup = Promise.withResolvers();
  registerProjectTerminals({
    ipcMain: {
      handle: (channel, handler) => handlers.set(channel, handler),
      removeHandler: channel => handlers.delete(channel),
    },
    window,
    fromWorkspace: () => true,
    locationFor: (_project, _origin, signal) => {
      entered.resolve(signal);
      return finishLookup.promise;
    },
  });

  const id = randomUUID();
  const opening = handlers.get('desktop:terminal:start')({}, id, randomUUID());
  const cancelled = assert.rejects(opening, /终端已关闭/);
  try {
    const signal = await entered.promise;
    handlers.get('desktop:terminal:close')({}, id);
    assert.equal(signal?.aborted, true);
  } finally {
    finishLookup.resolve({ host: { kind: 'local' }, directory: 'unused' });
    await cancelled;
    window.emit('closed');
  }
});
