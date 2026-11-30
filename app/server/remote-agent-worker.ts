import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { agentPermissionModes, isAcpRunner, maxAgentReferenceBytes, maxAgentReferences, reasoningLevels, runnerIds, runnerPermissionModes } from '../shared/contracts.ts';
import { imageMimes } from '../shared/media.ts';
import { AgentSettings, connectionRevision } from './agent-settings.ts';
import { probeBlender, runBlender, listBlenderInputs } from './blender.ts';
import { runHostModel } from './host-model-runtime.ts';
import { describeBuiltinModels } from './agent-host.ts';
import { checkImageWorker } from './image-task.ts';
import { hostModelSettings } from './host-model-settings.ts';
import type { AgentStage } from './agent-stage.ts';
import type { SteerTurn, TurnSink, workspaceTools } from './agent-tools.ts';
import { CodexRuntime } from './codex-runtime.ts';
import type { AgentInputAnswers, CodexGoal, GoalChange } from '../shared/contracts.ts';
import { maxTurnSubagents, subagentSnapshot } from './codex-subagents.ts';
import { AcpRuntime } from './acp-runtime.ts';
import { assetSizePolicy } from './asset-size-policy.ts';
import { AppError, readConfig } from './config.ts';
import { checkModel } from './model.ts';
import { imageTaskTimeout, interactiveTurnStopTimeout, interactiveTurnTimeout } from './agent-deadline.ts';

const unlimitedAssets = process.env.GAMESPARKER_SSH_UNLIMITED_ASSETS === 'true' || process.env.GAMESPARKER_DESKTOP_AGENT === 'true';
const frameLimit = unlimitedAssets ? Infinity : 64 * 1024 ** 2;
const transcriptLimit = 24 * 1024 ** 2;
const encodedImageLimit = unlimitedAssets ? Number.MAX_SAFE_INTEGER : Math.ceil(maxAgentReferenceBytes / 3) * 4;
const requestId = z.union([z.number().int().nonnegative(), z.string().min(1).max(100)]);
const request = z.object({ id: requestId, method: z.enum(['settings', 'describe', 'turn', 'steer', 'goal', 'model', 'blender', 'blenderList', 'skills']), params: z.unknown().optional() });
const steerRequest = z.object({ conversationId: z.uuid(), id: z.uuid(), prompt: z.string().trim().min(1).max(8000) });
const callback = z.object({ callId: z.string().uuid(), result: z.unknown().optional(), error: z.union([
  z.string().max(1000), z.object({ message: z.string().max(1000), status: z.number().int().optional() }),
]).optional() });
const settingsRequest = z.object({ verb: z.enum(['GET', 'POST', 'PUT', 'DELETE']), path: z.string().max(80), body: z.unknown().optional() });
const text = z.string().max(256 * 1024);
const codexId = z.string().regex(/^[a-z0-9-]{1,128}$/i);
const goalRequest = z.object({ conversationId: z.uuid(), threadId: codexId.optional(), change: z.union([
  z.object({ action: z.enum(['pause', 'resume', 'clear']) }),
  z.object({ action: z.literal('edit'), objective: z.string().trim().min(1).max(4000) }),
]).optional() });
const preferences = z.object({ effort: z.string().max(50).nullable(), serviceTier: z.string().max(50).nullable() });
const toolDescriptor = z.object({ name: z.string().regex(/^[a-z_]{1,64}$/), label: z.string().max(100).optional(),
  description: z.string().max(4000), schema: z.record(z.string(), z.unknown()) });
