import { unlimitedAssetBytes } from './asset-size-policy.ts';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { z } from 'zod';
import { boardGenerationBodyLimit, boardReferenceLimit, boardReferenceMimes } from '../shared/whiteboard-generation.ts';
import type { BoardGenerationCatalog, BoardGenerationRequest } from '../shared/whiteboard-generation.ts';
import { whiteboardGenerators, whiteboardImageRatios, whiteboardImageStyles } from '../shared/whiteboard.ts';
import { availableProviders, isCustomMediaProvider, mediaExtensions, mediaPresets } from '../shared/media-services.ts';
import type { MediaJob, MediaUse } from '../shared/media-services.ts';
import { type AgentSettings, mediaProviderSchema, mediaUseSchema } from './agent-settings.ts';
import { createCodexImage } from './codex-image.ts';
import { AppError, type Config } from './config.ts';
import { inspectImage, maxImageBytes } from './files.ts';
import { generateLocally } from './image-task.ts';
import { downloadMediaArtifact } from './media-artifact.ts';
import { generateMedia, meshyBoardAnimations } from './media-generation.ts';
import { inspectMedia } from './media.ts';
import { translateModelText } from './model.ts';

const idSchema = z.uuid();
const submission = (unlimitedAssets: boolean) => z.strictObject({
  id: idSchema, use: z.enum(whiteboardGenerators), prompt: z.string().trim().max(24_000),
  provider: z.string().trim().min(1).max(240), ratio: z.enum(whiteboardImageRatios).optional(),
  style: z.enum(whiteboardImageStyles).optional(), seconds: z.number().int().min(3).max(15).optional(),
  videoMode: z.enum(['frames', 'references']).optional(), actions: z.array(z.number().int().min(0)).max(10).optional(),
  rig: z.enum(['biped', 'quadruped']).optional(), language: z.string().regex(/^[a-z]{2,3}$/).optional(),
  references: z.array(z.strictObject({ mime: z.enum(boardReferenceMimes), data: z.string().min(4).max(unlimitedAssets ? Number.MAX_SAFE_INTEGER : boardGenerationBodyLimit)
    .regex(/^[a-z0-9+/]+={0,2}$/i).refine(value => value.length % 4 === 0) })).max(4).optional(),
});

type Entry = { view: MediaJob; controller: AbortController; started: number; buffer?: Buffer };
const hosts = new WeakMap<AgentSettings, Map<string, Entry>>();
const retention = 30 * 60_000, chunkSize = 512 * 1024;

function boardCatalog(settings: AgentSettings): BoardGenerationCatalog {
  const catalog = settings.mediaCatalog(), image = settings.image();
  const providers: BoardGenerationCatalog['providers'] = {};
  const defaults: BoardGenerationCatalog['defaults'] = {};
  for (const use of mediaUseSchema.options) {
    const configured = availableProviders(catalog, use);
    providers[use] = configured.map(id => ({ id, name: isCustomMediaProvider(id) ? catalog.providers[id]?.name || id : mediaPresets[id].name,
      model: catalog.providers[id]?.models[use], images: use === 'image' || use === 'video' || use === 'model3d' }));
    defaults[use] = catalog.defaults[use] ?? configured[0];
  }
  if (image.codex) providers.image!.push({ id: 'codex-image', name: 'Codex Image', images: true });
  if (image.url) providers.image!.push({ id: 'local-image', name: '本机图像模型', images: true });
  defaults.image ??= providers.image![0]?.id;
  providers.text = settings.builtinModels().map(model => ({ id: model.id, name: model.providerName, model: model.name }));
  defaults.text = settings.builtinDefault('pi') ?? providers.text[0]?.id;
  if (providers.model3d?.some(provider => provider.id === 'meshy')) {
    providers.animate3d = [{ id: 'meshy', name: 'Meshy', model: 'Rigging + Animation' }];
    defaults.animate3d = 'meshy';
  }
  if (elevenLabsUse(settings)) {
    providers.transcribe = [{ id: 'elevenlabs', name: 'ElevenLabs', model: 'Scribe v2' }];
    defaults.transcribe = 'elevenlabs';
  }
  return { providers, defaults };
}

function elevenLabsUse(settings: AgentSettings): MediaUse | undefined {
  const catalog = settings.mediaCatalog();
  return (['speech', 'sound', 'music'] as const).find(use => availableProviders(catalog, use).includes('elevenlabs'));
}

