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

test('unclassified text streams and settles into work or the answer without duplication', () => {
  const start = { answer: '', tools: [], work: [] as AgentWorkEntry[] };
  const first = { ...start, streamingText: '先检' };
  const partial = agentProgressSince(first, agentProgressCursor(start), true);
  assert.deepEqual(partial?.streamingText, { offset: 0, delta: '先检' });
  assert.deepEqual(applyAgentProgress(start, partial!), first);
  assert.equal(agentProgressSince(first, agentProgressCursor(start), false), undefined);

  const second = { ...first, streamingText: '先检查。' };
  const appended = agentProgressSince(second, agentProgressCursor(first), true);
  assert.deepEqual(appended?.streamingText, { offset: first.streamingText.length, delta: '查。' });
  assert.deepEqual(applyAgentProgress(first, appended!), second);

  const tool: ToolEvent = { name: 'find_assets', phase: 'finished' };
  const inspected = { ...start, tools: [tool], work: [{ kind: 'commentary', text: '先检查。', afterTools: 0 }] as AgentWorkEntry[],
    streamingText: '找到' };
  const work = agentProgressSince(inspected, agentProgressCursor(second), true);
  assert.deepEqual(work?.streamingText, { offset: 0, delta: '找到' });
  assert.deepEqual(applyAgentProgress(second, work!), inspected);

  const finished = { ...inspected, answer: '找到素材。', streamingText: '' };
  const final = agentProgressSince(finished, agentProgressCursor(inspected), true);
  assert.deepEqual(final?.streamingText, { offset: 0, delta: '' });
  assert.deepEqual(applyAgentProgress(inspected, final!), finished);
});
