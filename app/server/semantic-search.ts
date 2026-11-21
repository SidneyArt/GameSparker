import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import sharp from 'sharp';
import type pg from 'pg';
import type { Asset } from '../shared/contracts.ts';
import { asepriteMime, mediaKind, mediaLabels } from '../shared/media.ts';
import type { SemanticKind, SemanticResult } from '../shared/media.ts';
import { AppError } from './config.ts';
import type { ModelConfig } from './config.ts';
import { sha256 } from './files.ts';
import type { FileObjects } from './files.ts';
import { asepriteImage } from './aseprite.ts';
import { isPngModelView } from './model-previews.ts';
import { modelSceneTerms } from './media.ts';

const command = promisify(execFile);
const inputStart = "<|im_start|>system\nRepresent the user's input.<|im_end|>\n<|im_start|>user\n";
const inputEnd = '<|im_end|>\n<|im_start|>assistant\n';
const vectorWidth = 1024;
const queueSize = 100;
const indexVersion = 'qwen-vl-clap-3';

export type SemanticModel = { url: string; model: string; audioUrl?: string };
export type EmbeddingInput = string | { content: ({ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } })[] };
interface Vectors { text: number[][]; visual: number[][]; audio?: number[][] }
interface Cached { fingerprint: string; vectors: Vectors }
interface Query { text?: string; image?: Buffer; kind: SemanticKind; retryFailed?: boolean }
interface IndexJob { work(): Promise<void>; scopeSize: number }

export function normalized(vector: number[], dimensions = vectorWidth) {
  const projected = vector.slice(0, dimensions);
  const length = Math.hypot(...projected);
  if (!projected.length || !Number.isFinite(length) || !length) throw new Error('Invalid embedding.');
  return projected.map(value => value / length);
}

export function similarity(left: number[], right: number[]) {
  if (left.length !== right.length) return -1;
  return left.reduce((score, value, index) => score + value * right[index], 0);
}

function modelInput(text = '', jpeg?: Buffer): EmbeddingInput {
  const plain = text.replace(/<\|[^<>]*\|>/g, ' ');
  if (!jpeg) return inputStart + plain + inputEnd;
  return { content: [{ type: 'text', text: inputStart }, {
    type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + jpeg.toString('base64') },
  }, { type: 'text', text: plain + inputEnd }] };
}

export async function embeds(model: SemanticModel, inputs: EmbeddingInput[]) {
  const base = model.url.endsWith('/v1') ? model.url : model.url + '/v1';
  const response = await fetch(base + '/embeddings', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(40_000),
    body: JSON.stringify({ model: model.model, input: inputs, encoding_format: 'float' }),
  });
  if (!response.ok) throw new Error('向量服务返回了错误（' + response.status + '）。');
  const payload = await response.json() as { data?: { index: number; embedding: number[] }[] };
  const rows = payload.data?.toSorted((a, b) => a.index - b.index);
  if (!rows || rows.length !== inputs.length || rows.some((row, index) => row.index !== index || !Array.isArray(row.embedding))) {
    throw new Error('向量服务返回了无效结果。');
  }
  return rows.map(row => row.embedding);
}

export async function checkEmbedding(model: SemanticModel) {
  const [vector] = await embeds(model, [modelInput('GameSparker search connectivity check')]);
  normalized(vector);
  const audioDimensions = model.audioUrl ? (await audioEmbedding(model.audioUrl, 'water flowing')).length : 0;
  return { dimensions: vector.length, model: model.model, audioDimensions };
}

export async function audioEmbedding(url: string, input: string | Buffer) {
  const text = typeof input === 'string';
  const response = await fetch(url + (text ? '/text' : '/audio'), {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(35_000),
    headers: { 'Content-Type': text ? 'application/json' : 'application/octet-stream' },
    body: text ? JSON.stringify({ text: input }) : new Uint8Array(input),
  });
  if (!response.ok) throw new Error('Audio embedding request failed.');
  const { embedding } = await response.json() as { embedding: number[] };
  if (!Array.isArray(embedding)) throw new Error('Invalid audio embedding.');
  return normalized(embedding);
}

