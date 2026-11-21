import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { monitorProjectConnection } from '../web/project-connection.ts';
import type { ConnectionReading, ConnectionSnapshot } from '../web/project-connection.ts';

test('keeps an unavailable SSH project selected while retrying, then refreshes exactly once on recovery', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const samples: ConnectionReading[] = [
    { state: 'connected' }, { state: 'reconnecting' },
    { state: 'reconnecting' }, { state: 'directory-unavailable' }, { state: 'connected' }, { state: 'connected' },
  ];
  const observed: ConnectionSnapshot[] = [];
  const monitor = monitorProjectConnection(async () => samples.shift()!, value => observed.push(value));
  t.after(() => monitor.stop());
  await setImmediate();
  for (const ms of [12_000, 1000, 2000, 4000, 12_000]) {
    t.mock.timers.tick(ms);
    await setImmediate();
  }
  assert.equal(samples.length, 0);
  assert.deepEqual(observed, [
    { state: 'connected', revision: 1 }, { state: 'reconnecting', revision: 1 },
    { state: 'directory-unavailable', revision: 1 }, { state: 'connected', revision: 2 },
  ]);
});

test('coalesces concurrent probes and ignores results arriving after a network change or unmount', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const first = Promise.withResolvers<ConnectionReading>();
  const second = Promise.withResolvers<ConnectionReading>();
  const signals: AbortSignal[] = [];
  const states: ConnectionSnapshot[] = [];
  const monitor = monitorProjectConnection(signal => {
    signals.push(signal);
    return signals.length === 1 ? first.promise : second.promise;
  }, value => states.push(value));
  monitor.retry();
  assert.equal(signals.length, 1);
  monitor.offline();
  assert(signals[0].aborted);
  monitor.retry();
  first.resolve({ state: 'connected' });
  await setImmediate();
  assert.deepEqual(states.map(value => value.state), ['reconnecting']);
  monitor.stop();
  assert(signals[1].aborted);
  second.resolve({ state: 'connected' });
  t.mock.timers.tick(60_000);
  await setImmediate();
  assert.equal(signals.length, 2);
  assert.deepEqual(states.map(value => value.state), ['reconnecting']);
});

test('a stuck connection attempt times out and retries even if the native probe ignores cancellation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  const states: ConnectionSnapshot[] = [];
  const monitor = monitorProjectConnection(async () => {
    if (++calls === 1) return new Promise<never>(() => {});
    return { state: 'connected' };
  }, value => states.push(value));
  t.after(() => monitor.stop());
  t.mock.timers.tick(18_000);
  await setImmediate();
  t.mock.timers.tick(1000);
  await setImmediate();
  assert.equal(calls, 2);
  assert.deepEqual(states.map(value => value.state), ['reconnecting', 'connected']);
});
