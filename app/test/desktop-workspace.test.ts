import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { Gallery, Project } from '../shared/contracts.ts';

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
    await run((path, init) => request(new Request(new URL(path, localWorkspaceUrl), { signal: AbortSignal.timeout(10_000), ...init })), service.projectHosts);
  } finally {
    await service.stop();
    assert.equal(await service.exited, 0);
  }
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

test('the desktop starts a private workspace and retains its projects and sample assets after restart', { timeout: 45_000 }, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'gamesparker-workspace-test-'));
  try {
    let projectId = '';
    await withWorkspace(profile, async request => {
      const health = await request('/api/health');
      assert.equal(health.status, 200);
      const created = await request('/api/projects', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Origin: localWorkspaceUrl.origin },
        body: JSON.stringify({ tutorial: true }),
      });
      const record = await created.text();
      assert.equal(created.status, 201, record);
      const project: Project = JSON.parse(record);
      projectId = project.id;
    });
    await withWorkspace(profile, async request => {
      const bootstrap = await request('/api/bootstrap');
      assert.equal(bootstrap.status, 200);
      const { projects }: { projects: Project[] } = await bootstrap.json();
      assert.deepEqual(projects.map(project => project.id), [projectId]);
      const path = `/api/projects/${projectId}/gallery`;
      const response = await request(path);
      assert.equal(response.status, 200);
      const etag = response.headers.get('etag');
      assert.ok(etag);
      const gallery: Gallery = await response.json();
      assert.ok(gallery.assets.some(asset => asset.latest.filename === 'waystone.png'));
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

      const asset = changed.assets.find(item => item.latest.filename === 'waystone.png')!;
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
