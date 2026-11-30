import { execFile } from 'node:child_process';
import { extname } from 'node:path';
import { createGunzip, createZstdDecompress } from 'node:zlib';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { asepriteMime, maxMarkdownBytes, mediaFormats } from '../shared/media.ts';
import { maxWhiteboardBytes, parseWhiteboard, whiteboardMime } from '../shared/whiteboard.ts';
import { boardPixelLimit } from '../shared/whiteboard-generation.ts';
import { asepriteInfo } from './aseprite.ts';
import { AppError } from './config.ts';
import { inspectImage, maxImageBytes, sha256 } from './files.ts';
import type { FileObject } from './files.ts';
import { thumbnailQueue } from './thumbnail-queue.ts';

const execute = promisify(execFile);
const videoPosters = new Map<string, Buffer>();
const pendingPosters = new Map<string, { wanted: (() => boolean)[]; result: Promise<Buffer> }>();
const schedulePoster = thumbnailQueue(2);

export async function videoPoster(digest: string, mime: string, usePath: (render: (path: string) => Promise<Buffer>) => Promise<Buffer>,
  wanted = () => true) {
  const input = mime === 'video/mp4' ? 'mov' : mime === 'video/webm' ? 'matroska' : undefined;
  if (!input) throw new AppError(415, '此素材没有视频封面。');
  const cached = videoPosters.get(digest);
  if (cached) {
    videoPosters.delete(digest);
    videoPosters.set(digest, cached);
    return cached;
  }
  const pending = pendingPosters.get(digest);
  if (pending) {
    pending.wanted.push(wanted);
    return pending.result;
  }
  if (pendingPosters.size >= 32) throw new AppError(429, '视频封面正在生成，请稍后再试。');
  const clients = [wanted];
  const result = schedulePoster(() => {
    if (!clients.some(client => client())) throw new AppError(499, '视频封面请求已关闭。');
    return usePath(async path => {
      const { stdout } = await execute('ffmpeg', ['-nostdin', '-v', 'error', '-threads', '1',
        '-protocol_whitelist', 'file,pipe', '-f', input, '-i', path, '-map', '0:V:0', '-frames:v', '1',
        '-vf', 'scale=448:448:force_original_aspect_ratio=decrease', '-c:v', 'mjpeg', '-threads', '1', '-f', 'image2pipe', '-'],
      { encoding: 'buffer', timeout: 12_000, maxBuffer: 512 * 1024 }).catch(() => {
        throw new AppError(422, '无法读取视频的开头画面。');
      });
      if (!stdout.length) throw new AppError(422, '视频中没有可用于封面的画面。');
      return stdout;
    });
  }).then(poster => {
    videoPosters.set(digest, poster);
    if (videoPosters.size > 128) videoPosters.delete(videoPosters.keys().next().value!);
    return poster;
  }).finally(() => pendingPosters.delete(digest));
  pendingPosters.set(digest, { wanted: clients, result });
  return result;
}

function gltfDocument(source: string) {
  const document = JSON.parse(source);
  if (document?.asset?.version !== '2.0') return false;
  const resources = [...(document.buffers ?? []), ...(document.images ?? [])];
  if (resources.some(resource => resource.uri !== undefined && !/^data:[^,]*;base64,/i.test(resource.uri))) {
    throw new AppError(422, '请使用内嵌纹理和缓冲区的 glTF，或导出为 GLB 后导入。');
  }
  return Array.isArray(document.meshes) && document.meshes.length > 0;
}

function validMedia(bytes: Buffer, mime: string, unlimitedAssets: boolean) {
  const starts = (signature: string, offset = 0) => bytes.subarray(offset, offset + signature.length).toString('latin1') === signature;
  switch (mime) {
    case 'model/gltf-binary': {
      if (bytes.length < 20 || !starts('glTF') || bytes.readUInt32LE(4) !== 2 || bytes.readUInt32LE(8) !== bytes.length || !starts('JSON', 16)) return false;
      const end = 20 + bytes.readUInt32LE(12);
      return end <= bytes.length && gltfDocument(bytes.toString('utf8', 20, end));
    }
    case 'model/gltf+json': return gltfDocument(bytes.toString('utf8').replace(/^\uFEFF/, ''));
    case 'model/fbx': return starts('Kaydara FBX Binary  \x00\x1a\x00') || /(?:FBXHeaderExtension\s*:|FBXVersion\s*:)/.test(bytes.toString('utf8', 0, 4096));
    case 'model/obj': {
      const source = bytes.toString('utf8');
      return /^\s*v\s+[-+\d.]/m.test(source) && /^\s*[fl]\s+[-+\d]/m.test(source);
    }
    case 'model/stl': return (bytes.length >= 84 && bytes.readUInt32LE(80) > 0 && 84 + bytes.readUInt32LE(80) * 50 === bytes.length)
      || (starts('solid') && /facet normal[\s\S]+endsolid/.test(bytes.toString('utf8')));
    case 'audio/wav': return starts('RIFF') && starts('WAVE', 8);
    case 'audio/mpeg': return starts('ID3') || (bytes.length >= 4 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0 && (bytes[1] & 0x06) !== 0);
    case 'audio/ogg': return starts('OggS') && /OpusHead|vorbis|Speex/.test(bytes.toString('latin1', 0, 4096));
    case 'audio/flac': return starts('fLaC');
    case 'audio/mp4':
    case 'video/mp4': return starts('ftyp', 4);
    case 'video/webm': return starts('\x1a\x45\xdf\xa3') && bytes.toString('latin1', 0, 4096).includes('webm');
    case 'text/html': return bytes.length > 0 && !new TextDecoder('utf-8', { fatal: true }).decode(bytes).includes('\x00');
    case 'text/markdown': return !new TextDecoder('utf-8', { fatal: true }).decode(bytes).includes('\x00');
    case whiteboardMime:
      parseWhiteboard(new TextDecoder('utf-8', { fatal: true }).decode(bytes), unlimitedAssets);
      return true;
    default: return false;
  }
}

