export interface VisualPoint { x: number; y: number }
type NumberedMark = { number?: number; comment?: string };
export type VisualMark = { points: VisualPoint[]; color?: string } & (
  ({ type: 'rect'; text?: string } | { type: 'arrow' | 'pen' }) & NumberedMark | { type: 'text'; text: string }
);
export interface VisualNoteInput {
  image: string;
  width: number;
  height: number;
  source: string;
  marks: VisualMark[];
  text: string;
}
export interface VisualNote extends Omit<VisualNoteInput, 'image'> {
  id: string;
  imageUrl: string;
}
export type CandidateKind = 'image' | 'model' | 'game';

export const markColor = '#ff5252';
export const markColorPattern = /^#[\da-f]{6}$/i;
export const markStroke = (width: number, height: number) => Math.max(2, Math.min(width, height) * .005);
export const markFontSize = (width: number, height: number) => Math.max(12, Math.round(Math.min(width, height) * .035));
export const maxMarkText = 160;
export const maxMarkComment = 400;

export function markInk(mark: VisualMark) {
  return mark.color && markColorPattern.test(mark.color) ? mark.color : markColor;
}

export function markBadgeTextColor(mark: VisualMark) {
  const color = markInk(mark);
  const channel = (offset: number) => (parseInt(color.slice(offset, offset + 2), 16) / 255 + .055) / 1.055;
  const luminance = .2126 * channel(1) ** 2.4 + .7152 * channel(3) ** 2.4 + .0722 * channel(5) ** 2.4;
  return luminance > .3 ? '#161a20' : '#ffffff';
}

export function markText(mark: VisualMark) {
  return mark.type === 'rect' || mark.type === 'text' ? mark.text : undefined;
}

export function markCaption(mark: VisualMark, width: number, height: number) {
  const text = markText(mark);
  if (text === undefined) return;
  const bounds = markBounds(mark);
  const size = markFontSize(width, height);
  const gap = markStroke(width, height);
  const top = bounds.top * height;
  const above = top - size - gap;
  return { text, size,
    x: Math.min(bounds.left * width, Math.max(0, width - size)),
    y: Math.min(Math.max(0, height - size * 1.2), mark.type === 'rect' ? (above >= 0 ? above : top + gap) : top),
  };
}

export function markPath(mark: VisualMark, width: number, height: number): string {
  if (mark.type === 'text') return '';
  const points = mark.points.map(({ x, y }) => [x * width, y * height]);
  if (!points.length) return '';
  const [x, y] = points[0], [ex, ey] = points[points.length - 1];
  const start = 'M' + x + ',' + y;
  if (mark.type === 'rect') return start + ' H' + ex + ' V' + ey + ' H' + x + ' Z';
  if (mark.type === 'pen') return start + points.slice(1).map(p => ' L' + p.join(',')).join('');
  const angle = Math.atan2(ey - y, ex - x);
  const length = Math.min(markStroke(width, height) * 4, Math.hypot(ex - x, ey - y) * .55);
  const wing = (offset: number) => [ex - length * Math.cos(angle + offset), ey - length * Math.sin(angle + offset)].join(',');
  return start + ' L' + ex + ',' + ey + ' M' + wing(.52) + ' L' + ex + ',' + ey + ' L' + wing(-.52);
}

export function markBounds(mark: VisualMark) {
  const xs = mark.points.map(point => point.x), ys = mark.points.map(point => point.y);
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
}

export function markBadge(mark: VisualMark, width: number, height: number) {
  if (mark.type === 'text' || mark.number === undefined) return;
  const shortEdge = Math.min(width, height);
  const radius = Math.min(shortEdge / 2, Math.max(4, shortEdge * .027));
  const { left, top, right, bottom } = markBounds(mark);
  const start = mark.points[0], end = mark.points[mark.points.length - 1];
  let x = left * width, y = top * height;
  if (mark.type === 'arrow') {
    const angle = Math.atan2((end.y - start.y) * height, (end.x - start.x) * width);
    x = (start.x * .74 + end.x * .26) * width - Math.sin(angle) * radius * 1.4;
    y = (start.y * .74 + end.y * .26) * height + Math.cos(angle) * radius * 1.4;
  } else if (mark.type === 'pen') {
    x = right * width + radius * 1.2;
    y = (top + bottom) * height / 2;
    if (x + radius > width) x = left * width - radius * 1.2;
  }
  return { number: mark.number, radius, x: Math.max(radius, Math.min(width - radius, x)),
    y: Math.max(radius, Math.min(height - radius, y)) };
}

export function annotationPrompt(note: Pick<VisualNoteInput, 'source' | 'marks' | 'text'>, target?: string) {
  const describe = (x: number, y: number) => Math.round(x * 100) + '%,' + Math.round(y * 100) + '%';
  const numbered = note.marks.some(mark => mark.type !== 'text' && mark.number !== undefined);
  const marks = note.marks.map((mark, index) => {
    const bounds = markBounds(mark), end = mark.points[mark.points.length - 1];
    const label = { rect: '矩形', arrow: '箭头', pen: '画笔', text: '文字' }[mark.type];
    const position = describe(bounds.left, bounds.top);
    const detail = mark.type === 'text' ? position
      : position + ' 至 ' + describe(bounds.right, bounds.bottom) + (mark.type === 'arrow' ? '，箭头指向 ' + describe(end.x, end.y) : '');
    const number = mark.type !== 'text' ? mark.number : undefined;
    const comment = mark.type !== 'text' ? mark.comment : undefined;
    const prefix = number !== undefined ? number + '. ' : numbered ? '• ' : (index + 1) + '. ';
    const notes = [markText(mark), comment].filter(Boolean).map(text => '「' + text + '」').join('');
    return prefix + label + ' ' + detail + notes;
  }).join('\n');
  return [target, note.source, note.text, marks].filter(Boolean).join('\n');
}
