import { convertPixelArt } from './pixel-art-engine.ts';
import { expandImageOutline } from './image-outline.ts';
import { cropImage } from './image-processing.ts';
import { removeChromaKey } from './chroma-key.ts';
import type { ImagePixels, ImageWorkerReply, ImageWorkerRequest } from './image-processing.ts';

let source: ImagePixels | undefined;

function reply(message: ImageWorkerReply, transfer: Transferable[] = []) {
  self.postMessage(message, { transfer });
}

self.addEventListener('message', ({ data }: MessageEvent<ImageWorkerRequest>) => {
  if (data.type === 'source') {
    source = data.source;
    return;
  }
  if (!source) {
    reply({ id: data.id, error: '请先选择要转换的图片。' });
    return;
  }
  try {
    const result = data.tool === 'crop' ? cropImage(source, data.options)
      : data.tool === 'chroma-key' ? removeChromaKey(source, data.options)
      : data.tool === 'outline' ? expandImageOutline(source, data.options) : convertPixelArt(source, data.options);
    reply({ id: data.id, result }, [result.data.buffer]);
  } catch {
    reply({ id: data.id, error: '无法转换这张图片。请检查图片尺寸后重试。' });
  }
});
