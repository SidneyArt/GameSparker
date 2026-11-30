import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import test from 'node:test';
import type pg from 'pg';
import type { ReferenceSnapshot } from '../shared/contracts.ts';
import { AgentBrowsers } from '../server/agent-browser.ts';
import { AgentStage } from '../server/agent-stage.ts';
import { workspaceTools } from '../server/agent-tools.ts';
import { FileObjects } from '../server/files.ts';
import { createCompetitionApp } from '../server/competition.ts';
import { projectHtmlPath } from '../web/studio-playtest.ts';
import type { BrowserCommand } from '../shared/browser-control.ts';

test('device and layout tools use the shared preview channel and validate orientation', async () => {
  const commands: BrowserCommand[] = [];
  const pool = { query: async () => ({ rows: [{ role: 'owner' }] }) } as unknown as pg.Pool;
  const tools = workspaceTools(pool, new FileObjects('.'), randomUUID(), 'owner', new AgentStage('.', []),
    new AbortController().signal, false, false, async () => undefined, { browser: {
      async run(command) { commands.push(command); return { value: {} }; },
      async game() { return { filename: 'game.html', previewUrl: '/fixture' }; },
    } });
  const call = (name: string, input: object) => tools.find(tool => tool.name === name)!.execute(input);
  await call('browser_list_devices', {});
  await call('browser_set_device', { device: 'iPhone 17e', orientation: 'landscape' });
  await call('browser_check_layout', {});
  await call('browser_check_layout', { device: 'iPad Mini' });
  await call('browser_set_device', { device: null });
  await assert.rejects(call('browser_check_layout', { orientation: 'portrait' }), /设备名称/);
  await assert.rejects(call('browser_set_device', { device: 'iPad Mini', orientation: 'sideways' }));
  await assert.rejects(call('browser_check_layout', { device: 'iPad Mini', width: 4096 }));
  assert.deepEqual(JSON.parse(JSON.stringify(commands)), [
    { action: 'listDevices' }, { action: 'setDevice', selection: { name: 'iPhone 17e', orientation: 'landscape' } },
    { action: 'checkLayout' }, { action: 'checkLayout', selection: { name: 'iPad Mini' } },
    { action: 'setDevice', selection: { name: null } },
  ]);
});

test('playtest selects exact project paths and asset versions', async () => {
  const projectId = randomUUID(), assetId = randomUUID(), versionId = randomUUID(), foreign = randomUUID(), image = randomUUID();
  const commands: BrowserCommand[] = [];
  const pool = { async query(sql: string, args: string[]) {
    if (sql.includes("concat_ws('/',nullif(a.folder,''),v.filename)")) {
      return { rows: args[0] === projectId && args[1] === 'Levels/Stage.html' ? [{ assetId, versionId }] : [] };
    }
    if (sql.includes('AND v.id=$3')) {
      const selected = args[2];
      return { rows: args[0] === projectId && (selected === versionId || selected === image)
        ? [{ assetId, id: selected, mime: selected === image ? 'image/png' : 'text/html', filename: 'Stage.html' }] : [] };
    }
    return { rows: [{ role: 'owner' }] };
  } } as unknown as pg.Pool;
  const reference = { assetId, versionId, version: { id: versionId, mime: 'text/html' } } as ReferenceSnapshot;
  const opener = (references: ReferenceSnapshot[]) => workspaceTools(pool, new FileObjects('.'), projectId, 'owner', new AgentStage('.', references),
    new AbortController().signal, false, false, async () => undefined, { browser: {
      documentsOnly: true,
      async run(command) { commands.push(command); return { value: {} }; },
      async game(outputId) { return { filename: 'game.html', previewUrl: '/fixture/' + (outputId ?? 'entry') }; },
    } }).find(tool => tool.name === 'browser_open_game')!;
  const open = opener([]);
  await open.execute({ path: './Levels/Stage.html' });
  await open.execute({ versionId });
  await opener([reference]).execute({});
  for (const command of commands.splice(0)) assert.deepEqual(command, { action: 'open', target: { kind: 'document', document: {
    filename: 'Stage.html', previewUrl: `/api/projects/${projectId}/assets/${assetId}/versions/${versionId}/html-preview`,
  } } });
  await open.execute({});
  await open.execute({ outputId: foreign });
  assert.deepEqual(commands.splice(0).map(command => command.action === 'open' && command.target.kind === 'document' && command.target.document.previewUrl),
    ['/fixture/entry', '/fixture/' + foreign]);
  await assert.rejects(open.execute({ versionId: foreign }), /找不到该素材版本/);
  await assert.rejects(open.execute({ versionId: image }), /仅支持 HTML/);
  await assert.rejects(open.execute({ path: 'Stage.html' }), /找不到该 HTML/);
  await assert.rejects(open.execute({ path: '../Stage.html' }));
  await assert.rejects(open.execute({ path: 'Levels/Stage.html', versionId }), /请选择一个/);
  await assert.rejects(opener([reference, { ...reference, versionId: foreign }]).execute({}), /多个 HTML/);
  assert.deepEqual(commands, []);
});

