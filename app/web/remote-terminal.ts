import { useLayoutEffect } from 'react';
import type { RefObject } from 'react';
import { describeError } from './api.ts';
import { desktop } from './desktop.ts';
import type { DesktopTerminal, SshProject, TerminalEvent, TerminalLocation } from './desktop.ts';

const desktopOrigin = 'https://workspace.gamesparker.invalid';
const openMessage = 'gamesparker-terminal-open';
const connectionClosed = '终端连接已关闭。';
type TerminalCommand = 'listen' | 'ack' | 'input' | 'resize' | 'focus' | 'close';
type Request = { seq: number; command: TerminalCommand; args: unknown[] };
type Reply = { seq: number; value?: TerminalLocation; error?: string };

function createGuestBridge(): DesktopTerminal {
  type Connection = {
    call(command: TerminalCommand, ...args: unknown[]): Promise<void>;
  };
  const sessions = new Map<string, Connection>();
  const listeners = new Set<(event: TerminalEvent) => void>();
  const send = (id: string, command: TerminalCommand, ...args: unknown[]) => sessions.get(id)?.call(command, ...args) ?? Promise.resolve();

  return {
    async start(id, projectId) {
      if (sessions.has(id)) throw new Error('终端标识已在使用。');
      const { port1, port2 } = new MessageChannel();
      const pending = new Map<number, (reply: Reply) => void>();
      let seq = 0;
      let closed = false;
      let exited = false;
      function dispose(lost = false) {
        if (closed) return;
        closed = true;
        sessions.delete(id);
        for (const [seq, settle] of pending) settle({ seq, error: connectionClosed });
        port1.close();
        if (lost && !exited) {
          for (const listener of listeners) listener({ id, type: 'error', message: connectionClosed });
        }
      }
      function request(index: number, message?: Request) {
        return new Promise<TerminalLocation | undefined>((resolve, reject) => {
          const timer = setTimeout(() => {
            pending.delete(index);
            reject(new Error('终端连接超时。'));
          }, 30_000);
          pending.set(index, ({ error, value }) => {
            clearTimeout(timer);
            pending.delete(index);
            if (error !== undefined) reject(new Error(error));
            else resolve(value);
          });
          if (message) port1.postMessage(message);
        });
      }
      port1.onmessage = ({ data }: MessageEvent<Reply | TerminalEvent>) => {
        if ('seq' in data) pending.get(data.seq)?.(data);
        else {
          if (data.type === 'exit') exited = true;
          for (const listener of listeners) listener({ ...data, id });
        }
      };
      const opened = request(0);
      sessions.set(id, { async call(command, ...args) {
        const index = ++seq;
        try { await request(index, { seq: index, command, args }); }
        finally { if (command === 'close') dispose(); }
      } });
      port1.addEventListener('close', () => dispose(true), { once: true });
      parent.postMessage({ kind: openMessage, projectId }, desktopOrigin, [port2]);
      try {
        const location = await opened;
        if (!location) throw new Error('无法读取终端目录。');
        return location;
      } catch (error) {
        dispose();
        throw error;
      }
    },
    listen: id => send(id, 'listen'),
    ack: id => send(id, 'ack'),
    input: (id, data) => send(id, 'input', data),
    resize: (id, cols, rows) => send(id, 'resize', cols, rows),
    focus: (id, active) => send(id, 'focus', active),
    close: id => send(id, 'close'),
    subscribe(callback) { listeners.add(callback); return () => listeners.delete(callback); },
  };
}

export const embeddedTerminals = typeof window !== 'undefined' && window.parent !== window &&
  location.hostname.endsWith('.gamesparker-ssh.invalid') && new URLSearchParams(location.search).get('terminal') === '1'
  ? createGuestBridge() : undefined;

export function useRemoteTerminalHost(frame: RefObject<HTMLIFrameElement | null>, remote: SshProject | undefined) {
  const url = remote?.url;
  const projectId = remote?.id;
  useLayoutEffect(() => {
    const bridge = desktop?.terminal;
    const iframe = frame.current;
    if (!bridge || !iframe || !url || !projectId) return;
    const origin = new URL(url).origin;
    const connections = new Map<string, { port: MessagePort; close(): void }>();
    const unsubscribe = bridge.subscribe(event => {
      const connection = connections.get(event.id);
      if (connection) connection.port.postMessage(event);
    });
    const open = (event: MessageEvent) => {
      if (event.source !== iframe.contentWindow || event.origin !== origin || event.data?.kind !== openMessage) return;
      const port = event.ports[0];
      if (!port) return;
      if (iframe.hidden || event.data.projectId !== projectId || connections.size >= 16) {
        port.postMessage({ seq: 0, error: '当前工程不允许打开终端。' } satisfies Reply);
        port.close();
        return;
      }
      const id = crypto.randomUUID();
      const close = () => {
        if (!connections.delete(id)) return;
        port.close();
        void bridge.close(id).catch(() => {});
      };
      connections.set(id, { port, close });
      port.addEventListener('close', close, { once: true });
      const start = bridge.start(id, projectId, origin);
      async function dispatch(command: TerminalCommand, args: unknown[]) {
        await start;
        if (!connections.has(id)) throw new Error(connectionClosed);
        switch (command) {
          case 'listen': return bridge!.listen(id);
          case 'ack': return bridge!.ack(id);
          case 'input': if (typeof args[0] === 'string') return bridge!.input(id, args[0]); break;
          case 'resize': if (typeof args[0] === 'number' && typeof args[1] === 'number') return bridge!.resize(id, args[0], args[1]); break;
          case 'focus': if (typeof args[0] === 'boolean') return bridge!.focus(id, args[0]); break;
        }
        throw new Error('终端操作无效。');
      }
      port.onmessage = ({ data }: MessageEvent<Request>) => {
        if (!Number.isSafeInteger(data?.seq) || !Array.isArray(data?.args)) return;
        if (data.command === 'close') {
          port.postMessage({ seq: data.seq } satisfies Reply);
          close();
        } else void dispatch(data.command, data.args).then(
          () => port.postMessage({ seq: data.seq } satisfies Reply),
          error => port.postMessage({ seq: data.seq, error: describeError(error) } satisfies Reply),
        );
      };
      void start.then(
        value => port.postMessage({ seq: 0, value } satisfies Reply),
        error => { port.postMessage({ seq: 0, error: describeError(error) } satisfies Reply); close(); },
      );
    };
    const reset = () => { for (const connection of connections.values()) connection.close(); };
    iframe.addEventListener('load', reset);
    window.addEventListener('message', open);
    return () => {
      iframe.removeEventListener('load', reset);
      window.removeEventListener('message', open);
      unsubscribe();
      reset();
    };
  }, [frame, projectId, url]);
}
