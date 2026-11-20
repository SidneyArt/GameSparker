import type { AgentTokenUsage, AgentTurnMetrics } from '../shared/contracts.ts';

export class TurnMeasurements {
  private steps = 0;
  private modelMs = 0;
  private toolMs = 0;
  private toolStart = 0;
  private tools = new Set<string>();
  private modelStart?: { time: number; toolMs: number };
  private firstTokenMs?: number;
  private tokens?: AgentTokenUsage;
  private throughput = { tokens: 0, milliseconds: 0 };

  private toolTime(now: number) {
    return this.toolMs + (this.tools.size ? now - this.toolStart : 0);
  }

  beginStep() {
    const time = performance.now();
    this.modelStart = { time, toolMs: this.toolTime(time) };
  }

  outputStarted() {
    if (this.steps === 0 && this.modelStart && this.firstTokenMs === undefined) {
      this.firstTokenMs = performance.now() - this.modelStart.time;
    }
  }

  endStep(usage?: AgentTokenUsage) {
    const now = performance.now();
    const elapsed = this.modelStart ? Math.max(0, now - this.modelStart.time - (this.toolTime(now) - this.modelStart.toolMs)) : 0;
    this.steps++;
    this.modelMs += elapsed;
    this.modelStart = undefined;
    if (usage) {
      const previous = this.tokens ?? { uncachedInput: 0, cachedInput: 0, output: 0 };
      this.tokens = { uncachedInput: previous.uncachedInput + usage.uncachedInput,
        cachedInput: previous.cachedInput + usage.cachedInput, output: previous.output + usage.output };
      if (usage.output > 0 && elapsed > 0) {
        this.throughput.tokens += usage.output;
        this.throughput.milliseconds += elapsed;
      }
    }
  }

  beginTool(id: string) {
    if (!this.tools.size) this.toolStart = performance.now();
    this.tools.add(id);
  }

  endTool(id: string) {
    if (this.tools.delete(id) && !this.tools.size) this.toolMs += performance.now() - this.toolStart;
  }

  snapshot(context?: AgentTurnMetrics['context']): AgentTurnMetrics | undefined {
    if (!this.steps && !context) return undefined;
    return { steps: this.steps, modelMs: Math.round(this.modelMs), toolMs: Math.round(this.toolTime(performance.now())),
      firstTokenMs: this.firstTokenMs === undefined ? undefined : Math.round(this.firstTokenMs), tokens: this.tokens,
      throughput: this.throughput.tokens ? this.throughput : undefined, context };
  }
}
