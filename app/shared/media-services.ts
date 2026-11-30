export const mediaGroups = { image: '图像生成与编辑', video: '视频生成', model3d: '3D 模型生成', audio: '音频生成' } as const;
export type MediaGroup = keyof typeof mediaGroups;
export const mediaUses = { image: '图片', video: '视频', model3d: '3D 模型', speech: '配音', sound: '音效', music: '音乐' } as const;
export type MediaUse = keyof typeof mediaUses;
export const groupUses: Record<MediaGroup, MediaUse[]> = { image: ['image'], video: ['video'], model3d: ['model3d'], audio: ['speech', 'sound', 'music'] };

// Meshy documents the Text to 3D preview model IDs at https://docs.meshy.ai/en/api/text-to-3d.
export const meshyTextTo3DModels: ReadonlyArray<{ id: string; label: string; modelType?: 'smart-topology' }> = [
  { id: 'latest', label: 'latest' },
  { id: 'meshy-7.1', label: 'Meshy 7.1' },
  { id: 'meshy-6', label: 'Meshy 6' },
  { id: 'meshy-6-lite', label: 'Meshy 6 Lite' },
  { id: 'meshy-t2.5', label: 'Meshy T2.5 · Smart Topology', modelType: 'smart-topology' },
  { id: 'meshy-t2', label: 'Meshy T2 · Smart Topology', modelType: 'smart-topology' },
];

export const mediaPresets = {
  openrouter: { name: 'OpenRouter', url: 'https://openrouter.ai/api/v1', models: { video: '' } },
  byteplus: { name: 'BytePlus ModelArk', url: 'https://ark.ap-southeast.bytepluses.com/api/v3', models: { video: 'dreamina-seedance-2-0-260128' } },
  minimaxCN: { name: 'MiniMax 国内', url: 'https://api.minimax.cn', models: { video: 'MiniMax-H3' } },
  minimaxGlobal: { name: 'MiniMax 国际', url: 'https://api.minimax.io', models: { video: 'MiniMax-H3' } },
  ark: { name: '火山方舟', url: 'https://ark.cn-beijing.volces.com/api/v3', models: { video: 'doubao-seedance-2-0-260128' } },
  hyper3d: { name: 'Hyper3D', url: 'https://api.hyper3d.com/api/v2', models: { model3d: 'Gen-2.5-Medium' } },
  meshy: { name: 'Meshy', url: 'https://api.meshy.ai/openapi/v2', models: { model3d: 'latest' } },
  tripo: { name: 'Tripo', url: 'https://openapi.tripo3d.ai/v3', models: { model3d: 'v3.1-20260211' } },
  doubao: { name: '豆包语音', url: 'https://openspeech.bytedance.com/api/v3/tts', models: { speech: 'seed-tts-2.0', sound: 'seed-audio-1.0', music: 'seed-audio-1.0' } },
  elevenlabs: { name: 'ElevenLabs', url: 'https://api.elevenlabs.io/v1', models: { speech: 'eleven_flash_v2_5', sound: 'eleven_text_to_sound_v2', music: 'music_v1' } },
} satisfies Record<string, { name: string; url: string; models: Partial<Record<MediaUse, string>> }>;
export type BuiltinMediaProvider = keyof typeof mediaPresets;
export type MediaProvider = BuiltinMediaProvider | `custom-${string}`;
export const mediaProviderIds = Object.keys(mediaPresets) as BuiltinMediaProvider[];
export function isCustomMediaProvider(id: MediaProvider): id is `custom-${string}` {
  return id.startsWith('custom-');
}
export type MediaModels = Partial<Record<MediaUse, string>>;
export interface MediaModelListing { models: string[]; source: 'service' | 'preset' }
export interface MediaProviderConfig { url: string; models: MediaModels; voice: string; enabled: boolean; name?: string }
export interface MediaCatalog {
  providers: Partial<Record<MediaProvider, MediaProviderConfig & { hasKey: boolean }>>;
  defaults: Partial<Record<MediaUse, MediaProvider>>;
}
export function availableProviders(catalog: MediaCatalog, use: MediaUse) {
  const custom = (Object.keys(catalog.providers) as MediaProvider[]).filter(isCustomMediaProvider);
  return [...mediaProviderIds, ...custom].filter(id => catalog.providers[id]?.enabled && catalog.providers[id]?.models[use]);
}
export const mediaExtensions: Record<string, string> = {
  'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp',
  'video/mp4': '.mp4', 'video/webm': '.webm', 'model/gltf-binary': '.glb',
  'audio/mpeg': '.mp3', 'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/flac': '.flac', 'audio/ogg': '.ogg',
};
export interface MediaJob {
  id: string; state: 'running' | 'done' | 'failed'; url?: string; bytes?: number; mime?: string; message?: string; elapsedMs?: number;
}
