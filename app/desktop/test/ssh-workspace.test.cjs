const assert = require('node:assert/strict');
const test = require('node:test');
const { workspaceClient } = require('../ssh-workspace.cjs');

const destination = process.env.GAMESPARKER_TEST_SSH_WORKSPACE;
test('independent desktop connections read the same SSH workspace and can reuse an idle connection', { skip: !destination }, async t => {
  const first = workspaceClient(destination);
  const second = workspaceClient(destination);
  t.after(() => { first.close(); second.close(); });
  const [a, b] = await Promise.all([first.catalog(), second.catalog()]);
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
