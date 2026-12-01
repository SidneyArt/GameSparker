import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { AgentRun, Capabilities, Project } from '../shared/contracts.ts';
import { blenderFileFormats, conversationTitleLimit, maxAgentAttachmentAnnotationChars, maxAgentAttachmentBytes, maxAgentReferences,
  maxConversationQuoteChars, maxConversationQuotes, reasoningLevels } from '../shared/contracts.ts';
import { asepriteMime, imageMimes, maxMarkdownBytes, maxMarkdownQuoteChars, mediaKind } from '../shared/media.ts';
import { AgentWorker, createConversation, editLatestRun, enqueueRun, forkConversation, getRun, listConversations,
  listRuns, updateConversation } from './agent.ts';
import type { AgentOwnerRuntime } from './agent.ts';
import { agentAttachmentsSchema, readRunAttachment } from './agent-attachments.ts';
import { describeBuiltinModels } from './agent-host.ts';
import { agentInputResponse } from './agent-input.ts';
import { browserReply } from './agent-browser.ts';
import { selectOutput } from './agent-outputs.ts';
import type { AgentSettings } from './agent-settings.ts';
import { asepriteImage } from './aseprite.ts';
import { AppError, type Config } from './config.ts';
import { sha256, type FileObjects } from './files.ts';
import { sendHtmlPreview } from './html-preview.ts';
import { studioGamePreview } from './studio-game-preview.ts';
import type { studioPhonePreviews } from './studio-phone-preview.ts';
import { studioSkillId } from './studio-skills.ts';
import { imageTaskSchema, maxImageAttempts } from './image-task.ts';
import { folderPath, identifier, regionSchema } from './library.ts';
import { readByteRange } from './media.ts';
import { candidateKind, candidateNotes, createVisualNote, noteBodyLimit } from './visual-annotations.ts';

const projectPath = '/api/projects/:projectId';
const conversationsPath = projectPath + '/conversations';
const conversationPath = conversationsPath + '/:conversationId';
const turnPath = conversationPath + '/runs';
const runPath = projectPath + '/runs/:runId';
const privateCache = 'private, no-store';
const trustedPi = z.enum(['pi', 'pi-local']);
const text = (max: number) => z.string().trim().min(1).max(max);
const uuid = identifier.transform(value => value.toLowerCase());
const reference = z.object({ assetId: uuid, versionId: uuid });
const outputQuery = z.object({ output: uuid.optional() });
const gameQuery = outputQuery.extend({ revision: z.string().regex(/^[a-f0-9]{64}$/).optional() });
const filesDestination = z.object({ folder: folderPath, filename: text(230).optional(), base: reference.optional() });
const selection = z.object({
  runner: trustedPi, builtinModel: text(160).nullish(), builtinLevel: z.enum(reasoningLevels).nullish(),
  planMode: z.boolean().optional(), permissionMode: z.literal('default').optional(),
});
const attachmentBodyLimit = Math.ceil(maxAgentAttachmentBytes / 3) * 4 + maxAgentReferences * maxAgentAttachmentAnnotationChars * 6 + 512 * 1024;
const markdownLine = z.number().int().min(1).max(maxMarkdownBytes + 1);
const markdownSelection = reference.extend({
  text: z.string().max(maxMarkdownQuoteChars).refine(value => Boolean(value.trim()) && !value.includes('\u0000')),
  startLine: markdownLine, endLine: markdownLine, truncated: z.literal(true).optional(),
}).refine(value => value.endLine >= value.startLine);
const conversationQuotes = z.array(z.object({
  runId: uuid, role: z.enum(['user', 'assistant']), text: text(maxConversationQuoteChars).refine(value => !value.includes('\u0000')),
})).max(maxConversationQuotes).refine(quotes => quotes.reduce((total, quote) => total + quote.text.length, 0) <= maxConversationQuoteChars);
const turn = z.strictObject({
  id: uuid, prompt: text(8000), queue: z.boolean().optional(), browserKey: uuid.optional(),
  skillId: studioSkillId.optional(), plugin: z.literal('blender').optional(),
  references: z.array(reference).max(maxAgentReferences)
    .refine(items => new Set(items.map(item => item.versionId)).size === items.length),
  attachments: agentAttachmentsSchema.optional(), markdownSelection: markdownSelection.optional(),
  conversationQuotes: conversationQuotes.optional(), imageTask: imageTaskSchema.optional(),
  candidateReference: z.object({ runId: uuid, outputId: uuid.optional(),
    annotations: z.array(z.object({ text: text(1000), region: regionSchema })).min(1).max(12) }).optional(),
});

