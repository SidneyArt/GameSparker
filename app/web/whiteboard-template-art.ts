import { GIFEncoder } from 'gifenc';
import type { WhiteboardPixelLevel } from '../shared/whiteboard.ts';
import type { BoardTemplateId } from './whiteboard-template-catalog.ts';
import { addGifFrame, boardCanvas, canvasBlob } from './whiteboard-media.ts';

type Context = CanvasRenderingContext2D;
type Point = readonly [number, number];
const starColors = ['#415a82', '#668db5', '#e4f6ff', '#66d6cb'];
const artPalettes = {
  characters: ['#142945', '#244562', '#57c3d3'], animation: ['#201e43', '#3f3263', '#d190ff'],
  terrain: ['#102e31', '#275445', '#82ca79'], objects: ['#2d253d', '#634955', '#f5bd76'],
  creatures: ['#3d2539', '#673852', '#f78e8c'], scenes: ['#18243e', '#433d66', '#ffb58b'],
  skins: ['#252241', '#534068', '#dca5f5'], effects: ['#282246', '#593d77', '#ff9474'],
};

function rectangle(c: Context, color: string, x: number, y: number, w: number, h: number) {
  c.fillStyle = color; c.fillRect(x, y, w, h);
}

function polygon(c: Context, color: string, points: Point[]) {
  c.fillStyle = color;
  const ys = points.map(point => point[1]);
  for (let y = Math.floor(Math.min(...ys)); y < Math.ceil(Math.max(...ys)); y++) {
    const crossings: number[] = [];
    for (let index = 0; index < points.length; index++) {
      const [ax, ay] = points[index], [bx, by] = points[(index + 1) % points.length];
      const row = y + 0.5;
      if ((ay <= row && row < by) || (by <= row && row < ay)) crossings.push(ax + (bx - ax) * (row - ay) / (by - ay));
    }
    crossings.sort((a, b) => a - b);
    for (let i = 0; i + 1 < crossings.length; i += 2) {
      const left = Math.round(crossings[i]);
      c.fillRect(left, y, Math.round(crossings[i + 1]) - left, 1);
    }
  }
}

function star(c: Context, x: number, y: number, color = '#e4f6ff') {
  rectangle(c, color, x - 2, y, 5, 1); rectangle(c, color, x, y - 2, 1, 5);
}

function clear(c: Context) { c.clearRect(0, 0, c.canvas.width, c.canvas.height); }

function explorer(c: Context, x: number, y: number, color: string, shade: string, phase = 0) {
  c.save(); c.translate(x, y);
  const stride = Math.round(Math.sin(phase * Math.PI / 6) * 5);
  const rise = Math.round(Math.abs(Math.sin(phase * Math.PI / 6)) * 2);
  const ink = '#101e35', bright = '#f4ecdc';
  polygon(c, ink, [[-7, -14], [-2, -11], [-3 + stride, 0], [-12 + stride, 0], [-12 + stride, -3], [-9, -5]]);
  polygon(c, ink, [[5, -14], [10, -11], [10 - stride, -3], [15 - stride, -3], [15 - stride, 0], [5 - stride, 0]]);
  rectangle(c, shade, -9 + stride, -5, 5, 3); rectangle(c, color, 7 - stride, -6, 4, 3);
  c.translate(0, -rise);
  polygon(c, ink, [[-8, -30], [6, -30], [14, -23], [16, -14], [10, -11], [9, -7], [-8, -7], [-10, -12], [-16, -15], [-13, -23]]);
  polygon(c, shade, [[-7, -27], [7, -27], [10, -22], [9, -11], [-7, -10], [-11, -19]]);
  polygon(c, color, [[-8, -25], [6, -27], [10, -21], [5, -17], [-7, -17], [-11, -20]]);
  rectangle(c, bright, -4, -24, 8, 2); rectangle(c, '#f1ad6e', 1, -20, 4, 2);
  rectangle(c, shade, -14, -20, 3, 7); rectangle(c, color, 11, -20, 3, 6);
  rectangle(c, '#456078', -5, -13, 11, 3);
  polygon(c, ink, [[-11, -40], [-5, -45], [6, -45], [12, -40], [14, -31], [9, -26], [-9, -26], [-14, -31], [-14, -37]]);
  polygon(c, bright, [[-10, -38], [-3, -43], [5, -43], [11, -38], [12, -32], [7, -28], [-8, -28], [-12, -32]]);
  polygon(c, '#274964', [[-9, -37], [7, -37], [10, -34], [8, -29], [-7, -29], [-11, -33]]);
  polygon(c, '#5fbbc6', [[-8, -36], [1, -36], [-2, -34], [-8, -34]]);
  rectangle(c, '#aacdc9', 3, -35, 3, 1); rectangle(c, color, -14, -35, 3, 5); rectangle(c, shade, 11, -35, 2, 4);
  rectangle(c, '#f6cd7f', 2, -45, 1, 2); star(c, 18, -28, '#fbce9a');
  c.restore();
}

