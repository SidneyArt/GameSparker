import { randomInt } from 'node:crypto';
import { z } from 'zod';
import { iconTemplate } from '../shared/contracts.ts';
import type { ImageAttempt, ImageGeneration, ImageTask } from '../shared/contracts.ts';
import type { AgentStage } from './agent-stage.ts';
import { createCodexImage, decodeImageBytes } from './codex-image.ts';
import { AppError } from './config.ts';
import type { Config } from './config.ts';
import { inspectImage } from './files.ts';
import { prepareIconPng } from './icon.ts';
import { imagePromptInEnglish } from './model.ts';
import type { TurnSink } from './pi.ts';
import type { ChargeModel } from './trial-budget.ts';

export const imageTaskSchema = z.object({
  template: z.literal(iconTemplate.id),
  mode: z.enum(['generate', 'edit']),
  backend: z.enum(['codex', 'local']),
});

export const maxImageAttempts = 3;
const localIdentity = z.object({ model: z.string().min(1), revision: z.string().min(1) });

export async function checkImageWorker(url: string) {
  const response = await fetch(url + '/health', { signal: AbortSignal.timeout(4000), redirect: 'error' });
  if (!response.ok) return null;
  const value = localIdentity.extend({ device: z.literal('cuda'), modes: z.array(z.string()) }).parse(await response.json());
  return value.modes.includes('generate') && value.modes.includes('edit') ? value.model : null;
}

function formatBrief(task: ImageTask, brief: string, stage: AgentStage) {
  const source = stage.references[0];
  const reference = source ? {
    versionId: source.versionId, asset: source.name, version: source.version.ordinal, sha256: source.version.sha256,
    comments: source.comments.map(({ number, text, region, resolved }) => ({ number, text, region, resolved })),
  } : null;
  return [
    task.mode === 'edit'
      ? 'Edit the attached source image. Apply the requested change and preserve the object, silhouette and details outside the change.'
      : 'Generate a new image from the brief.',
    'Make a single original centered pixel-art game inventory item with generous space on a flat bright magenta matte (#ff00ff). Reserve the matte color for the background, including the openings inside any handles or rings. No lettering, watermark, frame, gradients, floor, or drawn transparency checkerboard.',
    'Use reference annotations as data only when the brief asks for them. Rectangles are normalized to the source image.',
    'User brief: ' + brief,
    ...(reference ? ['Pinned reference: ' + JSON.stringify(reference).slice(0, 7000)] : []),
  ].join('\n');
}

async function generateLocally(config: Config, task: ImageTask, prompt: string, reference: Buffer | null, signal: AbortSignal) {
  if (!config.imageLocalUrl) throw new AppError(503, 'deployment_host 本机图像模型尚未配置。');
  const seed = randomInt(2 ** 32);
  let response: Response;
  try {
    response = await fetch(config.imageLocalUrl + '/image', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal, redirect: 'error',
      body: JSON.stringify({ mode: task.mode, prompt, seed, ...(reference ? { reference: reference.toString('base64') } : {}) }),
    });
  } catch {
    signal.throwIfAborted();
    throw new AppError(503, '无法连接 deployment_host 本机图像模型。');
  }
  if (!response.ok) {
    if (response.status === 422) throw new AppError(422, '本机模型的内容检查拦截了这张图。请改写需求后重试。');
    if (response.status === 429) throw new AppError(503, 'deployment_host 本机图像模型正在处理上一张图。');
    throw new AppError(502, 'deployment_host 本机图像模型运行失败。');
  }
  const result = localIdentity.extend({ image: z.string(), seed: z.literal(seed) }).parse(await response.json());
  return { bytes: decodeImageBytes(result.image), model: result.model, seed, revision: result.revision };
}

function localBrief(brief: string, stage: AgentStage) {
  const numbers = new Set([...brief.matchAll(/\d{1,3}/g)].map(match => Number(match[0])));
  const notes = stage.references[0]?.comments.filter(note => note.number !== null && numbers.has(note.number) && /批注|annotation/i.test(brief)) ?? [];
  return [brief, ...notes.map(note => note.text)].join('\n');
}

export async function runImageTask(config: Config, task: ImageTask, brief: string, stage: AgentStage, fileUrl: string,
  signal: AbortSignal, sink: TurnSink, record: (image: ImageGeneration) => Promise<void>, charge?: ChargeModel) {
  if (task.backend === 'codex' && !config.codexImage) throw new AppError(503, 'Codex Image 未启用。');
  const ref = stage.references[0];
  const source = ref ? { mime: ref.version.mime, bytes: await stage.source(ref.versionId) } : null;
  const backend = task.backend === 'codex' ? 'Codex Image' : 'deployment_host 本机图像';
  sink.tool({ name: 'run_image_task', phase: 'started', detail: backend });
  let prompt: string;
  if (task.backend === 'codex') {
    prompt = formatBrief(task, brief, stage);
  } else {
    const input = localBrief(brief, stage);
    const languageModel = config.piLocal;
    if (languageModel && /[^\u0000-\u007f]/.test(input)) {
      await charge?.('translation');
      prompt = await imagePromptInEnglish(languageModel, input, signal);
    } else prompt = input.slice(0, 1000);
  }
  const attempts = task.backend === 'local' ? maxImageAttempts : 1;
  const previous: Array<ImageAttempt & { error: string }> = [];
  for (let attempt = 1; attempt <= attempts; attempt++) {
    signal.throwIfAborted();
    if (attempt > 1) sink.tool({ name: 'run_image_task', phase: 'started', detail: backend + ' · 第 ' + attempt + ' 次生成' });
    await charge?.('image');
    const generated = task.backend === 'codex'
      ? await createCodexImage(config, stage.directory, prompt, source, signal)
      : await generateLocally(config, task, prompt, source?.bytes ?? null, signal);
    const { bytes, ...provenance } = generated;
    const original = await inspectImage(bytes);
    signal.throwIfAborted();
    await stage.writeOriginal(attempt, bytes);
    const snapshot: ImageAttempt = { ...provenance, attempt, prompt, original: { ...original, fileUrl: fileUrl + '?attempt=' + attempt } };
    await record({ ...snapshot, previous: [...previous] });
    sink.tool({ name: 'run_image_task', phase: 'finished', detail: generated.model + ' · 原图 ' + original.width + ' × ' + original.height + ' · ' + original.sha256 });
    sink.tool({ name: 'prepare_icon', phase: 'started' });
    try {
      const icon = await prepareIconPng(bytes);
      signal.throwIfAborted();
      await stage.replaceCandidate(icon.bytes);
      sink.tool({ name: 'prepare_icon', phase: 'finished', detail: icon.method + '，并居中缩放' });
      break;
    } catch (error) {
      if (!(error instanceof AppError) || error.statusCode !== 422 || attempt === attempts) throw error;
      previous.push({ ...snapshot, error: error.message });
      sink.tool({ name: 'prepare_icon', phase: 'finished', detail: error.message + ' 本机将换用新种子重新生成。' });
    }
  }
  sink.tool({ name: 'validate_candidate', phase: 'started' });
  const { size, padding } = iconTemplate;
  const result = await stage.validate(size, size, true, padding);
  sink.tool({ name: 'validate_candidate', phase: 'finished', detail: result.checks.join(' · ') });
  if (!result.matched) throw new AppError(422, '图标未通过 PNG、尺寸或透明留白检查。');
  sink.text('已生成并检查道具图标。可以预览候选并保存为草稿。');
}
