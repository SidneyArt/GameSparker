import { unlimitedAssetBytes } from './asset-size-policy.ts';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { hostname } from 'node:os';
import { z } from 'zod';
import { CodexRpc, scopedCodexConfig } from './codex-rpc.ts';
import { CodexSubagents } from './codex-subagents.ts';
import { agentWorkingDirectory, codexPermission } from './agent-permissions.ts';
import { imageFromThread, type CodexImageItem } from './codex-image.ts';
import { AppError, type Config } from './config.ts';
import { TurnMeasurements } from './agent-metrics.ts';
import type { AgentStage } from './agent-stage.ts';
import type { TurnSink, workspaceTools } from './agent-tools.ts';
import { bufferTurnText } from './agent-turn-text.ts';
import { installHostSkill, removableSkillDirectory, uninstallHostSkill } from './host-skills.ts';
import type { AgentModel, AgentPermissionMode, AgentSkill, AgentSubagent, AgentTurnMetrics, CodexBinding, CodexGoal, CodexPreferences, CodexWeeklyQuota, GoalChange, HostAgentSkill } from '../shared/contracts.ts';

const prefix = 'gamesparker_';
type Tools = ReturnType<typeof workspaceTools>;
type Model = { id: string; model?: string; displayName?: string; isDefault?: boolean; hidden?: boolean;
  supportedReasoningEfforts?: { reasoningEffort: string }[]; defaultReasoningEffort?: string;
  serviceTiers?: { id: string; name: string }[]; additionalSpeedTiers?: string[]; defaultServiceTier?: string | null };
type CodexModelCatalog = { current?: string; models: AgentModel[] };
type CodexSkill = AgentSkill & { path: string; title: string; scope: HostAgentSkill['scope']; enabled: boolean };
const skillSelection = z.object({ id: z.string().regex(/^[a-f0-9]{64}$/) });
const skillView = ({ id, title, name, description }: CodexSkill): AgentSkill => ({ id, name: title, command: name, description });
type DeviceLogin = NonNullable<CodexBinding['device']> & { loginId: string; rpc: CodexRpc };
type Thread = { thread: { id: string }; model?: string; sandbox?: { type?: string }; activePermissionProfile?: { id?: string }; approvalsReviewer?: string };
type Turn = { id: string; status: string; error?: { message?: string } };
export type CodexCheckpoint = { threadId: string; turnId: string };
export type CodexTurnImage = { bytes: Buffer; providerRef?: string; model: string };
type TokenCounts = { totalTokens: number; inputTokens: number; cachedInputTokens: number; outputTokens: number };
type TokenUsage = { total: TokenCounts; last: TokenCounts; modelContextWindow: number | null };
type MessagePhase = 'commentary' | 'partial_answer' | 'final_answer';
type TurnItem = CodexImageItem & { phase?: MessagePhase | null; changes?: { path: string }[]; processId?: string | null;
  command?: string; server?: string; tool?: string; query?: string };
type Event = { threadId?: string; turnId?: string; turn?: Turn; delta?: string; itemId?: string; item?: TurnItem; tokenUsage?: TokenUsage };
type ToolCall = { threadId?: string; turnId?: string; tool?: string; callId?: string; arguments?: unknown };
type PermissionCall = ToolCall & { itemId?: string; cwd?: string; reason?: string; command?: string; grantRoot?: string;
  availableDecisions?: unknown[]; permissions?: { fileSystem?: unknown; network?: unknown }; networkApprovalContext?: unknown; additionalPermissions?: unknown };
type RateLimitWindow = { usedPercent: number; windowDurationMins: number | null; resetsAt: number | null };
type RateLimitBucket = { limitId?: string | null; primary?: RateLimitWindow | null; secondary?: RateLimitWindow | null };

export const codexGoalSchema = z.object({
  threadId: z.string().min(1).max(128), objective: z.string().min(1).max(4000),
  status: z.enum(['active', 'paused', 'blocked', 'usageLimited', 'budgetLimited', 'complete']),
  tokensUsed: z.number().int().nonnegative(), timeUsedSeconds: z.number().int().nonnegative(),
  tokenBudget: z.number().int().nonnegative().nullish().transform(value => value ?? null),
});

async function threadGoal(rpc: CodexRpc, threadId: string, change: GoalChange | undefined, signal: AbortSignal,
  origin: 'user' | 'automatic' = 'user'): Promise<CodexGoal | null> {
  if (!rpc.supportsGoals) throw new AppError(409, '执行主机的 Codex 版本不支持原生目标。');
  if (!change) {
    const result = await rpc.request<{ goal: unknown }>('thread/goal/get', { threadId }, signal);
    return result.goal ? codexGoalSchema.parse(result.goal) : null;
  }
  if (change.action === 'clear') {
    await rpc.request('thread/goal/clear', { threadId, origin }, signal);
    return null;
  }
  const result = await rpc.request<{ goal: unknown }>('thread/goal/set', {
    threadId, origin,
    ...('objective' in change && { objective: change.objective }),
    status: change.action === 'pause' ? 'paused' : change.action === 'edit' ? undefined : 'active',
  }, signal);
  return codexGoalSchema.parse(result.goal);
}

function nativeTool(item: TurnItem) {
  switch (item.type) {
    case 'commandExecution': return { name: '运行命令', detail: item.command };
    case 'fileChange': return { name: '更改文件', detail: item.changes?.map(change => change.path).join('\n') };
    case 'mcpToolCall': return { name: [item.server, item.tool].filter(Boolean).join(' / ') || 'MCP' };
    case 'webSearch': return { name: '搜索网页', detail: item.query };
  }
}