function terrain(c: Context, x: number, y: number, dusk: boolean) {
  c.save(); c.translate(x, y);
  rectangle(c, dusk ? '#493459' : '#254b4b', 0, 1, 112, 65);
  if (dusk) {
    polygon(c, '#ffb78b', [[72, 8], [88, 8], [94, 13], [94, 23], [86, 30], [72, 30], [65, 23], [65, 14]]);
    rectangle(c, '#f08e82', 61, 23, 38, 2); rectangle(c, '#de767c', 59, 27, 41, 1);
    polygon(c, '#5e4264', [[0, 36], [13, 18], [22, 22], [37, 10], [56, 32], [65, 20], [84, 31], [101, 19], [112, 28], [112, 62], [0, 62]]);
    polygon(c, '#383753', [[0, 40], [18, 26], [31, 34], [49, 24], [69, 36], [83, 26], [99, 36], [112, 31], [112, 66], [0, 66]]);
  } else {
    polygon(c, '#3c7957', [[0, 16], [23, 8], [51, 11], [68, 1], [103, 9], [112, 21], [112, 67], [0, 67]]);
    polygon(c, '#65a56a', [[0, 16], [23, 8], [51, 11], [68, 1], [103, 9], [111, 18], [86, 24], [83, 40], [52, 50], [13, 54], [0, 49]]);
  }
  polygon(c, dusk ? '#9b647d' : '#376d89', [[0, 46], [25, 41], [46, 46], [61, 42], [85, 45], [112, 39], [112, 52], [89, 57], [66, 52], [48, 59], [28, 53], [0, 63]]);
  polygon(c, dusk ? '#e08c85' : '#5599ad', [[3, 49], [24, 43], [46, 48], [60, 44], [85, 46], [110, 42], [86, 51], [65, 48], [48, 55], [26, 49]]);
  const tree = dusk ? ['#182436', '#27344a', '#35475a'] : ['#1c4a4a', '#386c56', '#86ba72'];
  for (let i = 0; i < 19; i++) {
    const x = (i * 37 + 4) % 112, y = (i * 13) % 28 + (i % 3 ? 29 : 48);
    if (x > 32 && x < 70 && y < 53) continue;
    polygon(c, tree[0], [[x, y - 10], [x + 5, y - 2], [x + 7, y + 2], [x - 6, y + 2], [x - 5, y - 3]]);
    rectangle(c, tree[1], x - 3, y - 2, 6, 2); rectangle(c, tree[2], x - 1, y - 5, 2, 2);
  }
  polygon(c, '#432d38', [[42, 38], [66, 33], [76, 43], [70, 55], [46, 57], [42, 49]]);
  polygon(c, '#b17561', [[44, 47], [60, 43], [73, 45], [70, 54], [47, 56]]);
  polygon(c, '#673d4d', [[39, 44], [54, 34], [68, 32], [77, 41], [59, 47], [45, 49]]);
  polygon(c, '#d97e68', [[42, 42], [54, 35], [68, 33], [72, 37], [56, 43], [46, 46]]);
  rectangle(c, '#ffe49a', 51, 49, 4, 3); rectangle(c, '#2f2c41', 61, 47, 5, 8);
  c.restore();
}

