import { createReadStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import Fastify from 'fastify';
import type { FastifyRequest } from 'fastify';
import staticFiles from '@fastify/static';
import sharp from 'sharp';
import { z } from 'zod';
import { protect, requireProject } from './access.ts';
import { AgentWorker, createConversation, editLatestRun, enqueueRun, forkConversation, getRun, listConversations, listRuns, updateConversation } from './agent.ts';
import { agentAttachmentsSchema, readRunAttachment } from './agent-attachments.ts';
import { AgentSettings, agentConnectionSchema, imageConnectionSchema, modelProbeSchema, semanticConnectionSchema, visionConnectionSchema } from './agent-settings.ts';
import { remoteAgentCapabilities, remoteAgentDestination } from './agent-host.ts';
import { asepriteImage, asepriteInfo } from './aseprite.ts';
import { maxDeliveryAssets, maxPackageInputBytes, planAssetPackage, readAssetPackage } from './asset-package.ts';
import { AppError, readConfig } from './config.ts';
import { openDatabase, transaction } from './database.ts';
import { createDelivery, deliveryFor, deliveryZip, godotVersion, listDeliveries, verifyDelivery } from './delivery.ts';
import { FileObjects, maxImageBytes } from './files.ts';
import { checkImageWorker, imageTaskSchema, maxImageAttempts } from './image-task.ts';
import { addComment, commentsFor, createProject, folderPath, gallery, identifier, importAssetPackage, loadVersion, projectsFor,
  recordFolders, regionSchema, replaceTags, saveAsset, saveImage, setAssetTag, updateAsset, updateProjectSettings, versionsFor } from './library.ts';
import { readByteRange, videoPoster } from './media.ts';
import { trimMedia } from './media-trim.ts';
import { isPngModelView, modelCover, normalizeModelView } from './model-previews.ts';
import { checkModel, listModels } from './model.ts';
import { projectLocation, projectSettingsUpdate } from './project-location.ts';
import { listReviews, publishVersion, reviewAction } from './reviews.ts';
import { checkEmbedding, SemanticSearch } from './semantic-search.ts';
import { retryTags, startTagWorker } from './tag-jobs.ts';
import { holdTrialWorker, limitTrialTransfers, startTrialSweep, trialBootstrap, trialRoutes } from './trial.ts';
import { trialPackageBytes, trialStatus, trialUploadBytes } from './trial-budget.ts';
import { exampleProjectName, maxAgentAttachmentBytes, maxAgentReferences, maxConversationQuoteChars, maxConversationQuotes } from '../shared/contracts.ts';
import type { AgentProgress, AgentRun, Capabilities, Capability, Role, Setup } from '../shared/contracts.ts';
import { asepriteMime, hasMinimumClipDuration, imageMimes, maxMarkdownBytes, maxMarkdownQuoteChars, maxSearchImageBytes, mediaKind } from '../shared/media.ts';

const defaults = readConfig(process.env);
const agentSettings = new AgentSettings(defaults);
const config = { ...defaults, get vision() { return agentSettings.vision(); },
  get imageLocalUrl() { return agentSettings.image().url || undefined; }, get codexImage() { return agentSettings.image().codex; } };
await mkdir(config.dataDir, { recursive: true, mode: 0o700 });
const files = new FileObjects(join(config.dataDir, 'objects'), Boolean(config.trial));
const db = await openDatabase(config.databaseUrl);
await agentSettings.load();
const semanticSearch = new SemanticSearch(db, files);
const releaseTrialWorker = config.trial ? await holdTrialWorker(db) : undefined;
const app = Fastify({ logger: true, disableRequestLogging: true, bodyLimit: 512 * 1024, trustProxy: false,
  ...(config.trial ? { requestTimeout: 45_000, connectionTimeout: 60_000 } : {}) });
const report = (error: unknown) => app.log.error({ err: error });
const agents = new AgentWorker(db, files, config, agentSettings, report);
const runner = z.enum(['pi', 'pi-local', 'codex']);
const codexModel = z.string().trim().min(1).max(160).nullable();
const codexOption = z.string().regex(/^[a-z0-9_-]{1,64}$/i).nullable();
const codexPreferences = z.object({ effort: codexOption, serviceTier: codexOption }).nullable();
const connectionParams = z.object({ runner: z.enum(['pi', 'pi-local']) });
const text = (maximum: number) => z.string().trim().min(1).max(maximum);
const reference = z.object({ assetId: identifier, versionId: identifier });

protect(app, db, config);
if (config.trial) limitTrialTransfers(app);
app.addHook('onSend', async (request, reply) => {
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('Referrer-Policy', 'same-origin');
  reply.header('Content-Security-Policy', "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self' blob: data:; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'");
  const route = request.routeOptions.url;
  if (route?.startsWith('/api/agent-settings') || (config.trial && route?.startsWith('/api/'))) reply.header('Cache-Control', 'private, no-store');
});
app.setErrorHandler((error, _request, reply) => {
  if (error instanceof z.ZodError) return reply.code(400).send({ error: `输入无效。${error.issues[0]?.message ?? ''}` });
  if (error instanceof AppError) return reply.code(error.statusCode).send({ error: error.message });
  if ((error as { code?: string }).code === '23505') return reply.code(409).send({ error: '已有同名记录或相同操作。' });
  const status = (error as { statusCode?: number }).statusCode;
  if (status && status < 500) return reply.code(status).send({ error: status === 413 ? '上传内容超出大小限制。' : '请求格式暂不支持。' });
  report(error);
  return reply.code(500).send({ error: '服务未能完成操作，请稍后重试。' });
});
const uploadLimit = config.trial ? trialUploadBytes : maxImageBytes;
const packageLimit = config.trial ? trialPackageBytes + 256 * 1024 : maxPackageInputBytes;
app.addContentTypeParser(['image/png', 'image/jpeg', 'image/webp', 'application/octet-stream'], {
  parseAs: 'buffer', bodyLimit: uploadLimit,
}, (_request, body, done) => done(null, body));
app.addContentTypeParser('application/zip', { parseAs: 'buffer', bodyLimit: packageLimit }, (_request, body, done) => done(null, body));

async function project(request: FastifyRequest, role?: Role) {
  const projectId = z.object({ projectId: identifier }).parse(request.params).projectId;
  return requireProject(db, projectId, request.login, role);
}

const referencesSchema = z.array(reference).max(maxAgentReferences).refine(items => new Set(items.map(item => item.versionId)).size === items.length, '请避免重复引用同一版本。');

function idParam(request: FastifyRequest, name: string) {
  return identifier.parse((request.params as Record<string, string>)[name]);
}

app.get('/api/health', async () => { await db.query('SELECT 1'); return { status: 'ok', version: '1.0.0' }; });

app.get('/api/bootstrap', async (request, reply) => {
  reply.header('Cache-Control', 'private, no-store');
  if (config.trial) return trialBootstrap(db, request.trialSession, config);
  const [setup, projects] = await Promise.all([
    db.query<Setup>('SELECT status,step,runner FROM onboarding WHERE login=$1', [request.login]),
    projectsFor(db, request.login),
  ]);
  return { setup: setup.rows[0] ?? { status: 'pending', step: 'welcome', runner: 'pi' }, projects, canCreate: request.login === config.owner };
});

app.put('/api/onboarding', async request => {
  const setup = z.object({ status: z.enum(['pending', 'completed', 'skipped']), step: z.enum(['welcome', 'connect', 'start']), runner }).parse(request.body);
  await db.query(`INSERT INTO onboarding(login,status,step,runner) VALUES ($1,$2,$3,$4)
    ON CONFLICT (login) DO UPDATE SET status=EXCLUDED.status,step=EXCLUDED.step,runner=EXCLUDED.runner`,
  [request.login, setup.status, setup.step, setup.runner]);
  return setup;
});

let capabilities: { until: number; value: Promise<Capabilities> } | undefined;
function checkCapabilities() {
  if (capabilities && capabilities.until > Date.now()) return capabilities.value;
  const check = async (probe: (() => Promise<unknown>) | null, confirmed: string, unavailable: string, model?: string): Promise<Capability> => {
    try { if (probe && await probe()) return { available: true, detail: confirmed, model }; } catch { /* Reviewed independently. */ }
    return { available: false, detail: unavailable, model };
  };
  const pi = agentSettings.model('pi'), local = agentSettings.model('pi-local'), vision = config.vision;
  const imageModel = config.imageLocalUrl;
  const localImage = (imageModel ? checkImageWorker(imageModel).catch(() => null) : Promise.resolve(null))
    .then(model => ({ available: Boolean(model), detail: model ? '图像模型可用' : '图像模型未就绪', model: model ?? undefined }));
  const codex = (config.codexChat ? agents.probe().catch(() => null) : Promise.resolve(null))
    .then((probe): Capability => ({
      available: Boolean(probe?.models.length), detail: probe?.models.length ? 'Codex 已连接' : 'Codex 未就绪',
      model: probe?.current, models: probe?.models,
    }));
  const value = Promise.all([
    check(pi && (() => checkModel(pi)), '模型可用', '配置的语言模型未就绪', pi?.model),
    check(local && (() => checkModel(local)), '模型可用', '语言模型未就绪', local?.model),
    codex,
    check(vision && (() => checkModel(vision)), '图像标签模型可用', '图像标签模型未就绪', vision?.model),
    check(() => godotVersion(config), 'Godot 可以执行导入验证', '尚未找到可用的 Godot'),
    localImage,
  ]).then(([pi, local, codex, vision, godot, localImage]) => ({
    pi, 'pi-local': local, codex, vision, godot, localImage,
    codexImage: { available: config.codexImage && codex.available,
      detail: config.codexImage ? (codex.available ? 'Codex 已连接，提交后运行图像工具' : 'Codex 尚未连接') : 'Codex Image 已关闭' },
  }));
  capabilities = { until: Date.now() + 15_000, value };
  return value;
}
app.get('/api/capabilities', checkCapabilities);

function settingsOwner(request: FastifyRequest) {
  if (config.trial || request.login !== config.owner) throw new AppError(403, '只有私有工作区管理员可以配置 Agent 接入。');
}

app.get('/api/agent-settings', request => { settingsOwner(request); return agentSettings.publicSettings(); });
app.get('/api/agent-settings/media-models', request => { settingsOwner(request); return agentSettings.mediaSettings(); });
app.put('/api/agent-settings/media-models/vision', async request => {
  settingsOwner(request);
  const result = await agentSettings.changeVision(visionConnectionSchema.parse(request.body));
  capabilities = undefined;
  return result;
});
app.delete('/api/agent-settings/media-models/vision', async request => {
  settingsOwner(request);
  const result = await agentSettings.changeVision(null);
  capabilities = undefined;
  return result;
});
app.put('/api/agent-settings/media-models/image', async request => {
  settingsOwner(request);
  const result = await agentSettings.changeImage(imageConnectionSchema.parse(request.body));
  capabilities = undefined;
  return result;
});
app.delete('/api/agent-settings/media-models/image', async request => {
  settingsOwner(request);
  const result = await agentSettings.changeImage(null);
  capabilities = undefined;
  return result;
});
app.get('/api/agent-settings/semantic', request => { settingsOwner(request); return agentSettings.semantic(); });
app.put('/api/agent-settings/semantic', request => { settingsOwner(request); return agentSettings.changeSemantic(semanticConnectionSchema.parse(request.body)); });
app.delete('/api/agent-settings/semantic', request => { settingsOwner(request); return agentSettings.changeSemantic(null); });
app.post('/api/agent-settings/semantic/test', async request => {
  settingsOwner(request);
  const model = agentSettings.semantic();
  if (!model) throw new AppError(503, '尚未配置语义搜索模型。');
  try { return await checkEmbedding(model); }
  catch { throw new AppError(502, '无法取得语义向量，请检查服务地址、模型和连接。'); }
});
app.post('/api/agent-settings/:runner/models', async request => {
  settingsOwner(request);
  const { runner } = connectionParams.parse(request.params);
  return listModels(agentSettings.credentials(runner, modelProbeSchema.parse(request.body)));
});
app.put('/api/agent-settings/:runner', async request => {
  settingsOwner(request);
  const { runner } = connectionParams.parse(request.params);
  const settings = await agentSettings.change(runner, agentConnectionSchema.parse(request.body));
  capabilities = undefined;
  return settings;
});
app.delete('/api/agent-settings/:runner', async request => {
  settingsOwner(request);
  const { runner } = connectionParams.parse(request.params);
  const settings = await agentSettings.change(runner, null);
  capabilities = undefined;
  return settings;
});
app.get('/api/agent-settings/codex-login', request => {
  settingsOwner(request);
  capabilities = undefined;
  return agents.codexBinding();
});
app.get('/api/agent-settings/codex-usage', async request => {
  settingsOwner(request);
  return { weekly: await agents.codexWeeklyQuota() };
});
app.post('/api/agent-settings/codex-login', request => {
  settingsOwner(request);
  return agents.startCodexLogin();
});
app.delete('/api/agent-settings/codex-login', request => {
  settingsOwner(request);
  return agents.cancelCodexLogin();
});

app.get('/api/projects/:projectId/capabilities', async (request, reply) => {
  const access = await project(request, 'owner');
  reply.header('Cache-Control', 'private, no-store');
  const destination = remoteAgentDestination(config, access.location);
  if (!destination) return checkCapabilities();
  try {
    const remote = await agents.remoteProfile(destination);
    return remoteAgentCapabilities(remote?.description);
  } catch (cause) {
    return remoteAgentCapabilities(undefined, cause instanceof AppError ? cause.message : '无法连接远程 Agent。');
  }
});

async function scopedAgentSettings(request: FastifyRequest, reply: import('fastify').FastifyReply) {
  settingsOwner(request);
  const access = await project(request, 'owner');
  const { '*': suffix } = request.params as { '*': string | undefined };
  const path = suffix ? '/' + suffix : '';
  const verb = request.method;
  const destination = remoteAgentDestination(config, access.location);
  reply.header('Cache-Control', 'private, no-store');
  if (path === '' && verb === 'GET') {
    return destination ? agents.remoteAgents.request(destination, 'settings', { verb, path }) : agentSettings.publicSettings();
  }
  if (path === '/codex-usage' && verb === 'GET') {
    return destination ? agents.remoteAgents.request(destination, 'settings', { verb, path }) : { weekly: await agents.codexWeeklyQuota() };
  }
  if (path === '/codex-login' && ['GET', 'POST', 'DELETE'].includes(verb)) {
    if (destination) return agents.remoteAgents.request(destination, 'settings', { verb, path });
    capabilities = undefined;
    if (verb === 'POST') return agents.startCodexLogin();
    if (verb === 'DELETE') return agents.cancelCodexLogin();
    return agents.codexBinding();
  }
  const match = /^\/(pi|pi-local)(\/models)?$/.exec(path);
  if (match) {
    const { runner } = connectionParams.parse({ runner: match[1] });
    if (match[2] && verb === 'POST') {
      const body = modelProbeSchema.parse(request.body);
      return destination ? agents.remoteAgents.request(destination, 'settings', { verb, path, body })
        : listModels(agentSettings.credentials(runner, body));
    }
    if (!match[2] && (verb === 'PUT' || verb === 'DELETE')) {
      const body = verb === 'PUT' ? agentConnectionSchema.parse(request.body) : null;
      if (destination) return agents.remoteAgents.request(destination, 'settings', { verb, path, body });
      const settings = await agentSettings.change(runner, body);
      capabilities = undefined;
      return settings;
    }
  }
  throw new AppError(404, '该主机设置项不可用。');
}

app.get('/api/projects/:projectId/agent-settings', scopedAgentSettings);
app.route({ url: '/api/projects/:projectId/agent-settings/*', method: ['GET', 'POST', 'PUT', 'DELETE'], handler: scopedAgentSettings });

app.post('/api/projects', async (request, reply) => {
  if (config.trial || request.login !== config.owner) throw new AppError(403, '当前账号无法新建项目。');
  const { name, tutorial, id, location } = z.object({ name: text(80).default(exampleProjectName), tutorial: z.boolean().default(false),
    id: identifier.optional(), location: projectLocation.optional() }).parse(request.body);
  if (!tutorial && !location) throw new AppError(400, '请在 Windows 客户端选择本机或 SSH 项目目录。');
  if (tutorial && location) throw new AppError(400, '示例工程使用内置素材。');
  return reply.code(201).send(await createProject(db, files, request.login, name, config.quota, tutorial, { id, location }));
});

app.patch('/api/projects/:projectId/settings', async (request, reply) => {
  const { id, location } = await project(request, 'owner');
  const update = projectSettingsUpdate.parse(request.body);
  if (update.svnUrl !== undefined && !location) throw new AppError(409, '工程未绑定主机目录，无法配置 SVN。');
  reply.header('Cache-Control', 'private, no-store');
  return updateProjectSettings(db, id, request.login, update);
});

app.get('/api/projects/:projectId/location', async (request, reply) => {
  const { location } = await project(request, 'owner');
  if (!location) throw new AppError(404, '该项目没有指定主机目录。');
  reply.header('Cache-Control', 'private, no-store');
  return location;
});

app.get('/api/projects/:projectId/preview', async (request, reply) => {
  const { id } = await project(request);
  const { rows: [source] } = await db.query<{ sha256: string }>(`SELECT v.sha256
    FROM assets a JOIN asset_versions v ON v.id=a.latest_id JOIN file_objects f ON f.sha256=v.sha256
    WHERE a.project_id=$1 AND f.mime=ANY($2::text[])
    ORDER BY (lower(a.name) IN ('logo', 'project logo', 'project-logo', '项目logo', '项目 logo', '项目封面', 'cover')) DESC,
      a.created_at, a.id LIMIT 1`, [id, imageMimes]);
  reply.header('Cache-Control', 'private, no-store');
  if (!source) return reply.code(204).send();
  const image = await sharp(files.path(source.sha256)).rotate()
    .resize(96, 96, { fit: 'inside', withoutEnlargement: true }).webp().toBuffer();
  return reply.type('image/webp').send(image);
});

app.get('/api/projects/:projectId/gallery', async request => {
  const { id } = await project(request);
  return transaction(db, async tx => {
    await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const result = await gallery(tx, id);
    return config.trial ? { ...result, trial: await trialStatus(tx, id, config) } : result;
  });
});

app.post('/api/projects/:projectId/semantic-search', { bodyLimit: maxSearchImageBytes * 2 }, async request => {
  const { id } = await project(request);
  const model = agentSettings.semantic();
  if (!model) throw new AppError(503, '尚未配置语义搜索模型。');
  const input = z.object({ text: text(1500).optional(), image: z.string().min(1).max(Math.ceil(maxSearchImageBytes / 3) * 4).optional(),
    kind: z.enum(['all', 'image', 'video', 'audio', 'model', 'markdown']).default('all'), folder: folderPath.optional(),
    assetIds: z.array(identifier).optional(), retryFailed: z.boolean().optional(),
  }).refine(value => value.text || value.image, '请输入搜索描述或添加图片。').parse(request.body);
  const image = input.image && Buffer.from(input.image, 'base64');
  if (image && image.length > maxSearchImageBytes) throw new AppError(413, '搜索图片上限为 4 MiB。');
  const assets = (await transaction(db, tx => gallery(tx, id))).assets;
  const ids = input.assetIds && new Set(input.assetIds);
  const candidates = assets.filter(item => (!ids || ids.has(item.id))
    && (!input.folder || item.folder === input.folder || item.folder.startsWith(input.folder + '/')));
  return semanticSearch.search(model, candidates, {
    text: input.text, image: image || undefined, kind: input.kind, retryFailed: input.retryFailed,
  }, agentSettings.model('pi-local'));
});
app.get('/api/projects/:projectId/members', async request => {
  const { id } = await project(request);
  return (await db.query('SELECT login,role FROM project_members WHERE project_id=$1 ORDER BY role,login', [id])).rows;
});
app.post('/api/projects/:projectId/members', async request => {
  if (config.trial) throw new AppError(403, '请通过试用评审邀请添加评审人。');
  const { id } = await project(request, 'owner');
  const { login } = z.object({ login: text(160) }).parse(request.body);
  if (login === request.login) throw new AppError(400, '请填写另一个 Tailscale 账号名。');
  await db.query("INSERT INTO project_members(project_id,login,role) VALUES ($1,$2,'reviewer') ON CONFLICT DO NOTHING", [id, login]);
  return { login, role: 'reviewer' };
});
app.post('/api/projects/:projectId/folders', async request => {
  const { id } = await project(request, 'owner');
  const { folder } = z.object({ folder: folderPath.min(1) }).parse(request.body);
  await recordFolders(db, id, folder);
  return { folder };
});
app.post('/api/projects/:projectId/tags', async request => {
  const { id } = await project(request, 'owner');
  const { name, group } = z.object({ name: text(36), group: text(30) }).parse(request.body);
  return transaction(db, async tx => {
    await tx.query('SELECT id FROM projects WHERE id=$1 FOR UPDATE', [id]);
    if (Number((await tx.query('SELECT count(*) FROM tags WHERE project_id=$1', [id])).rows[0].count) >= 100) throw new AppError(409, '每个项目最多 100 个标签。');
    return (await tx.query('INSERT INTO tags(id,project_id,name,group_name) VALUES ($1,$2,$3,$4) RETURNING id,name,group_name AS "group"',
      [randomUUID(), id, name, group])).rows[0];
  });
});

const upload = z.object({ operationId: identifier, filename: text(230), folder: folderPath.default(''), note: text(800).optional(),
  preservePath: z.literal('1').transform(() => true).optional() });
const path = '/api/projects/:projectId/assets/:assetId';
const versionPath = path + '/versions/:versionId';

app.post('/api/projects/:projectId/assets', { bodyLimit: uploadLimit }, async (request, reply) => {
  const { id } = await project(request, 'owner');
  const input = upload.parse(request.query);
  if (!Buffer.isBuffer(request.body)) throw new AppError(400, '缺少素材内容。');
  return reply.code(201).send(await saveAsset(db, files, { ...input, projectId: id, actor: request.login, bytes: request.body, autoTag: Boolean(config.vision) }));
});
app.post(path + '/versions', { bodyLimit: uploadLimit }, async (request, reply) => {
  const { id } = await project(request, 'owner');
  const { baseVersionId, ...input } = upload.extend({ baseVersionId: identifier }).parse(request.query);
  if (!Buffer.isBuffer(request.body)) throw new AppError(400, '缺少素材内容。');
  const base = { assetId: idParam(request, 'assetId'), versionId: baseVersionId };
  return reply.code(201).send(await saveAsset(db, files, { ...input, projectId: id, actor: request.login, bytes: request.body, base, autoTag: Boolean(config.vision) }));
});
app.get(path + '/versions', async request => versionsFor(db, (await project(request)).id, idParam(request, 'assetId')));
app.post(versionPath + '/trim', async (request, reply) => {
  const { id } = await project(request, 'owner');
  const base = reference.parse(request.params);
  const { operationId, start, end } = z.object({
    operationId: identifier,
    start: z.number().min(0), end: z.number().positive(),
  }).refine(range => hasMinimumClipDuration(range.start, range.end), '剪辑片段至少需要 0.05 秒。').parse(request.body);
  const { version } = await loadVersion(db, id, base);
  const bytes = await trimMedia(files.path(version.sha256), version.mime, start, end, uploadLimit);
  const note = '快速剪辑 ' + start.toFixed(3) + '–' + end.toFixed(3) + ' 秒';
  return reply.code(201).send(await saveAsset(db, files, { projectId: id, actor: request.login, operationId,
    filename: version.filename, folder: '', bytes, base, note }));
});
app.get(versionPath + '/file', async (request, reply) => {
  const { id } = await project(request);
  const { version } = await loadVersion(db, id, reference.parse(request.params));
  const query = z.object({ download: z.enum(['1']).optional() }).parse(request.query);
  const kind = mediaKind(version.mime);
  reply.type(kind === 'markdown' ? version.mime + '; charset=utf-8' : version.mime)
    .header('Cache-Control', 'private, no-store').header('ETag', `"${version.sha256}"`);
  if (query.download) reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(version.filename)}`);
  if (kind === 'audio' || kind === 'video') {
    reply.header('Accept-Ranges', 'bytes');
    if (request.headers.range && (!request.headers['if-range'] || request.headers['if-range'] === `"${version.sha256}"`)) {
      const range = readByteRange(request.headers.range, version.bytes);
      if (!range) return reply.code(416).header('Content-Range', `bytes */${version.bytes}`).send();
      return reply.code(206).header('Content-Range', `bytes ${range.start}-${range.end}/${version.bytes}`)
        .header('Content-Length', range.end - range.start + 1).send(createReadStream(files.path(version.sha256), range));
    }
  }
  reply.header('Content-Length', version.bytes);
  return reply.send(createReadStream(files.path(version.sha256)));
});
app.get(versionPath + '/thumbnail', async (request, reply) => {
  const { id } = await project(request);
  const { version } = await loadVersion(db, id, reference.parse(request.params));
  if (mediaKind(version.mime) === 'video') {
    const poster = await videoPoster(files.path(version.sha256), version.mime);
    return reply.type('image/jpeg').header('Cache-Control', 'private, max-age=3600').send(poster);
  }
  const row = (await db.query<{ thumb: Buffer; ready: boolean }>(
    'SELECT COALESCE(cover, views[1]) AS thumb, cover IS NOT NULL AS ready FROM model_previews WHERE version_id=$1', [version.id],
  )).rows[0];
  if (!row) throw new AppError(404, '此版本还没有预览图。');
  const cover = row.ready ? row.thumb : await modelCover(row.thumb);
  return reply.type('image/png').header('Cache-Control', 'private, max-age=3600').send(cover);
});
app.post(versionPath + '/model-previews', { bodyLimit: 3 * 1024 * 1024 }, async request => {
  const { id } = await project(request, 'owner');
  const { version } = await loadVersion(db, id, reference.parse(request.params));
  if (mediaKind(version.mime) !== 'model') throw new AppError(415, '此素材不是 3D 模型。');
  const { views } = z.object({ views: z.array(z.string().min(1).max(640 * 1024)).min(1).max(4) }).parse(request.body);
  const images: Buffer[] = [];
  let cover: Buffer | null = null;
  try {
    for (const view of views) {
      images.push(await normalizeModelView(Buffer.from(view, 'base64')));
    }
    if (isPngModelView(images[0])) cover = await modelCover(images[0]);
  } catch { throw new AppError(422, '无法读取 3D 预览图。'); }
  await db.query(`INSERT INTO model_previews (version_id,views,cover) VALUES ($1,$2,$3)
    ON CONFLICT (version_id) DO UPDATE SET cover=EXCLUDED.cover
    WHERE model_previews.cover IS NULL AND EXCLUDED.cover IS NOT NULL`, [version.id, images, cover]);
  return { saved: true };
});
app.get(versionPath + '/sprite-info', async request => {
  const { id } = await project(request);
  const { version } = await loadVersion(db, id, reference.parse(request.params));
  if (version.mime !== asepriteMime) throw new AppError(415, '此素材不是 Aseprite 文件。');
  return (asepriteInfo(await files.read(version.sha256))).frames.map(frame => frame.duration);
});
app.get(versionPath + '/sprite-frames/:frame', async (request, reply) => {
  const { id } = await project(request);
  const frame = z.coerce.number().int().min(0).max(1999).parse((request.params as { frame: string }).frame);
  const { version } = await loadVersion(db, id, reference.parse(request.params));
  if (version.mime !== asepriteMime) throw new AppError(415, '此素材不是 Aseprite 文件。');
  return reply.type('image/png').header('Cache-Control', 'private, max-age=3600').send(await asepriteImage(await files.read(version.sha256), frame));
});
app.get(versionPath + '/channels/:channel', async (request, reply) => {
  const { id } = await project(request);
  const { channel } = z.object({ channel: z.enum(['R', 'G', 'B', 'A']) }).parse(request.params);
  const { version } = await loadVersion(db, id, reference.parse(request.params));
  if (mediaKind(version.mime) !== 'image') throw new AppError(415, '此素材没有图像通道。');
  const original = await files.read(version.sha256);
  const result = await sharp(version.mime === asepriteMime ? await asepriteImage(original) : original).toColourspace('srgb').ensureAlpha()
    .extractChannel(({ R: 0, G: 1, B: 2, A: 3 } as const)[channel]).png().toBuffer();
  return reply.type('image/png').header('Cache-Control', 'private, no-store').send(result);
});
app.get(versionPath + '/palette', async request => {
  const { id } = await project(request);
  const { version } = await loadVersion(db, id, reference.parse(request.params));
  if (mediaKind(version.mime) !== 'image') return [];
  const original = await files.read(version.sha256);
  const { data } = await sharp(version.mime === asepriteMime ? await asepriteImage(original) : original).resize(64, 64, { fit: 'inside', withoutEnlargement: true })
    .toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const cells = new Map<number, { n: number; sums: number[] }>();
  for (let pos = 0; pos < data.length; pos += 4) {
    if (data[pos + 3] < 96) continue;
    const rgb = [data[pos], data[pos + 1], data[pos + 2]];
    const key = ((rgb[0] >> 5) << 6) | ((rgb[1] >> 5) << 3) | (rgb[2] >> 5);
    const cell = cells.get(key) ?? { n: 0, sums: [0, 0, 0] };
    cell.n++; rgb.forEach((value, i) => { cell.sums[i] += value; }); cells.set(key, cell);
  }
  return [...cells.values()].sort((a, b) => b.n - a.n).slice(0, 5)
    .map(cell => '#' + cell.sums.map(sum => Math.round(sum / cell.n).toString(16).padStart(2, '0')).join(''));
});
app.post(versionPath + '/publish', async request => publishVersion(db, (await project(request, 'owner')).id, request.login, reference.parse(request.params)));
app.post(versionPath + '/restore', async request => {
  const { id } = await project(request, 'owner');
  const selected = reference.parse(request.params);
  const { operationId, baseVersionId } = z.object({ operationId: identifier, baseVersionId: identifier }).parse(request.body);
  const { version } = await loadVersion(db, id, selected);
  const saveVersion = imageMimes.includes(version.mime) ? saveImage : saveAsset;
  return saveVersion(db, files, { projectId: id, actor: request.login, operationId, filename: version.filename, folder: '',
    bytes: await files.read(version.sha256), base: { assetId: selected.assetId, versionId: baseVersionId },
    note: `由 V${version.ordinal} 恢复的草稿`, provenance: { restoredVersion: version.id } });
});
app.patch(path, async request => {
  const { id } = await project(request, 'owner');
  const update = z.object({ name: text(100).optional(), description: z.string().max(4000).optional(), folder: folderPath.optional() }).parse(request.body);
  await updateAsset(db, id, idParam(request, 'assetId'), update);
  return { saved: true };
});
app.put(path + '/tags', async request => {
  const { id } = await project(request, 'owner');
  const { tags } = z.object({ tags: z.array(identifier).max(100) }).parse(request.body);
  await replaceTags(db, id, idParam(request, 'assetId'), tags);
  return { saved: true };
});
app.patch(path + '/tags', async request => {
  const { id } = await project(request, 'owner');
  const { tagId, selected } = z.object({ tagId: identifier, selected: z.boolean() }).parse(request.body);
  await setAssetTag(db, id, idParam(request, 'assetId'), tagId, selected);
  return { saved: true };
});
app.post(path + '/match-tags', async request => {
  const { id } = await project(request, 'owner');
  if (!config.vision) throw new AppError(503, '尚未配置图像识别服务。');
  await retryTags(db, id, idParam(request, 'assetId'));
  return { queued: true };
});

app.get(versionPath + '/comments', async request => {
  const ref = reference.parse(request.params);
  await loadVersion(db, (await project(request)).id, ref);
  return commentsFor(db, ref.versionId);
});
app.post(versionPath + '/comments', async request => {
  const ref = reference.parse(request.params);
  await loadVersion(db, (await project(request)).id, ref);
  const { text: message, region } = z.object({ text: text(4000), region: regionSchema.nullish() }).parse(request.body);
  return addComment(db, ref, request.login, message, region ?? null);
});
app.patch(versionPath + '/comments/:commentId', async request => {
  const ref = reference.parse(request.params), access = await project(request);
  await loadVersion(db, access.id, ref);
  const { resolved } = z.object({ resolved: z.boolean() }).parse(request.body);
  const result = await db.query(`UPDATE comments SET resolved=$3 WHERE version_id=$1 AND id=$2 AND ($4 OR author=$5)`,
    [ref.versionId, idParam(request, 'commentId'), resolved, access.role === 'owner', request.login]);
  if (!result.rowCount) throw new AppError(404, '找不到可编辑的批注。');
  return { saved: true };
});

app.get('/api/projects/:projectId/reviews', async request => listReviews(db, (await project(request)).id, request.login));
app.post(versionPath + '/review', async request => {
  const { id } = await project(request);
  const { action, note, reviewer } = z.object({ action: z.enum(['pending', 'changes', 'approved']), note: text(4000), reviewer: text(160).optional() }).parse(request.body);
  return { saved: true, ...await reviewAction(db, id, request.login, reference.parse(request.params), action, note, reviewer) };
});

const conversations = '/api/projects/:projectId/conversations';
const markdownLine = z.number().int().min(1).max(maxMarkdownBytes + 1);
const markdownSelection = reference.extend({
  text: z.string().max(maxMarkdownQuoteChars).refine(value => Boolean(value.trim()) && !value.includes('\u0000'), 'Markdown 摘录为空或格式无效。'),
  startLine: markdownLine, endLine: markdownLine, truncated: z.literal(true).optional(),
}).refine(value => value.endLine >= value.startLine, 'Markdown 摘录的行号无效。');
const conversationQuotes = z.array(z.object({
  runId: identifier.transform(id => id.toLowerCase()), role: z.enum(['user', 'assistant']),
  text: text(maxConversationQuoteChars).refine(value => !value.includes('\u0000'), '引用文字格式无效。'),
})).max(maxConversationQuotes).refine(quotes => quotes.reduce((total, quote) => total + quote.text.length, 0) <= maxConversationQuoteChars,
  `会话引用合计最多 ${maxConversationQuoteChars} 个字符。`);
app.get(conversations, async request => listConversations(db, (await project(request)).id, request.login));
app.post(conversations, async request => {
  const { id } = await project(request, 'owner');
  const input = z.object({ runner, codexModel: codexModel.optional(), codexPreferences: codexPreferences.optional() }).parse(request.body);
  return createConversation(db, id, request.login, input.runner, input.codexModel, input.codexPreferences);
});
app.patch(conversations + '/:conversationId', async request => {
  const { id } = await project(request, 'owner');
  const patch = z.object({ runner: runner.optional(), codexModel: codexModel.optional(), codexPreferences: codexPreferences.optional(),
    draft: z.string().max(8000).optional(), archived: z.boolean().optional() }).parse(request.body);
  return updateConversation(db, id, request.login, idParam(request, 'conversationId'), patch);
});
app.get(conversations + '/:conversationId/runs', async request => listRuns(db, (await project(request)).id, request.login, idParam(request, 'conversationId')));
app.post(conversations + '/:conversationId/fork', async (request, reply) => {
  const { id } = await project(request, 'owner');
  const input = z.object({ id: identifier, runId: identifier }).parse(request.body);
  return reply.code(201).send(await forkConversation(db, id, request.login, idParam(request, 'conversationId'), input.runId, input.id));
});
app.post(conversations + '/:conversationId/runs', { bodyLimit: Math.ceil(maxAgentAttachmentBytes / 3) * 4 + 512 * 1024 }, async (request, reply) => {
  const { id, location } = await project(request, 'owner');
  const candidateReference = z.object({ runId: identifier, annotations: z.array(z.object({ text: text(1000), region: regionSchema })).min(1).max(12) });
  const input = z.object({
    id: identifier, prompt: text(8000), references: referencesSchema, imageTask: imageTaskSchema.optional(),
    candidateReference: candidateReference.optional(), markdownSelection: markdownSelection.optional(), attachments: agentAttachmentsSchema.optional(),
    conversationQuotes: conversationQuotes.optional(),
  }).parse(request.body);
  const remote = await agents.remoteProfile(remoteAgentDestination(config, location));
  return reply.code(202).send(await enqueueRun(db, id, request.login, idParam(request, 'conversationId'), input.id, input.prompt,
    input.references, input.imageTask, config, agentSettings, input.candidateReference, input.markdownSelection, input.attachments, input.conversationQuotes, remote));
});
app.post(conversations + '/:conversationId/runs/:runId/edit', async (request, reply) => {
  const { id, location } = await project(request, 'owner');
  const input = z.object({ id: identifier, prompt: text(8000) }).parse(request.body);
  const remote = await agents.remoteProfile(remoteAgentDestination(config, location));
  return reply.code(202).send(await editLatestRun(db, id, request.login, idParam(request, 'conversationId').toLowerCase(),
    idParam(request, 'runId').toLowerCase(), input.id.toLowerCase(), input.prompt, config, agentSettings, remote));
});
const runPath = '/api/projects/:projectId/runs/:runId';
app.get(runPath, async request => getRun(db, (await project(request)).id, request.login, idParam(request, 'runId')));
app.get(runPath + '/attachments/:attachmentId', async (request, reply) => {
  const run = await getRun(db, (await project(request)).id, request.login, idParam(request, 'runId'));
  const attachmentId = idParam(request, 'attachmentId').toLowerCase();
  const ref = run.references.find(item => item.external && item.versionId === attachmentId);
  if (!ref) throw new AppError(404, '找不到本轮附件。');
  const bytes = await readRunAttachment(db, run.id, ref);
  if (!imageMimes.includes(ref.version.mime)) {
    reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(ref.version.filename).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16))}`);
  }
  return reply.type(ref.version.mime).header('Cache-Control', 'private, no-store').send(bytes);
});
app.get(runPath + '/events', async (request, reply) => {
  const { id } = await project(request);
  let run = await getRun(db, id, request.login, idParam(request, 'runId'));
  const abort = new AbortController();
  const response = reply.raw;
  response.once('close', () => abort.abort());
  reply.hijack();
  response.writeHead(200, { 'Content-Type': 'text/event-stream;charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
  response.flushHeaders();
  let answerOffset = 0, toolOffset = 0;
  const running = () => run.status === 'queued' || run.status === 'running';
  function writeProgress(output: Pick<AgentRun, 'answer' | 'tools'>) {
    if (abort.signal.aborted || response.writableNeedDrain || !running()) return;
    const delta = output.answer.slice(answerOffset), tools = output.tools.slice(toolOffset);
    if (!delta && !tools.length) return;
    const progress: AgentProgress = { answerOffset, delta, toolOffset, tools };
    response.write(`event: progress\ndata: ${JSON.stringify(progress)}\n\n`);
    answerOffset = output.answer.length;
    toolOffset = output.tools.length;
  }
  const unsubscribe = agents.subscribe(run.id, writeProgress);
  let previous = '';
  try {
    while (!abort.signal.aborted) {
      const output = running() ? agents.output(run.id) : undefined;
      if (output && previous) writeProgress(output);
      const current = output ? { ...run, status: 'running', ...output } : run;
      const snapshot = JSON.stringify(current);
      if (previous !== snapshot && !response.writableNeedDrain) {
        response.write(`data: ${snapshot}\n\n`);
        previous = snapshot;
        answerOffset = current.answer.length;
        toolOffset = current.tools.length;
      }
      if (!running() && previous === snapshot) break;
      await delay(420, null, { signal: abort.signal });
      run = await getRun(db, id, request.login, run.id);
    }
  } catch (error) { if (!abort.signal.aborted) report(error); }
  finally { unsubscribe(); response.end(); }
});
app.post(runPath + '/cancel', async request => {
  const { id } = await project(request, 'owner');
  const run = await getRun(db, id, request.login, idParam(request, 'runId'));
  await agents.cancel(run.id);
  return getRun(db, id, request.login, run.id);
});
app.get(runPath + '/candidate', async (request, reply) => {
  const run = await getRun(db, (await project(request)).id, request.login, idParam(request, 'runId'));
  return reply.type('image/png').header('Cache-Control', 'private, no-store').send(await agents.readCandidate(run));
});
app.get(runPath + '/original', async (request, reply) => {
  const run = await getRun(db, (await project(request)).id, request.login, idParam(request, 'runId'));
  const { attempt } = z.object({ attempt: z.coerce.number().int().min(1).max(maxImageAttempts).optional() }).parse(request.query);
  const { bytes, mime } = await agents.readOriginal(run, attempt);
  return reply.type(mime).header('Cache-Control', 'private, no-store').send(bytes);
});
app.post(runPath + '/save', async request => {
  const { id } = await project(request, 'owner');
  const run = await getRun(db, id, request.login, idParam(request, 'runId'));
  const { folder, filename, base } = z.object({ folder: folderPath, filename: text(230), base: reference.optional() }).parse(request.body);
  return agents.saveCandidate(run, id, request.login, folder, filename, base);
});

const deliveriesPath = '/api/projects/:projectId/deliveries';
const packagePath = '/api/projects/:projectId/import-package';
const packageQuery = z.object({ folder: folderPath.default('imports') });
function packageBody(request: FastifyRequest) {
  if (!Buffer.isBuffer(request.body) || request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/zip') {
    throw new AppError(415, '请选择 GameSparker 交付 ZIP。');
  }
  return config.trial ? readAssetPackage(request.body, trialPackageBytes, trialUploadBytes) : readAssetPackage(request.body);
}
app.post(packagePath + '/check', { bodyLimit: packageLimit }, async request => {
  const { id } = await project(request, 'owner');
  const { folder } = packageQuery.parse(request.query);
  return planAssetPackage(db, id, folder, await packageBody(request));
});
app.post(packagePath, { bodyLimit: packageLimit }, async (request, reply) => {
  const { id } = await project(request, 'owner');
  const { folder, operationId, confirmation } = packageQuery.extend({ operationId: identifier, confirmation: z.string().regex(/^[a-f0-9]{64}$/) }).parse(request.query);
  return reply.code(201).send(await importAssetPackage(db, files, id, request.login, await packageBody(request), folder, operationId, confirmation, Boolean(config.vision)));
});
app.get(deliveriesPath, async request => listDeliveries(db, (await project(request)).id));
app.post(deliveriesPath, async request => {
  const access = await project(request, 'owner');
  const { id, references } = z.object({ id: identifier, references: z.array(reference).min(1).max(maxDeliveryAssets) }).parse(request.body);
  return createDelivery(db, access.id, request.login, id, references);
});
app.get(deliveriesPath + '/:deliveryId/zip', async (request, reply) => {
  const receipt = await deliveryFor(db, (await project(request)).id, idParam(request, 'deliveryId'));
  return reply.type('application/zip').header('Content-Disposition', `attachment; filename="gamesparker-${receipt.id}.zip"`).send(await deliveryZip(files, receipt));
});
app.post(deliveriesPath + '/:deliveryId/verify', async request => verifyDelivery(db, files, config,
  (await project(request, 'owner')).id, idParam(request, 'deliveryId')));

if (config.trial) trialRoutes(app, db, files, config);
await app.register(staticFiles, { root: fileURLToPath(new URL('../dist/', import.meta.url)) });
await agents.start();
const stopTags = await startTagWorker(db, files, () => config.vision, report);
const stopTrial = config.trial ? startTrialSweep(db, files, agents, report) : undefined;
app.addHook('onClose', async () => {
  await Promise.all([agents.stop(), stopTags?.(), stopTrial?.()]);
  releaseTrialWorker?.();
  await db.end();
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void app.close(); });
await app.listen({ host: config.host, port: config.port });
