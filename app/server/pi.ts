import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, createAgentSession, defineTool, parseSessionEntries } from '@earendil-works/pi-coding-agent';
import type { ReasoningLevel, WorkspaceAction } from '../shared/contracts.ts';
import { defaultApi, modelDefaultLevel, modelLevels } from '../shared/builtin-models.ts';
import { AppError } from './config.ts';
import { providerBaseUrl } from './model.ts';
import { retryProviderStream } from './provider-retry.ts';
import { TurnMeasurements } from './agent-metrics.ts';
import type { TurnSink, workspaceTools } from './agent-tools.ts';
import { bufferTurnText } from './agent-turn-text.ts';
import type { AgentStage } from './agent-stage.ts';
import type { ModelConfig } from './config.ts';
import { modelScopeInferenceUrl } from './studio-modelscope.ts';
import type { ChargeModel } from './trial-budget.ts';

// Original files and comment snapshots belong to each run. Retain conversation text
// without carrying image blocks into the next request to the single-image provider.
function withoutImageHistory(transcript: string, all = true) {
  const entries = parseSessionEntries(transcript);
  for (const entry of entries) {
    if (entry.type !== 'message') continue;
    const { message } = entry;
    if (((all && message.role === 'user') || (message.role === 'toolResult' &&
      (all || message.toolName === 'browser_screenshot' || message.toolName === 'browser_check_layout'))) && Array.isArray(message.content)) {
      message.content = message.content.filter(block => block.type !== 'image');
    }
  }
  return entries.map(entry => JSON.stringify(entry)).join('\n') + '\n';
}

export function forkPiTranscript(transcript: string, leaf: string, cwd: string) {
  const entries = parseSessionEntries(transcript);
  const header = entries[0];
  if (header?.type !== 'session') return undefined;
  const byId = new Map(entries.flatMap(entry => entry.type === 'session' ? [] : [[entry.id, entry] as const]));
  const branch = [];
  for (let id: string | null = leaf; id;) {
    const entry = byId.get(id);
    if (!entry) return undefined;
    branch.push(entry);
    byId.delete(id);
    id = entry.parentId;
  }
  return [{ ...header, id: randomUUID(), cwd, parentSession: undefined }, ...branch.reverse()]
    .map(entry => JSON.stringify(entry)).join('\n') + '\n';
}

