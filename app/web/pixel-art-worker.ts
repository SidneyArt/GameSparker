import { convertPixelArt } from './pixel-art-engine.ts';
import type { PixelArtSource, PixelArtWorkerReply, PixelArtWorkerRequest } from './pixel-art-engine.ts';

let source: PixelArtSource | undefined;

function reply(message: PixelArtWorkerReply, transfer: Transferable[] = []) {
  self.postMessage(message, { transfer });
}

self.addEventListener('message', ({ data }: MessageEvent<PixelArtWorkerRequest>) => {
  if (data.type === 'source') {
    source = data.source;
    return;
  }
  if (!source) {
    reply({ id: data.id, error: '请先选择要转换的图片。' });
    return;
  }
  try {
    const result = convertPixelArt(source, data.options);
    reply({ id: data.id, result }, [result.data.buffer]);
  } catch {
    reply({ id: data.id, error: '无法转换这张图片。请检查图片尺寸后重试。' });
  }
});
