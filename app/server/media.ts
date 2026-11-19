import { extname } from 'node:path';
import { asepriteMime, maxMarkdownBytes, mediaFormats } from '../shared/media.ts';
import { asepriteInfo } from './aseprite.ts';
import { AppError } from './config.ts';
import { inspectImage, maxImageBytes, sha256 } from './files.ts';
import type { FileObject } from './files.ts';

function gltfDocument(source: string) {
  const document = JSON.parse(source);
  if (document?.asset?.version !== '2.0') return false;
  const resources = [...(document.buffers ?? []), ...(document.images ?? [])];
  if (resources.some(resource => resource.uri !== undefined && !/^data:[^,]*;base64,/i.test(resource.uri))) {
    throw new AppError(422, '请使用内嵌纹理和缓冲区的 glTF，或导出为 GLB 后导入。');
  }
  return Array.isArray(document.meshes) && document.meshes.length > 0;
}

function validMedia(bytes: Buffer, mime: string) {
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
    case 'text/markdown': return !new TextDecoder('utf-8', { fatal: true }).decode(bytes).includes('\x00');
    default: return false;
  }
}

export async function inspectMedia(bytes: Buffer, filename: string): Promise<FileObject> {
  const extension = extname(filename).slice(1).toLowerCase();
  const format = Object.hasOwn(mediaFormats, extension) ? mediaFormats[extension as keyof typeof mediaFormats] : undefined;
  if (format?.[1] === asepriteMime) {
    if (bytes.length > maxImageBytes) throw new AppError(413, 'Aseprite 文件上限为 24 MiB。');
    const { width, height } = asepriteInfo(bytes);
    return { sha256: sha256(bytes), bytes: bytes.length, mime: asepriteMime, width, height, alpha: true };
  }
  if (!format || format[0] === 'image') return inspectImage(bytes);
  const [, mime, label] = format;
  const maximum = mime === 'text/markdown' ? maxMarkdownBytes : maxImageBytes;
  if (bytes.length > maximum) throw new AppError(413, `单个 ${label} 文件上限为 ${maximum / 1024 ** 2} MiB。`);
  try {
    if (validMedia(bytes, mime)) return { sha256: sha256(bytes), bytes: bytes.length, mime, width: 0, height: 0, alpha: false };
  } catch (error) {
    if (error instanceof AppError) throw error;
  }
  throw new AppError(422, `无法识别 ${label} 文件内容，请检查格式。`);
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
