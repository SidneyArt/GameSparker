const assert = require('node:assert/strict');
const test = require('node:test');
const { normalizeSshDestination } = require('../project-ssh.cjs');

test('SSH project destinations retain aliases, users, ports, and IPv6 addresses', () => {
  assert.equal(normalizeSshDestination(' deployment_host '), 'deployment_host');
  assert.equal(normalizeSshDestination('ssh://artist@deployment_host/'), 'artist@deployment_host');
  assert.equal(normalizeSshDestination('ssh://artist@deployment_host:2222'), 'ssh://artist@deployment_host:2222');
  assert.equal(normalizeSshDestination('2001:db8::1'), '[2001:db8::1]');
  assert.equal(normalizeSshDestination('ssh://artist@[2001:db8::1]:22'), 'ssh://artist@[2001:db8::1]:22');
});

test('SSH project destinations reject OpenSSH options and URI credentials', () => {
  for (const target of ['-host', 'artist@-host', '-o ProxyCommand=x', 'artist @host', 'artist@@host',
    'ssh://artist:secret@host', 'ssh://host/path', 'ssh://host#fragment', 'ssh://host?daemonPort=1',
    'ssh://host:0', 'ssh://host:65536', 'ssh://host/%00', 'ssh://[0000:::a]:22', null]) {
    assert.throws(() => normalizeSshDestination(target), /SSH 主机/);
  }
});
