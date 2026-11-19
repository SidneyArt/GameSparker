import { randomInt } from 'node:crypto';
import { z } from 'zod';
import sharp from 'sharp';
import { iconTemplate } from '../shared/contracts.ts';
import type { ImageAttempt, ImageGeneration, ImageTask } from '../shared/contracts.ts';
import type { AgentStage, ImageRequest } from './agent-stage.ts';
import { createCodexImage, decodeImageBytes } from './codex-image.ts';
import { AppError } from './config.ts';
import type { Config } from './config.ts';
import { inspectImage } from './files.ts';
import { prepareIconPng } from './icon.ts';
import { localImageLayout, packLocalReference, restoreLocalCanvas } from './image-layout.ts';
import { imagePromptInEnglish } from './model.ts';
import type { TurnSink } from './agent-tools.ts';
import type { ChargeModel } from './trial-budget.ts';

export const imageTaskSchema = z.object({
  template: z.literal(iconTemplate.id),
  mode: z.enum(['generate', 'edit']),
  backend: z.enum(['codex', 'local']),
});

export const maxImageAttempts = 3;
const localIdentity = z.object({ model: z.string().min(1), revision: z.string().min(1) });
const localBackend = 'Stable Diffusion v1.5';

export async function checkImageWorker(url: string) {
  const response = await fetch(url + '/health', { signal: AbortSignal.timeout(4000), redirect: 'error' });
  if (!response.ok) return null;
  const value = localIdentity.extend({ device: z.literal('cuda'), modes: z.array(z.string()) }).parse(await response.json());
  return value.modes.includes('generate') && value.modes.includes('edit') ? value.model : null;
}

export async function runCodexChatImage(config: Config, stage: AgentStage, request: ImageRequest, fileUrl: string,
  signal: AbortSignal, sink: TurnSink): Promise<ImageGeneration> {
  const ref = request.versionId ? stage.lookup(request.versionId) : null;
  const reference = ref ? { mime: ref.version.mime, bytes: await stage.source(ref.versionId) } : null;
  const prompt = [
    ref ? 'Use the attached game asset as visual reference. Follow the requested differences in the brief.' : 'Create an original game image.',
    'Return one image. Respect requested layout, transparency and frame order. Do not draw a checkerboard for transparency.',
    request.width ? `Requested width: ${request.width} pixels.` : '',
    request.height ? `Requested height: ${request.height} pixels.` : '',
    request.frames ? `Arrange ${request.frames} frames in one horizontal row.` : '',
    request.transparent !== undefined ? `Use ${request.transparent ? 'a transparent' : 'an opaque'} background.` : '',
    request.brief,
  ].filter(Boolean).join('\n');
  sink.tool({ name: 'Codex Image', phase: 'started' });
  const { bytes, model, providerRef } = await createCodexImage(config, stage.directory, prompt, reference, signal);
  return await recordConversationImage(stage, { bytes, model, providerRef }, prompt, ref?.versionId, fileUrl, signal, sink);
}

export async function recordConversationImage(stage: AgentStage, generated: { bytes: Buffer; model: string; providerRef?: string },
  prompt: string, referenceVersionId: string | undefined, fileUrl: string, signal: AbortSignal, sink: TurnSink): Promise<ImageGeneration> {
  const { bytes, model, providerRef } = generated;
  const ref = referenceVersionId ? stage.lookup(referenceVersionId) : null;
  const original = await inspectImage(bytes);
  const png = original.mime === 'image/png' ? bytes : await sharp(bytes).png().toBuffer();
  signal.throwIfAborted();
  await stage.writeOriginal(1, bytes);
  await stage.replaceCandidate(png);
  const result = await stage.validate(original.width, original.height, false);
  sink.tool({ name: 'Codex Image', phase: 'finished', detail: `PNG · ${result.width} × ${result.height} · ${result.transparentPixels ? '存在透明像素' : '全图不透明'}` });
  if (result.matched) {
    const canvas = ref && (ref.version.width !== result.width || ref.version.height !== result.height)
      ? `参考图画布为 ${ref.version.width} × ${ref.version.height}。` : '';
    sink.text(`\n\n已生成 ${result.width} × ${result.height} 的候选 PNG。${canvas}`);
  }
  return { backend: 'codex', model, providerRef, prompt, attempt: 1, referenceVersionId,
    original: { ...original, fileUrl: fileUrl + '?attempt=1' } };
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

type LocalStyle = 'image' | 'transparent' | 'sprite-sheet';

async function generateLocally(config: Config, mode: ImageTask['mode'], prompt: string, reference: Buffer | null,
  signal: AbortSignal, style?: LocalStyle) {
  if (!config.imageLocalUrl) throw new AppError(503, '图像模型尚未配置。');
  const seed = randomInt(2 ** 32);
  let response: Response;
  try {
    response = await fetch(config.imageLocalUrl + '/image', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal, redirect: 'error',
      body: JSON.stringify({ mode, style, prompt, seed, ...(reference ? { reference: reference.toString('base64') } : {}) }),
    });
  } catch {
    signal.throwIfAborted();
    throw new AppError(503, '无法连接图像模型。');
  }
  if (!response.ok) {
    if (response.status === 422) throw new AppError(422, '图像模型的内容检查拦截了生成结果。可以重新生成。');
    if (response.status === 429) throw new AppError(503, '图像模型正在处理上一张图。');
    throw new AppError(502, '图像模型运行失败。');
  }
  const result = localIdentity.extend({ image: z.string(), seed: z.literal(seed) }).parse(await response.json());
  return { bytes: decodeImageBytes(result.image), model: result.model, seed, revision: result.revision };
}

