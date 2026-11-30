import { blenderAssetData, blenderFileLimit, listBlenderInputs, probeBlender } from './blender.ts';
import { projectExecutionPath } from './agent-permissions.ts';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { assetSizePolicy, unlimitedAssetBytes } from './asset-size-policy.ts';
import { candidateKind, candidateNotes, createVisualNote, noteBodyLimit, visualImage } from './visual-annotations.ts';
import { mkdir } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import Fastify from 'fastify';
import { sendHtmlPreview } from './html-preview.ts';
import type { FastifyRequest, RouteShorthandOptions } from 'fastify';
import staticFiles from '@fastify/static';
import sharp from 'sharp';
import { z } from 'zod';
import { listenForSsh, sshRequests } from './ssh-workspace.ts';
import { protect, requireProject } from './access.ts';
import { AgentWorker, conversationResumeCommand, createConversation, editLatestRun, enqueueRun, forkConversation, getRun, listConversations, listRuns, listSubagents, updateConversation } from './agent.ts';
import { selectOutput } from './agent-outputs.ts';
import { attachmentSchema, readRunAttachment } from './agent-attachments.ts';
import { browserReply } from './agent-browser.ts';
import { desktopAgentUnavailable } from './desktop-agent.ts';
import { AgentSettings } from './agent-settings.ts';
import { hostModelSettings } from './host-model-settings.ts';
import { boardGenerationBodyLimit } from '../shared/whiteboard-generation.ts';
import { codexLoginRequired, describeBuiltinModels, remoteAgentCapabilities, remoteAgentDestination, hostAgentDestination } from './agent-host.ts';
import type { RemoteRunProfile } from './agent-host.ts';
import { asepriteImage, asepriteInfo } from './aseprite.ts';
import { AppError, readConfig } from './config.ts';
import { databaseSnapshot, openDatabase, openDesktopDatabase, transaction } from './database.ts';
import { FileObjects, maxImageBytes } from './files.ts';
import { checkImageWorker, imageTaskSchema, maxImageAttempts } from './image-task.ts';
import { templateIds } from '../desktop/project-templates.cjs';
import { addComment, commentsFor, copyAsset, createProject, folderPath, gallery, identifier, indexLocalWhiteboard, loadVersion, projectsFor, publishDraft,
  recordFolders, refreshHostCatalog, seedBundledAssetTags, regionSchema, replaceTags, saveAsset, saveImage, setAssetTag, updateAsset, updateProjectSettings, versionsFor } from './library.ts';
import { changeLibraryEntry } from './library-entries.ts';
import { readByteRange, videoPoster } from './media.ts';
import { rasterThumbnail } from './raster-thumbnail.ts';
import { trimMedia } from './media-trim.ts';
import { indexLocalPaths, localDirectoryListing } from './local-directory-index.ts';
import { isPngModelView, modelCover, normalizeModelView } from './model-previews.ts';
import { checkModel, classify } from './model.ts';
import { projectLocation, projectSettingsUpdate } from './project-location.ts';
import { deleteProject, issueProjectDeleteChallenge } from './project-deletion.ts';
import { validProjectNamePart } from '../shared/project-paths.ts';
import { maxSvnCommitBytes, versionCommand, hostDirectoryOperation, probeHostDirectory, readHostVersion } from './host-directory.ts';
import type { SemanticModel } from './semantic-search.ts';
import { remoteEmbeddings } from './host-model-runtime.ts';
import { localEmbeddings, SemanticSearch } from './semantic-search.ts';
import { retryTags, startTagWorker } from './tag-jobs.ts';
import { createProjectTag, createTagGroup, deleteProjectTag, deleteTagGroup, renameTagGroup, updateProjectTag } from './project-tags.ts';
import { holdTrialWorker, limitTrialTransfers, startTrialSweep, trialBootstrap, trialRoutes } from './trial.ts';
import { trialStatus, trialUploadBytes } from './trial-budget.ts';
import { agentPermissionModes, blenderFileFormats, builtinPluginIds, conversationGoalLimit, conversationTitleLimit, maxAgentAttachmentAnnotationChars, maxAgentAttachmentBytes, maxAgentReferences, maxConversationQuoteChars, maxConversationQuotes, maxHostSkillBytes, projectRunsOnDesktop, reasoningLevels, runnerIds, ungroupedTagGroup } from '../shared/contracts.ts';
import { agentProgressCursor, agentProgressSince } from '../shared/agent-progress.ts';
import { agentInputResponse } from './agent-input.ts';
import type { AgentRun, Capabilities, Capability, Project, ProjectConnectionStatus, ProjectLocation, Role, Setup } from '../shared/contracts.ts';
import { asepriteMime, hasMinimumClipDuration, imageMimes, maxMarkdownBytes, maxMarkdownQuoteChars, maxSearchImageBytes, mediaKind } from '../shared/media.ts';
import { needsRasterThumbnail } from '../shared/media.ts';
import { whiteboardMime } from '../shared/whiteboard.ts';

const defaults = readConfig(process.env);
const desktopParent = (process as typeof process & {
  parentPort?: { postMessage(address: string): void; once(event: 'message', onStop: () => void): void };
}).parentPort;
if (defaults.desktopWorkspaceToken && !desktopParent && !process.send) throw new Error('Start the local workspace from the desktop client.');
const agentSettings = new AgentSettings(defaults);
const config = { ...defaults, get codexChat() { return agentSettings.providerEnabled('codex'); }, get vision() { return agentSettings.vision(); },
  get imageLocalUrl() { return agentSettings.image().url || undefined; }, get codexImage() { return agentSettings.image().codex; } };
await mkdir(config.dataDir, { recursive: true, mode: 0o700 });
const database = config.databaseUrl === undefined
  ? await openDesktopDatabase(config.dataDir)
  : { pool: await openDatabase(config.databaseUrl), close: undefined };
const db = database.pool;
const files = new FileObjects(join(config.dataDir, 'objects'), Boolean(config.trial),
  config.trial ? undefined : (digest, versionId, range) => readHostVersion(db, digest, versionId, { range }));
await agentSettings.load();
const semanticSearch = new SemanticSearch(db, files);
const releaseTrialWorker = config.trial ? await holdTrialWorker(db) : undefined;
const app = Fastify({ logger: true, disableRequestLogging: true, bodyLimit: 512 * 1024, trustProxy: false,
  ...(config.trial ? { requestTimeout: 45_000, connectionTimeout: 60_000 } : {}) });
const report = (error: unknown) => app.log.error({ err: error });
const agents = new AgentWorker(db, files, config, agentSettings, report);
const runner = z.enum(runnerIds);
const codexModel = z.string().trim().min(1).max(160).nullable();
const acpModel = z.string().trim().min(1).max(240).nullable().optional();
const acpEffort = z.string().trim().min(1).max(80).nullable().optional();
const builtinModel = z.string().trim().min(1).max(160).nullable();
const builtinLevel = z.enum(reasoningLevels).nullish();
const permissionMode = z.enum(agentPermissionModes).optional();
const codexOption = z.string().regex(/^[a-z0-9_-]{1,64}$/i).nullable();
const codexPreferences = z.object({ effort: codexOption, serviceTier: codexOption }).nullable();
const text = (maximum: number) => z.string().trim().min(1).max(maximum);
const reference = z.object({ assetId: identifier, versionId: identifier });

protect(app, db, config);
const unlimitedDesktopAssets = Boolean(config.desktopWorkspaceToken) && !config.trial;
app.addHook('onRequest', (request, _reply, done) => {
  assetSizePolicy.run(unlimitedDesktopAssets || (!config.trial && sshRequests.has(request.raw)), done);
});
if (config.trial) limitTrialTransfers(app);
app.addHook('onSend', async (request, reply) => {
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('Referrer-Policy', 'same-origin');
  if (!reply.hasHeader('Content-Security-Policy')) reply.header('Content-Security-Policy', "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self' blob: data:; img-src 'self' blob: data: https://lh3.googleusercontent.com https://avatars.githubusercontent.com; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'");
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
function assetBody(limit: number): RouteShorthandOptions {
  if (config.trial) return { bodyLimit: limit };
  return {
    // Fastify's route limit is static. Enforce the browser limit on the incoming stream.
    bodyLimit: Number.MAX_SAFE_INTEGER,
    preParsing(request, _reply, payload, done) {
      if (unlimitedAssetBytes()) return done(null, payload);
      if (Number(request.headers['content-length']) > limit) return done(new AppError(413, '上传内容超出大小限制。'));
      const stream = Object.assign(Readable.from(limitAssetUpload()), { receivedEncodedLength: 0 });
      async function* limitAssetUpload() {
        for await (const chunk of payload) {
          stream.receivedEncodedLength += chunk.length;
          if (stream.receivedEncodedLength > limit) throw new AppError(413, '上传内容超出大小限制。');
          yield chunk;
        }
      }
      done(null, stream);
    },
  };
}
app.addContentTypeParser(['image/png', 'image/jpeg', 'image/webp', 'application/octet-stream', whiteboardMime], {
  parseAs: 'buffer', bodyLimit: uploadLimit,
}, (_request, body, done) => done(null, body));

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
  const canCreate = request.login === config.owner;
  return { setup: setup.rows[0] ?? { status: 'pending', step: 'welcome', runner: 'pi' },
    projects: sshRequests.has(request.raw) ? projects.filter(p => p.location?.host.kind !== 'local' && !p.localSample) : projects, canCreate,
    projectTemplates: canCreate ? templateIds : undefined,
    executionHost: canCreate ? { name: hostname(), sshAliases: config.nativeAgentHosts, desktopWorkspace: Boolean(config.desktopWorkspaceToken) } : undefined };
});