const turnRequest = z.object({
  runner: z.enum(runnerIds), conversationId: z.uuid(),
  images: z.array(z.object({ mimeType: z.string().refine(value => imageMimes.includes(value)),
    data: z.string().max(encodedImageLimit).regex(/^[a-z0-9+/]+={0,2}$/i).refine(value => value.length % 4 === 0) })).max(maxAgentReferences),
  tools: z.array(toolDescriptor).max(40), instructions: text, text, resumeText: text,
  userText: text.optional(), context: text.optional(), resumeContext: text.optional(),
  streamImages: z.boolean().optional(), streamText: z.boolean().optional(), reportActivity: z.boolean().optional(), reportWork: z.boolean().optional(),
  reportSubagents: z.boolean().optional(), requestUserInput: z.boolean().optional(),
  previousSubagents: z.array(subagentSnapshot).max(maxTurnSubagents).optional(),
  goalAction: z.enum(['set', 'resume']).optional(),
  requestedModel: z.string().max(240).nullish(), builtinModel: z.string().min(1).max(160).nullish(), preferences: preferences.nullish(), threadId: codexId.nullish(),
  builtinLevel: z.enum(reasoningLevels).nullish(),
  acpSessionId: z.string().min(1).max(512).nullish(),
  acpEffort: z.string().max(80).nullish(),
  permissionMode: z.enum(agentPermissionModes).optional(),
  planMode: z.boolean().optional(),
  skillId: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  projectDirectory: z.string().min(1).max(4096).optional(),
  fork: z.object({ threadId: codexId, turnId: codexId }).nullish(), transcript: z.string().max(transcriptLimit).nullish(),
  requestedConnection: z.string().regex(/^[a-f0-9]{64}$/).nullish(),
});

type RequestId = z.infer<typeof requestId>;
type Tools = ReturnType<typeof workspaceTools>;
type Call = 'tool' | 'validation' | 'candidate' | 'approval' | 'image' | 'input';
type Active = { controller: AbortController; done?: Promise<void> };
type ActiveTurn = { steer?: SteerTurn; goal?: (change: GoalChange) => Promise<CodexGoal | null> };

function configForWorker() {
  return readConfig({ ...process.env, DATABASE_URL: process.env.DATABASE_URL ?? 'postgres://unused.invalid/remote_agent',
    GAMESPARKER_DATA_DIR: process.env.GAMESPARKER_DATA_DIR ?? join(homedir(), '.local', 'state', 'gamesparker', 'production') });
}

async function* frames() {
  let buffered: Buffer[] = [];
  let length = 0;
  for await (const data of process.stdin) {
    const chunk = data as Buffer;
    let offset = 0;
    while (offset < chunk.length) {
      const newline = chunk.indexOf(10, offset);
      const end = newline < 0 ? chunk.length : newline;
      length += end - offset;
      if (length > frameLimit) throw new Error('Remote Agent request exceeds the frame limit.');
      buffered.push(chunk.subarray(offset, end));
      if (newline >= 0) {
        const line = Buffer.concat(buffered, length).toString('utf8');
        buffered = [];
        length = 0;
        if (line.trim()) yield JSON.parse(line) as unknown;
      }
      offset = end + 1;
    }
  }
}

