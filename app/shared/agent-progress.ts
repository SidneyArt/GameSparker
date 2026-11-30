import type { AgentProgress, AgentRun, AgentSubagent } from './contracts.ts';

type RunOutput = Pick<AgentRun, 'answer' | 'tools' | 'work' | 'streamingText' | 'subagents'>;

export function mergeSubagents(previous: AgentSubagent[] | undefined, updates: AgentSubagent[]) {
  const agents = new Map(previous?.map(agent => [agent.id, agent]));
  for (const agent of updates) agents.set(agent.id, agent);
  return [...agents.values()];
}

export function agentProgressCursor(output: RunOutput) {
  const tail = output.work?.at(-1);
  return { answer: output.answer.length, tools: output.tools.length, work: output.work?.length ?? 0,
    tail: tail?.kind === 'commentary' ? tail.text.length : 0, streamingText: output.streamingText ?? '',
    subagents: output.subagents };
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
  const streamingText = output.streamingText ?? '';
  if (includeWork && cursor.streamingText !== streamingText) {
    const offset = streamingText.startsWith(cursor.streamingText) ? cursor.streamingText.length : 0;
    progress.streamingText = { offset, delta: streamingText.slice(offset) };
  }
  if (includeWork && output.subagents !== cursor.subagents) {
    const previous = new Set(cursor.subagents);
    const updates = output.subagents?.filter(agent => !previous.has(agent));
    if (updates?.length) progress.subagents = updates;
  }
  if (delta || tools.length || progress.work || progress.streamingText || progress.subagents) return progress;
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
  const streamed = progress.streamingText;
  const streamingText = streamed ? (output.streamingText ?? '').slice(0, streamed.offset) + streamed.delta : output.streamingText;
  return {
    answer: progress.delta ? output.answer.slice(0, progress.answerOffset) + progress.delta : output.answer,
    tools: progress.tools.length ? [...output.tools.slice(0, progress.toolOffset), ...progress.tools] : output.tools,
    work,
    ...(streamingText !== undefined && { streamingText }),
    ...(progress.subagents ? { subagents: mergeSubagents(output.subagents, progress.subagents) }
      : output.subagents && { subagents: output.subagents }),
  };
}
