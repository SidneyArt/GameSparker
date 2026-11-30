import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { boardFrameLimit } from '../shared/whiteboard-generation.ts';
import { describeError } from './api.ts';
import { uiText } from './language.ts';
import { VideoFilmstrip } from './media-trim-timeline.tsx';
import { defaultSequenceFps } from './sprite-sheet.ts';
import { frameTimes, insertFrameTime, latestFrameTime, moveFrameTime } from './video-frame-selection.ts';
import { useVideoToolSource, type SaveVideoOutput, type VideoToolSource } from './video-tool-source.ts';
import { extractBoardVideo, type BoardOutput } from './whiteboard-media.ts';
import { Icon } from './workspace-chrome.tsx';

const playbackRates = [4, 6, 8, 10, 12, 16, 24, 30];
type Sequence = { files: BoardOutput[]; urls: string[] };

export function VideoFrameTool({ source, save, saving, desktopPresentation }: {
  source: VideoToolSource; save?: SaveVideoOutput; saving: boolean; desktopPresentation?: boolean;
}) {
  const { video, duration, sourceError } = useVideoToolSource();
  const timeline = useRef<HTMLDivElement>(null);
  const drag = useRef<{ index: number; x: number; from: number; secondsPerPixel: number; time: number }>(undefined);
  const work = useRef<AbortController>(undefined);
  const [times, setTimes] = useState<number[]>([]);
  const [selected, setSelected] = useState(0);
  const [position, setPosition] = useState(0);
  const [start, setStart] = useState('0');
  const [length, setLength] = useState('1');
  const [fps, setFps] = useState(String(defaultSequenceFps));
  const [format, setFormat] = useState('png');
  const [sequence, setSequence] = useState<Sequence>();
  const [frame, setFrame] = useState(0);
  const [previewFps, setPreviewFps] = useState(defaultSequenceFps);
  const [playing, setPlaying] = useState(false);
  const [processed, setProcessed] = useState<number>();
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const busy = processed !== undefined || saving;

  useEffect(() => {
    if (!duration) return;
    const count = Math.min(12, Math.ceil(duration * defaultSequenceFps));
    setTimes(Array.from({ length: count }, (_, index) => index * duration / count));
    setLength(String(+(Math.min(duration, 1)).toFixed(3) || duration));
  }, [duration]);
  useEffect(() => () => work.current?.abort(), []);
  useEffect(() => () => sequence?.urls.forEach(url => URL.revokeObjectURL(url)), [sequence]);
  useEffect(() => {
    if (!playing || !sequence || sequence.files.length < 2) return;
    const timer = window.setInterval(() => setFrame(current => (current + 1) % sequence.files.length), 1000 / previewFps);
    return () => window.clearInterval(timer);
  }, [playing, previewFps, sequence]);

  function resetResult() {
    setSequence(undefined); setPlaying(false); setSaved(false); setError('');
  }

  function seek(time: number) {
    const player = video.current;
    if (!player || !duration) return;
    player.pause();
    player.currentTime = Math.min(latestFrameTime(duration), Math.max(0, time));
    setPosition(player.currentTime);
  }

  function move(index: number, time: number) {
    const next = moveFrameTime(times, index, time, duration);
    setTimes(current => current.map((value, i) => i === index ? next : value));
    resetResult();
    return next;
  }

  function resample() {
    try {
      const next = frameTimes(duration, start === '' ? NaN : Number(start), Number(length), Number(fps));
      setTimes(next); setSelected(0); seek(next[0]); resetResult();
    } catch (cause) { setError(describeError(cause)); }
  }

  const extra = duration > 0 ? insertFrameTime(times, position, duration) : undefined;
  function addPoint() {
    if (!extra) return;
    setTimes([...times.slice(0, extra.index), extra.time, ...times.slice(extra.index)]);
    setSelected(extra.index); resetResult();
  }

  function removePoint() {
    const next = times.filter((_, index) => index !== selected);
    const index = Math.max(0, Math.min(selected, next.length - 1));
    setTimes(next); setSelected(index); resetResult();
    if (next.length) seek(next[index]);
  }

  async function process(write: boolean) {
    if (work.current || !times.length) return;
    const request = new AbortController();
    const { signal } = request;
    work.current = request;
    video.current?.pause();
    setProcessed(0); setPlaying(false); setError('');
    try {
      let result = sequence;
      if (!result) {
        const files = await extractBoardVideo({ id: source.url, url: source.url, name: source.name, mime: 'video' }, times, signal, format === 'jpg', setProcessed);
        signal.throwIfAborted();
        result = { files, urls: files.map(({ file }) => URL.createObjectURL(file)) };
        setSequence(result); setFrame(0);
      }
      if (write && save) {
        await save(result.files, signal);
        if (!signal.aborted) setSaved(true);
      }
    } catch (cause) { if (!signal.aborted) setError(describeError(cause)); }
    finally { work.current = undefined; setProcessed(undefined); }
  }

  return <>
    <div className="video-tool-body">
      <div className="video-tool-views">
        <figure>
          <figcaption>{uiText('原视频')}</figcaption>
          <div className="video-tool-stage"><video ref={video} src={source.url} playsInline muted controls={!busy} preload="auto"
            aria-label={source.name} onTimeUpdate={event => setPosition(event.currentTarget.currentTime)} /></div>
        </figure>
        <figure>
          <figcaption>{uiText('序列帧预览')}</figcaption>
          <div className="video-tool-stage checker">{sequence && <img src={sequence.urls[frame]} draggable={false}
            alt={uiText('第 {0} 帧', frame + 1)} />}</div>
          {sequence && <div className="sequence-controls">
            <button type="button" disabled={sequence.files.length < 2 || busy} onClick={() => setPlaying(!playing)}>
              <Icon name={playing ? 'pause' : 'play'} />{uiText(playing ? '暂停' : '播放')}
            </button>
            <select aria-label={uiText('预览帧率')} value={previewFps} onChange={event => setPreviewFps(Number(event.currentTarget.value))}>
              {playbackRates.map(rate => <option value={rate} key={rate}>{rate} FPS</option>)}
            </select>
            <input type="range" min={1} max={sequence.files.length} value={frame + 1} aria-label={uiText('当前帧')}
              onChange={event => { setPlaying(false); setFrame(event.currentTarget.valueAsNumber - 1); }} />
            <span>{frame + 1} / {sequence.files.length}</span>
          </div>}
        </figure>
      </div>
      {duration > 0 && <>
        <div className="video-frame-timeline" ref={timeline} aria-label={uiText('取帧时间轴')}
          style={{ '--frame-position': `${Math.min(1, position / duration) * 100}%` } as CSSProperties}>
          <VideoFilmstrip url={source.url} poster={source.poster} duration={duration} />
          <input type="range" className="media-trim-scrub" min="0" max={latestFrameTime(duration)} step="any" disabled={busy}
            aria-label={uiText('播放进度')} value={Math.min(latestFrameTime(duration), position)} onChange={event => seek(event.currentTarget.valueAsNumber)} />
          <span className="video-frame-playhead" aria-hidden="true" />
          {times.map((time, index) => <button type="button" className="video-frame-marker" role="slider"
            aria-label={uiText('第 {0} 个取帧点', index + 1)} aria-valuenow={+time.toFixed(3)} aria-valuemin={0}
            aria-valuemax={latestFrameTime(duration)} title={uiText('{0} 秒', time.toFixed(3))}
            data-selected={selected === index || undefined} key={index} disabled={busy} style={{ left: `${time / duration * 100}%` }}
            onPointerDown={event => {
              const width = timeline.current?.getBoundingClientRect().width;
              if (!width || event.button !== 0 || drag.current) return;
              event.preventDefault(); event.currentTarget.focus({ preventScroll: true });
              event.currentTarget.setPointerCapture(event.pointerId);
              setSelected(index); video.current?.pause();
              drag.current = { index, x: event.clientX, from: time, time, secondsPerPixel: duration / width };
            }} onPointerMove={event => {
              const current = drag.current;
              if (current?.index === index && event.currentTarget.hasPointerCapture(event.pointerId)) {
                current.time = move(index, current.from + (event.clientX - current.x) * current.secondsPerPixel);
              }
            }} onLostPointerCapture={() => {
              if (drag.current?.index === index) seek(drag.current.time);
              drag.current = undefined;
            }} onKeyDown={event => {
              const step = event.shiftKey ? .25 : .04;
              if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
              event.preventDefault(); setSelected(index); seek(move(index, time + (event.key === 'ArrowLeft' ? -step : step)));
            }}>{index + 1}</button>)}
        </div>
        <div className="video-tool-fields">
          <span className="video-tool-time">{position.toFixed(2)} / {duration.toFixed(2)} s</span>
          <button type="button" disabled={busy || !extra} onClick={addPoint}>{uiText('添加取帧点')}</button>
          <label>{uiText('选中取帧点')}<select value={times.length ? selected : ''} disabled={busy || !times.length} onChange={event => {
            const index = Number(event.currentTarget.value); setSelected(index); seek(times[index]);
          }}><option value="" disabled>–</option>{times.map((time, index) => <option key={index} value={index}>{index + 1} · {time.toFixed(3)} s</option>)}</select></label>
          <button type="button" disabled={busy || !times.length} onClick={removePoint}>{uiText('删除取帧点')}</button>
        </div>
        <div className="video-tool-fields">
          {([['开始时间（秒）', start, setStart, 0, duration, .001], ['持续时间（秒）', length, setLength, .001, duration, .001],
            ['每秒帧数', fps, setFps, .1, 60, .1]] as const).map(([label, value, change, min, max, step]) =>
            <label key={label}>{uiText(label)}<input type="number" value={value} min={min} max={max} step={step}
              disabled={busy} onChange={event => change(event.currentTarget.value)} /></label>)}
          <button type="button" disabled={busy} onClick={resample}>{uiText('按帧率生成取帧点')}</button>
          <label>{uiText('输出格式')}<select value={format} disabled={busy} onChange={event => { setFormat(event.currentTarget.value); resetResult(); }}>
            <option value="png">PNG</option><option value="jpg">JPEG</option>
          </select></label>
        </div>
      </>}
      {!duration && !sourceError && <p role="status">{uiText('正在读取素材…')}</p>}
      {(sourceError || error) && <p role="alert" className="error">{uiText(sourceError || error)}</p>}
    </div>
    <footer className="video-tool-footer">
      <span role="status">{saving ? uiText('正在保存序列帧…') : processed !== undefined ? uiText('正在提取帧 {0}/{1}…', processed, times.length)
        : saved ? uiText('已保存 {0} 张序列帧', times.length) : uiText('{0}/{1} 个取帧点', times.length, boardFrameLimit)}</span>
      {processed !== undefined && !saving && <button type="button" onClick={() => work.current?.abort()}>{uiText('取消处理')}</button>}
      <button type="button" disabled={!times.length || busy || !!sourceError || Boolean(sequence)} onClick={() => void process(false)}>{uiText('预览结果')}</button>
      {(save || desktopPresentation) && <button type="button" className="primary" disabled={!save || !times.length || busy || !!sourceError || saved}
        title={!save ? uiText('当前工程处于只读状态。') : undefined} onClick={save ? () => void process(true) : undefined}>{uiText('保存序列帧')}</button>}
    </footer>
  </>;
}