async function serve() {
  const defaults = configForWorker();
  const settings = new AgentSettings(defaults);
  const config = { ...defaults, get codexChat() { return settings.providerEnabled('codex'); }, get codexImage() { return settings.image().codex; } };
  await mkdir(config.dataDir, { recursive: true, mode: 0o700 });
  await settings.load();
  const root = join(config.dataDir, 'remote-agent-sessions');
  const codex = new CodexRuntime(config, root);
  const acp = new AcpRuntime(root, () => settings.deepseekHarnessKey(), config.desktopAgent, () => settings.enabledMcpServers());
  const active = new Map<RequestId, Active>();
  const callbacks = new Map<string, { resolve(value: unknown): void; reject(error: unknown): void }>();
  const turns = new Map<string, ActiveTurn>();

  function send(message: object) {
    if (!process.stdout.destroyed) process.stdout.write(JSON.stringify(message) + '\n');
  }

  async function call<T>(id: RequestId, signal: AbortSignal, operation: Call, name?: string, value?: unknown): Promise<T> {
    signal.throwIfAborted();
    const callId = randomUUID();
    const reply = Promise.withResolvers<unknown>();
    callbacks.set(callId, reply);
    const abort = () => reply.reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    try {
      send({ requestId: id, callId, call: operation, name, value });
      return await reply.promise as T;
    } finally { signal.removeEventListener('abort', abort); callbacks.delete(callId); }
  }

  async function changeSettings(input: unknown) {
    const { verb, path, body } = settingsRequest.parse(input);
    return hostModelSettings(settings, { codexBinding: () => codex.binding(), startCodexLogin: () => codex.startLogin(),
      cancelCodexLogin: () => codex.cancelLogin(), codexWeeklyQuota: () => codex.weeklyQuota(),
      probeAcp: (runner, refresh) => acp.probe(runner, refresh), hostSkills: (method, value) => codex.hostSkills(method, value) }, verb, path, body, config);
  }

  async function describe() {
    const vision = settings.vision();
    const image = settings.image();
    const [builtin, probe, visionReady, imageModel, external] = await Promise.all([describeBuiltinModels(settings),
      config.codexChat ? codex.probe().catch(() => null) : null, vision ? checkModel(vision).catch(() => false) : false,
      image.url ? checkImageWorker(image.url).catch(() => null) : null, acp.capabilities(settings)]);
    return { ...builtin, blender: settings.blender().enabled && (await probeBlender(settings.blender())).available, agentPermissions: !config.localOnly, disabledProviders: (['pi', 'pi-local', 'codex'] as const).filter(id => !settings.providerEnabled(id)),
      codex: { available: Boolean(probe?.models.length), model: probe?.current, models: probe?.models, skills: config.codexChat, goals: probe?.goals, requiresLogin: probe?.requiresLogin },
      codexImage: config.codexImage, vision: { available: visionReady, model: vision?.model },
      localImage: { available: Boolean(imageModel), model: imageModel ?? undefined }, acp: external };
  }

  async function turn(id: RequestId, input: unknown, signal: AbortSignal) {
    const params = turnRequest.parse(input);
    if (turns.has(params.conversationId)) throw new AppError(409, '该会话已在执行另一轮任务。');
    if (params.permissionMode && (config.localOnly || !runnerPermissionModes(params.runner).includes(params.permissionMode))) {
      throw new AppError(400, '远程 Agent 不支持所选权限。');
    }
    if (params.images.reduce((bytes, image) => bytes + Buffer.byteLength(image.data, 'base64'), 0) > maxAgentReferenceBytes) {
      throw new AppError(413, '本轮远程图片引用超出 24 MiB。');
    }
    const current: ActiveTurn = {};
    turns.set(params.conversationId, current);
    let temporary: string | undefined;
    try {
      const tools: Tools = params.tools.map(({ schema, label, ...descriptor }) => ({ ...descriptor, label: label ?? descriptor.name,
        schema: schema as Tools[number]['schema'], execute: value => call(id, signal, 'tool', descriptor.name, value) }));
      let remaining = 60_000, toolEvents = 0;
      let workRemaining = 40_000;
      let lastActivity = -Infinity;
      function sendText(phase: 'answer' | 'commentary', delta: string, settlesStream?: boolean) {
        if (settlesStream && params.streamText) send({ requestId: id, event: 'streamText', value: { phase, delta } });
        else if (delta) send({ requestId: id, event: phase === 'answer' ? 'text' : 'commentary', value: delta });
      }
      const sink: TurnSink = {
        subagent: params.runner === 'codex' && params.reportSubagents ? value => {
          sink.activity?.();
          send({ requestId: id, event: 'subagent', value });
        } : undefined,
        requestInput: params.runner === 'codex' && params.requestUserInput
          ? value => call<AgentInputAnswers>(id, signal, 'input', undefined, value) : undefined,
        cancelInput: params.requestUserInput ? value => send({ requestId: id, event: 'inputCancelled', value }) : undefined,
        activity() {
          if (!params.reportActivity || signal.aborted || performance.now() - lastActivity < 1000) return;
          lastActivity = performance.now();
          send({ requestId: id, event: 'activity', value: true });
        },
        streamText: params.streamText ? delta => {
          if (!signal.aborted) send({ requestId: id, event: 'streamText', value: { delta } });
        } : undefined,
        text(value, settlesStream) {
          if (value) sink.activity?.();
          if (signal.aborted) return;
          const text = value.slice(0, remaining);
          remaining -= text.length;
          sendText('answer', text, settlesStream);
        },
        commentary: params.reportWork ? (value, settlesStream) => {
          sink.activity?.();
          if (signal.aborted) return;
          const text = value.slice(0, workRemaining);
          workRemaining -= text.length;
          sendText('commentary', text, settlesStream);
        } : undefined,
        thinking: params.reportWork ? () => {
          sink.activity?.();
          if (!signal.aborted) send({ requestId: id, event: 'thinking', value: true });
        } : undefined,
        tool(value) {
          sink.activity?.();
          if (toolEvents++ < 120 && !signal.aborted) send({ requestId: id, event: 'tool', value });
        },
        setSteering(steer) {
          if (Boolean(current.steer) !== Boolean(steer) && !signal.aborted) {
            send({ requestId: id, event: 'steerReady', value: Boolean(steer) });
          }
          current.steer = steer;
        },
        approve: params.permissionMode ? async value => await call<boolean>(id, signal, 'approval', undefined, value) === true : undefined,
      };
      const stage = { async images() { return params.images; } };
      if (isAcpRunner(params.runner)) {
        if (!settings.providerEnabled(params.runner)) throw new AppError(503, '远程主机已停用此智能体。');
        const result = await acp.run(params.runner, { conversationId: params.conversationId, sessionId: params.acpSessionId ?? undefined,
          signal, sink, tools, instructions: params.instructions, text: params.text, resumeText: params.resumeText,
          permissionMode: params.permissionMode, projectDirectory: params.projectDirectory,
          model: params.requestedModel, effort: params.acpEffort, images: stage.images });
        return { model: result.model, metrics: result.metrics, checkpoint: { runtime: 'acp', runner: params.runner, sessionId: result.sessionId } };
      }
      if (params.runner === 'codex') {
        if (!config.codexChat) throw new AppError(503, '远程主机未启用 Codex。');
        const result = await codex.run({ directory: join(root, params.conversationId), stage, signal, sink, tools,
          permissionMode: params.permissionMode, projectDirectory: params.projectDirectory, planMode: params.planMode, skillId: params.skillId,
          model: params.requestedModel ?? null, preferences: params.preferences, threadId: params.threadId, fork: params.fork ?? undefined,
          previousSubagents: params.previousSubagents,
          instructions: params.instructions, text: params.text, resumeText: params.resumeText,
          userText: params.userText, context: params.context, resumeContext: params.resumeContext,
          goalAction: params.goalAction, onGoal: value => send({ requestId: id, event: 'goal', value }),
          setGoalControl: control => {
            if (Boolean(current.goal) !== Boolean(control)) send({ requestId: id, event: 'goalReady', value: Boolean(control) });
            current.goal = control;
          },
          publishImage: params.streamImages ? async image => {
            await call(id, signal, 'image', undefined, { ...image, bytes: image.bytes.toString('base64') });
          } : undefined,
          async rememberThread(value) { send({ requestId: id, event: 'thread', value }); } });
        return { model: result.model, metrics: result.metrics, checkpoint: { ...result.checkpoint, runtime: 'codex' },
          image: result.image && { ...result.image, bytes: result.image.bytes.toString('base64') } };
      }
      const model = settings.model(params.runner, params.builtinModel);
      if (!model) throw new AppError(503, '远程主机上的模型已停用或移除，请重新选择。');
      if (params.requestedConnection && connectionRevision(model) !== params.requestedConnection) {
        throw new AppError(409, '远程 Agent 配置已更新，请重新发送。');
      }
      if (model.maxReferences && params.images.length > model.maxReferences) throw new AppError(400, '所选模型每轮支持一张原图引用。');
      if (model.input && !model.input.includes('image') && params.images.length) throw new AppError(400, '所选模型仅支持文本输入。');
      const { runPi } = await import('./pi.ts');
      signal.throwIfAborted();
      const turns = join(config.dataDir, 'remote-agent-turns');
      await mkdir(turns, { recursive: true, mode: 0o700 });
      temporary = await mkdtemp(join(turns, 'turn-'));
      const piStage = { ...stage, directory: temporary,
        validation: () => call<Awaited<ReturnType<AgentStage['validation']>>>(id, signal, 'validation'),
        candidate: () => call<Awaited<ReturnType<AgentStage['candidate']>>>(id, signal, 'candidate') };
      const result = await runPi(model, piStage, params.text, signal, sink, tools, params.instructions, params.transcript ?? null, undefined, params.builtinLevel);
      // A large Pi journal is rebuilt from the stored workspace messages on the next turn.
      const journal = Buffer.byteLength(result.transcript) <= transcriptLimit ? result.transcript : undefined;
      return { model: model.model, metrics: result.metrics, transcript: journal,
        checkpoint: journal && result.leaf ? { runtime: 'pi', leaf: result.leaf } : undefined };
    } finally {
      current.steer = undefined;
      if (temporary) await rm(temporary, { recursive: true, force: true }).catch(() => {});
      turns.delete(params.conversationId);
    }
  }

  function dispatch(message: unknown) {
    if (!message || typeof message !== 'object') return;
    if ('cancel' in message) {
      const id = requestId.safeParse(message.cancel);
      if (id.success) active.get(id.data)?.controller.abort(new AppError(499, '远程任务已取消。'));
      return;
    }
    if ('callId' in message) {
      const reply = callback.safeParse(message);
      if (!reply.success) return;
      const { callId, result, error } = reply.data;
      const pending = callbacks.get(callId);
      if (error) pending?.reject(new AppError(typeof error === 'string' ? 502 : error.status ?? 502,
        typeof error === 'string' ? error : error.message));
      else pending?.resolve(result);
      return;
    }
    const command = request.safeParse(message);
    if (!command.success) return;
    const { id, method, params } = command.data;
    if (active.has(id)) return;
    if (active.size >= 12) { send({ id, error: { message: '远程 Agent 请求过多。', status: 429 } }); return; }
    const controller = new AbortController();
    const duration = method === 'turn' ? interactiveTurnTimeout + interactiveTurnStopTimeout
      : method === 'model' || method === 'blender' ? imageTaskTimeout : 45_000;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(duration)]);
    const next: Active = { controller };
    active.set(id, next);
    next.done = settings.load().then<unknown>(() => {
      signal.throwIfAborted();
      if (method === 'blender') return runBlender(settings, params, signal, unlimitedAssets);
      if (method === 'blenderList') return listBlenderInputs(settings, params);
      if (method === 'steer') {
        const { conversationId, id, prompt } = steerRequest.parse(params);
        const steer = turns.get(conversationId)?.steer;
        if (!steer) {
          throw new AppError(409, '当前轮次尚未就绪或已结束，请排队或重试。');
        }
        return steer(id, prompt);
      }
      if (method === 'goal') {
        const { conversationId, threadId, change } = goalRequest.parse(params);
        const goal = turns.get(conversationId)?.goal;
        if (goal && change) return goal(change);
        if (!threadId || change?.action === 'resume') throw new AppError(409, '当前 Codex 目标连接尚未就绪，请重试。');
        return codex.goal(threadId, change, signal);
      }
      if (method === 'skills') {
        const { projectDirectory } = z.object({ projectDirectory: z.string().min(1).max(4096).optional() }).parse(params);
        return codex.listSkills(projectDirectory);
      }
      return method === 'turn' ? turn(id, params, signal) : method === 'model' ? runHostModel(config, settings, params, signal)
        : method === 'settings' ? changeSettings(params) : describe();
    }).then(result => {
      signal.throwIfAborted();
      send({ id, result: result ?? null });
    }).catch((cause: unknown) => {
      const error = cause instanceof AppError ? { status: cause.statusCode, message: cause.message }
        : cause instanceof z.ZodError ? { status: 400, message: '远程 Agent 参数无效。' }
          : signal.aborted ? { status: 504, message: '远程 Agent 请求超时。' }
            : { status: 502, message: '远程 Agent 未完成请求，请检查所选主机的模型或 Codex 服务。' };
      send({ id, error });
    }).finally(() => { active.delete(id); });
  }

  process.stdout.once('error', () => process.stdin.destroy());
  try { for await (const message of frames()) dispatch(message); }
  finally {
    for (const work of active.values()) work.controller.abort(new AppError(499, '远程连接已关闭。'));
    await Promise.allSettled([...active.values()].map(work => work.done));
    codex.close();
  }
}

try { await assetSizePolicy.run(unlimitedAssets, serve); }
catch {
  process.stderr.write('无法启动远程 Agent，请检查远程主机的 GameSparker 安装、配置和 Node.js。\n');
  process.exitCode = 1;
}
