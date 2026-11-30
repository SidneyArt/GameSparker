import { randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { LookupFunction } from 'node:net';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { AppError } from './config.ts';
import { hasStudioModelForward, studioModelSocketLookup } from './studio-network.ts';
import { isCustomMediaProvider, mediaExtensions, mediaPresets, meshyTextTo3DModels } from '../shared/media-services.ts';
import type { MediaProvider, MediaUse } from '../shared/media-services.ts';
import type { BoardAnimation, BoardGenerationRequest } from '../shared/whiteboard-generation.ts';

interface Connection { id: MediaProvider; url: string; key: string; model: string; voice: string }
export type MediaArtifact = { url: string } | { data: Buffer; mime: string };
type Fields = Record<string, unknown>;
function fields(value: unknown): Fields { return value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {}; }
function required(value: unknown, label: string) {
  if (typeof value !== 'string' || !value.trim()) throw new AppError(502, '供应商响应缺少' + label + '。');
  return value;
}
function link(value: unknown) {
  const url = URL.parse(required(value, '结果地址'));
  if (!url || url.protocol !== 'https:' || url.username || url.password) throw new AppError(502, '供应商返回了无效的结果地址。');
  return { url: url.href };
}
function state(value: unknown) {
  const status = required(value, '任务状态').toLowerCase();
  if (['failed', 'failure', 'error', 'expired', 'cancelled', 'canceled'].includes(status)) throw new AppError(502, '供应商任务' + status + '。请在供应商控制台查看详情。');
  return ['completed', 'succeeded', 'success', 'done'].includes(status);
}
async function bytes(response: Response, limit: number) {
  if (!response.body) throw new AppError(502, '供应商返回了空结果。');
  const reader = response.body.getReader(), parts: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > limit) throw new AppError(413, '生成结果超过单次测试大小限制。');
      parts.push(next.value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  if (!size) throw new AppError(502, '供应商返回了空结果。');
  return Buffer.concat(parts, size);
}
const maxAudio = 24 * 1024 ** 2;
function requestCustomMedia(url: string, headers: Record<string, string>, body: string, signal: AbortSignal, lookup?: LookupFunction): Promise<Response> {
  // Large local models can spend several minutes loading and rendering before sending any headers.
  const send = url.startsWith('https:') ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const request = send(url, { method: 'POST', headers: { ...headers, 'Content-Length': Buffer.byteLength(body).toString() }, signal,
      ...(lookup && { lookup, agent: false }) }, incoming => {
      const status = incoming.statusCode ?? 502;
      const mime = incoming.headers['content-type'];
      if (status < 200 || status >= 300) {
        incoming.destroy();
        resolve(new Response(null, { status: status < 200 ? 502 : status }));
        return;
      }
      if (status === 204 || status === 205) {
        incoming.resume();
        resolve(new Response(null, { status }));
        return;
      }
      const stream = Readable.toWeb(incoming) as ReadableStream<Uint8Array>;
      resolve(new Response(stream, { status, headers: mime ? { 'Content-Type': mime } : {} }));
    });
    request.once('error', reject);
    request.end(body);
  });
}

function decodeAudio(value: unknown) {
  const data = required(value, '音频数据');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data) || data.length % 4 === 1) throw new AppError(502, '音频数据编码无效。');
  return Buffer.from(data, 'base64');
}

