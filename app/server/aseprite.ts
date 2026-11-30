import { inflateSync } from 'node:zlib';
import sharp from 'sharp';
import { AppError } from './config.ts';

type Layer = { visible: boolean; opacity: number; level: number; type: number };
type Cel = { layer: number; x: number; y: number; opacity: number; type: number; data: Buffer; z: number };
type Frame = { offset: number; chunks: number; end: number; duration: number };
const invalid = () => new AppError(422, '无法读取 Aseprite 文件。');

export function asepriteInfo(data: Buffer) {
  if (data.length < 144 || data.readUInt16LE(4) !== 0xa5e0 || data.readUInt32LE(0) !== data.length) throw invalid();
  const frameCount = data.readUInt16LE(6), width = data.readUInt16LE(8), height = data.readUInt16LE(10), depth = data.readUInt16LE(12);
  if (!width || !height || width * height > 8_388_608 || !frameCount || frameCount > 2000 || ![8,16,32].includes(depth)) throw invalid();
  const frames: Frame[] = [];
  let position = 128;
  for (let index = 0; index < frameCount; index++) {
    if (position + 16 > data.length || data.readUInt16LE(position + 4) !== 0xf1fa) throw invalid();
    const end = position + data.readUInt32LE(position);
    const count16 = data.readUInt16LE(position + 6);
    const chunks = count16 === 0xffff ? data.readUInt32LE(position + 12) : count16;
    if (end < position + 16 || end > data.length || chunks > (end - position - 16) / 6) throw invalid();
    frames.push({ offset: position + 16, end, chunks, duration: data.readUInt16LE(position + 8) || data.readUInt16LE(16) || 100 });
    position = end;
  }
  return { width, height, depth, frames };
}

export async function asepriteImage(data: Buffer, frameIndex = 0) {
  const { width, height, depth, frames } = asepriteInfo(data);
  if (!frames[frameIndex]) throw new AppError(404, '找不到该 Aseprite 帧。');
  const layers: Layer[] = [];
  const celsByFrame: Map<number, Cel>[] = [];
  const palette = Array.from({ length: 256 }, () => [0, 0, 0, 255]);
  const transparent = data[28];
  for (let index = 0; index <= frameIndex; index++) {
    const frame = frames[index];
    const cels = new Map<number, Cel>();
    for (let chunk = 0, pos = frame.offset; chunk < frame.chunks; chunk++) {
      if (pos + 6 > frame.end) throw invalid();
      const length = data.readUInt32LE(pos), kind = data.readUInt16LE(pos + 4);
      if (length < 6 || pos + length > frame.end) throw invalid();
      const value = data.subarray(pos + 6, pos + length);
      pos += length;
      if (kind === 0x2004 && value.length >= 16) {
        layers.push({ visible: Boolean(value.readUInt16LE(0) & 1), type: value.readUInt16LE(2),
          level: value.readUInt16LE(4), opacity: data.readUInt32LE(14) & 1 ? value[12] / 255 : 1 });
      }
      if (kind === 0x2005 && value.length >= 16) {
        const layer = value.readUInt16LE(0);
        cels.set(layer, { layer, x: value.readInt16LE(2), y: value.readInt16LE(4), opacity: value[6] / 255,
          type: value.readUInt16LE(7), z: value.readInt16LE(9), data: value.subarray(16) });
      }
      if (depth === 8 && kind === 0x2019 && value.length >= 20) {
        const first = value.readUInt32LE(4), last = value.readUInt32LE(8);
        for (let entry = first, offset = 20; entry <= last && entry < 256 && offset + 6 <= value.length; entry++) {
          const flag = value.readUInt16LE(offset);
          palette[entry] = Array.from(value.subarray(offset + 2, offset + 6));
          offset += 6;
          if ((flag & 1) && offset + 2 <= value.length) offset += 2 + value.readUInt16LE(offset);
        }
      }
      if (depth === 8 && (kind === 4 || kind === 11) && value.length >= 2) {
        let entry = 0, offset = 2;
        const packets = value.readUInt16LE(0);
        for (let packet = 0; packet < packets && offset + 2 <= value.length; packet++) {
          entry += value[offset++];
          const count = value[offset++] || 256;
          for (let item = 0; item < count && entry < 256 && offset + 3 <= value.length; item++, entry++, offset += 3) {
            const scale = kind === 11 ? 255 / 63 : 1;
            palette[entry] = [Math.round(value[offset] * scale), Math.round(value[offset + 1] * scale), Math.round(value[offset + 2] * scale), 255];
          }
        }
      }
    }
    celsByFrame.push(cels);
  }

  const canvas = Buffer.alloc(width * height * 4);
  const parents: Layer[] = [];
  const visibility = layers.map(layer => {
    parents.length = layer.level;
    const parent = parents[layer.level - 1];
    const inherited = { ...layer, visible: layer.visible && (!parent || parent.visible), opacity: layer.opacity * (parent?.opacity ?? 1) };
    if (layer.type === 1) parents[layer.level] = inherited;
    return inherited;
  });
  const cels = [...celsByFrame[frameIndex].values()].sort((left, right) => left.layer + left.z - right.layer - right.z);
  let decodedPixels = 0;
  for (const cel of cels) {
    const layer = visibility[cel.layer];
    if (!layer?.visible || layer.type !== 0) continue;
    let image = cel;
    let link = frameIndex;
    while (image.type === 1) {
      const target = image.data.length >= 2 ? image.data.readUInt16LE() : -1;
      const linked = target >= 0 && target < link ? celsByFrame[target]?.get(cel.layer) : undefined;
      if (!linked) throw invalid();
      image = linked;
      link = target;
    }
    if (![0, 2].includes(image.type) || image.data.length < 4) continue;
    const celWidth = image.data.readUInt16LE(), celHeight = image.data.readUInt16LE(2);
    decodedPixels += celWidth * celHeight;
    if (decodedPixels > 33_554_432) throw invalid();
    const stride = depth / 8;
    const expected = celWidth * celHeight * stride;
    if (!expected) continue;
    let raw: Buffer;
    try { raw = image.type === 2 ? inflateSync(image.data.subarray(4), { maxOutputLength: expected }) : image.data.subarray(4); }
    catch { throw invalid(); }
    if (raw.length !== expected) throw invalid();
    for (let y = Math.max(0, -cel.y); y < Math.min(celHeight, height - cel.y); y++) {
      for (let x = Math.max(0, -cel.x); x < Math.min(celWidth, width - cel.x); x++) {
        const source = (y * celWidth + x) * stride;
        const pixel = stride === 4 ? raw.subarray(source, source + 4) : stride === 2 ? [raw[source], raw[source], raw[source], raw[source + 1]]
          : raw[source] === transparent ? [0, 0, 0, 0] : palette[raw[source]];
        const alpha = pixel[3] * layer.opacity * cel.opacity / 255;
        if (!alpha) continue;
        const out = ((y + cel.y) * width + x + cel.x) * 4;
        const behind = canvas[out + 3] / 255 * (1 - alpha);
        const total = alpha + behind;
        for (let color = 0; color < 3; color++) canvas[out + color] = Math.round((pixel[color] * alpha + canvas[out + color] * behind) / total);
        canvas[out + 3] = Math.round(total * 255);
      }
    }
  }
  return sharp(canvas, { raw: { width, height, channels: 4 } }).png().toBuffer();
}
