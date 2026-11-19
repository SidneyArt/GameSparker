import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { Version } from '../shared/contracts.ts';
import { api, describeError } from './api.ts';
import { Icon } from './workspace-chrome.tsx';

export function sequenceFrameCounts({ width, height }: Version) {
  if (width < 2 * height) return [];
  return Array.from({ length: Math.min(width, 64) - 1 }, (_, index) => index + 2).filter(count => width % count === 0);
}

export function SequencePreview({ version, counts, backdrop, close }: {
  version: Version;
  counts: number[];
  backdrop: string;
  close(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const ratio = version.width / version.height;
  const [frames, setFrames] = useState(() => counts.reduce((best, count) =>
    Math.abs(count - ratio) < Math.abs(best - ratio) ? count : best));
  const [fps, setFps] = useState(8);
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [image, setImage] = useState<'loading' | 'ready' | 'failed'>('loading');
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    if (!playing || image !== 'ready') return;
    const timer = window.setInterval(() => setFrame(current => (current + 1) % frames), 1000 / fps);
    return () => window.clearInterval(timer);
  }, [playing, image, frames, fps]);

  return <dialog className="sequence-dialog" ref={dialog} aria-label="序列帧预览" onClose={close} onClick={event => {
    if (event.target === event.currentTarget) event.currentTarget.close();
  }}>
    <header>
      <strong>序列帧预览</strong>
      <button className="plain-icon" type="button" aria-label="关闭序列帧预览" onClick={() => dialog.current?.close()}><Icon name="close" /></button>
    </header>
    <div className={`preview-canvas sequence-stage ${backdrop}`}>
      {image === 'failed' ? <p className="error" role="alert">无法加载序列帧图片。</p> :
        <div className="sequence-frame" style={{
          '--frame-aspect': ratio / frames, '--frame-count': frames, '--frame-index': frame,
        } as CSSProperties}>
          <img src={version.fileUrl} alt={version.filename} draggable={false}
            onLoad={() => setImage('ready')} onError={() => setImage('failed')} />
        </div>}
    </div>
    <div className="sequence-controls">
      <button className="outline-control" type="button" disabled={image === 'failed'} onClick={() => setPlaying(!playing)}>
        <Icon name={playing ? 'pause' : 'play'} />{playing ? '暂停' : '播放'}
      </button>
      <label>帧数<select aria-label="帧数" value={frames} onChange={event => { setFrame(0); setFrames(+event.target.value); }}>
        {counts.map(count => <option key={count} value={count}>{count}</option>)}
      </select></label>
      <label>帧率<select aria-label="帧率" value={fps} onChange={event => setFps(+event.target.value)}>
        {[4, 6, 8, 10, 12, 16, 24, 30].map(value => <option key={value} value={value}>{value} FPS</option>)}
      </select></label>
      <input aria-label="当前帧" type="range" min="1" max={frames} value={frame + 1} disabled={image === 'failed'}
        onChange={event => { setPlaying(false); setFrame(+event.target.value - 1); }} />
      <span className="sequence-position">{frame + 1} / {frames}</span>
    </div>
  </dialog>;
}

export function AsepritePreview({ version, backdrop, close }: { version: Version; backdrop: string; close(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [durations, setDurations] = useState<number[]>([]);
  const [frame, setFrame] = useState(0);
  const [loaded, setLoaded] = useState(-1);
  const [playing, setPlaying] = useState(!matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [error, setError] = useState('');
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    const request = new AbortController();
    void api<number[]>(version.fileUrl.slice(4).replace(/\/file$/, '/sprite-info'), { signal: request.signal })
      .then(setDurations).catch(cause => { if (!request.signal.aborted) setError(describeError(cause)); });
    return () => request.abort();
  }, [version.fileUrl]);
  useEffect(() => {
    if (!playing || loaded !== frame || durations.length < 2 || error) return;
    const timer = setTimeout(() => setFrame((frame + 1) % durations.length), Math.max(16, durations[frame]));
    return () => clearTimeout(timer);
  }, [playing, loaded, frame, durations, error]);
  return <dialog className="sequence-dialog" ref={dialog} aria-label="Aseprite 序列帧预览" onClose={close}>
    <header><strong>Aseprite 序列帧</strong>
      <button className="plain-icon" type="button" aria-label="关闭序列帧预览" onClick={() => dialog.current?.close()}><Icon name="close" /></button>
    </header>
    <div className={`preview-canvas sequence-stage ${backdrop}`}>
      {error ? <p className="error" role="alert">{error}</p> : <div className="sequence-frame" style={{
        '--frame-aspect': version.width / version.height, '--frame-count': 1, '--frame-index': 0,
      } as CSSProperties}><img src={version.fileUrl.replace(/\/file$/, '/sprite-frames/' + frame)} alt={version.filename} draggable={false}
        onLoad={() => setLoaded(frame)} onError={() => setError('无法读取 Aseprite 帧。')} /></div>}
    </div>
    <div className="sequence-controls">
      <button className="outline-control" type="button" disabled={durations.length < 2 || Boolean(error)} onClick={() => setPlaying(!playing)}>
        <Icon name={playing ? 'pause' : 'play'} />{playing ? '暂停' : '播放'}
      </button>
      <input aria-label="当前帧" type="range" min="1" max={Math.max(1, durations.length)} value={frame + 1}
        disabled={durations.length < 2 || Boolean(error)} onChange={event => { setPlaying(false); setFrame(+event.target.value - 1); }} />
      <span className="sequence-position">{frame + 1} / {durations.length || '…'}</span>
    </div>
  </dialog>;
}
