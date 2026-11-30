import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import sharp from 'sharp';
import type { AgentRun, Gallery, Project, Reference, Setup } from '../shared/contracts.ts';
import type { BoardGenerationCatalog, BoardGenerationRequest } from '../shared/whiteboard-generation.ts';
import { parseWhiteboard, whiteboardMime } from '../shared/whiteboard.ts';
import { createCompetitionApp } from '../server/competition.ts';
import { sha256 } from '../server/files.ts';
import { studioTemplates } from '../server/studio-projects.ts';
import type { StudioProject } from '../server/studio-projects.ts';

interface StudioBootstrap {
  competition: boolean;
  canCreate: boolean;
  setup: Setup;
  executionHost: { name: string; sshAliases: string[]; desktopWorkspace?: boolean };
  projects: (Project | StudioProject)[];
}

const origin = 'http://127.0.0.1';
const templates = ['pixel-farm', 'realistic-interior', 'cartoon-match'] as const;
const projectPath = (id: string) => `/api/projects/${id}`;

function sessionCookie(response: LightMyRequestResponse) {
  const header = response.headers['set-cookie'];
  const cookie = typeof header === 'string' ? header : header?.[0];
  assert(cookie);
  assert.match(cookie, /^gs-studio-session=[^;]+; Path=\/; HttpOnly; SameSite=Strict;/);
  return cookie.split(';', 1)[0];
}

function templateProjects(bootstrap: StudioBootstrap) {
  return bootstrap.projects.filter(project => 'templateId' in project);
}

test('a Studio Agent turn reads the selected skill and its bundled reference', async context => {
  const calls: { messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] }[] = [];
  const model = createServer(async (request, response) => {
    if (request.url === '/v1/models') {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ data: [{ id: 'skill-fixture' }] }));
      return;
    }
    if (request.url !== '/v1/chat/completions') { response.writeHead(404).end(); return; }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString()) as typeof calls[number];
    calls.push(body);
    const result = body.messages.find(message => message.role === 'tool');
    const delta = result ? { role: 'assistant', content: '已读取技能参考。' } : { role: 'assistant', tool_calls: [{ index: 0,
      id: 'skill-file-tool', type: 'function', function: { name: 'read_skill_file', arguments: '{"path":"references/checklist.md"}' } }] };
    const frame = (chunk: object, finish_reason: string | null) => `data: ${JSON.stringify({ id: 'skill-test', object: 'chat.completion.chunk',
      created: 1, model: 'skill-fixture', choices: [{ index: 0, delta: chunk, finish_reason }] })}\n\n`;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(frame(delta, null) + frame({}, result ? 'stop' : 'tool_calls') + 'data: [DONE]\n\n');
  }).listen(0, '127.0.0.1');
  await once(model, 'listening');
  context.after(() => new Promise<void>(resolve => model.close(() => resolve())));
  const address = model.address();
  assert(address && typeof address === 'object');
  const app = await createCompetitionApp({ dist: false, studio: { modelEnv: {
    GAMESPARKER_PI_LOCAL_URL: `http://127.0.0.1:${address.port}/v1`, GAMESPARKER_PI_LOCAL_MODEL: 'skill-fixture', GAMESPARKER_PI_LOCAL_KEY: 'fixture-key',
  } } });
  context.after(() => app.close());
  const bootstrap = await app.inject({ url: '/api/bootstrap', headers: { host: '127.0.0.1' } });
  const project = templateProjects(bootstrap.json<StudioBootstrap>())[0];
  const request = (url: string, options: Omit<InjectOptions, 'url'> = {}) => app.inject({ url, ...options,
    headers: { host: '127.0.0.1', origin, 'sec-fetch-site': 'same-origin', cookie: sessionCookie(bootstrap) } });
  const installed = await request('/api/hosts/service/agent-settings/skills', { method: 'POST', payload: { files: [
    { path: 'SKILL.md', data: Buffer.from('---\nname: touch-review\ndescription: Review touch.\n---\nFollow reference checklist 74.').toString('base64') },
    { path: 'references/checklist.md', data: Buffer.from('Check target touch-fixture-429.').toString('base64') },
  ] } });
  assert.equal(installed.statusCode, 200, installed.payload);
  const collection = projectPath(project.id) + '/conversations';
  const created = await request(collection, { method: 'POST', payload: { runner: 'pi' } });
  assert.equal(created.statusCode, 200, created.payload);
  const id = randomUUID();
  const run = await request(`${collection}/${created.json().id}/runs`, { method: 'POST', payload: {
    id, prompt: '检查试玩布局。', references: [], skillId: installed.json()[0].id,
  } });
  assert.equal(run.statusCode, 202, run.payload);
  const runPath = projectPath(project.id) + '/runs/' + id;
  let state;
  for (let attempt = 0; attempt < 80; attempt++) {
    state = (await request(runPath)).json();
    if (state.status !== 'queued' && state.status !== 'running') break;
    await delay(100);
  }
  assert.equal(state?.status, 'succeeded', JSON.stringify(state));
  assert.equal(state.answer, '已读取技能参考。');
  assert(calls[0]?.tools?.some(tool => tool.function.name === 'read_skill_file'));
  assert.match(JSON.stringify(calls[0]?.messages), /Follow reference checklist 74/);
  assert.match(JSON.stringify(calls.at(-1)?.messages.find(message => message.role === 'tool')), /touch-fixture-429/);
});

