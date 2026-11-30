import { uiText } from './language.ts';
import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import type { Version } from '../shared/contracts.ts';
import { minimumClipSeconds } from '../shared/media.ts';

const thumbnailCount = 12;
const frameIndices = Array.from({ length: thumbnailCount }, (_, i) => i);

function waitForVideo(video: HTMLVideoElement, event: 'loadeddata' | 'seeked', signal: AbortSignal) {
  return new Promise<boolean>(resolve => {
    if (signal.aborted) { resolve(false); return; }
    const listeners = new AbortController();
    const options = { once: true, signal: listeners.signal };
    const timeout = window.setTimeout(() => finish(false), 4500);
    function finish(ready: boolean) {
      listeners.abort();
      window.clearTimeout(timeout);
      resolve(ready);
    }
    video.addEventListener(event, () => finish(true), options);
    video.addEventListener('error', () => finish(false), options);
    signal.addEventListener('abort', () => finish(false), options);
  });
}

export function VideoFilmstrip({ url, poster, duration }: { url: string; poster?: string; duration: number }) {
  const [frames, setFrames] = useState<string[]>([]);

  useEffect(() => {
    if (!duration) return;
    const request = new AbortController();
    const video = document.createElement('video');
    video.preload = 'auto';
    video.muted = true;
    const canvas = document.createElement('canvas');
    canvas.width = 144;
    canvas.height = 80;

    async function capture() {
      const context = canvas.getContext('2d');
      if (!context) return;
      const first = waitForVideo(video, 'loadeddata', request.signal);
      video.src = url;
      if (!await first || !video.videoWidth || !video.videoHeight) return;
      const scale = Math.max(canvas.width / video.videoWidth, canvas.height / video.videoHeight);
      const width = video.videoWidth * scale, height = video.videoHeight * scale;
      for (const index of frameIndices) {
        const time = index * Math.min(duration, video.duration) / thumbnailCount;
        if (Math.abs(video.currentTime - time) > .001) {
          const next = waitForVideo(video, 'seeked', request.signal);
          video.currentTime = time;
          if (!await next) break;
        }
        if (request.signal.aborted) break;
        context.drawImage(video, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
        const frame = canvas.toDataURL('image/jpeg', .77);
        setFrames(previous => [...previous, frame]);
      }
    }
    setFrames([]);
    void capture().catch(() => {}).finally(release);
    function release() {
      if (!video.hasAttribute('src')) return;
      video.removeAttribute('src');
      video.load();
    }
    return () => { request.abort(); release(); };
  }, [duration, url]);

  return <div className="media-trim-filmstrip" aria-hidden="true">
    {frameIndices.map(index => {
      const source = frames[index] ?? (index === 0 ? poster : undefined);
      return <span key={index}>{source && <img src={source} alt="" draggable={false} />}</span>;
    })}
  </div>;
}

type Edge = 'start' | 'end';
const edges = [{ id: 'start', label: '拖动入点' }, { id: 'end', label: '拖动出点' }] as const;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const trimSeconds = (value: number) => uiText('{0} 秒', value.toFixed(3));

export function MediaTrimTimeline({ version, video, duration, elapsed, start: left, end: right, disabled, children, seek, select }: {
  version: Version; video: boolean; duration: number; elapsed: number; start: number; end: number; disabled: boolean; children?: ReactNode;
  seek(seconds: number): void; select(start: number, end: number, previewAt: number): void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; time: number; secondsPerPixel: number } | undefined>(undefined);
  const separation = Math.min(minimumClipSeconds, duration);
  const percent = (value: number) => `${(duration ? clamp(value / duration, 0, 1) : 0) * 100}%`;
  const playhead = clamp(elapsed, left, right);
  function setEdge(edge: Edge, time: number) {
    const point = edge === 'start' ? clamp(time, 0, right - separation) : clamp(time, left + separation, duration);
    select(edge === 'start' ? point : left, edge === 'end' ? point : right, point);
  }
  const style = { '--trim-in': percent(left), '--trim-out': percent(right), '--trim-head': percent(playhead) } as CSSProperties;
  return <div className="media-trim-strip" ref={strip} style={style} data-video={video}>
    {video ? <VideoFilmstrip url={version.fileUrl} poster={version.thumbnailUrl} duration={duration} /> : <div className="media-trim-wave" aria-hidden="true">{children}</div>}
    <div className="media-trim-shade" aria-hidden="true" />
    <div className="media-trim-range" aria-hidden="true" />
    <input type="range" className="media-trim-scrub" aria-label={uiText("播放进度")} aria-valuetext={`${trimSeconds(playhead)} / ${trimSeconds(duration)}`}
      aria-valuemin={left} aria-valuemax={right} min="0" max={duration || 1} step=".001" value={playhead} disabled={disabled}
      onChange={event => seek(clamp(event.currentTarget.valueAsNumber, left, right))} />
    <div className="media-trim-playhead" aria-hidden="true" />
    {edges.map(({ id, label }) => {
      const value = id === 'start' ? left : right;
      const min = id === 'start' ? 0 : left + separation;
      const max = id === 'start' ? right - separation : duration;
      return <button type="button" key={id} className="media-trim-grip" data-edge={id} role="slider" aria-label={uiText(label)} title={uiText(label)}
        aria-valuemin={min} aria-valuemax={max} aria-valuenow={value} aria-valuetext={trimSeconds(value)} disabled={disabled || duration < minimumClipSeconds}
        onPointerDown={event => {
          const width = strip.current?.getBoundingClientRect().width;
          if (!width || event.button !== 0 || drag.current) return;
          event.preventDefault();
          event.currentTarget.focus({ preventScroll: true });
          drag.current = { id: event.pointerId, x: event.clientX, time: value, secondsPerPixel: duration / width };
          event.currentTarget.setPointerCapture(event.pointerId);
        }} onPointerMove={event => {
          const active = drag.current;
          if (active?.id === event.pointerId) setEdge(id, active.time + (event.clientX - active.x) * active.secondsPerPixel);
        }} onLostPointerCapture={() => { drag.current = undefined; }} onKeyDown={event => {
          const step = event.shiftKey ? 1 : .05;
          const next = event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? value - step
            : event.key === 'ArrowRight' || event.key === 'ArrowUp' ? value + step
            : event.key === 'Home' ? min : event.key === 'End' ? max : undefined;
          if (next === undefined) return;
          event.preventDefault();
          setEdge(id, next);
        }} />;
    })}
  </div>;
}