function validateReferences(input: BoardGenerationRequest, unlimitedAssets: boolean) {
  const { use, references = [], prompt } = input;
  if (!unlimitedAssets && references.reduce((total, ref) => total + Buffer.byteLength(ref.data, 'base64'), 0) > boardReferenceLimit)
    throw new AppError(413, '参考素材超过 12 MiB，请缩小文件后重试。');
  if (use === 'animate3d' || use === 'transcribe') {
    if (references.length !== 1 || (use === 'animate3d' ? references[0].mime !== 'model/gltf-binary' : !references[0].mime.startsWith('audio/')))
      throw new AppError(400, use === 'animate3d' ? '请选择一个 GLB 模型。' : '请选择一个音频素材。');
    if (use === 'animate3d' && !input.actions?.length) throw new AppError(400, '请至少选择一个动作。');
    return;
  }
  if (references.length && (!['image', 'video', 'model3d'].includes(use) || references.some(ref => !ref.mime.startsWith('image/'))))
    throw new AppError(400, '当前生成类型需要图片作为参考。');
  if (use === 'video' && input.videoMode !== 'references' && references.length > 2) throw new AppError(400, '首尾帧模式最多可引用两张图片。');
  if (!prompt && !(use === 'model3d' && references.length)) throw new AppError(400, '请输入生成描述。');
}

async function makeReferenceImage(input: BoardGenerationRequest, signal: AbortSignal) {
  const images = input.references ?? [];
  if (!images.length) return null;
  if (images.length === 1) return Buffer.from(images[0].data, 'base64');
  const cell = 624;
  const columns = 2, rows = Math.ceil(images.length / columns);
  const panels = await Promise.all(images.map(async (ref, index) => ({
    input: await sharp(Buffer.from(ref.data, 'base64'), { limitInputPixels: 4_000_000 }).resize(cell - 24, cell - 24, {
      fit: 'contain', background: '#ffffff',
    }).png().toBuffer(), left: index % columns * cell + 12, top: Math.floor(index / columns) * cell + 12,
  })));
  signal.throwIfAborted();
  return sharp({ create: { width: cell * columns, height: cell * rows, channels: 3, background: '#e1e5ed' } }).composite(panels).png().toBuffer();
}

async function runBoardGeneration(config: Config, settings: AgentSettings, input: BoardGenerationRequest, signal: AbortSignal, unlimitedAssets: boolean) {
  const { use, provider, ratio, style, references = [] } = input;
  const prompt = ratio && use === 'image' ? `${input.prompt}\n\nCompose the resulting image at aspect ratio ${ratio}.` : input.prompt;
  if (use === 'text') {
    const model = settings.builtinModels().find(item => item.id === provider)?.config;
    if (!model) throw new AppError(409, '请先配置用于白板的文字模型。');
    const text = await translateModelText(model, 'Write the requested game production content as directly usable Markdown. Give the deliverable only.', prompt, 4096, signal);
    if (!text) throw new AppError(502, '文字模型未返回可用内容。');
    return { data: Buffer.from(text), mime: 'text/markdown' };
  }
  for (const reference of references) if (reference.mime.startsWith('image/')) {
    const inspected = await inspectImage(Buffer.from(reference.data, 'base64'), unlimitedAssets);
    if (inspected.mime !== reference.mime) throw new AppError(400, '参考图的格式与内容不一致。');
  }
  if (use === 'image' && (provider === 'local-image' || provider === 'codex-image')) {
    const image = settings.image();
    const guidance = style === 'transparent' ? '\nReturn a real alpha channel. Preserve transparency outside the subject.' : '';
    const requested = prompt + guidance;
    if (provider === 'local-image') {
      const source = await makeReferenceImage(input, signal);
      const spec = source && references.length > 1 ? `${requested}\nThe ordered references are in a grid, read left to right, top to bottom. Produce one new image.` : requested;
      const result = await generateLocally({ ...config, imageLocalUrl: image.url }, source ? 'edit' : 'generate', spec, source, signal, style);
      return { data: result.bytes, mime: (await inspectImage(result.bytes, unlimitedAssets)).mime };
    }
    if (!image.codex) throw new AppError(409, '该主机已关闭 Codex Image。');
    const directory = await mkdtemp(join(config.dataDir, 'board-image-'));
    try {
      const result = await createCodexImage(config, directory, requested, references.map(ref => ({ mime: ref.mime, bytes: Buffer.from(ref.data, 'base64') })), signal);
      const inspected = await inspectImage(result.bytes, unlimitedAssets);
      return { data: result.bytes, mime: inspected.mime };
    } finally { await rm(directory, { recursive: true, force: true }); }
  }
  if (use === 'animate3d') await inspectMedia(Buffer.from(references[0].data, 'base64'), 'model.glb', unlimitedAssets);
  const providerUse = use === 'animate3d' ? 'model3d' : use === 'transcribe' ? elevenLabsUse(settings)! : use;
  const connection = settings.generationConnection(providerUse, mediaProviderSchema.parse(provider));
  const result = await generateMedia(connection, providerUse, prompt, { signal, board: input, unlimitedAssets });
  const asset = 'data' in result ? result : {
    data: await downloadMediaArtifact(result.url, signal, unlimitedAssets), mime: use === 'video' ? 'video/mp4' : 'model/gltf-binary',
  };
  if (!asset.data.length || (!unlimitedAssets && asset.data.length > maxImageBytes)) throw new AppError(413, '生成素材超过项目文件的 24 MiB 上限。');
  const extension = asset.mime === 'text/markdown' ? '.md' : mediaExtensions[asset.mime];
  if (!extension) throw new AppError(415, '生成服务返回了不支持的素材格式。');
  if (asset.mime === 'audio/x-wav') asset.mime = 'audio/wav';
  const inspected = await inspectMedia(asset.data, 'asset' + extension, unlimitedAssets);
  if (inspected.mime !== asset.mime) throw new AppError(422, '生成素材的格式与内容不一致。');
  return asset;
}

