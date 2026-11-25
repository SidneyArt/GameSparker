const assert = require('node:assert/strict');
const { createServer } = require('node:net');
const test = require('node:test');
const { workspaceClient } = require('../ssh-workspace.cjs');

async function observeLoopback(t) {
  let connections = 0;
  const server = createServer(socket => {
    connections++;
    socket.on('error', () => {});
    socket.end();
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { port: server.address().port, connections: () => connections };
}

test('disposing a workspace prevents SSH requests waiting for credentials from opening a tunnel', { timeout: 7000 }, async t => {
  const loopback = await observeLoopback(t);
  const reading = Promise.withResolvers();
  const finishRead = Promise.withResolvers();
  let reads = 0;
  const client = workspaceClient('ssh://127.0.0.1:' + loopback.port, async () => {
    reads++;
    reading.resolve();
    return finishRead.promise;
  });
  t.after(() => client.close());
  const request = client.request('/api/bootstrap', { signal: AbortSignal.timeout(3000) });
  await reading.promise;
  client.close();
  finishRead.resolve('');
  await assert.rejects(request, { name: 'AbortError' });
  await assert.rejects(client.request('/api/bootstrap'), { name: 'AbortError' });
  assert.equal(reads, 1);
  assert.equal(loopback.connections(), 0);
});

test('cancelling a catalog lookup stops it before pending credentials can open a tunnel', { timeout: 7000 }, async t => {
  const loopback = await observeLoopback(t);
  const reading = Promise.withResolvers();
  const finishRead = Promise.withResolvers();
  const client = workspaceClient('ssh://127.0.0.1:' + loopback.port, async () => {
    reading.resolve();
    return finishRead.promise;
  });
  t.after(() => client.close());
  const lookup = new AbortController();
  const catalog = client.catalog(lookup.signal);
  await reading.promise;
  lookup.abort();
  finishRead.resolve('');
  await assert.rejects(catalog, { name: 'AbortError' });
  assert.equal(loopback.connections(), 0);
});

const destination = process.env.GAMESPARKER_TEST_SSH_WORKSPACE;
test('independent desktop connections read the same SSH workspace and can reuse an idle connection', { skip: !destination }, async t => {
  const first = workspaceClient(destination);
  const second = workspaceClient(destination);
  t.after(() => { first.close(); second.close(); });
  const lookup = new AbortController();
  const cancelled = assert.rejects(first.catalog(lookup.signal), { name: 'AbortError' });
  lookup.abort();
  const [a, b] = await Promise.all([first.catalog(), second.catalog()]);
  await cancelled;
  assert.equal(a.hostname, b.hostname);
  assert.deepEqual(a.projects.map(p => p.id), b.projects.map(p => p.id));
  for (const client of [first, second]) {
    const response = await client.request('/api/hosts/service/agent-settings');
    assert.equal(response.status, 200);
    assert.ok(await response.json());
  }
  if (a.projects.length) {
    const path = '/api/projects/' + a.projects[0].id + '/conversations';
    const lists = await Promise.all([first, second].map(async client => {
      const response = await client.request(path);
      assert.equal(response.status, 200);
      return (await response.json()).map(item => item.id);
    }));
    assert.deepEqual(lists[0], lists[1]);
  }
});
