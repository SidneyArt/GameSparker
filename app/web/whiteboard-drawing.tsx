import type { WhiteboardDrawingNode, WhiteboardShape } from '../shared/whiteboard.ts';
import type { IconName } from './workspace-chrome.tsx';

export const drawingTools: Record<WhiteboardShape, { title: string; icon: IconName }> = {
  freehand: { title: '自由画笔', icon: 'edit' },
  rectangle: { title: '绘制矩形', icon: 'square' },
  ellipse: { title: '绘制椭圆', icon: 'circle' },
  diamond: { title: '绘制菱形', icon: 'diamond' },
  line: { title: '绘制直线', icon: 'minus' },
  arrow: { title: '绘制箭头', icon: 'arrow' },
};

export function WhiteboardDrawing({ node }: { node: WhiteboardDrawingNode }) {
  const { width, height, shape } = node;
  const points = node.points?.map(([x, y]) => [width * x, height * y]) ?? [];
  const [start, end] = points;
  let arrowhead: string | undefined;
  if (shape === 'arrow' && start && end) {
    const angle = Math.atan2(end[1] - start[1], end[0] - start[0]);
    const length = Math.min(13, Math.hypot(end[0] - start[0], end[1] - start[1]) / 2);
    const arm = (offset: number) => [end[0] - length * Math.cos(angle + offset), end[1] - length * Math.sin(angle + offset)].join(',');
    arrowhead = [arm(-.46), end.join(','), arm(.46)].join(' ');
  }
  return <svg className="wb-drawing" viewBox={`0 0 ${width} ${height}`} aria-hidden="true"
    fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    {shape === 'rectangle' ? <rect width={width} height={height} rx={Math.min(10, width / 6, height / 6)} />
      : shape === 'ellipse' ? <ellipse cx={width / 2} cy={height / 2} rx={width / 2} ry={height / 2} />
      : shape === 'diamond' ? <polygon points={`${width / 2},0 ${width},${height / 2} ${width / 2},${height} 0,${height / 2}`} />
      : <polyline points={points.map(point => point.join(',')).join(' ')} />}
    {arrowhead && <polyline points={arrowhead} />}
  </svg>;
}
