import { AppError } from './config.ts';

export const interactiveTurnTimeout = 60 * 60_000;
export const interactiveTurnIdleTimeout = 10 * 60_000;
export const interactiveTurnStopTimeout = 8_000;
export const imageTaskTimeout = 360_000;
export const shortAgentRunTimeout = 180_000;

export function watchAgentRun(cancel: AbortSignal, duration: number, idleDuration?: number) {
  const deadline = new AbortController();
  const signal = AbortSignal.any([cancel, deadline.signal]);
  let lastActivity = performance.now();
  let idle: ReturnType<typeof setTimeout> | undefined;
  let userWaits = 0;
  let closed = false;
  const total = setTimeout(() => deadline.abort(new AppError(504,
    idleDuration ? 'Agent 达到最长运行时限。' : 'Agent 达到运行时限。')), duration);
  total.unref();
  function checkIdle() {
    if (!idleDuration || closed || userWaits) return;
    const remaining = idleDuration - (performance.now() - lastActivity);
    if (remaining <= 0) deadline.abort(new AppError(504, 'Agent 长时间没有进展，已停止本轮。'));
    else {
      idle = setTimeout(checkIdle, remaining);
      idle.unref();
    }
  }
  function close() {
    closed = true;
    clearTimeout(total);
    clearTimeout(idle);
    signal.removeEventListener('abort', close);
  }
  if (signal.aborted) close();
  else {
    signal.addEventListener('abort', close, { once: true });
    checkIdle();
  }
  return {
    signal, close,
    activity() { lastActivity = performance.now(); },
    waitForUser<T>(reply: Promise<T>): Promise<T> {
      if (!idleDuration || closed) return reply;
      if (++userWaits === 1) clearTimeout(idle);
      return reply.finally(() => {
        if (--userWaits === 0 && !closed) {
          lastActivity = performance.now();
          checkIdle();
        }
      });
    },
  };
}
