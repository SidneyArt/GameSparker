import staticFiles from '@fastify/static';
import Fastify, { LogController, type FastifyReply, type FastifyRequest } from 'fastify';
import { constants, createReadStream } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { z } from 'zod';
import type { Capabilities, Gallery, Setup, Version } from '../shared/contracts.ts';
import { maxSearchImageBytes, mediaKind, needsRasterThumbnail } from '../shared/media.ts';
import { validProjectNamePart } from '../shared/project-paths.ts';
import { boardGenerationBodyLimit } from '../shared/whiteboard-generation.ts';
import { AppError, readConfig } from './config.ts';
import { requireProject } from './access.ts';
import { AgentSettings } from './agent-settings.ts';
import { openDesktopDatabase, transaction } from './database.ts';
import { FileObjects, maxImageBytes, sha256 } from './files.ts';
import { sendHtmlPreview } from './html-preview.ts';
import { hostDirectoryOperation, readHostVersion, probeHostDirectory, withHostDirectoryTransport } from './host-directory.ts';
import { commentsFor, createProject, folderPath, gallery, identifier, loadVersion, refreshHostCatalog, versionsFor } from './library.ts';
import { readByteRange, videoPoster } from './media.ts';
import { classify } from './model.ts';
import { rasterThumbnail } from './raster-thumbnail.ts';
import { localEmbeddings, SemanticSearch } from './semantic-search.ts';
import { projectLocation, projectSettingsUpdate } from './project-location.ts';
import { installStudioAgents } from './studio-agent-routes.ts';
import { studioGitRoutes } from './studio-git.ts';
import { studioGamePreview, studioLocalPreview } from './studio-game-preview.ts';
import { studioLibraryRoutes } from './studio-library-routes.ts';
import { installStudioModelScope, readModelScopeOAuth, type ModelScopeOAuthConfig } from './studio-modelscope.ts';
import { StudioNetwork } from './studio-network.ts';
import { studioPhonePreviews } from './studio-phone-preview.ts';
import { StudioSettings, studioModelRoutes, studioSettingsDestination } from './studio-settings.ts';
import { probeHostedBlender } from './blender.ts';
import { readStudioModelThumbnail, studioMediaRoutes, studioRasterInput } from './studio-media-routes.ts';
import { createStudioProject, seedStudioProjects, studioTemplateCover, studioTemplateIds, studioTemplates, studioWorkspaceProjectsFor } from './studio-projects.ts';
import type { StudioProject, StudioTemplateId } from './studio-projects.ts';
import { installStudioSessions } from './studio-session.ts';
import { openStudioPersistence } from './studio-persistence.ts';
import { StudioSsh, studioSshRoutes } from './studio-ssh.ts';
import { studioTerminals } from './studio-terminal.ts';
import { startTagWorker } from './tag-jobs.ts';
import { boardJobs } from './whiteboard-jobs.ts';

const frameAncestors = "'self' https://modelscope.cn https://*.modelscope.cn https://mseo-ai-inf.ms.show";
const owner = 'GameSparker';
const publicCache = 'public, max-age=600';
interface Showcase {
  project: StudioProject;
  gallery: Gallery;
  cover: Buffer;
  versions: Map<string, Version>;
}

const disabled = { available: false, detail: '当前工作区尚未配置此服务。' };
const blenderDisabled = { available: false, detail: '托管工作区未配置 Blender 执行环境。' };
const capabilities: Capabilities = {
  pi: disabled, 'pi-local': disabled, codex: disabled, vision: disabled, codexImage: disabled, localImage: disabled, blender: blenderDisabled,
};


async function seedShowcases(database: Awaited<ReturnType<typeof openDesktopDatabase>>, files: FileObjects) {
  const { pool } = database;
  const showcases: Showcase[] = [];
  for (const templateId of studioTemplateIds) {
    const { id, name } = studioTemplates[templateId];
    const record = await createStudioProject(pool, files, owner, { id, name, templateId });
    const catalogue = await gallery(pool, id);
    const cover = await studioTemplateCover(templateId);
    const { location: _location, ...source } = record;
    const project: StudioProject = { ...source, role: 'reviewer', usesVersions: false, iconRevision: sha256(cover), plugins: { blender: false } };
    showcases.push({ project, gallery: catalogue, cover, versions: new Map(catalogue.assets.map(asset => [asset.id, asset.latest])) });
  }
  return showcases;
}

