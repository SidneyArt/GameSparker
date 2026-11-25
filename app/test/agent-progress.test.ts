import assert from 'node:assert/strict';
import test from 'node:test';
import { agentProgressCursor, agentProgressSince, applyAgentProgress } from '../shared/agent-progress.ts';
import type { AgentWorkEntry, ToolEvent } from '../shared/contracts.ts';

test('Agent progress extends a sent commentary and appends new work and tools in the same frame', () => {
  const thinking = { kind: 'thinking', afterTools: 0 } as const;
  const first = { kind: 'commentary', text: '正在检查', afterTools: 0 } as const;
  const previous = { answer: '', tools: [], work: [thinking, first] };
  const tool: ToolEvent = { name: 'list_assets', phase: 'finished' };
  const next = {
    answer: '结果',
    tools: [tool],
    work: [thinking, { ...first, text: first.text + '项目。' }, { kind: 'commentary', text: '继续验证。', afterTools: 1 }] as AgentWorkEntry[],
  };
  const cursor = agentProgressCursor(previous);
  const progress = agentProgressSince(next, cursor, true);
  assert.deepEqual(progress, {
    answerOffset: 0, delta: '结果', toolOffset: 0, tools: [tool],
    work: { offset: 2, entries: [next.work[2]], tail: { offset: first.text.length, delta: '项目。' } },
  });
  assert.deepEqual(applyAgentProgress(previous, progress!), next);
  assert.equal(agentProgressSince(next, agentProgressCursor(next), true), undefined);
});

test('legacy streams omit work deltas and answer-only updates reuse the displayed work log', () => {
  const work: AgentWorkEntry[] = [{ kind: 'commentary', text: '检查', afterTools: 0 }];
  const start = { answer: '开头', tools: [], work };
  const next = { ...start, answer: '开头加上结果', work: [{ ...work[0], text: '检查完成' }] };
  const progress = agentProgressSince(next, agentProgressCursor(start), false);
  assert.deepEqual(progress, { answerOffset: 2, delta: '加上结果', toolOffset: 0, tools: [] });
  const updated = applyAgentProgress(start, progress!);
  assert.equal(updated.work, work);
  assert.equal(updated.tools, start.tools);
  assert.equal(updated.answer, next.answer);
});
