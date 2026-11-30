import { uiText } from './language.ts';
import { captureHtmlFrame } from './html-frame-capture.ts';
import { AnnotationButton, frozen, viewCanvas, type AnnotationActions } from './visual-annotation.tsx';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { MarkdownExcerpt, Version } from '../shared/contracts.ts';
import { hasMinimumClipDuration, mediaKind, mimeNames, minimumClipSeconds } from '../shared/media.ts';
import { describeError, operationId } from './api.ts';
import { desktop } from './desktop.ts';
import type { Theme } from './desktop.ts';
import { MediaThumbnail } from './media-thumbnail.tsx';
import { MediaTrimTimeline } from './media-trim-timeline.tsx';
import { finiteVideoDuration } from './video-source.ts';
import { videoToolLabels, type VideoTool } from './video-tool-source.ts';
import { Icon, ToolPopover } from './workspace-chrome.tsx';
import './media-preview.css';

const ModelPreview = lazy(() => import('./model-preview.tsx'));
const MarkdownPreview = lazy(() => import('./markdown-preview.tsx'));
const VideoToolDialog = lazy(() => import('./video-tool-dialog.tsx').then(module => ({ default: module.VideoToolDialog })));

function mediaTime(seconds: number) {
  const time = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(time / 60);
  return (minutes >= 60 ? `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}` : minutes)
    + ':' + String(time % 60).padStart(2, '0');
}

const waveformBars = 128;

function PlaybackButtons({ paused, seekable, unplayable, seekBy, toggle }: {
  paused: boolean; seekable: boolean; unplayable: boolean; seekBy(seconds: number): void; toggle(): void;
}) {
  const playLabel = paused ? '播放' : '暂停';
  return <div className="media-playback-main" role="group" aria-label={uiText("播放控制")}>
    <button type="button" className="media-button" aria-label={uiText("后退 5 秒")} title={uiText("后退 5 秒")} disabled={!seekable} onClick={() => seekBy(-5)}>
      <Icon name="rewindFive" />
    </button>
    <button type="button" className="media-button media-play" data-paused={paused} aria-label={playLabel} title={playLabel}
      disabled={unplayable} onClick={toggle}><Icon name={paused ? 'play' : 'pause'} /></button>
    <button type="button" className="media-button" aria-label={uiText("前进 5 秒")} title={uiText("前进 5 秒")} disabled={!seekable} onClick={() => seekBy(5)}>
      <Icon name="forwardFive" />
    </button>
  </div>;
}

function PlaybackTimeline({ elapsed, duration, ready, seek }: {
  elapsed: number; duration: number; ready: boolean; seek(seconds: number): void;
}) {
  const current = mediaTime(elapsed), total = mediaTime(duration);
  const fill = ready ? Math.min(100, elapsed / duration * 100) : 0;
  return <div className="media-timeline">
    <span className="media-time-elapsed" aria-hidden="true">{current}</span>
    <input className="media-slider" type="range" min="0" max={duration || 1} step=".01" value={elapsed} disabled={!ready}
      aria-label={uiText("播放进度")} aria-valuetext={`${current} / ${total}`}
      style={{ '--media-fill': `${fill}%` } as CSSProperties} onChange={event => seek(event.currentTarget.valueAsNumber)} />
    <span className="media-time-duration" aria-hidden="true">{total}</span>
  </div>;
}