export async function audioQueryText(text: string, translator?: ModelConfig | null) {
  if (!translator || /^[\x00-\x7f]*$/.test(text)) return text;
  const response = await fetch(translator.url + '/chat/completions', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12_000),
    headers: { 'Content-Type': 'application/json', ...(translator.key ? { Authorization: 'Bearer ' + translator.key } : {}) },
    body: JSON.stringify({ model: translator.model, temperature: 0, max_tokens: 100, chat_template_kwargs: { enable_thinking: false },
      messages: [
        { role: 'system', content: 'Translate the sound description to concise English for audio retrieval. Preserve every sound source and characteristic. Return only the translation.' },
        { role: 'user', content: text },
      ],
    }),
  });
  if (!response.ok) return text;
  const payload = await response.json() as { choices?: { message?: { content?: string } }[] };
  return payload.choices?.[0]?.message?.content?.trim() || text;
}

export interface EmbeddingRuntime {
  identity: readonly (string | undefined)[];
  embed(inputs: EmbeddingInput[]): Promise<number[][]>;
  audio?: (input: string | Buffer) => Promise<number[]>;
  translate?: (text: string) => Promise<string>;
}

export function localEmbeddings(model: SemanticModel, translator?: ModelConfig | null): EmbeddingRuntime {
  const audioUrl = model.audioUrl;
  return { identity: [model.url, model.model, audioUrl],
    embed: inputs => embeds(model, inputs), audio: audioUrl ? input => audioEmbedding(audioUrl, input) : undefined,
    translate: text => audioQueryText(text, translator) };
}

async function thumbnail(bytes: Buffer) {
  return sharp(bytes, { failOn: 'warning', limitInputPixels: 33_554_432 }).rotate()
    .resize(448, 448, { fit: 'inside' }).flatten({ background: '#888c97' }).jpeg({ quality: 88 }).toBuffer();
}

async function durationOf(path: string) {
  return command('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file,pipe',
    '-show_entries', 'format=duration', '-of', 'default=nokey=1:noprint_wrappers=1', path], { timeout: 10_000 })
    .then(result => Number(result.stdout.trim())).catch(() => 0);
}

async function videoFrames(path: string) {
  const duration = await durationOf(path);
  const times = duration > 1 ? [.12, .5, .86].map(scale => scale * duration) : [0];
  const frames: Buffer[] = [];
  for (const time of times) {
    const extracted = await command('ffmpeg', ['-nostdin', '-v', 'error', '-threads', '1', '-protocol_whitelist', 'file,pipe',
      '-ss', time.toFixed(3), '-i', path, '-map', '0:v:0', '-frames:v', '1',
      '-vf', 'scale=448:448:force_original_aspect_ratio=decrease', '-c:v', 'mjpeg', '-threads', '1', '-f', 'image2pipe', '-'],
    { encoding: 'buffer', timeout: 15_000, maxBuffer: 512 * 1024 }).catch(() => undefined);
    if (extracted?.stdout.length) frames.push(extracted.stdout);
  }
  return frames;
}

async function audioFrames(path: string, embed: NonNullable<EmbeddingRuntime['audio']>) {
  const duration = await durationOf(path);
  const offsets = duration > 30 ? [0, duration * .46, Math.max(0, duration - 10)] : duration > 12 ? [0, duration - 10] : [0];
  const vectors: number[][] = [];
  for (const start of offsets) {
    const { stdout } = await command('ffmpeg', ['-nostdin', '-v', 'error', '-threads', '1', '-protocol_whitelist', 'file,pipe',
      '-ss', start.toFixed(3), '-i', path, '-map', '0:a:0', '-t', '10', '-ac', '1', '-ar', '48000', '-f', 'f32le', '-'],
    { encoding: 'buffer', timeout: 15_000, maxBuffer: 2 * 1024 ** 2 });
    if (stdout.length) vectors.push(await embed(stdout));
  }
  return vectors;
}

