import { uiText } from './language.ts';
import type { CSSProperties } from 'react';
import { markBounds, markInk } from '../shared/visual-annotations.ts';
import type { VisualMark, VisualMarkHandle, VisualPoint } from '../shared/visual-annotations.ts';
import { Icon } from './workspace-chrome.tsx';

type MarkBounds = ReturnType<typeof markBounds>;
type Handle = { kind: VisualMarkHandle; x: number; y: number; edgeLength?: number };

function markHandles(mark: VisualMark, { left, right, top, bottom }: MarkBounds): Handle[] {
  if (mark.type === 'rect') return [
    { kind: 'right', x: right, y: (top + bottom) / 2, edgeLength: bottom - top },
    { kind: 'bottom', x: (left + right) / 2, y: bottom, edgeLength: right - left },
    { kind: 'corner', x: right, y: bottom },
  ];
  if (mark.type === 'arrow') return [
    { ...mark.points[0], kind: 'start' },
    { ...mark.points[1], kind: 'end' },
  ];
  return mark.type === 'pen' ? [{ kind: 'scale', x: right, y: bottom }] : [];
}

export function withinVisualMarkControls(mark: VisualMark, point: VisualPoint,
  frame: { width: number; height: number }, bounds = markBounds(mark)) {
  // Keep the controls in reach while the cursor crosses empty space inside the mark.
  const horizontal = 26 / frame.width;
  const vertical = 26 / frame.height;
  return point.x >= bounds.left - horizontal && point.x <= bounds.right + horizontal
    && point.y >= bounds.top - vertical && point.y <= bounds.bottom + vertical;
}

export function VisualMarkControls({ mark, index, remove, disabled, showDelete = true, bounds = markBounds(mark) }: {
  mark: VisualMark; index: number; remove(): void; disabled?: boolean; showDelete?: boolean; bounds?: MarkBounds;
}) {
  const number = (mark.type === 'text' ? undefined : mark.number) ?? index + 1;
  // Flip the offset close to image edges to give the delete button and nearby handles distinct hit targets.
  const x = 'calc(' + bounds.right * 100 + '%' + (bounds.right > .88 ? ' - 17px)' : ' + 17px)');
  const y = 'calc(' + bounds.top * 100 + '%' + (bounds.top < .12 ? ' + 17px)' : ' - 17px)');
  return <div className="visual-mark-controls" data-visual-mark-controls="" data-mark-index={index}
    style={{ '--mark-control-ink': markInk(mark) } as CSSProperties}>
    {!disabled && markHandles(mark, bounds).map(({ kind, x, y, edgeLength }) => <span key={kind} className="visual-mark-handle"
      data-visual-mark-handle={kind} aria-hidden="true"
      style={{ left: x * 100 + '%', top: y * 100 + '%',
        ...(edgeLength !== undefined && { '--handle-edge': edgeLength * 100 + '%' }) } as CSSProperties} />)}
    {showDelete && <button type="button" className="visual-mark-delete" data-visual-mark-delete=""
      aria-label={uiText("删除批注元素 ") + number} disabled={disabled}
      style={{ '--mark-delete-x': x, '--mark-delete-y': y } as CSSProperties}
      onPointerDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); remove(); }}>
      <Icon name="close" />
    </button>}
  </div>;
}
