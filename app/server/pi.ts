import { join } from 'node:path';
import { Type } from 'typebox';
import { DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, createAgentSession, defineTool } from '@earendil-works/pi-coding-agent';
import type { AgentStage } from './agent-stage.ts';
import type { ModelConfig } from './config.ts';
import type { ToolEvent } from '../shared/contracts.ts';
import type { ChargeModel } from './trial-budget.ts';

export interface TurnSink {
  text(delta: string): void;
  tool(event: ToolEvent): void;
}

function piTools(stage: AgentStage) {
  const size = Type.Integer({ minimum: 1, maximum: stage.byteLimit === undefined ? 2048 : 1024 });
  const versionId = Type.String({ description: 'Exact versionId from the reference list' });
  const asText = (value: unknown, terminate = false) => ({
    content: [{ type: 'text' as const, text: JSON.stringify(value) }], details: value, terminate,
  });
  return [
    defineTool({
      name: 'get_asset_version', label: '读取指定版本', description: 'Read the exact referenced asset metadata and version comments.',
      parameters: Type.Object({ versionId }),
      execute: async (_id, input) => {
        const { version, comments, name } = stage.lookup(input.versionId);
        return asText({ name, width: version.width, height: version.height, sha256: version.sha256, ordinal: version.ordinal, comments });
      },
    }),
    defineTool({
      name: 'run_action', label: '处理图片', description: 'Create a PNG. Width and height are the final canvas including transparent padding. Preserve aspect and pixel-art edges.',
      parameters: Type.Object({ versionId, width: size, height: size, padding: Type.Integer({ minimum: 0, maximum: 256 }) }),
      execute: async (_id, input) => asText(await stage.resize(input.versionId, input.width, input.height, input.padding)),
    }),
    defineTool({
      name: 'validate_candidate', label: '检查 PNG', description: 'Check the actual PNG against the final specification. The first check fixes the target for this turn. Repair the output and recheck the same target on failure.',
      parameters: Type.Object({ width: size, height: size, requireTransparent: Type.Boolean(), padding: Type.Optional(Type.Integer({ minimum: 0, maximum: 256 })) }),
      execute: async (_id, input) => {
        const result = await stage.validate(input.width, input.height, input.requireTransparent, input.padding);
        return asText(result, result.matched);
      },
    }),
  ];
}

export async function runPi(config: ModelConfig, stage: AgentStage, prompt: string, signal: AbortSignal, sink: TurnSink, charge?: ChargeModel) {
  const agentDir = join(stage.directory, '.pi');
  const provider = 'gamesparker-qwen';
  const modelRuntime = await ModelRuntime.create({ authPath: join(agentDir, 'auth.json'), modelsPath: null,
    modelsStorePath: join(agentDir, 'models-cache.json'), refreshOnCreate: false });
  modelRuntime.registerProvider(provider, {
    baseUrl: config.url, api: 'openai-completions', apiKey: config.key || 'local-inference',
    models: [{
      id: config.model, name: config.model, input: ['text', 'image'], reasoning: false,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, maxTokens: Math.min(4096, config.context / 4),
      contextWindow: config.context, compat: { supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: false, maxTokensField: 'max_tokens' },
    }],
  });
  const model = modelRuntime.getModel(provider, config.model);
  if (!model) throw new Error('Configured Qwen model could not be registered.');
  const settings = SettingsManager.inMemory({ compaction: { enabled: false }, ...(charge ? { retry: { enabled: false } } : {}) });
  const resourceLoader = new DefaultResourceLoader({
    cwd: stage.directory, agentDir, settingsManager: settings,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true,
    agentsFilesOverride: () => ({ agentsFiles: [] }),
  });
  await resourceLoader.reload();
  const { session } = await createAgentSession({
    cwd: stage.directory, agentDir, modelRuntime, model, thinkingLevel: 'off',
    sessionManager: SessionManager.inMemory(stage.directory), settingsManager: settings,
    resourceLoader, noTools: 'builtin', customTools: piTools(stage),
  });
  let limitError: unknown;
  if (charge) {
    const stream = session.agent.streamFunction;
    session.agent.streamFunction = async (model, context, options) => {
      signal.throwIfAborted();
      try { await charge('pi'); }
      catch (error) { limitError = error; throw error; }
      return stream(model, context, { ...options, maxRetries: 0 });
    };
  }
  const abort = () => { void session.abort().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  const unsubscribe = session.subscribe(event => {
    if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') {
      sink.text(event.assistantMessageEvent.delta);
    } else if (event.type === 'tool_execution_start') {
      sink.tool({ name: event.toolName, phase: 'started' });
    } else if (event.type === 'tool_execution_end') {
      sink.tool({ name: event.toolName, phase: 'finished', detail: JSON.stringify(event.result).slice(0, 1800) });
    }
  });
  try {
    const images = await stage.images();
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
    if (last?.role === 'assistant' && last.stopReason === 'error') throw new Error(last.errorMessage ?? 'Qwen did not complete the request.');
    const candidate = await stage.candidate();
    if (candidate) sink.text('\n\n' + candidate.checks.join(' · ') + '。可以保存为草稿。');
  } finally {
    signal.removeEventListener('abort', abort);
    unsubscribe();
    session.dispose();
  }
}