app.put('/api/onboarding', async request => {
  const setup = z.object({ status: z.enum(['pending', 'completed', 'skipped']), step: z.enum(['welcome', 'connect', 'start']), runner }).parse(request.body);
  await db.query(`INSERT INTO onboarding(login,status,step,runner) VALUES ($1,$2,$3,$4)
    ON CONFLICT (login) DO UPDATE SET status=EXCLUDED.status,step=EXCLUDED.step,runner=EXCLUDED.runner`,
  [request.login, setup.status, setup.step, setup.runner]);
  return setup;
});

let capabilities: { until: number; value: Promise<Capabilities> } | undefined;
function checkCapabilities(refresh = false) {
  if (!refresh && capabilities && capabilities.until > Date.now()) return capabilities.value;
  const check = async (probe: (() => Promise<unknown>) | null, confirmed: string, unavailable: string, model?: string): Promise<Capability> => {
    try { if (probe && await probe()) return { available: true, detail: confirmed, model }; } catch { /* Reviewed independently. */ }
    return { available: false, detail: unavailable, model };
  };
  function provider(id: 'pi' | 'pi-local' | 'codex', result: Capability): Capability {
    return agentSettings.providerEnabled(id) ? result : { available: false, disabledByHost: true, detail: '此主机已停用该 Agent。' };
  }
  const vision = config.vision;
  const imageModel = config.imageLocalUrl;
  const localImage = (imageModel ? checkImageWorker(imageModel).catch(() => null) : Promise.resolve(null))
    .then(model => ({ available: Boolean(model), detail: model ? '图像模型可用' : '图像模型未就绪', model: model ?? undefined }));
  const codex = (config.codexChat ? agents.probe().catch(() => null) : Promise.resolve(null))
    .then((probe): Capabilities['codex'] => ({
      available: Boolean(probe?.models.length), detail: probe?.requiresLogin ? codexLoginRequired : probe?.models.length ? 'Codex 已连接' : 'Codex 未就绪',
      model: probe?.current, models: probe?.models, goals: probe?.goals,
    }));
  const loaded = agentSettings.load();
  const value = Promise.all([
    loaded.then(() => describeBuiltinModels(agentSettings)),
    codex,
    check(vision && (() => checkModel(vision)), '图像标签模型可用', '图像标签模型未就绪', vision?.model),
    localImage,
    loaded.then(() => agents.acp.capabilities(agentSettings)),
    loaded.then(() => config.trial ? { available: false, detail: '试用工程不支持 Blender 插件。' } : probeBlender(agentSettings.blender())),
  ]).then(([builtin, codex, vision, localImage, acp, blender]) => {
    const status = (runner: 'pi' | 'pi-local') => {
      const available = runner === 'pi' ? builtin.builtinModels.some(choice => choice.available) : Boolean(builtin[runner]?.available);
      return provider(runner, { available, defaultBuiltinModel: builtin[runner]?.id, model: builtin[runner]?.model,
        detail: available ? '模型可用' : '语言模型未就绪' });
    };
    return {
      builtinModels: builtin.builtinModels.map(({ revision, ...choice }) => choice),
      pi: status('pi'), 'pi-local': status('pi-local'), codex: { ...provider('codex', codex), skills: !config.trial && config.codexChat, goals: !config.trial && codex.goals }, vision, localImage, acp,
      blender: { available: blender.available, detail: blender.available ? 'Blender 可以执行后台建模。' : blender.detail },
      codexImage: { available: config.codexImage && codex.available,
        detail: config.codexImage ? (codex.available ? 'Codex 已连接，提交后运行图像工具' : 'Codex 尚未连接') : 'Codex Image 已关闭' },
    };
  });
  capabilities = { until: Date.now() + 15_000, value };
  return value;
}
app.get('/api/capabilities', async request => ({
  ...await checkCapabilities(request.login === config.owner && (request.query as { refresh?: string })?.refresh === '1'),
  agentPermissions: !config.localOnly && request.login === config.owner,
}));

function settingsOwner(request: FastifyRequest) {
  if (config.trial || request.login !== config.owner) throw new AppError(403, '只有私有工作区管理员可以配置 Agent 接入。');
}

async function hostCapabilities(destination?: string, refresh = false): Promise<Capabilities> {
  if (!destination) return checkCapabilities(refresh);
  try {
    const remote = await agents.remoteProfile(destination);
    return remoteAgentCapabilities(remote?.description);
  } catch (cause) {
    return remoteAgentCapabilities(undefined, cause instanceof AppError ? cause.message : '无法连接远程 Agent。');
  }
}

app.get('/api/projects/:projectId/blender-inputs', async (request, reply) => {
  const selected = await project(request, 'owner');
  if (config.trial || selected.plugins?.blender === false) throw new AppError(409, '此工程未启用 Blender 插件。');
  if (projectRunsOnDesktop(selected)) throw desktopAgentUnavailable();
  const query = z.object({ path: z.string().max(1024).default(''), offset: z.coerce.number().int().min(0).max(1_000_000).default(0) }).parse(request.query);
  const params = { ...query, projectDirectory: projectExecutionPath(selected.location, config.localMode) };
  reply.header('Cache-Control', 'private, no-store');
  const destination = remoteAgentDestination(config, selected.location);
  return destination ? agents.remoteAgents.request(destination, 'blenderList', params) : listBlenderInputs(agentSettings, params);
});

app.get('/api/projects/:projectId/capabilities', async (request, reply) => {
  const access = await project(request, 'owner');
  reply.header('Cache-Control', 'private, no-store');
  if (projectRunsOnDesktop(access)) throw desktopAgentUnavailable();
  const destination = remoteAgentDestination(config, access.location);
  const capabilities = await hostCapabilities(destination, request.login === config.owner && (request.query as { refresh?: string })?.refresh === '1');
  return { ...capabilities, agentPermissions: !config.localOnly && request.login === config.owner &&
    (!destination || capabilities.agentPermissions) };
});

app.get('/api/projects/:projectId/agent-skills', async (request, reply) => {
  settingsOwner(request);
  const selected = await project(request, 'owner');
  if (projectRunsOnDesktop(selected)) throw desktopAgentUnavailable();
  reply.header('Cache-Control', 'private, no-store');
  return agents.listSkills(selected);
});

app.get('/api/hosts/:hostId/capabilities', async (request, reply) => {
  settingsOwner(request);
  reply.header('Cache-Control', 'private, no-store');
  return hostCapabilities(hostAgentDestination(config, (request.params as { hostId: string }).hostId));
});

async function scopedAgentSettings(request: FastifyRequest, reply: import('fastify').FastifyReply, directPath?: string) {
  settingsOwner(request);
  reply.header('Cache-Control', 'private, no-store');
  const { projectId, hostId, '*': suffix } = request.params as { projectId?: string; hostId?: string; '*'?: string };
  const selected = projectId ? await project(request, 'owner') : undefined;
  if (selected && projectRunsOnDesktop(selected)) throw desktopAgentUnavailable();
  const destination = selected ? remoteAgentDestination(config, selected.location)
    : hostAgentDestination(config, hostId ?? 'service');
  const path = directPath ?? (suffix ? '/' + suffix : '');
  const verb = request.method;
  if (destination) return agents.remoteAgents.request(destination, 'settings', { verb, path, body: request.body });
  const result = await hostModelSettings(agentSettings, agents, verb, path, request.body, config);
  if (verb !== 'GET') capabilities = undefined;
  return result;
}

app.post('/api/hosts/:hostId/agent-settings/skills', { bodyLimit: Math.ceil(maxHostSkillBytes / 3) * 4 + 256 * 1024 },
  (request, reply) => scopedAgentSettings(request, reply, '/skills'));
for (const prefix of ['/api/hosts/:hostId', '/api/projects/:projectId', '/api']) {
  app.post(prefix + '/agent-settings/board-jobs', assetBody(boardGenerationBodyLimit),
    (request, reply) => scopedAgentSettings(request, reply, '/board-jobs'));
  app.get(prefix + '/agent-settings', scopedAgentSettings);
  app.route({ url: prefix + '/agent-settings/*', method: ['GET', 'POST', 'PUT', 'DELETE'], handler: scopedAgentSettings });
}

