import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempDisposable, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import ssh2 from 'ssh2';
import type { AgentRun, Gallery, Project, Reference } from '../shared/contracts.ts';
import { createCompetitionApp } from '../server/competition.ts';

const executable = process.env.GAMESPARKER_TEST_BLENDER_EXECUTABLE;

test('a hosted Agent creates and revises a Blender model, then saves and exports the result', { skip: !executable }, async () => {
  await using fixture = await mkdtempDisposable(join(tmpdir(), 'studio-blender-ssh-'));
  const privateKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1', privateKeyEncoding: { format: 'pem', type: 'sec1' },
    publicKeyEncoding: { format: 'pem', type: 'spki' } }).privateKey;
  const key = ssh2.utils.parseKey(privateKey);
  assert(!(key instanceof Error) && !Array.isArray(key));
  const peers = new Set<ssh2.Connection>();
  const bootstrapWorker = 'import sys,base64;exec(base64.b64decode(sys.stdin.buffer.readline()))';
  let visitorKey: Buffer | undefined;
  const ssh = new ssh2.Server({ hostKeys: [privateKey] }, peer => {
    peers.add(peer);
    peer.on('error', () => {});
    peer.on('close', () => peers.delete(peer));
    peer.on('authentication', auth => {
      if (auth.method === 'publickey' && auth.username === 'fixture' && visitorKey?.equals(auth.key.data)) auth.accept();
      else auth.reject(['publickey']);
    });
    peer.on('ready', () => peer.on('session', accept => accept().on('exec', (open, reject, info) => {
      if (info.command !== 'python3 -c "' + bootstrapWorker + '"') { reject(); return; }
      const channel = open();
      const worker = spawn('python3', ['-c', bootstrapWorker], { cwd: fixture.path });
      worker.stdin.on('error', () => {});
      channel.pipe(worker.stdin);
      worker.stdout.pipe(channel, { end: false });
      worker.stderr.pipe(channel.stderr, { end: false });
      worker.once('close', code => { channel.exit(code ?? 1); channel.end(); });
      channel.once('close', () => { if (worker.exitCode === null) worker.kill(); });
    })));
  }).listen(0, '127.0.0.1');
  await once(ssh, 'listening');
  const sshAddress = ssh.address();
  assert(sshAddress && typeof sshAddress === 'object');
  const destination = `ssh://fixture@127.0.0.1:${sshAddress.port}`;
  let revise = false;
  let imported: { filename: string; versionId?: string; projectPath?: string } | undefined;
  let listing = '';
  const model = createServer(async (request, response) => {
    if (request.url === '/v1/models') {
      response.writeHead(200, { 'Content-Type': 'application/json' }).end('{"data":[{"id":"scene-fixture"}]}');
      return;
    }
    if (request.url !== '/v1/chat/completions') { response.writeHead(404).end(); return; }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const { messages } = JSON.parse(Buffer.concat(chunks).toString()) as { messages: { role: string; content: unknown }[] };
    const turn = messages.findLastIndex(message => message.role === 'user');
    const toolMessages = messages.slice(turn + 1).filter(message => message.role === 'tool');
    const list = Boolean(imported?.projectPath) && toolMessages.length === 0;
    if (imported?.projectPath && toolMessages.length) listing = JSON.stringify(toolMessages[0].content);
    const result = toolMessages.length > (imported?.projectPath ? 1 : 0);
    const input = imported ? { ...imported, operations: [{ action: 'modify', name: 'Shade', location: [1, 0, 0] }] }
      : revise ? { filename: 'Lamp.glb', previous: true, operations: [{ action: 'modify', name: 'Shade', scale: [2, 2, 2] }] }
      : { filename: 'Lamp.glb', operations: [{ action: 'cone', name: 'Shade', color: [0.8, 0.6, 0.3] }] };
    const delta = result ? { role: 'assistant', content: 'Done.' } : { role: 'assistant', tool_calls: [{ index: 0,
      id: list ? 'list-models' : imported?.filename || (revise ? 'revise-lamp' : 'new-lamp'), type: 'function',
      function: { name: list ? 'list_model_files' : 'blender_model', arguments: JSON.stringify(list
        ? { path: imported!.projectPath!.split('/').slice(0, -1).join('/') } : input) } }] };
    const frame = (content: object, finish_reason: string | null) => `data: ${JSON.stringify({ id: 'scene-fixture', object: 'chat.completion.chunk',
      created: 1, model: 'scene-fixture', choices: [{ index: 0, delta: content, finish_reason }] })}\n\n`;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(frame(delta, null) + frame({}, result ? 'stop' : 'tool_calls') + 'data: [DONE]\n\n');
  }).listen(0, '127.0.0.1');
  await once(model, 'listening');
  try {
    const address = model.address();
    assert(address && typeof address === 'object');
    const app = await createCompetitionApp({ dist: false, studio: { blenderExecutable: executable, trustedEndpoints: [`ssh://127.0.0.1:${sshAddress.port}/`], modelEnv: {
      GAMESPARKER_PI_LOCAL_URL: `http://127.0.0.1:${address.port}/v1`, GAMESPARKER_PI_LOCAL_MODEL: 'scene-fixture', GAMESPARKER_PI_LOCAL_KEY: 'fixture-key',
    } } });
    try {
      const headers = { host: '127.0.0.1', origin: 'http://127.0.0.1', 'sec-fetch-site': 'same-origin' };
      const bootstrap = () => app.inject({ url: '/api/bootstrap', headers });
      const initial = await bootstrap();
      const cookie = (response: LightMyRequestResponse) => String(response.headers['set-cookie']).split(';')[0];
      const request = (url: string, method: InjectOptions['method'] = 'GET', payload?: object, session = cookie(initial)) =>
        app.inject({ url, method, payload, headers: { ...headers, cookie: session } });
      const settings = '/api/hosts/service/agent-settings/blender';
      const status = (await request(settings)).json();
      assert.equal(status.available, true);
      assert.equal(status.executable, '');
      assert.match(status.detail, /^Blender \d+\.\d+/);
      assert.equal((await request(settings, 'PUT', { enabled: true, executable: '/fixture/blender' })).statusCode, 400);
      assert.equal((await request(settings, 'PUT', { enabled: false })).json().available, false);
      const other = await bootstrap();
      assert.equal((await request(settings, 'GET', undefined, cookie(other))).json().available, true);
      assert.equal((await request(settings, 'PUT', { enabled: true })).json().available, true);
      const project = initial.json<{ projects: Project[] }>().projects[0];
      let base = '/api/projects/' + project.id;
      async function openTurns(path: string) {
        const conversation = await request(path + '/conversations', 'POST', { runner: 'pi-local' });
        assert.equal(conversation.statusCode, 200, conversation.payload);
        return path + '/conversations/' + conversation.json().id + '/runs';
      }
      let turns = await openTurns(base);
      const send = (id: string, prompt: string, references: Reference[] = []) => request(turns, 'POST', { id, prompt, references, plugin: 'blender' });
      assert.equal((await request(base + '/settings', 'PATCH', { plugins: { blender: false } })).json().plugins.blender, false);
      assert.equal((await send(randomUUID(), 'Disabled')).statusCode, 409);
      assert.equal((await request(base + '/settings', 'PATCH', { plugins: { blender: true } })).json().plugins.blender, true);
      async function runTurn(prompt: string, references?: Reference[]) {
        const id = randomUUID();
        const submitted = await send(id, prompt, references);
        assert.equal(submitted.statusCode, 202, submitted.payload);
        const path = base + '/runs/' + id;
        for (let attempt = 0; attempt < 200; attempt++) {
          const run = (await request(path)).json<AgentRun>();
          if (run.status !== 'queued' && run.status !== 'running') {
            assert.equal(run.status, 'succeeded', JSON.stringify(run));
            return { run, path: path + '/blender-model' };
          }
          await delay(100);
        }
        throw new Error('Timed out waiting for Blender');
      }
      async function finish(prompt: string, references?: Reference[]) {
        const { run, path } = await runTurn(prompt, references);
        const output = run.outputs?.find(item => item.kind === 'model');
        assert(output, JSON.stringify(run.tools));
        return { path, output, query: '?output=' + output.id };
      }
      const first = await finish('Build the lamp.');
      revise = true;
      const revised = await finish('Bigger shade.');
      assert.notEqual(first.output.model.sha256, revised.output.model.sha256);
      const { path, query } = revised;
      const glb = await request(path + '/glb' + query);
      assert.equal(glb.headers['content-type'], 'model/gltf-binary');
      assert.equal(glb.rawPayload.toString('ascii', 0, 4), 'glTF');
      const source = await request(path + '/blend' + query);
      assert.equal(source.headers['content-type'], 'application/x-blender');
      assert.equal(source.rawPayload.toString('ascii', 0, 7), 'BLENDER');
      const exported = await request(path + '/prepare-fbx' + query, 'POST', {});
      assert.equal(exported.statusCode, 200, exported.payload);
      assert.equal((await request(path + '/fbx' + query)).headers['content-type'], 'model/fbx');
      const saved = await request(path + '/save' + query, 'POST', { folder: '', basename: 'Web Lamp', format: 'fbx' });
      assert.equal(saved.statusCode, 200, saved.payload);
      const library = (await request(base + '/gallery')).json<Gallery>();
      for (const name of ['Lamp.glb', 'Lamp.blend', 'Web Lamp.fbx']) assert(library.assets.some(asset => asset.latest.filename === name));
      assert.equal((await request(path + '/glb' + query, 'GET', undefined, cookie(other))).statusCode, 404);

      const upload = await app.inject({ url: base + '/assets?filename=Source.glb&folder=Imported&preservePath=1&operationId=' + randomUUID(),
        method: 'POST', payload: glb.rawPayload, headers: { ...headers, cookie: cookie(initial), 'content-type': 'application/octet-stream' } });
      assert.equal(upload.statusCode, 201, upload.payload);
      const uploaded = (await request(base + '/gallery')).json<Gallery>().assets.find(asset => asset.folder === 'Imported' && asset.latest.filename === 'Source.glb');
      assert(uploaded);
      imported = { filename: 'EditFromReference.glb', versionId: uploaded.latest.id };
      const fromReference = await finish('Move the shade in this project reference.', [{ assetId: uploaded.id, versionId: uploaded.latest.id }]);
      assert.notEqual(fromReference.output.model.sha256, uploaded.latest.sha256);

      const chunk = 20 + glb.rawPayload.readUInt32LE(12);
      const document = JSON.parse(glb.rawPayload.toString('utf8', 20, chunk));
      const uploadGltf = () => app.inject({ url: base + '/assets?filename=Source.gltf&folder=Imported&operationId=' + randomUUID(),
        method: 'POST', payload: Buffer.from(JSON.stringify(document)),
        headers: { ...headers, cookie: cookie(initial), 'content-type': 'application/octet-stream' } });
      document.buffers[0].uri = 'external-buffer.bin';
      assert.equal((await uploadGltf()).statusCode, 422);
      document.buffers[0].uri = 'data:application/octet-stream;base64,' + glb.rawPayload.subarray(chunk + 8).toString('base64');
      const gltf = await uploadGltf();
      assert.equal(gltf.statusCode, 201, gltf.payload);
      imported = { filename: 'EditFromPath.glb', projectPath: 'Imported/Source.gltf' };
      const fromPath = await finish('Find the imported model by project path and move its shade.');
      assert.match(listing, /Source\.gltf/);
      const edited = (await request(fromPath.path + '/glb' + fromPath.query)).rawPayload;
      const scene = JSON.parse(edited.toString('utf8', 20, 20 + edited.readUInt32LE(12)));
      assert.deepEqual(scene.nodes.find((node: { name: string }) => node.name === 'Shade')?.translation, [1, 0, 0]);
      const updatedAssets = (await request(base + '/gallery')).json<Gallery>().assets;
      assert(updatedAssets.some(asset => asset.latest.filename === 'EditFromPath.blend'));
      assert.equal(updatedAssets.find(asset => asset.id === uploaded.id)?.latest.sha256, uploaded.latest.sha256);

      const otherProject = other.json<{ projects: Project[] }>().projects[0];
      const otherLibrary = (await request('/api/projects/' + otherProject.id + '/gallery', 'GET', undefined, cookie(other))).json<Gallery>();
      imported = { filename: 'Foreign.glb', versionId: otherLibrary.assets[0].latest.id };
      const denied = await runTurn('Try a reference from another session.');
      assert(denied.run.tools.some(tool => tool.phase === 'finished' && tool.failed));
      assert.equal(denied.run.outputs?.some(output => output.kind === 'model') ?? false, false);

      visitorKey = Buffer.from((await request('/api/hosts/ssh-key')).json<{ publicKey: string }>().publicKey.split(' ')[1], 'base64');
      const linked = await request('/api/hosts/ssh', 'PUT', { destination, name: 'Blender fixture',
        hostKey: key.type + ' ' + key.getPublicSSH().toString('base64') });
      assert.equal(linked.statusCode, 200, linked.payload);
      const remoteSettings = '/api/hosts/' + encodeURIComponent('ssh:' + destination) + '/agent-settings/blender';
      const host = { kind: 'ssh', destination };
      const created = await request('/api/projects', 'POST', { id: randomUUID(), name: 'Blender fixture',
        location: { host, directory: fixture.path, svnUrl: null } });
      assert.equal(created.statusCode, 201, created.payload);
      const remote = created.json<Project>();
      assert(remote.location);
      base = '/api/projects/' + remote.id;
      turns = await openTurns(base);
      assert.equal((await request(remoteSettings, 'PUT', { enabled: false })).json().available, false);
      assert.equal((await request(settings)).json().available, true);
      assert.equal((await send(randomUUID(), 'Host plugin disabled')).statusCode, 503);
      assert.equal((await request(remoteSettings, 'PUT', { enabled: true })).json().available, true);
      assert.equal((await request(base + '/capabilities')).json().blender.available, true);
      assert.equal((await request(base + '/settings', 'PATCH', { plugins: { blender: false } })).json().plugins.blender, false);
      assert.equal((await send(randomUUID(), 'Project plugin disabled')).statusCode, 409);
      assert.equal((await request(base + '/settings', 'PATCH', { plugins: { blender: true } })).json().plugins.blender, true);
      revise = false;
      imported = undefined;
      const remoteModel = await finish('Build the lamp in the SSH project.');
      assert.equal(remoteModel.output.librarySave?.error, undefined);
      assert.equal((await readFile(join(remote.location.directory, 'models', 'Lamp.glb'))).toString('ascii', 0, 4), 'glTF');
      assert.equal((await readFile(join(remote.location.directory, 'models', 'Lamp.blend'))).toString('ascii', 0, 7), 'BLENDER');
      imported = { filename: 'RemoteEdit.glb', projectPath: 'models/Lamp.glb' };
      const editedRemote = await finish('Edit the saved lamp from the SSH project.');
      assert.match(listing, /Lamp.glb/);
      assert.notEqual(editedRemote.output.model.sha256, remoteModel.output.model.sha256);
      const remoteSaved = await request(remoteModel.path + '/save' + remoteModel.query, 'POST', {
        folder: 'Exports', basename: 'SSH Lamp', format: 'fbx',
      });
      assert.equal(remoteSaved.statusCode, 200, remoteSaved.payload);
      assert.match((await readFile(join(remote.location.directory, 'Exports', 'SSH Lamp.fbx'))).toString('ascii', 0, 20), /^Kaydara FBX/);
    } finally { await app.close(); }
  } finally {
    for (const peer of peers) peer.end();
    await Promise.all([new Promise<void>(resolve => ssh.close(() => resolve())), new Promise<void>(resolve => model.close(() => resolve()))]);
  }
});
