import { boardFrameLimit } from '../shared/whiteboard-generation.ts';

const minimumGap = .001;

export function latestFrameTime(duration: number) {
  return Math.max(0, duration - minimumGap);
}

export function frameTimes(duration: number, start: number, length: number, fps: number) {
  if (!Number.isFinite(duration) || !Number.isFinite(start) || start < 0 || start >= duration
    || !Number.isFinite(length) || length <= 0 || !Number.isFinite(fps) || fps < .1 || fps > 60) {
    throw new Error('请选择有效的视频时间范围和帧率。');
  }
  const count = Math.max(1, Math.ceil(Math.min(length, duration - start) * fps - 1e-8));
  if (count > boardFrameLimit) throw new Error('一次最多提取 100 帧，请减少时间范围或帧率。');
  return Array.from({ length: count }, (_, index) => Math.min(latestFrameTime(duration), start + index / fps));
}

export function moveFrameTime(times: number[], index: number, time: number, duration: number) {
  const left = index > 0 ? times[index - 1] + minimumGap : 0;
  const right = index < times.length - 1 ? times[index + 1] - minimumGap : latestFrameTime(duration);
  return Math.min(right, Math.max(left, time));
}

export function insertFrameTime(times: number[], time: number, duration: number) {
  const next = Math.min(latestFrameTime(duration), Math.max(0, time));
  if (times.length >= boardFrameLimit || times.some(value => Math.abs(value - next) < minimumGap)) return undefined;
  const index = times.findIndex(value => value > next);
  return { time: next, index: index === -1 ? times.length : index };
}