app.post('/api/host-directories/browse', async request => {
  if (config.trial || request.login !== config.owner) throw new AppError(403, '只有主机管理员可以浏览目录。');
  const input = z.object({ host: z.object({ kind: z.literal('ssh'), destination: text(512) }), directory: text(2048).optional() }).parse(request.body);
  return hostDirectoryOperation({ ...input, directory: input.directory || '~', svnUrl: null }, 'browse');
});

app.post('/api/projects/:projectId/directory/vcs', { bodyLimit: maxSvnCommitBytes * 2 + 4096 }, async request => {
  const { location } = await project(request, 'owner');
  const { provider, action, value } = z.object({ provider:z.enum(['git','svn']), action:text(30), value:z.string().optional() }).parse(request.body);
  if (config.trial || location?.host.kind !== 'ssh' || Boolean(location.svnUrl) !== (provider === 'svn')) throw new AppError(400,'工程版本管理设置不匹配。');
  let args: string[];
  try { args = versionCommand(provider, action, value); } catch (cause) { throw new AppError(400, (cause as Error).message); }
  return hostDirectoryOperation(location, 'vcs', { provider, args, svnUrl: location.svnUrl });
});

app.post('/api/projects/:projectId/directory/svn', async request => {
  const { location } = await project(request, 'owner');
  if (location?.host.kind !== 'ssh' || !location.svnUrl || config.trial) throw new AppError(400, '当前工程未连接远程 SVN 工作副本。');
  const { action, message } = z.object({ action: z.enum(['status', 'update', 'commit', 'add']), message: text(1024).optional() }).parse(request.body);
  return hostDirectoryOperation(location, 'svn', { action, message, svnUrl: location.svnUrl });
});

app.post('/api/projects', async (request, reply) => {
  if (config.trial || request.login !== config.owner) throw new AppError(403, '当前账号无法新建项目。');
  const { name, tutorial, id, location, initializeGit, templateId } = z.object({ name: z.string().optional(), tutorial: z.boolean().default(false),
    id: identifier.optional(), location: projectLocation.optional(), initializeGit: z.boolean().optional(),
    templateId: z.string().refine(value => templateIds.includes(value), '模板工程不存在。').optional() }).parse(request.body);
  if (tutorial) throw new AppError(400, '当前版本未提供内置入门工程。');
  if (!location) throw new AppError(400, '请选择工程主机和目录。');
  const remote = location.host.kind === 'ssh';
  if (templateId && (!remote || location.svnUrl)) throw new AppError(400, '模板工程需要新的目录，可选 Git。');
  const rawName = name ?? '';
  if (remote && (rawName !== rawName.trim() || rawName.length > 80 || !validProjectNamePart(rawName))) {
    throw new AppError(400, '项目名称必须符合文件夹命名规则。');
  }
  const projectName = remote ? rawName : text(80).parse(rawName);
  return reply.code(201).send(await createProject(db, request.login, projectName, { id, location, initializeGit, templateId }));
});

app.post('/api/projects/:projectId/delete-challenge', async (request, reply) => {
  if (config.trial) throw new AppError(403, '试用工程不支持删除。');
  reply.header('Cache-Control', 'private, no-store');
  return issueProjectDeleteChallenge(db, idParam(request, 'projectId'), request.login);
});

app.delete('/api/projects/:projectId', async (request, reply) => {
  if (config.trial) throw new AppError(403, '试用工程不支持删除。');
  const confirmation = z.object({ id: identifier, code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{6}$/) }).parse(request.body);
  await deleteProject(db, idParam(request, 'projectId'), request.login, confirmation, id => agents.isActive(id));
  return reply.code(204).send();
});

app.patch('/api/projects/:projectId/settings', async (request, reply) => {
  const { id, location } = await project(request, 'owner');
  const update = projectSettingsUpdate.parse(request.body);
  if (config.trial && update.plugins) throw new AppError(403, '试用工程不支持插件设置。');
  if (update.svnUrl !== undefined && !location) throw new AppError(409, '工程未绑定主机目录，无法配置 SVN。');
  if (update.svnUrl !== undefined && location?.host.kind === 'ssh') {
    if (location.svnUrl !== update.expectedSvnUrl && location.svnUrl !== update.svnUrl) throw new AppError(409, '工程设置已变化，请重新打开设置。');
    const prepared = await hostDirectoryOperation<{ svnUrl: string | null }>(location, 'prepare', { svnUrl: update.svnUrl });
    update.svnUrl = prepared.svnUrl;
  }
  reply.header('Cache-Control', 'private, no-store');
  return updateProjectSettings(db, id, request.login, update);
});

app.get('/api/projects/:projectId/location', async (request, reply) => {
  const { location } = await project(request, 'owner');
  if (!location) throw new AppError(404, '该项目没有指定主机目录。');
  reply.header('Cache-Control', 'private, no-store');
  return location;
});

app.post('/api/hosts/check', async (request, reply) => {
  if (config.trial || request.login !== config.owner) throw new AppError(403, '只有管理员可以检测主机。');
  const { destination } = z.strictObject({ destination: z.string().min(1).max(512) }).parse(request.body);
  const { hostname } = await probeHostDirectory({ host: { kind: 'ssh', destination }, directory: '/', svnUrl: null });
  reply.header('Cache-Control', 'private, no-store');
  return { state: 'available', hostname };
});

app.put('/api/projects/:projectId/local-directory/sample', async (request, reply) => {
  const selected = await project(request, 'owner');
  if (config.trial || !selected.tutorial || selected.location) throw new AppError(403, '仅私有示例工程支持本机绑定。');
  await db.query('UPDATE projects SET local_sample=true WHERE id=$1 AND NOT local_sample', [selected.id]);
  return reply.code(204).send();
});

app.post('/api/projects/:projectId/local-directory/index', { bodyLimit: 8 * 1024 ** 2 }, async (request, reply) => {
  const selected = await project(request, 'owner');
  if (config.trial || (selected.location?.host.kind !== 'local' && !(selected.tutorial && !selected.location)))
    throw new AppError(403, '此工程未绑定本机目录。');
  const listing = localDirectoryListing.parse(request.body);
  reply.header('Cache-Control', 'private, no-store');
  return transaction(db, async tx => {
    await indexLocalPaths(tx, selected.id, listing);
    return gallery(tx, selected.id);
  });
});

app.get('/api/projects/:projectId/connection', async (request, reply): Promise<ProjectConnectionStatus> => {
  const selected = await project(request);
  reply.header('Cache-Control', 'private, no-store');
  // Membership was checked above. Reviewers may poll readiness without receiving the host address or path.
  const location = selected.role === 'owner' ? selected.location
    : (await db.query<{ location: ProjectLocation | null }>('SELECT location FROM projects WHERE id=$1', [selected.id])).rows[0]?.location;
  if (!location) return { source: selected.localSample ? 'desktop' : 'service', state: 'connected' };
  if (location.host.kind === 'local') return { source: 'desktop', state: 'connected' };
  try {
    await probeHostDirectory(location);
    return { source: 'ssh', state: 'connected' };
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    const directory = [403, 404, 409].includes(error.statusCode);
    return { source: 'ssh', state: directory ? 'directory-unavailable' : 'reconnecting',
      detail: selected.role === 'owner' ? error.message : directory ? '此工程目录暂不可访问。' : 'SSH 主机暂时无法连接。' };
  }
});

app.get('/api/projects/:projectId/preview', async (request, reply) => {
  const { id } = await project(request);
  const { rows: [source] } = await db.query<{ icon: Buffer | null }>('SELECT icon FROM projects WHERE id=$1', [id]);
  reply.header('Cache-Control', 'private, no-store');
  if (!source?.icon) return reply.code(204).send();
  return reply.type('image/webp').send(source.icon);
});
app.put('/api/projects/:projectId/preview', assetBody(4 * 1024 * 1024), async request => {
  const { id } = await project(request, 'owner');
  if (!Buffer.isBuffer(request.body) || !request.body.length) throw new AppError(400, '请选择一张图标图片。');
  const image = sharp(request.body, { limitInputPixels: 16_000_000 });
  let icon: Buffer;
  try {
    const { format } = await image.metadata();
    if (!format || !imageMimes.includes('image/' + format)) throw new Error('Invalid icon format');
    icon = await image.rotate().resize(128, 128, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 90 }).toBuffer();
  } catch {
    throw new AppError(415, '请选择可读取的 PNG、JPEG 或 WebP 图片。');
  }
  await db.query('UPDATE projects SET icon=$2 WHERE id=$1', [id, icon]);
  return requireProject(db, id, request.login, 'owner');
});
app.delete('/api/projects/:projectId/preview', async request => {
  const { id } = await project(request, 'owner');
  await db.query('UPDATE projects SET icon=NULL WHERE id=$1', [id]);
  return requireProject(db, id, request.login, 'owner');
});

const galleryTags = new Map<string, { snapshot: string; etag: string }>();
const maxGalleryTags = 128;

