import { uiText } from './language.ts';
import { defaultWhiteboardStrokeWidth, whiteboardStrokeWidths } from '../shared/whiteboard.ts';
import type { WhiteboardDrawingNode, WhiteboardShape } from '../shared/whiteboard.ts';
import { ToolPopover } from './workspace-chrome.tsx';
import type { IconName } from './workspace-chrome.tsx';
import { drawingArrowhead, drawingCornerRadius, drawingPath } from './whiteboard-geometry.ts';

export const palette = [
  ['1', '#d86370', '红色'], ['2', '#db914e', '橙色'], ['3', '#c7a84e', '黄色'],
  ['4', '#5fa87c', '绿色'], ['5', '#52a6b6', '青色'], ['6', '#a085ca', '紫色'],
] as const;

export function displayColor(value?: string | null) {
  if (!value) return;
  return palette.find(([key]) => key === value)?.[1] ?? (/^#[\da-f]{6}$/i.test(value) ? value : undefined);
}

export type DrawingStyle = Pick<WhiteboardDrawingNode, 'color' | 'strokeWidth'>;

export const drawingTools: Record<WhiteboardShape, { title: string; icon: IconName }> = {
  freehand: { title: '自由画笔', icon: 'edit' },
  rectangle: { title: '绘制矩形', icon: 'square' },
  ellipse: { title: '绘制椭圆', icon: 'circle' },
  diamond: { title: '绘制菱形', icon: 'diamond' },
  line: { title: '绘制直线', icon: 'minus' },
  arrow: { title: '绘制箭头', icon: 'arrow' },
};

export function DrawingStrokeControls({ title, color, strokeWidth, onChange }: {
  title: string;
  color?: string | null;
  strokeWidth?: number | null;
  onChange(style: DrawingStyle, group?: string): void;
}) {
  const ink = displayColor(color);
  return <div className="wb-stroke-controls" data-wb-ui onKeyDown={event => {
    if (['Escape', 'Delete', 'Backspace'].includes(event.key) && event.currentTarget.querySelector(':popover-open')) {
      event.stopPropagation();
    }
  }}>
    <ToolPopover label="" title={title} tooltip={title} icon="colorWheel" menuWidth={236}>
      {() => <div className="wb-stroke-options">
        <div className="wb-stroke-option-label">{uiText("线条颜色")}</div>
        <div className="wb-stroke-colors" role="group" aria-label={uiText("线条颜色")}>
          <button type="button" className="wb-stroke-auto" title={uiText("自动颜色")} aria-label={uiText("自动颜色")} aria-pressed={color === undefined}
            onClick={() => onChange({ color: undefined })} />
          {palette.map(([key, hex, name]) => <button type="button" key={key} title={name} aria-label={name}
            aria-pressed={ink?.toLowerCase() === hex} style={{ backgroundColor: hex }} onClick={() => onChange({ color: key })} />)}
          <input type="color" title={uiText("自定义笔迹颜色")} aria-label={uiText("自定义笔迹颜色")} value={ink ?? '#70808f'}
            onChange={event => onChange({ color: event.currentTarget.value }, 'ink')} />
        </div>
        <div className="wb-stroke-option-label">{uiText("线宽")}</div>
        <div className="wb-stroke-widths" role="group" aria-label={uiText("线宽")}>
          {whiteboardStrokeWidths.map(width => {
            const label = uiText('线宽 {0} 像素', width);
            return <button type="button" key={width} title={label} aria-label={label}
              aria-pressed={(strokeWidth === undefined ? defaultWhiteboardStrokeWidth : strokeWidth) === width}
              onClick={() => onChange({ strokeWidth: width })}>
              <span style={{ height: width }} />
            </button>;
          })}
        </div>
      </div>}
    </ToolPopover>
  </div>;
}

export function WhiteboardDrawing({ node }: { node: WhiteboardDrawingNode }) {
  const { width, height, shape } = node;
  const points = drawingPath(node);
  const [start, end] = points;
  const arrowhead = shape === 'arrow' && start && end ? drawingArrowhead(start, end) : undefined;
  return <svg className="wb-drawing" viewBox={`0 0 ${width} ${height}`} aria-hidden="true"
    fill="none" stroke="currentColor" strokeWidth={node.strokeWidth ?? defaultWhiteboardStrokeWidth} strokeLinecap="round" strokeLinejoin="round">
    {shape === 'rectangle' ? <rect width={width} height={height} rx={drawingCornerRadius(width, height)} />
      : shape === 'ellipse' ? <ellipse cx={width / 2} cy={height / 2} rx={width / 2} ry={height / 2} />
      : shape === 'diamond' ? <polygon points={`${width / 2},0 ${width},${height / 2} ${width / 2},${height} 0,${height / 2}`} />
      : <polyline points={points.map(({ x, y }) => `${x},${y}`).join(' ')} />}
    {arrowhead && <polyline points={arrowhead.map(({ x, y }) => `${x},${y}`).join(' ')} />}
  </svg>;
}