async function approveCodexRequest(method: string, request: PermissionCall, files: string[] | undefined, sink: TurnSink) {
  const { cwd, reason, command, grantRoot, availableDecisions, permissions } = request;
  if (method === 'item/commandExecution/requestApproval') {
    const extra = request.additionalPermissions ?? request.networkApprovalContext;
    const detail = [command, reason, extra && JSON.stringify(extra, null, 2)].filter(Boolean).join('\n\n');
    const allowed = (!availableDecisions || availableDecisions.includes('accept')) && detail &&
      await sink.approve?.({ title: command ? '运行命令' : '放行命令请求', detail, cwd });
    return { decision: allowed ? 'accept' : 'decline' };
  }
  if (method === 'item/fileChange/requestApproval') {
    const detail = [files?.join('\n'), grantRoot, reason].filter(Boolean).join('\n\n');
    return { decision: detail && await sink.approve?.({ title: '更改文件', detail, cwd }) ? 'accept' : 'decline' };
  }
  if (method === 'item/permissions/requestApproval') {
    const requested = { ...(permissions?.fileSystem ? { fileSystem: permissions.fileSystem } : {}),
      ...(permissions?.network ? { network: permissions.network } : {}) };
    const detail = [JSON.stringify(requested, null, 2), reason].filter(Boolean).join('\n\n');
    const allowed = Object.keys(requested).length && await sink.approve?.({ title: '授予本轮权限', detail, cwd });
    return { permissions: allowed ? requested : {}, scope: 'turn' };
  }
  throw new Error('此会话未注册该请求。');
}

const idleConnectionMs = 10 * 60_000;

type TurnServer = { connection: Promise<CodexRpc>; idle?: ReturnType<typeof setTimeout> };

export class CodexRuntime {
  private connection?: Promise<CodexRpc>;
  private readonly turnServers = new Map<string, TurnServer>();
  private idle?: ReturnType<typeof setTimeout>;
  private active = 0;
  private probes = 0;
  private device?: DeviceLogin;
  private loginTimer?: ReturnType<typeof setTimeout>;
  private starting?: Promise<void>;
  private loginError?: string;
  private config: Config;
  private root: string;

  constructor(config: Config, root: string) {
    this.config = config;
    this.root = root;
  }

  private async start() {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const connect = async (goals: boolean) => {
      const rpc = new CodexRpc(this.config, this.root, goals);
      try { await rpc.initialize('gamesparker'); return rpc; }
      catch (error) { rpc.close(); throw error; }
    };
    const rpc = await connect(true).catch(() => connect(false));
    rpc.observe = (method, raw) => {
      if (method !== 'account/login/completed' || !raw || typeof raw !== 'object') return;
      const event = raw as { loginId?: string; success?: boolean };
      if (this.device?.rpc === rpc && this.device.loginId === event.loginId) {
        this.clearDevice(event.success ? undefined : 'Codex 绑定未完成，请重新获取设备代码。');
        this.scheduleIdle();
      }
    };
    return rpc;
  }

  async goal(threadId: string, change: GoalChange | undefined, signal: AbortSignal) {
    this.probes++;
    try { return await threadGoal(await this.server(), threadId, change, signal); }
    finally { this.probes--; this.scheduleIdle(); }
  }

  private async server(): Promise<CodexRpc> {
    clearTimeout(this.idle);
    const pending = this.connection ??= this.start();
    try {
      const rpc = await pending;
      if (!rpc.closed) return rpc;
    } catch (error) {
      if (this.connection === pending) this.connection = undefined;
      throw error;
    }
    if (this.connection === pending) this.connection = undefined;
    return this.server();
  }

  private scheduleIdle() {
    clearTimeout(this.idle);
    if (this.active || this.probes || this.device || this.starting) return;
    this.idle = setTimeout(() => this.close(), idleConnectionMs);
    this.idle.unref();
  }

  private takeTurnServer(directory: string): TurnServer {
    const current = this.turnServers.get(directory);
    if (current && !current.idle) throw new AppError(409, '该 Codex 会话已在执行另一轮任务。');
    clearTimeout(current?.idle);
    const connection = current
      ? current.connection.then(rpc => rpc.closed ? this.start() : rpc, () => this.start())
      : this.start();
    const next = { connection };
    this.turnServers.set(directory, next);
    return next;
  }

  private closeTurnServer(directory: string, server: TurnServer) {
    if (this.turnServers.get(directory) !== server) return;
    this.turnServers.delete(directory);
    clearTimeout(server.idle);
    void server.connection.then(rpc => rpc.close(), () => {});
  }

  private closeTurnServers() {
    for (const [directory, server] of this.turnServers) this.closeTurnServer(directory, server);
  }

  close() {
    clearTimeout(this.idle);
    this.clearDevice();
    this.closeTurnServers();
    const pending = this.connection;
    this.connection = undefined;
    void pending?.then(rpc => rpc.close(), () => {});
  }

  private clearDevice(error?: string) {
    clearTimeout(this.loginTimer);
    this.device = undefined;
    this.loginError = error;
  }

  async binding(): Promise<CodexBinding> {
    if (!this.config.codexChat) return { available: false, account: null };
    this.probes++;
    try {
      if (this.device?.rpc.closed) this.clearDevice('Codex 连接已关闭，请重新获取设备代码。');
      const rpc = await this.server();
      const { account } = await rpc.request<{ account: CodexBinding['account'] }>('account/read', { refreshToken: false });
      const device = this.device && { verificationUrl: this.device.verificationUrl, userCode: this.device.userCode };
      return { available: true, account, device, error: this.loginError };
    } catch { return { available: false, account: null, error: '无法连接 Codex App Server。' }; }
    finally { this.probes--; this.scheduleIdle(); }
  }

