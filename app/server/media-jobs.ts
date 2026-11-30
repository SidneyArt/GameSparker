import { z } from 'zod';
import { AgentSettings, mediaProviderSchema, mediaUseSchema } from './agent-settings.ts';
import { generateMedia } from './media-generation.ts';
import type { MediaJob } from '../shared/media-services.ts';
import { AppError } from './config.ts';

const submission = z.strictObject({ id: z.uuid(), use: mediaUseSchema, prompt: z.string().trim().min(1).max(3000),
  provider: mediaProviderSchema.optional() });
type Entry = { view: MediaJob; expires: number; buffer?: Buffer };
const hosts = new WeakMap<AgentSettings, Map<string, Entry>>();
const retention = 30 * 60_000;
const chunkSize = 512 * 1024;

export async function mediaJobs(settings: AgentSettings, verb: string, path: string, body?: unknown, unlimitedAssets = false) {
  let jobs = hosts.get(settings);
  if (!jobs) { jobs = new Map(); hosts.set(settings, jobs); }
  for (const [id, entry] of jobs) if (entry.expires < Date.now()) jobs.delete(id);
  if (path === '/media-jobs' && verb === 'POST') {
    const { id, use, prompt, provider } = submission.parse(body);
    const prior = jobs.get(id);
    if (prior) return prior.view;
    await settings.load();
    const connection = settings.generationConnection(use, provider);
    const raced = jobs.get(id);
    if (raced) return raced.view;
    if ([...jobs.values()].filter(entry => entry.view.state === 'running').length >= 2) throw new AppError(429, '已有两项生成测试正在进行。');
    if (jobs.size >= 6) {
      const oldest = [...jobs.entries()].find(([, entry]) => entry.view.state !== 'running');
      if (oldest) jobs.delete(oldest[0]);
    }
    const entry: Entry = { view: { id, state: 'running' }, expires: Infinity };
    jobs.set(id, entry);
    const started = performance.now();
    void generateMedia(connection, use, prompt, { signal: AbortSignal.timeout(30 * 60_000), unlimitedAssets }).then(result => {
      const elapsedMs = Math.round(performance.now() - started);
      if ('data' in result) {
        entry.buffer = result.data;
        entry.view = { id, state: 'done', mime: result.mime, bytes: result.data.length, elapsedMs };
      } else entry.view = { id, state: 'done', url: result.url, elapsedMs };
    }, cause => {
      entry.view = { id, state: 'failed', message: cause instanceof AppError ? cause.message
        : cause?.name === 'TimeoutError' || cause?.name === 'AbortError' ? '等待结果超时，请在供应商控制台查看任务。' : '生成请求未完成，请检查主机网络和供应商任务记录。' };
    }).finally(() => {
      entry.expires = Date.now() + retention;
      const cleanup = setTimeout(() => { if (jobs.get(id) === entry) jobs.delete(id); }, retention);
      cleanup.unref();
    });
    return entry.view;
  }
  const [, , id, offset] = path.split('/');
  const entry = jobs.get(id);
  if (verb !== 'GET' || !entry) throw new AppError(404, '此生成测试已过期，或执行主机已重新启动。');
  if (!offset) return entry.view;
  const start = Number(offset);
  if (!entry.buffer || !/^\d+$/.test(offset) || !Number.isSafeInteger(start) || start < 0 || start >= entry.buffer.length)
    throw new AppError(400, '无效的下载位置。');
  return { offset: start, data: entry.buffer.subarray(start, start + chunkSize).toString('base64') };
}
