import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { AppError } from '../server/config.ts';
import { interactiveTurnStopTimeout } from '../server/agent-deadline.ts';
import { RemoteAgentTransport } from '../server/remote-agent-transport.ts';

const worker = String.raw`
const readline = require('node:readline');
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
const tools = new Map();
const cancellations = new Set();
let stoppingTurn;
let unresponsiveTurn;
const cycles = new Map();
const lines = readline.createInterface({ input: process.stdin });
function nextTool(id, index) {
  const callId = id + ':' + index;
  tools.set(callId, id);
  send({ requestId: id, callId, call: 'tool', name: 'read_asset', value: index });
}
lines.on('line', line => {
  const message = JSON.parse(line);
  if (message.cancel) {
    cancellations.add(message.cancel);
    if (message.cancel === unresponsiveTurn) return;
    if (stoppingTurn === message.cancel) {
      setTimeout(() => {
        stoppingTurn = undefined;
        send({ id: message.cancel, error: { status: 499, message: 'stopped after cleanup' } });
      }, 180);
      return;
    }
    send({ id: message.cancel, error: { status: 409, message: 'cancelled by coordinator' } });
    return;
  }
  if (message.callId) {
    const id = tools.get(message.callId);
    tools.delete(message.callId);
    if (cycles.has(id)) {
      const next = cycles.get(id) + 1;
      if (next < 300) {
        cycles.set(id, next);
        nextTool(id, next);
      } else {
        cycles.delete(id);
        send({ id, result: next });
      }
      return;
    }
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
  } else if (params?.kind === 'slow-stop') {
    stoppingTurn = id;
    send({ requestId: id, event: 'steerReady', value: true });
  } else if (params?.kind === 'unresponsive-stop') {
    unresponsiveTurn = id;
    send({ requestId: id, event: 'steerReady', value: true });
  } else if (params?.kind === 'next-turn' && stoppingTurn) {
    send({ id, error: { status: 409, message: 'previous turn is still stopping' } });
  } else if (params?.kind === 'many-tools') {
    cycles.set(id, 0);
    nextTool(id, 0);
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
  for (const destination of ['-Fconfig', 'ssh://user:secret@render-host', 'ssh://render-host:65536', 'render-host ; hostname']) {
    await assert.rejects(transport.request(destination, 'settings', null), { statusCode: 400 });
  }
  assert.equal(launches.length, 0);
  const late = transport.request('ssh://artist@render-host:02222/', 'settings', { delay: 50, value: 'late' });
  const fast = transport.request('ssh://artist@render-host:2222', 'describe', { value: 'fast' });
  assert.deepEqual(await fast, { params: { value: 'fast' }, cancelled: 0 });
  assert.deepEqual(await late, { params: { delay: 50, value: 'late' }, cancelled: 0 });
  assert.equal(launches.length, 1);
  const args = launches[0];
  assert.deepEqual(args.slice(-7, -1), ['-l', 'artist', '-p', '2222', '--', 'render-host']);
  assert(args.includes('StrictHostKeyChecking=yes'));
  assert(args.includes('ClearAllForwardings=yes'));
  assert(args.includes('ForwardAgent=no'));
  assert.match(args.at(-1)!, /exec "\$launcher"/);
  assert.match(args.at(-1)!, /remote-agent-worker\.ts/);
  assert.match(args.at(-1)!, /exec node .+"\$worker"/);
  assert(!args.at(-1)!.includes('artist') && !args.at(-1)!.includes('render-host'));
});

test('SSH transport preserves streaming and callback order and carries worker errors', async t => {
  const { transport } = fixture();
  t.after(() => transport.close());
  const delivered: unknown[] = [];
  const result = await transport.request('render-host', 'turn', { kind: 'stream' }, {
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
  const denied = await transport.request('render-host', 'turn', { kind: 'stream' }, {
    onCall: async () => { throw new AppError(403, 'resource access denied'); },
  });
  assert.deepEqual(denied, { status: 403, message: 'resource access denied' });
  await assert.rejects(transport.request('render-host', 'describe', { kind: 'error' }), { statusCode: 422, message: 'remote validation failed' });
});

test('SSH transport forwards cancellation, tolerates its late response and rejects pending work on shutdown', async t => {
  const { transport, launches } = fixture();
  t.after(() => transport.close());
  const start = Promise.withResolvers<void>();
  const controller = new AbortController();
  const pending = transport.request('render-host', 'turn', { kind: 'pending' }, { signal: controller.signal, onEvent: () => start.resolve() });
  const aborted = assert.rejects(pending, { message: 'user stopped' });
  await start.promise;
  controller.abort(new Error('user stopped'));
  await aborted;
  assert.deepEqual(await transport.request('render-host', 'settings', null), { params: null, cancelled: 1 });
  assert.equal(launches.length, 1);
  const next = transport.request('render-host', 'turn', { kind: 'pending' });
  const stopped = assert.rejects(next, { statusCode: 503, message: '远程 Agent 连接正在关闭。' });
  transport.close();
  await stopped;
  await assert.rejects(transport.request('render-host', 'settings', null), { statusCode: 503 });
});

test('SSH steering reaches the existing turn and cancellation waits for the worker to finish', async t => {
  const { transport, launches } = fixture();
  t.after(() => transport.close());
  const ready = Promise.withResolvers<void>();
  const controller = new AbortController();
  const turn = transport.request('render-host', 'turn', { kind: 'slow-stop' }, {
    signal: controller.signal, onEvent: event => { if (event === 'steerReady') ready.resolve(); },
  });
  const stopped = assert.rejects(turn, { message: 'operator stopped' });
  await ready.promise;
  const params = { prompt: 'Continue checking the sprite' };
  assert.deepEqual(await transport.request('render-host', 'steer', params), { params, cancelled: 0 });
  controller.abort(new Error('operator stopped'));
  assert.equal(await Promise.race([stopped.then(() => 'finished'), delay(40, 'waiting')]), 'waiting');
  await stopped;
  assert.deepEqual(await transport.request('render-host', 'turn', { kind: 'next-turn' }), { params: { kind: 'next-turn' }, cancelled: 1 });
  assert.equal(launches.length, 1);
});

test('long SSH turns can complete more than 256 sequential workspace tool calls', async t => {
  const { transport } = fixture();
  t.after(() => transport.close());
  let calls = 0;
  assert.equal(await transport.request('render-host', 'turn', { kind: 'many-tools' }, {
    async onCall(_call, _name, index) { assert.equal(index, calls++); return index; },
  }), 300);
  assert.equal(calls, 300);
});

test('an unresponsive SSH cancellation discards the connection before the next turn', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { transport, launches } = fixture();
  t.after(() => transport.close());
  const first = Promise.withResolvers<void>();
  const controller = new AbortController();
  const turn = transport.request('render-host', 'turn', { kind: 'unresponsive-stop' }, { signal: controller.signal,
    onEvent: () => first.resolve(),
  });
  const stopped = assert.rejects(turn, { message: 'operator stopped an unresponsive turn' });
  await first.promise;
  controller.abort(new Error('operator stopped an unresponsive turn'));
  t.mock.timers.tick(interactiveTurnStopTimeout);
  await stopped;
  assert.deepEqual(await transport.request('render-host', 'turn', { kind: 'next-turn' }), { params: { kind: 'next-turn' }, cancelled: 0 });
  assert.equal(launches.length, 2);
});

test('SSH transport hides subprocess stderr and can reconnect after invalid protocol frames', async t => {
  const { transport, launches } = fixture();
  t.after(() => transport.close());
  await assert.rejects(transport.request('render-host', 'settings', { kind: 'close' }), (error: unknown) =>
    error instanceof AppError && error.statusCode === 503 && !error.message.includes('FIXTURE SECRET'));
  await assert.rejects(transport.request('render-host', 'settings', { kind: 'malformed' }), { statusCode: 502 });
  assert.deepEqual(await transport.request('render-host', 'settings', 'connected'), { params: 'connected', cancelled: 0 });
  assert.equal(launches.length, 3);
});