export class SemanticSearch {
  private readonly db: pg.Pool;
  private readonly files: FileObjects;
  private readonly queue = new Map<string, IndexJob>();
  private readonly failures = new Map<string, number>();
  private readonly queryEmbeddings = new Map<string, Promise<number[]>>();
  private readonly audioQueries = new Map<string, Promise<number[]>>();
  private indexing?: string;

  constructor(db: pg.Pool, files: FileObjects) { this.db = db; this.files = files; }

  private async vectorForQuery(model: EmbeddingRuntime, revision: string, query: Query) {
    const key = sha256(JSON.stringify([revision, query.text ?? '', query.image && sha256(query.image)]));
    const cached = this.queryEmbeddings.get(key);
    if (cached) return cached;
    const task = (async () => {
      const jpeg = query.image && await thumbnail(query.image).catch(() => { throw new AppError(422, '无法解码搜索图片。'); });
      try { return normalized((await model.embed([modelInput(query.text, jpeg)]))[0]); }
      catch { throw new AppError(503, '语义搜索模型暂不可用。请在模型设置中检查连接。'); }
    })();
    this.queryEmbeddings.set(key, task);
    if (this.queryEmbeddings.size > 32) this.queryEmbeddings.delete(this.queryEmbeddings.keys().next().value!);
    void task.catch(() => this.queryEmbeddings.delete(key));
    return task;
  }

  private audioForQuery(model: EmbeddingRuntime, text: string) {
    const key = sha256(JSON.stringify([model.identity, text]));
    const cached = this.audioQueries.get(key);
    if (cached) return cached;
    const request = (model.translate?.(text) ?? Promise.resolve(text)).catch(() => text).then(translated => model.audio!(translated));
    this.audioQueries.set(key, request);
    if (this.audioQueries.size > 32) this.audioQueries.delete(this.audioQueries.keys().next().value!);
    void request.catch(() => this.audioQueries.delete(key));
    return request;
  }

  async search(model: EmbeddingRuntime, assets: Asset[], query: Query): Promise<SemanticResult> {
    const revision = sha256(JSON.stringify([indexVersion, ...model.identity]));
    const candidates = assets.filter(item => {
      const kind = mediaKind(item.latest.mime);
      return (!query.image || kind === 'image' || kind === 'video' || kind === 'model') && (query.kind === 'all' || query.kind === kind);
    });
    if (!candidates.length) return { hits: [], pending: 0, failed: 0, total: 0 };
    const includeAudio = candidates.some(item => mediaKind(item.latest.mime) === 'audio');
    const audio = includeAudio && model.audio && query.text
      ? this.audioForQuery(model, query.text).catch(() => undefined) : undefined;
    const [vector, indexed, audioVector] = await Promise.all([this.vectorForQuery(model, revision, query), this.db.query<Cached & { versionId: string }>(
      'SELECT version_id AS "versionId",fingerprint,vectors FROM semantic_vectors WHERE version_id=ANY($1::uuid[])',
      [candidates.map(item => item.latest.id)],
    ), audio]);
    const ready = new Map(indexed.rows.map(row => [row.versionId, row]));
    const result: SemanticResult = { hits: [], pending: 0, failed: 0, total: candidates.length };
    if (includeAudio && !audioVector) result.audioMetadataOnly = true;
    for (const item of candidates) {
      const version = item.latest;
      if (query.image && mediaKind(version.mime) === 'model' && !version.thumbnailUrl) {
        result.modelsWithoutPreview = (result.modelsWithoutPreview ?? 0) + 1;
        continue;
      }
      const metadata = [item.name, version.filename, item.description, ...item.tags.map(tag => tag.name)].join('\n').slice(0, 3000);
      const fingerprint = sha256(JSON.stringify([revision, version.sha256, metadata, version.thumbnailUrl?.split('?')[0]]));
      const cached = ready.get(version.id);
      if (cached?.fingerprint === fingerprint) {
        const channels = query.image ? cached.vectors.visual : [...cached.vectors.visual, ...cached.vectors.text];
        const score = Math.max(-1, ...channels.map(channel => similarity(vector, channel)));
        const sound = audioVector && cached.vectors.audio?.length && Math.max(...cached.vectors.audio.map(channel => similarity(audioVector, channel)));
        const relevance = typeof sound === 'number' && cached.vectors.audio?.length ? .85 * Math.min(1, sound * 1.6 + .28) + .15 * score : score;
        if (score > -1) result.hits.push({ assetId: item.id, versionId: version.id, score: relevance });
        continue;
      }
      const key = version.id + ':' + fingerprint;
      if (query.retryFailed) this.failures.delete(key);
      if ((this.failures.get(key) ?? 0) > Date.now()) { result.failed++; continue; }
      result.pending++;
      this.enqueue(key, { work: () => this.index(model, item, metadata, fingerprint), scopeSize: candidates.length });
    }
    this.start();
    result.hits.sort((first, second) => second.score - first.score);
    return result;
  }

