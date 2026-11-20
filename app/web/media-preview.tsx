import { lazy, Suspense, useDeferredValue, useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { Version } from '../shared/contracts.ts';
import { maxMarkdownBytes, mediaKind, mimeNames } from '../shared/media.ts';
import { describeError } from './api.ts';
import { desktop } from './desktop.ts';
import { Icon } from './workspace-chrome.tsx';
import './media-preview.css';

const ModelPreview = lazy(() => import('./model-preview.tsx'));
const MarkdownContent = lazy(async () => {
  const [{ default: Markdown }, { default: remarkGfm }] = await Promise.all([import('react-markdown'), import('remark-gfm')]);
  return { default: ({ source }: { source: string }) => <Markdown skipHtml remarkPlugins={[remarkGfm]}>{source}</Markdown> };
});

type SaveMarkdown = (source: string) => Promise<void>;

function MarkdownPreview({ version, save }: { version: Version; save?: SaveMarkdown }) {
  const [source, setSource] = useState<string>();
  const [draft, setDraft] = useState('');
  const [mode, setMode] = useState<'preview' | 'edit' | 'split'>('preview');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const dirty = source !== undefined && draft !== source;
  const rendered = useDeferredValue(draft);

  useEffect(() => {
    const request = new AbortController();
    void fetch(version.fileUrl, { signal: request.signal }).then(async response => {
      if (!response.ok) throw new Error('无法加载 Markdown。');
      const text = await response.text();
      setSource(text);
      setDraft(text);
    }).catch(cause => { if (!request.signal.aborted) setError(describeError(cause)); });
    return () => request.abort();
  }, [version.fileUrl]);

  async function persist() {
    if (!save || saving || !dirty) return;
    if (new Blob([draft]).size > maxMarkdownBytes) { setError('Markdown 文件上限为 2 MiB。'); return; }
    setError(''); setSaving(true);
    try { await save(draft); }
    catch (cause) { setError(describeError(cause)); }
    finally { setSaving(false); }
  }

  return <section className="markdown-preview" aria-label="Markdown 预览">
    {save && source !== undefined && <div className="preview-tools">
      <div className="media-segments" role="group" aria-label="Markdown 显示模式">
        <button className="plain" aria-pressed={mode === 'preview'} onClick={() => setMode('preview')}>预览</button>
        <button className="plain" aria-pressed={mode === 'edit'} onClick={() => setMode('edit')}>编辑</button>
        <button className="plain" aria-pressed={mode === 'split'} onClick={() => setMode('split')}>分屏</button>
      </div>
      {dirty && <div className="markdown-actions edge">
        <small>有未保存的修改</small>
        <button className="primary" disabled={saving} onClick={() => void persist()}>{saving ? '正在保存…' : '保存为新版本'}</button>
      </div>}
    </div>}
    {error && <p className="empty-note error" role="alert">{error}</p>}
    {source === undefined ? !error && <p className="empty-note" role="status">正在读取 Markdown…</p> :
      <div className="markdown-panes" data-mode={mode}>
        {mode !== 'preview' && <textarea className="markdown-editor" aria-label="Markdown 源文" spellCheck={false}
          disabled={saving} value={draft} onChange={event => setDraft(event.target.value)} />}
        {mode !== 'edit' && <article className="markdown-content" aria-label="渲染结果">
          <div><Suspense fallback={<p role="status">正在加载 Markdown 预览…</p>}><MarkdownContent source={rendered} /></Suspense></div>
        </article>}
      </div>}
  </section>;
}

function mediaTime(seconds: number) {
  const time = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(time / 60);
  return (minutes >= 60 ? `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}` : minutes)
    + ':' + String(time % 60).padStart(2, '0');
}

const waveformBars = 128;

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

function TimedMediaPreview({ version, video }: { version: Version; video: boolean }) {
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
  const ready = duration > 0 && !unplayable;
  const complete = ready ? Math.min(1, elapsed / duration) : 0;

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
    src: version.fileUrl, preload: 'metadata' as const, muted, loop: repeat,
    onDurationChange: () => {
      const value = element.current?.duration ?? 0;
      setDuration(Number.isFinite(value) ? value : 0);
    },
    onTimeUpdate: () => setElapsed(element.current?.currentTime ?? 0),
    onPlay: () => setPaused(false), onPause: () => setPaused(true), onEnded: () => setPaused(true),
    onError: () => { setError('当前播放器无法解码此文件。'); setUnplayable(true); },
  };

  return <section className="time-media-preview" data-video={video} data-expanded={expanded || undefined} ref={section} aria-label={video ? '视频预览' : '音频预览'}>
    <div className="media-stage">
      {video ? <video {...mediaProps} playsInline aria-label={version.filename} />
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
          aria-valuetext={`${mediaTime(elapsed)} / ${mediaTime(duration)}`}
          style={{ '--media-progress': `${complete * 100}%` } as CSSProperties} onChange={event => seek(+event.target.value)} />
        <span>{mediaTime(elapsed)} / {mediaTime(duration)}</span>
      </div>
      <div className="media-playback-actions">
        <button className="plain-icon" aria-label="后退 5 秒" title="后退 5 秒" disabled={!ready} onClick={() => seek(elapsed - 5)}>
          <Icon name="arrow" className="back-arrow" />
        </button>
        <button className="primary media-play" aria-label={paused ? '播放' : '暂停'} disabled={unplayable} onClick={togglePlayback}>
          <Icon name={paused ? 'play' : 'pause'} />
        </button>
        <button className="plain-icon" aria-label="前进 5 秒" title="前进 5 秒" disabled={!ready} onClick={() => seek(elapsed + 5)}>
          <Icon name="arrow" />
        </button>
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
          {video && <button className="plain" onClick={() => void toggleFullScreen()}>
            {expanded ? '退出全窗口' : fullScreen ? '退出全屏' : desktop || !document.fullscreenEnabled ? '全窗口' : '全屏'}
          </button>}
        </div>
      </div>
    </div>
    {error && <p className="media-playback-error error" role="alert">{error} {unplayable && <a href={version.fileUrl + '?download=1'}>下载原文件</a>}</p>}
  </section>;
}

export function MediaPreview({ version, comparing, versions, onCompare, onExit, saveMarkdown, saveModel, onModelPictures }: {
  version: Version; comparing: Version | null; versions: Version[];
  onCompare(version: Version): void; onExit(): void; saveMarkdown?: SaveMarkdown;
  onModelPictures?(version: Version, views: string[]): void;
  saveModel?(data: Blob, filename: string): Promise<void>;
}) {
  const kind = mediaKind(version.mime);
  if (kind === 'model') return <Suspense fallback={<p className="empty-note" role="status">正在加载 3D 查看器…</p>}>
    <ModelPreview version={version} comparing={comparing} versions={versions} onCompare={onCompare} onExit={onExit} save={saveModel} onPictures={onModelPictures} />
  </Suspense>;
  if (kind === 'markdown') return <MarkdownPreview key={version.id} version={version} save={saveMarkdown} />;
  return <TimedMediaPreview key={version.id} version={version} video={kind === 'video'} />;
}
