import { mediaExtensions, type MediaJob } from '../shared/media-services.ts';
import type { BoardGenerationRequest } from '../shared/whiteboard-generation.ts';
import type { WhiteboardGenerationNode } from '../shared/whiteboard.ts';
import { api } from './api.ts';
import { decodeBoardBytes, type BoardOutput } from './whiteboard-media.ts';
import { pixelLevelPrompt } from './whiteboard-template-catalog.ts';

export function boardGenerationRequest(node: WhiteboardGenerationNode, id: string, references: BoardGenerationRequest['references'], text: string[]) {
  const { tool, provider, ratio, style, seconds, videoMode, actions, rig, language } = node;
  const format = style === 'transparent' ? 'Use true transparent alpha around the foreground.'
    : style === 'sprite-sheet' ? 'Return a transparent sprite sheet with unchanged cell positions, scale, and baseline.' : '';
  const prompt = [node.prompt, node.instructions, node.pixelLevel && pixelLevelPrompt(node.pixelLevel), format, ...text]
    .filter(Boolean).join('\n\n').slice(0, 24_000);
  return { id, use: tool, provider: provider ?? '', prompt, references, ratio, style, seconds, videoMode, actions, rig, language } satisfies BoardGenerationRequest;
}

export async function pollBoardGeneration(path: string, id: string, signal: AbortSignal) {
  const endpoint = path + '/' + id;
  for (;;) {
    const job = await api<MediaJob>(endpoint, { signal });
    if (job.state !== 'running') return job;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, 1500);
      function abort() { clearTimeout(timer); reject(signal.reason); }
      if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
    });
  }
}

function outputName(title: string) {
  const name = title.replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').trim().replace(/^\.+|[. ]+$/g, '');
  const stem = Array.from(name).slice(0, 90).join('') || 'Asset';
  return /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[0-9¹²³]|LPT[0-9¹²³])(?:\.|$)/i.test(stem) ? '_' + stem : stem;
}

export async function readBoardGeneration(path: string, job: MediaJob, title: string, pixel: boolean, signal: AbortSignal) {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  const extension = job.mime === 'text/markdown' ? '.md' : job.mime && mediaExtensions[job.mime];
  if (!job.bytes || !job.mime || !extension) throw new Error('生成服务返回了不支持的素材格式。');
  let offset = 0;
  while (offset < job.bytes) {
    const chunk = await api<{ offset: number; data: string }>(`${path}/${job.id}/${offset}`, { signal });
    const data = decodeBoardBytes(chunk.data);
    if (offset !== chunk.offset || !data.length || offset + data.length > job.bytes) throw new Error('生成结果下载不完整。');
    parts.push(data); offset += data.length;
  }
  const file = new File(parts, outputName(title) + extension, { type: job.mime });
  const result: BoardOutput = { file, pixel };
  if (job.mime.startsWith('image/')) {
    const image = await createImageBitmap(file);
    result.width = image.width; result.height = image.height;
    image.close();
  }
  return result;
}
