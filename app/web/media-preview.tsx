import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import type { MarkdownExcerpt, Version } from '../shared/contracts.ts';
import { hasMinimumClipDuration, mediaKind, mimeNames } from '../shared/media.ts';
import { describeError, operationId } from './api.ts';
import { desktop } from './desktop.ts';
import type { Theme } from './desktop.ts';
import { MediaThumbnail } from './media-thumbnail.tsx';
import { Icon } from './workspace-chrome.tsx';
import './media-preview.css';

const ModelPreview = lazy(() => import('./model-preview.tsx'));
const MarkdownPreview = lazy(() => import('./markdown-preview.tsx'));

function mediaTime(seconds: number) {
  const time = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(time / 60);
  return (minutes >= 60 ? `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}` : minutes)
    + ':' + String(time % 60).padStart(2, '0');
}

const waveformBars = 128;

export function InlineMediaPreview({ version, title, open }: { version: Version; title: string; open(): void }) {
  const element = useRef<HTMLMediaElement | null>(null);
  const [paused, setPaused] = useState(true);
  const [elapsed, setElapsed] = useState(0);
  const [duration, setDuration] = useState(0);
  const [started, setStarted] = useState(false);
  const [unplayable, setUnplayable] = useState(false);
  const [error, setError] = useState('');
  const video = mediaKind(version.mime) === 'video';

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

  function seekBy(seconds: number) {
    const media = element.current;
    if (!media || !duration || unplayable) return;
    media.currentTime = Math.min(duration, Math.max(0, media.currentTime + seconds));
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

  return <section className="detail-media" aria-label={video ? '详情视频预览' : '详情音频预览'}>
    <button className="detail-preview detail-media-cover" type="button" aria-label="打开素材预览" onClick={open}>
      {video && <video {...mediaProps} playsInline hidden={!started || unplayable} />}
      {(!video || !started || unplayable) && <MediaThumbnail version={version} alt={title} />}
    </button>
    {!video && <audio {...mediaProps} hidden />}
    <div className="detail-media-transport">
      <div className="detail-media-actions">
        <button type="button" className="plain-icon" aria-label="后退 5 秒" title="后退 5 秒" disabled={!duration || unplayable} onClick={() => seekBy(-5)}>
          <Icon name="arrow" className="back-arrow" />
        </button>
        <button type="button" className="plain-icon detail-media-play" aria-label={paused ? '播放' : '暂停'} title={paused ? '播放' : '暂停'}
          disabled={unplayable} onClick={togglePlayback}><Icon name={paused ? 'play' : 'pause'} /></button>
        <button type="button" className="plain-icon" aria-label="前进 5 秒" title="前进 5 秒" disabled={!duration || unplayable} onClick={() => seekBy(5)}>
          <Icon name="arrow" />
        </button>
      </div>
      <small>{mediaTime(elapsed)} / {mediaTime(duration)}</small>
    </div>
    {error && <small className="muted" role="status">{error}</small>}
  </section>;
}

function AudioWaveform({ version, complete, duration }: { version: Version; complete: number; duration: number }) {
  const [peaks, setPeaks] = useState<number[]>([]);
  useEffect(() => {
    // Avoid a second full-file request for large audio. Seeking still uses the playback stream.
    if (duration <= 0 || duration > 15 * 60 || version.bytes > 8 * 1024 ** 2) return;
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
  }, [version.bytes, version.fileUrl, duration]);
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

function TimedMediaPreview({ version, versioned, video, inspector, toolsVisible, showTools, saveTrim }: PreviewInspector & {
  version: Version; versioned: boolean; video: boolean; saveTrim?: SaveTrim;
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
  const [startInput, setStartInput] = useState('0');
  const [endInput, setEndInput] = useState<string | null>(null);
  const [audition, setAudition] = useState(false);
  const [trimming, setTrimming] = useState(false);
  const [trimError, setTrimError] = useState('');
  const clipFrame = useRef<number | undefined>(undefined);
  const trimRequest = useRef<{ start: number; end: number; id: string } | undefined>(undefined);
  const ready = duration > 0 && !unplayable;
  const complete = ready ? Math.min(1, elapsed / duration) : 0;
  const clipStart = startInput === '' ? NaN : Number(startInput);
  const clipEnd = endInput === null ? duration : endInput === '' ? NaN : Number(endInput);
  const validClip = ready && clipStart >= 0 && clipEnd <= duration + .001 && hasMinimumClipDuration(clipStart, Math.min(clipEnd, duration));
  const shorter = validClip && (clipStart > .001 || clipEnd < duration - .001);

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
    if (clipFrame.current !== undefined) cancelAnimationFrame(clipFrame.current);
  }, []);

  function stopAudition() {
    if (clipFrame.current !== undefined) cancelAnimationFrame(clipFrame.current);
    clipFrame.current = undefined;
    setAudition(false);
  }

  function previewClip() {
    const media = element.current;
    if (!media || !validClip) return;
    if (audition) { media.pause(); stopAudition(); return; }
    setTrimError('');
    media.loop = false;
    seek(clipStart);
    setAudition(true);
    function watch() {
      if (!media || media.paused || media.ended) { stopAudition(); return; }
      if (media.currentTime >= clipEnd - .008) {
        media.pause();
        seek(clipEnd);
        stopAudition();
      } else clipFrame.current = requestAnimationFrame(watch);
    }
    void media.play().then(() => { clipFrame.current = requestAnimationFrame(watch); }).catch(() => {
      stopAudition(); setTrimError('无法试播所选片段。');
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
    try { await saveTrim(start, end, trimRequest.current.id); }
    catch (cause) { setTrimError(describeError(cause)); }
    finally { setTrimming(false); }
  }

  function togglePlayback() {
    const media = element.current;
    if (!media || unplayable) return;
    setError('');
    if (media.paused) void media.play().catch(cause => {
      if (cause?.name !== 'AbortError') setError('无法开始播放，请重试。');
    });
    else media.pause();
  }
  function seek(next: number) {
    const media = element.current;
    if (!media || !ready) return;
    media.currentTime = Math.min(duration, Math.max(0, next));
    setElapsed(media.currentTime);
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
    src: version.fileUrl, preload: 'metadata' as const, muted, loop: repeat && !audition,
    onDurationChange: () => {
      const value = element.current?.duration ?? 0;
      setDuration(Number.isFinite(value) ? value : 0);
    },
    onTimeUpdate: () => setElapsed(element.current?.currentTime ?? 0),
    onPlay: () => setPaused(false), onPause: () => { setPaused(true); stopAudition(); },
    onEnded: () => { setPaused(true); stopAudition(); },
    onError: () => { setError('当前播放器无法解码此文件。'); setUnplayable(true); },
  };

  return <section className="time-media-preview" data-video={video} data-expanded={expanded || undefined} ref={section} aria-label={video ? '视频预览' : '音频预览'}>
    <div className="media-stage">
      {video ? <video {...mediaProps} poster={version.thumbnailUrl} playsInline aria-label={version.filename} />
        : <div className="audio-stage">
          <span className="audio-stage-icon"><Icon name="music" /></span>
          <strong className="truncate" title={version.filename}>{version.filename}</strong>
          <small>{mimeNames[version.mime]}</small>
          <AudioWaveform version={version} complete={complete} duration={duration} />
          <audio {...mediaProps} />
        </div>}
    </div>
    <div className="media-transport">
      <div className="media-timeline">
        <input type="range" min="0" max={duration || 1} step=".01" value={elapsed} disabled={!ready} aria-label="播放进度"
          data-trimming={toolsVisible && validClip || undefined}
          aria-valuetext={`${mediaTime(elapsed)} / ${mediaTime(duration)}`}
          style={{
            '--media-progress': `${complete * 100}%`, '--clip-start': `${validClip ? clipStart / duration * 100 : 0}%`,
            '--clip-end': `${validClip ? Math.min(100, clipEnd / duration * 100) : 100}%`,
          } as CSSProperties} onChange={event => seek(+event.target.value)} />
        <span>{mediaTime(elapsed)} / {mediaTime(duration)}</span>
      </div>
      <div className="media-playback-actions">
        <div className="media-playback-main" role="group" aria-label="播放控制">
          <button className="plain-icon" aria-label="后退 5 秒" title="后退 5 秒" disabled={!ready} onClick={() => seek(elapsed - 5)}>
            <Icon name="arrow" className="back-arrow" />
          </button>
          <button className="primary media-play" aria-label={paused ? '播放' : '暂停'} disabled={unplayable} onClick={togglePlayback}>
            <Icon name={paused ? 'play' : 'pause'} />
          </button>
          <button className="plain-icon" aria-label="前进 5 秒" title="前进 5 秒" disabled={!ready} onClick={() => seek(elapsed + 5)}>
            <Icon name="arrow" />
          </button>
        </div>
        <div className="media-playback-options">
          <button className="plain" aria-pressed={muted} onClick={() => setMuted(value => !value)}>静音</button>
          <input className="media-volume" type="range" min="0" max="1" step=".01" aria-label="音量" value={volume} onChange={event => {
            const value = +event.target.value;
            if (element.current) element.current.volume = value;
            setVolume(value);
            if (value > 0) setMuted(false);
          }} />
          <button className="plain" aria-pressed={repeat} onClick={() => setRepeat(value => !value)}>循环</button>
          <select aria-label="播放速度" value={rate} onChange={event => {
            const value = +event.target.value;
            if (element.current) element.current.playbackRate = value;
            setRate(value);
          }}>{[0.5, 0.75, 1, 1.25, 1.5, 2].map(speed => <option value={speed} key={speed}>{speed}×</option>)}</select>
          {saveTrim && !toolsVisible && <button className="plain" onClick={() => {
            if (document.fullscreenElement === section.current) void document.exitFullscreen().catch(() => {});
            setExpanded(false);
            showTools();
          }}>快速剪辑</button>}
          {video && <button className="plain" onClick={() => void toggleFullScreen()}>
            {expanded ? '退出全窗口' : fullScreen ? '退出全屏' : desktop || !document.fullscreenEnabled ? '全窗口' : '全屏'}
          </button>}
        </div>
      </div>
    </div>
    {error && <p className="media-playback-error error" role="alert">{error} {unplayable && <a href={version.fileUrl + '?download=1'}>下载原文件</a>}</p>}
    {saveTrim && inspector && createPortal(<section className="media-trim-controls" aria-label="快速剪辑">
      <header><strong>快速剪辑</strong><small>{ready ? '原片 ' + duration.toFixed(3) + ' 秒' : '正在读取播放时长…'}</small></header>
      <div className="media-trim-boundary">
        <label className="field">入点（秒）<input type="number" aria-label="入点（秒）" min="0" max={duration} step=".001"
          value={startInput} disabled={!ready || trimming} onChange={event => setStartInput(event.target.value)} /></label>
        <button className="outline-control" disabled={!ready || trimming} onClick={() => setStartInput(elapsed.toFixed(3))}>设为入点</button>
      </div>
      <div className="media-trim-boundary">
        <label className="field">出点（秒）<input type="number" aria-label="出点（秒）" min="0" max={duration} step=".001"
          value={endInput ?? (duration ? duration.toFixed(3) : '')} disabled={!ready || trimming} onChange={event => setEndInput(event.target.value)} /></label>
        <button className="outline-control" disabled={!ready || trimming} onClick={() => setEndInput(elapsed.toFixed(3))}>设为出点</button>
      </div>
      <p className="muted">{validClip ? '片段时长 ' + (clipEnd - clipStart).toFixed(3) + ' 秒' : ready ? '请选择原片范围内至少 0.05 秒的片段。' : ''}</p>
      <div className="media-trim-actions">
        <button className="outline-control" disabled={!validClip || trimming} onClick={previewClip}>{audition ? '停止片段预览' : '预览片段'}</button>
        <button className="plain" disabled={!ready || trimming} onClick={() => { setStartInput('0'); setEndInput(null); setTrimError(''); }}>重置</button>
      </div>
      <button className="primary" disabled={!shorter || trimming} onClick={() => void persistTrim()}>{trimming ? '正在剪辑…' : versioned ? '保存为新版本' : '保存文件'}</button>
      {trimError && <p role="alert" className="error">{trimError}</p>}
    </section>, inspector)}
  </section>;
}

export function MediaPreview({ version, versioned = true, theme, comparing, versions, inspector, toolsVisible, showTools, onCompare, onExit, saveMarkdown, markdownDrafts, onMarkdownSelection,
  saveTrim, saveModel, onModelPictures }: PreviewInspector & {
  version: Version; versioned?: boolean; theme: Theme; comparing: Version | null; versions: Version[];
  onCompare(version: Version): void; onExit(): void; saveMarkdown?(source: string): Promise<void>;
  markdownDrafts: Map<string, string>;
  onMarkdownSelection?(excerpt?: MarkdownExcerpt): void;
  saveTrim?: SaveTrim;
  onModelPictures?(version: Version, views: string[]): void;
  saveModel?(data: Blob, filename: string): Promise<void>;
}) {
  const kind = mediaKind(version.mime);
  const controls = { inspector, toolsVisible, showTools, versioned };
  if (kind === 'model') return <Suspense fallback={<p className="empty-note" role="status">正在加载 3D 查看器…</p>}>
    <ModelPreview {...controls} version={version} theme={theme} comparing={versioned ? comparing : null} versions={versions} onCompare={onCompare} onExit={onExit} save={saveModel} onPictures={onModelPictures} />
  </Suspense>;
  if (kind === 'html') return <section className="html-browser"><iframe title={version.filename} src={version.fileUrl.replace(/\/file$/, '/html-preview')}
    sandbox="allow-scripts" referrerPolicy="no-referrer" /></section>;
  if (kind === 'markdown') return <Suspense fallback={<p className="empty-note" role="status">正在加载 Markdown…</p>}>
    <MarkdownPreview {...controls} key={version.id} version={version} save={saveMarkdown} drafts={markdownDrafts} onSelection={onMarkdownSelection} />
  </Suspense>;
  return <TimedMediaPreview {...controls} key={version.id} version={version} video={kind === 'video'} saveTrim={saveTrim} />;
}
