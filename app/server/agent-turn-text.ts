import type { TurnSink } from './agent-tools.ts';

// Some providers only distinguish progress from an answer at the next tool call or message boundary.
export function bufferTurnText(sink: TurnSink) {
  let pending = '';
  return {
    append(delta: string) {
      pending += delta.slice(0, 60_000 - pending.length);
    },
    flush(phase: 'commentary' | 'answer') {
      if (!pending) return;
      const text = pending;
      pending = '';
      if (phase === 'commentary' && sink.commentary) sink.commentary(text);
      else sink.text(text);
    },
  };
}