app.get('/api/projects/:projectId/gallery', async (request, reply) => {
  const { id } = await project(request);
  reply.header('Cache-Control', 'private, no-store');
  await refreshHostCatalog(db, id);
  await seedBundledAssetTags(db, id);
  const requestedTag = request.headers['if-none-match'];
  const result = await transaction(db, async tx => {
    await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    if (config.trial) {
      const catalog = await gallery(tx, id);
      return { kind: 'trial', catalog: { ...catalog, trial: await trialStatus(tx, id, config) } } as const;
    }
    // The validator and the full gallery must see the same committed database snapshot.
    const { rows: [{ snapshot }] } = await tx.query<{ snapshot: string }>(`SELECT ${databaseSnapshot} AS snapshot`);
    const cached = galleryTags.get(id);
    if (cached?.snapshot === snapshot && cached.etag === requestedTag) return { kind: 'unchanged', etag: cached.etag } as const;
    return { kind: 'read', snapshot, catalog: await gallery(tx, id) } as const;
  });
  if (result.kind === 'trial') return result.catalog;
  if (result.kind === 'unchanged') return reply.header('ETag', result.etag).code(304).send();
  const body = JSON.stringify(result.catalog);
  const etag = '"gs-gallery-' + createHash('sha256').update(body).digest('base64url') + '"';
  galleryTags.delete(id);
  galleryTags.set(id, { snapshot: result.snapshot, etag });
  if (galleryTags.size > maxGalleryTags) galleryTags.delete(galleryTags.keys().next().value!);
  reply.header('ETag', etag);
  if (requestedTag === etag) return reply.code(304).send();
  return reply.type('application/json; charset=utf-8').send(body);
});

app.post('/api/projects/:projectId/semantic-search', assetBody(maxSearchImageBytes * 2), async request => {
  const { id } = await project(request);
  const { rows: [projectHost] } = await db.query<{ location: ProjectLocation | null }>('SELECT location FROM projects WHERE id=$1', [id]);
  const destination = remoteAgentDestination(config, projectHost.location);
  const model = destination ? await agents.remoteAgents.request<SemanticModel | null>(destination, 'settings', { verb: 'GET', path: '/semantic' })
    : agentSettings.semantic();
  if (!model) throw new AppError(503, '执行主机尚未配置语义搜索模型。');
  const runtime = destination ? remoteEmbeddings(agents.remoteAgents, destination, model) : localEmbeddings(model, agentSettings.model('pi-local'));
  const input = z.object({ text: text(1500).optional(), image: z.string().min(1).max(unlimitedAssetBytes() ? Number.MAX_SAFE_INTEGER : Math.ceil(maxSearchImageBytes / 3) * 4).optional(),
    kind: z.enum(['all', 'image', 'video', 'audio', 'model', 'markdown', 'html', 'whiteboard']).default('all'), folder: folderPath.optional(),
    assetIds: z.array(identifier).optional(), retryFailed: z.boolean().optional(),
  }).refine(value => value.text || value.image, '请输入搜索描述或添加图片。').parse(request.body);
  const image = input.image && Buffer.from(input.image, 'base64');
  if (!unlimitedAssetBytes() && image && image.length > maxSearchImageBytes) throw new AppError(413, '搜索图片上限为 4 MiB。');
  await refreshHostCatalog(db, id);
  const assets = (await transaction(db, tx => gallery(tx, id))).assets;
  const ids = input.assetIds && new Set(input.assetIds);
  const candidates = assets.filter(item => (!ids || ids.has(item.id))
    && (!input.folder || item.folder === input.folder || item.folder.startsWith(input.folder + '/')));
  return semanticSearch.search(runtime, candidates, {
    text: input.text, image: image || undefined, kind: input.kind, retryFailed: input.retryFailed,
  });
});
app.post('/api/projects/:projectId/folders', async request => {
  const { id, location } = await project(request, 'owner');
  const { folder } = z.object({ folder: folderPath.min(1) }).parse(request.body);
  if (location?.host.kind === 'ssh') {
    await hostDirectoryOperation(location, 'mkdir', { relative: folder });
    await transaction(db, async tx => {
      await tx.query('SELECT id FROM projects WHERE id=$1 FOR UPDATE', [id]);
      await recordFolders(tx, id, folder);
    });
  } else {
    await recordFolders(db, id, folder);
  }
  return { folder };
});
const tagsPath = '/api/projects/:projectId/tags';
const tagGroupsPath = '/api/projects/:projectId/tag-groups';
const tagGroupName = text(30);
const tagInput = z.object({ name: text(36), group: tagGroupName.default(ungroupedTagGroup) });
app.post(tagsPath, async request => {
  const { id } = await project(request, 'owner');
  return createProjectTag(db, id, tagInput.parse(request.body));
});
app.patch(tagsPath + '/:tagId', async request => {
  const { id } = await project(request, 'owner');
  return updateProjectTag(db, id, idParam(request, 'tagId'), tagInput.parse(request.body));
});
app.delete(tagsPath + '/:tagId', async (request, reply) => {
  const { id } = await project(request, 'owner');
  await deleteProjectTag(db, id, idParam(request, 'tagId'));
  return reply.code(204).send();
});
app.post(tagGroupsPath, async (request, reply) => {
  const { id } = await project(request, 'owner');
  const { name } = z.object({ name: tagGroupName }).parse(request.body);
  await createTagGroup(db, id, name);
  return reply.code(204).send();
});
app.patch(tagGroupsPath, async (request, reply) => {
  const { id } = await project(request, 'owner');
  const { previous, name } = z.object({ previous: tagGroupName, name: tagGroupName }).parse(request.body);
  await renameTagGroup(db, id, previous, name);
  return reply.code(204).send();
});
app.delete(tagGroupsPath, async (request, reply) => {
  const { id } = await project(request, 'owner');
  const { name } = z.object({ name: tagGroupName }).parse(request.body);
  await deleteTagGroup(db, id, name);
  return reply.code(204).send();
});

const upload = z.object({ operationId: identifier, filename: text(230), folder: folderPath.default(''), note: text(800).optional(),
  preservePath: z.literal('1').transform(() => true).optional() });
const path = '/api/projects/:projectId/assets/:assetId';
const versionPath = path + '/versions/:versionId';

app.post('/api/projects/:projectId/library/change-entry', async request => {
  const { id } = await project(request, 'owner');
  const { checkOnly, localWritten, ...change } = z.strictObject({
    operationId: identifier,
    source: folderPath.min(1), target: folderPath.min(1).optional(),
    file: reference.extend({ sha256: z.string().regex(/^[a-f0-9]{64}$/) }).optional(),
    checkOnly: z.boolean().optional(), localWritten: z.boolean().optional(),
  }).parse(request.body);
  return changeLibraryEntry(db, id, request.login, change, { checkOnly, localWritten });
});

app.post(path + '/copy', async (request, reply) => {
  const { id } = await project(request, 'owner');
  const { versionId, ...input } = z.object({
    operationId: identifier, versionId: identifier, filename: text(230), folder: folderPath.default(''),
  }).parse(request.body);
  const source = { assetId: idParam(request, 'assetId'), versionId };
  return reply.code(201).send(await copyAsset(db, files, { ...input, projectId: id, actor: request.login }, source));
});

app.post('/api/projects/:projectId/local-directory/whiteboards', assetBody(uploadLimit), async (request, reply) => {
  const selected = await project(request, 'owner');
  if (config.trial || !(selected.location?.host.kind === 'local' || selected.localSample)) throw new AppError(403, '此工程未绑定本机目录。');
  const { sha256, assetId, baseVersionId, ...input } = upload.extend({ sha256: z.string().regex(/^[a-f0-9]{64}$/),
    assetId: identifier.optional(), baseVersionId: identifier.optional(),
  }).refine(params => Boolean(params.assetId) === Boolean(params.baseVersionId), '版本引用不完整。').parse(request.query);
  if (!Buffer.isBuffer(request.body)) throw new AppError(400, '缺少白板文件内容。');
  const base = assetId && baseVersionId ? { assetId, versionId: baseVersionId } : undefined;
  return reply.code(201).send(await indexLocalWhiteboard(db, files, { ...input, base, projectId: selected.id,
    actor: request.login, bytes: request.body, unlimitedAssets: unlimitedAssetBytes() }, sha256));
});