async function blenderHeader(bytes: Buffer) {
  if (bytes.length < 32) return false;
  const valid = (header: Buffer) => /^BLENDER(?:[-_][vV]\d{3}|\d{2}[-_]\d{2}[vV]\d{4})/.test(header.toString('ascii', 0, 32));
  const signature = bytes.readUInt32LE();
  const decoder = signature === 0xfd2fb528 ? createZstdDecompress() : (signature & 0xffff) === 0x8b1f ? createGunzip() : undefined;
  if (!decoder) return valid(bytes);
  try {
    decoder.end(bytes);
    let header = Buffer.alloc(0);
    for await (const chunk of decoder) {
      header = Buffer.concat([header, chunk.subarray(0, 32 - header.length)]);
      if (header.length === 32) return valid(header);
    }
    return false;
  } catch { return false; }
  finally { decoder.destroy(); }
}

export async function inspectMedia(bytes: Buffer, filename: string, unlimitedAssets = false): Promise<FileObject> {
  const extension = extname(filename).slice(1).toLowerCase();
  const format = Object.hasOwn(mediaFormats, extension) ? mediaFormats[extension as keyof typeof mediaFormats] : undefined;
  if (format?.[1] === asepriteMime) {
    if (!unlimitedAssets && bytes.length > maxImageBytes) throw new AppError(413, 'Aseprite 文件上限为 24 MiB。');
    const { width, height } = asepriteInfo(bytes);
    return { sha256: sha256(bytes), bytes: bytes.length, mime: asepriteMime, width, height, alpha: true };
  }
  if (format?.[1] === 'image/gif') {
    if (!unlimitedAssets && bytes.length > maxImageBytes) throw new AppError(413, '单张图片上限为 24 MiB。');
    try {
      const image = sharp(bytes, { animated: true, failOn: 'warning', limitInputPixels: boardPixelLimit });
      const { width, height, pageHeight, format: encoded, hasAlpha } = await image.metadata();
      if (encoded !== 'gif' || !width || !height || width * height > boardPixelLimit) throw new Error();
      await image.stats();
      return { sha256: sha256(bytes), bytes: bytes.length, mime: 'image/gif', width, height: pageHeight ?? height, alpha: Boolean(hasAlpha) };
    } catch { throw new AppError(422, '无法完整解码 GIF，请核对文件格式和尺寸。'); }
  }
  if (!format || format[0] === 'image') return inspectImage(bytes, unlimitedAssets);
  const [, mime, label] = format;
  const maximum = mime === 'text/markdown' ? maxMarkdownBytes : mime === whiteboardMime ? maxWhiteboardBytes : maxImageBytes;
  if (!unlimitedAssets && bytes.length > maximum) throw new AppError(413, `单个 ${label} 文件上限为 ${maximum / 1024 ** 2} MiB。`);
  try {
    if (mime === 'application/x-blender' ? await blenderHeader(bytes) : validMedia(bytes, mime, unlimitedAssets)) return { sha256: sha256(bytes), bytes: bytes.length, mime, width: 0, height: 0, alpha: false };
  } catch (error) {
    if (error instanceof AppError) throw error;
  }
  throw new AppError(422, `无法识别 ${label} 文件内容，请检查格式。`);
}

export function modelSceneTerms(bytes: Buffer, mime: string) {
  try {
    if (mime === 'model/gltf-binary' || mime === 'model/gltf+json') {
      const source = mime === 'model/gltf-binary' ? bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)) : bytes.toString('utf8');
      const model = JSON.parse(source) as { nodes?: { name?: string }[]; materials?: { name?: string }[]; animations?: { name?: string }[] };
      return [...model.nodes ?? [], ...model.materials ?? [], ...model.animations ?? []].map(item => item.name).filter(Boolean).join('、').slice(0, 1400);
    }
    if (mime === 'model/obj') return [...bytes.toString('utf8').matchAll(/^(?:o|g|usemtl)[ \t]+(.+)$/gm)].map(match => match[1]).join('、').slice(0, 1400);
  } catch {}
  return '';
}

export function readByteRange(header: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || !size || (!match[1] && !match[2])) return;
  const [, first, last] = match;
  if (!first) {
    const suffix = Number(last);
    if (!suffix) return;
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(first);
  const end = last ? Math.min(Number(last), size - 1) : size - 1;
  if (start < size && start <= end) return { start, end };
}
