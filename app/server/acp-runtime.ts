import { access, mkdir, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { acpRunners, runnerNames } from '../shared/contracts.ts';
import type { AcpCapability, AcpRunner, AgentModel, AgentPermissionMode, AgentTokenUsage, AgentTurnMetrics } from '../shared/contracts.ts';
import { agentWorkingDirectory } from './agent-permissions.ts';
import type { AgentStage } from './agent-stage.ts';
import type { TurnSink, workspaceTools } from './agent-tools.ts';
import { bufferTurnText } from './agent-turn-text.ts';
import type { AgentSettings } from './agent-settings.ts';
import { TurnMeasurements } from './agent-metrics.ts';
import { AppError } from './config.ts';
import { installedDeepSeek } from './deepseek-desktop.ts';
import { RpcError, StdioRpc } from './codex-rpc.ts';
import { startAcpTools, workspaceMcpName } from './acp-tools.ts';

const programs = {
  claude: { bin: 'claude-agent-acp', variable: 'GAMESPARKER_CLAUDE_ACP_BIN', pkg: ['@agentclientprotocol', 'claude-agent-acp', 'dist', 'index.js'] },
  opencode: { bin: 'opencode', variable: 'GAMESPARKER_OPENCODE_BIN', pkg: ['opencode-ai', 'bin', 'opencode'] },
  'deepseek-harness': { bin: 'dsh', variable: 'GAMESPARKER_DSH_BIN', pkg: ['@deepseek-ai', 'dsh', 'lib', 'bin.js'] },
} as const;
const runtimeVariables = /^(path|pathext|home|user|logname|userprofile|systemroot|systemdrive|comspec|appdata|localappdata|tmpdir|temp|tmp|lang|lc_.*|xdg_.*|ssl_cert_(file|dir)|node_extra_ca_certs|https?_proxy|no_proxy|all_proxy|programfiles|programdata)$/i;
const providerVariables: Record<AcpRunner, RegExp> = {
  claude: /^(ANTHROPIC_|CLAUDE_|AWS_|GOOGLE_APPLICATION_CREDENTIALS|VERTEX_)/,
  opencode: /^(OPENCODE_|ANTHROPIC_|OPENAI_|DEEPSEEK_|GOOGLE_|GEMINI_|GROQ_|OPENROUTER_|MISTRAL_)/,
  'deepseek-harness': /^(DSH_|DEEPSEEK_|OPENAI_|ANTHROPIC_)/,
};
const windows = process.platform === 'win32';

async function launch(runner: AcpRunner, directory: string, permissionMode?: AgentPermissionMode, deepseekKey?: string, desktop = false) {
  const { bin, variable, pkg } = programs[runner];
  const override = process.env[variable];
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => runtimeVariables.test(key) || providerVariables[runner].test(key)));
  const bypass = [env.NO_PROXY ?? env.no_proxy, '127.0.0.1', 'localhost'].filter(Boolean).join(',');
  env.NO_PROXY = bypass; env.no_proxy = bypass;
  if (runner === 'deepseek-harness') {
    if (permissionMode) env.DSH_PERMISSION_MODE = permissionMode === 'full-access' ? 'danger-full-access' : 'workspace-write';
    if (desktop && !override && !process.env.GAMESPARKER_DSH_PROFILE) {
      const installed = await installedDeepSeek();
      if (installed) {
        const rpc = new StdioRpc(installed.command, installed.args, directory, { ...env, ELECTRON_RUN_AS_NODE: '1' }, runnerNames[runner], '2.0');
        return { rpc, model: installed.model };
      }
    }
    if (deepseekKey) env.DEEPSEEK_API_KEY = deepseekKey;
  }
  const toolHome = join(homedir(), '.local', 'share', 'gamesparker', 'agent-clis');
  const npmRoots = [join(toolHome, 'node_modules')];
  if (process.env.APPDATA) npmRoots.push(join(process.env.APPDATA, 'npm', 'node_modules'));
  const direct = (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)
    .concat(join(homedir(), '.local', 'bin'), join(toolHome, 'node_modules', '.bin'))
    .map(folder => join(folder, bin + (windows ? '.exe' : '')));
  const packagePaths = npmRoots.map(root => join(root, ...pkg) + (windows && runner === 'opencode' ? '.exe' : ''));
  const candidates = override ? [override] : [...direct, ...packagePaths];
  const verified = await Promise.all(candidates.map(async filename => {
    if (!isAbsolute(filename)) return false;
    await access(filename, /\.[cm]?js$/i.test(filename) ? constants.R_OK : constants.X_OK);
    return (await stat(filename)).isFile();
  }).map(check => check.catch(() => false)));
  const filename = candidates.find((_value, index) => verified[index]);
  if (!filename) throw new AppError(503, `执行主机上找不到 ${bin}。请安装程序或设置 ${variable}。`);
  const fromNode = /\.[cm]?js$/i.test(filename);
  if (fromNode && process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
  let args: string[] = [];
  if (runner === 'opencode') {
    args = ['acp'];
    env.OPENCODE_PERMISSION = JSON.stringify({ '*': permissionMode === 'full-access' ? 'allow' : 'ask', 'gamesparker_*': 'allow' });
  }
  if (runner === 'deepseek-harness') {
    const profile = process.env.GAMESPARKER_DSH_PROFILE || 'acp';
    if (!/^[\w-]{1,80}$/.test(profile)) throw new AppError(503, 'DeepSeek Harness 的 ACP profile 名称无效。');
    args = ['--profile', profile];
  }
  return { rpc: new StdioRpc(fromNode ? process.execPath : filename, fromNode ? [filename, ...args] : args,
    directory, env, runnerNames[runner], '2.0'), model: undefined };
}