app.post('/api/projects/:projectId/assets', assetBody(uploadLimit), async (request, reply) => {
  const { id, location } = await project(request, 'owner');
  const { createOnly, ...input } = upload.extend({ createOnly: z.enum(['1', 'numbered']).optional() }).parse(request.query);
  if (!Buffer.isBuffer(request.body)) throw new AppError(400, '缺少素材内容。');
  return reply.code(201).send(await saveAsset(db, files, { ...input, createOnly: Boolean(createOnly), numberOnConflict: createOnly === 'numbered',
    checkDesktopDirectory: Boolean(config.desktopWorkspaceToken), unlimitedAssets: unlimitedAssetBytes(), projectId: id, actor: request.login, bytes: request.body,
    autoTag: Boolean(config.vision || remoteAgentDestination(config, location)) }));
});
app.post(path + '/versions', assetBody(uploadLimit), async (request, reply) => {
  const { id, location } = await project(request, 'owner');
  const { baseVersionId, ...input } = upload.extend({ baseVersionId: identifier }).parse(request.query);
  if (!Buffer.isBuffer(request.body)) throw new AppError(400, '缺少素材内容。');
  const base = { assetId: idParam(request, 'assetId'), versionId: baseVersionId };
  return reply.code(201).send(await saveAsset(db, files, { ...input, projectId: id, actor: request.login, bytes: request.body, base, unlimitedAssets: unlimitedAssetBytes(), autoTag: Boolean(config.vision || remoteAgentDestination(config, location)) }));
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
  const bytes = await files.withVersionPath(version.sha256,version.id,path => trimMedia(path, version.mime, start, end, unlimitedAssetBytes() ? Infinity : uploadLimit));
  const note = '快速剪辑 ' + start.toFixed(3) + '–' + end.toFixed(3) + ' 秒';
  return reply.code(201).send(await saveAsset(db, files, { projectId: id, actor: request.login, operationId,
    filename: version.filename, folder: '', bytes, base, note, unlimitedAssets: unlimitedAssetBytes() }));
});
app.get(versionPath + '/html-preview', async (request, reply) => {
  const { id } = await project(request);
  const { version } = await loadVersion(db, id, reference.parse(request.params));
  if (version.mime !== 'text/html') throw new AppError(415, '浏览器页仅支持 HTML 资源。');
  const { embed } = z.object({ embed: z.literal('1').optional() }).parse(request.query);
  return sendHtmlPreview(reply, await files.read(version.sha256, version.id), embed === '1');
});
app.get(versionPath + '/file', async (request, reply) => {
  const { id } = await project(request);
  const { version } = await loadVersion(db, id, reference.parse(request.params));
  const query = z.object({ download: z.enum(['1']).optional() }).parse(request.query);
  const kind = mediaKind(version.mime);
  reply.type(kind === 'markdown' ? version.mime + '; charset=utf-8' : version.mime)
    .header('Cache-Control', 'private, no-store').header('ETag', `"${version.sha256}"`);
  if (query.download || kind === 'html') reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(version.filename)}`);
  if (kind === 'audio' || kind === 'video') {
    reply.header('Accept-Ranges', 'bytes');
    if (request.headers.range && (!request.headers['if-range'] || request.headers['if-range'] === `"${version.sha256}"`)) {
      const range = readByteRange(request.headers.range, version.bytes);
      if (!range) return reply.code(416).header('Content-Range', `bytes */${version.bytes}`).send();
      const hostBytes = await files.hostBytes(version.sha256, version.id, range);
      return reply.code(206).header('Content-Range', `bytes ${range.start}-${range.end}/${version.bytes}`)
        .header('Content-Length', range.end - range.start + 1).send(hostBytes ?? createReadStream(files.path(version.sha256), range));
    }
  }
  const hostBytes = await files.hostBytes(version.sha256, version.id);
  reply.header('Content-Length', version.bytes);
  return reply.send(hostBytes ?? createReadStream(files.path(version.sha256)));
});
app.get(versionPath + '/thumbnail', async (request, reply) => {
  const { id } = await project(request);
  const { version, hostBacked } = await loadVersion(db, id, reference.parse(request.params));
  const wanted = () => !reply.raw.destroyed;
  reply.header('Cache-Control', hostBacked ? 'private, no-store' : 'private, max-age=3600');
  if (needsRasterThumbnail(version.mime, version.width, version.height)) {
    const etag = '"gs-raster-v1-' + version.sha256 + '"';
    reply.header('Cache-Control', 'private, no-cache').header('ETag', etag);
    if (request.headers['if-none-match'] === etag) return reply.code(304).send();
    const thumb = await rasterThumbnail(version.sha256,
      () => hostBacked ? files.read(version.sha256, version.id) : files.path(version.sha256), version.mime, wanted);
    return reply.type(thumb.mime).send(thumb.bytes);
  }
  if (mediaKind(version.mime) === 'video') {
    const etag = '"gs-video-poster-v1-' + version.sha256 + '"';
    if (hostBacked) reply.header('Cache-Control', 'private, no-cache');
    reply.header('ETag', etag);
    if (request.headers['if-none-match'] === etag) return reply.code(304).send();
    const poster = await videoPoster(version.sha256, version.mime,
      render => hostBacked ? files.withVersionPath(version.sha256, version.id, render) : render(files.path(version.sha256)), wanted);
    return reply.type('image/jpeg').send(poster);
  }
  if (hostBacked) await readHostVersion(db, version.sha256, version.id, { verifyOnly: true });
  const row = (await db.query<{ thumb: Buffer; ready: boolean }>(
    'SELECT COALESCE(cover, views[1]) AS thumb, cover IS NOT NULL AS ready FROM model_previews WHERE version_id=$1', [version.id],
  )).rows[0];
  if (!row) throw new AppError(404, '此版本还没有预览图。');
  const cover = row.ready ? row.thumb : await modelCover(row.thumb);
  return reply.type('image/png').send(cover);
});
app.post(versionPath + '/model-previews', assetBody(3 * 1024 * 1024), async request => {
  const { id } = await project(request, 'owner');
  const { version } = await loadVersion(db, id, reference.parse(request.params));
  if (mediaKind(version.mime) !== 'model') throw new AppError(415, '此素材不是 3D 模型。');
  const { views } = z.object({ views: z.array(z.string().min(1).max(unlimitedAssetBytes() ? Number.MAX_SAFE_INTEGER : 640 * 1024)).min(1).max(4) }).parse(request.body);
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
  return (asepriteInfo(await files.read(version.sha256, version.id))).frames.map(frame => frame.duration);
});
app.get(versionPath + '/sprite-frames/:frame', async (request, reply) => {
  const { id } = await project(request);
  const frame = z.coerce.number().int().min(0).max(1999).parse((request.params as { frame: string }).frame);
  const { version, hostBacked } = await loadVersion(db, id, reference.parse(request.params));
  if (version.mime !== asepriteMime) throw new AppError(415, '此素材不是 Aseprite 文件。');
  return reply.type('image/png').header('Cache-Control', hostBacked ? 'private, no-store' : 'private, max-age=3600')
    .send(await asepriteImage(await files.read(version.sha256, version.id), frame));
});
app.get(versionPath + '/channels/:channel', async (request, reply) => {
  const { id } = await project(request);
  const { channel } = z.object({ channel: z.enum(['R', 'G', 'B', 'A']) }).parse(request.params);
  const { version } = await loadVersion(db, id, reference.parse(request.params));
  if (mediaKind(version.mime) !== 'image') throw new AppError(415, '此素材没有图像通道。');
  const original = await files.read(version.sha256, version.id);
  const result = await sharp(version.mime === asepriteMime ? await asepriteImage(original) : original).toColourspace('srgb').ensureAlpha()
    .extractChannel(({ R: 0, G: 1, B: 2, A: 3 } as const)[channel]).png().toBuffer();
  return reply.type('image/png').header('Cache-Control', 'private, no-store').send(result);
});
app.get(versionPath + '/palette', async request => {
  const { id } = await project(request);
  const { version } = await loadVersion(db, id, reference.parse(request.params));
  if (mediaKind(version.mime) !== 'image') return [];
  const original = await files.read(version.sha256, version.id);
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
app.post(versionPath + '/publish', async request => {
  const projectId = idParam(request, 'projectId');
  const ref = reference.parse(request.params);
  return transaction(db, async client => {
    await publishDraft(client, projectId, request.login, ref);
    return loadVersion(client, projectId, ref);
  });
});
app.post(versionPath + '/restore', async request => {
  const { id } = await project(request, 'owner');
  const selected = reference.parse(request.params);
  const { operationId, baseVersionId } = z.object({ operationId: identifier, baseVersionId: identifier }).parse(request.body);
  const { version } = await loadVersion(db, id, selected);
  const saveVersion = imageMimes.includes(version.mime) ? saveImage : saveAsset;
  return saveVersion(db, files, { projectId: id, actor: request.login, operationId, filename: version.filename, folder: '',
    bytes: await files.read(version.sha256, version.id), base: { assetId: selected.assetId, versionId: baseVersionId },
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
  const { id, location } = await project(request, 'owner');
  if (!config.vision && !remoteAgentDestination(config, location)) throw new AppError(503, '尚未配置图像识别服务。');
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

const conversations = '/api/projects/:projectId/conversations';
app.get(versionPath + '/visual-notes', async request => {
  const ref = reference.parse(request.params);
  await loadVersion(db, (await project(request)).id, ref);
  return (await commentsFor(db,ref.versionId)).flatMap(comment => comment.visual ? [comment.visual] : []);
});
app.post(versionPath + '/visual-notes', { bodyLimit: noteBodyLimit }, async request => {
  const access = await project(request);
  const ref = reference.parse(request.params);
  await loadVersion(db, access.id, ref);
  return createVisualNote(db, access.id, request.login, request.body, { versionId: ref.versionId });
});
app.get('/api/projects/:projectId/visual-notes/:noteId/image', async (request, reply) => {
  const { id } = await project(request);
  const { marked } = z.object({ marked: z.literal('1').optional() }).parse(request.query);
  return reply.type('image/png').header('Cache-Control','private, max-age=3600')
    .send(await visualImage(db,id,idParam(request,'noteId'),Boolean(marked),request.login));
});
const markdownLine = z.number().int().min(1).refine(line => unlimitedAssetBytes() || line <= maxMarkdownBytes + 1, '行号超出范围。');
const markdownSelection = reference.extend({
  text: z.string().max(maxMarkdownQuoteChars).refine(value => Boolean(value.trim()) && !value.includes('\u0000'), 'Markdown 摘录为空或格式无效。'),
  startLine: markdownLine, endLine: markdownLine, truncated: z.literal(true).optional(),
}).refine(value => value.endLine >= value.startLine, 'Markdown 摘录的行号无效。');
const conversationQuotes = z.array(z.object({
  runId: identifier.transform(id => id.toLowerCase()), role: z.enum(['user', 'assistant']),
  text: text(maxConversationQuoteChars).refine(value => !value.includes('\u0000'), '引用文字格式无效。'),
})).max(maxConversationQuotes).refine(quotes => quotes.reduce((total, quote) => total + quote.text.length, 0) <= maxConversationQuoteChars,
  `会话引用合计最多 ${maxConversationQuoteChars} 个字符。`);
app.get(conversations, async request => listConversations(db, (await project(request)).id, request.login, agents));
app.post(conversations, async request => {
  const { id } = await project(request, 'owner');
  const input = z.object({ runner, builtinModel: builtinModel.optional(), builtinLevel, codexModel: codexModel.optional(),
    codexPreferences: codexPreferences.optional(), acpModel, acpEffort, permissionMode, planMode: z.boolean().optional() }).parse(request.body);
  if (input.permissionMode && input.permissionMode !== 'default') settingsOwner(request);
  return createConversation(db, id, request.login, input.runner, input.codexModel, input.codexPreferences, input.builtinModel, input.builtinLevel,
    input.acpModel, input.acpEffort, input.permissionMode, input.planMode);
});
app.patch(conversations + '/:conversationId', async request => {
  const { id } = await project(request, 'owner');
  const patch = z.object({ runner: runner.optional(), builtinModel: builtinModel.optional(), builtinLevel, codexModel: codexModel.optional(), codexPreferences: codexPreferences.optional(),
    acpModel, acpEffort, permissionMode, planMode: z.boolean().optional(), draft: z.string().max(8000).optional(), archived: z.boolean().optional(),
    title: text(conversationTitleLimit).refine(value => !/[\u0000-\u001f\u007f]/.test(value)).optional() }).parse(request.body);
  if (patch.permissionMode && patch.permissionMode !== 'default') settingsOwner(request);
  return updateConversation(db, id, request.login, idParam(request, 'conversationId'), patch);
});
app.get(conversations + '/:conversationId/resume-command', async (request, reply) => {
  const { id } = await project(request);
  reply.header('Cache-Control', 'private, no-store');
  return conversationResumeCommand(db, id, request.login, idParam(request, 'conversationId'));
});
app.patch(conversations + '/:conversationId/goal', async request => {
  const selected = await project(request, 'owner');
  const { id } = selected;
  const { change, desktop } = z.object({ change: z.union([
    z.object({ action: z.literal('edit'), objective: text(conversationGoalLimit).refine(value => !value.includes('\u0000')) }),
    z.object({ action: z.enum(['pause', 'resume', 'clear']) }),
  ]), desktop: z.object({ id: identifier, key: identifier }).optional() }).parse(request.body);
  const conversationId = idParam(request, 'conversationId');
  const scope = { projectId: id, login: request.login };
  const client = desktop && projectRunsOnDesktop(selected) ? agents.desktopAgents.get(desktop.id, scope, desktop.key) : undefined;
  try { return await agents.changeCodexGoal(scope, selected, conversationId, change, await client?.profile()); }
  finally { client?.close(); }
});
app.get(conversations + '/:conversationId/runs', async request => listRuns(db, (await project(request)).id, request.login, idParam(request, 'conversationId')));
app.get(conversations + '/:conversationId/subagents', async request => listSubagents(db, agents, (await project(request)).id,
  request.login, idParam(request, 'conversationId')));
app.post(conversations + '/:conversationId/fork', async (request, reply) => {
  const { id } = await project(request, 'owner');
  const input = z.object({ id: identifier, runId: identifier }).parse(request.body);
  return reply.code(201).send(await forkConversation(db, id, request.login, idParam(request, 'conversationId'), input.runId, input.id));
});
async function submitAgentRun(request: FastifyRequest, selected: Project,
  input: { id: string; browserKey?: string; desktopKey?: string }, enqueue: (remote?: RemoteRunProfile) => Promise<AgentRun>) {
  const id = input.id.toLowerCase();
  const scope = { projectId: selected.id, login: request.login };
  const conversationId = idParam(request, 'conversationId').toLowerCase();
  let client;
  if (projectRunsOnDesktop(selected)) {
    if (!input.desktopKey || config.trial) throw desktopAgentUnavailable();
    client = agents.desktopAgents.get(id, scope, input.desktopKey);
  }
  let accepted = false;
  try {
    const remote = client ? await client.profile() : await agents.remoteProfile(remoteAgentDestination(config, selected.location));
    const run = await agents.browsers.withRun(id, { ...scope, conversationId }, input.browserKey, () => enqueue(remote));
    accepted = run.status === 'queued' || run.status === 'running';
    if (accepted) client?.accept();
    return run;
  } finally { if (!accepted) client?.close(); }
}
// A JSON string can use six bytes per UTF-16 code unit when escaped.
const agentRunBodyLimit = Math.ceil(maxAgentAttachmentBytes / 3) * 4 + maxAgentReferences * maxAgentAttachmentAnnotationChars * 6 + 512 * 1024;
const agentSkillId = z.string().regex(/^[a-f0-9]{64}$/);
app.post(conversations + '/:conversationId/runs', assetBody(agentRunBodyLimit), async (request, reply) => {
  const selected = await project(request, 'owner');
  const candidateReference = z.object({ runId: identifier, outputId: identifier.optional(),
    annotations: z.array(z.object({ text: text(1000), region: regionSchema })).min(1).max(12) });
  const input = z.object({
    id: identifier, prompt: text(8000), references: referencesSchema, imageTask: imageTaskSchema.optional(),
    plugin: z.enum(builtinPluginIds).optional(), skillId: agentSkillId.optional(), queue: z.boolean().optional(), goalAction: z.enum(['set', 'resume']).optional(),
    candidateReference: candidateReference.optional(), markdownSelection: markdownSelection.optional(), attachments: attachmentSchema(unlimitedAssetBytes()).optional(),
    conversationQuotes: conversationQuotes.optional(), browserKey: identifier.optional(), desktopKey: identifier.optional(),
  }).parse(request.body);
  const conversationId = idParam(request, 'conversationId').toLowerCase();
  if (input.goalAction && (input.prompt.length > conversationGoalLimit || input.prompt.includes('\u0000'))) throw new AppError(400, '目标内容格式无效。');
  if (input.imageTask) input.browserKey = undefined;
  return reply.code(202).send(await submitAgentRun(request, selected, input, remote =>
    enqueueRun(db, selected.id, request.login, conversationId, input.id, input.prompt, input.references, input.imageTask,
      config, agentSettings, input.candidateReference, input.markdownSelection, input.attachments, input.conversationQuotes,
      remote, input.plugin, input.skillId, input.queue, input.goalAction)));
});
app.post(conversations + '/:conversationId/runs/:runId/edit', async (request, reply) => {
  const selected = await project(request, 'owner');
  const input = z.object({ id: identifier, prompt: text(8000), browserKey: identifier.optional(), desktopKey: identifier.optional(),
    plugin: z.enum(builtinPluginIds).nullable().optional(), skillId: agentSkillId.nullable().optional() }).parse(request.body);
  const conversationId = idParam(request, 'conversationId').toLowerCase();
  return reply.code(202).send(await submitAgentRun(request, selected, input, remote =>
    editLatestRun(db, selected.id, request.login, conversationId, idParam(request, 'runId').toLowerCase(),
      input.id.toLowerCase(), input.prompt, config, agentSettings, remote, input.plugin, input.skillId)));
});
const desktopRunPath = '/api/projects/:projectId/desktop-agent/:runId';
app.get(desktopRunPath, async (request, reply) => {
  const selected = await project(request, 'owner');
  if (config.trial || !projectRunsOnDesktop(selected)) throw desktopAgentUnavailable();
  const id = idParam(request, 'runId').toLowerCase();
  const key = identifier.parse(request.headers['x-gamesparker-agent-key']);
  const device = z.string().regex(/^[a-f0-9]{64}$/).parse(request.headers['x-gamesparker-agent-device']);
  const channel = agents.desktopAgents.open(id, { projectId: selected.id, login: request.login }, key, device,
    request.headers['x-gamesparker-agent-assets'] === '1', request.headers['x-gamesparker-agent-create-assets'] === '1',
    request.headers['x-gamesparker-agent-library-operations'] === '1', unlimitedDesktopAssets);
  reply.raw.once('close', () => channel.close());
  // Start checking the desktop worker while the renderer prepares the turn inputs.
  if (request.headers['x-gamesparker-save-output'] === '1') reply.header('X-GameSparker-Save-Output', '1');
  else void channel.profile().catch(() => {});
  return reply.header('Cache-Control', 'private, no-store').type('application/x-ndjson').send(channel.packets);
});
app.get(desktopRunPath + '/assets/:transferId', async (request, reply) => {
  if (!unlimitedDesktopAssets) throw desktopAgentUnavailable();
  const key = identifier.parse(request.headers['x-gamesparker-agent-key']);
  const projectId = idParam(request, 'projectId').toLowerCase();
  const channel = agents.desktopAgents.get(idParam(request, 'runId').toLowerCase(), { projectId, login: request.login }, key);
  return reply.header('Cache-Control', 'no-store').type('application/octet-stream').send(channel.assetTransfer(idParam(request, 'transferId')));
});
app.post(desktopRunPath, { bodyLimit: 256 * 1024 }, async (request, reply) => {
  const projectId = idParam(request, 'projectId').toLowerCase();
  const runId = idParam(request, 'runId').toLowerCase();
  const key = identifier.parse(request.headers['x-gamesparker-agent-key']);
  if (!Buffer.isBuffer(request.body) || request.body.length > 256 * 1024) throw new AppError(400, '本机 Agent 响应格式无效。');
  agents.desktopAgents.get(runId, { projectId, login: request.login }, key).receive(request.body);
  return reply.code(204).send();
});
app.delete(desktopRunPath, async (request, reply) => {
  const key = identifier.parse(request.headers['x-gamesparker-agent-key']);
  const projectId = idParam(request, 'projectId').toLowerCase();
  agents.desktopAgents.get(idParam(request, 'runId').toLowerCase(), { projectId, login: request.login }, key).close();
  return reply.code(204).send();
});
const runPath = '/api/projects/:projectId/runs/:runId';
function candidateDiskWriter(request: FastifyRequest, selected: Project) {
  if (!projectRunsOnDesktop(selected)) return;
  const channelId = request.headers['x-gamesparker-save-channel'];
  const key = request.headers['x-gamesparker-agent-key'];
  if (!identifier.safeParse(channelId).success || !identifier.safeParse(key).success) {
    throw new AppError(409, '请使用新版桌面客户端保存到本机工程。');
  }
  const channel = agents.desktopAgents.get(String(channelId), { projectId: selected.id, login: request.login }, String(key));
  return (relative: string, digest: string, previous: string | null, bytes: Buffer) =>
    channel.writeAsset(relative, digest, previous, bytes, AbortSignal.timeout(90_000));
}
app.patch(runPath + '/queue', async request => {
  const { id: projectId } = await project(request, 'owner');
  const { prompt } = z.object({ prompt: text(8000) }).parse(request.body);
  return agents.changeQueuedRun({ projectId, login: request.login }, idParam(request, 'runId').toLowerCase(), prompt);
});
app.delete(runPath + '/queue', async (request, reply) => {
  const { id: projectId } = await project(request, 'owner');
  await agents.changeQueuedRun({ projectId, login: request.login }, idParam(request, 'runId').toLowerCase());
  return reply.code(204).send();
});
app.post(runPath + '/steer', async request => {
  const { id: projectId } = await project(request, 'owner');
  const messageId = identifier.transform(id => id.toLowerCase());
  const input = z.union([
    z.strictObject({ id: messageId, prompt: text(8000) }), z.strictObject({ queuedRunId: messageId }),
  ]).parse(request.body);
  return agents.steer({ projectId, login: request.login }, idParam(request, 'runId').toLowerCase(), input);
});
const outputQuerySchema = z.object({ output: identifier.optional() });
const gameQuery = outputQuerySchema.extend({ revision: z.string().regex(/^[a-f0-9]{64}$/).optional() });
async function noteCandidate(request: FastifyRequest, write = false) {
  const { id: projectId } = await project(request, write ? 'owner' : undefined);
  const runId = idParam(request, 'runId');
  const run = await getRun(db,projectId,request.login,runId);
  const kind = candidateKind.parse((request.params as { kind: string }).kind);
  const { output: id, revision } = gameQuery.parse(request.query);
  if (kind === 'game') {
    await agents.readGame(run, revision, id);
    return { projectId, runId, kind, outputId: agents.gameOutputId(run, id) };
  }
  const output = selectOutput(run, kind, id);
  const legacy = kind === 'image' ? run.candidate : kind === 'model' ? run.blenderModel : undefined;
  if (!output && !(run.status === 'succeeded' && legacy)) {
    throw new AppError(404, '此任务没有对应的候选文件。');
  }
  return { projectId, runId, kind, outputId: output?.id };
}
app.get(runPath + '/:kind/visual-notes', async request => {
  const { runId, kind, outputId } = await noteCandidate(request);
  return candidateNotes(db,runId,kind,outputId);
});
app.post(runPath + '/:kind/visual-notes', { bodyLimit: noteBodyLimit }, async request => {
  const source = await noteCandidate(request, true);
  return createVisualNote(db,source.projectId,request.login,request.body,source);
});
app.get(runPath, async request => getRun(db, (await project(request)).id, request.login, idParam(request, 'runId')));
app.post(runPath + '/approvals/:approvalId', async request => {
  settingsOwner(request);
  const { id } = await project(request, 'owner');
  const run = await getRun(db, id, request.login, idParam(request, 'runId'));
  const { allow } = z.object({ allow: z.boolean() }).parse(request.body);
  agents.respondToApproval(run.id, idParam(request, 'approvalId'), allow);
  return { resolved: true };
});
app.post(runPath + '/input-requests/:requestId', { bodyLimit: 256 * 1024 }, async request => {
  const { id } = await project(request, 'owner');
  const run = await getRun(db, id, request.login, idParam(request, 'runId'));
  const { answers } = agentInputResponse.parse(request.body);
  agents.respondToInput(run.id, idParam(request, 'requestId'), answers);
  return { resolved: true };
});
async function runBrowser(request: FastifyRequest) {
  const { id } = await project(request, 'owner');
  const key = identifier.parse(request.headers['x-gamesparker-browser']);
  return agents.browsers.forClient(idParam(request, 'runId').toLowerCase(), id, request.login, key);
}
app.get(runPath + '/browser', async (request, reply) => {
  const channel = await runBrowser(request);
  const abort = new AbortController();
  const close = () => abort.abort();
  reply.raw.once('close', close);
  try {
    return reply.header('Cache-Control', 'private, no-store').send(channel ? await channel.next(abort.signal) : { done: true });
  } finally { reply.raw.off('close', close); }
});
app.post(runPath + '/browser/:commandId', { bodyLimit: 768 * 1024 }, async (request, reply) => {
  const channel = await runBrowser(request);
  const id = idParam(request, 'commandId').toLowerCase();
  if (channel) channel.reply(id, browserReply.parse(request.body));
  return reply.code(204).send();
});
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
function activeRunMetadata(run: AgentRun) {
  const { answer: _answer, streamingText: _streamingText, tools: _tools, work: _work, subagents: _subagents, updatedAt: _updatedAt, ...metadata } = run;
  return JSON.stringify(metadata);
}

app.get(runPath + '/events', async (request, reply) => {
  const { id } = await project(request);
  let run = await getRun(db, id, request.login, idParam(request, 'runId'));
  const abort = new AbortController();
  const response = reply.raw;
  response.once('close', () => abort.abort());
  reply.hijack();
  response.writeHead(200, { 'Content-Type': 'text/event-stream;charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
  response.flushHeaders();
  const includeWork = (request.query as { progress?: string } | undefined)?.progress === 'work';
  let lastWrite = Date.now();
  let cursor: ReturnType<typeof agentProgressCursor> | undefined;
  let streamed: ReturnType<typeof agents.output>;
  const running = () => run.status === 'queued' || run.status === 'running';
  function writeProgress(output: NonNullable<typeof streamed>) {
    if (!cursor || abort.signal.aborted || response.writableNeedDrain || !running() || (includeWork && streamed !== output)) return;
    const progress = agentProgressSince(output, cursor, includeWork);
    if (!progress) return;
    response.write(`event: progress\ndata: ${JSON.stringify(progress)}\n\n`);
    lastWrite = Date.now();
    cursor = agentProgressCursor(output);
  }
  const unsubscribe = agents.subscribe(run.id, writeProgress);
  let previous = '';
  try {
    while (!abort.signal.aborted) {
      const output = running() ? agents.output(run.id) : undefined;
      if (output && !includeWork) writeProgress(output);
      const current = output ? { ...run, status: 'running' as const, ...output,
        streamingText: includeWork ? output.streamingText : undefined,
        steerReady: agents.canSteer(run.id), approvals: agents.pendingApprovals(run.id), inputRequests: agents.pendingInputs(run.id) } : run;
      const incremental = includeWork && Boolean(output);
      const key = incremental ? activeRunMetadata(current) : JSON.stringify(current);
      if ((previous !== key || (includeWork && streamed !== output)) && !response.writableNeedDrain) {
        const snapshot = incremental ? JSON.stringify(current) : key;
        response.write(`data: ${snapshot}\n\n`);
        lastWrite = Date.now();
        previous = key;
        cursor = agentProgressCursor(current);
        streamed = output;
      } else if (output && includeWork) writeProgress(output);
      if (Date.now() - lastWrite >= 15_000 && !response.writableNeedDrain) {
        response.write(': keepalive\n\n');
        lastWrite = Date.now();
      }
      if (!running() && previous === key) break;
      await delay(420, null, { signal: abort.signal });
      run = await getRun(db, id, request.login, run.id);
    }
  } catch (error) {
    if (!abort.signal.aborted && !(error instanceof AppError && error.statusCode === 404)) report(error);
  }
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
  const { output } = outputQuerySchema.parse(request.query);
  return reply.type('image/png').header('Cache-Control', 'private, no-store').send(await agents.readCandidate(run, output));
});
app.get(runPath + '/blender-model/:format', async (request, reply) => {
  const run = await getRun(db, (await project(request)).id, request.login, idParam(request, 'runId'));
  const { format } = z.object({ format: z.enum(blenderFileFormats) }).parse(request.params);
  const mime = { glb: 'model/gltf-binary', fbx: 'model/fbx', blend: 'application/x-blender' }[format];
  const { output } = outputQuerySchema.parse(request.query);
  return reply.type(mime)
    .header('Cache-Control', 'private, no-store').send(await agents.readBlender(run, format, output));
});
app.post(runPath + '/blender-model/prepare-fbx', assetBody(Math.ceil(blenderFileLimit / 3) * 4 + 1024), async request => {
  const workspace = await project(request, 'owner');
  const run = await getRun(db, workspace.id, request.login, idParam(request, 'runId'));
  const { data } = z.strictObject({ data: blenderAssetData(unlimitedAssetBytes()).optional() }).parse(request.body);
  const { output } = outputQuerySchema.parse(request.query);
  return { fbx: await agents.prepareBlenderFbx(run, workspace, data, output) };
});
app.post(runPath + '/blender-model/save', async request => {
  const workspace = await project(request, 'owner');
  const run = await getRun(db, workspace.id, request.login, idParam(request, 'runId'));
  const { folder, basename, localWritten, format, overwrite } = z.object({ folder: folderPath, basename: z.string().min(1).max(230).optional(),
    localWritten: z.boolean().optional(), format: z.enum(blenderFileFormats).optional(),
    overwrite: reference.extend({ filename: z.string().min(1).max(230), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).optional(),
  }).parse(request.body);
  const { output } = outputQuerySchema.parse(request.query);
  return agents.saveBlender(run, workspace, request.login, folder, basename, localWritten, format, overwrite, output);
});
app.get(runPath + '/html-game', async (request, reply) => {
  const run = await getRun(db, (await project(request)).id, request.login, idParam(request, 'runId'));
  const { revision, output, embed } = gameQuery.extend({ embed: z.literal('1').optional() }).parse(request.query);
  return sendHtmlPreview(reply, await agents.readGame(run, revision, output), embed === '1');
});
app.post(runPath + '/html-game/save', async request => {
  const selected = await project(request, 'owner'), { id } = selected;
  const run = await getRun(db, id, request.login, idParam(request, 'runId'));
  const { folder, base, filename } = z.object({ folder: folderPath, base: reference.optional(), filename: text(230).optional() }).parse(request.body);
  const { output } = outputQuerySchema.parse(request.query);
  return agents.saveGame(run, id, request.login, folder, base, output, filename, candidateDiskWriter(request, selected));
});
app.get(runPath + '/original', async (request, reply) => {
  const run = await getRun(db, (await project(request)).id, request.login, idParam(request, 'runId'));
  const { attempt, output } = outputQuerySchema.extend({ attempt: z.coerce.number().int().min(1).max(maxImageAttempts).optional() }).parse(request.query);
  const { bytes, mime } = await agents.readOriginal(run, attempt, output);
  return reply.type(mime).header('Cache-Control', 'private, no-store').send(bytes);
});
app.post(runPath + '/save', async request => {
  const selected = await project(request, 'owner'), { id } = selected;
  const run = await getRun(db, id, request.login, idParam(request, 'runId'));
  const { folder, filename, base } = z.object({ folder: folderPath, filename: text(230), base: reference.optional() }).parse(request.body);
  const { output } = outputQuerySchema.parse(request.query);
  return agents.saveCandidate(run, id, request.login, folder, filename, base, output, candidateDiskWriter(request, selected));
});
app.get(runPath + '/output-file', async (request, reply) => {
  const run = await getRun(db, (await project(request)).id, request.login, idParam(request, 'runId'));
  const { output, download, preview } = z.object({ output: identifier, download: z.literal('1').optional(), preview: z.literal('1').optional() }).parse(request.query);
  const { file, bytes } = await agents.readResource(run, output);
  const kind = mediaKind(file.mime);
  reply.header('Cache-Control', 'private, no-store').header('X-Content-Type-Options', 'nosniff');
  if (preview && file.mime === asepriteMime) return reply.type('image/png').send(await asepriteImage(bytes));
  if (download || kind === 'html') reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`);
  reply.type(kind === 'markdown' ? file.mime + '; charset=utf-8' : file.mime).header('ETag', `"${file.sha256}"`);
  if (kind === 'audio' || kind === 'video') {
    reply.header('Accept-Ranges', 'bytes');
    if (request.headers.range && (!request.headers['if-range'] || request.headers['if-range'] === `"${file.sha256}"`)) {
      const range = readByteRange(request.headers.range, bytes.length);
      if (!range) return reply.code(416).header('Content-Range', `bytes */${bytes.length}`).send();
      return reply.code(206).header('Content-Range', `bytes ${range.start}-${range.end}/${bytes.length}`).send(bytes.subarray(range.start, range.end + 1));
    }
  }
  return reply.send(bytes);
});
app.post(runPath + '/output-file/save', async request => {
  const selected = await project(request, 'owner'), { id } = selected;
  const run = await getRun(db, id, request.login, idParam(request, 'runId'));
  const { folder, filename } = z.object({ folder: folderPath, filename: text(230).optional() }).parse(request.body);
  const { output } = z.object({ output: identifier }).parse(request.query);
  return agents.saveResource(run, id, request.login, folder, output, filename, candidateDiskWriter(request, selected));
});

