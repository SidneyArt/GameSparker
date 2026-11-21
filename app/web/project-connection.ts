import type { ProjectConnectionStatus } from '../shared/contracts.ts';

export interface ConnectionReading {
  state: ProjectConnectionStatus['state'];
  source?: ProjectConnectionStatus['source'];
  detail?: string;
  needsLocalBinding?: boolean;
}

export interface ConnectionSnapshot extends Omit<ConnectionReading, 'state'> {
  state: ConnectionReading['state'] | 'connecting';
  revision: number;
}

export const initialConnection: ConnectionSnapshot = { state: 'connecting', revision: 0 };

export function monitorProjectConnection(probe: (signal: AbortSignal) => Promise<ConnectionReading>,
  publish: (snapshot: ConnectionSnapshot) => void) {
  let current = initialConnection;
  let attempt: AbortController | undefined;
  let next: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  let stopped = false;

  function accept(reading: ConnectionReading) {
    if (current.state === reading.state && current.source === reading.source && current.detail === reading.detail
      && current.needsLocalBinding === reading.needsLocalBinding) return;
    const connected = reading.state === 'connected' && current.state !== 'connected';
    current = { ...reading, revision: current.revision + Number(connected) };
    publish(current);
  }

  function schedule() {
    const delay = current.state === 'connected' ? 12_000 : Math.min(15_000, 1000 * 2 ** Math.min(failures++, 4));
    clearTimeout(next);
    next = setTimeout(check, delay);
  }

  async function check() {
    if (stopped || attempt) return;
    clearTimeout(next);
    const controller = new AbortController();
    attempt = controller;
    const deadline = setTimeout(() => controller.abort(), 18_000);
    try {
      // Native directory probes can outlive their renderer. A late IPC reply must never supersede a retry.
      const aborted = new Promise<never>((_, reject) => controller.signal.addEventListener('abort',
        () => reject(new Error('主机连接超时。')), { once: true }));
      const result = await Promise.race([probe(controller.signal), aborted]);
      if (attempt !== controller) return;
      accept(result);
      if (result.state === 'connected') failures = 0;
    } catch (cause) {
      if (attempt !== controller) return;
      accept({ state: 'reconnecting', detail: cause instanceof Error ? cause.message : '暂时无法连接主机。' });
    } finally {
      clearTimeout(deadline);
      if (attempt === controller) {
        attempt = undefined;
        if (!stopped) schedule();
      }
    }
  }

  function abandonProbe() {
    clearTimeout(next);
    const previous = attempt;
    attempt = undefined;
    previous?.abort();
  }

  void check();
  return {
    retry() { failures = 0; void check(); },
    offline() {
      if (stopped) return;
      abandonProbe();
      accept({ state: 'reconnecting', detail: '网络连接已中断。' });
      failures = 0;
      schedule();
    },
    stop() { stopped = true; abandonProbe(); },
  };
}
