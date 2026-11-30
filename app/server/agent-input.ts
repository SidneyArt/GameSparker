import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AgentInputAnswers, AgentInputRequest } from '../shared/contracts.ts';
import { AppError } from './config.ts';

const answerText = z.string().trim().min(1).max(4000);
const choices = z.array(z.object({ label: answerText.max(200), description: z.string().max(1000) })).max(12);
const questions = z.array(z.object({
  id: z.string().min(1).max(128),
  header: z.string().max(160).default(''),
  question: answerText,
  options: choices.nullish().transform(value => value ?? []),
  isOther: z.boolean().default(false),
  isSecret: z.boolean().default(false),
})).min(1).max(12).refine(items => new Set(items.map(item => item.id)).size === items.length);
export const agentInputIntent = z.object({
  key: z.uuid(),
  questions,
  subagentId: z.string().regex(/^[a-z0-9-]{1,128}$/i).optional(),
  autoResolutionMs: z.number().int().nonnegative().max(2_147_483_647).nullish(),
});
export const agentInputResponse = z.object({
  answers: z.record(z.string().min(1).max(128), answerText).nullable(),
});

export class TurnInputs {
  private readonly pending = new Map<string, { key: string; request: AgentInputRequest; resolve(answers: AgentInputAnswers): void }>();
  private readonly signal: AbortSignal;
  private closed = false;

  constructor(signal: AbortSignal) { this.signal = signal; }

  current() { return [...this.pending.values()].map(item => item.request); }

  async request(value: unknown): Promise<AgentInputAnswers> {
    const parsed = agentInputIntent.safeParse(value);
    if (!parsed.success || this.signal.aborted || this.closed || this.pending.size >= 4) return {};
    const { key, autoResolutionMs, questions, subagentId } = parsed.data;
    if (autoResolutionMs === 0 || [...this.pending.values()].some(item => item.key === key)) return {};
    const id = randomUUID();
    const result = Promise.withResolvers<AgentInputAnswers>();
    const cancel = () => this.complete(id, {});
    this.pending.set(id, { key, request: { id, questions, subagentId }, resolve: result.resolve });
    this.signal.addEventListener('abort', cancel, { once: true });
    const timer = autoResolutionMs == null ? undefined : setTimeout(cancel, autoResolutionMs);
    try { return await result.promise; }
    finally {
      clearTimeout(timer);
      this.signal.removeEventListener('abort', cancel);
    }
  }

  respond(id: string, response: Record<string, string> | null) {
    const item = this.pending.get(id);
    if (!item) throw new AppError(409, 'Agent 的提问已结束。');
    if (!response) return this.complete(id, {});
    const answers: [string, { answers: string[] }][] = [];
    for (const question of item.request.questions) {
      const answer = Object.hasOwn(response, question.id) ? response[question.id] : undefined;
      if (!answer || (question.options.length && !question.isOther && !question.options.some(option => option.label === answer))) {
        throw new AppError(400, '请为每个问题填写一个有效答案。');
      }
      answers.push([question.id, { answers: [answer] }]);
    }
    this.complete(id, Object.fromEntries(answers));
  }

  cancel(key: string) {
    const request = [...this.pending.values()].find(item => item.key === key);
    if (request) this.complete(request.request.id, {});
  }

  close() {
    this.closed = true;
    for (const id of this.pending.keys()) this.complete(id, {});
  }

  private complete(id: string, answers: AgentInputAnswers) {
    const item = this.pending.get(id);
    if (!item) return;
    this.pending.delete(id);
    item.resolve(answers);
  }
}
