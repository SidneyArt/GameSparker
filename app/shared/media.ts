import type { Asset } from './contracts.ts';
import { whiteboardMime } from './whiteboard.ts';

export const mediaFormats = {
  png: ['image', 'image/png', 'PNG'], jpeg: ['image', 'image/jpeg', 'JPEG'], jpg: ['image', 'image/jpeg', 'JPEG'], webp: ['image', 'image/webp', 'WebP'],
  ase: ['image', 'application/x-aseprite', 'Aseprite'], aseprite: ['image', 'application/x-aseprite', 'Aseprite'],
  glb: ['model', 'model/gltf-binary', 'GLB'], gltf: ['model', 'model/gltf+json', 'glTF'], fbx: ['model', 'model/fbx', 'FBX'],
  blend: ['model', 'application/x-blender', 'Blender'], obj: ['model', 'model/obj', 'OBJ'], stl: ['model', 'model/stl', 'STL'],
  wav: ['audio', 'audio/wav', 'WAV'], mp3: ['audio', 'audio/mpeg', 'MP3'], ogg: ['audio', 'audio/ogg', 'OGG'],
  opus: ['audio', 'audio/ogg', 'OGG'], flac: ['audio', 'audio/flac', 'FLAC'], m4a: ['audio', 'audio/mp4', 'M4A'],
  mp4: ['video', 'video/mp4', 'MP4'], webm: ['video', 'video/webm', 'WebM'],
  md: ['markdown', 'text/markdown', 'Markdown'], markdown: ['markdown', 'text/markdown', 'Markdown'],
  html: ['html', 'text/html', 'HTML'], htm: ['html', 'text/html', 'HTML'],
  canvas: ['whiteboard', whiteboardMime, '白板'],
} as const;

export type MediaKind = (typeof mediaFormats)[keyof typeof mediaFormats][0];
export const mediaLabels: Record<MediaKind, string> = { image: '图片', model: '3D 模型', audio: '音频', video: '视频', markdown: 'Markdown', html: 'HTML', whiteboard: '白板' };
export const mediaAccept = Object.keys(mediaFormats).map(ext => '.' + ext).join(',');
export function formatForFilename(filename: string) {
  const extension = filename.trim().split('.').pop()?.toLowerCase() ?? '';
  return Object.hasOwn(mediaFormats, extension) ? mediaFormats[extension as keyof typeof mediaFormats] : undefined;
}
export const mimeNames: Readonly<Record<string, string>> = Object.fromEntries(Object.values(mediaFormats).map(([, mime, label]) => [mime, label]));
const kinds: Readonly<Record<string, MediaKind>> = Object.fromEntries(Object.values(mediaFormats).map(([kind, mime]) => [mime, kind]));
export const mediaKind = (mime: string): MediaKind | undefined => Object.hasOwn(kinds, mime) ? kinds[mime] : undefined;
export const asepriteMime = mediaFormats.aseprite[1];
export const imageMimes = Object.entries(kinds).filter(([mime, kind]) => kind === 'image' && mime !== asepriteMime).map(([mime]) => mime);
export const rasterThumbnailEdge = 512;
export function needsRasterThumbnail(mime: string, width: number, height: number) {
  return imageMimes.includes(mime) && Math.max(width, height) > rasterThumbnailEdge;
}

export const maxMarkdownBytes = 2 * 1024 ** 2;
export const maxHtmlBytes = 4 * 1024 ** 2;
export const maxMarkdownQuoteChars = 6_000;
export const maxSearchImageBytes = 4 * 1024 ** 2;
export const minimumClipSeconds = .05;
export const hasMinimumClipDuration = (start: number, end: number) => end - start + 1e-7 >= minimumClipSeconds;
export type SemanticKind = 'all' | MediaKind;
export function matchesSemanticKind(mime: string, filter: SemanticKind, byImage: boolean) {
  const kind = mediaKind(mime);
  return (filter === 'all' || filter === kind) && (!byImage || kind === 'image' || kind === 'video' || kind === 'model');
}

export function semanticAssetMetadata(asset: Asset) {
  return [asset.name, asset.latest.filename, asset.description, ...asset.tags.map(tag => tag.name)].join('\n').slice(0, 3000);
}

export interface SemanticResult {
  hits: { assetId: string; versionId: string; score: number }[];
  pending: number;
  failed: number;
  total: number;
  modelsWithoutPreview?: number;
  audioMetadataOnly?: boolean;
}
