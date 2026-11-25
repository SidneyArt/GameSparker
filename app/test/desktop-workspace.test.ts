import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { Gallery, Project } from '../shared/contracts.ts';
import { openDesktopDatabase } from '../server/database.ts';

type RequestHandler = (request: Request) => Promise<Response>;
type ProjectHosts = Map<string, { request(path: string, request: Request): Promise<Response> }>;
const nodeProcess = {
  fork(entry: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) {
    const child = fork(entry, args, { cwd: options.cwd, env: options.env, execArgv: [], stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    return Object.assign(child, { postMessage: () => { if (child.connected) child.disconnect(); } });
  },
};
const { localWorkspaceUrl, startLocalWorkspace } = createRequire(import.meta.url)('../desktop/workspace-service.cjs') as {
  localWorkspaceUrl: URL;
  startLocalWorkspace(app: { isPackaged: false; getPath: () => string }, utilityProcess: typeof nodeProcess): Promise<{
    connect(session: { protocol: { handle(scheme: string, handler: RequestHandler): void } }): void;
    projectHosts: ProjectHosts;
    stop(): Promise<void>;
    exited: Promise<number | null>;
  }>;
};

async function withWorkspace(profile: string,
  run: (request: (path: string, init?: RequestInit) => Promise<Response>, hosts: ProjectHosts) => Promise<void>) {
  const service = await startLocalWorkspace({ isPackaged: false, getPath: () => profile }, nodeProcess);
  try {
    let respond: RequestHandler | undefined;
    service.connect({ protocol: { handle(scheme, handler) {
      assert.equal(scheme, 'https');
      respond = handler;
    } } });
    assert.ok(respond);
    const request = respond;
    await run((path, init) => {
      const headers = new Headers(init?.headers);
      headers.set('Connection', 'close');
      return request(new Request(new URL(path, localWorkspaceUrl), { signal: AbortSignal.timeout(10_000), ...init, headers }));
    }, service.projectHosts);
  } finally {
    await service.stop();
  }
  assert.equal(await service.exited, 0);
}


test('closing an SSH request does not raise a protocol handler error', { timeout: 30_000 }, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'gamesparker-workspace-cancel-'));
  try {
    await withWorkspace(profile, async (request, hosts) => {
      const host = 'fixture.gamesparker-ssh.invalid';
      const url = 'https://' + host + '/api/bootstrap';
      hosts.set(host, { request: async () => { throw new DOMException('Workspace closed', 'AbortError'); } });
      assert.equal((await request(url)).status, 503);

      const failure = new Error('SSH transport failed');
      hosts.set(host, { request: async () => { throw failure; } });
      await assert.rejects(request(url), error => error === failure);
    });
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});

