import { api, describeError, json } from './api.ts';
import type { DesktopTerminal, TerminalEvent, TerminalLocation } from './desktop.ts';

const closed = '终端连接已关闭。';
type Command = { type: 'input'; data: string } | { type: 'resize'; columns: number; rows: number };
type Session = { path: string; abort: AbortController; start: Promise<TerminalLocation>; queue: Promise<unknown>;
  release?: () => void; listening?: boolean };
const sessions = new Map<string, Session>();
const listeners = new Set<(event: TerminalEvent) => void>();
const notify = (event: TerminalEvent) => { for (const listener of listeners) listener(event); };

function close(id: string) {
  const session = sessions.get(id);
  if (!session) return Promise.resolve();
  sessions.delete(id);
  session.abort.abort();
  session.release?.();
  return session.start.then(() => api<void>(session.path, { method: 'DELETE' }), () => undefined);
}

function command(id: string, data: Command[]) {
  const session = sessions.get(id);
  if (!session) return Promise.resolve();
  const sent = session.queue.then(async () => {
    await session.start;
    for (const item of data) {
      if (session.abort.signal.aborted) return;
      await api<void>(session.path + '/input', { ...json('POST', item), signal: session.abort.signal });
    }
  });
  session.queue = sent.catch(() => {});
  return sent;
}

async function consume(id: string, session: Session, body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  try {
    let buffered = '';
    while (!session.abort.signal.aborted) {
      const { value, done } = await reader.read();
      if (done) break;
      const lines = (buffered + decoder.decode(value, { stream: true })).split('\n');
      buffered = lines.pop() ?? '';
      for (const line of lines) {
        if (!line || session.abort.signal.aborted) continue;
        const event = JSON.parse(line) as TerminalEvent;
        if (event.type !== 'data') { notify({ ...event, id }); return; }
        await new Promise<void>(resolve => { session.release = resolve; notify({ ...event, id }); });
      }
    }
    if (!session.abort.signal.aborted) notify({ type: 'error', id, message: closed });
  } catch (cause) {
    if (!session.abort.signal.aborted) notify({ type: 'error', id, message: describeError(cause) });
  } finally {
    void reader.cancel().catch(() => {});
    void close(id).catch(() => {});
  }
}

export const studioTerminal: DesktopTerminal = {
  start(id, projectId) {
    if (sessions.has(id)) return Promise.reject(new Error('终端标识已在使用。'));
    const path = `/projects/${projectId}/terminals/${id}`;
    const start = api<TerminalLocation>(path, { method: 'POST' });
    const session: Session = { start, path, abort: new AbortController(), queue: Promise.resolve() };
    sessions.set(id, session);
    void start.catch(() => { if (sessions.get(id) === session) sessions.delete(id); });
    return start;
  },
  async listen(id) {
    const session = sessions.get(id);
    if (!session || session.listening) return;
    session.listening = true;
    try {
      const response = await fetch('/api' + session.path + '/output', { signal: session.abort.signal });
      if (!response.ok || !response.body) throw new Error(closed);
      void consume(id, session, response.body);
    } catch (error) {
      void close(id).catch(() => {});
      throw error;
    }
  },
  async ack(id) {
    const session = sessions.get(id);
    const release = session?.release;
    if (session) session.release = undefined;
    release?.();
  },
  input(id, data) {
    const parts = Array.from(data.matchAll(/[\s\S]{1,4096}/gu), ([data]) => ({ type: 'input' as const, data }));
    return command(id, parts);
  },
  resize: (id, columns, rows) => command(id, [{ type: 'resize', columns, rows }]),
  focus: async () => {},
  close,
  subscribe(callback) { listeners.add(callback); return () => listeners.delete(callback); },
};