  async weeklyQuota(): Promise<CodexWeeklyQuota | null> {
    if (!this.config.codexChat || this.device || this.starting) return null;
    this.probes++;
    try {
      const rpc = await this.server();
      const { rateLimits, rateLimitsByLimitId } = await rpc.request<{
        rateLimits?: RateLimitBucket; rateLimitsByLimitId?: Record<string, RateLimitBucket> | null;
      }>('account/rateLimits/read', {}, AbortSignal.timeout(6000));
      const bucket = rateLimitsByLimitId?.codex ?? (rateLimits?.limitId && rateLimits.limitId !== 'codex' ? undefined : rateLimits);
      const weekly = [bucket?.primary, bucket?.secondary].find(window => window?.windowDurationMins === 7 * 24 * 60);
      if (!weekly || !Number.isFinite(weekly.usedPercent) || weekly.usedPercent < 0) return null;
      const reset = weekly.resetsAt === null ? undefined : new Date(weekly.resetsAt * 1000);
      return { usedPercent: weekly.usedPercent, resetsAt: reset && Number.isFinite(reset.getTime()) ? reset.toISOString() : null };
    } catch { throw new AppError(502, '暂时无法读取 Codex 额度。'); }
    finally { this.probes--; this.scheduleIdle(); }
  }

  async startLogin() {
    if (!this.config.codexChat) throw new AppError(403, '当前工作区未启用 Codex。');
    if (this.active) throw new AppError(409, '请等当前 Codex 请求结束后再绑定。');
    if (this.device?.rpc.closed) this.clearDevice();
    if (!this.device) {
      this.starting ??= (async () => {
        this.closeTurnServers();
        this.clearDevice();
        const rpc = await this.server();
        const response = await rpc.request<NonNullable<CodexBinding['device']> & { type: string; loginId: string }>(
          'account/login/start', { type: 'chatgptDeviceCode' });
        const { type, loginId, userCode, verificationUrl } = response;
        const url = URL.canParse(verificationUrl) && new URL(verificationUrl);
        if (type !== 'chatgptDeviceCode' || !loginId || !userCode || !url || url.protocol !== 'https:' || url.hostname !== 'auth.openai.com') {
          throw new AppError(502, 'Codex 未返回可用的设备登录地址。');
        }
        this.device = { rpc, loginId, verificationUrl, userCode };
        this.loginTimer = setTimeout(() => void this.cancelLogin().catch(() => {}), 15 * 60_000);
        this.loginTimer.unref();
      })().finally(() => { this.starting = undefined; this.scheduleIdle(); });
      try { await this.starting; }
      catch (cause) {
        if (cause instanceof AppError) throw cause;
        throw new AppError(502, '无法获取设备代码。请检查 Codex 登录服务后重试。');
      }
    }
    return this.binding();
  }

  async cancelLogin() {
    await this.starting?.catch(() => {});
    const device = this.device;
    this.clearDevice();
    if (device && !device.rpc.closed) {
      await device.rpc.request('account/login/cancel', { loginId: device.loginId }, AbortSignal.timeout(5000));
    }
    return this.binding();
  }

  private async models(rpc: CodexRpc, signal?: AbortSignal): Promise<CodexModelCatalog> {
    const { data } = await rpc.request<{ data: Model[] }>('model/list', { limit: 100 }, signal);
    const models = data.filter(model => !model.hidden && model.id);
    return { current: models.find(model => model.isDefault)?.id ?? models[0]?.id,
      models: models.map(model => ({ id: model.id, name: model.displayName || model.id,
        efforts: model.supportedReasoningEfforts?.map(option => option.reasoningEffort), defaultEffort: model.defaultReasoningEffort,
        defaultServiceTier: model.defaultServiceTier ?? undefined,
        serviceTiers: (model.serviceTiers?.length ? model.serviceTiers : model.additionalSpeedTiers?.map(id => ({ id, name: id })))
          ?.map(({ id, name }) => ({ id, name })) })) };
  }

  async probe(): Promise<CodexModelCatalog & { requiresLogin?: boolean; goals?: boolean }> {
    this.probes++;
    try {
      const rpc = await this.server();
      // Account discovery can time out while this App Server still serves models and turns.
      const [catalog, binding] = await Promise.allSettled([
        this.models(rpc),
        rpc.request<{ account: CodexBinding['account']; requiresOpenaiAuth?: boolean }>(
          'account/read', { refreshToken: false }, AbortSignal.timeout(5000)),
      ]);
      if (binding.status === 'fulfilled' && !binding.value.account && binding.value.requiresOpenaiAuth !== false) {
        return { models: [], requiresLogin: true };
      }
      if (catalog.status === 'rejected') throw catalog.reason;
      return { ...catalog.value, goals: rpc.supportsGoals };
    } finally { this.probes--; this.scheduleIdle(); }
  }

  private async discoverSkills(rpc: CodexRpc, cwd: string, signal = AbortSignal.timeout(6000)): Promise<CodexSkill[]> {
    const { data } = await rpc.request<{ data: { skills: { name: string; description: string; shortDescription?: string;
      path: string; scope: HostAgentSkill['scope']; enabled: boolean; pluginId?: string | null;
      interface?: { displayName?: string; shortDescription?: string } }[] }[] }>(
      'skills/list', { cwds: [cwd], forceReload: true }, signal);
    return (data[0]?.skills ?? []).filter(skill => !skill.pluginId && skill.name && skill.path)
      .map(skill => ({
        id: createHash('sha256').update(JSON.stringify([hostname(), this.root, skill.path])).digest('hex'), path: skill.path,
        name: skill.name, title: skill.interface?.displayName || skill.name, enabled: skill.enabled, scope: skill.scope,
        description: (skill.interface?.shortDescription || skill.shortDescription || skill.description).slice(0, 320),
      }));
  }

