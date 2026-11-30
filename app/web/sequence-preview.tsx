import { uiText } from './language.ts';
import { PaneDialog } from './pane-dialog.tsx';
import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { Version } from '../shared/contracts.ts';
import { api, describeError } from './api.ts';
import { ImageBackgroundSelect, type ImageBackground } from './image-background.tsx';
import { AnnotationButton, captureWholeImage, type AnnotationActions } from './visual-annotation.tsx';
import { Icon } from './workspace-chrome.tsx';

export function SequenceControls({ frames, counts, fps, frame, playing, setPlaying, setFrames, setFps, seek }: {
  frames: number; counts: number[]; fps: number; frame: number; playing: boolean;
  setPlaying(playing: boolean): void; setFrames(frames: number): void; setFps(fps: number): void; seek(frame: number): void;
}) {
  return <div className="sequence-controls">
    <button className="outline-control" type="button" onClick={() => setPlaying(!playing)}>
      <Icon name={playing ? 'pause' : 'play'} />{playing ? uiText("暂停") : uiText("播放")}
    </button>
    <label>{uiText("帧数")}<select aria-label={uiText("帧数")} value={frames} onChange={event => setFrames(+event.target.value)}>
      {counts.map(count => <option key={count} value={count}>{count}</option>)}
    </select></label>
    <label>{uiText("帧率")}<select aria-label={uiText("帧率")} value={fps} onChange={event => setFps(+event.target.value)}>
      {[4, 6, 8, 10, 12, 16, 24, 30].map(value => <option key={value} value={value}>{value} FPS</option>)}
    </select></label>
    <input aria-label={uiText("当前帧")} type="range" min="1" max={frames} value={frame + 1}
      onChange={event => seek(+event.target.value - 1)} />
    <span className="sequence-position">{frame + 1} / {frames}</span>
  </div>;
}

export function AsepritePreview({ version, backdrop, onBackdrop, close, annotationActions, desktopPresentation }: {
  version: Version; backdrop: ImageBackground; onBackdrop(next: ImageBackground): void; close(): void; annotationActions?: AnnotationActions;
  desktopPresentation?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const displayed = useRef<HTMLImageElement>(null);
  const [durations, setDurations] = useState<number[]>([]);
  const [frame, setFrame] = useState(0);
  const [loaded, setLoaded] = useState(-1);
  const [playing, setPlaying] = useState(!matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [error, setError] = useState('');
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
  return <PaneDialog className="sequence-dialog" dialogRef={dialog} aria-label={uiText("Aseprite 序列帧预览")} closedby="any"
    onClose={event => { if (event.target === event.currentTarget) close(); }}>
    <header><strong>{uiText("Aseprite 序列帧")}</strong>
      <button className="plain-icon" type="button" aria-label={uiText("关闭序列帧预览")} onClick={() => dialog.current?.close()}><Icon name="close" /></button>
    </header>
    <div className={`preview-canvas sequence-stage ${backdrop}`} data-annotation-viewport="image">
      <div className="model-viewport-actions"><AnnotationButton actions={annotationActions} showUnavailable={desktopPresentation}
        disabled={loaded !== frame || !durations.length || !!error} capture={() => captureWholeImage(
        displayed.current!.src, version.filename + ' · V' + version.ordinal + ' · ' + uiText('第 {0} 帧', `${frame + 1}/${durations.length}`))} /></div>
      {error ? <p className="error" role="alert">{uiText(error)}</p> : <div className="sequence-frame" style={{
        '--frame-aspect': version.width / version.height, '--frame-count': 1, '--frame-index': 0,
      } as CSSProperties}><img ref={displayed} src={version.fileUrl.replace(/\/file$/, '/sprite-frames/' + frame)} alt={version.filename} draggable={false}
        onLoad={() => setLoaded(frame)} onError={() => setError('无法读取 Aseprite 帧。')} /></div>}
    </div>
    <div className="sequence-controls">
      <button className="outline-control" type="button" disabled={durations.length < 2 || Boolean(error)} onClick={() => setPlaying(!playing)}>
        <Icon name={playing ? 'pause' : 'play'} />{playing ? uiText("暂停") : uiText("播放")}
      </button>
      <input aria-label={uiText("当前帧")} type="range" min="1" max={Math.max(1, durations.length)} value={frame + 1}
        disabled={durations.length < 2 || Boolean(error)} onChange={event => { setPlaying(false); setFrame(+event.target.value - 1); }} />
      <span className="sequence-position">{frame + 1} / {durations.length || '…'}</span>
      <ImageBackgroundSelect value={backdrop} onChange={onBackdrop} />
    </div>
  </PaneDialog>;
}
