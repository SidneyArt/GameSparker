import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempDisposable, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import ssh2 from 'ssh2';
import { createCompetitionApp } from '../server/competition.ts';

const execute = promisify(execFile);
const toolsInstalled = !['git', 'ssh', 'ssh-keygen'].some(name => spawnSync(name, ['--version'], { windowsHide: true }).error);

test('Studio synchronizes a managed Git project over SSH and lets the Agent commit only the requested file', { skip: !toolsInstalled }, async () => {
  await using fixture = await mkdtempDisposable(join(tmpdir(), 'studio-git-test-'));
  const bare = join(fixture.path, 'origin.git');
  const checkout = join(fixture.path, 'checkout');
  const git = (...args: string[]) => execute('git', args, { cwd: fixture.path, windowsHide: true }).then(result => result.stdout.trim());
  const refAtOrigin = () => git('--git-dir=' + bare, 'rev-parse', 'refs/heads/main');
  await git('init', '--bare', '--initial-branch=main', bare);
  const privateHostKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1', privateKeyEncoding: { format: 'pem', type: 'sec1' },
    publicKeyEncoding: { format: 'pem', type: 'spki' } }).privateKey;
  const hostKey = ssh2.utils.parseKey(privateHostKey);
  assert(!(hostKey instanceof Error) && !Array.isArray(hostKey));
  let allowedKey: Buffer;
  const clients = new Set<ssh2.Connection>();
  const server = new ssh2.Server({ hostKeys: [privateHostKey] }, client => {
    clients.add(client);
    client.on('error', () => {});
    client.once('close', () => clients.delete(client));
    client.on('authentication', auth => {
      if (auth.method === 'publickey' && auth.username === 'fixture' && allowedKey?.equals(auth.key.data)) auth.accept();
      else auth.reject(['publickey']);
    });
    client.on('ready', () => client.on('session', accept => accept().on('exec', (open, reject, info) => {
      if (info.command.startsWith('python3 ')) {
        const stream = open();
        stream.resume();
        stream.once('end', () => { stream.exit(0); stream.end('{"result":{"hostname":"fixture"}}'); });
        return;
      }
      const command = /^(git-(?:upload|receive)-pack) ['"]\/project\.git['"]$/.exec(info.command);
      if (!command) { reject(); return; }
      const stream = open();
      const process = spawn('git', [command[1].slice(4), bare], { cwd: fixture.path, windowsHide: true });
      process.stdin.on('error', () => {});
      process.on('error', () => { stream.exit(1); stream.end(); });
      stream.pipe(process.stdin);
      process.stdout.pipe(stream, { end: false });
      process.stderr.pipe(stream.stderr, { end: false });
      process.once('close', code => { stream.exit(code ?? 1); stream.end(); });
      stream.once('close', () => { if (process.exitCode === null) process.kill(); });
    })));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const socket = server.address();
  assert(socket && typeof socket === 'object');
  const host = `ssh://127.0.0.1:${socket.port}/`;
  const destination = `ssh://fixture@127.0.0.1:${socket.port}`;
  const model = createServer(async (request, response) => {
    if (request.url === '/v1/models') {
      response.setHeader('Content-Type', 'application/json');
      response.end('{"data":[{"id":"repo-fixture"}]}');
      return;
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const { messages, tools } = JSON.parse(Buffer.concat(chunks).toString()) as {
      messages: { role: string; content: unknown }[]; tools: { function: { name: string } }[];
    };
    const results = messages.filter(message => message.role === 'tool');
    const call = (name: string, input: object) => ({ role: 'assistant', tool_calls: [{ index: 0, id: `repo-call-${results.length}`,
      type: 'function', function: { name, arguments: JSON.stringify(input) } }] });
    let delta: object;
    let finish = 'tool_calls';
    if (!tools.some(tool => tool.function.name === 'update_repository')) { delta = { role: 'assistant', content: 'No repository tool.' }; finish = 'stop'; }
    else if (!results.length) delta = call('inspect_repository', { operation: 'status' });
    else if (results.length === 1) delta = call('update_repository', { operation: 'commit', paths: ['remote.md'], message: 'Commit selected file with Agent' });
    else { delta = { role: 'assistant', content: 'Finished repository request.' }; finish = 'stop'; }
    const frame = (chunk: object, finish_reason: string | null) => `data: ${JSON.stringify({ id: 'repo-fixture', object: 'chat.completion.chunk',
      created: 1, model: 'repo-fixture', choices: [{ index: 0, delta: chunk, finish_reason }] })}\n\n`;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(frame(delta, null) + frame({}, finish) + 'data: [DONE]\n\n');
  }).listen(0, '127.0.0.1');
  await once(model, 'listening');
  const modelSocket = model.address();
  assert(modelSocket && typeof modelSocket === 'object');
  const app = await createCompetitionApp({ dist: false, studio: { trustedEndpoints: [host, 'https://127.0.0.1/'], modelEnv: {
    GAMESPARKER_PI_LOCAL_URL: `http://127.0.0.1:${modelSocket.port}/v1`, GAMESPARKER_PI_LOCAL_MODEL: 'repo-fixture', GAMESPARKER_PI_LOCAL_KEY: 'fixture-key',
  } } });
  try {
    const origin = 'http://127.0.0.1';
    const requestHeaders = { host: '127.0.0.1', origin, 'sec-fetch-site': 'same-origin' };
    const bootstrap = await app.inject({ url: '/api/bootstrap', headers: requestHeaders });
    const cookie = String(bootstrap.headers['set-cookie']).split(';')[0];
    const request = (method: 'GET' | 'PUT' | 'POST', url: string, payload?: object | Buffer) => app.inject({ method, url, payload,
      headers: { ...requestHeaders, cookie, ...(Buffer.isBuffer(payload) ? { 'content-type': 'application/octet-stream' } : {}) } });
    const key = (await request('GET', '/api/hosts/ssh-key')).json().publicKey as string;
    allowedKey = Buffer.from(key.split(' ')[1], 'base64');
    const register = await request('PUT', '/api/hosts/ssh', { destination, name: 'Origin fixture', hostKey: `${hostKey.type} ${hostKey.getPublicSSH().toString('base64')}` });
    assert.equal(register.statusCode, 200, register.payload);
    const project = randomUUID();
    const created = await request('POST', '/api/projects', { id: project, name: 'Remote Git fixture', initializeGit: true });
    assert.equal(created.statusCode, 201, created.payload);
    const path = '/api/projects/' + project;
    async function vcs(action: string, value?: string) {
      const reply = await request('POST', path + '/directory/vcs', { provider: 'git', action, value });
      assert.equal(reply.statusCode, 200, `${action}: ${reply.payload}`);
      return reply.json().output as string;
    }
    const httpsOrigin = 'https://127.0.0.1/project.git';
    await vcs('origin', JSON.stringify({ url: httpsOrigin, username: 'fixture', token: 'fixture-token', clearToken: false }));
    assert.deepEqual(JSON.parse(await vcs('originInfo')), { url: httpsOrigin, username: 'fixture', hasToken: true });
    await vcs('origin', JSON.stringify({ url: httpsOrigin, username: 'fixture', token: '', clearToken: false }));
    assert.equal(JSON.parse(await vcs('originInfo')).hasToken, true);
    const remote = destination + '/project.git';
    await vcs('origin', JSON.stringify({ url: remote, username: '', token: '', clearToken: false }));
    assert.deepEqual(JSON.parse(await vcs('originInfo')), { url: remote, username: '', hasToken: false });
    const save = await request('POST', `${path}/assets?filename=notes.md&operationId=${randomUUID()}`, Buffer.from('First revision\n'));
    assert.equal(save.statusCode, 201, save.payload);
    await vcs('stage', 'notes.md');
    await vcs('commit', 'First revision');
    await vcs('publish');
    const first = await refAtOrigin();
    assert.equal(await git('--git-dir=' + bare, 'show', first + ':notes.md'), 'First revision');
    await vcs('branch', 'second');
    await vcs('switch', 'main');
    await vcs('undoRevision', first);
    await vcs('push');
    assert.notEqual(await refAtOrigin(), first);

    await git('clone', bare, checkout);
    await writeFile(join(checkout, 'remote.md'), 'Updated at origin\n');
    await git('-C', checkout, 'add', '--', 'remote.md');
    await git('-C', checkout, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', 'Remote update');
    await git('-C', checkout, 'push', 'origin', 'main');
    await vcs('update');
    const catalogue = (await request('GET', path + '/gallery')).json();
    const incoming = catalogue.assets.find((asset: { latest: { filename: string } }) => asset.latest.filename === 'remote.md');
    assert(incoming);
    assert.equal((await request('GET', incoming.latest.fileUrl)).payload, 'Updated at origin\n');

    const update = await request('POST', `${path}/assets/${incoming.id}/versions?filename=remote.md&baseVersionId=${incoming.latest.id}&operationId=${randomUUID()}`,
      Buffer.from('Agent may commit this revision\n'));
    assert.equal(update.statusCode, 201, update.payload);
    const unrelated = await request('POST', `${path}/assets?filename=other.md&operationId=${randomUUID()}`, Buffer.from('Keep staged\n'));
    assert.equal(unrelated.statusCode, 201, unrelated.payload);
    await vcs('stage', 'other.md');
    const conversation = await request('POST', path + '/conversations', { runner: 'pi' });
    assert.equal(conversation.statusCode, 200, conversation.payload);
    const runId = randomUUID();
    const enqueued = await request('POST', `${path}/conversations/${conversation.json().id}/runs`, {
      id: runId, prompt: '只提交 remote.md。保留其他文件的暂存状态。', references: [],
    });
    assert.equal(enqueued.statusCode, 202, enqueued.payload);
    let finished;
    for (let attempt = 0; attempt < 100; attempt++) {
      finished = (await request('GET', `${path}/runs/${runId}`)).json();
      if (finished.status !== 'queued' && finished.status !== 'running') break;
      await delay(100);
    }
    assert.equal(finished?.status, 'succeeded', JSON.stringify(finished));
    assert.equal(finished.answer, 'Finished repository request.');
    assert.match(JSON.parse(await vcs('fileStatus')).changes, /^A  other\.md\0$/);
    const revision = (await vcs('revisions')).split('\0')[0];
    assert.match(revision, /Commit selected file with Agent$/);
    assert.equal(await vcs('revisionFiles', revision.split('\x1f')[0]), 'M\0remote.md\0');
  } finally {
    await app.close();
    model.close();
    for (const client of clients) client.end();
    server.close();
  }
});
