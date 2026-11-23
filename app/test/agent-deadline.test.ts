import assert from 'node:assert/strict';
import test from 'node:test';
import { interactiveTurnIdleTimeout, interactiveTurnTimeout, watchAgentRun } from '../server/agent-deadline.ts';

test('a private Agent turn stays alive past six minutes while it is making progress', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  t.mock.method(performance, 'now', Date.now);
  const deadline = watchAgentRun(new AbortController().signal, interactiveTurnTimeout, interactiveTurnIdleTimeout);
  t.after(deadline.close);
  t.mock.timers.tick(7 * 60_000);
  assert.equal(deadline.signal.aborted, false);
  deadline.activity();
  t.mock.timers.tick(7 * 60_000);
  assert.equal(deadline.signal.aborted, false);
  t.mock.timers.tick(3 * 60_000);
  assert.match(deadline.signal.reason?.message ?? '', /长时间没有进展/);
});

test('Agent activity cannot postpone the total deadline, and Stop cancels immediately', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  t.mock.method(performance, 'now', Date.now);
  const cancel = new AbortController();
  const deadline = watchAgentRun(cancel.signal, interactiveTurnTimeout, interactiveTurnIdleTimeout);
  t.after(deadline.close);
  for (let minute = 5; minute <= 60; minute += 5) {
    t.mock.timers.tick(5 * 60_000);
    deadline.activity();
    assert.equal(deadline.signal.aborted, minute === 60);
  }
  assert.match(deadline.signal.reason.message, /最长运行时限/);
  const stopped = watchAgentRun(cancel.signal, interactiveTurnTimeout, interactiveTurnIdleTimeout);
  const reason = new Error('operator stopped');
  cancel.abort(reason);
  assert.equal(stopped.signal.reason, reason);
});
