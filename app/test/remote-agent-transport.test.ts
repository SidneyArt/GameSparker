import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { AppError } from '../server/config.ts';
import { RemoteAgentTransport } from '../server/remote-agent-transport.ts';

const worker = String.raw`
const readline = require('node:readline');
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
const tools = new Map();
const cancellations = new Set();
const lines = readline.createInterface({ input: process.stdin });
lines.on('line', line => {
  const message = JSON.parse(line);
  if (message.cancel) {
    cancellations.add(message.cancel);
    send({ id: message.cancel, error: { status: 409, message: 'cancelled by coordinator' } });
    return;
  }
  if (message.callId) {
    const id = tools.get(message.callId);
    tools.delete(message.callId);
    send({ requestId: id, event: 'tool', value: message.result ?? message.error });
    send({ id, result: message.result ?? message.error });
    return;
  }
  const { id, params } = message;
  if (params?.kind === 'stream') {
    const first = Buffer.from(JSON.stringify({ requestId: id, event: 'text', value: '素材' }) + '\n');
    const split = first.indexOf(Buffer.from('素材')) + 1;
    process.stdout.write(first.subarray(0, split));
    setTimeout(() => {
      process.stdout.write(first.subarray(split));
      send({ requestId: id, event: 'thread', value: 'thread-id' });
      const callId = 'fixture-tool-' + id;
      tools.set(callId, id);
      send({ requestId: id, callId, call: 'tool', name: 'read_asset', value: 'folder/art.png' });
    }, 5);
  } else if (params?.kind === 'pending') {
    send({ requestId: id, event: 'thread', value: 'start' });
  } else if (params?.kind === 'close') {
    process.stderr.write('DO NOT DISCLOSE THE FIXTURE SECRET');
    process.exit(1);
  } else if (params?.kind === 'malformed') {
    process.stdout.write('not JSON\n');
  } else if (params?.kind === 'error') {
    send({ id, error: { status: 422, message: 'remote validation failed' } });
  } else {
    setTimeout(() => send({ id, result: { params, cancelled: cancellations.size } }), params?.delay || 0);
  }
});
`;

function fixture() {
  const launches: string[][] = [];
  const transport = new RemoteAgentTransport(args => {
    launches.push(args);
    return spawn(process.execPath, ['-e', worker], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  });
  return { transport, launches };
}

test('SSH transport validates destinations and reuses a host connection for independent outstanding requests', async t => {
  const { transport, launches } = fixture();
  t.after(() => transport.close());
  for (const destination of ['-Fconfig', 'ssh://user:secret@deployment_host', 'ssh://deployment_host:65536', 'deployment_host ; hostname']) {
    await assert.rejects(transport.request(destination, 'settings', null), { statusCode: 400 });
  }
  assert.equal(launches.length, 0);
  const late = transport.request('ssh://artist@deployment_host:02222/', 'settings', { delay: 50, value: 'late' });
  const fast = transport.request('ssh://artist@deployment_host:2222', 'describe', { value: 'fast' });
  assert.deepEqual(await fast, { params: { value: 'fast' }, cancelled: 0 });
  assert.deepEqual(await late, { params: { delay: 50, value: 'late' }, cancelled: 0 });
  assert.equal(launches.length, 1);
  const args = launches[0];
  assert.deepEqual(args.slice(-7, -1), ['-l', 'artist', '-p', '2222', '--', 'deployment_host']);
  assert(args.includes('StrictHostKeyChecking=yes'));
  assert(args.includes('ClearAllForwardings=yes'));
  assert(args.includes('ForwardAgent=no'));
  assert.match(args.at(-1)!, /node .*remote-agent-worker\.ts/);
  assert(!args.at(-1)!.includes('artist') && !args.at(-1)!.includes('deployment_host'));
});

test('SSH transport preserves streaming and callback order and carries worker errors', async t => {
  const { transport } = fixture();
  t.after(() => transport.close());
  const delivered: unknown[] = [];
  const result = await transport.request('deployment_host', 'turn', { kind: 'stream' }, {
    onEvent: async (event, value) => {
      if (event === 'text') await delay(15);
      delivered.push([event, value]);
    },
    onCall: async (call, name, value) => {
      delivered.push([call, name, value]);
      return { hash: 'fixture' };
    },
  });
  assert.deepEqual(result, { hash: 'fixture' });
  assert.deepEqual(delivered, [
    ['text', '素材'], ['thread', 'thread-id'], ['tool', 'read_asset', 'folder/art.png'], ['tool', { hash: 'fixture' }],
  ]);
  const denied = await transport.request('deployment_host', 'turn', { kind: 'stream' }, {
    onCall: async () => { throw new AppError(403, 'resource access denied'); },
  });
  assert.deepEqual(denied, { status: 403, message: 'resource access denied' });
  await assert.rejects(transport.request('deployment_host', 'describe', { kind: 'error' }), { statusCode: 422, message: 'remote validation failed' });
});

test('SSH transport forwards cancellation, tolerates its late response and rejects pending work on shutdown', async t => {
  const { transport, launches } = fixture();
  t.after(() => transport.close());
  const start = Promise.withResolvers<void>();
  const controller = new AbortController();
  const pending = transport.request('deployment_host', 'turn', { kind: 'pending' }, { signal: controller.signal, onEvent: () => start.resolve() });
  const aborted = assert.rejects(pending, { message: 'user stopped' });
  await start.promise;
  controller.abort(new Error('user stopped'));
  await aborted;
  assert.deepEqual(await transport.request('deployment_host', 'settings', null), { params: null, cancelled: 1 });
  assert.equal(launches.length, 1);
  const next = transport.request('deployment_host', 'turn', { kind: 'pending' });
  const stopped = assert.rejects(next, { statusCode: 503, message: '远程 Agent 连接正在关闭。' });
  transport.close();
  await stopped;
  await assert.rejects(transport.request('deployment_host', 'settings', null), { statusCode: 503 });
});

test('SSH transport hides subprocess stderr and can reconnect after invalid protocol frames', async t => {
  const { transport, launches } = fixture();
  t.after(() => transport.close());
  await assert.rejects(transport.request('deployment_host', 'settings', { kind: 'close' }), (error: unknown) =>
    error instanceof AppError && error.statusCode === 503 && !error.message.includes('FIXTURE SECRET'));
  await assert.rejects(transport.request('deployment_host', 'settings', { kind: 'malformed' }), { statusCode: 502 });
  assert.deepEqual(await transport.request('deployment_host', 'settings', 'connected'), { params: 'connected', cancelled: 0 });
  assert.equal(launches.length, 3);
});
