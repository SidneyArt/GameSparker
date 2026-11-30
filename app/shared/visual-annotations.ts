export interface VisualPoint { x: number; y: number }
type NumberedMark = { number?: number; comment?: string };
export type VisualMark = { points: VisualPoint[]; color?: string } & (
  ({ type: 'rect'; text?: string } | { type: 'arrow' | 'pen' }) & NumberedMark | { type: 'text'; text: string }
);
export type VisualMarkHandle = 'right' | 'bottom' | 'corner' | 'start' | 'end' | 'scale';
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
export type CandidateKind = 'image' | 'model' | 'game' | 'file';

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

const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const minResizePixels = 4;

export function resizeVisualMark(mark: VisualMark, handle: VisualMarkHandle, delta: VisualPoint,
  { width, height }: { width: number; height: number }): VisualMark {
  if (mark.points.length < 2 || !(width > 0 && height > 0) || (!delta.x && !delta.y)) return mark;
  if (mark.type === 'arrow' && (handle === 'start' || handle === 'end')) {
    const index = handle === 'start' ? 0 : 1;
    const previous = mark.points[index];
    const point = { x: clamp(previous.x + delta.x), y: clamp(previous.y + delta.y) };
    if (point.x === previous.x && point.y === previous.y) return mark;
    return { ...mark, points: mark.points.map((item, i) => i === index ? point : item) };
  }
  if (mark.type === 'rect' && (handle === 'right' || handle === 'bottom' || handle === 'corner')) {
    const { left, right, top, bottom } = markBounds(mark);
    const minRight = Math.min(right, left + minResizePixels / width);
    const minBottom = Math.min(bottom, top + minResizePixels / height);
    const nextRight = handle === 'bottom' ? right : clamp(right + delta.x, minRight);
    const nextBottom = handle === 'right' ? bottom : clamp(bottom + delta.y, minBottom);
    if (nextRight === right && nextBottom === bottom) return mark;
    const [first, second] = mark.points;
    const rightIndex = first.x > second.x ? 0 : 1;
    const bottomIndex = first.y > second.y ? 0 : 1;
    return { ...mark, points: mark.points.map((point, i) => ({
      x: i === rightIndex ? nextRight : point.x, y: i === bottomIndex ? nextBottom : point.y,
    })) };
  }
  if (mark.type === 'pen' && handle === 'scale') {
    const { left, right, top, bottom } = markBounds(mark);
    const spanX = right - left, spanY = bottom - top;
    const diagonalX = spanX * width, diagonalY = spanY * height;
    const diagonalSquared = diagonalX ** 2 + diagonalY ** 2;
    if (!diagonalSquared) return mark;
    // Project the pointer displacement onto the rendered diagonal for proportional scaling.
    const change = (diagonalX * delta.x * width + diagonalY * delta.y * height) / diagonalSquared;
    const minScale = Math.min(1, minResizePixels / Math.sqrt(diagonalSquared));
    const maxScale = Math.min(spanX ? (1 - left) / spanX : Infinity, spanY ? (1 - top) / spanY : Infinity);
    const scale = clamp(1 + change, minScale, maxScale);
    if (scale === 1) return mark;
    return { ...mark, points: mark.points.map(point => ({
      x: clamp(left + (point.x - left) * scale), y: clamp(top + (point.y - top) * scale),
    })) };
  }
  return mark;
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

export function annotationPrompt(note: Pick<VisualNoteInput, 'source' | 'marks' | 'text'>, target?: string, language: 'zh-CN' | 'en' = 'zh-CN') {
  const english = language === 'en';
  const markLabels = english ? { rect: 'Rectangle', arrow: 'Arrow', pen: 'Stroke', text: 'Text' }
    : { rect: '矩形', arrow: '箭头', pen: '画笔', text: '文字' };
  const describe = (x: number, y: number) => Math.round(x * 100) + '%,' + Math.round(y * 100) + '%';
  const numberOf = (mark: VisualMark) => mark.type === 'text' ? undefined : mark.number;
  const numbered = note.marks.some(mark => numberOf(mark) !== undefined);
  const order = (mark: VisualMark) => numberOf(mark) ?? Number.MAX_SAFE_INTEGER;
  const arranged = numbered ? note.marks.toSorted((first, second) => order(first) - order(second)) : note.marks;
  const marks = arranged.map((mark, index) => {
    const bounds = markBounds(mark), end = mark.points[mark.points.length - 1];
    const label = markLabels[mark.type];
    const position = describe(bounds.left, bounds.top);
    const detail = mark.type === 'text' ? position
      : position + (english ? ' to ' : ' 至 ') + describe(bounds.right, bounds.bottom) +
        (mark.type === 'arrow' ? (english ? ', pointing to ' : '，箭头指向 ') + describe(end.x, end.y) : '');
    const number = numberOf(mark);
    const comment = mark.type !== 'text' ? mark.comment : undefined;
    const prefix = number !== undefined ? number + '. ' : numbered ? '• ' : (index + 1) + '. ';
    const notes = [markText(mark), comment].filter(Boolean).map(text => english ? ` “${text}”` : '「' + text + '」').join('');
    return prefix + label + ' ' + detail + notes;
  }).join('\n');
  return [target, note.source, note.text, marks].filter(Boolean).join('\n');
}
