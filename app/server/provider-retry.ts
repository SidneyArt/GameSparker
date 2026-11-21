import { setTimeout as delay } from 'node:timers/promises';
import { createAssistantMessageEventStream, isRetryableAssistantError } from '@earendil-works/pi-ai';
import type { Api, AssistantMessage, AssistantMessageEvent, AssistantMessageEventStream, Model } from '@earendil-works/pi-ai';
import { retryDefaults, type ProviderRetry } from '../shared/builtin-models.ts';

// Retry a single provider request. Once content has reached the conversation it cannot be replayed.
export function retryProviderStream(start: () => Promise<AssistantMessageEventStream> | AssistantMessageEventStream,
  model: Model<Api>, policy: ProviderRetry | undefined, signal: AbortSignal) {
  const output = createAssistantMessageEventStream();
  const settings = { ...retryDefaults, ...policy };
  async function forward() {
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      let beginning: Extract<AssistantMessageEvent, { type: 'start' }> | undefined;
      let published = false;
      const stream = await start();
      let retry = false;
      for await (const event of stream) {
        if (event.type === 'start') { beginning = event; continue; }
        if (event.type === 'error' && event.reason === 'error' && !published && !signal.aborted &&
          (policy?.mode === 'always' || attempt < settings.maxRetries && isRetryableAssistantError(event.error))) {
          const backoff = Math.min(settings.maxDelayMs, settings.initialDelayMs * 2 ** Math.min(attempt, 31));
          const wait = backoff * (1 + (2 * Math.random() - 1) * settings.jitter);
          await delay(Math.min(settings.maxDelayMs, Math.max(1, wait)), undefined, { signal });
          retry = true;
          break;
        }
        if (beginning) { output.push(beginning); beginning = undefined; }
        output.push(event);
        published = true;
        if (event.type === 'error' || event.type === 'done') return;
      }
      if (!retry) throw new Error('模型连接在返回完成状态前已关闭。');
    }
  }
  void forward().catch(error => {
    const stopReason = signal.aborted ? 'aborted' : 'error';
    const message: AssistantMessage = { role: 'assistant', content: [], provider: model.provider, api: model.api, model: model.id,
      timestamp: Date.now(), stopReason, errorMessage: error instanceof Error ? error.message : String(error),
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
    output.push({ type: 'error', reason: stopReason, error: message });
  }).finally(() => output.end());
  return output;
}
