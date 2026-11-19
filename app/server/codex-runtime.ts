import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { promisify } from 'node:util';
import { CodexRpc, codexEnvironment, scopedCodexConfig } from './codex-rpc.ts';
import { imageFromThread, type CodexImageItem } from './codex-image.ts';
import { AppError, type Config } from './config.ts';
import type { AgentStage } from './agent-stage.ts';
import type { TurnSink, workspaceTools } from './agent-tools.ts';

const exec = promisify(execFile);
const prefix = 'gamesparker_';
type Tools = ReturnType<typeof workspaceTools>;
type Model = { id: string; model?: string; displayName?: string; isDefault?: boolean; hidden?: boolean };
type Thread = { thread: { id: string }; model?: string; sandbox?: { type?: string }; activePermissionProfile?: { id?: string } };
type Turn = { id: string; status: string; error?: { message?: string } };
type Event = { threadId?: string; turnId?: string; turn?: Turn; delta?: string; item?: CodexImageItem };
type ToolCall = { threadId?: string; turnId?: string; tool?: string; callId?: string; arguments?: unknown };

export class CodexRuntime {
  private connection?: Promise<CodexRpc>;
  private idle?: ReturnType<typeof setTimeout>;
  private active = false;
  private probes = 0;
  private config: Config;
  private root: string;

  constructor(config: Config, root: string) {
    this.config = config;
    this.root = root;
  }

  private async start() {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const rpc = new CodexRpc(this.config, this.root);
    try { await rpc.initialize('gamesparker'); }
    catch (error) { rpc.close(); throw error; }
    return rpc;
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
    if (this.active || this.probes) return;
    this.idle = setTimeout(() => this.close(), 10 * 60_000);
    this.idle.unref();
  }

  close() {
    clearTimeout(this.idle);
    const pending = this.connection;
    this.connection = undefined;
    void pending?.then(rpc => rpc.close(), () => {});
  }

  async probe() {
    this.probes++;
    try {
      await exec(this.config.codexBin, ['login', 'status'], { timeout: 4000, env: codexEnvironment(), windowsHide: true });
      const rpc = await this.server();
      const { data } = await rpc.request<{ data: Model[] }>('model/list', { limit: 100 });
      const models = data.filter(model => !model.hidden && model.id);
      return { current: models.find(model => model.isDefault)?.id ?? models[0]?.id,
        models: models.map(model => ({ id: model.id, name: model.displayName || model.id })) };
    } finally { this.probes--; this.scheduleIdle(); }
  }