test('the desktop retains user projects and assets after restart without enforcing an old storage ceiling', { timeout: 60_000 }, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'gamesparker-workspace-test-'));
  const media = new URL('./fixtures/media/', import.meta.url);
  const importAsset = async (request: (path: string, init?: RequestInit) => Promise<Response>, id: string, filename: string) => {
    const query = new URLSearchParams({ operationId: randomUUID(), filename });
    const response = await request(`/api/projects/${id}/assets?${query}`, {
      method: 'POST', headers: { 'Content-Type': 'image/png', Origin: localWorkspaceUrl.origin },
      body: new Uint8Array(await readFile(new URL(filename, media))),
    });
    assert.equal(response.status, 201, await response.text());
  };
  try {
    let projectId = '';
    await withWorkspace(profile, async request => {
      const health = await request('/api/health');
      assert.equal(health.status, 200);
      const sample = await request('/api/projects', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Origin: localWorkspaceUrl.origin },
        body: JSON.stringify({ tutorial: true }),
      });
      assert.equal(sample.status, 400);
      const created = await request('/api/projects', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Origin: localWorkspaceUrl.origin },
        body: JSON.stringify({ name: 'My project', location: { host: { kind: 'local' }, directory: profile, svnUrl: null } }),
      });
      const record = await created.text();
      assert.equal(created.status, 201, record);
      const project: Project = JSON.parse(record);
      projectId = project.id;
      const fresh: Gallery = await (await request(`/api/projects/${projectId}/gallery`)).json();
      assert.deepEqual(fresh.assets, []);
      await importAsset(request, projectId, 'test-crystal.png');
    });
    const database = await openDesktopDatabase(join(profile, 'workspace'));
    try { await database.pool.query('UPDATE projects SET quota_bytes=1 WHERE id=$1', [projectId]); }
    finally { await database.close(); }
    await withWorkspace(profile, async request => {
      const bootstrap = await request('/api/bootstrap');
      assert.equal(bootstrap.status, 200);
      const { projects }: { projects: Project[] } = await bootstrap.json();
      assert.deepEqual(projects.map(project => project.id), [projectId]);
      await importAsset(request, projectId, 'test-ember.png');
      const path = `/api/projects/${projectId}/gallery`;
      const response = await request(path);
      assert.equal(response.status, 200);
      const etag = response.headers.get('etag');
      assert.ok(etag);
      const gallery: Gallery = await response.json();
      assert.deepEqual(gallery.assets.map(asset => asset.latest.filename).sort(), ['test-crystal.png', 'test-ember.png']);
      assert.equal('quota' in gallery, false);
      const unchanged = await request(path, { headers: { 'If-None-Match': etag } });
      assert.equal(unchanged.status, 304);
      assert.equal(await unchanged.text(), '');
      const folder = await request(`/api/projects/${projectId}/folders`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Origin: localWorkspaceUrl.origin },
        body: JSON.stringify({ folder: 'New folder' }),
      });
      assert.equal(folder.status, 200);
      const updated = await request(path, { headers: { 'If-None-Match': etag } });
      assert.equal(updated.status, 200);
      assert.notEqual(updated.headers.get('etag'), etag);
      const changed: Gallery = await updated.json();
      assert.ok(changed.folders.includes('New folder'));
      const folderEtag = updated.headers.get('etag')!;
      assert.equal((await request(path, { headers: { 'If-None-Match': folderEtag } })).status, 304);

      const asset = changed.assets.find(item => item.latest.filename === 'test-crystal.png')!;
      const comment = await request('/api/projects/' + projectId + '/assets/' + asset.id + '/versions/' + asset.latest.id + '/comments', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Origin: localWorkspaceUrl.origin },
        body: JSON.stringify({ text: 'Check the updated comment count' }),
      });
      assert.ok(comment.ok, await comment.text());
      const commented = await request(path, { headers: { 'If-None-Match': folderEtag } });
      assert.equal(commented.status, 200);
      assert.notEqual(commented.headers.get('etag'), folderEtag);
      const afterComment: Gallery = await commented.json();
      assert.equal(afterComment.assets.find(item => item.id === asset.id)?.commentCount, asset.commentCount + 1);
    });
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});

test('numbered uploads keep the original and use different names for concurrent saves', { timeout: 40_000 }, async () => {
  const profile = await mkdtemp(join(await realpath(tmpdir()), 'gamesparker-numbered-files-'));
  try {
    const body = new Uint8Array(await readFile(new URL('./fixtures/media/test-crystal.png', import.meta.url)));
    await withWorkspace(profile, async request => {
      const headers = { 'Content-Type': 'application/json', Origin: localWorkspaceUrl.origin };
      const created = await request('/api/projects', { method: 'POST', headers,
        body: JSON.stringify({ name: 'Numbered files', location: { host: { kind: 'local' }, directory: profile, svnUrl: null } }) });
      const payload = await created.text();
      assert.equal(created.status, 201, payload);
      const project: Project = JSON.parse(payload);
      const prefix = `/api/projects/${project.id}`;
      async function write(filename: string, mode: '1' | 'numbered', id = randomUUID()) {
        const query = new URLSearchParams({ operationId: id, filename, createOnly: mode });
        const response = await request(prefix + '/assets?' + query, { method: 'POST', body,
          headers: { ...headers, 'Content-Type': 'application/octet-stream' } });
        const result = await response.json();
        assert.equal(response.status, 201, JSON.stringify(result));
        return result;
      }
      const original = await write('Crystal.png', '1');
      await writeFile(join(profile, 'crystal1.png'), 'not yet indexed');
      const folder = await request(prefix + '/folders', { method: 'POST', headers, body: JSON.stringify({ folder: 'crystal2.png' }) });
      assert.equal(folder.status, 200, await folder.text());
      const operation = randomUUID();
      const [first, second] = await Promise.all([write('crystal.png', 'numbered', operation), write('crystal.png', 'numbered')]);
      assert.deepEqual([first.filename, second.filename].sort(), ['crystal3.png', 'crystal4.png']);
      assert.equal(new Set([first.assetId, second.assetId, original.assetId]).size, 3);
      assert.deepEqual(await write('crystal.png', 'numbered', operation), first);
      assert.equal((await write('spare.png', 'numbered')).filename, 'spare.png');
      const gallery: Gallery = await (await request(prefix + '/gallery')).json();
      assert.equal(gallery.assets.find(asset => asset.id === original.assetId)?.latest.id, original.versionId);
    });
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});