type Initialize = {
  protocolVersion?: number;
  agentInfo?: { version?: string };
  agentCapabilities?: {
    loadSession?: boolean;
    promptCapabilities?: { image?: boolean };
    mcpCapabilities?: { http?: boolean };
    sessionCapabilities?: { resume?: object; close?: object; delete?: object };
  };
};
type Choice = { value: string; name: string };
type Select = { id: string; category?: string; type: string; currentValue?: string; options?: (Choice | { options: Choice[] })[] };
type Session = {
  sessionId?: string;
  configOptions?: Select[];
  models?: { currentModelId?: string; availableModels?: { modelId: string; name: string }[] };
};
type ToolUpdate = { toolCallId?: string; name?: string; title?: string; status?: string; kind?: string; rawInput?: unknown; locations?: { path?: string }[] };
type Update = ToolUpdate & {
  sessionUpdate?: string;
  content?: { type?: string; text?: string };
  used?: number; size?: number;
};
type PromptResult = { stopReason?: string; usage?: { inputTokens?: number; outputTokens?: number; cacheReadInputTokens?: number } };

async function initialize(rpc: StdioRpc, signal: AbortSignal) {
  const result = await rpc.request<Initialize>('initialize', {
    protocolVersion: 1, clientInfo: { name: 'gamesparker', title: 'GameSparker', version: '1.0.0' }, clientCapabilities: {},
  }, signal);
  if (result?.protocolVersion !== 1) throw new AppError(502, '此程序未建立兼容的 ACP v1 会话。');
  return result;
}

function option(session: Session, category: 'model' | 'effort') {
  return session.configOptions?.find(item => item.type === 'select' && (category === 'model'
    ? item.category === 'model' || item.id === 'model'
    : item.category === 'thought_level' || ['reasoning_effort', 'reasoning-effort', 'effort', 'thought_level'].includes(item.id)));
}

function choices(field?: Select) {
  return (field?.options ?? []).flatMap(entry => 'options' in entry ? entry.options : [entry])
    .filter(entry => typeof entry.name === 'string' && typeof entry.value === 'string' && entry.value.length <= 240)
    .map(({ value, name }) => ({ id: value, name }));
}

