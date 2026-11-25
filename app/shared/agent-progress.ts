import type { AgentProgress, AgentRun } from './contracts.ts';

type RunOutput = Pick<AgentRun, 'answer' | 'tools' | 'work'>;

export function agentProgressCursor(output: RunOutput) {
  const tail = output.work?.at(-1);
  return { answer: output.answer.length, tools: output.tools.length, work: output.work?.length ?? 0,
    tail: tail?.kind === 'commentary' ? tail.text.length : 0 };
}

export function agentProgressSince(output: RunOutput, cursor: ReturnType<typeof agentProgressCursor>, includeWork: boolean): AgentProgress | undefined {
  const delta = output.answer.slice(cursor.answer);
  const tools = output.tools.slice(cursor.tools);
  const progress: AgentProgress = { answerOffset: cursor.answer, delta, toolOffset: cursor.tools, tools };
  if (includeWork && output.work) {
    // During a turn, text and tools append. Commentary can also extend the last work entry.
    const previous = output.work[cursor.work - 1];
    const tail = previous?.kind === 'commentary' ? previous.text.slice(cursor.tail) : '';
    const entries = output.work.slice(cursor.work);
    if (tail || entries.length) progress.work = { offset: cursor.work, entries, ...(tail && { tail: { offset: cursor.tail, delta: tail } }) };
  }
  if (delta || tools.length || progress.work) return progress;
}

export function applyAgentProgress(output: RunOutput, progress: AgentProgress): RunOutput {
  let work = output.work;
  const patch = progress.work;
  if (patch) {
    work = (work ?? []).slice(0, patch.offset);
    const last = work.at(-1);
    if (patch.tail && last?.kind === 'commentary') {
      work[work.length - 1] = { ...last, text: last.text.slice(0, patch.tail.offset) + patch.tail.delta };
    }
    work.push(...patch.entries);
  }
  return {
    answer: progress.delta ? output.answer.slice(0, progress.answerOffset) + progress.delta : output.answer,
    tools: progress.tools.length ? [...output.tools.slice(0, progress.toolOffset), ...progress.tools] : output.tools,
    work,
  };
}
