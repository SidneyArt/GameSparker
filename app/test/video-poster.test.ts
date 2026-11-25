import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { videoPoster } from '../server/media.ts';

test('video posters share a source read before it begins and use cached output on later requests', async () => {
  const digest = randomUUID();
  const finished = Promise.withResolvers<void>();
  const poster = Buffer.from('poster bytes');
  let reads = 0;
  const usePath = async () => {
    reads++;
    await finished.promise;
    return poster;
  };
  const first = videoPoster(digest, 'video/mp4', usePath);
  const duplicate = videoPoster(digest, 'video/mp4', usePath);
  assert.equal(reads, 1);
  finished.resolve();
  assert.deepEqual(await Promise.all([first, duplicate]), [poster, poster]);
  assert.equal(await videoPoster(digest, 'video/mp4', usePath), poster);
  assert.equal(reads, 1);
});

test('video poster generation can retry after its source fails to load', async () => {
  const digest = randomUUID();
  await assert.rejects(videoPoster(digest, 'video/mp4', async () => { throw new Error('source unavailable'); }),
    /source unavailable/);
  const poster = Buffer.from('replacement poster');
  assert.equal(await videoPoster(digest, 'video/mp4', async () => poster), poster);
});
