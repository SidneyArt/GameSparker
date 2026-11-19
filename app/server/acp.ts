import { spawn, execFile } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ClientApp, PROTOCOL_VERSION, ndJsonStream } from '@agentclientprotocol/sdk';
import type { ContentBlock, InitializeResponse, NewSessionResponse } from '@agentclientprotocol/sdk';
import type { Config } from './config.ts';
import { AppError } from './config.ts';
import type { AgentStage } from './agent-stage.ts';
import type { TurnSink } from './pi.ts';

const exec = promisify(execFile);
const adapter = fileURLToPath(new URL('../node_modules/@agentclientprotocol/codex-acp/dist/index.js', import.meta.url));
const mcp = fileURLToPath(new URL('./agent-mcp.ts', import.meta.url));
const assetTools = new Set(['get_asset_version', 'run_action', 'validate_candidate'].map(name => `mcp.gamesparker.${name}`));

export function codexEnvironment() {
  const allowed = new Set(['HOME', 'USER', 'LOGNAME', 'PATH', 'LANG', 'LC_ALL', 'TMPDIR', 'CODEX_HOME', 'XDG_CONFIG_HOME', 'XDG_RUNTIME_DIR', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'SystemRoot', 'USERPROFILE', 'TEMP']);
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.has(key)));
}

function connect(config: Config, directory: string, sink?: TurnSink) {
  const child = spawn(config.acpBin || process.execPath, config.acpBin ? [] : [adapter], {
    cwd: directory, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    env: {
      ...codexEnvironment(), CODEX_PATH: config.codexBin, NO_BROWSER: '1', INITIAL_AGENT_MODE: 'read-only',
      CODEX_CONFIG: JSON.stringify({
        approval_policy: 'never', sandbox_mode: 'read-only', web_search: 'disabled',
        'features.shell_tool': false, 'features.unified_exec': false, 'features.shell_snapshot': false,
        'features.multi_agent': false, 'features.multi_agent_v2': false, 'features.code_mode': false, 'features.plugins': false,
        'features.image_generation': false,
        project_root_markers: [], notify: [],
      }),
    },
  });
  child.stderr.resume();
  const tools = new Map<string, string>();
  // Approve only tool approvals tied to this session's explicit GameSparker MCP server.
  const app = new ClientApp()
    .onRequest('session/request_permission', ({ params }) => {
      const tool = tools.get(params.toolCall.toolCallId);
      if (params._meta?.is_mcp_tool_approval === true && tool && (assetTools.has(tool) ||
        (config.codexImage && tool === 'mcp.gamesparker.generate_image'))) {
        const allow = params.options.find(option => option.kind === 'allow_once');
        if (allow) return { outcome: { outcome: 'selected', optionId: allow.optionId } };
      }
      return { outcome: { outcome: 'cancelled' } };
    })
    .onNotification('session/update', ({ params: { update } }) => {
      if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') sink?.text(update.content.text);
      if (update.sessionUpdate === 'tool_call') {
        tools.set(update.toolCallId, update.title);
        sink?.tool({ name: update.title, phase: 'started' });
      }
      if (update.sessionUpdate === 'tool_call_update' && (update.status === 'completed' || update.status === 'failed')) {
        const content = JSON.stringify(update.rawOutput ?? update.content ?? update.status);
        sink?.tool({ name: tools.get(update.toolCallId) ?? update.title ?? update.toolCallId, phase: 'finished', detail: content.slice(0, 1800) });
      }
    });
  const stream = ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>, { maxMessageBytes: 26 * 1024 ** 2 });
  const connection = app.connect(stream);
  child.on('error', error => connection.close(error));
  child.on('exit', (code, signal) => connection.close(new Error(`Codex ACP ended (${code ?? signal}).`)));
  return { connection, close: () => { connection.close(); if (child.exitCode === null) child.kill(); } };
}

const initialize = { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {}, clientInfo: { name: 'gamesparker', version: '1.0.0' } };

function modelOptions(session: NewSessionResponse) {
  const option = session.configOptions?.find(option => option.category === 'model');
  if (option?.type !== 'select') return null;
  const options = option.options.flatMap(item => 'options' in item ? item.options : [item]);
  return { id: option.id, current: option.currentValue, models: options.map(({ value, name }) => ({ id: value, name })) };
}

export async function probeCodex(config: Config, directory: string) {
  await exec(config.codexBin, ['login', 'status'], { timeout: 4000, env: codexEnvironment(), windowsHide: true });
  const process = connect(config, directory);
  try {
    const result = await process.connection.agent.request<InitializeResponse>('initialize', initialize, { cancellationSignal: AbortSignal.timeout(7000), stopWaitingOnCancel: true });
    if (result.protocolVersion !== PROTOCOL_VERSION) return null;
    const session = await process.connection.agent.request('session/new', { cwd: directory, mcpServers: [] },
      { cancellationSignal: AbortSignal.timeout(12_000), stopWaitingOnCancel: true });
    return { selection: modelOptions(session) };
  } finally {
    process.close();
  }
}

export async function runCodex(config: Config, stage: AgentStage, text: string, signal: AbortSignal, sink: TurnSink, requestedModel: string | null) {
  const processHandle = connect(config, stage.directory, sink);
  const { agent } = processHandle.connection;
  let sessionId: string | undefined;
  const cancel = () => {
    if (sessionId) void agent.notify('session/cancel', { sessionId }).catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const handshake = await agent.request<InitializeResponse>('initialize', initialize, { cancellationSignal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), stopWaitingOnCancel: true });
    if (handshake.protocolVersion !== PROTOCOL_VERSION) throw new Error('Unsupported Codex ACP protocol version.');
    const session = await agent.request('session/new', {
      cwd: stage.directory, mcpServers: [{ name: 'gamesparker', command: process.execPath,
        args: [mcp, stage.directory, ...(config.codexImage ? ['--image-generation'] : [])], env: [] }],
    }, { cancellationSignal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]), stopWaitingOnCancel: true });
    sessionId = session.sessionId;
    const selection = modelOptions(session);
    if (requestedModel && !selection?.models.some(model => model.id === requestedModel)) {
      throw new AppError(409, '所选 Codex 模型已不可用，请重新选择。');
    }
    if (requestedModel && selection && requestedModel !== selection.current) {
      const updated = await agent.request('session/set_config_option', {
        sessionId, configId: selection.id, value: requestedModel,
      }, { cancellationSignal: signal, stopWaitingOnCancel: true });
      if (updated.configOptions.find(option => option.id === selection.id && option.type === 'select')?.currentValue !== requestedModel) {
        throw new AppError(502, 'Codex 未切换到所选模型。');
      }
    }
    const images = await stage.images();
    if (images.length && !handshake.agentCapabilities?.promptCapabilities?.image) throw new Error('The ACP adapter cannot receive image references.');
    const prompt: ContentBlock[] = [{ type: 'text', text }, ...images.map(image => ({ type: 'image' as const, ...image }))];
    const result = await agent.request('session/prompt', { sessionId, prompt }, { cancellationSignal: signal, stopWaitingOnCancel: true });
    if (result.stopReason !== 'end_turn') throw new Error(`Codex turn ended with ${result.stopReason}.`);
    return requestedModel ?? selection?.current ?? null;
  } finally {
    signal.removeEventListener('abort', cancel);
    processHandle.close();
  }
}