function catalog(session: Session) {
  const model = option(session, 'model');
  const effort = option(session, 'effort');
  const models: AgentModel[] = model ? choices(model) : (session.models?.availableModels ?? []).map(item => ({ id: item.modelId, name: item.name }));
  return { model: model?.currentValue ?? session.models?.currentModelId, models,
    reasoning: effort ? { options: choices(effort), current: effort.currentValue } : undefined };
}

async function selectModel(rpc: StdioRpc, session: Session, model: string | null | undefined, explicit: boolean, signal: AbortSignal) {
  if (!model) return session;
  const current = catalog(session);
  if (model === current.model) return session;
  if (!current.models.some(item => item.id === model)) {
    if (explicit) throw new AppError(400, '所选模型已不可用，请重新选择。');
    return session;
  }
  const field = option(session, 'model');
  if (field) {
    const updated = await rpc.request<Session>('session/set_config_option', { sessionId: session.sessionId, configId: field.id, value: model }, signal);
    return { ...session, configOptions: updated.configOptions ?? session.configOptions?.map(item => item === field ? { ...item, currentValue: model } : item) };
  }
  await rpc.request('session/set_model', { sessionId: session.sessionId, modelId: model }, signal);
  return { ...session, models: { ...session.models, currentModelId: model } };
}

function isAuthError(cause: unknown) {
  return cause instanceof RpcError && /auth(?:entication|orization)|log[ -]?in|credential|API.key|unauthorized|\b401\b/i.test(cause.message);
}

function statusError(runner: AcpRunner, cause: unknown, probing = false, desktop = false) {
  if (cause instanceof AppError) return cause;
  if (runner === 'deepseek-harness' && cause instanceof RpcError) {
    if (desktop && isAuthError(cause)) {
      return new AppError(503, '请在本机 DeepSeek Harness 检查账号登录和所选模型的凭据。');
    }
    if (/no API key|missing API key|API key.*(?:required|not configured)|no credentials/i.test(cause.message)) {
      return new AppError(503, '此执行主机缺少 DeepSeek API 密钥。请在「主机管理 → 智能体供应商 → DeepSeek Harness」配置。');
    }
    if (isAuthError(cause)) return new AppError(503, 'DeepSeek 拒绝了此执行主机的凭据。请检查保存的 API 密钥或主机上的 DSH 登录。');
    if (/insufficient balance|\b402\b/i.test(cause.message)) return new AppError(503, 'DeepSeek API 账户余额不足。');
  }
  if (isAuthError(cause)) return new AppError(503, `请在执行主机登录 ${runnerNames[runner]}，或检查该程序的模型凭据。`);
  if (cause instanceof Error && cause.name === 'TimeoutError') return new AppError(504, `${runnerNames[runner]} 响应超时。`);
  return new AppError(502, probing ? `${runnerNames[runner]} 未能建立会话。请检查 CLI 版本、模型和 ACP 配置。`
    : `${runnerNames[runner]} 未完成本轮回复。请检查主机上的模型与账号配置。`);
}

function usage(result: PromptResult): AgentTokenUsage | undefined {
  const { inputTokens, outputTokens, cacheReadInputTokens = 0 } = result.usage ?? {};
  if (typeof inputTokens !== 'number' || typeof outputTokens !== 'number' ||
      ![inputTokens, outputTokens, cacheReadInputTokens].every(number => Number.isFinite(number) && number >= 0)) return;
  return { uncachedInput: Math.max(0, inputTokens - cacheReadInputTokens), cachedInput: cacheReadInputTokens, output: outputTokens };
}

type Tools = ReturnType<typeof workspaceTools>;
function workspaceTool(title: string, tools: Tools) {
  return tools.some(({ name }) => title === `mcp__${workspaceMcpName}__${name}` || title === `${workspaceMcpName}_${name}`);
}