test('Studio queues several follow-ups in one conversation, including in Plan mode', async context => {
  type ModelRequest = { messages: { role: string; content: string | { text?: string }[] }[]; tools?: { function: { name: string } }[] };
  function modelPrompt({ messages }: ModelRequest) {
    const content = messages.findLast(message => message.role === 'user')?.content;
    return typeof content === 'string' ? content : (content ?? []).map(block => block.text ?? '').join('\n');
  }
  const calls: ModelRequest[] = [];
  const release = Promise.withResolvers<void>();
  const model = createServer(async (request, response) => {
    if (request.url === '/v1/models') {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ data: [{ id: 'queue-fixture' }] }));
      return;
    }
    if (request.url !== '/v1/chat/completions') { response.writeHead(404).end(); return; }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString()) as ModelRequest;
    calls.push(body);
    if (modelPrompt(body).includes('fixture-hold')) await release.promise;
    const frame = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({ id: 'queue-test', object: 'chat.completion.chunk',
      created: 1, model: 'queue-fixture', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(frame({ role: 'assistant', content: 'Fixture answer.' }, null) + frame({}, 'stop') + 'data: [DONE]\n\n');
  }).listen(0, '127.0.0.1');
  await once(model, 'listening');
  context.after(() => {
    release.resolve();
    return new Promise<void>(resolve => model.close(() => resolve()));
  });
  const address = model.address();
  assert(address && typeof address === 'object');
  const app = await createCompetitionApp({ dist: false, studio: { modelEnv: {
    GAMESPARKER_PI_LOCAL_URL: `http://127.0.0.1:${address.port}/v1`, GAMESPARKER_PI_LOCAL_MODEL: 'queue-fixture',
    GAMESPARKER_PI_LOCAL_KEY: 'fixture-key',
  } } });
  context.after(() => app.close());
  const bootstrap = await app.inject({ url: '/api/bootstrap', headers: { host: '127.0.0.1' } });
  const project = templateProjects(bootstrap.json<StudioBootstrap>())[0];
  const collection = projectPath(project.id) + '/conversations';
  const runsRoot = projectPath(project.id) + '/runs/';
  const request = (url: string, options: Omit<InjectOptions, 'url'> = {}) => app.inject({ url, ...options,
    headers: { host: '127.0.0.1', origin, 'sec-fetch-site': 'same-origin', cookie: sessionCookie(bootstrap) } });
  async function newConversation(planMode = false) {
    const created = await request(collection, { method: 'POST', payload: { runner: 'pi', planMode } });
    assert.equal(created.statusCode, 200, created.payload);
    return `${collection}/${created.json().id}/runs`;
  }
  async function send(path: string, prompt: string, queue = false, expected = 202) {
    const id = randomUUID();
    const result = await request(path, { method: 'POST', payload: { id, prompt, queue, references: [] } });
    assert.equal(result.statusCode, expected, result.payload);
    return id;
  }
  async function waitForRun(id: string, ready: (run: AgentRun) => boolean) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const result = await request(runsRoot + id);
      assert.equal(result.statusCode, 200, result.payload);
      const run = result.json<AgentRun>();
      if (ready(run)) return run;
      await delay(100);
    }
    assert.fail('Agent run did not reach the expected state.');
  }
  const plan = await newConversation(true);
  const active = await send(plan, 'fixture-hold plan');
  assert.equal((await waitForRun(active, run => run.steerReady === true)).planMode, true);
  const parallel = await send(await newConversation(), 'fixture-hold execution');
  await waitForRun(parallel, run => run.steerReady === true);
  await send(await newConversation(), 'fixture third conversation', false, 429);

  const queued = await send(plan, 'fixture first queued', true);
  const steering = await send(plan, 'fixture steering', true);
  const removed = await send(plan, 'fixture removed', true);
  const last = await send(plan, 'fixture last queued', true);
  const edit = await request(runsRoot + queued + '/queue', { method: 'PATCH', payload: { prompt: 'fixture edited' } });
  assert.equal(edit.statusCode, 200, edit.payload);
  assert.equal(edit.json<AgentRun>().prompt, 'fixture edited');
  assert.equal((await request(runsRoot + removed + '/queue', { method: 'DELETE' })).statusCode, 204);
  const steer = await request(runsRoot + active + '/steer', { method: 'POST', payload: { queuedRunId: steering } });
  assert.equal(steer.statusCode, 200, steer.payload);
  assert.equal(steer.json<AgentRun>().steering?.[0]?.text, 'fixture steering');
  const history = (await request(plan)).json<AgentRun[]>();
  assert.deepEqual(history.filter(run => run.queuedByUser).map(run => run.id), [queued, last]);

  release.resolve();
  for (const id of [active, parallel, queued, last]) {
    const run = await waitForRun(id, item => item.status !== 'queued' && item.status !== 'running');
    assert.equal(run.status, 'succeeded', run.error ?? undefined);
  }
  const followUps = calls.map(modelPrompt).filter(prompt => !prompt.includes('fixture-hold'));
  assert.deepEqual(followUps.map(prompt => prompt.replace(/^.*本轮需求：/s, '')), [
    'fixture steering', 'fixture edited', 'fixture last queued',
  ]);
  const planTools = calls[0].tools?.map(tool => tool.function.name) ?? [];
  assert(planTools.includes('find_assets'));
  assert(!planTools.includes('create_html_game'));
  assert(calls.find(call => modelPrompt(call).includes('fixture-hold execution'))?.tools?.some(tool => tool.function.name === 'create_html_game'));
  assert.match(JSON.stringify(calls[0].messages), /你在 GameSparker 的计划模式/);
});