  async hostSkills(verb: string, body?: unknown): Promise<HostAgentSkill[]> {
    if (!this.config.codexChat) throw new AppError(409, '此主机未启用 Codex 技能。');
    this.probes++;
    try {
      const [rpc, cwd] = await Promise.all([this.server(), agentWorkingDirectory(this.root)]);
      if (verb === 'POST') await installHostSkill(body);
      if (verb === 'PUT' || verb === 'DELETE') {
        const selection = verb === 'PUT' ? skillSelection.extend({ enabled: z.boolean() }).parse(body) : skillSelection.parse(body);
        const skill = (await this.discoverSkills(rpc, cwd)).find(item => item.id === selection.id);
        if (!skill) throw new AppError(404, '找不到这台主机上的技能。');
        if ('enabled' in selection) {
          await rpc.request('skills/config/write', { path: skill.path, enabled: selection.enabled }, AbortSignal.timeout(6000));
        } else {
          if (skill.scope !== 'user') throw new AppError(409, '此技能需在原来的安装位置管理。');
          await uninstallHostSkill(skill.path);
        }
      }
      const items = await this.discoverSkills(rpc, cwd);
      return Promise.all(items.map(async skill => ({ ...skillView(skill), enabled: skill.enabled, scope: skill.scope,
        removable: skill.scope === 'user' && Boolean(await removableSkillDirectory(skill.path)) })));
    } finally { this.probes--; this.scheduleIdle(); }
  }

  async listSkills(projectDirectory?: string): Promise<AgentSkill[]> {
    if (!this.config.codexChat) return [];
    this.probes++;
    try {
      const cwd = await agentWorkingDirectory(this.root, projectDirectory);
      return (await this.discoverSkills(await this.server(), cwd)).filter(skill => skill.enabled).map(skillView);
    } finally { this.probes--; this.scheduleIdle(); }
  }

