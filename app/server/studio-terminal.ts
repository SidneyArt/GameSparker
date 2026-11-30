import { PassThrough } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ClientChannel } from 'ssh2';
import { z } from 'zod';
import type { Project } from '../shared/contracts.ts';
import { AppError } from './config.ts';
import { identifier } from './library.ts';
import type { StudioSsh } from './studio-ssh.ts';

const route = '/api/projects/:projectId/terminals/:terminalId';
const params = z.object({ projectId: identifier, terminalId: identifier });
const dimension = z.number().int().min(1).max(1000);
const input = z.discriminatedUnion('type', [z.object({ type: z.literal('input'), data: z.string().max(8192) }),
  z.object({ type: z.literal('resize'), columns: dimension, rows: dimension })]);
const connectionClosed = '终端连接已关闭。';
type Ending = { type: 'exit'; code: number } | { type: 'error'; message: string };
type Session = {
  owner: string;
  abort: AbortController;
  timer: NodeJS.Timeout;
  channel?: ClientChannel;
  stream?: PassThrough;
  listening?: boolean;
};

export function studioTerminals(app: FastifyInstance, ssh: StudioSsh, identity: (request: FastifyRequest) => string,
  access: (request: FastifyRequest) => Promise<{ project: Project; showcase?: unknown }>) {
  const sessions = new Map<string, Session>();
  const key = (owner: string, projectId: string, terminalId: string) => `${owner}:${projectId}:${terminalId}`;
  function current(request: FastifyRequest) {
    const { projectId, terminalId } = params.parse(request.params);
    return key(identity(request), projectId, terminalId);
  }
  function dispose(id: string, session: Session) {
    if (sessions.get(id) !== session) return;
    sessions.delete(id);
    clearTimeout(session.timer);
    session.abort.abort(new AppError(409, connectionClosed));
    session.stream?.destroy();
  }

  app.addHook('preClose', async () => { for (const [id, session] of sessions) dispose(id, session); });
  app.post(route, async request => {
    const owner = identity(request);
    const id = current(request);
    const { project, showcase } = await access(request);
    if (showcase || project.location?.host.kind !== 'ssh') throw new AppError(403, '请在已连接的 SSH 工程中打开终端。');
    if (sessions.has(id) || sessions.size >= 16 || [...sessions.values()].filter(item => item.owner === owner).length >= 2) {
      throw new AppError(429, '终端数量已达上限，请先关闭不使用的终端。');
    }
    const abort = new AbortController();
    const session: Session = { owner, abort, timer: setTimeout(() => dispose(id, session), 30_000).unref() };
    sessions.set(id, session);
    try {
      const { channel, label, directory } = await ssh.terminal(owner, project.location, abort.signal);
      abort.signal.throwIfAborted();
      session.channel = channel;
      const stream = session.stream = new PassThrough({ highWaterMark: 64 * 1024 });
      const decoder = new StringDecoder('utf8');
      const stderrDecoder = new StringDecoder('utf8');
      let exitCode: number | undefined;
      const send = (data: string) => {
        if (!data || stream.destroyed || stream.writableEnded) return;
        if (session.listening) session.timer.refresh();
        if (!stream.write(JSON.stringify({ type: 'data', data }) + '\n')) { channel.pause(); channel.stderr.pause(); }
      };
      channel.on('data', (chunk: Buffer) => send(decoder.write(chunk)));
      channel.stderr.on('data', (chunk: Buffer) => send(stderrDecoder.write(chunk)));
      stream.on('drain', () => { channel.resume(); channel.stderr.resume(); });
      channel.on('exit', (code: number | null) => { exitCode = code ?? 1; });
      const ended = (ending: Ending) => {
        if (stream.destroyed || stream.writableEnded) return;
        send(decoder.end() + stderrDecoder.end());
        stream.end(JSON.stringify(ending) + '\n');
      };
      channel.on('error', () => ended({ type: 'error', message: connectionClosed }));
      channel.on('close', () => ended(exitCode === undefined ? { type: 'error', message: connectionClosed } : { type: 'exit', code: exitCode }));
      stream.once('close', () => dispose(id, session));
      return { label, directory };
    } catch (error) {
      dispose(id, session);
      throw error;
    }
  });

  app.get(route + '/output', (request, reply) => {
    const id = current(request);
    const session = sessions.get(id);
    const stream = session?.stream;
    if (!session || !stream) throw new AppError(404, connectionClosed);
    if (session.listening) throw new AppError(409, '此终端已连接。');
    session.listening = true;
    clearTimeout(session.timer);
    session.timer = setTimeout(() => dispose(id, session), 30 * 60_000).unref();
    const heartbeat = setInterval(() => {
      if (!stream.destroyed && !stream.writableEnded && !stream.writableNeedDrain) stream.write('\n');
    }, 12_000).unref();
    stream.once('close', () => clearInterval(heartbeat));
    reply.raw.once('close', () => dispose(id, session));
    return reply.type('application/x-ndjson; charset=utf-8').header('Cache-Control', 'private, no-store, no-transform')
      .header('X-Accel-Buffering', 'no').send(stream);
  });

  app.post(route + '/input', { bodyLimit: 64 * 1024 }, async (request, reply) => {
    const session = sessions.get(current(request));
    const channel = session?.channel;
    if (!session || !channel || session.stream?.writableEnded) throw new AppError(404, connectionClosed);
    const command = input.parse(request.body);
    if (session.listening) session.timer.refresh();
    if (command.type === 'resize') channel.setWindow(command.rows, command.columns, 0, 0);
    else {
      if (channel.writableLength > 128 * 1024) throw new AppError(429, '终端正在处理输入。');
      await new Promise<void>((resolve, reject) => channel.write(command.data, error => error ? reject(new AppError(409, connectionClosed)) : resolve()));
    }
    return reply.code(204).send();
  });

  app.delete(route, (request, reply) => {
    const id = current(request);
    const session = sessions.get(id);
    if (session) dispose(id, session);
    return reply.code(204).send();
  });
}