  private enqueue(key: string, job: IndexJob) {
    if (this.indexing === key) return;
    const queued = this.queue.get(key);
    if (queued) {
      queued.scopeSize = Math.min(queued.scopeSize, job.scopeSize);
      return;
    }
    if (this.queue.size >= queueSize) {
      let broaderKey: string | undefined;
      let broaderSize = job.scopeSize;
      for (const [candidate, { scopeSize }] of this.queue) {
        if (scopeSize <= broaderSize) continue;
        broaderKey = candidate;
        broaderSize = scopeSize;
      }
      if (!broaderKey) return;
      this.queue.delete(broaderKey);
    }
    this.queue.set(key, job);
  }

  private start() {
    if (this.indexing || !this.queue.size) return;
    void (async () => {
      while (this.queue.size) {
        const [key, { work }] = Array.from(this.queue).reduce((best, next) => next[1].scopeSize < best[1].scopeSize ? next : best);
        this.queue.delete(key);
        this.indexing = key;
        try { await work(); }
        catch { this.failures.set(key, Date.now() + 60_000); }
      }
      for (const [key, expiration] of this.failures) if (expiration < Date.now()) this.failures.delete(key);
      this.indexing = undefined;
    })();
  }

  private async index(model: EmbeddingRuntime, asset: Asset, metadata: string, fingerprint: string) {
    const version = asset.latest;
    const kind = mediaKind(version.mime);
    const images = kind === 'image' ? [await thumbnail(await this.files.read(version.sha256, version.id).then(bytes => version.mime === asepriteMime ? asepriteImage(bytes) : bytes))]
      : kind === 'video' ? await this.files.withVersionPath(version.sha256, version.id, videoFrames)
      : kind === 'model' && version.thumbnailUrl ? (await this.db.query<{ views: Buffer[] }>('SELECT views FROM model_previews WHERE version_id=$1', [version.id])).rows[0]?.views ?? [] : [];
    const extra = kind === 'markdown' ? (await this.files.read(version.sha256, version.id)).toString('utf8').slice(0, 2000)
      : kind === 'model' ? modelSceneTerms(await this.files.read(version.sha256, version.id), version.mime) : '';
    const document = [kind && mediaLabels[kind], metadata, extra].filter(Boolean).join('\n').slice(0, 3500);
    const text = (await model.embed([modelInput(document)])).map(row => normalized(row));
    const visualInputs = await Promise.all(images.map(async image =>
      modelInput('', kind === 'model' && isPngModelView(image) ? await thumbnail(image) : image)));
    const visual = visualInputs.length ? (await model.embed(visualInputs)).map(row => normalized(row)) : [];
    const audio = kind === 'audio' && model.audio ? await this.files.withVersionPath(version.sha256, version.id, path => audioFrames(path, model.audio!)) : undefined;
    await this.db.query(`INSERT INTO semantic_vectors(version_id,fingerprint,vectors) VALUES ($1,$2,$3)
      ON CONFLICT(version_id) DO UPDATE SET fingerprint=EXCLUDED.fingerprint,vectors=EXCLUDED.vectors`,
    [version.id, fingerprint, JSON.stringify({ text, visual, audio })]);
  }
}
