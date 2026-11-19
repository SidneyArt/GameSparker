import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, createAgentSession, defineTool, parseSessionEntries } from '@earendil-works/pi-coding-agent';
import type { WorkspaceAction } from '../shared/contracts.ts';
import type { TurnSink, workspaceTools } from './agent-tools.ts';
import type { AgentStage } from './agent-stage.ts';
import type { ModelConfig } from './config.ts';
import type { ChargeModel } from './trial-budget.ts';

// Original files and comment snapshots belong to each run. Retain conversation text
// without carrying image blocks into the next request to the single-image provider.
function withoutImageHistory(transcript: string) {
  const entries = parseSessionEntries(transcript);
  for (const entry of entries) {
    if (entry.type !== 'message') continue;
    const { message } = entry;
    if ((message.role === 'user' || message.role === 'toolResult') && Array.isArray(message.content)) {
      message.content = message.content.filter(block => block.type !== 'image');
    }
  }
  return entries.map(entry => JSON.stringify(entry)).join('\n') + '\n';
}

export async function runPi(config: ModelConfig, stage: AgentStage, prompt: string, signal: AbortSignal, sink: TurnSink,
  tools: ReturnType<typeof workspaceTools>, instructions: string, transcript: string | null, charge?: ChargeModel) {
  const journal = join(stage.directory, 'pi-session.jsonl');
  const singleImage = config.maxReferences === 1;
  if (transcript) await writeFile(journal, singleImage ? withoutImageHistory(transcript) : transcript, { mode: 0o600 });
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
  const settings = SettingsManager.inMemory({
    compaction: { enabled: !charge, reserveTokens: Math.min(4096, Math.floor(config.context / 4)),
      keepRecentTokens: Math.floor(config.context / 3) },
    ...(charge ? { retry: { enabled: false } } : {}),
  });
  const resourceLoader = new DefaultResourceLoader({
    cwd: stage.directory, agentDir, settingsManager: settings,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true,
    agentsFilesOverride: () => ({ agentsFiles: [] }),
    appendSystemPromptOverride: base => [...base, instructions],
  });
  await resourceLoader.reload();
  const { session } = await createAgentSession({
    cwd: stage.directory, agentDir, modelRuntime, model, thinkingLevel: 'off',
    sessionManager: SessionManager.open(journal, stage.directory, stage.directory), settingsManager: settings,
    resourceLoader, noTools: 'builtin', customTools: tools.map(tool => defineTool({
      name: tool.name, label: tool.label, description: tool.description, parameters: tool.schema,
      execute: async (_id, input) => {
        const result = await tool.execute(input);
        return { content: [{ type: 'text', text: JSON.stringify(result.value) }],
          details: { action: result.action }, terminate: result.terminate };
      },
    })),
  });
  let limitError: unknown;
  if (charge || singleImage) {
    const stream = session.agent.streamFunction;
    session.agent.streamFunction = async (model, context, options) => {
      signal.throwIfAborted();
      try { await charge?.('pi'); }
      catch (error) { limitError = error; throw error; }
      return stream(model, context, {
        ...options,
        ...(charge ? { maxRetries: 0 } : {}),
        ...(singleImage ? {
          async onPayload(payload, activeModel) {
            const request = await options?.onPayload?.(payload, activeModel) ?? payload;
            // vLLM clamps output to its measured room. Pi's generic safety margin
            // can leave just one output token before this model is actually full.
            return { ...(request as Record<string, unknown>), max_tokens: Math.min(options?.maxTokens ?? activeModel.maxTokens, activeModel.maxTokens) };
          },
        } : {}),
      });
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
      const { content, details } = event.result as { content: unknown; details?: { action?: WorkspaceAction } };
      sink.tool({ name: event.toolName, phase: 'finished', detail: JSON.stringify(content).slice(0, 1800), action: details?.action });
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
    const updated = await readFile(journal, 'utf8');
    return singleImage ? withoutImageHistory(updated) : updated;
  } finally {
    signal.removeEventListener('abort', abort);
    unsubscribe();
    session.dispose();
  }
}
