import { useEffect, useMemo, useRef, useState } from 'react';
import { describeError } from './api.ts';
import { defaultChromaKey, defaultChromaKeyEdge } from './chroma-key.ts';
import { ChromaKeyControls, ChromaKeyEdgeControls } from './chroma-key-controls.tsx';
import { uiText } from './language.ts';
import { PaneDialog } from './pane-dialog.tsx';
import { encodeChromaVideo, observeVideoFrames, videoChromaRenderer } from './video-chroma-key.ts';
import { VideoFrameTool } from './video-frame-tool.tsx';
import { useVideoToolSource, videoToolLabels, type SaveVideoOutput, type VideoTool, type VideoToolSource } from './video-tool-source.ts';
import { mediaStem, type BoardOutput } from './whiteboard-media.ts';
import { Icon } from './workspace-chrome.tsx';
import './video-tools.css';

function VideoChromaTool({ source, save, saving, desktopPresentation }: {
  source: VideoToolSource; save?: SaveVideoOutput; saving: boolean; desktopPresentation?: boolean;
}) {
  const { video, duration, sourceError } = useVideoToolSource();
  const canvas = useRef<HTMLCanvasElement>(null);
  const renderer = useRef<ReturnType<typeof videoChromaRenderer>>(undefined);
  const work = useRef<AbortController>(undefined);
  const [options, setOptions] = useState(defaultChromaKey);
  const [edge, setEdge] = useState(defaultChromaKeyEdge);
  const chromaOptions = useMemo(() => ({ ...options, edge }), [options, edge]);
  const [position, setPosition] = useState<number>();
  const [output, setOutput] = useState<BoardOutput[]>();
  const [saved, setSaved] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [error, setError] = useState('');
  const busy = position !== undefined || saving;

  useEffect(() => {
    try { renderer.current = videoChromaRenderer(canvas.current!); }
    catch (cause) { setPreviewError(describeError(cause)); }
    return () => { work.current?.abort(); renderer.current?.dispose(); renderer.current = undefined; };
  }, []);
  useEffect(() => {
    const player = video.current, view = renderer.current;
    if (!player || !view || !duration || busy) return;
    const draw = () => view.draw(player, chromaOptions);
    const failed = (cause: unknown) => setPreviewError(describeError(cause));
    try { draw(); } catch (cause) { failed(cause); return; }
    const stop = observeVideoFrames(player, draw, failed);
    return stop;
  }, [busy, duration, chromaOptions, video]);

  async function exportVideo() {
    const player = video.current, result = canvas.current, view = renderer.current;
    if (!save || !player || !result || !view || work.current) return;
    const request = new AbortController();
    const { signal } = request;
    work.current = request;
    setPosition(0); setError('');
    try {
      let files = output;
      if (!files) {
        const blob = await encodeChromaVideo(player, result, () => view.draw(player, chromaOptions), signal, setPosition);
        const file = new File([blob], `${mediaStem(source.name).slice(0, 205)}-alpha.webm`, { type: blob.type });
        signal.throwIfAborted();
        files = [{ file, width: result.width, height: result.height }];
        setOutput(files);
      }
      await save(files, signal);
      if (!signal.aborted) setSaved(true);
    } catch (cause) { if (!signal.aborted) setError(describeError(cause)); }
    finally { work.current = undefined; setPosition(undefined); }
  }

  return <>
    <div className="video-tool-body">
      <div className="video-tool-controls">
        <ChromaKeyControls value={options} disabled={busy} change={next => {
          setOptions(next); setOutput(undefined); setSaved(false); setError('');
        }} />
        <ChromaKeyEdgeControls value={edge} disabled={busy} change={next => {
          setEdge(next); setOutput(undefined); setSaved(false); setError('');
        }} />
      </div>
      <div className="video-tool-views">
        <figure><figcaption>{uiText('原视频')}</figcaption>
          <div className="video-tool-stage"><video ref={video} src={source.url} playsInline controls={!busy} preload="auto" muted aria-label={source.name} /></div>
        </figure>
        <figure><figcaption>{uiText('透明预览')}</figcaption>
          <div className="video-tool-stage checker"><canvas ref={canvas} aria-label={uiText('透明预览')} /></div>
        </figure>
      </div>
      {!duration && !sourceError && <p role="status">{uiText('正在读取素材…')}</p>}
      {(sourceError || previewError || error) && <p role="alert" className="error">{uiText(sourceError || previewError || error)}</p>}
    </div>
    <footer className="video-tool-footer">
      <span role="status">{saving ? uiText('正在保存透明视频…') : busy ? uiText('正在编码透明视频…') : saved ? uiText('已保存到资源库') : 'WebM · Alpha'}</span>
      {position !== undefined && !saving && <>
        <progress max={duration || 1} value={Math.min(duration, position)} aria-label={uiText('正在编码透明视频…')} />
        <button type="button" onClick={() => work.current?.abort()}>{uiText('取消处理')}</button>
      </>}
      {(save || desktopPresentation) && <button type="button" className="primary" disabled={!save || !duration || busy || saved || !!(sourceError || previewError)}
        title={!save ? uiText('当前工程处于只读状态。') : undefined} onClick={save ? () => void exportVideo() : undefined}>{uiText('保存为透明视频')}</button>}
    </footer>
  </>;
}

export function VideoToolDialog({ tool, source, save, close, closeOnSave, desktopPresentation }: {
  tool: VideoTool; source: VideoToolSource; save?: SaveVideoOutput; close(): void; closeOnSave?: boolean; desktopPresentation?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [saving, setSaving] = useState(false);
  const title = uiText(videoToolLabels[tool]);
  const props = { source, save: save && (async (...args: Parameters<SaveVideoOutput>) => {
    setSaving(true);
    try { await save(...args); if (closeOnSave) close(); }
    finally { setSaving(false); }
  }), saving, desktopPresentation };
  return <PaneDialog dialogRef={dialog} className="video-tool-dialog" aria-label={title}
    onCancel={event => { event.preventDefault(); if (!saving) close(); }}>
    <header><strong>{title}</strong><span className="truncate" title={source.name}>{source.name}</span>
      <button type="button" className="plain-icon" aria-label={uiText('关闭')} disabled={saving} onClick={close}><Icon name="close" /></button>
    </header>
    {tool === 'video-chroma-key' ? <VideoChromaTool {...props} /> : <VideoFrameTool {...props} />}
  </PaneDialog>;
}
