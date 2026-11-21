import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { AgentSettings } from './agent-settings.ts';
import { createCodexImage, decodeImageBytes } from './codex-image.ts';
import { AppError } from './config.ts';
import type { Config } from './config.ts';
import { generateLocally } from './image-task.ts';
import type { HostImageService } from './image-task.ts';
import { classify, imagePromptInEnglish } from './model.ts';
import type { RemoteAgentTransport } from './remote-agent-transport.ts';
import { audioEmbedding, audioQueryText, embeds } from './semantic-search.ts';
import type { EmbeddingRuntime, SemanticModel } from './semantic-search.ts';

const text = z.string().max(32_768);
const encoded = z.string().min(4).max(32 * 1024 ** 2).regex(/^[a-z0-9+/]+={0,2}$/i);
const visual = z.union([z.object({ type: z.literal('text'), text }), z.object({ type: z.literal('image_url'),
  image_url: z.object({ url: z.string().max(4 * 1024 ** 2).regex(/^data:image\/jpeg;base64,[a-z0-9+/]+={0,2}$/i) }) })]);
const schema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('embed'), model: text, inputs: z.array(z.union([text, z.object({ content: z.array(visual).max(8) })])).min(1).max(20) }),
  z.object({ op: z.literal('audio'), model: text, audio: encoded.optional(), text: text.optional() }),
  z.object({ op: z.literal('translate'), text, image: z.boolean() }),
  z.object({ op: z.literal('tag'), image: encoded, labels: z.array(text).max(100) }),
  z.object({ op: z.literal('image'), backend: z.enum(['local', 'codex']), mode: z.enum(['generate', 'edit']), prompt: text,
    style: z.enum(['image', 'transparent', 'sprite-sheet']).optional(),
    reference: z.object({ mime: z.enum(['image/png', 'image/jpeg', 'image/webp']), data: encoded }).nullable() }),
]);

function semanticIdentity(model: SemanticModel) { return JSON.stringify([model.url, model.model, model.audioUrl]); }

export async function runHostModel(config: Config, settings: AgentSettings, input: unknown, signal: AbortSignal) {
  const command = schema.parse(input);
  switch (command.op) {
    case 'embed':
    case 'audio': {
      const model = settings.semantic();
      if (!model || semanticIdentity(model) !== command.model) throw new AppError(409, '主机的语义模型配置已改变，请重新搜索。');
      if (command.op === 'embed') return embeds(model, command.inputs);
      if (!model.audioUrl || (!command.audio && !command.text)) throw new AppError(400, '主机未配置音频检索或请求为空。');
      return audioEmbedding(model.audioUrl, command.audio ? Buffer.from(command.audio, 'base64') : command.text!);
    }
    case 'translate': {
      const model = settings.model('pi-local');
      if (!command.image) return audioQueryText(command.text, model);
      return model && /[^\x00-\x7f]/.test(command.text) ? imagePromptInEnglish(model, command.text, signal) : command.text.slice(0, 1000);
    }
    case 'tag': {
      const model = settings.vision();
      if (!model) throw new AppError(503, '主机尚未配置图像识别服务。');
      return classify(model, decodeImageBytes(command.image), command.labels.map((_, i) => i), i => command.labels[i], signal);
    }
    case 'image': {
      const reference = command.reference && { mime: command.reference.mime, bytes: decodeImageBytes(command.reference.data) };
      if (command.backend === 'local') {
        const generated = await generateLocally({ ...config, imageLocalUrl: settings.image().url || undefined },
          command.mode, command.prompt, reference?.bytes ?? null, signal, command.style);
        return { ...generated, bytes: generated.bytes.toString('base64') };
      }
      if (!settings.image().codex) throw new AppError(503, '该主机已关闭 Codex Image。');
      const directory = await mkdtemp(join(config.dataDir, 'image-'));
      try {
        const generated = await createCodexImage(config, directory, command.prompt, reference, signal);
        return { ...generated, bytes: generated.bytes.toString('base64') };
      } finally { await rm(directory, { recursive: true, force: true }); }
    }
  }
}

export function remoteEmbeddings(transport: RemoteAgentTransport, host: string, model: SemanticModel): EmbeddingRuntime {
  const identity = semanticIdentity(model);
  return { identity: [host, model.url, model.model, model.audioUrl],
    embed: inputs => transport.request(host, 'model', { op: 'embed', model: identity, inputs }),
    audio: model.audioUrl ? input => transport.request(host, 'model', { op: 'audio', model: identity,
      ...(typeof input === 'string' ? { text: input } : { audio: input.toString('base64') }) }) : undefined,
    translate: text => transport.request(host, 'model', { op: 'translate', text, image: false }) };
}

export function remoteImageService(transport: RemoteAgentTransport, host: string): HostImageService {
  return {
    async generate(backend, mode, prompt, reference, signal, style) {
      const result = await transport.request<{ bytes: string; model: string; revision?: string; seed?: number; providerRef?: string }>(
        host, 'model', { op: 'image', backend, mode, prompt, style,
          reference: reference && { mime: reference.mime, data: reference.bytes.toString('base64') } }, { signal });
      return { ...result, bytes: decodeImageBytes(result.bytes) };
    },
    translate: (text, signal) => transport.request(host, 'model', { op: 'translate', text, image: true }, { signal }),
  };
}
