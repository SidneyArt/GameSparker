import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const base = process.env.GAMESPARKER_TEST_URL ?? 'http://127.0.0.1:18870';
const token = process.env.GAMESPARKER_TEST_TOKEN;
const root = '/api/projects/' + randomUUID();
const delivery = root + '/deliveries/' + randomUUID();

for (const [method, path] of [
  ['GET', root + '/deliveries'], ['POST', root + '/deliveries'], ['GET', delivery + '/zip'],
  ['POST', delivery + '/verify'], ['POST', root + '/import-package/check'], ['POST', root + '/import-package'],
]) {
  const response = await fetch(base + path, {
    method, headers: token ? { Authorization: 'Bearer ' + token } : {},
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(response.status, 404, method + ' ' + path);
}
console.log('Verified private workspaces have no team delivery or ZIP import endpoints.');
