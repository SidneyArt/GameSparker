import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent } from 'react';
import type { Candidate, CandidateReference, Region, TemporaryAnnotation } from '../shared/contracts.ts';
import { Icon } from './workspace-chrome.tsx';

export interface CandidatePreview extends CandidateReference {
  image: Pick<Candidate, 'fileUrl' | 'width' | 'height'>;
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

export function CandidatePreviewDialog({ preview, close, attach }: {
  preview: CandidatePreview;
  close(): void;
  attach?: (annotations: TemporaryAnnotation[]) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const textInput = useRef<HTMLTextAreaElement>(null);
  const drag = useRef<{ pointerId: number; start: Point } | null>(null);
  const [annotations, setAnnotations] = useState(preview.annotations);
  const [marking, setMarking] = useState(false);
  const [dragged, setDragged] = useState<Region>();
  const [pending, setPending] = useState<Region>();
  const [editing, setEditing] = useState<number>();
  const [text, setText] = useState('');
  const [imageFailed, setImageFailed] = useState(false);

  useEffect(() => { dialog.current?.showModal(); }, []);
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
  return <dialog ref={dialog} className="agent-image-dialog" aria-label="图片预览" onClose={close} onClick={event => {
    if (event.target === event.currentTarget) event.currentTarget.close();
  }}>
    <div className="agent-image-content">
      <header>
        <span className="edge">{image.width} × {image.height} · PNG</span>
        {attach && <button className="outline-control" aria-pressed={marking} disabled={imageFailed || Boolean(pending) || annotations.length >= maxAnnotations}
          onClick={() => setMarking(!marking)}><Icon name="square" />{marking ? '退出框选' : '框选批注'}</button>}
        <button className="plain-icon" aria-label="关闭图片预览" title="关闭图片预览" onClick={() => dialog.current?.close()}><Icon name="close" /></button>
      </header>
      <div className="agent-image-stage checker">
        {imageFailed ? <p role="alert">无法加载候选图片。</p> :
          <div className="candidate-image-frame" data-marking={marking} style={{ '--aspect': image.width / image.height } as CSSProperties}
            onPointerDown={start} onPointerMove={move} onPointerUp={finish}
            onPointerCancel={() => { drag.current = null; setDragged(undefined); }}>
            <img src={image.fileUrl} alt="候选图片预览" draggable={false} onError={() => { setImageFailed(true); setMarking(false); }} />
            {annotations.map(({ region }, index) => <div className="annotation" key={index} style={regionStyle(region)} aria-hidden="true">
              <span>{index + 1}</span>
            </div>)}
            {activeRegion && <div className="annotation pending" style={regionStyle(activeRegion)} aria-hidden="true" />}
          </div>}
      </div>
      {(annotations.length > 0 || pending || marking || attach) && <div className="candidate-annotations">
        {marking && <p className="muted" role="status">拖动鼠标或手指框选图片区域。</p>}
        {annotations.length > 0 && <ol aria-label="临时批注">
          {annotations.map((note, index) => <li key={index}>
            {attach ? <>
              <button className="plain" onClick={() => edit(index)} aria-label={`编辑第 ${index + 1} 条批注：${note.text}`}>{note.text}</button>
              <button className="plain-icon" aria-label={`删除第 ${index + 1} 条批注`} onClick={() => {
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
          <textarea ref={textInput} aria-label="临时批注内容" placeholder="描述这个区域需要怎么改…" maxLength={1000}
            value={text} onChange={event => setText(event.target.value)} />
          <div className="row"><button type="submit" disabled={!text.trim()}>保存批注</button><button type="button" onClick={clearEditor}>取消</button></div>
        </form>}
        {attach && <button className="primary" disabled={imageFailed || (pending ? !text.trim() : !annotations.length)} onClick={() => {
          attach(editedAnnotations()); dialog.current?.close();
        }}><Icon name="link" />引用到会话</button>}
      </div>}
    </div>
  </dialog>;
}
