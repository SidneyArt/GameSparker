import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { z } from 'zod';
import type { BrowserAnswer, BrowserCommand, BrowserNext, BrowserRequest } from '../shared/browser-control.ts';
import { AppError } from './config.ts';

const waiting = 12_000;
const commandTimeout = 24_000;
const maxImageData = 720 * 1024;
type Turn = { projectId: string; login: string; conversationId: string };

export const browserReply = z.union([
  z.object({ error: z.string().min(1).max(600) }),
  z.object({ value: z.record(z.string(), z.unknown()), image: z.object({
    mimeType: z.literal('image/jpeg'), data: z.string().max(maxImageData).regex(/^\/9j\/[A-Za-z0-9+/]+={0,2}$/),
  }).optional() }),
]);

class BrowserChannel {
  private closed = false;
  private events = new EventEmitter().setMaxListeners(0);
  private queue: { request: BrowserRequest; delivered: boolean; resolve(answer: BrowserAnswer): void }[] = [];
  readonly turn: Turn;
  readonly key: string;

  constructor(turn: Turn, key: string) {
    this.turn = turn;
    this.key = key;
  }

  async execute(command: BrowserCommand, signal: AbortSignal) {
    signal.throwIfAborted();
    if (this.closed || this.queue.length >= 8) throw new AppError(409, '当前无法操作浏览器页。');
    const deadline = AbortSignal.timeout(commandTimeout);
    const stop = AbortSignal.any([deadline, signal]);
    const request = { id: randomUUID(), command };
    const cancel = () => {
      const answer = { error: '浏览器未响应，请确认游戏页仍在客户端打开。' };
      this.queue.find(item => item.request === request)?.resolve(answer);
    };
    let answer: BrowserAnswer;
    try {
      answer = await new Promise<BrowserAnswer>(resolve => {
        this.queue.push({ request, delivered: false, resolve });
        stop.addEventListener('abort', cancel, { once: true });
        this.events.emit('change');
      });
    } finally {
      stop.removeEventListener('abort', cancel);
      this.queue = this.queue.filter(item => item.request !== request);
      this.events.emit('change');
    }
    signal.throwIfAborted();
    if ('error' in answer) throw new AppError(409, answer.error);
    return answer;
  }

  async next(signal: AbortSignal): Promise<BrowserNext> {
    const stop = AbortSignal.any([signal, AbortSignal.timeout(waiting)]);
    while (!stop.aborted) {
      if (this.closed) return { done: true };
      const next = this.queue[0];
      if (next && !next.delivered) {
        next.delivered = true;
        return { request: next.request };
      }
      await once(this.events, 'change', { signal: stop }).catch(() => {});
    }
    return {};
  }

  reply(id: string, answer: BrowserAnswer) {
    const item = this.queue[0];
    if (item?.delivered && item.request.id === id) item.resolve(answer);
  }

  close() {
    this.closed = true;
    for (const item of this.queue) item.resolve({ error: '本轮浏览器连接已关闭。' });
    this.events.emit('change');
  }
}

export class AgentBrowsers {
  private channels = new Map<string, BrowserChannel>();

  async withRun<T extends { status: string }>(id: string, turn: Turn, key: string | undefined, enqueue: () => Promise<T>) {
    const channel = key && !this.channels.has(id) ? new BrowserChannel(turn, key) : undefined;
    if (channel) this.channels.set(id, channel);
    let accepted = false;
    try {
      const run = await enqueue();
      accepted = run.status === 'queued' || run.status === 'running';
      return run;
    } finally {
      if (!accepted && channel && this.channels.get(id) === channel) this.close(id);
    }
  }

  forTurn(id: string, turn: Turn) {
    const channel = this.channels.get(id);
    if (channel?.turn.projectId === turn.projectId && channel.turn.login === turn.login && channel.turn.conversationId === turn.conversationId) return channel;
  }

  forClient(id: string, projectId: string, login: string, key: string) {
    const channel = this.channels.get(id);
    if (channel?.turn.projectId === projectId && channel.turn.login === login && channel.key === key) return channel;
  }

  close(id: string) {
    this.channels.get(id)?.close();
    this.channels.delete(id);
  }
}
