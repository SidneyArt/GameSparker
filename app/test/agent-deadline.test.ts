import assert from 'node:assert/strict';
import test from 'node:test';
import { interactiveTurnIdleTimeout, interactiveTurnTimeout, watchAgentRun } from '../server/agent-deadline.ts';
import { TurnInputs } from '../server/agent-input.ts';
import { TurnApprovals } from '../server/agent-permissions.ts';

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

test('pending approvals and questions pause inactivity until the last reply', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  t.mock.method(performance, 'now', Date.now);
  const deadline = watchAgentRun(new AbortController().signal, interactiveTurnTimeout, interactiveTurnIdleTimeout);
  t.after(deadline.close);
  const approvals = new TurnApprovals(deadline.signal);
  const inputs = new TurnInputs(deadline.signal);

  t.mock.timers.tick(interactiveTurnIdleTimeout - 1);
  const approved = deadline.waitForUser(approvals.request({ title: '确认操作' }));
  const answered = deadline.waitForUser(inputs.request({ key: '83d906e1-9945-45f6-9c70-7bd2cba9f43c',
    questions: [{ id: 'choice', question: '选择尺寸', options: [{ label: '小', description: '' }] }] }));
  t.mock.timers.tick(interactiveTurnIdleTimeout);
  assert.equal(deadline.signal.aborted, false);
  approvals.respond(approvals.current()[0].id, true);
  assert.equal(await approved, true);
  t.mock.timers.tick(interactiveTurnIdleTimeout);
  assert.equal(deadline.signal.aborted, false);
  inputs.respond(inputs.current()[0].id, { choice: '小' });
  assert.deepEqual(await answered, { choice: { answers: ['小'] } });
  t.mock.timers.tick(interactiveTurnIdleTimeout - 1);
  assert.equal(deadline.signal.aborted, false);
  t.mock.timers.tick(1);
  assert.match(deadline.signal.reason.message, /长时间没有进展/);
});

test('an approval wait still ends on the total time limit or Stop', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  t.mock.method(performance, 'now', Date.now);
  const cancel = new AbortController();
  const timed = watchAgentRun(cancel.signal, interactiveTurnTimeout, interactiveTurnIdleTimeout);
  t.after(timed.close);
  const pending = timed.waitForUser(new TurnApprovals(timed.signal).request({ title: '确认操作' }));
  t.mock.timers.tick(interactiveTurnTimeout);
  assert.match(timed.signal.reason.message, /最长运行时限/);
  assert.equal(await pending, false);

  const stopped = watchAgentRun(cancel.signal, interactiveTurnTimeout, interactiveTurnIdleTimeout);
  t.after(stopped.close);
  const unanswered = stopped.waitForUser(new TurnApprovals(stopped.signal).request({ title: '确认操作' }));
  const reason = new Error('operator stopped');
  cancel.abort(reason);
  assert.equal(stopped.signal.reason, reason);
  assert.equal(await unanswered, false);
});
