import { useEffect, useRef, useState } from 'react';
import { describeError } from './api.ts';
import { finiteVideoDuration } from './video-source.ts';
import type { BoardOutput } from './whiteboard-media.ts';

export type VideoToolSource = { url: string; name: string; poster?: string };
export type SaveVideoOutput = (files: BoardOutput[], signal: AbortSignal) => Promise<void>;
export const videoToolLabels = { 'video-chroma-key': '色键去底', 'video-extract': '切分序列帧' } as const;
export type VideoTool = keyof typeof videoToolLabels;

export function useVideoToolSource() {
  const video = useRef<HTMLVideoElement>(null);
  const [duration, setDuration] = useState(0);
  const [sourceError, setError] = useState('');
  useEffect(() => {
    const player = video.current;
    if (!player) return;
    const request = new AbortController();
    void finiteVideoDuration(player, request.signal).then(value => {
      if (!request.signal.aborted) setDuration(value);
    }).catch(cause => { if (!request.signal.aborted) setError(describeError(cause)); });
    const failed = () => setError('无法读取或定位视频帧。');
    player.addEventListener('error', failed, { signal: request.signal });
    return () => { request.abort(); player.pause(); };
  }, []);
  return { video, duration, sourceError };
}