export async function runPi(config: ModelConfig, stage: Pick<AgentStage, 'directory' | 'images' | 'validation' | 'candidate'>, prompt: string, signal: AbortSignal, sink: TurnSink,
  tools: ReturnType<typeof workspaceTools>, instructions: string, transcript: string | null, charge?: ChargeModel, selected?: ReasoningLevel | null) {
  const journal = join(stage.directory, 'pi-session.jsonl');
  const singleImage = config.maxReferences === 1;
  const api = config.api ?? defaultApi;
  const levels = modelLevels(config);
  const mapping = levels.find(row => row.level === (selected ?? modelDefaultLevel(config)));
  if (selected && !mapping) throw new AppError(400, '所选模型不支持该推理档位。');
  const effort = mapping?.level ?? 'off';
  const maxTokensField = new URL(config.url).hostname === 'api.openai.com' ? 'max_completion_tokens' : 'max_tokens';
  const thinkingLevelMap = Object.fromEntries(levels.map(row => [row.level, row.value]));
  // Pi treats null as an unavailable level. A configured off must still be selectable.
  if (mapping?.level === 'off' && mapping.value === null) delete thinkingLevelMap.off;
  if (transcript) await writeFile(journal, singleImage ? withoutImageHistory(transcript) : transcript, { mode: 0o600 });
  const agentDir = join(stage.directory, '.pi');
  const provider = 'gamesparker';
  // Pi provider config values support interpolation. Credentials from settings are literal.
  const providerKey = (config.key || 'local-inference').replaceAll('$', () => '$$').replace(/^!/, () => '$!');
  const modelRuntime = await ModelRuntime.create({ authPath: join(agentDir, 'auth.json'), modelsPath: null,
    modelsStorePath: join(agentDir, 'models-cache.json'), refreshOnCreate: false });
  modelRuntime.registerProvider(provider, {
    baseUrl: providerBaseUrl(config), api, apiKey: providerKey,
    models: [{
      id: config.model, name: config.model, input: config.input ?? ['text', 'image'], reasoning: Boolean(mapping),
      thinkingLevelMap,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, maxTokens: config.maxTokens ?? Math.min(4096, Math.floor(config.context / 4)),
      contextWindow: config.context,
      ...(api === defaultApi ? { compat: { supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: true,
        thinkingFormat: 'openai' as const, maxTokensField } }
        : api === 'anthropic-messages' && mapping ? { compat: { forceAdaptiveThinking: true } } : {}),
    }],
  });
  const model = modelRuntime.getModel(provider, config.model);
  if (!model) throw new Error('无法注册所选模型。');
  const settings = SettingsManager.inMemory({
    compaction: { enabled: !charge, reserveTokens: Math.min(4096, Math.floor(config.context / 4)),
      keepRecentTokens: Math.floor(config.context / 3) },
    retry: { enabled: false },
  });
  const resourceLoader = new DefaultResourceLoader({
    cwd: stage.directory, agentDir, settingsManager: settings,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true,
    agentsFilesOverride: () => ({ agentsFiles: [] }),
    appendSystemPromptOverride: base => [...base, instructions],
  });
  await resourceLoader.reload();
  let captured = false;
  const { session } = await createAgentSession({
    cwd: stage.directory, agentDir, modelRuntime, model, thinkingLevel: effort,
    sessionManager: SessionManager.open(journal, stage.directory, stage.directory), settingsManager: settings,
    resourceLoader, noTools: 'builtin', customTools: tools.map(tool => defineTool({
      name: tool.name, label: tool.label, description: tool.description, parameters: tool.schema,
      execute: async (_id, input) => {
        const result = await tool.execute(input);
        const image = model.input.includes('image') ? result.image : undefined;
        captured ||= Boolean(image);
        const value = result.image && !image ? { result: result.value, note: 'The selected model receives metadata without the image preview.' } : result.value;
        return { content: [{ type: 'text', text: JSON.stringify(value) }, ...(image ? [{ type: 'image' as const, ...image }] : [])],
          details: { action: result.action }, terminate: result.terminate };
      },
    })),
  });
  let limitError: unknown;
  const stream = session.agent.streamFunction;
  session.agent.streamFunction = async (model, context, options) => {
    signal.throwIfAborted();
    try { await charge?.('pi'); }
    catch (error) { limitError = error; throw error; }
    const start = () => stream(model, context, {
      ...options, maxRetries: 0,
      async onPayload(payload, activeModel) {
        const request = await options?.onPayload?.(payload, activeModel) ?? payload;
        const body = { ...(request as Record<string, unknown>) };
        if (api === defaultApi && (singleImage || config.maxTokens)) {
          body[maxTokensField] = Math.min(options?.maxTokens ?? activeModel.maxTokens, activeModel.maxTokens);
        }
        if (api === 'openai-responses' && effort === 'off' && mapping?.value === null) delete body.reasoning;
        if (api === 'google-generative-ai') {
          const params = body.config as Record<string, unknown> | undefined;
          body.config = { ...params, httpOptions: { ...(params?.httpOptions as object), retryOptions: { attempts: 1 } } };
        }
        return body;
      },
    });
    return charge ? start() : retryProviderStream(start, model, config.retry, signal);
  };
  const abort = () => { void session.abort().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  const measurements = new TurnMeasurements();
  const assistantText = bufferTurnText(sink);
  const unsubscribe = session.subscribe(event => {
    if (event.type === 'turn_start') {
      measurements.beginStep();
      sink.activity?.();
      sink.setSteering?.(async (_id, prompt) => {
        if (signal.aborted || !session.isStreaming || await session.steer(prompt) !== 'queued') {
          throw new AppError(409, '这一轮已结束，请排队或重新发送。');
        }
      });
    } else if (event.type === 'agent_end') {
      sink.setSteering?.();
    } else if (event.type === 'message_update') {
      const update = event.assistantMessageEvent;
      if (update.type === 'text_delta' || update.type === 'thinking_delta' || update.type === 'toolcall_delta' || update.type === 'toolcall_start') {
        measurements.outputStarted();
        sink.activity?.();
      }
      if (update.type === 'text_delta') assistantText.append(update.delta);
      if (update.type === 'thinking_start') {
        assistantText.flush('commentary');
        sink.thinking?.();
      }
    } else if (event.type === 'message_end' && event.message.role === 'assistant') {
      const { usage, stopReason } = event.message;
      assistantText.flush(stopReason === 'stop' || stopReason === 'length' ? 'answer' : 'commentary');
      if (stopReason !== 'aborted' && stopReason !== 'error') measurements.endStep(usage.totalTokens > 0 ? {
        uncachedInput: usage.input + usage.cacheWrite, cachedInput: usage.cacheRead, output: usage.output,
      } : undefined);
    } else if (event.type === 'tool_execution_start') {
      measurements.beginTool(event.toolCallId);
      sink.tool({ name: event.toolName, phase: 'started' });
    } else if (event.type === 'tool_execution_update') {
      sink.activity?.();
    } else if (event.type === 'tool_execution_end') {
      measurements.endTool(event.toolCallId);
      const { content, details } = event.result as { content: { type: string }[]; details?: { action?: WorkspaceAction } };
      sink.tool({ name: event.toolName, phase: 'finished', detail: JSON.stringify(content.filter(block => block.type === 'text')).slice(0, 1800),
        failed: event.isError || undefined, action: details?.action });
    }
  });
  try {
    const images = config.input && !config.input.includes('image') ? [] : await stage.images();
    signal.throwIfAborted();
    await session.prompt(prompt, { expandPromptTemplates: false, images: images.map(image => ({ type: 'image', ...image })) });
    if (limitError) throw limitError;
    signal.throwIfAborted();
    const validation = await stage.validation();
    if (validation && !validation.matched) {
      await session.prompt('候选仍未通过文件检查。请按已确定的规格修正候选并调用 validate_candidate 复检。实测结果：' +
        JSON.stringify({ actual: [validation.width, validation.height], expected: validation.expected, checks: validation.checks }),
      { expandPromptTemplates: false });
      if (limitError) throw limitError;
      signal.throwIfAborted();
    }
    const last = session.messages.at(-1);
    if (last?.role === 'assistant' && last.stopReason === 'error') {
      const message = last.errorMessage ?? '模型未能完成请求。';
      if (providerBaseUrl(config) === modelScopeInferenceUrl) {
        // Provider error bodies can echo private request data. Surface only the status.
        const status = message.match(/^([45]\d\d)(?:[ :]|$)/)?.[1];
        if (status === '401') throw new AppError(502, '魔搭推理未接受登录凭证（HTTP 401）。请重新连接魔搭账号后重试。');
        if (status === '403') throw new AppError(502, '魔搭拒绝调用推理 API（HTTP 403）。请检查账号的推理权限。');
        if (status === '429') throw new AppError(429, '魔搭推理触发调用限制（HTTP 429）。请检查账号额度或稍后重试。');
        if (status) throw new AppError(502, `魔搭推理请求失败（HTTP ${status}）。请检查模型配置或更换模型后重试。`);
        if (message === 'Stream ended without finish_reason') throw new AppError(502, '魔搭推理流在模型报告完成前中断。请重试。');
        throw new AppError(502, '魔搭推理连接中断或返回了无法读取的结果。请重试。');
      }
      throw new Error(message);
    }
    const candidate = await stage.candidate();
    if (candidate) sink.text('\n\n' + candidate.checks.join(' · ') + '。可以保存候选图。');
    const updated = await readFile(journal, 'utf8');
    const context = session.getContextUsage();
    const metrics = measurements.snapshot(context?.tokens == null ? undefined : {
      used: context.tokens, limit: context.contextWindow, estimated: true,
      output: last?.role === 'assistant' && last.usage.totalTokens > 0 ? last.usage.output : undefined,
    });
    return { transcript: singleImage || captured ? withoutImageHistory(updated, singleImage) : updated, leaf: session.sessionManager.getLeafId(), metrics };
  } finally {
    assistantText.flush('commentary');
    sink.setSteering?.();
    signal.removeEventListener('abort', abort);
    unsubscribe();
    session.dispose();
  }
}