function gem(c: Context, x: number, y: number, color = '#7ae0eb') {
  c.save(); c.translate(x, y);
  polygon(c, '#292f55', [[-21, -8], [-12, -19], [14, -19], [22, -8], [23, -4], [1, 19], [-2, 19], [-23, -5]]);
  polygon(c, color, [[-20, -7], [-12, -16], [12, -16], [20, -7], [0, 16]]);
  polygon(c, '#bceef1', [[-17, -7], [-10, -14], [-5, -7], [5, -7], [10, -14], [17, -7]]);
  polygon(c, '#507cb6', [[-19, -5], [-6, -5], [0, 14]]); polygon(c, '#4882b7', [[6, -5], [19, -5], [0, 14]]);
  polygon(c, '#ebfaff', [[-4, -5], [5, -5], [0, 10]]); star(c, 17, -13, '#fff1c4');
  c.restore();
}

function fox(c: Context, x: number, y: number) {
  c.save(); c.translate(x, y);
  polygon(c, '#2e1e35', [[-17, -6], [-30, -12], [-41, -29], [-29, -25], [-17, -21], [-7, -19], [6, -28], [14, -28], [18, -41], [22, -34], [27, -38], [30, -27], [39, -19], [33, -12], [18, -9], [11, 3], [4, 3], [5, -9], [-3, -9], [-8, 3], [-16, 3], [-14, -6]]);
  polygon(c, '#b65659', [[-33, -23], [-18, -20], [-5, -17], [7, -25], [19, -25], [27, -34], [29, -23], [36, -19], [31, -14], [17, -10], [10, -2], [6, -2], [8, -13], [-8, -11], [-13, -8], [-26, -14]]);
  polygon(c, '#ef9b70', [[-28, -21], [-15, -20], [-2, -16], [8, -24], [16, -24], [19, -35], [22, -27], [27, -30], [29, -22], [34, -19], [29, -18], [16, -16], [4, -10], [-6, -12], [-17, -13]]);
  polygon(c, '#ffe0b0', [[9, -23], [15, -22], [22, -17], [30, -18], [32, -16], [29, -13], [20, -12], [11, -8], [12, -15]]);
  polygon(c, '#ffd0a0', [[-37, -26], [-29, -22], [-23, -17], [-31, -18]]);
  rectangle(c, '#291f31', 24, -22, 3, 2); rectangle(c, '#fbe9bd', 24, -22, 1, 1); rectangle(c, '#312235', 34, -19, 2, 2);
  c.restore();
}

function effect(c: Context, x: number, y: number, phase: number, blue: boolean) {
  c.save(); c.translate(x, y);
  const r = Math.max(1, Math.round(13 * Math.sin(Math.PI * (phase + 1) / 14)));
  const outer = blue ? '#2e51a8' : '#a33357', mid = blue ? '#3d9ed0' : '#f67153';
  const inner = blue ? '#77f1ee' : '#ffbf67', core = '#fff6d5';
  if (phase < 10) {
    for (let j = 0; j < 4; j++) {
      const d = Math.max(1, Math.round(r * (1 - j * .23)));
      polygon(c, [outer, mid, inner, core][j], [[-d, -d / 2], [-d / 3, -d], [d / 2, -d], [d, -d / 2], [d, d / 3],
        [d / 2, d], [-d / 2, d], [-d, d / 3]]);
    }
    polygon(c, inner, [[-r / 2, r / 2], [0, r / 3], [r * .7, -r / 2], [r * .6, 0], [r / 4, r * .6], [-r / 4, r * .7]]);
  }
  for (let i = 0; i < 8; i++) {
    const angle = (i / 4 + phase / 9) * Math.PI;
    const distance = r + 3 + (i % 3) * 2 + Math.max(0, phase - 8);
    const px = Math.round(Math.cos(angle) * distance), py = Math.round(Math.sin(angle) * distance);
    if (phase < i - 2 || phase > 9 && i % 3 === 0) continue;
    rectangle(c, i % 2 ? mid : inner, px, py, i % 3 === 0 ? 3 : 2, 2);
  }
  c.restore();
}

