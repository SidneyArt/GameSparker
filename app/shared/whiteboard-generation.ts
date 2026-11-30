import type { WhiteboardGenerator, WhiteboardImageRatio, WhiteboardImageStyle } from './whiteboard.ts';

export const boardReferenceLimit = 12 * 1024 ** 2;
export const boardGenerationBodyLimit = Math.ceil(boardReferenceLimit / 3) * 4 + 64 * 1024;
export const boardFrameLimit = 100;
export const boardPixelLimit = 64_000_000;

export const boardReferenceMimes = [
  'image/png', 'image/jpeg', 'image/webp', 'model/gltf-binary', 'audio/mpeg',
  'audio/wav', 'audio/x-wav', 'audio/mp4', 'audio/ogg', 'audio/flac', 'audio/webm', 'audio/aac',
] as const;

export interface BoardGenerationReference {
  mime: typeof boardReferenceMimes[number];
  data: string;
}

export interface BoardGenerationRequest {
  id: string;
  use: WhiteboardGenerator;
  prompt: string;
  provider: string;
  ratio?: WhiteboardImageRatio;
  style?: WhiteboardImageStyle;
  seconds?: number;
  videoMode?: 'frames' | 'references';
  actions?: number[];
  rig?: 'biped' | 'quadruped';
  language?: string;
  references?: BoardGenerationReference[];
}

export interface BoardAnimation { id: number; name: string; category: string; rig: 'biped' | 'quadruped' }

export interface BoardGenerationProvider {
  id: string;
  name: string;
  model?: string;
  images?: boolean;
}

export interface BoardGenerationCatalog {
  providers: Partial<Record<WhiteboardGenerator, BoardGenerationProvider[]>>;
  defaults: Partial<Record<WhiteboardGenerator, string>>;
}
