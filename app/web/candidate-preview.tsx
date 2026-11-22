import { uiText } from './language.ts';
import type { VisualNote } from '../shared/visual-annotations.ts';
import { PaneDialog } from './pane-dialog.tsx';
import { AnnotationButton, VisualNoteList, captureLayers, type AnnotationActions } from './visual-annotation.tsx';
import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent, ReactNode } from 'react';
import type { Candidate, CandidateReference, Region, TemporaryAnnotation } from '../shared/contracts.ts';
import { mimeNames } from '../shared/media.ts';
import { Icon } from './workspace-chrome.tsx';

export interface CandidatePreview extends CandidateReference {
  kind?: 'image' | 'file';
  image: Pick<Candidate, 'fileUrl' | 'width' | 'height' | 'filename'> & { mime?: string };
}

export function ImageCandidateCard({ image, originalUrl, checks, open, children }: {
  image: CandidatePreview['image']; originalUrl?: string; checks?: string; open(): void; children?: ReactNode;
}) {
  const title = image.filename ?? uiText('候选图');
  return <section className="agent-game-card agent-image-card" aria-label={uiText("候选图片")}>
    <header className="agent-candidate-heading">
      <strong><Icon name="image" /><span className="truncate" title={title}>{title}</span></strong>
      {originalUrl && <a href={originalUrl} target="_blank" rel="noreferrer">{uiText("模型原图")}</a>}
    </header>
    <button type="button" className="agent-image-thumbnail" aria-label={uiText("预览候选图片") + (image.filename ? ' ' + image.filename : '')}
      aria-haspopup="dialog" onClick={open}>
      <img src={image.fileUrl} alt="" loading="lazy" />
      <span className="agent-image-expand" aria-hidden="true"><Icon name="fullscreen" /></span>
    </button>
    <div className="agent-image-footer">
      {children && <div className="row">{children}</div>}
      <div className="agent-candidate-info">
        <small>{image.width} × {image.height} · {mimeNames[image.mime ?? 'image/png']}</small>
        {checks && <small>{checks}</small>}
      </div>
    </div>
  </section>;
}