async function localImagePrompt(config: Config, brief: string, source: AgentStage['references'][number] | undefined,
  signal: AbortSignal, charge?: ChargeModel) {
  const numbers = new Set([...brief.matchAll(/\d{1,3}/g)].map(match => Number(match[0])));
  const notes = source?.comments.filter(note => note.number !== null && numbers.has(note.number) && /批注|annotation/i.test(brief)) ?? [];
  const input = [brief, ...notes.map(note => note.text)].join('\n');
  if (config.piLocal && /[^\u0000-\u007f]/.test(input)) {
    await charge?.('translation');
    return imagePromptInEnglish(config.piLocal, input, signal);
  }
  return input.slice(0, 1000);
}

export async function runLocalChatImage(config: Config, stage: AgentStage, request: ImageRequest, fileUrl: string,
  signal: AbortSignal, sink: TurnSink, record: (image: ImageGeneration) => Promise<void>, charge?: ChargeModel) {
  const ref = request.versionId ? stage.lookup(request.versionId) : undefined;
  const layout = localImageLayout(request, ref?.version);
  const source = ref ? await packLocalReference(await stage.source(ref.versionId), layout) : null;
  const style = layout.transparent ? (layout.tiles.length > 1 ? 'sprite-sheet' : 'transparent') : 'image';
  const brief = await localImagePrompt(config, request.brief, ref, signal, charge);
  const prompt = layout.tiles.length === 1 ? brief :
    `${layout.columns} columns by ${layout.rows} rows, ${layout.tiles.length} animation frames. ${brief}`;
  sink.tool({ name: 'run_image_task', phase: 'started', detail: localBackend });
  await charge?.('image');
  const { bytes, ...provenance } = await generateLocally(config, source ? 'edit' : 'generate', prompt, source, signal, style);
  const original = await inspectImage(bytes);
  signal.throwIfAborted();
  await stage.writeOriginal(1, bytes);
  await record({ ...provenance, backend: 'local', attempt: 1, prompt, referenceVersionId: ref?.versionId,
    original: { ...original, fileUrl: fileUrl + '?attempt=1' } });
  sink.tool({ name: 'run_image_task', phase: 'finished', detail: `${provenance.model} · 原图 ${original.width} × ${original.height}` });
  const png = await restoreLocalCanvas(bytes, layout);
  signal.throwIfAborted();
  await stage.replaceCandidate(png);
  const result = await stage.validate(layout.width, layout.height, layout.transparent);
  sink.tool({ name: 'validate_candidate', phase: 'finished', detail: result.checks.join(' · ') });
  if (!result.matched) throw new AppError(422, '生成图未通过 PNG、尺寸或透明度检查。');
  const frames = layout.tiles.length > 1 ? ` · 横向 ${layout.tiles.length} 帧` : '';
  sink.text(`\n\n已生成 ${layout.width} × ${layout.height} 的候选 PNG${frames}。可预览并保存为草稿。`);
}

export async function runImageTask(config: Config, task: ImageTask, brief: string, stage: AgentStage, fileUrl: string,
  signal: AbortSignal, sink: TurnSink, record: (image: ImageGeneration) => Promise<void>, charge?: ChargeModel) {
  if (task.backend === 'codex' && !config.codexImage) throw new AppError(503, 'Codex Image 未启用。');
  const ref = stage.references[0];
  const source = ref ? { mime: ref.version.mime, bytes: await stage.source(ref.versionId) } : null;
  const backend = task.backend === 'codex' ? 'Codex Image' : localBackend;
  sink.tool({ name: 'run_image_task', phase: 'started', detail: backend });
  const prompt = task.backend === 'codex' ? formatBrief(task, brief, stage) : await localImagePrompt(config, brief, ref, signal, charge);
  const attempts = task.backend === 'local' ? maxImageAttempts : 1;
  const previous: Array<ImageAttempt & { error: string }> = [];
  for (let attempt = 1; attempt <= attempts; attempt++) {
    signal.throwIfAborted();
    if (attempt > 1) sink.tool({ name: 'run_image_task', phase: 'started', detail: backend + ' · 第 ' + attempt + ' 次生成' });
    await charge?.('image');
    const generated = task.backend === 'codex'
      ? await createCodexImage(config, stage.directory, prompt, source, signal)
      : await generateLocally(config, task.mode, prompt, source?.bytes ?? null, signal);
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
      sink.tool({ name: 'prepare_icon', phase: 'finished', detail: error.message + ' 将换用新种子重新生成。' });
    }
  }
  sink.tool({ name: 'validate_candidate', phase: 'started' });
  const { size, padding } = iconTemplate;
  const result = await stage.validate(size, size, true, padding);
  sink.tool({ name: 'validate_candidate', phase: 'finished', detail: result.checks.join(' · ') });
  if (!result.matched) throw new AppError(422, '图标未通过 PNG、尺寸或透明留白检查。');
  sink.text('已生成并检查道具图标。可以预览候选并保存为草稿。');
}