async function sendVersionFile(request: FastifyRequest, reply: FastifyReply, files: FileObjects, version: Version, cache: string) {
  const query = z.object({ download: z.literal('1').optional() }).parse(request.query);
  const kind = mediaKind(version.mime);
  const etag = '"' + version.sha256 + '"';
  const path = files.path(version.sha256);
  reply.type(kind === 'markdown' ? version.mime + '; charset=utf-8' : version.mime)
    .header('Cache-Control', cache).header('ETag', etag);
  if (query.download || kind === 'html') reply.header('Content-Disposition', "attachment; filename*=UTF-8''" + encodeURIComponent(version.filename));
  if (request.headers['if-none-match'] === etag) return reply.code(304).send();
  if (kind === 'audio' || kind === 'video') {
    reply.header('Accept-Ranges', 'bytes');
    if (request.headers.range && (!request.headers['if-range'] || request.headers['if-range'] === etag)) {
      const range = readByteRange(request.headers.range, version.bytes);
      if (!range) return reply.code(416).header('Content-Range', 'bytes */' + version.bytes).send();
      const contents = request.method !== 'HEAD' && await files.hostBytes(version.sha256, version.id, range);
      return reply.code(206).header('Content-Range', 'bytes ' + range.start + '-' + range.end + '/' + version.bytes)
        .header('Content-Length', range.end - range.start + 1)
        .send(request.method === 'HEAD' ? Readable.from([]) : contents || createReadStream(path, range));
    }
  }
  const contents = request.method !== 'HEAD' && await files.hostBytes(version.sha256, version.id);
  return reply.header('Content-Length', version.bytes).send(request.method === 'HEAD' ? Readable.from([]) : contents || createReadStream(path));
}

type StudioOptions = { dataDir?: string; checkpointDir?: string; secret?: Uint8Array; origin?: string; modelEnv?: NodeJS.ProcessEnv;
  trustedEndpoints?: string[]; blenderExecutable?: string; modelScopeOAuth?: ModelScopeOAuthConfig };