export async function boardJobs(config: Config, settings: AgentSettings, verb: string, path: string, body?: unknown, scope = '') {
  await settings.load();
  if (path === '/board-jobs/catalog' && verb === 'GET') return boardCatalog(settings);
  if (path === '/board-jobs/animations' && verb === 'GET') {
    return meshyBoardAnimations(settings.generationConnection('model3d', 'meshy'), AbortSignal.timeout(20_000));
  }
  let jobs = hosts.get(settings);
  if (!jobs) { jobs = new Map(); hosts.set(settings, jobs); }
  if (path === '/board-jobs' && verb === 'POST') {
    const unlimitedAssets = Boolean(config.desktopWorkspaceToken || config.desktopAgent || unlimitedAssetBytes());
    const input = submission(unlimitedAssets).parse(body);
    const jobKey = scope + ':' + input.id;
    const previous = jobs.get(jobKey);
    if (previous) return previous.view;
    validateReferences(input, unlimitedAssets);
    const catalog = boardCatalog(settings);
    if (!catalog.providers[input.use]?.some(provider => provider.id === input.provider)) throw new AppError(409, '请选择已配置的生成模型。');
    if ([...jobs.values()].filter(entry => entry.view.state === 'running').length >= 2) throw new AppError(429, '此主机已有两项白板生成任务。');
    if (jobs.size >= 8) {
      const oldest = [...jobs.entries()].find(([, entry]) => entry.view.state !== 'running');
      if (oldest) jobs.delete(oldest[0]);
    }
    const { id } = input, controller = new AbortController();
    const entry: Entry = { view: { id, state: 'running' }, controller, started: performance.now() };
    jobs.set(jobKey, entry);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30 * 60_000)]);
    void runBoardGeneration(config, settings, input, signal, unlimitedAssets).then(({ mime, data }) => {
      if (controller.signal.aborted) return;
      entry.buffer = data;
      entry.view = { id, mime, bytes: data.length, state: 'done', elapsedMs: Math.round(performance.now() - entry.started) };
    }, cause => {
      if (controller.signal.aborted) return;
      entry.view = { id, state: 'failed', message: signal.aborted ? '生成任务等待超时。'
        : cause instanceof AppError ? cause.message : '生成请求未完成，请检查主机网络和供应商任务记录。' };
    }).finally(() => {
      setTimeout(() => { if (jobs.get(jobKey) === entry) jobs.delete(jobKey); }, retention).unref();
    });
    return entry.view;
  }
  const [, , id, offset, ...extra] = path.split('/');
  const entry = idSchema.safeParse(id).success ? jobs.get(scope + ':' + id) : undefined;
  if (!entry || extra.length) throw new AppError(404, '生成任务已过期，或执行主机已重新启动。');
  if (verb === 'DELETE' && offset === undefined) {
    if (entry.view.state === 'running') {
      entry.controller.abort();
      entry.view = { id, state: 'failed', message: '已停止等待生成。' };
    }
    return entry.view;
  }
  if (verb !== 'GET') throw new AppError(400, '无效的白板生成请求。');
  if (offset === undefined) return entry.view;
  const start = Number(offset);
  if (!entry.buffer || !/^\d+$/.test(offset) || !Number.isSafeInteger(start) || start >= entry.buffer.length)
    throw new AppError(400, '无效的下载位置。');
  return { offset: start, data: entry.buffer.subarray(start, start + chunkSize).toString('base64') };
}