function art(c: Context, category: BoardTemplateId, phase = 3) {
  if (category === 'characters') {
    c.save(); c.translate(58, 57); c.scale(1.18, 1.18); explorer(c, 0, 0, '#60d5c7', '#2c737f', 0); c.restore();
    c.save(); c.translate(22, 53); c.scale(.64, .64); explorer(c, 0, 0, '#769fd2', '#405b92', 1); c.restore();
    c.save(); c.translate(90, 47); c.scale(.56, .56); explorer(c, 0, 0, '#87adca', '#425b86', 0); c.restore();
  } else if (category === 'animation') {
    c.save(); c.scale(.8, .8);
    for (let i = 0; i < 3; i++) explorer(c, 24 + 44 * i, 66 - (i % 2) * 8, '#bd92eb', '#67539e', 2 + i * 3);
    c.restore();
  } else if (category === 'terrain' || category === 'scenes') terrain(c, 0, 0, category === 'scenes');
  else if (category === 'creatures') {
    fox(c, 62, 55); c.save(); c.translate(24, 48); c.scale(.48, .48); fox(c, 0, 0); c.restore();
  } else if (category === 'objects') {
    gem(c, 61, 31); c.save(); c.translate(93, 48); c.scale(.45, .45); gem(c, 0, 0, '#f9ca8e'); c.restore();
    polygon(c, '#31233a', [[14, 25], [24, 25], [24, 34], [31, 42], [31, 51], [27, 56], [12, 56], [7, 51], [7, 42], [14, 34]]);
    polygon(c, '#e29268', [[16, 32], [22, 32], [22, 38], [28, 43], [29, 50], [25, 53], [14, 53], [9, 49], [11, 42], [16, 38]]);
    rectangle(c, '#fff3b5', 13, 28, 12, 4); rectangle(c, '#ffd08d', 13, 44, 4, 5); star(c, 37, 29, '#fff3b5');
  } else if (category === 'skins') {
    explorer(c, 26, 55, '#69d9c7', '#2d7b8b'); explorer(c, 85, 55, '#e4a3df', '#97618c');
    polygon(c, '#fce8ac', [[44, 35], [59, 35], [59, 30], [68, 37], [59, 44], [59, 39], [44, 39]]);
  } else {
    effect(c, 55, 34, phase + 2, false); effect(c, 21, 24, 1, true); effect(c, 92, 46, 7, true);
    star(c, 84, 14, '#ebc2ef');
  }
}

const covers = new Map<BoardTemplateId, string>();
export function templateCover(category: BoardTemplateId) {
  const cached = covers.get(category);
  if (cached) return cached;
  const { canvas, context: c } = boardCanvas(112, 64);
  const [dark, mid, accent] = artPalettes[category];
  rectangle(c, dark, 0, 0, 112, 64);
  polygon(c, mid, [[0, 57], [30, 33], [70, 33], [112, 58], [112, 64], [0, 64]]);
  polygon(c, mid, [[35, 14], [49, 6], [72, 8], [86, 18], [86, 35], [74, 49], [51, 51], [35, 42], [29, 26]]);
  for (let i = 0; i < 25; i++) rectangle(c, starColors[i % 4], (i * 53 + 9) % 111, (i * 19 + 6) % 49, 1, 1);
  star(c, 15, 11, accent); star(c, 96, 16, accent);
  art(c, category);
  const url = canvas.toDataURL('image/png'); covers.set(category, url); return url;
}

export async function templateExamples(category: BoardTemplateId, level: WhiteboardPixelLevel) {
  if (category !== 'effects' && category !== 'animation') {
    const { canvas, context } = boardCanvas(112, 64);
    art(context, category);
    return [{ blob: await canvasBlob(canvas), width: canvas.width, height: canvas.height, gif: false }];
  }
  const scale = level === 'coarse' ? .5 : level === 'detailed' ? 2 : 1;
  const size = Math.round(64 * scale);
  const { canvas: frame, context: c } = boardCanvas(size, size, true);
  const { canvas: sheet, context: grid } = boardCanvas(size * 4, size * 3);
  const gif = GIFEncoder();
  for (let i = 0; i < 12; i++) {
    clear(c); c.save(); c.scale(scale, scale);
    if (category === 'effects') effect(c, 32, 30, i, true);
    else explorer(c, 31, 54, '#bd92eb', '#67539e', i);
    c.restore();
    grid.drawImage(frame, i % 4 * size, Math.floor(i / 4) * size);
    addGifFrame(gif, c.getImageData(0, 0, size, size), 100);
  }
  gif.finish();
  return [{ blob: await canvasBlob(sheet), width: sheet.width, height: sheet.height, gif: false },
    { blob: new Blob([gif.bytes()], { type: 'image/gif' }), width: size, height: size, gif: true }];
}