/** Uses the selected host's credentials. A submit is never retried automatically. */
export async function generateMedia(connection: Connection, use: MediaUse, prompt: string,
  options: { signal: AbortSignal; pollMs?: number; fetch?: typeof fetch; board?: BoardGenerationRequest; unlimitedAssets?: boolean }): Promise<MediaArtifact> {
  const { id, url, key, model, voice } = connection;
  const api = options.fetch ?? fetch;
  const assetLimit = (limit: number) => options.unlimitedAssets ? Infinity : limit;
  const board = options.board;
  const references = board?.references ?? [];
  if (isCustomMediaProvider(id)) {
    const headers = { 'Content-Type': 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) };
    const body = JSON.stringify({ use, model, prompt, ...(use === 'speech' && voice ? { voice } : {}), ...(board && {
      aspectRatio: board.ratio, style: board.style, duration: board.seconds, referenceMode: board.videoMode,
      ...(references.length ? { references } : {}),
    }) });
    const response = options.fetch || hasStudioModelForward(url) ? await api(url, { method: 'POST', redirect: 'error', signal: options.signal, headers, body })
      : await requestCustomMedia(url, headers, body, options.signal, await studioModelSocketLookup(url));
    const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? '';
    const expected = use === 'model3d' ? 'model/' : use === 'image' || use === 'video' ? use + '/' : 'audio/';
    if (!response.ok || !mime.startsWith(expected) || !Object.hasOwn(mediaExtensions, mime)) {
      await response.body?.cancel();
      throw new AppError(502, response.ok ? '自定义供应商返回了不受支持的文件类型。'
        : '自定义供应商返回 HTTP ' + response.status + '。请查看供应商日志。');
    }
    return { data: await bytes(response, assetLimit(expected === 'audio/' ? maxAudio : 48 * 1024 ** 2)), mime };
  }
  const imageUrls = ['video', 'model3d'].includes(use) && board?.use !== 'animate3d' ? await Promise.all(references.map(async reference => {
    const png = await sharp(Buffer.from(reference.data, 'base64'), { limitInputPixels: 4_000_000 }).png().toBuffer();
    return `data:image/png;base64,${png.toString('base64')}`;
  })) : [];
  const providerName = mediaPresets[id].name;
  const keyHeader: Record<string, string> = id === 'elevenlabs' ? { 'xi-api-key': key }
    : id === 'doubao' ? { 'X-Api-Key': key, 'X-Api-Request-Id': randomUUID() } : { Authorization: 'Bearer ' + key };
  async function request(path: string, body?: Fields | FormData, extra?: Record<string, string>, download = false, base = url) {
    const form = body instanceof FormData;
    const response = await api(base + path, { method: body ? 'POST' : 'GET', redirect: download ? 'manual' : 'error',
      headers: { ...keyHeader, ...(body && !form ? { 'Content-Type': 'application/json' } : {}), ...extra },
      body: form ? body : body ? JSON.stringify(body) : undefined, signal: options.signal });
    if (!response.ok && !(download && response.status >= 300 && response.status < 400)) {
      await response.body?.cancel();
      throw new AppError(response.status, providerName + ' 返回 HTTP ' + response.status +
        ([401, 403].includes(response.status) ? '。请检查密钥和模型权限。' : '。请查看供应商控制台。'));
    }
    return response;
  }
  async function json(path: string, body?: Fields | FormData, base?: string, limit = 2 * 1024 ** 2) {
    return fields(JSON.parse((await bytes(await request(path, body, undefined, false, base), limit)).toString('utf8')));
  }
  async function poll<T>(read: () => Promise<T | undefined>) {
    let failures = 0;
    while (true) {
      await delay(options.pollMs ?? 3500, undefined, { signal: options.signal });
      try {
        const artifact = await read();
        if (artifact) return artifact;
        failures = 0;
      } catch (error) {
        if (++failures > 3 || !(error instanceof TypeError || error instanceof AppError && [429, 503, 504].includes(error.statusCode))) throw error;
      }
    }
  }
  if (id === 'elevenlabs') {
    if (board?.use === 'transcribe') {
      const form = new FormData();
      const reference = references[0];
      form.set('file', new Blob([Buffer.from(reference.data, 'base64')], { type: reference.mime }), 'recording' + (mediaExtensions[reference.mime] ?? ''));
      form.set('model_id', 'scribe_v2');
      if (board.language) form.set('language_code', board.language);
      const { text } = await json('/speech-to-text', form, undefined, assetLimit(2 * 1024 ** 2));
      return { data: Buffer.from(required(text, '转写文本')), mime: 'text/markdown' };
    }
    if (use === 'speech' && !voice) throw new AppError(400, 'ElevenLabs 配音需要填写音色 ID。');
    const path = use === 'speech' ? '/text-to-speech/' + encodeURIComponent(voice) : use === 'music' ? '/music' : '/sound-generation';
    const body = use === 'music' ? { prompt, music_length_ms: 10000 } : { text: prompt };
    const response = await request(path + '?output_format=mp3_44100_128', { ...body, model_id: model });
    if (response.headers.get('content-type')?.includes('json')) throw new AppError(502, 'ElevenLabs 未返回音频文件。');
    return { mime: 'audio/mpeg', data: await bytes(response, assetLimit(maxAudio)) };
  }
  if (id === 'doubao') {
    if (use === 'speech' && model !== 'seed-audio-1.0') {
      if (!voice) throw new AppError(400, '豆包语音合成需要填写音色 ID。');
      const response = await request('/unidirectional', { req_params: { text: prompt, speaker: voice, audio_params: { format: 'mp3', sample_rate: 24000 } } },
        { 'X-Api-Resource-Id': model });
      const chunks: Buffer[] = [];
      for (const line of (await bytes(response, assetLimit(maxAudio * 2))).toString('utf8').split(/\r?\n/).filter(line => line.trim())) {
        const event = fields(JSON.parse(line));
        if (![0, 20000000].includes(Number(event.code ?? 0))) throw new AppError(502, '豆包语音合成失败。');
        if (event.data) chunks.push(decodeAudio(event.data));
      }
      if (!chunks.length) throw new AppError(502, '豆包语音未返回音频。');
      return { mime: 'audio/mpeg', data: Buffer.concat(chunks) };
    }
    const response = await request('/create', { model, text_prompt: prompt, audio_config: { format: 'mp3', sample_rate: 48000 } });
    const result = fields(JSON.parse((await bytes(response, assetLimit(maxAudio * 2))).toString('utf8')));
    if (![0, 20000000].includes(Number(result.code ?? 0))) throw new AppError(502, '豆包音频生成失败。');
    return { mime: 'audio/mpeg', data: decodeAudio(result.audio) };
  }
  if (id === 'hyper3d') {
    const form = new FormData();
    if (prompt) form.set('prompt', prompt);
    form.set('tier', model); form.set('geometry_file_format', 'glb');
    for (const image of imageUrls) form.append('images', new Blob([Buffer.from(image.split(',')[1], 'base64')], { type: 'image/png' }), 'reference.png');
    const created = await json('/rodin', form);
    const subscription = required(fields(created.jobs).subscription_key, '订阅标识');
    const uuid = required(created.uuid, '任务标识');
    return poll(async () => {
      const { jobs } = await json('/status', { subscription_key: subscription });
      if (!Array.isArray(jobs) || !jobs.length) throw new AppError(502, 'Hyper3D 未返回子任务状态。');
      if (jobs.map(job => state(fields(job).status)).includes(false)) return;
      const { list } = await json('/download', { task_uuid: uuid });
      const file = Array.isArray(list) && list.map(fields).find(row => String(row.name).toLowerCase().endsWith('.glb'));
      return link(file && file.url);
    });
  }
  if (id === 'meshy') {
    const v1 = meshyV1(url);
    if (board?.use === 'animate3d') {
      const { result } = await json('/rigging', { model_url: 'data:application/octet-stream;base64,' + references[0].data,
        animation_type: board.rig ?? 'biped' }, v1);
      const rig = encodeURIComponent(required(result, '绑定任务标识'));
      await poll(async () => state((await json('/rigging/' + rig, undefined, v1)).status) ? true : undefined);
      const started = await json('/animations', { rig_task_id: result, action_ids: board.actions }, v1);
      const task = encodeURIComponent(required(started.result, '动画任务标识'));
      return poll(async () => {
        const animated = await json('/animations/' + task, undefined, v1);
        if (state(animated.status)) return link(fields(animated.result).animation_glb_url);
      });
    }
    const path = imageUrls.length > 1 ? '/multi-image-to-3d' : imageUrls.length ? '/image-to-3d' : '/text-to-3d';
    const base = imageUrls.length ? v1 : url;
    const modelType = meshyTextTo3DModels.find(option => option.id === model)?.modelType;
    const input = imageUrls.length > 1 ? { image_urls: imageUrls } : imageUrls.length ? { image_url: imageUrls[0] } : { mode: 'preview', prompt };
    const created = await json(path, { ...input, ai_model: model, model_type: modelType }, base);
    const task = encodeURIComponent(required(created.result ?? created.id, '任务标识'));
    return poll(async () => {
      const result = await json(path + '/' + task, undefined, base);
      if (state(result.status)) return link(fields(result.model_urls).glb);
    });
  }
  if (id === 'tripo') {
    const data = (result: Fields) => {
      if (result.code !== 0) throw new AppError(502, 'Tripo 拒绝了请求。请检查模型和余额。');
      return fields(result.data);
    };
    const tokens: string[] = [];
    for (const image of imageUrls) {
      const form = new FormData();
      form.set('file', new Blob([Buffer.from(image.split(',')[1], 'base64')], { type: 'image/png' }), 'reference.png');
      tokens.push(required(data(await json('/files', form)).file_token, '参考图标识'));
    }
    const mode = tokens.length > 1 ? 'multiview-to-model' : tokens.length ? 'image-to-model' : 'text-to-model';
    const input = tokens.length > 1 ? { inputs: tokens.map((token, index) => ({ [['front', 'left', 'back', 'right'][index]]: token })) }
      : tokens.length ? { input: tokens[0] } : { prompt };
    const task = required(data(await json('/generation/' + mode, { model, ...input, texture: true, pbr: true })).task_id, '任务标识');
    return poll(async () => {
      const result = data(await json('/tasks/' + encodeURIComponent(task)));
      if (state(result.status)) return link(fields(result.output).model_url);
    });
  }
  const videoImages = imageUrls.map(url => ({ type: 'image_url', image_url: { url } }));
  const frames = board?.videoMode !== 'references';
  const ratio = board?.ratio ?? '16:9', duration = board?.seconds ?? 5;
  if (id === 'openrouter') {
    const media = frames ? { frame_images: videoImages.map((image, index) => ({ ...image, frame_type: index ? 'last_frame' : 'first_frame' })) }
      : { input_references: videoImages };
    const created = await json('/videos', { model, prompt, duration, resolution: '720p', aspect_ratio: ratio, ...(videoImages.length && media) });
    const task = encodeURIComponent(required(created.id, '任务标识')), path = '/videos/' + task;
    const pollUrl = typeof created.polling_url === 'string' ? new URL(created.polling_url, url + '/') : new URL(url + path);
    if (!pollUrl.href.startsWith(url + '/') || pollUrl.username || pollUrl.password) throw new AppError(502, 'OpenRouter 返回了无效的任务查询地址。');
    return poll(async () => {
      const result = await json(pollUrl.href.slice(url.length));
      if (!state(result.status)) return;
      const unsigned = Array.isArray(result.unsigned_urls) && result.unsigned_urls.find(v => typeof v === 'string');
      if (unsigned) return link(unsigned);
      const file = typeof result.content_url === 'string' ? new URL(result.content_url, url + '/') : new URL(url + path + '/content');
      if (file.origin !== new URL(url).origin) return link(file.href);
      if (!file.href.startsWith(url + '/')) throw new AppError(502, 'OpenRouter 返回了无效的内容路径。');
      const response = await request(file.href.slice(url.length), undefined, undefined, true);
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel();
        return link(response.headers.get('location'));
      }
      return { mime: 'video/mp4', data: await bytes(response, assetLimit(64 * 1024 ** 2)) };
    });
  }
  const mini = id === 'minimaxCN' || id === 'minimaxGlobal';
  const path = mini ? '/v2/video_generation' : '/contents/generations/tasks';
  const created = await json(path, { model, content: [{ type: 'text', text: prompt }, ...videoImages.map((image, index) => ({
    ...image, role: frames ? (index ? 'last_frame' : 'first_frame') : 'reference_image',
  }))], duration, ...(mini && videoImages.length && frames ? {} : { ratio }), resolution: mini ? '768P' : '720p' });
  const task = encodeURIComponent(required(mini ? created.task_id : created.id, '任务标识'));
  return poll(async () => {
    const result = await json((mini ? '/v2/query/video_generation' : path) + '/' + task);
    const job = mini ? fields(result.task) : result;
    if (state(job.status)) return link(fields(job.content)[mini ? 'url' : 'video_url']);
  });
}

function meshyV1(url: string) { return url.replace(/\/openapi\/v2$/, '/openapi/v1'); }

export async function meshyBoardAnimations(connection: Connection, signal: AbortSignal): Promise<BoardAnimation[]> {
  const response = await fetch(meshyV1(connection.url) + '/animations/library', { signal, redirect: 'error', headers: { Authorization: 'Bearer ' + connection.key } });
  if (!response.ok) { await response.body?.cancel(); throw new AppError(502, '无法读取 Meshy 动作库。'); }
  const result: unknown = JSON.parse((await bytes(response, 4 * 1024 ** 2)).toString('utf8'));
  if (!Array.isArray(result)) throw new AppError(502, 'Meshy 动作库响应无效。');
  return result.flatMap(value => {
    const { action_id: id, name, category, rig_type: rig } = fields(value);
    return typeof id === 'number' && Number.isSafeInteger(id) && id >= 0 && typeof name === 'string'
      ? [{ id, name: name.slice(0, 120), category: typeof category === 'string' ? category.slice(0, 80) : '', rig: rig === 'quadruped' ? 'quadruped' : 'biped' } as BoardAnimation] : [];
  });
}