  async run(options: { directory: string; stage: Pick<AgentStage, 'images'>; threadId?: string | null; model: string | null; preferences?: CodexPreferences | null;
    projectDirectory?: string; permissionMode?: AgentPermissionMode; planMode?: boolean; skillId?: string;
    goalAction?: 'set' | 'resume';
    onGoal?(goal: CodexGoal | null): void;
    setGoalControl?(control?: (change: GoalChange) => Promise<CodexGoal | null>): void;
    fork?: CodexCheckpoint;
    previousSubagents?: AgentSubagent[];
    text: string; resumeText: string; instructions: string; tools: Tools; signal: AbortSignal; sink: TurnSink;
    userText?: string; context?: string; resumeContext?: string;
    publishImage?(image: CodexTurnImage): Promise<void>;
    rememberThread(id: string): Promise<void> }) {
    const { directory, text, resumeText, instructions, model, tools, signal, sink, planMode } = options;
    const permissionMode = planMode ? undefined : options.permissionMode;
    if (this.device || this.starting) throw new AppError(409, '请先完成或取消 Codex 绑定。');
    clearTimeout(this.idle);
    this.active++;
    let server: TurnServer | undefined;
    try {
      const cwd = await agentWorkingDirectory(directory, permissionMode || planMode ? options.projectDirectory : undefined);
      signal.throwIfAborted();
      server = this.takeTurnServer(directory);
      const rpc = await server.connection;
      rpc.unlimitedAssetFrames = Boolean(this.config.desktopWorkspaceToken || this.config.desktopAgent || unlimitedAssetBytes());
      signal.throwIfAborted();
      const setup = () => AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
      const goalAction = options.goalAction;
      if (goalAction && (!rpc.supportsGoals || planMode)) throw new AppError(409, '当前 Codex 会话无法启动原生目标。');
      const preferences = options.preferences;
      let effort: string | undefined;
      if (preferences) {
        const catalog = await this.models(rpc, setup());
        const selected = catalog.models.find(item => item.id === (model ?? catalog.current));
        if (!selected) throw new AppError(400, '所选 Codex 模型已不可用，请重新选择。');
        if (preferences.effort && !selected.efforts?.includes(preferences.effort)) throw new AppError(400, '所选 Codex 模型不支持该推理强度。');
        if (preferences.serviceTier && preferences.serviceTier !== 'default' && !selected.serviceTiers?.some(tier => tier.id === preferences.serviceTier)) {
          throw new AppError(400, '所选 Codex 模型不支持该速度。');
        }
        effort = preferences.effort ?? selected.defaultEffort;
      }
      const policy = permissionMode && codexPermission(permissionMode);
      const { approvalPolicy, sandbox, approvalsReviewer, sandboxPolicy } = policy || {
        approvalPolicy: 'never', sandbox: 'read-only', approvalsReviewer: undefined, sandboxPolicy: undefined,
      };
      const workspace = policy || (planMode && options.projectDirectory) ? { cwd, runtimeWorkspaceRoots: [cwd] } : { cwd };
      const settings = { ...workspace, approvalPolicy, sandbox, approvalsReviewer,
        ...(model ? { model } : {}), config: await scopedCodexConfig(rpc, cwd, !planMode && this.config.codexImage,
          Boolean(policy || (planMode && options.projectDirectory)), setup(),
          { subagents: Boolean(sink.subagent), input: Boolean(sink.requestInput) }),
        developerInstructions: instructions };
      if (goalAction && effort) settings.config.model_reasoning_effort = effort;
      if (goalAction && preferences?.serviceTier) Object.assign(settings, { serviceTier: preferences.serviceTier });
      const dynamicTools = tools.map(tool => ({ type: 'function', name: prefix + tool.name,
        description: tool.description, inputSchema: tool.schema }));
      let opened: Thread | undefined;
      if (options.threadId) {
        try {
          // Reattaching to an active native goal can start a turn before handlers are installed.
          if (goalAction && (await threadGoal(rpc, options.threadId, undefined, setup()))?.status === 'active') {
            await threadGoal(rpc, options.threadId, { action: 'pause' }, setup(), 'automatic');
          }
          opened = await rpc.request<Thread>('thread/resume', { ...settings, threadId: options.threadId, excludeTurns: true }, setup());
        }
        catch (error) {
          if (!/thread (?:not found|.*does not exist)|no rollout found|failed to (?:load|find).*rollout|not found.*thread/i.test(String(error))) throw error;
        }
      }
      if (!opened && !options.threadId && options.fork) {
        const { threadId, turnId } = options.fork;
        const forkSignal = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
        const branch = await rpc.request<Thread>('thread/fork', { ...settings, threadId, lastTurnId: turnId, excludeTurns: true }, forkSignal)
          .catch(() => undefined);
        if (branch?.thread.id && branch.thread.id !== threadId) {
          const latest = await rpc.request<{ data: Turn[] }>('thread/turns/list', { threadId: branch.thread.id, limit: 1,
            sortDirection: 'desc', itemsView: 'notLoaded' }, forkSignal).catch(() => undefined);
          // Only use the provider branch if it confirms the requested cutoff.
          if (latest?.data[0]?.id === turnId) opened = branch;
        }
        signal.throwIfAborted();
      }
      const resumed = Boolean(opened);
      if (goalAction === 'resume' && !opened) throw new AppError(409, '在当前执行主机找不到可恢复的 Codex 目标。');
      if (!opened) opened = await rpc.request<Thread>('thread/start', { ...settings, dynamicTools }, setup());
      if (permissionMode === 'auto-review' && opened.approvalsReviewer !== 'auto_review' && opened.approvalsReviewer !== 'guardian_subagent') {
        throw new AppError(503, '执行主机的 Codex 无法启用 Auto-review。请检查 Codex 版本和主机策略。');
      }
      if ((!policy && (opened.activePermissionProfile?.id ? opened.activePermissionProfile.id !== ':read-only' : opened.sandbox?.type !== 'readOnly')) ||
        (policy && !resumed && opened.sandbox?.type !== sandboxPolicy?.type)) {
        throw new AppError(503, 'Codex 无法应用所选会话权限。');
      }
      const threadId = opened.thread.id;
      const children = sink.subagent && new CodexSubagents(threadId, sink.subagent,
        threadId === options.threadId ? options.previousSubagents : undefined);
      await options.rememberThread(threadId);
      const userText = rpc.supportsTurnContext ? options.userText : undefined;
      const turnContext = resumed ? options.resumeContext : options.context;
      const input: Array<Record<string, unknown>> = [{
        type: 'text', text: userText ?? (resumed ? resumeText : text), text_elements: [],
      }];
      if (options.skillId) {
        const skillCwd = await agentWorkingDirectory(this.root, options.projectDirectory);
        const skills = await this.discoverSkills(rpc, skillCwd, AbortSignal.any([signal, AbortSignal.timeout(6000)]));
        const skill = skills.find(item => item.enabled && item.id === options.skillId);
        if (!skill) throw new AppError(409, '所选技能已停用或移除，请重新选择。');
        input.push({ type: 'skill', name: skill.name, path: skill.path });
      }
      for (const image of await options.stage.images()) input.push({ type: 'image', url: `data:${image.mimeType};base64,${image.data}` });
      const planModel = planMode ? model ?? opened.model ?? (await this.models(rpc, setup())).current : undefined;
      if (planMode && !planModel) throw new AppError(409, '请选择可用的 Codex 模型后再使用计划模式。');
      const finished = Promise.withResolvers<Turn>();
      const ready = Promise.withResolvers<void>();
      let turnId: string | undefined;
      let completed = false;
      let lastTurn: Turn | undefined;
      let goal: CodexGoal | null | undefined;
      let goalSubmitted = false;
      const images = new Map<string | number, CodexImageItem>();
      const publishedImages = new Map<string | number, Promise<void>>();
      const selectedModel = model ?? opened.model ?? null;
      const readTurnImage = async (item: CodexImageItem) => ({ bytes: await imageFromThread(item, threadId, rpc.environment, Boolean(this.config.desktopWorkspaceToken || this.config.desktopAgent || unlimitedAssetBytes())),
        providerRef: item.id ?? turnId, model: selectedModel ?? 'Codex Image' });
      // A model can ask to read, save and stage its native images before turn/completed.
      // Dynamic tool calls may arrive concurrently. Materialize each item only once.
      const publishCompletedImages = async () => {
        if (!options.publishImage || !this.config.codexImage) return;
        let count = 0;
        let failure: unknown;
        for (const [key, item] of images) {
          signal.throwIfAborted();
          let pending = publishedImages.get(key);
          if (!pending) {
            pending = readTurnImage(item).then(options.publishImage);
            publishedImages.set(key, pending);
          }
          try { await pending; count++; }
          catch (cause) {
            signal.throwIfAborted();
            publishedImages.delete(key);
            failure = cause;
            sink.tool({ name: 'Codex Image', phase: 'finished', failed: true,
              detail: cause instanceof AppError ? cause.message : '无法读取或保存这张候选图。' });
          }
        }
        if (failure && !count) throw failure;
      };
      let imageFailure = false, legacyStreamed = false;
      let separateAnswer = false;
      const answerText = (text: string, settlesStream?: boolean) => {
        if (separateAnswer) { sink.text('\n\n'); separateAnswer = false; }
        sink.text(text, settlesStream);
      };
      const pendingText = bufferTurnText({ ...sink, text: answerText });
      let message: { id: string; phase?: MessagePhase | null; hasText: boolean } | undefined;
      let thoughtId: string | undefined;
      function messageState(id: string, phase?: MessagePhase | null) {
        if (message?.id !== id) {
          pendingText.flush('commentary');
          message = { id, phase, hasText: false };
        } else if (phase && !message.phase) {
          message.phase = phase;
          pendingText.flush(phase === 'commentary' ? 'commentary' : 'answer');
        }
        return message;
      }
      function messageText(state: ReturnType<typeof messageState>, text: string) {
        state.hasText = true;
        if (state.phase === 'commentary' && sink.commentary) sink.commentary(text);
        else if (state.phase) answerText(text);
        else pendingText.append(text);
      }
      function think(id: string | undefined) {
        if (id && thoughtId === id) return;
        thoughtId = id;
        pendingText.flush('commentary');
        sink.thinking?.();
      }
      const calls = new Map<string, Promise<unknown>>();
      const inputs = new Map<number | string, { key: string; threadId: string }>();
      const resolvedInputs = new Map<number | string, string>();
      const fileChanges = new Map<string, string[]>();
      const commandProcesses = new Map<string, Set<string>>();
      const measurements = new TurnMeasurements();
      let lastTotals: TokenCounts | undefined;
      let context: AgentTurnMetrics['context'];
      let running = true;
      function finishGoalIfIdle() {
        if (!goalSubmitted || turnId || goal?.status === 'active') return;
        completed = true;
        finished.resolve(lastTurn ?? { id: '', status: 'completed' });
      }
      function receiveGoal(next: CodexGoal | null) {
        goal = next;
        options.onGoal?.(next);
        sink.activity?.();
        finishGoalIfIdle();
      }
      const controlGoal = async (change: GoalChange) => {
        const next = await threadGoal(rpc, threadId, change, setup());
        receiveGoal(next);
        return next;
      };
      function enableSteering() {
        const expectedTurnId = turnId;
        if (!expectedTurnId || completed) return;
        sink.setSteering?.(async (id, prompt) => {
          if (completed || signal.aborted || expectedTurnId !== turnId) throw new AppError(409, '这一轮已结束，请排队或重新发送。');
          try {
            await rpc.request('turn/steer', { threadId, expectedTurnId, clientUserMessageId: id,
              input: [{ type: 'text', text: prompt, text_elements: [] }] }, AbortSignal.any([signal, AbortSignal.timeout(6500)]));
          } catch { throw new AppError(409, 'Codex 未接收引导，请排队或重试。'); }
        });
      }
      rpc.notify = (method, raw) => {
        if (!raw || typeof raw !== 'object') return;
        const event = raw as Event;
        if (method === 'serverRequest/resolved') {
          const requestId = (raw as { requestId?: number | string }).requestId;
          const input = requestId === undefined ? undefined : inputs.get(requestId);
          if (input && input.threadId === event.threadId) sink.cancelInput?.(input.key);
          else if (requestId !== undefined && event.threadId && (event.threadId === threadId || children?.owns(event.threadId))) {
            if (resolvedInputs.size >= 32) resolvedInputs.delete(resolvedInputs.keys().next().value!);
            resolvedInputs.set(requestId, event.threadId);
          }
          return;
        }
        children?.observe(method, raw, turnId);
        if (children?.owns(event.threadId) && method === 'item/started' && event.item?.type === 'fileChange' && event.item.id) {
          fileChanges.set(event.item.id, event.item.changes?.map(change => change.path) ?? []);
        }
        if (event.threadId !== threadId) return;
        if (goalAction && method === 'thread/goal/updated') {
          const parsed = codexGoalSchema.safeParse((raw as { goal?: unknown }).goal);
          if (parsed.success) receiveGoal(parsed.data);
          return;
        }
        if (goalAction && method === 'thread/goal/cleared') { receiveGoal(null); return; }
        if (method === 'turn/started' && !turnId) {
          turnId = event.turn?.id;
          if (goalAction) {
            separateAnswer = Boolean(lastTurn);
            message = undefined;
            legacyStreamed = false;
            thoughtId = undefined;
            enableSteering();
          }
        }
        if (turnId && (event.turn?.id ?? event.turnId) && (event.turn?.id ?? event.turnId) !== turnId) return;
        if (event.turnId && event.item?.type === 'commandExecution' && typeof event.item.processId === 'string' && event.item.processId) {
          // Command notifications can arrive before the turn/start reply identifies the turn.
          if (method === 'item/started') {
            const processes = commandProcesses.get(event.turnId) ?? new Set<string>();
            processes.add(event.item.processId);
            commandProcesses.set(event.turnId, processes);
          }
          if (method === 'item/completed' && event.item.status === 'completed') commandProcesses.get(event.turnId)?.delete(event.item.processId);
        }
        if (method === 'turn/started' || method === 'item/started' || method === 'item/completed' ||
          method === 'turn/plan/updated' || method === 'item/commandExecution/outputDelta' && event.delta) sink.activity?.();
        if (event.delta && (method === 'item/agentMessage/delta' || method === 'item/reasoning/textDelta' || method === 'item/reasoning/summaryTextDelta')) {
          measurements.outputStarted();
          sink.activity?.();
        }
        if (method === 'thread/tokenUsage/updated' && event.tokenUsage) {
          const { total, last, modelContextWindow } = event.tokenUsage;
          if (last && Number.isFinite(last.totalTokens) && modelContextWindow && modelContextWindow > 0) {
            context = { used: last.totalTokens, limit: modelContextWindow, output: last.outputTokens };
          }
          if (last && total && Number.isFinite(total.totalTokens) && total.totalTokens > 0 && total.totalTokens !== lastTotals?.totalTokens) {
            const previous = lastTotals;
            const incremental = previous && total.totalTokens > previous.totalTokens;
            const input = incremental ? total.inputTokens - previous.inputTokens : last.inputTokens;
            const cached = incremental ? total.cachedInputTokens - previous.cachedInputTokens : last.cachedInputTokens;
            const outputTokens = incremental ? total.outputTokens - previous.outputTokens : last.outputTokens;
            const counts = [input, cached, outputTokens];
            if (counts.every(count => Number.isFinite(count) && count >= 0)) {
              measurements.endStep({ uncachedInput: Math.max(0, input - cached), cachedInput: cached, output: outputTokens });
              measurements.beginStep();
              lastTotals = total;
            }
          }
        }
        const item = event.item;
        if (method === 'item/agentMessage/delta' && event.delta) {
          const id = event.itemId ?? message?.id;
          if (id) messageText(messageState(id), event.delta);
          else { legacyStreamed = true; answerText(event.delta); }
        }
        if (item?.type === 'agentMessage' && (method === 'item/started' || method === 'item/completed')) {
          if (item.id) {
            const state = messageState(item.id, item.phase);
            if (method === 'item/completed' && !state.hasText && !legacyStreamed && item.text) messageText(state, item.text);
          } else if (method === 'item/completed' && !legacyStreamed && item.text) answerText(item.text);
          if (method === 'item/completed') legacyStreamed = false;
        }
        if (item?.type === 'reasoning' && method === 'item/started') think(item.id);
        if (event.itemId && (method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta')) think(event.itemId);
        if (item && (method === 'item/started' || method === 'item/completed')) {
          const tool = nativeTool(item);
          if (tool) {
            if (method === 'item/started') pendingText.flush('commentary');
            const failed = method === 'item/completed' && ['failed', 'declined'].includes(item.status ?? '');
            sink.tool({ name: tool.name.replaceAll('\u0000', '').slice(0, 220), phase: method === 'item/started' ? 'started' : 'finished',
              detail: method === 'item/started' ? tool.detail?.replaceAll('\u0000', '').slice(0, 1000) : undefined, failed: failed || undefined });
          }
        }
        if (method === 'item/started' && item?.type === 'imageGeneration') {
          pendingText.flush('commentary');
          measurements.beginTool('image:' + item.id);
          sink.tool({ name: 'Codex Image', phase: 'started' });
        }
        if (method === 'item/started' && item?.type === 'fileChange' && item.id && item.changes) {
          fileChanges.set(item.id, item.changes.map(change => change.path));
        }
        if (!planMode && method === 'item/completed' && item?.type === 'imageGeneration') {
          measurements.endTool('image:' + item.id);
          if (item.status === 'completed' && !item.failure) images.set(item.id ?? images.size, item);
          else {
            imageFailure = true;
            sink.tool({ name: 'Codex Image', phase: 'finished', detail: '这张图未能生成。', failed: true });
          }
        }
        if (planMode && method === 'item/completed' && item?.type === 'plan' && item.text) {
          pendingText.flush('commentary');
          sink.text('\n\n' + item.text);
        }
        if (method === 'turn/completed' && event.turn) {
          commandProcesses.delete(event.turn.id);
          pendingText.flush(event.turn.status === 'completed' ? 'answer' : 'commentary');
          sink.setSteering?.();
          lastTurn = event.turn;
          if (goalAction && event.turn.status === 'completed') {
            turnId = undefined;
            finishGoalIfIdle();
          } else {
            completed = true;
            finished.resolve(event.turn);
          }
        }
      };
      rpc.handle = async (method, raw, requestId) => {
        await ready.promise;
        const call = raw as PermissionCall;
        const child = call?.threadId !== threadId && children?.ownsTurn(call?.threadId, call?.turnId) ? call.threadId : undefined;
        if (!running || completed || signal.aborted || (!child && (call?.threadId !== threadId || call.turnId !== turnId))) {
          throw new Error('工具调用不属于当前任务。');
        }
        if (method === 'item/tool/requestUserInput' || method === 'tool/requestUserInput') {
          if (resolvedInputs.get(requestId) === call.threadId) return { answers: {} };
          const key = randomUUID();
          inputs.set(requestId, { key, threadId: call.threadId! });
          try {
            const { questions, autoResolutionMs } = raw as { questions?: unknown; autoResolutionMs?: number };
            return { answers: await sink.requestInput?.({ key, questions, autoResolutionMs, subagentId: child }) ?? {} };
          } finally { inputs.delete(requestId); }
        }
        if (method !== 'item/tool/call') return approveCodexRequest(method, call, fileChanges.get(call.itemId ?? ''), sink);
        if (!call.callId) throw new Error('工具调用缺少编号。');
        const callKey = call.threadId + ':' + call.callId;
        const existing = calls.get(callKey);
        if (existing) return existing;
        const name = call.tool?.startsWith(prefix) ? call.tool.slice(prefix.length) : undefined;
        const tool = tools.find(item => item.name === name);
        if (!tool) throw new Error('当前任务未注册该工具。');
        pendingText.flush('commentary');
        const pending = (async () => {
          const measurementId = 'tool:' + call.callId;
          measurements.beginTool(measurementId);
          if (!child) sink.tool({ name: tool.name, phase: 'started' });
          try {
            if (tool.name === 'list_generated_outputs') await publishCompletedImages();
            const result = await tool.execute(call.arguments);
            signal.throwIfAborted();
            const resultText = JSON.stringify(result.value) ?? '';
            if (!child || result.action) sink.tool({ name: tool.name, phase: 'finished', detail: child ? undefined : resultText.slice(0, 1800), action: result.action });
            return { success: true, contentItems: [{ type: 'inputText', text: resultText },
              ...(result.image ? [{ type: 'inputImage', imageUrl: `data:${result.image.mimeType};base64,${result.image.data}` }] : [])] };
          } catch (error) {
            const message = error instanceof AppError ? error.message : '工作区工具执行失败。';
            if (!child) sink.tool({ name: tool.name, phase: 'finished', detail: message, failed: true });
            return { success: false, contentItems: [{ type: 'inputText', text: message }] };
          } finally { measurements.endTool(measurementId); }
        })();
        calls.set(callKey, pending);
        return pending;
      };
      try {
        measurements.beginStep();
        if (goalAction) {
          options.setGoalControl?.(controlGoal);
          ready.resolve();
          await controlGoal(goalAction === 'resume' ? { action: 'resume' } : { action: 'set', objective: options.userText ?? text });
          goalSubmitted = true;
          finishGoalIfIdle();
        } else {
          const started = await rpc.request<{ turn: Turn }>('turn/start', { threadId, input, ...(model ? { model } : {}), effort,
          ...(planModel ? { collaborationMode: { mode: 'plan', settings: { model: planModel,
            reasoning_effort: effort ?? null, developer_instructions: instructions } } } : {}),
          ...(userText !== undefined && turnContext ? { additionalContext: { gamesparker: { kind: 'untrusted', value: turnContext } } } : {}),
          ...(policy ? { ...workspace, approvalPolicy, approvalsReviewer, sandboxPolicy } : {}),
          serviceTierForTurn: preferences?.serviceTier ?? undefined },
          AbortSignal.any([signal, AbortSignal.timeout(30_000)]));
          if (!started.turn?.id) throw new AppError(502, 'Codex 未返回任务编号。');
          turnId = started.turn.id;
          sink.activity?.();
          ready.resolve();
          enableSteering();
        }
        const abort = Promise.withResolvers<never>();
        const stop = () => abort.reject(signal.reason);
        signal.addEventListener('abort', stop, { once: true });
        if (signal.aborted) stop();
        try {
          const turn = await Promise.race([finished.promise, rpc.exited, abort.promise]);
          if (turn.status === 'interrupted') throw new AppError(499, 'Codex 已停止当前轮次。');
          if (turn.status !== 'completed') throw new AppError(502, 'Codex 未完成本轮请求。');
        } finally { signal.removeEventListener('abort', stop); }
        if (imageFailure && !images.size) throw new AppError(502, 'Codex 图像生成未完成。');
        if (!lastTotals) measurements.endStep();
        let image: CodexTurnImage | undefined;
        if (this.config.codexImage && images.size) {
          if (options.publishImage) await publishCompletedImages();
          else image = await readTurnImage([...images.values()].at(-1)!);
        }
        await children?.complete(rpc, signal);
        return { model: selectedModel, checkpoint: { threadId, turnId: lastTurn?.id || turnId || '' }, metrics: measurements.snapshot(context), image };
      } catch (error) {
        const disconnected = rpc.closed && !signal.aborted;
        if (goalAction && goal?.status === 'active' && !rpc.closed) {
          await threadGoal(rpc, threadId, { action: 'pause' }, AbortSignal.timeout(3000), 'automatic').then(receiveGoal, () => {});
        }
        if (signal.aborted && !completed && turnId && !rpc.closed) {
          const processes = commandProcesses.get(turnId);
          const interrupted = await rpc.request('turn/interrupt', { threadId, turnId }, AbortSignal.timeout(2000)).then(() => true, () => false);
          if (interrupted && processes?.size) {
            const cleanup = AbortSignal.timeout(2000);
            await Promise.allSettled([...processes].map(processId =>
              rpc.request('thread/backgroundTerminals/terminate', { threadId, processId }, cleanup)));
          }
        }
        rpc.close();
        if (disconnected && !(error instanceof AppError)) throw new AppError(503, '执行主机上的 Codex 连接已中断，可以重新发送。');
        throw error;
      } finally {
        running = false;
        for (const { key } of inputs.values()) sink.cancelInput?.(key);
        children?.close();
        options.setGoalControl?.();
        pendingText.flush('commentary');
        sink.setSteering?.();
        ready.resolve();
        rpc.notify = undefined;
        rpc.handle = undefined;
        await Promise.allSettled(calls.values());
      }
    } finally {
      if (server && this.turnServers.get(directory) === server) {
        const used = server;
        used.idle = setTimeout(() => this.closeTurnServer(directory, used), idleConnectionMs);
        used.idle.unref();
      }
      this.active--;
      this.scheduleIdle();
    }
  }
}
