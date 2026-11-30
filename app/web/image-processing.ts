import type { PixelArtOptions } from './pixel-art-engine.ts';
import type { ImageChromaKeyOptions } from './chroma-key.ts';

export const imageToolNames = { 'pixel-art': '像素风格处理工具', outline: '描边扩边工具', crop: '图像裁剪工具', 'chroma-key': '色键去底' } as const;
export type ImageTool = keyof typeof imageToolNames;
export type ImagePixels = { width: number; height: number; data: Uint8ClampedArray };
export type ProcessedImage = { width: number; height: number; data: Uint8ClampedArray<ArrayBuffer> };
export type ImageOutlineOptions = { width: number; color: string; solidColor?: boolean; inwardOffset?: number; trimOutside?: boolean };
export type ImageCrop = { x: number; y: number; width: number; height: number };
export type ImageConversion = { tool: 'pixel-art'; options: PixelArtOptions }
  | { tool: 'outline'; options: ImageOutlineOptions } | { tool: 'crop'; options: ImageCrop }
  | { tool: 'chroma-key'; options: ImageChromaKeyOptions };

export function cropImage(source: ImagePixels, { x, y, width, height }: ImageCrop): ProcessedImage {
  if (![x, y, width, height].every(Number.isInteger) || x < 0 || y < 0 || width < 1 || height < 1
      || x + width > source.width || y + height > source.height || source.data.length !== source.width * source.height * 4) {
    throw new RangeError('Crop region is outside the source image.');
  }
  const rowBytes = width * 4;
  const data = new Uint8ClampedArray(rowBytes * height);
  for (let row = 0; row < height; row++) {
    const offset = ((y + row) * source.width + x) * 4;
    data.set(source.data.subarray(offset, offset + rowBytes), row * rowBytes);
  }
  return { data, width, height };
}
export type ImageWorkerRequest = { type: 'source'; source: ImagePixels } | ({ type: 'convert'; id: number } & ImageConversion);
export type ImageWorkerReply = { id: number; result: ProcessedImage } | { id: number; error: string };
