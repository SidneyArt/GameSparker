import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { Version } from '../shared/contracts.ts';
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