test('project links resolve from the current folder without leaving the project', () => {
  assert.deepEqual(projectHtmlPath('../Levels/Finish%20line.html?mode=review#score', 'Menus'),
    { path: 'Levels/Finish line.html', suffix: '?mode=review#score' });
  assert.deepEqual(projectHtmlPath('/index.html', 'Menus'), { path: 'index.html', suffix: '' });
  for (const href of ['../../index.html', '/%2E%2E/index.html', '../Some%2fFolder/index.html', '//example.invalid/index.html',
    'https://example.invalid/index.html', '#score', '../image.png']) {
    assert.equal(projectHtmlPath(href, 'Menus'), undefined);
  }
});

const dist = process.env.GAMESPARKER_AGENT_BROWSER_DIST;
test('the Studio Agent opens and plays the specified project page in a real browser', { skip: !dist, timeout: 75_000 }, async context => {
  const steps = [
    ['browser_open_game', { path: '第二关/Stage.html' }],
    ['browser_set_device', { device: 'iPhone 18 Pro Max', orientation: 'landscape' }],
    ['browser_snapshot', {}],
    ['browser_click', { ref: 'e1' }],
    ['browser_snapshot', {}],
    ['browser_click', { ref: 'e2' }],
    ['browser_snapshot', {}],
  ] as const;
  let observation = '';
  const model = createServer(async (request, response) => {
    if (request.url === '/v1/models') {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ data: [{ id: 'browser-fixture' }] }));
      return;
    }
    if (request.url !== '/v1/chat/completions') { response.writeHead(404).end(); return; }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const { messages } = JSON.parse(Buffer.concat(chunks).toString()) as { messages: { role: string; content: unknown }[] };
    const turn = messages.findLastIndex(item => item.role === 'user');
    const progress = messages.slice(turn + 1).filter(item => item.role === 'tool');
    const step = steps[progress.length];
    observation = JSON.stringify(progress);
    const delta = step ? { role: 'assistant', tool_calls: [{ index: 0, id: 'playtest-' + progress.length, type: 'function',
      function: { name: step[0], arguments: JSON.stringify(step[1]) } }] }
      : { role: 'assistant', content: '指定关卡复测完成。' };
    const frame = (chunk: object, finish_reason: string | null) => `data: ${JSON.stringify({ id: 'browser-fixture',
      object: 'chat.completion.chunk', created: 1, model: 'browser-fixture', choices: [{ index: 0, delta: chunk, finish_reason }] })}\n\n`;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(frame(delta, null) + frame({}, step ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
  }).listen(0, '127.0.0.1');
  await once(model, 'listening');
  context.after(() => { model.closeAllConnections(); model.close(); });
  const address = model.address();
  assert(address && typeof address === 'object');
  const app = await createCompetitionApp({ dist, studio: { modelEnv: {
    GAMESPARKER_PI_LOCAL_URL: `http://127.0.0.1:${address.port}/v1`, GAMESPARKER_PI_LOCAL_MODEL: 'browser-fixture',
  } } });
  context.after(() => app.close());
  const origin = await app.listen({ port: 0, host: '127.0.0.1' });
  const { chromium } = createRequire(import.meta.url)(process.env.GAMESPARKER_PLAYWRIGHT || 'playwright');
  const browser = await chromium.launch({ channel: 'chrome', args: ['--mute-audio', '--disable-extensions'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    const errors: string[] = [];
    page.on('pageerror', (error: Error) => errors.push(error.message));
    const request = page.context().request;
    const headers = { origin };
    assert.equal((await request.get(origin + '/api/bootstrap')).status(), 200);
    assert.equal((await request.put(origin + '/api/onboarding', { headers, data: { status: 'skipped', step: 'start', runner: 'pi' } })).status(), 200);
    const id = randomUUID();
    const projectApi = origin + '/api/projects/' + id;
    assert.equal((await request.post(origin + '/api/projects', { headers, data: { id, name: 'Playtest fixture' } })).status(), 201);
    for (const [folder, heading] of [['序章', 'Intro level'], ['第二关', 'Selected level']]) {
      const query = new URLSearchParams({ folder, filename: 'Stage.html', operationId: randomUUID() });
      const html = '<!doctype html><meta charset="utf-8"><h1>' + heading + '</h1>'
        + '<button type="button" onclick="document.querySelector(\'output\').textContent=\'Level clicked\'">Start level</button><output></output>'
        + '<a href="../结算/Finish%20line.html?mode=review#score">Next level</a><a href="./Missing.html">Missing level</a>';
      assert.equal((await request.post(projectApi + '/assets?' + query,
        { headers: { ...headers, 'Content-Type': 'application/octet-stream' }, data: Buffer.from(html) })).status(), 201);
    }
    const finishQuery = new URLSearchParams({ folder: '结算', filename: 'Finish line.html', operationId: randomUUID() });
    const finishHtml = '<!doctype html><meta charset="utf-8"><h1 id="score">Finish line</h1><output></output>'
      + '<script>document.querySelector("output").textContent = new URLSearchParams(location.search).get("mode") + location.hash;</script>';
    assert.equal((await request.post(projectApi + '/assets?' + finishQuery,
      { headers: { ...headers, 'Content-Type': 'application/octet-stream' }, data: Buffer.from(finishHtml) })).status(), 201);
    await page.goto(origin + '/?project=' + id + '&view=workspace');
    const composer = page.getByRole('textbox', { name: 'Agent 需求', exact: true });
    await composer.fill('用 iPhone 18 Pro Max 横屏试玩第二关/Stage.html。');
    await page.getByRole('button', { name: '发送 Agent 需求', exact: true }).click();
    await page.getByText('指定关卡复测完成。', { exact: true }).waitFor({ timeout: 35_000 });
    const frame = page.locator('.html-browser:visible .browser-viewport iframe').contentFrame();
    await frame.getByRole('heading', { name: 'Finish line', exact: true }).waitFor();
    await frame.getByText('review#score', { exact: true }).waitFor();
    assert.deepEqual(await frame.locator('body').evaluate(() => [innerWidth, innerHeight]), [956, 440]);
    assert.match(observation, /Selected level/);
    assert.match(observation, /Level clicked/);
    assert.match(observation, /review#score/);
    assert.doesNotMatch(observation, /Intro level/);
    await page.getByRole('button', { name: '后退', exact: true }).click();
    await frame.getByRole('heading', { name: 'Selected level', exact: true }).waitFor();
    await page.getByRole('button', { name: '前进', exact: true }).click();
    await frame.getByText('review#score', { exact: true }).waitFor();
    await page.getByRole('button', { name: '后退', exact: true }).click();
    await frame.getByRole('link', { name: 'Missing level', exact: true }).click();
    await page.getByText('工程中找不到该 HTML 文件。', { exact: true }).waitFor();
    await frame.getByRole('link', { name: 'Next level', exact: true }).click();
    await frame.getByText('review#score', { exact: true }).waitFor();
    assert.deepEqual(await frame.locator('body').evaluate(() => [innerWidth, innerHeight]), [956, 440]);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('browser commands are delivered in order to the originating desktop only', async () => {
  const browsers = new AgentBrowsers();
  const turn = { projectId: randomUUID(), login: 'owner', conversationId: randomUUID() };
  const key = randomUUID(), id = randomUUID();
  await browsers.withRun(id, turn, key, async () => ({ status: 'queued' }));
  assert.equal(browsers.forClient(id, turn.projectId, turn.login, randomUUID()), undefined);
  assert.equal(browsers.forClient(id, turn.projectId, 'different-owner', key), undefined);
  assert.equal(browsers.forTurn(id, { ...turn, conversationId: randomUUID() }), undefined);
  const agent = browsers.forTurn(id, turn);
  const desktop = browsers.forClient(id, turn.projectId, turn.login, key);
  assert(agent && desktop);
  const signal = new AbortController().signal;
  const first = agent.execute({ action: 'snapshot' }, signal);
  const second = agent.execute({ action: 'click', target: { ref: 'e1' } }, signal);
  const { request } = await desktop.next(signal);
  assert.equal(request?.command.action, 'snapshot');
  const following = desktop.next(signal);
  desktop.reply(randomUUID(), { value: { ignored: true } });
  desktop.reply(request!.id, { value: { elements: ['e1'] } });
  assert.deepEqual(await first, { value: { elements: ['e1'] } });
  const next = (await following).request;
  assert.deepEqual(next?.command, { action: 'click', target: { ref: 'e1' } });
  desktop.reply(request!.id, { value: { ignored: true } });
  desktop.reply(next!.id, { value: { performed: 'click' } });
  assert.deepEqual(await second, { value: { performed: 'click' } });
  const waiting = desktop.next(signal);
  browsers.close(id);
  assert.deepEqual(await waiting, { done: true });
});

test('a cancelled browser command is removed before the desktop can claim it', async () => {
  const browsers = new AgentBrowsers();
  const turn = { projectId: randomUUID(), login: 'owner', conversationId: randomUUID() };
  const id = randomUUID();
  await browsers.withRun(id, turn, randomUUID(), async () => ({ status: 'queued' }));
  const channel = browsers.forTurn(id, turn)!;
  const controller = new AbortController();
  const command = channel.execute({ action: 'press', key: 'Space' }, controller.signal);
  controller.abort();
  await assert.rejects(command, { name: 'AbortError' });
  const waiting = channel.next(AbortSignal.timeout(500));
  browsers.close(id);
  assert.deepEqual(await waiting, { done: true });
});