export class AcpRuntime {
  private probes = new Map<AcpRunner, { until: number; result: Promise<AcpCapability> }>();
  private readonly root: string;

  private readonly deepseekKey: () => string | undefined;
  private readonly desktop: boolean;

  constructor(root: string, deepseekKey: () => string | undefined = () => undefined, desktop = false) {
    this.root = root;
    this.deepseekKey = deepseekKey;
    this.desktop = desktop;
  }

  async capabilities(settings: AgentSettings) {
    const entries = await Promise.all(acpRunners.map(async id => [id, settings.providerEnabled(id)
      ? await this.probe(id) : { available: false, disabledByHost: true, detail: '此主机已停用该智能体。' }] as const));
    return Object.fromEntries(entries) as Record<AcpRunner, AcpCapability>;
  }

  probe(runner: AcpRunner, refresh = false) {
    const cached = this.probes.get(runner);
    if (!refresh && cached && cached.until > Date.now()) return cached.result;
    const result = this.inspect(runner, refresh && runner === 'deepseek-harness');
    // A failed model test should be reported to the caller without hiding the configured provider.
    if (refresh && runner === 'deepseek-harness') this.probes.delete(runner);
    else this.probes.set(runner, { until: Date.now() + 90_000, result });
    return result;
  }

  private async inspect(runner: AcpRunner, testModel = false): Promise<AcpCapability> {
    let rpc: StdioRpc | undefined;
    let version: string | undefined;
    try {
      const cwd = join(this.root, 'acp-check', runner);
      await mkdir(cwd, { recursive: true, mode: 0o700 });
      const signal = AbortSignal.timeout(testModel ? 25_000 : 16_000);
      const started = await launch(runner, cwd, undefined, runner === 'deepseek-harness' ? this.deepseekKey() : undefined, this.desktop);
      rpc = started.rpc;
      const info = await initialize(rpc, signal);
      version = info.agentInfo?.version;
      const capabilities = info.agentCapabilities;
      let session = await rpc.request<Session>('session/new', { cwd, mcpServers: [] }, signal);
      if (!session?.sessionId) throw new AppError(502, '智能体未返回会话编号。');
      let received = false;
      try {
        session = await selectModel(rpc, session, started.model, false, signal);
        if (testModel) {
          rpc.handle = async method => {
            if (method === 'session/request_permission') return { outcome: { outcome: 'cancelled' } };
            throw new Error('连接测试仅支持模型回复。');
          };
          rpc.notify = (method, raw) => {
            const event = raw as { sessionId?: string; update?: Update };
            received ||= method === 'session/update' && event?.sessionId === session.sessionId &&
              event.update?.sessionUpdate === 'agent_message_chunk' && Boolean(event.update.content?.text);
          };
          const result = await rpc.request<PromptResult>('session/prompt', { sessionId: session.sessionId,
            prompt: [{ type: 'text', text: 'Reply with OK. Do not use tools.' }] }, signal);
          if (!received || !result.stopReason || result.stopReason === 'refusal' || result.stopReason === 'cancelled') {
            throw new AppError(502, 'DeepSeek Harness 会话已建立，但模型未返回有效回复。');
          }
        }
      } finally {
        if (capabilities?.sessionCapabilities?.close) {
          await rpc.request('session/close', { sessionId: session.sessionId }, AbortSignal.timeout(1800)).catch(() => {});
        }
        if (capabilities?.sessionCapabilities?.delete) {
          await rpc.request('session/delete', { sessionId: session.sessionId }, AbortSignal.timeout(1800)).catch(() => {});
        }
      }
      return { available: true, detail: testModel ? '已收到模型回复。' : '已建立 ACP 会话。', version, ...catalog(session),
        input: capabilities?.promptCapabilities?.image ? ['text', 'image'] : ['text'] };
    } catch (cause) {
      return { available: false, version, detail: statusError(runner, cause, true, this.desktop).message };
    } finally { rpc?.close(); }
  }

