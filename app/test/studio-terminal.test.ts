import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { createConnection } from 'node:net';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import ssh2 from 'ssh2';
import { createCompetitionApp } from '../server/competition.ts';

const sshInstalled = !spawnSync('ssh', ['-V'], { windowsHide: true }).error &&
  !spawnSync('ssh-keygen', ['-?'], { windowsHide: true }).error;

test('Studio opens a pinned SSH PTY for the owning project and relays terminal input, output and resize', { skip: !sshInstalled }, async context => {
  const directory = "/fixture/visitor's farm";
  const hostKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1', privateKeyEncoding: { format: 'pem', type: 'sec1' },
    publicKeyEncoding: { format: 'pem', type: 'spki' } }).privateKey;
  const key = ssh2.utils.parseKey(hostKey);
  assert(!(key instanceof Error) && !Array.isArray(key));
  let visitorKey: Buffer | undefined;
  let command = '';
  let dimensions: { cols: number; rows: number } | undefined;
  let remoteArgs: string[] | undefined;
  let closed = 0;
  let remoteModelPort: number;
  const forwarded: { host: string; port: number }[] = [];
  const modelHosts = new Set<string | undefined>();
  const peers = new Set<ssh2.Connection>();
  const server = new ssh2.Server({ hostKeys: [hostKey] }, client => {
    peers.add(client);
    client.on('error', () => {});
    client.once('close', () => peers.delete(client));
    client.on('tcpip', (accept, reject, { destIP, destPort }) => {
      forwarded.push({ host: destIP, port: destPort });
      if (destIP !== '127.0.0.1' || destPort !== remoteModelPort) { reject(); return; }
      const channel = accept();
      const upstream = createConnection({ host: destIP, port: destPort });
      channel.once('error', () => upstream.destroy());
      upstream.once('error', () => channel.destroy());
      channel.once('close', () => upstream.destroy());
      channel.pipe(upstream).pipe(channel);
    });
    client.on('authentication', auth => {
      if (auth.method === 'publickey' && auth.username === 'fixture' && visitorKey?.equals(auth.key.data)) auth.accept();
      else auth.reject(['publickey']);
    });
    client.on('ready', () => client.on('session', accept => {
      const session = accept();
      session.on('pty', (allow, _reject, info) => { dimensions = { cols: info.cols, rows: info.rows }; allow(); });
      session.on('window-change', (allow, _reject, info) => { dimensions = { cols: info.cols, rows: info.rows }; allow?.(); });
      session.on('exec', (allow, _reject, info) => {
        const stream = allow();
        if (info.command.startsWith('python3 ')) {
          let request = '';
          stream.on('data', (chunk: Buffer) => { request += chunk.toString(); });
          stream.on('end', () => {
            const { operation, payload } = JSON.parse(request.slice(request.indexOf('\n') + 1));
            if (operation === 'vcs' && payload.args[0] === 'remote') remoteArgs = payload.args;
            const result = operation === 'probe' ? { hostname: 'fixture' }
              : operation === 'catalog' ? { files: [], folders: [], oversized: [] }
              : operation === 'vcs' ? { output: payload.args[0] === 'fileStatus'
                ? JSON.stringify({ repository: 'git', branch: 'main', changes: '', tracked: '' }) : '' } : { directory, svnUrl: null };
            stream.exit(0);
            stream.end(JSON.stringify({ result }));
          });
          return;
        }
        command = info.command;
        stream.once('close', () => { closed++; });
        stream.write('欢迎进入 SSH 测试终端\r\n');
        let pending = '';
        stream.on('data', (data: Buffer) => {
          const lines = (pending + data.toString()).split('\r');
          pending = lines.pop() ?? '';
          for (const line of lines) {
            if (line === 'exit') { stream.exit(7); stream.end(); return; }
            stream.write('received ' + line + '\r\n');
          }
        });
      });
    }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(() => { for (const client of peers) client.end(); server.close(); });
  const address = server.address();
  assert(address && typeof address === 'object');
  const calls: { scope: string; model: string }[] = [];
  let agentMessages = '';
  const png = await sharp({ create: { width: 16, height: 16, channels: 4, background: '#e5b752' } }).png().toBuffer();
  const model = createServer(async (request, response) => {
    const [, scope, version, operation] = (request.url ?? '').split('/');
    if (scope === 'host') modelHosts.add(request.headers.host);
    const id = scope === 'host' ? 'ssh-model-fixture' : 'default-model-fixture';
    if (version !== 'v1') { response.writeHead(404).end(); return; }
    if (operation === 'models') {
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: [{ id }] }));
      return;
    }
    const chunks: Buffer[] = [];
    for await (const data of request) chunks.push(data as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    calls.push({ scope, model: body.model });
    if (operation === 'generate' && body.use === 'image') {
      response.writeHead(200, { 'Content-Type': 'image/png' }).end(png);
    } else if (operation === 'embeddings') {
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: body.input.map((_: unknown, index: number) => ({ index, embedding: [1, 2, 3] })) }));
    } else if (body.stream) {
      agentMessages = JSON.stringify(body.messages);
      const event = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({ id, model: id, object: 'chat.completion.chunk', created: 1,
        choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
        .end(event({ role: 'assistant', content: 'Reply from ' + id }, null) + event({}, 'stop') + 'data: [DONE]\n\n');
    } else {
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: 'Board result from ' + id } }] }));
    }
  }).listen(0, '127.0.0.1');
  await once(model, 'listening');
  context.after(() => { model.closeAllConnections(); model.close(); });
  const inferenceAddress = model.address();
  assert(inferenceAddress && typeof inferenceAddress === 'object');
  remoteModelPort = inferenceAddress.port;
  const inference = `http://127.0.0.1:${inferenceAddress.port}`;
  const tunnel = `http://ssh.localhost:${remoteModelPort}/host/v1`;
  const dist = process.env.GAMESPARKER_STUDIO_TERMINAL_DIST;
  const app = await createCompetitionApp({ dist: dist || false, studio: { trustedEndpoints: [`ssh://127.0.0.1:${address.port}/`, inference + '/'], modelEnv: {
    GAMESPARKER_PI_LOCAL_URL: inference + '/default/v1', GAMESPARKER_PI_LOCAL_MODEL: 'default-model-fixture',
  } } });
  context.after(() => app.close());
  const origin = await app.listen({ port: 0, host: '127.0.0.1' });
  const bootstrap = async () => {
    const response = await fetch(origin + '/api/bootstrap');
    assert.equal(response.status, 200);
    return { cookie: response.headers.get('set-cookie')!.split(';')[0], projects: (await response.json()).projects };
  };
  const alpha = await bootstrap(), beta = await bootstrap();
  const request = (path: string, method = 'GET', body?: unknown, cookie = alpha.cookie, signal = AbortSignal.timeout(8000)) =>
    fetch(origin + path, { method, headers: { origin, cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      signal, body: body ? JSON.stringify(body) : undefined });
  const publicKey = (await (await request('/api/hosts/ssh-key')).json()).publicKey as string;
  visitorKey = Buffer.from(publicKey.split(' ')[1], 'base64');
  const destination = `ssh://fixture@127.0.0.1:${address.port}`;
  const saved = await request('/api/hosts/ssh', 'PUT', { destination, name: 'SSH Fixture', hostKey: `${key.type} ${key.getPublicSSH().toString('base64')}` });
  assert.equal(saved.status, 200, await saved.text());
  const id = randomUUID();
  const create = await request('/api/projects', 'POST', { id, name: 'SSH Terminal Fixture', location: {
    host: { kind: 'ssh', destination }, directory: '/fixture', svnUrl: null,
  } });
  assert.equal(create.status, 201, await create.text());
  const sshSettings = '/api/hosts/' + encodeURIComponent('ssh:' + destination);
  const projectApi = '/api/projects/' + id;
  const settings = sshSettings + '/agent-settings';
  assert.equal((await request(settings + '/builtin', 'GET', undefined, beta.cookie)).status, 404);
  const serviceSkills = '/api/hosts/service/agent-settings/skills';
  const hostSkills = settings + '/skills';
  const skillFiles = (name: string, instruction: string) => ({ files: [{
    path: 'SKILL.md', data: Buffer.from('---\nname: ' + name + '\ndescription: Check a fixture.\n---\n' + instruction).toString('base64'),
  }] });
  async function skills(path: string, method = 'GET', body?: unknown) {
    const response = await request(path, method, body);
    const content = await response.text();
    assert.equal(response.status, 200, content);
    return JSON.parse(content) as { id: string; name: string; enabled?: boolean }[];
  }
  const [sharedSkill] = await skills(serviceSkills, 'POST', skillFiles('shared-review', 'Shared checklist.'));
  assert.equal((await skills(hostSkills))[0].id, sharedSkill.id);
  assert.equal((await skills(projectApi + '/agent-skills'))[0].id, sharedSkill.id);
  assert.equal((await request(hostSkills, 'GET', undefined, beta.cookie)).status, 404);
  await skills(hostSkills, 'PUT', { id: sharedSkill.id, enabled: false });
  assert.equal((await skills(serviceSkills))[0].enabled, true);
  assert.deepEqual(await skills(projectApi + '/agent-skills'), []);
  const [hostSkill] = (await skills(hostSkills, 'POST', skillFiles('host-review', 'Remote fixture checklist 824.')))
    .filter(skill => skill.enabled);
  assert.equal(hostSkill.name, 'host-review');
  assert.deepEqual((await skills(projectApi + '/agent-skills')).map(skill => skill.name), ['host-review']);
  assert.deepEqual((await skills(serviceSkills)).map(skill => skill.name), ['shared-review']);
  assert.equal((await (await request(projectApi + '/capabilities')).json()).pi.model, 'default-model-fixture');
  const remoteModel = { url: tunnel, model: 'ssh-model-fixture', context: 8192 };
  assert.equal((await request('/api/hosts/service/agent-settings/pi-local', 'PUT', remoteModel)).status, 400);
  assert.equal((await request(settings + '/pi-local', 'PUT', remoteModel)).status, 200);
  assert.equal((await request(settings + '/semantic', 'PUT', { url: tunnel, model: 'ssh-embedding-fixture' })).status, 200);
  assert.equal((await (await request(sshSettings + '/capabilities')).json()).pi.model, 'ssh-model-fixture');
  assert.equal((await (await request(projectApi + '/capabilities')).json()).pi.model, 'ssh-model-fixture');
  assert.equal((await (await request('/api/hosts/service/capabilities')).json()).pi.model, 'default-model-fixture');
  assert.equal((await (await request('/api/hosts/service/agent-settings/semantic')).json()), null);
  const conversation = await (await request(projectApi + '/conversations', 'POST', { runner: 'pi' })).json();
  const turn = randomUUID();
  const queued = await request(`${projectApi}/conversations/${conversation.id}/runs`, 'POST', {
    id: turn, prompt: 'Identify the selected model.', references: [], skillId: hostSkill.id,
  });
  assert.equal(queued.status, 202, await queued.text());
  async function untilReady(path: string, pending: string[], property: string) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const response = await request(path);
      assert.equal(response.status, 200);
      const item = await response.json();
      if (!pending.includes(item[property])) return item;
      await delay(75);
    }
    throw new Error('Timed out retrieving the test result. ' + JSON.stringify({ forwarded, calls }));
  }
  const reply = await untilReady(`${projectApi}/runs/${turn}`, ['queued', 'running'], 'status');
  assert.equal(reply.status, 'succeeded', JSON.stringify(reply));
  assert.equal(reply.answer, 'Reply from ssh-model-fixture');
  assert.match(agentMessages, /Remote fixture checklist 824/);
  assert.doesNotMatch(agentMessages, /Shared checklist/);
  const board = projectApi + '/agent-settings/board-jobs';
  const job = randomUUID();
  assert.equal((await request(board, 'POST', { id: job, use: 'text', provider: 'pi-local', prompt: 'Create a heading.' })).status, 200);
  assert.equal((await untilReady(`${board}/${job}`, ['running'], 'state')).state, 'done');
  const artifact = await (await request(`${board}/${job}/0`)).json();
  assert.equal(Buffer.from(artifact.data, 'base64').toString(), 'Board result from ssh-model-fixture');
  const custom = 'custom-' + randomUUID();
  const savedGenerator = await request(settings + '/generation/providers/' + custom, 'PUT', {
    url: tunnel + '/generate', name: 'Fixture generator', enabled: true, voice: '', models: { image: 'ssh-image-fixture' },
  });
  assert.equal(savedGenerator.status, 200, await savedGenerator.text());
  const mediaJob = randomUUID();
  const startedMedia = await request(board, 'POST', { id: mediaJob, use: 'image', provider: custom, prompt: 'Create a sprite.' });
  assert.equal(startedMedia.status, 200, await startedMedia.text());
  const media = await untilReady(`${board}/${mediaJob}`, ['running'], 'state');
  assert.equal(media.state, 'done', JSON.stringify(media));
  const mediaArtifact = await (await request(`${board}/${mediaJob}/0`)).json();
  assert.deepEqual(Buffer.from(mediaArtifact.data, 'base64'), png);
  assert.equal((await request(projectApi + '/semantic-search', 'POST', { text: 'flower' })).status, 200);
  assert.equal((await request(settings + '/semantic/test', 'POST')).status, 200);
  assert.deepEqual(calls, [{ scope: 'host', model: 'ssh-model-fixture' }, { scope: 'host', model: 'ssh-model-fixture' },
    { scope: 'host', model: 'ssh-image-fixture' }, { scope: 'host', model: 'ssh-embedding-fixture' }]);
  assert(forwarded.length >= 4);
  assert.deepEqual([...new Set(forwarded.map(({ host, port }) => `${host}:${port}`))], [`127.0.0.1:${remoteModelPort}`]);
  assert.deepEqual([...modelHosts], [`127.0.0.1:${remoteModelPort}`]);
  const path = (projectId: string) => `/api/projects/${projectId}/terminals/${randomUUID()}`;
  const endpoint = path(id);
  assert.equal((await request(path(alpha.projects[0].id), 'POST')).status, 403);
  assert.equal((await request(endpoint, 'POST', undefined, beta.cookie)).status, 404);
  const started = await request(endpoint, 'POST');
  assert.equal(started.status, 200);
  assert.deepEqual(await started.json(), { label: destination, directory });
  assert.match(command, /cd '\/fixture\/visitor'"'"'s farm' && exec /);
  assert.equal((await request(endpoint + '/input', 'POST', { type: 'resize', columns: 103, rows: 41 })).status, 204);
  assert.equal((await request(endpoint + '/output', 'GET', undefined, beta.cookie)).status, 404);
  const output = await request(endpoint + '/output');
  assert.equal(output.status, 200);
  assert.match(output.headers.get('cache-control') ?? '', /private, no-store, no-transform/);
  assert.equal((await request(endpoint + '/input', 'POST', { type: 'input', data: 'test\r' })).status, 204);
  assert.equal((await request(endpoint + '/input', 'POST', { type: 'input', data: 'exit\r' })).status, 204);
  const events = (await output.text()).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  assert.match(events.filter(event => event.type === 'data').map(event => event.data).join(''), /欢迎进入 SSH 测试终端.*received test/s);
  assert.deepEqual(events.at(-1), { type: 'exit', code: 7 });
  assert.deepEqual(dimensions, { cols: 103, rows: 41 });

  const disposable = path(id);
  assert.equal((await request(disposable, 'POST')).status, 200);
  const second = new AbortController();
  const reopened = await request(disposable + '/output', 'GET', undefined, alpha.cookie, second.signal);
  assert.equal(reopened.status, 200);
  second.abort();
  for (let attempt = 0; closed < 2 && attempt < 50; attempt++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(closed, 2);
  assert.equal((await request(disposable + '/output')).status, 404);

  if (dist) {
    const { chromium } = createRequire(import.meta.url)(process.env.GAMESPARKER_PLAYWRIGHT || 'playwright');
    const browser = await chromium.launch({ channel: 'chrome', args: ['--mute-audio', '--disable-extensions'] });
    try {
      assert.equal((await request('/api/onboarding', 'PUT', { status: 'skipped', step: 'start', runner: 'pi' })).status, 200);
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
      const [name, value] = alpha.cookie.split('=', 2);
      await page.context().addCookies([{ name, value, url: origin }]);
      await page.goto(`${origin}/?project=${id}&view=workspace`);
      const openHostSetup = async () => {
        await page.getByRole('button', { name: '主机配置', exact: true }).click();
        const host = page.locator('.host-manager-row').filter({ hasText: destination });
        await host.getByRole('button', { name: /的主机设置$/ }).click();
      };
      await openHostSetup();
      await page.getByRole('button', { name: '技能管理', exact: true }).click();
      const skillPanel = page.locator('.host-skill-settings');
      await skillPanel.getByText('host-review', { exact: true }).waitFor();
      const hostPicker = page.getByLabel('配置主机', { exact: true });
      await hostPicker.selectOption('service');
      await skillPanel.getByText('shared-review', { exact: true }).waitFor();
      await skillPanel.getByText('host-review', { exact: true }).waitFor({ state: 'detached' });
      await page.getByRole('button', { name: '插件管理', exact: true }).click();
      await hostPicker.selectOption('ssh:' + destination);
      const blender = page.locator('.plugin-card').filter({ has: page.getByRole('heading', { name: 'Blender', exact: true }) });
      await blender.getByRole('button', { name: '设置', exact: true }).click();
      await page.getByText('Blender 在网页工作区运行，模型文件保存到 SSH 工程目录。', { exact: true }).waitFor();
      await page.getByRole('switch', { name: '在当前工程中启用', exact: true }).waitFor();
      await page.getByRole('button', { name: '智能体供应商', exact: true }).click();
      await page.locator('.host-model-summary').filter({ hasText: 'Game Sparker' }).click();
      await page.locator('.builtin-model-tags').getByText('ssh-model-fixture', { exact: true }).waitFor();
      await page.getByRole('button', { name: '服务模型', exact: true }).click();
      await page.getByRole('button', { name: /^语义搜索/ }).click();
      await page.getByLabel('模型 ID', { exact: true }).fill('edited-ssh-embedding');
      await page.getByRole('button', { name: '保存', exact: true }).click();
      await page.getByText('已保存语义搜索模型。', { exact: true }).waitFor();
      assert.equal((await (await request(settings + '/semantic')).json()).model, 'edited-ssh-embedding');
      assert.equal((await (await request('/api/hosts/service/agent-settings/semantic')).json()), null);
      await page.getByRole('button', { name: '概览', exact: true }).click();
      await page.getByRole('button', { name: '查看主机工程', exact: true }).click();
      const picker = page.getByRole('dialog', { name: '筛选与切换项目', exact: true });
      await picker.getByText('SSH Terminal Fixture', { exact: true }).waitFor();
      assert.equal(await picker.getByText('像素农场', { exact: true }).count(), 0);
      await picker.getByRole('button', { name: '关闭项目列表', exact: true }).click();
      await page.getByRole('button', { name: '右栏添加标签', exact: true }).click();
      await page.getByRole('button', { name: '新建终端', exact: true }).click();
      const pane = page.locator('.terminal-pane');
      await pane.getByText(directory, { exact: true }).waitFor();
      await pane.getByText('欢迎进入 SSH 测试终端', { exact: true }).waitFor();
      await pane.locator('.xterm-helper-textarea').focus();
      await page.keyboard.insertText('browser-terminal');
      await page.keyboard.press('Enter');
      await pane.getByText('received browser-terminal', { exact: true }).waitFor();
      await page.getByRole('button', { name: '关闭 终端', exact: true }).click();
      await pane.waitFor({ state: 'detached' });
      for (let attempt = 0; closed < 3 && attempt < 50; attempt++) await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal(closed, 3);
      await page.getByRole('button', { name: '版本管理', exact: true }).click();
      await page.getByRole('button', { name: '更多 Git 操作', exact: true }).click();
      await page.getByRole('button', { name: /添加远端 origin/ }).click();
      const gitOrigin = 'ssh://fixture@example.invalid/project.git';
      await page.getByPlaceholder('仓库 URL', { exact: true }).fill(gitOrigin);
      assert.equal(await page.getByLabel('访问令牌（可选）', { exact: true }).count(), 0);
      const remoteSaved = page.waitForResponse((response: { url(): string; request(): { postData(): string | null }; status(): number }) =>
        response.url().endsWith('/directory/vcs') && response.request().postData()?.includes('"action":"origin"'));
      await page.getByRole('button', { name: '执行', exact: true }).click();
      assert.equal((await remoteSaved).status(), 200);
      assert.deepEqual(remoteArgs, ['remote', 'add', 'origin', gitOrigin]);
    } finally { await browser.close(); }
  }
});
