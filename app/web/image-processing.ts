import type { PixelArtOptions } from './pixel-art-engine.ts';

export const imageToolNames = { 'pixel-art': '像素风格处理工具', outline: '描边扩边工具' } as const;
export type ImageTool = keyof typeof imageToolNames;
export type ImagePixels = { width: number; height: number; data: Uint8ClampedArray };
export type ProcessedImage = { width: number; height: number; data: Uint8ClampedArray<ArrayBuffer> };
export type ImageOutlineOptions = { width: number; color: string; solidColor?: boolean; inwardOffset?: number };
export type ImageConversion = { tool: 'pixel-art'; options: PixelArtOptions } | { tool: 'outline'; options: ImageOutlineOptions };
export type ImageWorkerRequest = { type: 'source'; source: ImagePixels } | ({ type: 'convert'; id: number } & ImageConversion);
export type ImageWorkerReply = { id: number; result: ProcessedImage } | { id: number; error: string };