export function InlineMediaPreview({ version, title, open }: { version: Version; title: string; open(): void }) {
  const element = useRef<HTMLMediaElement | null>(null);
  const [paused, setPaused] = useState(true);
  const [elapsed, setElapsed] = useState(0);
  const [duration, setDuration] = useState(0);
  const [started, setStarted] = useState(false);
  const [unplayable, setUnplayable] = useState(false);
  const [error, setError] = useState('');
  const video = mediaKind(version.mime) === 'video';
  const ready = duration > 0 && !unplayable;

  useEffect(() => {
    const media = element.current;
    return () => media?.pause();
  }, []);

  function togglePlayback() {
    const media = element.current;
    if (!media) return;
    setError('');
    if (!media.paused) { media.pause(); return; }
    void media.play().catch(cause => {
      if (cause?.name !== 'AbortError') setError('无法开始播放，请重试。');
    });
  }

  function seek(seconds: number) {
    const media = element.current;
    if (!media || !ready) return;
    media.currentTime = Math.min(duration, Math.max(0, seconds));
    setElapsed(media.currentTime);
    setStarted(true);
  }

  const mediaProps = {
    ref: (media: HTMLMediaElement | null) => { element.current = media; },
    src: version.fileUrl,
    preload: 'metadata' as const,
    onDurationChange: () => {
      const value = element.current?.duration ?? 0;
      setDuration(Number.isFinite(value) ? value : 0);
    },
    onTimeUpdate: () => setElapsed(element.current?.currentTime ?? 0),
    onPlaying: () => setStarted(true),
    onPlay: () => setPaused(false),
    onPause: () => setPaused(true),
    onEnded: () => setPaused(true),
    onError: () => {
      setUnplayable(true);
      setError('当前播放器无法解码此文件。');
    },
  };

  return <section className="detail-media" aria-label={video ? uiText("详情视频预览") : uiText("详情音频预览")}>
    <button className="detail-preview detail-media-cover" type="button" aria-label={uiText("打开素材预览")} onClick={open}>
      {video && <video {...mediaProps} playsInline hidden={!started || unplayable} />}
      {(!video || !started || unplayable) && <MediaThumbnail version={version} alt={title} />}
    </button>
    {!video && <audio {...mediaProps} hidden />}
    <div className="detail-media-transport">
      <PlaybackTimeline elapsed={elapsed} duration={duration} ready={ready} seek={seek} />
      <PlaybackButtons paused={paused} seekable={ready} unplayable={unplayable} toggle={togglePlayback}
        seekBy={seconds => seek((element.current?.currentTime ?? elapsed) + seconds)} />
    </div>
    {error && <small className="muted" role="status">{uiText(error)}</small>}
  </section>;
}

function useAudioPeaks(version: Version, duration: number, enabled: boolean) {
  const [peaks, setPeaks] = useState<number[]>([]);
  useEffect(() => {
    // Avoid a second full-file request for large audio. Seeking still uses the playback stream.
    if (!enabled || duration <= 0 || duration > 15 * 60 || version.bytes > 8 * 1024 ** 2) return;
    const request = new AbortController();
    async function load() {
      const response = await fetch(version.fileUrl, { signal: request.signal });
      if (!response.ok) return;
      const bytes = await response.arrayBuffer();
      if (request.signal.aborted) return;
      const audio = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(bytes);
      const points = Array<number>(waveformBars).fill(0);
      for (let channel = 0; channel < audio.numberOfChannels; channel++) {
        const samples = audio.getChannelData(channel);
        for (let index = 0; index < samples.length; index++) {
          const bar = Math.floor(index * waveformBars / samples.length);
          points[bar] = Math.max(points[bar], Math.abs(samples[index]));
        }
      }
      const maximum = Math.max(0.05, ...points);
      if (!request.signal.aborted) setPeaks(points.map(peak => Math.max(0.035, peak / maximum)));
    }
    void load().catch(() => {});
    return () => request.abort();
  }, [enabled, version.bytes, version.fileUrl, duration]);
  return peaks;
}

function AudioWaveform({ peaks, complete }: { peaks: number[]; complete: number }) {
  if (!peaks.length) return null;
  return <svg aria-hidden="true" className="media-waveform" viewBox={`0 0 ${waveformBars * 3} 100`} preserveAspectRatio="none">
    {peaks.map((peak, index) => <rect key={index} x={index * 3} y={(100 - peak * 100) / 2} width="1.65"
      height={peak * 100} rx=".65" data-played={index / waveformBars < complete} />)}
  </svg>;
}

interface PreviewInspector {
  inspector: HTMLElement | null;
  toolsVisible: boolean;
  showTools(): void;
}
type SaveTrim = (start: number, end: number, id: string) => Promise<void>;
type SaveVideo = (tool: VideoTool, files: { file: File; operation: string }[], signal: AbortSignal) => Promise<void>;

