import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { mkdtempDisposable, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { trimMedia } from '../server/media-trim.ts';

const execute = promisify(execFile);
const ffmpegAvailable = ['ffmpeg', 'ffprobe'].every(command => spawnSync(command, ['-version']).status === 0);

test('quick trim reads streaming WebM and preserves its alpha and audio', { skip: !ffmpegAvailable }, async () => {
  await using fixture = await mkdtempDisposable(join(tmpdir(), 'gamesparker-media-trim-'));
  for (const decoder of ['libvpx', 'libvpx-vp9']) {
    const source = join(fixture.path, decoder + '-source.webm');
    await execute('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i',
      'color=black:s=64x32:r=20,format=yuva420p,geq=lum=81:cb=90:cr=240:a=if(lt(X\\,32)\\,255\\,0)',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '1',
      '-c:v', decoder, '-pix_fmt', 'yuva420p', '-auto-alt-ref', '0', '-c:a', 'libopus', '-live', '1', source]);
    const { stdout: originalDuration } = await execute('ffprobe', ['-v', 'error', '-show_entries', 'format=duration',
      '-of', 'default=nokey=1:noprint_wrappers=1', source]);
    assert.equal(originalDuration.trim(), 'N/A');

    const clipped = join(fixture.path, decoder + '-clipped.webm');
    await writeFile(clipped, await trimMedia(source, 'video/webm', .2, .7, decoder === 'libvpx' ? Infinity : 1024 * 1024));
    const { stdout: info } = await execute('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_name',
      '-of', 'json', clipped]);
    const { format, streams } = JSON.parse(info);
    assert(Math.abs(Number(format.duration) - .5) < .06);
    assert.deepEqual(streams.map((stream: { codec_name: string }) => stream.codec_name), ['vp9', 'opus']);

    const { stdout: frame } = await execute('ffmpeg', ['-v', 'error', '-c:v', 'libvpx-vp9', '-i', clipped,
      '-frames:v', '1', '-vf', 'alphaextract', '-f', 'rawvideo', '-'], { encoding: 'buffer' });
    assert(frame[16 * 64 + 16] > 240, 'foreground remains opaque');
    assert(frame[16 * 64 + 48] < 16, 'background remains transparent after decoding');
  }
});