type Point = { x: number; y: number };
const maxAnnotations = 12;
const regionStyle = ({ x, y, w, h }: Region) => ({
  left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%`,
});

function position(event: PointerEvent<HTMLDivElement>): Point {
  const { left, top, width, height } = event.currentTarget.getBoundingClientRect();
  return { x: Math.max(0, Math.min(1, (event.clientX - left) / width)),
    y: Math.max(0, Math.min(1, (event.clientY - top) / height)) };
}

function rectangle(start: Point, end: Point): Region {
  return { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), w: Math.abs(end.x - start.x), h: Math.abs(end.y - start.y) };
}

export function CandidatePreviewDialog({ preview, close, attach, annotationActions, notes }: {
  preview: CandidatePreview;
  close(): void;
  annotationActions?: AnnotationActions;
  notes?: VisualNote[];
  attach?: (annotations: TemporaryAnnotation[]) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const displayed = useRef<HTMLImageElement>(null);
  const textInput = useRef<HTMLTextAreaElement>(null);
  const drag = useRef<{ pointerId: number; start: Point } | null>(null);
  const [annotations, setAnnotations] = useState(preview.annotations);
  const [marking, setMarking] = useState(false);
  const [dragged, setDragged] = useState<Region>();
  const [pending, setPending] = useState<Region>();
  const [editing, setEditing] = useState<number>();
  const [text, setText] = useState('');
  const [imageFailed, setImageFailed] = useState(false);

  useEffect(() => { if (pending) textInput.current?.focus(); }, [pending]);

  function start(event: PointerEvent<HTMLDivElement>) {
    if (!marking || event.button !== 0 || drag.current) return;
    drag.current = { pointerId: event.pointerId, start: position(event) };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointerId === event.pointerId) setDragged(rectangle(drag.current.start, position(event)));
  }
  function finish(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointerId !== event.pointerId) return;
    const region = rectangle(drag.current.start, position(event));
    drag.current = null;
    setDragged(undefined);
    if (region.w < .005 || region.h < .005) return;
    setMarking(false); setEditing(undefined); setText(''); setPending(region);
  }
  function clearEditor() {
    setPending(undefined); setEditing(undefined); setText('');
  }
  function edit(index: number) {
    setMarking(false); setEditing(index); setText(annotations[index].text); setPending(annotations[index].region);
  }
  function editedAnnotations() {
    if (!pending || !text.trim()) return annotations;
    const annotation = { region: pending, text: text.trim() };
    return editing === undefined ? [...annotations, annotation] : annotations.map((item, index) => index === editing ? annotation : item);
  }

  const { image } = preview;
  const activeRegion = dragged ?? pending;
  return <PaneDialog dialogRef={dialog} className="agent-image-dialog" aria-label={uiText("图片预览")} onClose={event => { if (event.target === event.currentTarget) close(); }} onClick={event => {
    if (event.target === event.currentTarget) event.currentTarget.close();
  }}>
    <div className="agent-image-content">
      <div className="candidate-view-stage">
        <div className="model-viewport-actions">
          <AnnotationButton actions={annotationActions} disabled={imageFailed} capture={() => {
            const img = displayed.current!;
            const rect = img.getBoundingClientRect();
            return captureLayers(rect, [{ image: img, bounds: rect }], (image.filename ?? uiText('会话候选图片')) + ' · ' + image.width + ' × ' + image.height, 'checker', true);
          }} />
          {attach && !annotationActions && <button className="plain-icon" aria-pressed={marking} disabled={imageFailed || Boolean(pending) || annotations.length >= maxAnnotations}
            aria-label={uiText("框选批注")} title={uiText("框选批注")} onClick={() => setMarking(!marking)}><Icon name="square" /></button>}
        </div>
        <button className="plain-icon candidate-overlay-close" aria-label={uiText("关闭图片预览")} title={uiText("关闭图片预览")} onClick={() => dialog.current?.close()}><Icon name="close" /></button>
        <div className="agent-image-stage checker">
        {imageFailed ? <p role="alert">{uiText("无法加载候选图片。")}</p> :
          <div className="candidate-image-frame" data-marking={marking} style={{ '--aspect': image.width / image.height } as CSSProperties}
            onPointerDown={start} onPointerMove={move} onPointerUp={finish}
            onPointerCancel={() => { drag.current = null; setDragged(undefined); }}>
            <img ref={displayed} src={image.fileUrl} alt={uiText("候选图片预览")} draggable={false} onError={() => { setImageFailed(true); setMarking(false); }} />
            {annotations.map(({ region }, index) => <div className="annotation" key={index} style={regionStyle(region)} aria-hidden="true">
              <span>{index + 1}</span>
            </div>)}
            {activeRegion && <div className="annotation pending" style={regionStyle(activeRegion)} aria-hidden="true" />}
          </div>}
      </div>
      </div><p className="candidate-view-caption">{image.filename && image.filename + ' · '}{image.width} × {image.height} · {mimeNames[image.mime ?? 'image/png']}</p>
      <VisualNoteList actions={annotationActions} notes={notes} />
      {(annotations.length > 0 || pending || marking || (attach && !annotationActions)) && <div className="candidate-annotations">
        {marking && <p className="muted" role="status">{uiText("拖动鼠标或手指框选图片区域。")}</p>}
        {annotations.length > 0 && <ol aria-label={uiText("临时批注")}>
          {annotations.map((note, index) => <li key={index}>
            {attach ? <>
              <button className="plain" onClick={() => edit(index)} aria-label={uiText("编辑第 {0} 条批注：{1}", index + 1, note.text)}>{note.text}</button>
              <button className="plain-icon" aria-label={uiText("删除第 {0} 条批注", index + 1)} onClick={() => {
                setAnnotations(rows => rows.filter((_, position) => position !== index));
                clearEditor();
              }}><Icon name="close" /></button>
            </> : <span>{note.text}</span>}
          </li>)}
        </ol>}
        {pending && <form onSubmit={event => {
          event.preventDefault();
          if (!text.trim()) return;
          setAnnotations(editedAnnotations()); clearEditor();
        }}>
          <textarea ref={textInput} aria-label={uiText("临时批注内容")} placeholder={uiText("描述这个区域需要怎么改…")} maxLength={1000}
            value={text} onChange={event => setText(event.target.value)} />
          <div className="row"><button type="submit" disabled={!text.trim()}>{uiText("保存批注")}</button><button type="button" onClick={clearEditor}>{uiText("取消")}</button></div>
        </form>}
        {attach && <button className="primary" disabled={imageFailed || (pending ? !text.trim() : !annotations.length)} onClick={() => {
          attach(editedAnnotations()); dialog.current?.close();
        }}><Icon name="link" />{uiText("引用到会话")}</button>}
      </div>}
    </div>
  </PaneDialog>;
}