if (config.trial) trialRoutes(app, db, files, config);
await app.register(staticFiles, { root: fileURLToPath(new URL('../dist/', import.meta.url)) });
await agents.start();
const stopTags = await startTagWorker(db, files, async (location, image, labels, signal) => {
  const host = remoteAgentDestination(config, location);
  if (host) return agents.remoteAgents.request<number[]>(host, 'model', { op: 'tag', image: image.toString('base64'), labels }, { signal });
  if (!config.vision) throw new AppError(503, '主机尚未配置图像识别服务。');
  return classify(config.vision, image, labels.map((_, i) => i), i => labels[i], signal);
}, report);
const stopTrial = config.trial ? startTrialSweep(db, files, agents, report) : undefined;
app.addHook('preClose', async () => { agents.desktopAgents.stop(); });
app.addHook('onClose', async () => {
  await Promise.all([agents.stop(), stopTags?.(), stopTrial?.()]);
  releaseTrialWorker?.();
  if (database.close) await database.close();
  else await db.end();
});
let closeSsh: (() => void) | undefined;
app.addHook('preClose', async () => closeSsh?.());
const close = () => { void app.close().then(() => { if (desktopParent) process.exit(0); }); };
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, close);
const address = await app.listen({ host: config.host, port: config.port });
if (process.platform === 'linux' && process.env.GAMESPARKER_SSH_WORKSPACE === 'true' && !config.trial && !config.desktopWorkspaceToken) {
  closeSsh = await listenForSsh(app);
}
if (config.desktopWorkspaceToken) {
  if (desktopParent) {
    desktopParent.once('message', close);
    desktopParent.postMessage(address);
  } else if (!process.connected) close();
  else {
    process.once('disconnect', close);
    process.send?.(address);
  }
}