  async run(options: { directory: string; stage: AgentStage; threadId?: string | null; model: string | null;
    text: string; resumeText: string; instructions: string; tools: Tools; signal: AbortSignal; sink: TurnSink;
    rememberThread(id: string): Promise<void> }) {
    const { directory, text, resumeText, instructions, model, tools, signal, sink } = options;
    this.active = true;
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const rpc = await this.server();
      signal.throwIfAborted();
      const settings = { cwd: directory, approvalPolicy: 'never', sandbox: 'read-only',
        ...(model ? { model } : {}), config: await scopedCodexConfig(rpc, directory, this.config.codexImage),
        developerInstructions: instructions };
      const dynamicTools = tools.map(tool => ({ type: 'function', name: prefix + tool.name,
        description: tool.description, inputSchema: tool.schema }));
      let opened: Thread | undefined;
      if (options.threadId) {
        try { opened = await rpc.request<Thread>('thread/resume', { ...settings, threadId: options.threadId }); }
        catch (error) {
          if (!/thread (?:not found|.*does not exist)|no rollout found|failed to (?:load|find).*rollout|not found.*thread/i.test(String(error))) throw error;
        }
      }
      const resumed = Boolean(opened);
      if (!opened) opened = await rpc.request<Thread>('thread/start', { ...settings, dynamicTools });
      if (opened.activePermissionProfile?.id ? opened.activePermissionProfile.id !== ':read-only' : opened.sandbox?.type !== 'readOnly') {
        throw new AppError(503, 'Codex 无法建立受限的工作区会话。');
      }
      const threadId = opened.thread.id;
      await options.rememberThread(threadId);
      const input: Array<Record<string, unknown>> = [{
        type: 'text', text: resumed ? resumeText : text, text_elements: [],
      }];
      for (const image of await options.stage.images()) input.push({ type: 'image', url: `data:${image.mimeType};base64,${image.data}` });
      const finished = Promise.withResolvers<Turn>();
      const ready = Promise.withResolvers<void>();
      let turnId: string | undefined;
      let output: CodexImageItem | undefined, imageFailure = false, streamed = false;
      const calls = new Map<string, Promise<unknown>>();
      let running = true;
      rpc.notify = (method, raw) => {
        if (!raw || typeof raw !== 'object') return;
        const event = raw as Event;
        if (event.threadId !== threadId) return;
        if (method === 'turn/started' && !turnId) turnId = event.turn?.id;
        if (turnId && (event.turn?.id ?? event.turnId) && (event.turn?.id ?? event.turnId) !== turnId) return;
        if (method === 'item/agentMessage/delta' && event.delta) { streamed = true; sink.text(event.delta); }
        if (method === 'item/started' && event.item?.type === 'imageGeneration') sink.tool({ name: 'Codex Image', phase: 'started' });
        if (method === 'item/completed' && event.item?.type === 'imageGeneration') {
          if (event.item.status === 'completed' && !event.item.failure) output = event.item;
          else imageFailure = true;
        }
        if (!streamed && method === 'item/completed' && event.item?.type === 'agentMessage' && event.item.text) sink.text(event.item.text);
        if (method === 'turn/completed' && event.turn) finished.resolve(event.turn);
      };
      rpc.handle = async (method, raw) => {
        await ready.promise;
        const call = raw as ToolCall;
        if (!running || signal.aborted || method !== 'item/tool/call' || call?.threadId !== threadId || call.turnId !== turnId || !call.callId) {
          throw new Error('工具调用不属于当前任务。');
        }
        const existing = calls.get(call.callId);
        if (existing) return existing;
        const name = call.tool?.startsWith(prefix) ? call.tool.slice(prefix.length) : undefined;
        const tool = tools.find(item => item.name === name);
        if (!tool) throw new Error('当前任务未注册该工具。');
        const pending = (async () => {
          sink.tool({ name: tool.name, phase: 'started' });
          try {
            const result = await tool.execute(call.arguments);
            signal.throwIfAborted();
            const resultText = JSON.stringify(result.value) ?? '';
            sink.tool({ name: tool.name, phase: 'finished', detail: resultText.slice(0, 1800), action: result.action });
            return { success: true, contentItems: [{ type: 'inputText', text: resultText }] };
          } catch (error) {
            const message = error instanceof AppError ? error.message : '工作区工具执行失败。';
            sink.tool({ name: tool.name, phase: 'finished', detail: message });
            return { success: false, contentItems: [{ type: 'inputText', text: message }] };
          }
        })();
        calls.set(call.callId, pending);
        return pending;
      };
      try {
        const started = await rpc.request<{ turn: Turn }>('turn/start', { threadId, input, ...(model ? { model } : {}) },
          AbortSignal.any([signal, AbortSignal.timeout(30_000)]));
        if (!started.turn?.id) throw new AppError(502, 'Codex 未返回任务编号。');
        turnId = started.turn.id;
        ready.resolve();
        const abort = Promise.withResolvers<never>();
        const stop = () => abort.reject(signal.reason);
        signal.addEventListener('abort', stop, { once: true });
        if (signal.aborted) stop();
        try {
          const turn = await Promise.race([finished.promise, rpc.exited, abort.promise]);
          if (turn.status !== 'completed') throw new AppError(502, 'Codex 未完成本轮请求。');
        } finally { signal.removeEventListener('abort', stop); }
        if (imageFailure && !output) throw new AppError(502, 'Codex 图像生成未完成。');
        return { model: model ?? opened.model ?? null,
          image: output && this.config.codexImage ? { bytes: await imageFromThread(output, threadId, rpc.environment),
            providerRef: output.id ?? turnId } : undefined };
      } catch (error) {
        if (signal.aborted && turnId && !rpc.closed) {
          await rpc.request('turn/interrupt', { threadId, turnId }, AbortSignal.timeout(2000)).catch(() => {});
        }
        rpc.close();
        throw error;
      } finally {
        running = false;
        ready.resolve();
        rpc.notify = undefined;
        rpc.handle = undefined;
        await Promise.allSettled(calls.values());
      }
    } finally {
      this.active = false;
      this.scheduleIdle();
    }
  }
}
