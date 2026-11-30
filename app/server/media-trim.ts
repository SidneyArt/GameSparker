import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { hasMinimumClipDuration } from '../shared/media.ts';
import { AppError } from './config.ts';

const execute = promisify(execFile);
const formats: Readonly<Record<string, { input: string; output?: string; video?: boolean; codec: string[] }>> = {
  'audio/wav': { input: 'wav', codec: ['-c:a', 'pcm_s16le'] },
  'audio/mpeg': { input: 'mp3', codec: ['-c:a', 'libmp3lame', '-q:a', '2'] },
  'audio/ogg': { input: 'ogg', codec: ['-c:a', 'libopus', '-b:a', '128k'] },
  'audio/flac': { input: 'flac', codec: ['-c:a', 'flac'] },
  'audio/mp4': { input: 'mov', output: 'mp4', codec: ['-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart'] },
  'video/mp4': { input: 'mov', output: 'mp4', video: true, codec: [
    '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-preset', 'veryfast', '-crf', '19', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart',
  ] },
  'video/webm': { input: 'matroska', output: 'webm', video: true, codec: [
    '-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '23', '-deadline', 'good', '-cpu-used', '4', '-c:a', 'libopus', '-b:a', '128k',
  ] },
};
const common = ['-v', 'error', '-protocol_whitelist', 'file,pipe'];
let activeTrims = 0;

async function probeDuration(file: string, format: string) {
  const { stdout } = await execute('ffprobe', [...common, '-f', format, '-show_entries', 'format=duration',
    '-of', 'default=nokey=1:noprint_wrappers=1', file], { timeout: 10_000, maxBuffer: 64 * 1024 });
  return Number(stdout.trim());
}

async function probeWebm(file: string) {
  const { stdout } = await execute('ffprobe', [...common, '-f', 'matroska', '-select_streams', 'V:0',
    '-show_entries', 'format=duration:stream=codec_name:stream_tags=alpha_mode', '-of', 'json', file],
  { timeout: 10_000, maxBuffer: 64 * 1024 });
  const data = JSON.parse(stdout) as { format?: { duration?: string }; streams?: { codec_name?: string; tags?: Record<string, string> }[] };
  const stream = data.streams?.[0];
  const alpha = Object.entries(stream?.tags ?? {}).some(([key, value]) => key.toLowerCase() === 'alpha_mode' && value === '1');
  const decoder = alpha && stream?.codec_name === 'vp9' ? 'libvpx-vp9' : alpha && stream?.codec_name === 'vp8' ? 'libvpx' : undefined;
  return { duration: Number(data.format?.duration), decoder };
}

export async function readMediaInfo(file: string, mime: string, signal: AbortSignal) {
  const format = formats[mime];
  if (!format) return;
  try {
    const { stdout } = await execute('ffprobe', [...common, '-f', format.input, '-show_entries',
      'format=duration:stream=codec_type,codec_name,width,height,sample_rate,channels', '-of', 'json', file],
    { signal, timeout: 8000, maxBuffer: 64 * 1024 });
    const { format: properties, streams = [] } = JSON.parse(stdout) as { format?: { duration?: string }; streams?: unknown[] };
    const durationSeconds = Number(properties?.duration);
    return { durationSeconds: Number.isFinite(durationSeconds) ? durationSeconds : undefined, streams: streams.slice(0, 8) };
  } catch {
    signal.throwIfAborted();
    return undefined;
  }
}

export async function trimMedia(file: string, mime: string, start: number, end: number, limit: number) {
  const format = formats[mime];
  if (!format) throw new AppError(422, '此文件格式暂不支持快速剪辑。');
  if (activeTrims >= 2) throw new AppError(429, '剪辑服务正在处理其他素材，请稍后重试。');
  activeTrims++;
  let directory: string | undefined;
  try {
    const streams = format.video ? ['-map', '0:V:0', '-map', '0:a:0?'] : ['-map', '0:a:0'];
    const webm = mime === 'video/webm' ? await probeWebm(file) : undefined;
    let duration = webm ? webm.duration : await probeDuration(file, format.input);
    let input = file;
    if (webm && (!Number.isFinite(duration) || duration <= 0)) {
      // WebM recorded by the browser may have packets without a duration or seek index in its header.
      directory = await mkdtemp(join(tmpdir(), 'gamesparker-trim-'));
      input = join(directory, 'indexed.webm');
      await execute('ffmpeg', ['-nostdin', ...common, '-f', format.input, '-i', file,
        ...streams, '-c', 'copy', '-f', 'webm', input], { timeout: 30_000, maxBuffer: 256 * 1024 });
      duration = await probeDuration(input, format.input);
    }
    if (!Number.isFinite(duration) || duration <= 0) throw new AppError(422, '无法读取原文件的播放时长。');
    const outPoint = Math.min(end, duration);
    if (end > duration + .04 || !hasMinimumClipDuration(start, outPoint)) throw new AppError(422, '请在原文件时长内选择至少 0.05 秒的片段。');
    const length = outPoint - start;
    directory ??= await mkdtemp(join(tmpdir(), 'gamesparker-trim-'));
    const output = join(directory, 'clip');
    const decoder = webm?.decoder ? ['-c:v', webm.decoder] : [];
    const pixelFormat = webm?.decoder ? ['-pix_fmt', 'yuva420p'] : [];
    const sizeLimit = Number.isFinite(limit) ? ['-fs', String(limit + 1024 ** 2)] : [];
    await execute('ffmpeg', ['-nostdin', ...common, '-threads', '2', '-ss', start.toFixed(3), '-f', format.input, ...decoder, '-i', input,
      '-t', length.toFixed(3), ...streams, '-map_metadata', '-1', '-map_chapters', '-1', ...format.codec, ...pixelFormat, '-threads', '2',
      '-fflags', '+bitexact', ...sizeLimit, '-f', format.output ?? format.input, output],
    { timeout: 90_000, maxBuffer: 256 * 1024 });
    const info = await stat(output);
    if (info.size > limit) throw new AppError(413, '剪辑结果超过文件大小上限，请缩短片段。');
    const clipped = await probeDuration(output, format.output === 'webm' ? 'matroska' : format.input);
    if (!Number.isFinite(clipped) || clipped <= 0) throw new AppError(422, '这段范围没有可播放的内容。');
    return await readFile(output);
  } catch (cause) {
    if (cause instanceof AppError) throw cause;
    const error = cause as NodeJS.ErrnoException & { killed?: boolean };
    if (error.code === 'ENOENT') throw new AppError(503, '工作区需要 FFmpeg 和 FFprobe 才能快速剪辑。');
    if (error.killed) throw new AppError(504, '处理此片段超时，请缩短范围后重试。');
    throw new AppError(422, '无法剪辑此文件，请检查素材是否可以正常播放。');
  } finally {
    activeTrims--;
    if (directory) await rm(directory, { recursive: true, force: true });
  }
}