test('Studio creates isolated editable projects and reports unconfigured generation honestly', async context => {
  const app = await createCompetitionApp({ dist: false, studio: { secret: Buffer.alloc(32, 41) } });
  context.after(() => app.close());

  function browser(cookie?: string) {
    return (url: string, options: Omit<InjectOptions, 'url'> = {}) => app.inject({ ...options, url,
      headers: { host: '127.0.0.1', origin, 'sec-fetch-site': 'same-origin', ...(cookie ? { cookie } : {}), ...options.headers },
    });
  }

  const firstBootstrap = await browser()('/api/bootstrap');
  assert.equal(firstBootstrap.statusCode, 200);
  assert.equal(firstBootstrap.headers['cache-control'], 'private, no-store');
  const alphaCookie = sessionCookie(firstBootstrap);
  const alpha = browser(alphaCookie);
  const start = firstBootstrap.json<StudioBootstrap>();
  assert.equal(start.competition, true);
  assert.equal(start.canCreate, true);
  assert.deepEqual(start.setup, { status: 'pending', step: 'welcome', runner: 'pi' });
  const setup = { status: 'skipped', step: 'start', runner: 'pi' };
  assert.deepEqual((await alpha('/api/onboarding', { method: 'PUT', payload: setup })).json(), setup);
  assert.equal((await alpha('/api/hosts/service/agent-settings/agents/scan')).statusCode, 200);
  assert.equal((await alpha('/api/hosts/service/agent-settings/providers')).statusCode, 200);
  assert.deepEqual(start.executionHost, { name: '网页工作区', sshAliases: [] });
  const defaults = templateProjects(start);
  assert.equal(start.projects.length, templates.length);
  assert.deepEqual(new Set(defaults.map(project => project.templateId)), new Set(templates));
  for (const project of defaults) {
    assert.equal(project.role, 'owner');
    assert.equal(project.location, null);
    assert.equal(project.localSample, false);
    assert.equal(project.templateDefault, true);
    assert.equal(project.templatePublicId, studioTemplates[project.templateId].id);
    assert(project.entry);
  }

  const retained = await alpha('/api/bootstrap');
  assert.equal(retained.statusCode, 200);
  assert.equal(retained.headers['set-cookie'], undefined);
  assert.deepEqual(retained.json<StudioBootstrap>().projects, start.projects);
  assert.deepEqual(retained.json<StudioBootstrap>().setup, setup);

  const secondBootstrap = await browser()('/api/bootstrap');
  assert.equal(secondBootstrap.statusCode, 200);
  const betaCookie = sessionCookie(secondBootstrap);
  assert.notEqual(betaCookie, alphaCookie);
  const beta = browser(betaCookie);
  assert.deepEqual(secondBootstrap.json<StudioBootstrap>().setup, start.setup);
  const betaDefaults = templateProjects(secondBootstrap.json<StudioBootstrap>());
  assert.equal(betaDefaults.length, defaults.length);
  assert(betaDefaults.every(project => !defaults.some(other => other.id === project.id)));

  const skillPath = '/api/hosts/service/agent-settings/skills';
  const alphaSkillCatalog = projectPath(defaults[0].id) + '/agent-skills';
  const betaSkillCatalog = projectPath(betaDefaults[0].id) + '/agent-skills';
  const skillFile = { path: 'SKILL.md', data: Buffer.from('---\nname: farm-review\ndescription: Review farm layout.\n---\nCheck the touch targets.').toString('base64') };
  assert.equal((await browser()(skillPath)).statusCode, 401);
  assert.equal((await alpha(skillPath, { method: 'POST', payload: { files: [skillFile, { path: '../outside.txt', data: 'eA==' }] } })).statusCode, 400);
  const install = await alpha(skillPath, { method: 'POST', payload: { files: [skillFile] } });
  assert.equal(install.statusCode, 200, install.payload);
  const [skill] = install.json<{ id: string; name: string; enabled: boolean }[]>();
  assert.equal(skill.name, 'farm-review');
  assert.equal(skill.enabled, true);
  assert.deepEqual((await beta(skillPath)).json(), []);
  assert.deepEqual((await beta(betaSkillCatalog)).json(), []);
  assert.equal((await beta(alphaSkillCatalog)).statusCode, 404);
  assert.equal((await alpha(alphaSkillCatalog)).json()[0].id, skill.id);
  assert.equal((await alpha(skillPath, { method: 'PUT', payload: { id: skill.id, enabled: false } })).json()[0].enabled, false);
  assert.deepEqual((await alpha(alphaSkillCatalog)).json(), []);
  assert.equal((await alpha(skillPath, { method: 'PUT', payload: { id: skill.id, enabled: true } })).json()[0].enabled, true);
  assert.deepEqual((await alpha(skillPath, { method: 'DELETE', payload: { id: skill.id } })).json(), []);

  const clones: StudioProject[] = [];
  for (const templateId of templates) {
    const input = { id: randomUUID(), name: `${studioTemplates[templateId].name} 工作副本`, templateId };
    const created = await alpha('/api/projects', { method: 'POST', payload: input });
    assert.equal(created.statusCode, 201, created.payload);
    const clone = created.json<StudioProject>();
    const original = defaults.find(project => project.templateId === templateId);
    assert(original?.entry);
    assert(clone.entry);
    assert.equal(clone.id, input.id);
    assert.equal(clone.name, input.name);
    assert.equal(clone.templateId, templateId);
    assert.equal(clone.templateDefault, false);
    assert.equal(clone.templatePublicId, original.templatePublicId);
    assert.notEqual(clone.entry.assetId, original.entry.assetId);
    assert.notEqual(clone.entry.versionId, original.entry.versionId);
    const play = await alpha(`${projectPath(clone.id)}/assets/${clone.entry.assetId}/versions/${clone.entry.versionId}/html-preview`);
    assert.equal(play.statusCode, 200);
    assert.match(play.headers['content-type'] as string, /^text\/html/);
    assert.match(play.payload, /<!doctype html>/i);
    assert.match(play.headers['content-security-policy'] as string, /sandbox allow-scripts/);
    clones.push(clone);
  }

  const [shareProject] = clones;
  assert(shareProject?.entry);
  const farmPath = `${projectPath(shareProject.id)}/assets/${shareProject.entry.assetId}/versions/${shareProject.entry.versionId}/html-preview`;
  const linkPath = farmPath + '/phone-link';
  assert.equal((await browser()(linkPath, { method: 'POST' })).statusCode, 401);
  assert.equal((await beta(linkPath, { method: 'POST' })).statusCode, 404);
  assert.equal((await alpha(linkPath, { method: 'POST', headers: { origin: 'https://example.invalid' } })).statusCode, 403);
  const offered = await alpha(linkPath, { method: 'POST' });
  assert.equal(offered.statusCode, 200, offered.payload);
  assert.equal(offered.headers['cache-control'], 'private, no-store');
  const link = offered.json<{ token: string; url: string; qr: string; expiresAt: number }>();
  assert.match(link.token, /^[A-Za-z0-9_-]{32}$/);
  assert.match(link.qr, /^data:image\/png;base64,/);
  assert(link.expiresAt > Date.now());
  const sharedPath = `/api/phone-preview/${link.token}`;
  assert.equal(link.url, `${origin}${sharedPath}`);
  const publicGame = await browser()(sharedPath);
  assert.equal(publicGame.statusCode, 200);
  assert.equal(publicGame.headers['cache-control'], 'private, no-store');
  assert.equal(publicGame.headers['referrer-policy'], 'no-referrer');
  assert.match(publicGame.headers['content-security-policy'] as string, /sandbox allow-scripts;.*connect-src 'none';.*frame-ancestors 'none'/);
  assert.equal(publicGame.payload, (await alpha(farmPath)).payload);
  assert.equal((await browser()(`${projectPath(shareProject.id)}/gallery`)).statusCode, 404);
  assert.equal((await beta(sharedPath, { method: 'DELETE' })).statusCode, 404);
  assert.equal((await browser()(sharedPath)).statusCode, 200);
  assert.equal((await alpha(sharedPath, { method: 'DELETE' })).statusCode, 204);
  assert.equal((await browser()(sharedPath)).statusCode, 404);

  const localShare = '/api/studio/local-html-preview/phone-link';
  const localPage = '<!doctype html><h1>Local HTML fixture</h1>';
  const payload = { method: 'POST' as const, headers: { 'content-type': 'text/plain' }, payload: localPage };
  assert.equal((await browser()(localShare, payload)).statusCode, 401);
  assert.equal((await alpha(localShare, { ...payload, headers: { ...payload.headers, origin: 'https://example.invalid' } })).statusCode, 403);
  const localLink = await alpha(localShare, payload);
  assert.equal(localLink.statusCode, 200, localLink.payload);
  const localPhonePath = '/api/phone-preview/' + localLink.json<{ token: string }>().token;
  const localPhone = await browser()(localPhonePath);
  assert.equal(localPhone.payload, localPage);
  assert.equal(localPhone.headers['cache-control'], 'private, no-store');
  assert.match(localPhone.headers['content-security-policy'] as string, /sandbox allow-scripts;.*connect-src 'none';.*frame-ancestors 'none'/);
  assert.equal((await beta(localPhonePath, { method: 'DELETE' })).statusCode, 404);
  assert.equal((await alpha(localPhonePath, { method: 'DELETE' })).statusCode, 204);
  assert.equal((await browser()(localPhonePath)).statusCode, 404);

  const blankInput = { id: randomUUID(), name: '独立空白工程' };
  const blankResponse = await alpha('/api/projects', { method: 'POST', payload: blankInput });
  assert.equal(blankResponse.statusCode, 201, blankResponse.payload);
  assert.equal(blankResponse.json<Project>().id, blankInput.id);
  const blankGallery = await alpha(`${projectPath(blankInput.id)}/gallery`);
  assert.equal(blankGallery.statusCode, 200);
  assert.deepEqual(blankGallery.json<Gallery>().assets, []);
  const alphaProjects = (await alpha('/api/bootstrap')).json<StudioBootstrap>().projects;
  assert.equal(alphaProjects.length, defaults.length + clones.length + 1);
  assert(alphaProjects.some(project => project.id === blankInput.id && project.name === blankInput.name && !('templateId' in project)));
  assert.deepEqual((await beta('/api/bootstrap')).json<StudioBootstrap>().projects, betaDefaults);

  const farm = clones.find(project => project.templateId === 'pixel-farm');
  assert(farm?.entry);
  const base = projectPath(farm.id);
  const gallery = (await alpha(base + '/gallery')).json<Gallery>();
  const board = gallery.assets.find(asset => asset.latest.mime === whiteboardMime);
  assert(board);
  const boardFile = await alpha(board.latest.fileUrl);
  assert.equal(boardFile.statusCode, 200);
  assert.equal(boardFile.headers['cache-control'], 'private, no-store');
  const document = parseWhiteboard(boardFile.payload);
  const imageNode = document.nodes.find(node => node.type === 'file' && node.mime === 'image/png');
  assert(imageNode?.type === 'file');
  const image = gallery.assets.find(asset => asset.id === imageNode.assetId && asset.latest.id === imageNode.versionId);
  assert(image);
  const source = await alpha(image.latest.fileUrl);
  assert.equal(source.statusCode, 200);
  const width = Math.floor(image.latest.width / 2), height = Math.floor(image.latest.height / 2);
  const cropped = await sharp(source.rawPayload).extract({ left: 0, top: 0, width, height }).png().toBuffer();
  const imageQuery = new URLSearchParams({ operationId: randomUUID(), filename: image.latest.filename,
    folder: image.folder, baseVersionId: image.latest.id });
  const cropRequest = { method: 'POST', headers: { 'content-type': 'image/png' }, payload: cropped } as const;
  const cropUrl = `${base}/assets/${image.id}/versions?${imageQuery}`;
  const cropResponse = await alpha(cropUrl, cropRequest);
  assert.equal(cropResponse.statusCode, 201, cropResponse.payload);
  const crop = cropResponse.json<Reference>();
  assert.equal(crop.assetId, image.id);
  assert.notEqual(crop.versionId, image.latest.id);
  const cropFile = await alpha(`${base}/assets/${crop.assetId}/versions/${crop.versionId}/file`);
  assert.deepEqual(cropFile.rawPayload, cropped);

  const updatedBoard = { ...document, nodes: document.nodes.map(node => node.id === imageNode.id
    ? { ...imageNode, x: imageNode.x + 24, versionId: crop.versionId } : node) };
  const boardQuery = new URLSearchParams({ operationId: randomUUID(), filename: board.latest.filename,
    folder: board.folder, baseVersionId: board.latest.id });
  const boardVersion = await alpha(`${base}/assets/${board.id}/versions?${boardQuery}`, {
    method: 'POST', headers: { 'content-type': whiteboardMime }, payload: Buffer.from(JSON.stringify(updatedBoard)),
  });
  assert.equal(boardVersion.statusCode, 201, boardVersion.payload);
  const savedBoard = boardVersion.json<Reference>();
  assert.equal(savedBoard.assetId, board.id);
  const savedBoardFile = await alpha(`${base}/assets/${savedBoard.assetId}/versions/${savedBoard.versionId}/file`);
  assert.deepEqual(parseWhiteboard(savedBoardFile.payload), updatedBoard);
  const unchangedFarm = defaults.find(project => project.templateId === 'pixel-farm');
  assert(unchangedFarm);
  const defaultGallery = (await alpha(projectPath(unchangedFarm.id) + '/gallery')).json<Gallery>();
  const unchangedImage = defaultGallery.assets.find(asset => asset.folder === image.folder && asset.latest.filename === image.latest.filename);
  assert.equal(unchangedImage?.latest.sha256, sha256(source.rawPayload));

  assert.equal((await beta(base + '/gallery')).statusCode, 404);
  assert.equal((await beta(cropUrl, cropRequest)).statusCode, 404);
  assert.equal((await browser()(image.latest.fileUrl)).statusCode, 404);
  const betaFarm = betaDefaults.find(project => project.templateId === 'pixel-farm');
  assert(betaFarm);
  assert.equal((await beta(`${projectPath(betaFarm.id)}/assets/${crop.assetId}/versions/${crop.versionId}/file`)).statusCode, 404);
  assert.equal((await alpha('/api/hosts/local/capabilities')).statusCode, 404);
  assert.equal((await alpha('/api/agent-settings/providers')).statusCode, 404);

  const jobsPath = base + '/agent-settings/board-jobs';
  const catalog = await alpha(jobsPath + '/catalog');
  assert.equal(catalog.statusCode, 200);
  assert.equal(catalog.headers['cache-control'], 'private, no-store');
  assert.deepEqual(catalog.json<BoardGenerationCatalog>().providers.image, []);
  assert.equal((await beta(jobsPath + '/catalog')).statusCode, 404);
  const submission: BoardGenerationRequest = { id: randomUUID(), use: 'image', provider: 'local-image', prompt: '生成一张农场图标' };
  const unconfigured = await alpha(jobsPath, { method: 'POST', payload: submission });
  assert.equal(unconfigured.statusCode, 409);
  assert.deepEqual(unconfigured.json(), { error: '请选择已配置的生成模型。' });
  assert.equal((await alpha(`${jobsPath}/${submission.id}`)).statusCode, 404);
});
