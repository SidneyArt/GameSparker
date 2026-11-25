import assert from 'node:assert/strict';
import test from 'node:test';
import type { Project, ProjectHost } from '../shared/contracts.ts';
import {
  findProjectHost, loadProjectHosts, loadProjectListPreferences, moveProject, normalizeProjectHostDestination, projectHostEntries,
  projectHostId, removeProjectHost, saveProjectHost, storeProjectHosts,
  storeProjectListPreferences, visibleProjects,
} from '../web/project-hosts.ts';

function project(id: string, name: string, createdAt: string, host?: ProjectHost): Project {
  return { id, name, createdAt, tutorial: false, role: 'owner',
    ...(host && { location: { host, directory: '/assets', svnUrl: null } }) };
}

function memoryStorage(initial: Record<string, string> = {}) {
  const entries = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { entries.set(key, value); },
  };
}

test('host identities normalize supported SSH destinations and preserve distinctions in OpenSSH configuration', () => {
  assert.equal(normalizeProjectHostDestination(' ssh://Artist@render-host/ '), 'Artist@render-host');
  assert.equal(normalizeProjectHostDestination('ssh://Artist@render-host:0022/'), 'ssh://Artist@render-host:22');
  assert.equal(normalizeProjectHostDestination('Artist@2001:db8::1'), 'Artist@[2001:db8::1]');
  assert.notEqual(projectHostId({ kind: 'ssh', destination: 'RENDER-HOST' }), projectHostId({ kind: 'ssh', destination: 'render-host' }));
  assert.notEqual(projectHostId({ kind: 'ssh', destination: 'render-host' }), projectHostId({ kind: 'ssh', destination: 'ssh://render-host:22' }));
  for (const value of ['-F', 'ssh://user:secret@render-host', 'ssh://render-host:65536', 'ssh://render-host?arg=1', 'host name', '[::::]']) {
    assert.throws(() => normalizeProjectHostDestination(value), /SSH/);
  }
});

test('host registry migrates old SSH choices without bringing back forgotten hosts', () => {
  const storage = memoryStorage({
    'gamesparker-project-ssh-hosts': JSON.stringify(['render-host', 'ssh://render-host/', '-T', { destination: 'oldbox', name: '旧主机' }]),
  });
  const migrated = loadProjectHosts(storage);
  assert.deepEqual(migrated, [{ destination: 'render-host', name: 'render-host' }, { destination: 'oldbox', name: '旧主机' }]);
  const remembered = saveProjectHost(migrated, 'ssh://render-host/', '渲染机');
  storeProjectHosts(remembered, storage);
  assert.deepEqual(saveProjectHost(loadProjectHosts(storage), 'render-host'), remembered);
  storeProjectHosts(removeProjectHost(removeProjectHost(remembered, 'ssh:render-host'), 'ssh:oldbox'), storage);
  assert.deepEqual(loadProjectHosts(storage), []);
});

test('forgetting a host retains its project binding and makes its entry available to save again', () => {
  const remoteHost = { kind: 'ssh', destination: 'render-host' } as const;
  const projects = [
    project('remote', '远程工程', '2026-11-21', remoteHost),
    project('old', '旧工程', '2026-11-15'),
  ];
  const saved = saveProjectHost(saveProjectHost([], 'spare'), 'render-host', '渲染主机');
  const serviceAddress = 'studio.test:8770';
  assert.deepEqual(projectHostEntries(projects, saved, serviceAddress).map(({ id, name, projectCount }) => [id, name, projectCount]), [
    ['local', '本机', 0], ['ssh:spare', 'spare', 0], ['ssh:render-host', '渲染主机', 1], ['service', serviceAddress, 1],
  ]);
  const forgotten = removeProjectHost(saved, 'ssh:render-host');
  const derived = projectHostEntries(projects, forgotten, serviceAddress).find(entry => entry.id === 'ssh:render-host');
  assert.deepEqual(derived, { id: 'ssh:render-host', host: remoteHost, name: 'render-host', saved: false, projectCount: 1 });
  assert.equal(projects[0].location?.host, remoteHost);
  assert.equal(projectHostEntries(projects, saveProjectHost(forgotten, 'render-host'), serviceAddress).find(entry => entry.id === 'ssh:render-host')?.saved, true);
});

test('host filters retain the saved project order and discard obsolete settings', () => {
  const storage = memoryStorage();
  const local = { kind: 'local' } as const;
  const remote = { kind: 'ssh', destination: 'render-host' } as const;
  const projects = [
    project('a', 'Demo 10', '2026-11-21', local),
    project('b', 'Demo 2', '2026-11-20', remote),
    project('c', 'Demo 3', '2026-11-19', remote),
    project('d', 'Archived', '2026-11-18'),
  ];
  const defaults = loadProjectListPreferences(storage);
  assert.deepEqual(visibleProjects(projects, defaults).map(({ id }) => id), ['a', 'b', 'c', 'd']);
  const order = moveProject(projects, defaults.order, 'c', 'a', false);
  assert.deepEqual(order, ['c', 'a', 'b', 'd']);
  assert.deepEqual(moveProject(projects, order, 'c', 'b', true), ['a', 'b', 'c', 'd']);
  storeProjectListPreferences({ hostIds: ['local', 'ssh:render-host'], order, hiddenProjectIds: ['b', 'b'] }, storage);
  const saved = loadProjectListPreferences(storage);
  assert.deepEqual(saved.hiddenProjectIds, ['b']);
  assert.deepEqual(visibleProjects(projects, saved).map(({ id }) => id), ['c', 'a', 'b']);
  const legacy = loadProjectListPreferences(memoryStorage({
    'gamesparker-project-list': JSON.stringify({ hostIds: ['unassigned'], groupByHost: false, projectIds: ['b'], sort: 'name' }),
  }));
  assert.deepEqual(legacy, { hostIds: ['service'], order: [] });
  assert.deepEqual(visibleProjects(projects, legacy).map(({ id }) => id), ['d']);
  assert.deepEqual(visibleProjects(projects, { ...defaults, hostIds: ['local'] }).map(({ id }) => id), ['a']);
});

test('hosted projects and native SSH aliases share their host settings, counts and filter', () => {
  const ssh = (destination: string) => ({ kind: 'ssh' as const, destination });
  const projects = [
    project('remote', 'A', '2026-11-21', ssh('render-host')),
    project('alias', 'B', '2026-11-20', ssh('spark')),
    project('hosted', 'C', '2026-11-19'),
    project('local', 'D', '2026-11-18', { kind: 'local' }),
    project('other', 'E', '2026-11-17', ssh('other@render-host')),
  ];
  const hosts = projectHostEntries(projects, saveProjectHost([], 'spark', '渲染机'), 'studio.test:8770',
    { name: 'workstation', sshAliases: ['render-host', 'spark'] });
  assert.deepEqual(hosts.map(x => [x.name, x.projectCount]), [['本机', 1], ['渲染机', 3], ['other@render-host', 1]]);
  const previousGroup = findProjectHost(hosts, 'service')!;
  assert.equal(previousGroup, findProjectHost(hosts, 'ssh:render-host'));
  assert.deepEqual(visibleProjects(projects, { hostIds: [previousGroup.id], order: [] }, hosts)
    .map(x => x.id), ['remote', 'alias', 'hosted']);
});