  async run(runner: AcpRunner, options: { conversationId: string; sessionId?: string; instructions: string;
    text: string; resumeText: string; images(): ReturnType<AgentStage['images']>; model?: string | null; effort?: string | null;
    permissionMode?: AgentPermissionMode; projectDirectory?: string;
    signal: AbortSignal; sink: TurnSink; tools: Tools }) {
    const { signal, sink, tools, permissionMode } = options;
    const cwd = await agentWorkingDirectory(join(this.root, 'acp-sessions', options.conversationId, runner), permissionMode ? options.projectDirectory : undefined);
    signal.throwIfAborted();
    const { rpc, model: inheritedModel } = await launch(runner, cwd, permissionMode, runner === 'deepseek-harness' ? this.deepseekKey() : undefined, this.desktop);
    const timing = new TurnMeasurements();
    const assistantText = bufferTurnText(sink);
    let thinking = false;
    let bridge: Awaited<ReturnType<typeof startAcpTools>> | undefined;
    let sessionId: string | undefined;
    let closeSession = false;
    let context: AgentTurnMetrics['context'];
    const toolCalls = new Map<string, { title: string; finished: boolean; workspace: boolean }>();
    const notifyCancel = () => { if (sessionId) rpc.send({ method: 'session/cancel', params: { sessionId } }); };
    signal.addEventListener('abort', notifyCancel, { once: true });
    try {
      const startup = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
      const { agentCapabilities: capability } = await initialize(rpc, startup);
      closeSession = !!capability?.sessionCapabilities?.close;
      if (capability?.mcpCapabilities?.http && tools.length) bridge = await startAcpTools(tools, signal, sink, timing);
      const params = { cwd, mcpServers: bridge ? [bridge.config] : [] };
      let session: Session | undefined;
      const restore = capability?.sessionCapabilities?.resume ? 'session/resume' : capability?.loadSession ? 'session/load' : undefined;
      if (options.sessionId && restore) {
        try {
          const state = await rpc.request<Session>(restore, { ...params, sessionId: options.sessionId }, startup);
          session = { ...state, sessionId: options.sessionId };
        } catch (cause) {
          startup.throwIfAborted();
          if (isAuthError(cause) || rpc.closed) throw cause;
          // The user may have cleared or moved the native session since the previous turn.
        }
      }
      const resumed = Boolean(session);
      session ??= await rpc.request<Session>('session/new', params, startup);
      sessionId = session.sessionId;
      if (!sessionId) throw new AppError(502, '智能体未返回会话编号。');
      session = await selectModel(rpc, session, options.model ?? inheritedModel, Boolean(options.model), startup);
      if (options.effort) {
        const effort = option(session, 'effort');
        if (!effort || !choices(effort).some(item => item.id === options.effort)) throw new AppError(400, '所选推理档位已变更，请重新选择。');
        if (effort.currentValue !== options.effort) {
          await rpc.request('session/set_config_option', { sessionId, configId: effort.id, value: options.effort }, startup);
        }
      }
      rpc.handle = async (method, raw) => {
        if (method !== 'session/request_permission') throw new Error('此客户端未声明该功能。');
        const request = raw as { sessionId?: string; toolCall?: ToolUpdate; options?: { kind?: string; optionId?: string }[] };
        if (signal.aborted || request?.sessionId !== sessionId) return { outcome: { outcome: 'cancelled' } };
        const tool = request.toolCall;
        const name = tool?.name ?? tool?.title ?? '';
        const workspace = Boolean(bridge && (workspaceTool(name, tools) || toolCalls.get(tool?.toolCallId ?? '')?.workspace));
        const once = request.options?.find(item => item.kind === 'allow_once' && item.optionId);
        const declined = request.options?.find(item => item.kind === 'reject_once');
        const detail = [typeof tool?.rawInput === 'string' ? tool.rawInput : JSON.stringify(tool?.rawInput, null, 2),
          ...(tool?.locations ?? []).map(location => location.path)].filter(Boolean).join('\n');
        const confirmed = once && (workspace || permissionMode === 'full-access' ||
          await sink.approve?.({ title: (tool?.title || name || '工具调用').slice(0, 200), detail, cwd }));
        const selected = confirmed && !signal.aborted ? once : declined;
        return { outcome: selected?.optionId ? { outcome: 'selected', optionId: selected.optionId } : { outcome: 'cancelled' } };
      };
      rpc.notify = (method, raw) => {
        if (method !== 'session/update' || signal.aborted) return;
        const event = raw as { sessionId?: string; update?: Update };
        const update = event.update;
        if (event.sessionId !== sessionId || !update) return;
        if (update.sessionUpdate === 'agent_message_chunk' || update.sessionUpdate === 'agent_thought_chunk') {
          if (update.content?.type !== 'text' || !update.content.text) return;
          timing.outputStarted();
          sink.activity?.();
          if (update.sessionUpdate === 'agent_message_chunk') {
            thinking = false;
            assistantText.append(update.content.text);
          } else if (!thinking) {
            assistantText.flush('commentary');
            thinking = true;
            sink.thinking?.();
          }
        } else if (update.sessionUpdate === 'usage_update' && typeof update.used === 'number' && update.size && update.size > 0) {
          context = { used: update.used, limit: update.size };
        } else if (update.toolCallId && (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update')) {
          sink.activity?.();
          const id = update.toolCallId;
          let call = toolCalls.get(id);
          if (!call) {
            assistantText.flush('commentary');
            thinking = false;
            const title = (update.title || '工具调用').slice(0, 120);
            call = { title, finished: false, workspace: workspaceTool(update.name ?? '', tools) };
            toolCalls.set(id, call);
            if (!call.workspace) { timing.beginTool(id); sink.tool({ name: title, phase: 'started' }); }
          }
          if (!call.finished && ['completed', 'failed'].includes(update.status ?? '')) {
            call.finished = true;
            if (!call.workspace) {
              timing.endTool(id);
              sink.tool({ name: call.title, phase: 'finished', detail: update.status === 'failed' ? '工具执行失败' : undefined });
            }
          }
        }
      };
      const text = resumed ? options.resumeText : options.text;
      const instructions = bridge ? options.instructions : permissionMode
        ? '当前会话可以使用所选权限允许的原生工具。素材库工具在此会话中不可用。'
        : '当前智能体只提供会话能力。只能根据收到的内容回答，不能执行素材库操作。';
      const prompt = [{ type: 'text', text: instructions + '\n\n' + text }];
      const images = capability?.promptCapabilities?.image ? await options.images() : [];
      timing.beginStep();
      const result = await rpc.request<PromptResult>('session/prompt', { sessionId, prompt: [...prompt,
        ...images.map(image => ({ type: 'image', mimeType: image.mimeType, data: image.data }))] }, signal);
      signal.throwIfAborted();
      if (!result?.stopReason || result.stopReason === 'refusal') throw new AppError(502, '执行主机上的智能体未返回有效回复。');
      if (result.stopReason === 'cancelled') throw new AppError(499, '智能体已取消本轮回复。');
      assistantText.flush('answer');
      timing.endStep(usage(result));
      const selection = catalog(session);
      const chosen = options.model ?? selection.model;
      return { sessionId, model: selection.models.find(model => model.id === chosen)?.name ?? chosen ?? null, metrics: timing.snapshot(context) };
    } catch (cause) {
      signal.throwIfAborted();
      throw statusError(runner, cause, false, this.desktop);
    } finally {
      assistantText.flush('commentary');
      signal.removeEventListener('abort', notifyCancel);
      if (sessionId && closeSession && !rpc.closed) {
        await rpc.request('session/close', { sessionId }, AbortSignal.timeout(1200)).catch(() => {});
      }
      rpc.close();
      bridge?.close();
    }
  }
}