function param(request: FastifyRequest, key: string) {
  return uuid.parse((request.params as Record<string, string>)[key]);
}

const active = (run: AgentRun) => run.status === 'queued' || run.status === 'running';

type Access = (request: FastifyRequest) => Promise<{ project: Project; showcase?: unknown }>;

export function installStudioAgents(app: FastifyInstance, db: Pool, files: FileObjects, config: Config,
  defaultSettings: AgentSettings, access: Access, identity: (request: FastifyRequest) => string, ownerRuntime: Required<AgentOwnerRuntime>,
  sharePhone: ReturnType<typeof studioPhonePreviews>, frameAncestors?: string) {
  if (!config.localOnly || config.codexChat || config.codexImage || config.desktopAgent || config.desktopWorkspaceToken || config.trial) {
    throw new Error('Studio Agent requires an isolated Pi configuration.');
  }
  const report = (error: unknown) => app.log.error({ statusCode: error instanceof AppError ? error.statusCode : undefined }, 'Studio Agent failed');
  const worker = new AgentWorker(db, files, config, defaultSettings, report, ownerRuntime);
  const streamShutdown = new AbortController();
  const visitorStreams = new Map<string, number>();
  let openStreams = 0;
  app.addHook('onReady', async () => { await defaultSettings.load(); await worker.start(); });
  app.addHook('preClose', async () => { streamShutdown.abort(); });

  const capabilityCache = new WeakMap<AgentSettings, { revision: string; value: Promise<Pick<Capabilities, 'pi' | 'pi-local' | 'builtinModels'>>; until: number }>();
  async function getCapabilities(login: string, settings: AgentSettings, refresh = false, destination?: string) {
    const revision = settings.builtinRuntimeRevision();
    const cached = capabilityCache.get(settings);
    if (!refresh && cached?.revision === revision && cached.until > Date.now()) return cached.value;
    const value = ownerRuntime.run(login, () => describeBuiltinModels(settings), destination).then(info => {
      const builtinModels = info.builtinModels.map(({ revision: _revision, ...item }) => item);
      function status(runner: 'pi' | 'pi-local') {
        const model = info[runner];
        const available = settings.providerEnabled(runner) && (runner === 'pi' ? builtinModels.some(item => item.available) : Boolean(model?.available));
        return { available, detail: available ? '模型可用' : '网页工作区的语言模型未就绪。', model: model?.model, defaultBuiltinModel: model?.id };
      }
      return { builtinModels, pi: status('pi'), 'pi-local': status('pi-local') };
    });
    capabilityCache.set(settings, { revision, value, until: Date.now() + 15_000 });
    return value;
  }

  async function scope(request: FastifyRequest) {
    const { project, showcase } = await access(request);
    if (showcase || project.location?.host.kind === 'local') throw new AppError(403, '请在自己的网页工作区工程里使用 Agent。');
    return { project, projectId: project.id, login: identity(request) };
  }

  // This hosted database has one owner process. Serialize admission so overlapping requests cannot oversubscribe it.
  let admission = Promise.resolve<unknown>(undefined);
  function admit(projectId: string, login: string, conversationId: string, runId: string, work: () => Promise<AgentRun>) {
    const result = admission.then(async () => {
      const { rows: [limit] } = await db.query<{ pending: number; personal: number; totalRecent: number; recent: number; replay: boolean }>(`
        SELECT (count(DISTINCT r.conversation_id) FILTER (WHERE r.state IN ('queued','running') AND r.conversation_id<>$4))::int AS pending,
          (count(DISTINCT r.conversation_id) FILTER (WHERE c.login=$1 AND r.state IN ('queued','running') AND r.conversation_id<>$4))::int AS personal,
          (count(*) FILTER (WHERE c.login=$1 AND (r.state IN ('queued','running') OR r.created_at > now() - interval '1 hour')))::int AS recent,
          (count(*) FILTER (WHERE r.state IN ('queued','running') OR r.created_at > now() - interval '1 hour'))::int AS "totalRecent",
          coalesce(bool_or(r.id=$2 AND c.login=$1 AND c.project_id=$3), false) AS replay
        FROM agent_runs r JOIN conversations c ON c.id=r.conversation_id
        WHERE r.state IN ('queued','running') OR r.created_at > now() - interval '1 hour' OR r.id=$2`,
      [login, runId, projectId, conversationId]);
      if (!limit.replay && (limit.personal >= 2 || limit.pending >= 6 || limit.recent >= 24 || limit.totalRecent >= 120)) {
        throw new AppError(429, '当前 Agent 任务较多，请稍候再发送。');
      }
      return work();
    });
    admission = result.catch(() => {});
    return result;
  }

  app.get(conversationsPath, async request => {
    const { project, showcase } = await access(request);
    return showcase ? [] : listConversations(db, project.id, identity(request), worker);
  });
  app.get(projectPath + '/agent-skills', async request => {
    const { login, project } = await scope(request);
    const skills = await ownerRuntime.skills(login, project.location).manage('GET', undefined);
    return skills.flatMap(({ id, name, command, description, enabled }) => enabled ? [{ id, name, command, description }] : []);
  });
  app.post(conversationsPath, async request => {
    const { projectId, login } = await scope(request);
    const input = selection.parse(request.body);
    return createConversation(db, projectId, login, input.runner, undefined, undefined,
      input.builtinModel, input.builtinLevel, undefined, undefined, 'default', input.planMode);
  });
  // ModelScope's gateway rejects PATCH before it reaches the Studio.
  app.route({ method: ['PATCH', 'POST'], url: conversationPath, bodyLimit: 64 * 1024, handler: async request => {
    const { projectId, login } = await scope(request);
    const patch = selection.partial().extend({ draft: z.string().max(8000).optional(), archived: z.boolean().optional(),
      title: text(conversationTitleLimit).refine(value => !/[\u0000-\u001f\u007f]/.test(value)).optional() }).parse(request.body);
    return updateConversation(db, projectId, login, param(request, 'conversationId'), { ...patch,
      builtinModel: patch.builtinModel, builtinLevel: patch.builtinLevel });
  } });
  app.post(conversationPath + '/fork', async (request, reply) => {
    const { projectId, login } = await scope(request);
    const { id, runId } = z.strictObject({ id: uuid, runId: uuid }).parse(request.body);
    return reply.code(201).send(await forkConversation(db, projectId, login, param(request, 'conversationId'), runId, id));
  });
  app.get(turnPath, async request => {
    const { projectId, login } = await scope(request);
    return listRuns(db, projectId, login, param(request, 'conversationId'));
  });
  app.post(turnPath, { bodyLimit: attachmentBodyLimit }, async (request, reply) => {
    const { project, projectId, login } = await scope(request);
    const input = turn.parse(request.body);
    const conversationId = param(request, 'conversationId');
    if (input.imageTask?.backend === 'codex') throw new AppError(400, '请选择网页工作区提供的图像模型。');
    const settings = await ownerRuntime.settings(login, project.location);
    const runConfig = { ...config, imageLocalUrl: settings.image().url || undefined };
    return reply.code(202).send(await admit(projectId, login, conversationId, input.id, () => worker.browsers.withRun(input.id,
      { projectId, login, conversationId }, input.imageTask ? undefined : input.browserKey, () =>
        enqueueRun(db, projectId, login, conversationId, input.id, input.prompt, input.references, input.imageTask, runConfig, settings,
          input.candidateReference, input.markdownSelection, input.attachments, input.conversationQuotes,
          undefined, input.plugin, input.skillId, input.queue, undefined, ownerRuntime.skills(login, project.location)))));
  });
  app.post(turnPath + '/:runId/edit', { bodyLimit: 64 * 1024 }, async (request, reply) => {
    const { project, projectId, login } = await scope(request);
    const { id, prompt, browserKey, plugin, skillId } = z.strictObject({ id: uuid, prompt: text(8000), browserKey: uuid.optional(),
      plugin: z.literal('blender').nullish(), skillId: studioSkillId.nullish() }).parse(request.body);
    const conversationId = param(request, 'conversationId');
    const settings = await ownerRuntime.settings(login, project.location);
    return reply.code(202).send(await admit(projectId, login, conversationId, id, () => worker.browsers.withRun(id, { projectId, login, conversationId }, browserKey, () =>
      editLatestRun(db, projectId, login, conversationId, param(request, 'runId'), id, prompt, { ...config, imageLocalUrl: settings.image().url || undefined }, settings,
        undefined, plugin, skillId, ownerRuntime.skills(login, project.location)))));
  });

  async function selectedRun(request: FastifyRequest) {
    const { project, projectId, login } = await scope(request);
    const run = await getRun(db, projectId, login, param(request, 'runId'));
    return { project, projectId, login, run };
  }

  async function browserChannel(request: FastifyRequest) {
    const { projectId, login, run } = await selectedRun(request);
    return worker.browsers.forClient(run.id, projectId, login, uuid.parse(request.headers['x-gamesparker-browser']));
  }

  app.get(runPath + '/browser', async (request, reply) => {
    const channel = await browserChannel(request);
    if (!channel) return { done: true };
    const cancel = new AbortController();
    reply.raw.once('close', () => cancel.abort());
    return channel.next(AbortSignal.any([cancel.signal, streamShutdown.signal]));
  });
  app.post(runPath + '/browser/:commandId', { bodyLimit: 768 * 1024 }, async (request, reply) => {
    const channel = await browserChannel(request);
    if (!channel) throw new AppError(404, '此轮试玩已结束。');
    channel.reply(param(request, 'commandId'), browserReply.parse(request.body));
    return reply.code(204).send();
  });

  function liveRun(run: AgentRun) {
    const output = active(run) && worker.output(run.id);
    return output ? { ...run, ...output, status: 'running' as const, inputRequests: worker.pendingInputs(run.id), steerReady: worker.canSteer(run.id) } : run;
  }

  app.get(runPath, async request => liveRun((await selectedRun(request)).run));
  app.get(runPath + '/events', async (request, reply) => {
    const { projectId, login, run } = await selectedRun(request);
    const count = visitorStreams.get(login) ?? 0;
    if (count >= 8 || openStreams >= 48) throw new AppError(429, '当前 Agent 连接较多，请稍候再试。');
    visitorStreams.set(login, count + 1);
    openStreams++;
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, streamShutdown.signal]);
    function release() {
      if (abort.signal.aborted) return;
      abort.abort();
      openStreams--;
      const remaining = visitorStreams.get(login)! - 1;
      if (remaining) visitorStreams.set(login, remaining);
      else visitorStreams.delete(login);
    }
    reply.raw.once('close', release);
    async function* updates() {
      let current = run, previous = '', lastWrite = 0;
      try {
        while (!signal.aborted) {
          const snapshot = JSON.stringify(liveRun(current));
          if (snapshot !== previous) {
            yield `data: ${snapshot}\n\n`;
            previous = snapshot;
            lastWrite = Date.now();
          } else if (Date.now() - lastWrite >= 15_000) {
            yield ': keepalive\n\n';
            lastWrite = Date.now();
          }
          if (!active(current)) return;
          await delay(420, undefined, { signal });
          current = await getRun(db, projectId, login, run.id);
        }
      } catch (error) {
        if (!signal.aborted && !(error instanceof AppError && error.statusCode === 404)) report(error);
      } finally { release(); }
    }
    return reply.type('text/event-stream; charset=utf-8').header('Cache-Control', privateCache + ', no-transform')
      .header('X-Accel-Buffering', 'no').send(Readable.from(updates()));
  });
  app.post(runPath + '/cancel', async request => {
    const { projectId, login, run } = await selectedRun(request);
    await worker.cancel(run.id);
    return getRun(db, projectId, login, run.id);
  });
  app.patch(runPath + '/queue', { bodyLimit: 64 * 1024 }, async request => {
    const { projectId, login, run } = await selectedRun(request);
    const { prompt } = z.strictObject({ prompt: text(8000) }).parse(request.body);
    return worker.changeQueuedRun({ projectId, login }, run.id, prompt);
  });
  app.delete(runPath + '/queue', async (request, reply) => {
    const { projectId, login, run } = await selectedRun(request);
    await worker.changeQueuedRun({ projectId, login }, run.id);
    return reply.code(204).send();
  });
  app.post(runPath + '/steer', { bodyLimit: 64 * 1024 }, async request => {
    const { projectId, login, run } = await selectedRun(request);
    const input = z.union([z.strictObject({ id: uuid, prompt: text(8000) }), z.strictObject({ queuedRunId: uuid })]).parse(request.body);
    return worker.steer({ projectId, login }, run.id, input);
  });
  app.post(runPath + '/input-requests/:requestId', { bodyLimit: 256 * 1024 }, async request => {
    const { run } = await selectedRun(request);
    const { answers } = agentInputResponse.parse(request.body);
    worker.respondToInput(run.id, param(request, 'requestId'), answers);
    return { resolved: true };
  });

  app.get(runPath + '/attachments/:attachmentId', async (request, reply) => {
    const { run } = await selectedRun(request);
    const id = param(request, 'attachmentId');
    const ref = run.references.find(item => item.external && item.versionId === id);
    if (!ref) throw new AppError(404, '找不到本轮附件。');
    if (!imageMimes.includes(ref.version.mime)) reply.header('Content-Disposition', 'attachment');
    return reply.type(ref.version.mime).send(await readRunAttachment(db, run.id, ref));
  });
  app.get(runPath + '/candidate', async (request, reply) => {
    const { run } = await selectedRun(request);
    const { output } = outputQuery.parse(request.query);
    return reply.type('image/png').send(await worker.readCandidate(run, output));
  });
  app.get(runPath + '/blender-model/:format', async (request, reply) => {
    const { run } = await selectedRun(request);
    const { format } = z.object({ format: z.enum(blenderFileFormats) }).parse(request.params);
    const { output } = outputQuery.parse(request.query);
    const mime = { glb: 'model/gltf-binary', fbx: 'model/fbx', blend: 'application/x-blender' }[format];
    return reply.type(mime).header('Cache-Control', privateCache).send(await worker.readBlender(run, format, output));
  });
  app.post(runPath + '/blender-model/prepare-fbx', async request => {
    const { run, project, login } = await selectedRun(request);
    z.strictObject({}).parse(request.body);
    const { output } = outputQuery.parse(request.query);
    return { fbx: await worker.prepareBlenderFbx(run, project, undefined, output, await ownerRuntime.settings(login, project.location)) };
  });
  app.post(runPath + '/blender-model/save', async request => {
    const { run, project, login } = await selectedRun(request);
    const { folder, basename, format, overwrite } = z.strictObject({ folder: folderPath, basename: text(230).optional(),
      format: z.enum(blenderFileFormats).optional(),
      overwrite: reference.extend({ filename: text(230), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).optional(),
    }).parse(request.body);
    const { output } = outputQuery.parse(request.query);
    return worker.saveBlender(run, project, login, folder, basename, false, format, overwrite, output);
  });
  app.get(runPath + '/original', async (request, reply) => {
    const { run } = await selectedRun(request);
    const { output, attempt } = outputQuery.extend({ attempt: z.coerce.number().int().min(1).max(maxImageAttempts).optional() }).parse(request.query);
    const { bytes, mime } = await worker.readOriginal(run, attempt, output);
    return reply.type(mime).send(bytes);
  });
  app.get(runPath + '/html-game', async (request, reply) => {
    const { run } = await selectedRun(request);
    const { output, revision, embed, agent } = gameQuery.extend({
      embed: z.literal('1').optional(), agent: z.literal('1').optional() }).parse(request.query);
    const bytes = await worker.readGame(run, revision, output);
    return agent ? studioGamePreview(reply, bytes, frameAncestors ?? "'self'") : sendHtmlPreview(reply, bytes, embed === '1', frameAncestors);
  });
  app.post(runPath + '/html-game/phone-link', async request => {
    const { projectId, login, run } = await selectedRun(request);
    const { output, revision } = gameQuery.parse(request.query);
    const bytes = await worker.readGame(run, revision, output);
    const digest = revision ?? sha256(bytes);
    const outputId = output ?? worker.gameOutputId(run);
    return sharePhone(request, async () => worker.readGame(await getRun(db, projectId, login, run.id), digest, outputId));
  });
  app.post(runPath + '/html-game/save', async request => {
    const { projectId, login, run } = await selectedRun(request);
    const { output } = outputQuery.parse(request.query);
    const { folder, base, filename } = filesDestination.parse(request.body);
    return worker.saveGame(run, projectId, login, folder, base, output, filename);
  });
  app.post(runPath + '/save', async request => {
    const { projectId, login, run } = await selectedRun(request);
    const { output } = outputQuery.parse(request.query);
    const { folder, base, filename } = filesDestination.extend({ filename: text(230) }).parse(request.body);
    return worker.saveCandidate(run, projectId, login, folder, filename, base, output);
  });
  app.get(runPath + '/output-file', async (request, reply) => {
    const { run } = await selectedRun(request);
    const { output, download, preview } = z.object({ output: uuid, download: z.literal('1').optional(), preview: z.literal('1').optional() }).parse(request.query);
    const { file, bytes } = await worker.readResource(run, output);
    const kind = mediaKind(file.mime);
    if (preview && file.mime === asepriteMime) return reply.type('image/png').send(await asepriteImage(bytes));
    if (download || kind === 'html') reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`);
    const etag = `"${file.sha256}"`;
    reply.type(file.mime).header('ETag', etag);
    if (kind === 'audio' || kind === 'video') {
      reply.header('Accept-Ranges', 'bytes');
      if (request.headers.range && (!request.headers['if-range'] || request.headers['if-range'] === etag)) {
        const range = readByteRange(request.headers.range, bytes.length);
        if (!range) return reply.code(416).header('Content-Range', `bytes */${bytes.length}`).send();
        return reply.code(206).header('Content-Range', `bytes ${range.start}-${range.end}/${bytes.length}`).send(bytes.subarray(range.start, range.end + 1));
      }
    }
    return reply.send(bytes);
  });
  app.post(runPath + '/output-file/save', async request => {
    const { projectId, login, run } = await selectedRun(request);
    const { output } = z.object({ output: uuid }).parse(request.query);
    const { folder, filename } = filesDestination.parse(request.body);
    return worker.saveResource(run, projectId, login, folder, output, filename);
  });

  async function noteSource(request: FastifyRequest) {
    const { projectId, login, run } = await selectedRun(request);
    const kind = candidateKind.parse((request.params as { kind: string }).kind);
    const { output, revision } = gameQuery.parse(request.query);
    const source = { runId: run.id, kind, outputId: output };
    if (kind === 'game') {
      await worker.readGame(run, revision, output);
      source.outputId = worker.gameOutputId(run, output);
    } else {
      const candidate = selectOutput(run, kind, output);
      const legacy = kind === 'image' ? run.candidate : kind === 'model' ? run.blenderModel : undefined;
      if (!candidate && !(run.status === 'succeeded' && legacy)) throw new AppError(404, '此任务没有对应的候选文件。');
      source.outputId = candidate?.id;
    }
    return { projectId, login, source };
  }
  app.get(runPath + '/:kind/visual-notes', async request => {
    const { source } = await noteSource(request);
    return candidateNotes(db, source.runId, source.kind, source.outputId);
  });
  app.post(runPath + '/:kind/visual-notes', { bodyLimit: noteBodyLimit }, async request => {
    const { projectId, login, source } = await noteSource(request);
    return createVisualNote(db, projectId, login, request.body, source);
  });

  return { getCapabilities, activeRun: (runId: string) => worker.isActive(runId), close: () => worker.stop() };
}
