import assert from 'node:assert/strict';
import { test } from 'node:test';
import { api, apiList } from '../web/api.ts';

test('an abort while reading asset comments rejects instead of returning an object', async t => {
  const controller = new AbortController();
  const response = Response.json([]);
  t.mock.method(globalThis, 'fetch', async () => response);
  t.mock.method(response, 'json', async () => {
    controller.abort();
    throw controller.signal.reason;
  });

  await assert.rejects(api('/projects/test/assets/image/versions/current/comments', { signal: controller.signal }),
    { name: 'AbortError' });
});

test('an asset list rejects truncated JSON and a non-list response', async t => {
  const path = '/projects/test/assets/image/versions';
  const response = t.mock.method(globalThis, 'fetch', async () => new Response('['));
  await assert.rejects(apiList(path), /无法读取的响应/);

  response.mock.mockImplementation(async () => Response.json({ error: 'temporarily unavailable' }));
  await assert.rejects(apiList(path), /无法读取的响应/);

  response.mock.mockImplementation(async () => Response.json([{ id: 'current' }]));
  assert.deepEqual(await apiList(path), [{ id: 'current' }]);
});

test('the API accepts an empty successful response and preserves HTTP errors', async t => {
  const path = '/projects/test';
  const response = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 204 }));
  assert.equal(await api(path, { method: 'DELETE' }), undefined);

  response.mock.mockImplementation(async () => Response.json({ error: 'project unavailable' }, { status: 503 }));
  await assert.rejects(api(path), { message: 'project unavailable', cause: 503 });

  response.mock.mockImplementation(async () => new Response('Bad Gateway', { status: 502 }));
  await assert.rejects(api(path), { message: '请求失败（502）', cause: 502 });
});
