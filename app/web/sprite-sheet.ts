import type { Asset, Version } from '../shared/contracts.ts';
import { imageMimes } from '../shared/media.ts';

export const defaultSequenceFps = 8;

export function sequenceFrameCounts({ width, height, mime }: Version) {
  if (!imageMimes.includes(mime) || height <= 0 || width < 2 * height) return [];
  return Array.from({ length: Math.min(width, 64) - 1 }, (_, index) => index + 2).filter(count => width % count === 0);
}

export function initialFrameCount(version: Version, counts: number[]) {
  const ratio = version.width / version.height;
  return counts.reduce((best, count) => Math.abs(count - ratio) < Math.abs(best - ratio) ? count : best, 1);
}

export function automaticFrameCount(version: Version, asset: Pick<Asset, 'name' | 'folder'>) {
  const label = `${asset.name} ${version.filename}`;
  const animationName = /序列帧|动画|(?:^|[\W_])(?:anim(?:ation)?|loop|frames?|idle|walk|run|attack|spawn|foam|highlight)(?=[\W_\d]|$)/i.test(label);
  const staticArtwork = /(?:^|[\W_])(?:atlas|tilesets?|tilemaps?|3slides)(?=[\W_]|$)/i.test(label) ||
    /(?:^|\/)(?:ui|icons?|tilemaps?|tilesets?)(?:\/|$)/i.test(asset.folder);
  if (!animationName && (!version.alpha || staticArtwork)) return 1;
  const counts = sequenceFrameCounts(version);
  return animationName ? initialFrameCount(version, counts) : counts.find(count => count * version.height === version.width) ?? 1;
}