async function studioSecret(directory: string) {
  const path = join(directory, 'session-key');
  try { await writeFile(path, randomBytes(32), { flag: 'wx', mode: 0o600 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  return readFile(path);
}

export async function createCompetitionApp(options: { dist?: string | false; logger?: boolean; studio?: StudioOptions } = {}) {
  const scratch = await mkdtemp(join(tmpdir(), 'gamesparker-modelscope-'));
  const clean = (directory: string) => rm(directory, { recursive: true, force: true, maxRetries: 4, retryDelay: 120 });
  let instance: string | undefined;
  const removeScratch = async () => { if (instance) await clean(instance); await clean(scratch); };
  const studio = options.studio;
  let dataDir = studio?.dataDir || join(scratch, 'workspace');
  const app = Fastify({ logger: options.logger ?? false, logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 1024, requestTimeout: 15_000 });
  let database: Awaited<ReturnType<typeof openDesktopDatabase>> | undefined;
  let network: StudioNetwork | undefined;
  try {
    await mkdir(dataDir, { recursive: true, mode: 0o700 });
    const persistence = studio?.checkpointDir
      ? await openStudioPersistence(studio.checkpointDir, dataDir = instance = await mkdtemp(join(dataDir, 'instance-')), scratch)
      : undefined;
    database = await openDesktopDatabase(dataDir, persistence?.database);
    if (persistence) await rm(join(dataDir, '.studio-checkpoint-database.tar'), { force: true });
    const checkpoint = persistence && (() => persistence.checkpoint(database!.dump));
    const db = database.pool;
    const transport = network = new StudioNetwork([
      ...studio?.trustedEndpoints ?? [],
      ...Object.entries(studio?.modelEnv ?? {}).flatMap(([name, value]) => name.endsWith('_URL') && value ? [value] : []),
    ]);
    const ssh = new StudioSsh(db, transport, dataDir);
    if (studio) await ssh.load();
    const files = new FileObjects(join(dataDir, 'objects'), false, studio && (async (digest, versionId, range) => {
      const { rows: [source] } = await db.query<{ login: string }>(`SELECT p.created_by AS login FROM asset_versions v
        JOIN assets a ON a.id=v.asset_id JOIN projects p ON p.id=a.project_id WHERE v.id=$1 AND v.sha256=$2
        AND p.location->'host'->>'kind'='ssh'`, [versionId, digest]);
      if (source) return withHostDirectoryTransport(ssh.transport(source.login), () => readHostVersion(db, digest, versionId, { range }));
    }) || undefined);
    const showcases = await seedShowcases(database, files);
    const projects = new Map(showcases.map(showcase => [showcase.project.id, showcase]));
    const publicSetup: Setup = { status: 'completed', step: 'start', runner: 'pi' };
    const modelConfig = readConfig({ ...studio?.modelEnv, GAMESPARKER_DATA_DIR: dataDir, GAMESPARKER_LOCAL_ONLY: 'true',
      GAMESPARKER_CODEX_IMAGE: 'false' }, { embeddedDatabase: true });
    const settings = new AgentSettings(modelConfig);
    const search = new SemanticSearch(db, files);
    const privateCache = 'private, no-store';
    if (studio) {
      installStudioSessions(app, { secret: studio.secret ?? await studioSecret(dataDir), origin: studio.origin });
      app.addHook('onRequest', (request, _reply, done) => {
        withHostDirectoryTransport((...args) => ssh.transport(identity(request))(...args), () => done());
      });
      studioSshRoutes(app, ssh, identity);
    }
    app.addHook('onRequest', async (request, reply) => {
      if (!studio && request.method !== 'GET' && request.method !== 'HEAD') {
        return reply.code(405).header('Allow', 'GET, HEAD').send({ error: '当前工作区仅供查看与试玩。' });
      }
    });
    app.addHook('onSend', async (request, reply, payload) => {
      if (checkpoint && request.studioSession && !['GET', 'HEAD', 'OPTIONS'].includes(request.method) && reply.statusCode < 300) {
        try { await checkpoint(); } catch (error) {
          app.log.error({ err: error }, 'Studio checkpoint failed');
          throw new AppError(503, '工程未确认保存到持久化存储，请稍后重试。');
        }
      }
      reply.header('X-Content-Type-Options', 'nosniff').header('Referrer-Policy', 'no-referrer');
      if (request.url.startsWith('/api/') && (request.studioSession || reply.statusCode >= 400)) {
        const noTransform = String(reply.getHeader('Cache-Control')).includes('no-transform');
        reply.header('Cache-Control', noTransform ? privateCache + ', no-transform' : privateCache);
      }
      if (!reply.hasHeader('Content-Security-Policy')) {
        reply.header('Content-Security-Policy', "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self' blob: data:; img-src 'self' blob: data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-src 'self' https: http:; object-src 'none'; base-uri 'none'; frame-ancestors " + frameAncestors);
      }
      return payload;
    });
    app.setErrorHandler((error, _request, reply) => {
      if (error instanceof AppError) return reply.code(error.statusCode).send({ error: error.message });
      if (error instanceof z.ZodError) return reply.code(400).send({ error: '请求参数无效。' });
      if ((error as { code?: string }).code === '23505') return reply.code(409).send({ error: '已有同名记录或相同操作。' });
      const status = (error as { statusCode?: number }).statusCode;
      if (status && status < 500) return reply.code(status).send({ error: status === 413 ? '上传内容超出大小限制。' : '请求格式暂不支持。' });
      app.log.error({ err: error });
      return reply.code(500).send({ error: '暂时无法读取模板工程。' });
    });
    app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: '找不到该资源。' }));

    function identity(request: FastifyRequest) {
      if (!request.studioSession) throw new AppError(401, '请从网页工作区主页打开工程。');
      return 'studio-' + request.studioSession;
    }
    const modelScope = studio && installStudioModelScope(app, studio.modelScopeOAuth, identity);
    const registry = new StudioSettings(modelConfig, studio?.blenderExecutable, modelScope?.provider);
    async function projectAccess(request: FastifyRequest) {
      const { projectId } = z.object({ projectId: identifier }).parse(request.params);
      const showcase = projects.get(projectId);
      if (showcase) return { project: showcase.project, showcase };
      if (!request.studioSession) throw new AppError(404, '找不到该项目。');
      return { project: await requireProject(db, projectId, identity(request), 'owner'), showcase: undefined };
    }
    async function currentVersion(request: FastifyRequest) {
      const { project, showcase } = await projectAccess(request);
      const ref = z.object({ assetId: identifier, versionId: identifier }).parse(request.params);
      if (!showcase) return (await loadVersion(db, project.id, ref)).version;
      const current = showcase.versions.get(ref.assetId);
      if (!current || current.id !== ref.versionId) throw new AppError(404, '找不到该素材版本。');
      return current;
    }
    function cacheFor(request: FastifyRequest) {
      return projects.has((request.params as { projectId: string }).projectId) ? publicCache : privateCache;
    }
    const studioGit = studio ? studioGitRoutes(app, db, files, dataDir, projectAccess, identity, transport, ssh) : undefined;
    const sharePhone = studio && studioPhonePreviews(app, identity);
    if (studio) studioTerminals(app, ssh, identity, projectAccess);
    const runModel = <T>(login: string, destination: string | undefined, work: () => T) =>
      transport.run(work, destination ? ssh.modelForward(login, destination) : undefined);
    const agents = sharePhone && studioGit ? installStudioAgents(app, db, files, modelConfig, settings, projectAccess, identity, {
      run: <T>(login: string, work: () => T, destination?: string) =>
        withHostDirectoryTransport(ssh.transport(login), () => runModel(login, destination, work)),
      settings: (login, location) => registry.forProject(login, location), skills: (login, location) => registry.skillsForProject(login, location),
      repository: studioGit.agent,
    }, sharePhone, frameAncestors) : undefined;
    if (modelScope) studioModelRoutes(app, registry, transport, ssh, identity, modelScope.status);
    let stopTags: Awaited<ReturnType<typeof startTagWorker>> | undefined;
    if (studio) app.addHook('onReady', async () => {
      stopTags = await startTagWorker(db, files, async (location, image, labels, signal, projectId) => {
        const { rows: [owner] } = await db.query<{ login: string }>('SELECT created_by AS login FROM projects WHERE id=$1', [projectId]);
        if (!owner) throw new AppError(404, '找不到该工程。');
        const model = (await registry.forProject(owner.login, location)).vision();
        if (!model) throw new AppError(503, '网页工作区尚未配置图像识别服务。');
        const destination = location?.host.kind === 'ssh' ? location.host.destination : undefined;
        return runModel(owner.login, destination, () => classify(model, image, labels.map((_, i) => i), i => labels[i], signal));
      }, () => app.log.warn('Studio tagging worker failed'));
    });
    const releaseDb = database.close;
    app.addHook('onClose', async () => {
      try { await Promise.all([agents?.close(), stopTags?.()]); }
      finally { try { await transport.close(); await releaseDb(); } finally { await removeScratch(); } }
    });
    const studioCapabilities = async (request: FastifyRequest, destination?: string) => {
      const login = identity(request);
      const profile = await registry.forVisitor(login, destination);
      const blender = await probeHostedBlender(profile);
      return { ...capabilities, studioSkills: true, ...await agents?.getCapabilities(login, profile, (request.query as { refresh?: string }).refresh === '1', destination),
        blender: { available: blender.available, detail: blender.detail },
        localImage: profile.image().url ? { available: true } : disabled,
        vision: profile.vision() ? { available: true } : disabled };
    };

    app.get('/api/health', async () => ({ status: 'ok' }));
    app.get('/api/bootstrap', async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const login = request.studioSession && identity(request);
      if (login) await seedStudioProjects(db, files, login);
      const items = login ? await studioWorkspaceProjectsFor(db, login) : showcases.map(item => item.project);
      const setup = login ? (await db.query<Setup>('SELECT status,step,runner FROM onboarding WHERE login=$1', [login])).rows[0]
        ?? { status: 'pending', step: 'welcome', runner: 'pi' } : publicSetup;
      return { competition: true, projects: items, setup, canCreate: Boolean(login), sshHosts: login ? await ssh.list(login) : undefined,
        executionHost: { name: '网页工作区', sshAliases: [] } };
    });
    app.put('/api/onboarding', async request => {
      const login = identity(request);
      const setup = z.strictObject({ runner: z.enum(['pi', 'pi-local']), status: z.enum(['pending', 'completed', 'skipped']),
        step: z.enum(['welcome', 'connect', 'start']) }).parse(request.body);
      await db.query(`INSERT INTO onboarding(login,status,step,runner) VALUES($1,$2,$3,$4)
        ON CONFLICT(login) DO UPDATE SET status=EXCLUDED.status,step=EXCLUDED.step,runner=EXCLUDED.runner`,
        [login, setup.status, setup.step, setup.runner]);
      return setup;
    });
    app.get('/api/capabilities', async request => request.studioSession ? studioCapabilities(request) : capabilities);
    app.get('/api/hosts/:hostId/capabilities', async request => {
      if (!request.studioSession) return capabilities;
      const { hostId } = request.params as { hostId: string };
      return studioCapabilities(request, await studioSettingsDestination(ssh, identity(request), hostId));
    });
    const projectPath = '/api/projects/:projectId';
    if (studio) studioLibraryRoutes(app, db, files, identity, agents?.activeRun, async (login, location) => Boolean((await registry.forProject(login, location)).vision()));
    studioMediaRoutes(app, db, files, projectAccess);
    app.post('/api/projects', async (request, reply) => {
      const login = identity(request);
      const { id, name, templateId, initializeGit, location } = z.strictObject({ id: identifier, name: z.string().trim().min(1).max(80),
        templateId: z.enum(studioTemplateIds).optional(), initializeGit: z.boolean().optional(), location: projectLocation.optional() }).parse(request.body);
      if (location?.host.kind === 'local') throw new AppError(400, '请选择网页工作区或已登记的 SSH 主机。');
      if (location?.host.kind === 'ssh') {
        if (!validProjectNamePart(name) || templateId && location.svnUrl) throw new AppError(400, '请使用有效的工程目录名称和版本管理设置。');
        const profile = await ssh.record(login, location.host.destination);
        const sshLocation = { ...location, host: { kind: 'ssh' as const, destination: profile.destination } };
        const record = templateId ? await createStudioProject(db, files, login, { id, name, templateId, location: sshLocation, initializeGit })
          : await createProject(db, login, name, { id, location: sshLocation, initializeGit });
        return reply.code(201).send(record);
      }
      const record = templateId ? await createStudioProject(db, files, login, { id, name, templateId })
        : await createProject(db, login, name, { id });
      if (initializeGit) await studioGit?.initialize(record.id, login, record.createdAt);
      return reply.code(201).send(record);
    });
    if (studio) app.put(projectPath + '/directory/ssh', { bodyLimit: 8 * 1024 }, async request => {
      const login = identity(request);
      const { project, showcase } = await projectAccess(request);
      const { name, ...requested } = projectLocation.safeExtend({ name: projectSettingsUpdate.shape.name }).parse(request.body);
      if (showcase || project.tutorial || requested.host.kind !== 'ssh' || !requested.svnUrl) throw new AppError(400, '请选择 SSH 主机和 SVN 工作副本。');
      const { destination } = await ssh.record(login, requested.host.destination);
      const target = { ...requested, host: { kind: 'ssh' as const, destination } };
      return transaction(db, async tx => {
        const { rows: [current] } = await tx.query<{ location: typeof project.location }>('SELECT location FROM projects WHERE id=$1 AND created_by=$2 FOR UPDATE', [project.id, login]);
        if (!current) throw new AppError(404, '找不到该项目。');
        if (current.location) {
          if (current.location.host.kind === 'ssh' && current.location.host.destination === destination && current.location.directory === target.directory && current.location.svnUrl === target.svnUrl) {
            return requireProject(tx, project.id, login, 'owner');
          }
          throw new AppError(409, '工程已绑定目录，请从工程设置修改 SVN 地址。');
        }
        const { rows } = await tx.query<{ relative: string; sha256: string; bytes: number }>(`SELECT v.sha256,f.bytes::float8 AS bytes,
          concat_ws('/',nullif(a.folder,''),v.filename) AS relative FROM assets a JOIN asset_versions v ON v.id=a.latest_id JOIN file_objects f USING(sha256)
          WHERE a.project_id=$1 AND a.deleted_at IS NULL AND NOT a.host_missing ORDER BY relative LIMIT 2001`, [project.id]);
        if (rows.length > 2000 || rows.some(row => row.bytes > maxImageBytes) || rows.reduce((total, row) => total + row.bytes, 0) > 85 * 1024 ** 2) {
          throw new AppError(413, '当前素材超出远程绑定容量，请先分批导入 SVN 工作副本。');
        }
        if (new Set(rows.map(row => row.relative)).size !== rows.length) throw new AppError(409, '工程中有同名素材，请先调整文件名。');
        const prepared = await hostDirectoryOperation<{ directory: string; svnUrl: string }>(target, 'prepare', { svnUrl: target.svnUrl });
        const binding = { ...target, ...prepared };
        if (rows.length) {
          const entries = [];
          for (const { relative, sha256 } of rows) entries.push({ relative, sha256, bytes: (await files.read(sha256)).toString('base64') });
          await hostDirectoryOperation(binding, 'createFiles', { files: entries });
        }
        await tx.query('UPDATE projects SET location=$2, name=COALESCE($3::text,name) WHERE id=$1', [project.id, binding, name ?? null]);
        return requireProject(tx, project.id, login, 'owner');
      });
    });
    app.get(projectPath + '/connection', async request => {
      const { project } = await projectAccess(request);
      if (project.location?.host.kind === 'ssh') {
        try { await probeHostDirectory(project.location); return { source: 'ssh', state: 'connected' }; }
        catch (cause) {
          return { source: 'ssh', state: 'reconnecting', detail: cause instanceof AppError ? cause.message : 'SSH 主机暂时无法连接。' };
        }
      }
      return { source: 'service', state: 'connected' };
    });
    app.get(projectPath + '/gallery', async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const { project, showcase } = await projectAccess(request);
      if (showcase) return showcase.gallery;
      if (project.location?.host.kind === 'ssh') await refreshHostCatalog(db, project.id);
      return transaction(db, tx => gallery(tx, project.id));
    });
    app.get(projectPath + '/preview', async (request, reply) => {
      const { project, showcase } = await projectAccess(request);
      const stored = showcase ? undefined : (await db.query<{ icon: Buffer | null; template_id: StudioTemplateId | null }>(
        'SELECT p.icon, s.template_id FROM projects p LEFT JOIN studio_projects s ON s.project_id=p.id WHERE p.id=$1', [project.id])).rows[0];
      const cover = showcase?.cover ?? stored?.icon;
      if (!cover) return reply.code(204).send();
      const { rail } = request.query as { rail?: string };
      const templateId = showcase?.project.templateId ?? stored?.template_id;
      const image = rail === '1' && templateId && (showcase || cover.equals(await studioTemplateCover(templateId)))
        ? await studioTemplateCover(templateId, true)
        : cover;
      return reply.type('image/webp').header('Cache-Control', cacheFor(request)).send(image);
    });
    if (!agents) app.get(projectPath + '/conversations', async request => {
      await projectAccess(request);
      return [];
    });
    app.get(projectPath + '/capabilities', async request => {
      const { project, showcase } = await projectAccess(request);
      return showcase ? capabilities : studioCapabilities(request, project.location?.host.kind === 'ssh' ? project.location.host.destination : undefined);
    });
    app.post(projectPath + '/semantic-search', { bodyLimit: maxSearchImageBytes * 2 }, async request => {
      const { project, showcase } = await projectAccess(request);
      if (showcase) throw new AppError(403, '请在自己的工程里搜索素材。');
      const login = identity(request);
      const destination = project.location?.host.kind === 'ssh' ? project.location.host.destination : undefined;
      const profile = await registry.forProject(login, project.location);
      const model = profile.semantic();
      if (!model) throw new AppError(503, '网页工作区尚未配置语义搜索模型。');
      const input = z.object({ text: z.string().trim().min(1).max(1500).optional(),
        image: z.string().min(1).max(Math.ceil(maxSearchImageBytes / 3) * 4).optional(), folder: folderPath.optional(),
        kind: z.enum(['all', 'image', 'video', 'audio', 'model', 'markdown', 'html', 'whiteboard']).default('all'),
        assetIds: z.array(identifier).optional(), retryFailed: z.boolean().optional(),
      }).refine(value => value.text || value.image, '请输入搜索描述或添加图片。').parse(request.body);
      const image = input.image ? Buffer.from(input.image, 'base64') : undefined;
      if (image && image.length > maxSearchImageBytes) throw new AppError(413, '搜索图片上限为 4 MiB。');
      const assets = (await transaction(db, tx => gallery(tx, project.id))).assets;
      const ids = input.assetIds && new Set(input.assetIds);
      const candidates = assets.filter(item => (!ids || ids.has(item.id)) && (!input.folder || item.folder === input.folder || item.folder.startsWith(input.folder + '/')));
      const embeddingScope = destination ? sha256(Buffer.from(login + '\0' + destination)) : undefined;
      return runModel(login, destination, () =>
        search.search(localEmbeddings(model, profile.model('pi-local'), embeddingScope), candidates, { ...input, image }));
    });

    const jobsPath = projectPath + '/agent-settings/board-jobs';
    async function generation(request: FastifyRequest, suffix = '') {
      const { project, showcase } = await projectAccess(request);
      if (showcase) throw new AppError(403, '请在自己的工程里生成素材。');
      const login = identity(request);
      const destination = project.location?.host.kind === 'ssh' ? project.location.host.destination : undefined;
      const profile = await registry.forProject(login, project.location);
      return runModel(login, destination, () =>
        boardJobs({ ...modelConfig, imageLocalUrl: profile.image().url }, profile, request.method, '/board-jobs' + suffix, request.body, project.id));
    }
    app.post(jobsPath, { bodyLimit: boardGenerationBodyLimit }, request => generation(request));
    app.route({ method: ['GET', 'DELETE'], url: jobsPath + '/*', handler: request => generation(request, '/' + (request.params as { '*': string })['*']) });

    const assetPath = projectPath + '/assets/:assetId/versions';
    const versionPath = assetPath + '/:versionId';
    app.get(assetPath, async request => {
      const { project, showcase } = await projectAccess(request);
      const { assetId } = z.object({ assetId: identifier }).parse(request.params);
      if (!showcase) return versionsFor(db, project.id, assetId);
      const version = showcase.versions.get(assetId);
      if (!version) throw new AppError(404, '找不到该素材。');
      return [version];
    });
    app.get(versionPath + '/comments', async request => {
      const version = await currentVersion(request);
      return commentsFor(db, version.id);
    });
    app.get(versionPath + '/visual-notes', async request => {
      const version = await currentVersion(request);
      return (await commentsFor(db, version.id)).flatMap(comment => comment.visual ? [comment.visual] : []);
    });
    app.get(versionPath + '/file', async (request, reply) => sendVersionFile(request, reply, files, await currentVersion(request), cacheFor(request)));
    app.get(versionPath + '/thumbnail', async (request, reply) => {
      const version = await currentVersion(request);
      if (mediaKind(version.mime) === 'video') {
        const poster = await videoPoster(version.sha256, version.mime, render => files.withVersionPath(version.sha256, version.id, render), () => !reply.raw.destroyed);
        return reply.type('image/jpeg').header('Cache-Control', cacheFor(request)).send(poster);
      }
      if (mediaKind(version.mime) === 'model') {
        const model = await readStudioModelThumbnail(db, version.id);
        if (!model) throw new AppError(404, '此素材没有预览图。');
        return reply.type('image/png').header('Cache-Control', cacheFor(request)).send(model);
      }
      if (!needsRasterThumbnail(version.mime, version.width, version.height)) throw new AppError(404, '此素材没有预览图。');
      const thumbnail = await files.withVersionPath(version.sha256, version.id, path =>
        rasterThumbnail(version.sha256, () => path, version.mime, () => !reply.raw.destroyed));
      return reply.type(thumbnail.mime).header('Cache-Control', cacheFor(request)).send(thumbnail.bytes);
    });
    app.get('/api/studio/local-html-preview', (_request, reply) => studioLocalPreview(reply, frameAncestors));
    if (sharePhone) app.post('/api/studio/local-html-preview/phone-link', { bodyLimit: maxImageBytes }, async (request, reply) => {
      identity(request);
      if (typeof request.body !== 'string' || !request.body.trim()) throw new AppError(400, '请选择非空的 HTML 文件。');
      reply.header('Cache-Control', privateCache);
      return sharePhone(request, Buffer.from(request.body));
    });
    app.get(versionPath + '/html-preview', async (request, reply) => {
      const version = await currentVersion(request);
      if (version.mime !== 'text/html') throw new AppError(415, '浏览器页仅支持 HTML 资源。');
      const { embed, agent } = z.object({ embed: z.literal('1').optional(), agent: z.literal('1').optional() }).parse(request.query);
      const bytes = await files.read(version.sha256, version.id);
      return agent && request.studioSession ? studioGamePreview(reply, bytes, frameAncestors) : sendHtmlPreview(reply, bytes, embed === '1', frameAncestors);
    });
    if (sharePhone) app.post(versionPath + '/html-preview/phone-link', async request => {
      identity(request);
      const { project, showcase } = await projectAccess(request);
      if (showcase) throw new AppError(404, '找不到该素材版本。');
      const ref = z.object({ assetId: identifier, versionId: identifier }).parse(request.params);
      const { version } = await loadVersion(db, project.id, ref);
      if (version.mime !== 'text/html') throw new AppError(415, '浏览器页仅支持 HTML 资源。');
      return sharePhone(request, async () => {
        const current = (await loadVersion(db, project.id, ref)).version;
        return files.read(current.sha256, current.id);
      });
    });
    app.get(versionPath + '/channels/:channel', async (request, reply) => {
      const version = await currentVersion(request);
      if (mediaKind(version.mime) !== 'image') throw new AppError(415, '此素材没有图像通道。');
      const { channel } = z.object({ channel: z.enum(['R', 'G', 'B', 'A']) }).parse(request.params);
      const png = await sharp(await studioRasterInput(files, version)).toColourspace('srgb').ensureAlpha()
        .extractChannel(({ R: 0, G: 1, B: 2, A: 3 } as const)[channel]).png().toBuffer();
      return reply.type('image/png').header('Cache-Control', cacheFor(request)).send(png);
    });
    app.get(versionPath + '/palette', async (request, reply) => {
      const version = await currentVersion(request);
      if (mediaKind(version.mime) !== 'image') return [];
      const { data } = await sharp(await studioRasterInput(files, version)).resize(64, 64, { fit: 'inside', withoutEnlargement: true })
        .toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const cells = new Map<number, { n: number; sums: number[] }>();
      for (let index = 0; index < data.length; index += 4) {
        if (data[index + 3] < 96) continue;
        const rgb = [data[index], data[index + 1], data[index + 2]];
        const key = ((rgb[0] >> 5) << 6) | ((rgb[1] >> 5) << 3) | (rgb[2] >> 5);
        const cell = cells.get(key) ?? { n: 0, sums: [0, 0, 0] };
        cell.n++; rgb.forEach((value, channel) => { cell.sums[channel] += value; }); cells.set(key, cell);
      }
      reply.header('Cache-Control', cacheFor(request));
      return [...cells.values()].sort((a, b) => b.n - a.n).slice(0, 5)
        .map(cell => '#' + cell.sums.map(sum => Math.round(sum / cell.n).toString(16).padStart(2, '0')).join(''));
    });
    if (options.dist !== false) {
      const dist = options.dist ?? fileURLToPath(new URL('../dist/', import.meta.url));
      await app.register(staticFiles, {
        root: dist,
        dotfiles: 'ignore',
        preCompressed: true,
        allowedPath: (pathname) => !/\.(?:br|gz|deflate)$/.test(pathname),
        setHeaders: (reply, path) => {
          const asset = relative(dist, path).split(sep).join('/');
          if (/^assets\/[^/]+-[\w-]{8}\.[\w]+(?:\.(?:br|gz))?$/.test(asset)) {
            reply.header('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      });
    }
    return app;
  } catch (error) {
    try { await network?.close(); await database?.close(); } finally { await removeScratch(); }
    throw error;
  }
}

if (import.meta.main) {
  const dockerDataDir = process.env.GAMESPARKER_STUDIO_DOCKER_DATA_DIR;
  let dataDir = process.env.GAMESPARKER_STUDIO_DATA_DIR;
  let blenderExecutable = process.env.GAMESPARKER_STUDIO_BLENDER_EXECUTABLE?.trim();
  if (dockerDataDir) {
    const workspace = '/mnt/workspace';
    if (!dataDir) {
      const mount = await stat(workspace).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      dataDir = mount?.isDirectory() ? join(workspace, 'gamesparker-studio') : dockerDataDir;
    }
    if (blenderExecutable === undefined) {
      const bundled = '/usr/bin/blender';
      blenderExecutable = await access(bundled, constants.X_OK).then(() => bundled, () => undefined);
    }
  }
  const modelEnv: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (/^GAMESPARKER_STUDIO_(?:PI_LOCAL_|IMAGE_LOCAL_URL$|VISION_|EMBEDDING_|AUDIO_EMBEDDING_URL$)/.test(name)) {
      modelEnv[name.replace('GAMESPARKER_STUDIO_', 'GAMESPARKER_')] = value;
    }
  }
  const secret = process.env.GAMESPARKER_STUDIO_SESSION_SECRET;
  const studioHost = process.env.STUDIO_HOST?.trim();
  const origin = process.env.GAMESPARKER_STUDIO_ORIGIN || (studioHost ? 'https://' + studioHost : undefined);
  const app = await createCompetitionApp({ logger: true, studio: {
    dataDir, checkpointDir: process.env.GAMESPARKER_STUDIO_CHECKPOINT_DIR, origin,
    secret: secret && Buffer.from(secret) || undefined, modelEnv,
    trustedEndpoints: process.env.GAMESPARKER_STUDIO_TRUSTED_ENDPOINTS?.split(',').map(value => value.trim()).filter(Boolean),
    blenderExecutable, modelScopeOAuth: readModelScopeOAuth(origin, process.env),
  } });
  const port = z.coerce.number().int().min(1).max(65535).parse(process.env.PORT ?? '7860');
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => void app.close());
  try { await app.listen({ host: process.env.GAMESPARKER_STUDIO_BIND || '0.0.0.0', port }); }
  catch (error) { await app.close(); throw error; }
}