function TimedMediaPreview({ version, versioned, video, saveTrim, saveVideo, annotationActions, desktopPresentation }: {
  version: Version; versioned: boolean; video: boolean; saveTrim?: SaveTrim; saveVideo?: SaveVideo; annotationActions?: AnnotationActions;
  desktopPresentation?: boolean;
}) {
  const section = useRef<HTMLElement>(null);
  const element = useRef<HTMLMediaElement | null>(null);
  const [paused, setPaused] = useState(true);
  const [elapsed, setElapsed] = useState(0);
  const [duration, setDuration] = useState(0);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [repeat, setRepeat] = useState(false);
  const [rate, setRate] = useState(1);
  const [fullScreen, setFullScreen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState('');
  const [unplayable, setUnplayable] = useState(false);
  const [trimOpen, setTrimOpen] = useState(false);
  const [startInput, setStartInput] = useState('0');
  const [endInput, setEndInput] = useState<string | null>(null);
  const [audition, setAudition] = useState(false);
  const [trimming, setTrimming] = useState(false);
  const [trimError, setTrimError] = useState('');
  const [videoTool, setVideoTool] = useState<VideoTool>();
  const toolOperations = useRef(new WeakMap<File, string>());
  const clipFrame = useRef<number | undefined>(undefined);
  const clipPlayback = useRef(0);
  const trimRequest = useRef<{ start: number; end: number; id: string } | undefined>(undefined);
  const ready = duration > 0 && !unplayable;
  const complete = ready ? Math.min(1, elapsed / duration) : 0;
  const silent = muted || volume === 0;
  const clipStart = startInput === '' ? NaN : Number(startInput);
  const clipEnd = endInput === null ? duration : endInput === '' ? NaN : Number(endInput);
  const validClip = ready && clipStart >= 0 && clipEnd <= duration + .001 && hasMinimumClipDuration(clipStart, Math.min(clipEnd, duration));
  const shorter = validClip && (clipStart > .001 || clipEnd < duration - .001);
  const separation = Math.min(minimumClipSeconds, duration);
  const rangeStart = Math.max(0, Math.min(duration - separation, Number.isFinite(clipStart) ? clipStart : 0));
  const rangeEnd = Math.min(duration, Math.max(rangeStart + separation, Number.isFinite(clipEnd) ? clipEnd : duration));
  const peaks = useAudioPeaks(version, duration, !video);

  useEffect(() => {
    function changed() { setFullScreen(document.fullscreenElement === section.current); }
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, []);
  useEffect(() => {
    if (!expanded) return;
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') { event.preventDefault(); setExpanded(false); }
    }
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [expanded]);
  useEffect(() => () => {
    clipPlayback.current++;
    if (clipFrame.current !== undefined) cancelAnimationFrame(clipFrame.current);
  }, []);
  useEffect(() => {
    const player = element.current;
    if (!trimOpen || !(player instanceof HTMLVideoElement) || (Number.isFinite(player.duration) && player.duration > 0)) return;
    const probe = new AbortController();
    void finiteVideoDuration(player, probe.signal).then(value => {
      if (!probe.signal.aborted) setDuration(value);
    }).catch(cause => {
      if (!probe.signal.aborted) setTrimError(describeError(cause));
    });
    return () => probe.abort();
  }, [trimOpen]);
  useEffect(() => {
    const media = element.current;
    if (!media || !ready || !trimOpen) return;
    const next = Math.min(rangeEnd, Math.max(rangeStart, media.currentTime));
    if (next !== media.currentTime) {
      media.currentTime = next;
      setElapsed(next);
    }
  }, [rangeStart, rangeEnd, ready, trimOpen]);

  function stopAudition() {
    clipPlayback.current++;
    if (clipFrame.current !== undefined) cancelAnimationFrame(clipFrame.current);
    clipFrame.current = undefined;
    setAudition(false);
  }

  function resetClip(close = false) {
    if (audition) element.current?.pause();
    stopAudition();
    setStartInput('0'); setEndInput(null); setTrimError('');
    if (close) setTrimOpen(false);
  }

  function changeBoundary(edge: 'start' | 'end', value: string) {
    element.current?.pause();
    stopAudition();
    if (edge === 'start') setStartInput(value);
    else setEndInput(value);
    setTrimError('');
  }

  function selectClip(start: number, end: number, previewAt: number) {
    element.current?.pause();
    stopAudition();
    setStartInput(start.toFixed(3)); setEndInput(end.toFixed(3)); setTrimError('');
    seek(previewAt, start, end);
  }

  function playClip(from: number) {
    const media = element.current;
    if (!media || !validClip) return;
    setTrimError('');
    media.loop = false;
    seek(from);
    setAudition(true);
    const playback = ++clipPlayback.current;
    function watch() {
      if (playback !== clipPlayback.current) return;
      if (!media || media.paused || media.ended) { stopAudition(); return; }
      if (media.currentTime >= rangeEnd - .008) {
        media.pause();
        seek(rangeEnd);
        stopAudition();
      } else clipFrame.current = requestAnimationFrame(watch);
    }
    void media.play().then(() => {
      if (playback === clipPlayback.current) clipFrame.current = requestAnimationFrame(watch);
    }).catch(() => {
      if (playback === clipPlayback.current) { stopAudition(); setTrimError('无法试播所选片段。'); }
    });
  }

  async function persistTrim() {
    if (!saveTrim || !shorter || trimming) return;
    element.current?.pause();
    setTrimError(''); setTrimming(true);
    const start = Number(clipStart.toFixed(3)), end = Number(Math.min(clipEnd, duration).toFixed(3));
    if (trimRequest.current?.start !== start || trimRequest.current.end !== end) {
      trimRequest.current = { start, end, id: operationId() };
    }
    try { await saveTrim(start, end, trimRequest.current.id); resetClip(true); }
    catch (cause) { setTrimError(describeError(cause)); }
    finally { setTrimming(false); }
  }

  function togglePlayback() {
    const media = element.current;
    if (!media || unplayable) return;
    setError('');
    if (!media.paused) { media.pause(); return; }
    if (trimOpen) { playClip(media.currentTime >= rangeEnd - .008 ? rangeStart : media.currentTime); return; }
    void media.play().catch(cause => {
      if (cause?.name !== 'AbortError') setError('无法开始播放，请重试。');
    });
  }
  function seek(next: number, start = trimOpen ? rangeStart : 0, end = trimOpen ? rangeEnd : duration) {
    const media = element.current;
    if (!media || !ready) return;
    media.currentTime = Math.min(end, Math.max(start, next));
    setElapsed(media.currentTime);
  }
  function changeVolume(value: number) {
    if (element.current) element.current.volume = value;
    setVolume(value);
    if (value > 0) setMuted(false);
  }
  async function toggleFullScreen() {
    if (expanded || desktop || !document.fullscreenEnabled) {
      setExpanded(value => !value);
      return;
    }
    try {
      if (fullScreen) await document.exitFullscreen();
      else await section.current?.requestFullscreen();
    } catch {
      if (!fullScreen) setExpanded(true);
    }
  }

  const mediaProps = {
    ref: (media: HTMLMediaElement | null) => { element.current = media; },
    src: version.fileUrl, preload: video && trimOpen ? 'auto' as const : 'metadata' as const, muted, loop: repeat && !audition,
    onDurationChange: () => {
      const value = element.current?.duration ?? 0;
      setDuration(Number.isFinite(value) ? value : 0);
    },
    onTimeUpdate: () => setElapsed(element.current?.currentTime ?? 0),
    onPlay: () => setPaused(false), onPause: () => { setPaused(true); stopAudition(); },
    onEnded: () => { setPaused(true); stopAudition(); },
    onError: () => { setError('当前播放器无法解码此文件。'); setUnplayable(true); },
  };
  const fullScreenLabel = expanded ? '退出全窗口' : fullScreen ? '退出全屏' : desktop || !document.fullscreenEnabled ? '全窗口' : '全屏';

  return <section className="time-media-preview" data-video={video} data-expanded={expanded || undefined} ref={section} aria-label={video ? uiText("视频预览") : uiText("音频预览")}>
    <div className="media-stage">
      {(annotationActions || desktopPresentation) && <div className="model-viewport-actions"><AnnotationButton actions={annotationActions}
        showUnavailable={desktopPresentation} disabled={!ready} capture={() => {
        const media = element.current!;
        media.pause();
        let canvas: HTMLCanvasElement;
        if (media instanceof HTMLVideoElement) {
          if (media.seeking || media.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !media.videoWidth) throw new Error('请等待当前视频帧加载完成。');
          canvas = viewCanvas(media.videoWidth, media.videoHeight);
          canvas.getContext('2d')!.drawImage(media, 0, 0, canvas.width, canvas.height);
        } else {
          canvas = viewCanvas(900, 400);
          const ctx = canvas.getContext('2d')!;
          ctx.fillStyle = '#25282d';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.font = '24px "Segoe UI", sans-serif';
          ctx.fillStyle = '#e6ebf2';
          ctx.fillText(version.filename, 36, 67, 828);
          ctx.font = '18px "Segoe UI", sans-serif';
          ctx.fillText(mediaTime(media.currentTime) + ' / ' + mediaTime(duration), 36, 345);
          const x = 36, width = 828, middle = 205;
          ctx.fillStyle = '#687894';
          ctx.fillRect(x, middle, width, 1);
          const step = width / peaks.length;
          for (const [index, peak] of peaks.entries()) {
            ctx.fillStyle = index / peaks.length < complete ? '#91b5ee' : '#687894';
            ctx.fillRect(x + index * step, middle - 80 * peak, Math.max(1, step * .55), peak * 160);
          }
          ctx.fillStyle = '#e6ebf2';
          ctx.fillRect(x + complete * width, middle - 97, 1, 194);
        }
        return frozen(canvas, version.filename + ' · V' + version.ordinal + ' · ' + uiText('{0} 秒', media.currentTime.toFixed(3)));
      }} /></div>}
      {video ? <video {...mediaProps} poster={version.thumbnailUrl} playsInline aria-label={version.filename} />
        : <div className="audio-stage">
          <span className="audio-stage-icon"><Icon name="music" /></span>
          <strong className="truncate" title={version.filename}>{version.filename}</strong>
          <small>{mimeNames[version.mime]}</small>
          <AudioWaveform peaks={peaks} complete={complete} />
          <audio {...mediaProps} />
        </div>}
    </div>
    <div className="media-transport">
      {error && <p className="media-playback-error error" role="alert">{uiText(error)} {unplayable && <a href={version.fileUrl + (version.fileUrl.includes('?') ? '&' : '?') + 'download=1'}>{uiText("下载原文件")}</a>}</p>}
      {trimOpen ? <section className="media-trim-controls" aria-label={uiText("快速剪辑")}>
        <div className="media-trim-times">
          <span>{mediaTime(elapsed)}</span><span>{mediaTime(duration)}</span>
        </div>
        <MediaTrimTimeline version={version} video={video} duration={duration} elapsed={elapsed} start={rangeStart} end={rangeEnd}
          disabled={!ready || trimming} select={selectClip} seek={seek}>
          {!video && <AudioWaveform peaks={peaks} complete={complete} />}
        </MediaTrimTimeline>
        <div className="media-trim-toolbar">
          <div className="media-trim-boundaries">
            <div className="media-trim-boundary">
              <label>{uiText("入点")}<input type="number" aria-label={uiText("入点（秒）")} title={uiText("入点（秒）")} min="0" max={duration} step=".001"
                value={startInput} disabled={!ready || trimming} onChange={event => changeBoundary('start', event.currentTarget.value)} /></label>
              <button type="button" className="media-button" disabled={!ready || trimming} aria-label={uiText("设为入点")} title={uiText("将播放位置设为入点")}
                onClick={() => changeBoundary('start', elapsed.toFixed(3))}><Icon name="locate" /></button>
            </div>
            <div className="media-trim-boundary">
              <label>{uiText("出点")}<input type="number" aria-label={uiText("出点（秒）")} title={uiText("出点（秒）")} min="0" max={duration} step=".001"
                value={endInput ?? (ready ? duration.toFixed(3) : '')} disabled={!ready || trimming}
                onChange={event => changeBoundary('end', event.currentTarget.value)} /></label>
              <button type="button" className="media-button" disabled={!ready || trimming} aria-label={uiText("设为出点")} title={uiText("将播放位置设为出点")}
                onClick={() => changeBoundary('end', elapsed.toFixed(3))}><Icon name="locate" /></button>
            </div>
            <button type="button" className="media-button" disabled={!ready || trimming} aria-label={uiText("重置")} title={uiText("重置选区")}
              onClick={() => resetClip()}><Icon name="refresh" /></button>
            {validClip && <small className="media-trim-length">{uiText("片段") + " "}{(clipEnd - clipStart).toFixed(3)}{" " + uiText("秒")}</small>}
          </div>
          <div className="media-trim-actions">
            <button type="button" disabled={!validClip || trimming} onClick={() => audition ? element.current?.pause() : playClip(rangeStart)}>
              <Icon name={audition ? 'pause' : 'play'} />{audition ? uiText("停止片段预览") : uiText("预览片段")}
            </button>
            <button type="button" className="plain" disabled={trimming} onClick={() => resetClip(true)}>{uiText("取消")}</button>
            <button type="button" className="primary" disabled={!saveTrim || !shorter || trimming}
              title={!saveTrim ? uiText('当前工程处于只读状态。') : undefined} onClick={saveTrim ? () => void persistTrim() : undefined}>
              {trimming ? uiText("正在剪辑…") : versioned ? uiText("保存为新版本") : uiText("保存文件")}
            </button>
          </div>
        </div>
        {ready && !validClip && <small role="status">{uiText("请选择原片范围内至少") + " "}{minimumClipSeconds}{" " + uiText("秒的片段。")}</small>}
        {trimError && <p role="alert" className="error">{trimError}</p>}
      </section> : <PlaybackTimeline elapsed={elapsed} duration={duration} ready={ready} seek={seek} />}
      <div className="media-playback-actions">
        <div className="media-playback-volume">
          <button type="button" className="media-button" aria-label={uiText("静音")} title={silent ? uiText("取消静音") : uiText("静音")} aria-pressed={silent}
            onClick={() => volume === 0 ? changeVolume(1) : setMuted(value => !value)}><Icon name={silent ? 'volumeOff' : 'volume'} /></button>
          <input className="media-slider media-volume" type="range" min="0" max="1" step=".01" aria-label={uiText("音量")}
            aria-valuetext={`${Math.round(volume * 100)}%${silent ? ' · 静音' : ''}`} value={volume} data-muted={silent || undefined}
            style={{ '--media-fill': `${volume * 100}%` } as CSSProperties} onChange={event => changeVolume(event.currentTarget.valueAsNumber)} />
        </div>
        <PlaybackButtons paused={paused} seekable={ready} unplayable={unplayable} toggle={togglePlayback}
          seekBy={seconds => seek((element.current?.currentTime ?? elapsed) + seconds)} />
        <div className="media-playback-tools">
          <button type="button" className="media-button" aria-label={uiText("循环")} title={repeat ? uiText("关闭循环") : uiText("循环")}
            aria-pressed={repeat} onClick={() => setRepeat(value => !value)}><Icon name="repeat" /></button>
          <div className="media-rate" title={uiText("播放速度")}>
            <select aria-label={uiText("播放速度")} value={rate} onChange={event => {
              const value = +event.currentTarget.value;
              if (element.current) element.current.playbackRate = value;
              setRate(value);
            }}>{[0.5, 0.75, 1, 1.25, 1.5, 2].map(speed => <option value={speed} key={speed}>{speed}×</option>)}</select>
            <Icon name="down" />
          </div>
          {(saveTrim || desktopPresentation) && <button type="button" className="media-button" aria-label={uiText("快速剪辑")} title={trimOpen ? uiText("关闭快速剪辑") : uiText("快速剪辑")}
            aria-pressed={trimOpen} disabled={unplayable || trimming} onClick={() => {
              if (trimOpen) resetClip(true);
              else { element.current?.pause(); setTrimOpen(true); }
            }}><Icon name="scissors" /></button>}
          {video && (saveVideo || desktopPresentation) && !unplayable && <ToolPopover label="" title={uiText('小工具')} icon="wrench" menuWidth={164} placement="above">{close => <>
            {(Object.keys(videoToolLabels) as VideoTool[]).map(tool => <button type="button" key={tool} disabled={trimming} onClick={() => {
              element.current?.pause(); close(); setVideoTool(tool);
            }}><Icon name={tool === 'video-chroma-key' ? 'scissors' : 'grid'} />{uiText(videoToolLabels[tool])}</button>)}
          </>}</ToolPopover>}
          {video && <button type="button" className="media-button" aria-label={fullScreenLabel} title={fullScreenLabel} onClick={() => void toggleFullScreen()}>
            <Icon name={expanded || fullScreen ? 'exitFullscreen' : 'fullscreen'} />
          </button>}
        </div>
      </div>
    </div>
    {videoTool && (saveVideo || desktopPresentation) && <Suspense fallback={<p role="status" className="empty-note">{uiText('正在打开视频处理工具…')}</p>}>
      <VideoToolDialog key={videoTool} tool={videoTool} source={{ url: version.fileUrl, name: version.filename, poster: version.thumbnailUrl }}
        close={() => setVideoTool(undefined)} desktopPresentation={desktopPresentation} save={saveVideo ? async (files, signal) => {
          const items = files.map(({ file }) => {
            const operation = toolOperations.current.get(file) ?? operationId();
            toolOperations.current.set(file, operation);
            return { file, operation };
          });
          await saveVideo(videoTool, items, signal);
        } : undefined} />
    </Suspense>}
  </section>;
}

function HtmlAssetPreview({ version, annotationActions, desktopPresentation }: {
  version: Version; annotationActions?: AnnotationActions; desktopPresentation?: boolean;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  return <section className="html-browser">
    <AnnotationButton actions={annotationActions} showUnavailable={desktopPresentation} importSource={version.filename} capture={() => captureHtmlFrame(frame.current!, version.filename + ' · V' + version.ordinal)} />
    <iframe ref={frame} title={version.filename} src={version.fileUrl.replace(/\/file$/, '/html-preview')} sandbox="allow-scripts" referrerPolicy="no-referrer" />
  </section>;
}

export function MediaPreview({ version, versioned = true, theme, comparing, versions, inspector, toolsVisible, showTools, onCompare, onExit, saveMarkdown, markdownDrafts, onMarkdownSelection,
  saveTrim, saveVideo, saveModel, onModelPictures, annotationActions, desktopPresentation }: PreviewInspector & {
  version: Version; versioned?: boolean; theme: Theme; comparing: Version | null; versions: Version[]; desktopPresentation?: boolean;
  onCompare(version: Version): void; onExit(): void; saveMarkdown?(source: string): Promise<void>;
  markdownDrafts: Map<string, string>;
  onMarkdownSelection?(excerpt?: MarkdownExcerpt): void;
  saveTrim?: SaveTrim;
  saveVideo?: SaveVideo;
  annotationActions?: AnnotationActions;
  onModelPictures?(version: Version, views: string[]): void;
  saveModel?(data: Blob, filename: string): Promise<void>;
}) {
  const kind = mediaKind(version.mime);
  const controls = { inspector, toolsVisible, showTools, versioned };
  if (version.mime === 'application/x-blender') return <section className="host-empty">
    <strong>{version.filename}</strong><p>{uiText("可编辑的 Blender 场景。打开同名 GLB 可查看模型和添加画面批注。")}</p>
    <a className="button" href={version.fileUrl} download={version.filename}>{uiText("下载 .blend 源文件")}</a>
  </section>;
  if (kind === 'model') return <Suspense fallback={<p className="empty-note" role="status">{uiText("正在加载 3D 查看器…")}</p>}>
    <ModelPreview {...controls} version={version} theme={theme} comparing={versioned ? comparing : null} versions={versions} onCompare={onCompare} onExit={onExit} save={saveModel} onPictures={onModelPictures}
      annotationActions={annotationActions} desktopPresentation={desktopPresentation} />
  </Suspense>;
  if (kind === 'html') return <HtmlAssetPreview version={version} annotationActions={annotationActions} desktopPresentation={desktopPresentation} />;
  if (kind === 'markdown') return <Suspense fallback={<p className="empty-note" role="status">{uiText("正在加载 Markdown…")}</p>}>
    <MarkdownPreview {...controls} key={version.id} version={version} save={saveMarkdown} drafts={markdownDrafts} onSelection={onMarkdownSelection}
      desktopPresentation={desktopPresentation} />
  </Suspense>;
  return <TimedMediaPreview key={version.id} version={version} versioned={versioned} video={kind === 'video'} saveTrim={saveTrim} saveVideo={saveVideo}
    annotationActions={annotationActions} desktopPresentation={desktopPresentation} />;
}
