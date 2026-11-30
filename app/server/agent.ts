import { generatedAssets } from './agent-generated-assets.ts';
import { conversationHistory, historyRuns, visibleHistoryRuns } from './agent-history.ts';
import { assetSizePolicy, unlimitedAssetBytes } from './asset-size-policy.ts';
import { blenderAssetData, decodeBlenderResult, listBlenderInputs, probeBlender, probeHostedBlender, runBlender } from './blender.ts';
import { inspectMedia, modelSceneTerms } from './media.ts';
import { validProjectNamePart } from '../shared/project-paths.ts';
import type { BlenderFileFormat, BlenderModel, BlenderOverwriteTarget, BlenderSavedFiles, BuiltinPluginId, Project, ProjectLocation } from '../shared/contracts.ts';
import { currentSavedPath, saveBlenderAssets, saveBlenderFiles } from './library.ts';
import { remoteImageService } from './host-model-runtime.ts';
import { copyCandidateNotes, visualImage } from './visual-annotations.ts';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type pg from 'pg';
import { isAcpRunner, isBuiltinRunner, maxAgentReferenceBytes, maxAgentReferences, outputQuery, projectRunsOnDesktop, projectUsesVersions, runnerNames, runnerPermissionModes, supportsPlanMode } from '../shared/contracts.ts';
import type { AcpRunner, AgentPermissionMode, CodexGoal, GoalChange, ReasoningLevel } from '../shared/contracts.ts';
import { modelLevels } from '../shared/builtin-models.ts';
import type { AgentRun, AgentSubagentHistory, AgentTurnMetrics, AgentWorkEntry, Candidate, CandidateReference, CodexPreferences, Conversation, ConversationQuote, ImageGeneration, ImageTask, MarkdownQuote, MarkdownSelection, Reference, ReferenceSnapshot, Runner, ToolEvent } from '../shared/contracts.ts';
import { formatForFilename, imageMimes, mediaKind } from '../shared/media.ts';
import { prepareAttachments, readRunAttachment } from './agent-attachments.ts';
import type { AttachmentInput } from './agent-attachments.ts';
import { AgentBrowsers } from './agent-browser.ts';
import { DesktopAgents, desktopAgentUnavailable } from './desktop-agent.ts';
import { projectExecutionPath, TurnApprovals } from './agent-permissions.ts';
import { TurnInputs } from './agent-input.ts';
import { agentSessionActivity } from '../shared/agent-activity.ts';
import { mergeSubagents } from '../shared/agent-progress.ts';
import { requireProject } from './access.ts';
import { agentRepository } from './agent-library-operations.ts';
import type { AgentRepositoryQuery } from './host-directory.ts';
import { AppError } from './config.ts';
import type { Config, ModelConfig } from './config.ts';
import type { Executor } from './database.ts';
import { transaction } from './database.ts';
import { loadVersion, projectAssetCount, refreshHostCatalog, saveAsset, saveImage, snapshotReferences } from './library.ts';
import { originalImageName, sha256 } from './files.ts';
import type { FileObjects } from './files.ts';
import { AgentStage, attachmentAnnotationContext, conversationQuoteContext, markdownQuoteContext, stageSize, turnContext, turnPrompt, workspaceInstructions } from './agent-stage.ts';
import { connectionRevision } from './agent-settings.ts';
import type { AgentSettings } from './agent-settings.ts';
import { remoteAgentCapabilities, remoteAgentDestination, remoteAgentRevision, remoteBuiltinModel } from './agent-host.ts';
import type { RemoteAgentDescription, RemoteRunProfile } from './agent-host.ts';
import { RemoteAgentTransport } from './remote-agent-transport.ts';
import { CodexRuntime, codexGoalSchema } from './codex-runtime.ts';
import type { StudioSkills } from './studio-skills.ts';
import { maxTurnSubagents, subagentSnapshot } from './codex-subagents.ts';
import { AcpRuntime } from './acp-runtime.ts';
import type { CodexCheckpoint, CodexTurnImage } from './codex-runtime.ts';
import { decodeImageBytes } from './codex-image.ts';
import type { SteerTurn, TurnSink } from './agent-tools.ts';
import { recordConversationImage, recordImageOutput, runCodexChatImage, runImageTask, runLocalChatImage } from './image-task.ts';
import { appendOutputs, findOutput, outputDirectory, outputFields, outputFor, readOutputFile, savedAssetFields, selectOutput, updateOutputField } from './agent-outputs.ts';
import type { LibraryPublishScope } from './agent-library-save.ts';
import type { CandidateKind } from '../shared/visual-annotations.ts';
import { chargeTrialModel, reserveTrialRun } from './trial-budget.ts';
import type { ModelCallKind } from './trial-budget.ts';
import { imageTaskTimeout, interactiveTurnIdleTimeout, interactiveTurnTimeout, shortAgentRunTimeout, watchAgentRun } from './agent-deadline.ts';

const localReferenceLimit = '所选模型每轮支持一张原图引用。';
const conversationFields = `id,title,runner,builtin_model AS "builtinModel",builtin_level AS "builtinLevel",
  codex_model AS "codexModel",codex_preferences AS "codexPreferences",acp_model AS "acpModel",acp_effort AS "acpEffort",
  permission_mode AS "permissionMode",plan_mode AS "planMode",codex_goal AS goal,draft,archived,updated_at AS "updatedAt"`;
const runFields = `r.id, r.conversation_id AS "conversationId",r.runner,r.state AS status,r.prompt,r.requested_plugin AS plugin,
  r.queued_by_user AS "queuedByUser",r.steering,r.codex_goal_action AS "goalAction",
  r.plan_mode AS "planMode",r.requested_skill AS "skillId",r.references_snapshot AS references,r.markdown_quote AS "markdownQuote",
  r.conversation_quotes AS "conversationQuotes",r.image_task AS "imageTask",r.image_generation AS "imageGeneration",r.model,r.builtin_model AS "builtinModel",r.builtin_level AS "builtinLevel",
  r.permission_mode AS "permissionMode",r.answer,r.tools,r.work,r.subagents,r.candidate,r.html_game AS "htmlGame",r.blender_model AS "blenderModel",
  r.error,r.metrics,r.started_at AS "startedAt",r.completed_at AS "completedAt",r.created_at AS "createdAt",r.updated_at AS "updatedAt",${outputFields},${savedAssetFields}`;

function checkRunnerPermission(runner: Runner, mode: AgentPermissionMode) {
  if (!runnerPermissionModes(runner).includes(mode)) throw new AppError(400, '当前 Agent 不支持所选权限。');
}

function executionPermission(config: Config, login: string, runner: Runner, mode: AgentPermissionMode = 'default', remote?: RemoteRunProfile) {
  checkRunnerPermission(runner, mode);
  const enabled = !config.localOnly && (login === config.owner || Boolean(remote?.transport)) && !isBuiltinRunner(runner) && (!remote || remote.description.agentPermissions);
  if (!enabled && mode !== 'default') throw new AppError(409, '当前执行主机或账户无法应用所选权限。');
  return enabled ? mode : undefined;
}

type RunCheckpoint = (CodexCheckpoint & { runtime: 'codex'; host?: string; toolsRevision?: string }) | { runtime: 'pi'; leaf: string }
  | { runtime: 'acp'; runner: AcpRunner; sessionId: string; host?: string; permissionMode?: AgentPermissionMode; projectDirectory?: string };

export async function listConversations(db: Executor, projectId: string, login: string, worker?: AgentWorker) {
  const { rows } = await db.query<Conversation & { run_id: string | null; run_state: AgentRun['status'] | null }>(`
    SELECT ${conversationFields}, activity.run_id, activity.run_state
    FROM conversations c
    LEFT JOIN LATERAL (
      SELECT r.id AS run_id, r.state AS run_state FROM agent_runs r WHERE r.conversation_id=c.id
      ORDER BY CASE r.state WHEN 'running' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END, r.created_at DESC,r.id DESC LIMIT 1
    ) activity ON true
    WHERE c.project_id=$1 AND c.login=$2 ORDER BY c.updated_at DESC`, [projectId, login]);
  return rows.map(({ run_id, run_state, ...conversation }) => ({
    ...conversation, hasPendingRuns: run_state === 'running' || run_state === 'queued',
    activity: agentSessionActivity(run_state ?? undefined, Boolean(run_id && worker?.pendingApprovals(run_id)?.length),
      Boolean(run_id && worker?.pendingInputs(run_id)?.length)),
  }));
}

export async function createConversation(db: Executor, projectId: string, login: string, runner: Runner, codexModel?: string | null,
  codexPreferences?: CodexPreferences | null, builtinModel?: string | null, builtinLevel?: ReasoningLevel | null,
  acpModel?: string | null, acpEffort?: string | null, permissionMode: AgentPermissionMode = 'default', planMode = false) {
  checkRunnerPermission(runner, permissionMode);
  return (await db.query<Conversation>(`INSERT INTO conversations(id,project_id,login,runner,codex_model,codex_preferences,builtin_model,builtin_level,acp_model,acp_effort,permission_mode,plan_mode)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING ${conversationFields}`,
  [randomUUID(), projectId, login, runner, codexModel, codexPreferences, builtinModel, builtinLevel, acpModel, acpEffort, permissionMode, planMode && supportsPlanMode(runner)])).rows[0];
}

export async function forkConversation(db: Executor, projectId: string, login: string, conversationId: string, runId: string, id: string) {
  const fork = (await db.query<Conversation>(`${conversationHistory}
    INSERT INTO conversations(id,project_id,login,title,runner,codex_model,codex_preferences,builtin_model,builtin_level,fork_run_id,acp_model,acp_effort)
    SELECT $5,$1,$2,'分支 · ' || left(r.prompt,32),r.runner,
      CASE WHEN r.runner='codex' THEN r.requested_model END,r.requested_codex_preferences,r.builtin_model,r.builtin_level,r.id,
      CASE WHEN r.runner IN ('claude','opencode','deepseek-harness','antigravity','codebuddy') THEN r.requested_model END,r.requested_acp_effort
    ${visibleHistoryRuns} WHERE r.id=$4 AND r.state NOT IN ('queued','running')
    AND (r.answer<>'' OR r.candidate IS NOT NULL OR EXISTS (SELECT 1 FROM agent_outputs o WHERE o.run_id=r.id))
    ON CONFLICT (id) DO NOTHING RETURNING ${conversationFields}`, [projectId, login, conversationId, runId, id])).rows[0];
  if (fork) return fork;
  const existing = (await db.query<Conversation>(`SELECT ${conversationFields} FROM conversations
    WHERE project_id=$1 AND login=$2 AND fork_run_id=$3 AND id=$4`, [projectId, login, runId, id])).rows[0];
  if (!existing) throw new AppError(404, '找不到可创建分支的回复。');
  return existing;
}

export async function updateConversation(db: Executor, projectId: string, login: string, id: string,
  patch: { runner?: Runner; builtinModel?: string | null; builtinLevel?: ReasoningLevel | null; codexModel?: string | null; codexPreferences?: CodexPreferences | null;
    acpModel?: string | null; acpEffort?: string | null; permissionMode?: AgentPermissionMode; planMode?: boolean; draft?: string; archived?: boolean; title?: string }) {
  let expectedRunner: Runner | undefined;
  if (patch.permissionMode) {
    if (!patch.runner && patch.permissionMode !== 'default') {
      expectedRunner = (await db.query<{ runner: Runner }>('SELECT runner FROM conversations WHERE id=$1 AND project_id=$2 AND login=$3',
        [id, projectId, login])).rows[0]?.runner;
      if (!expectedRunner) throw new AppError(404, '找不到该会话。');
    }
    const runner = patch.runner ?? expectedRunner;
    if (runner) checkRunnerPermission(runner, patch.permissionMode);
  }
  const next = (await db.query<Conversation>(`UPDATE conversations SET runner=COALESCE($4,runner),draft=COALESCE($5,draft),
    archived=COALESCE($6,archived),codex_model=CASE WHEN $7 THEN $8 ELSE codex_model END,
    codex_preferences=CASE WHEN $9 THEN $10 ELSE codex_preferences END,
    builtin_model=CASE WHEN $11 THEN $12 WHEN $4 IS NOT NULL AND $4<>runner AND $4<>'codex' THEN NULL ELSE builtin_model END,
    builtin_level=CASE WHEN $13 THEN $14 WHEN ($11 AND $12 IS DISTINCT FROM builtin_model) OR ($4 IS NOT NULL AND $4<>runner) THEN NULL ELSE builtin_level END,
    acp_model=CASE WHEN $15 THEN $16 WHEN $4 IS NOT NULL AND $4<>runner THEN NULL ELSE acp_model END,
    acp_effort=CASE WHEN $17 THEN $18 WHEN ($15 AND $16 IS DISTINCT FROM acp_model) OR ($4 IS NOT NULL AND $4<>runner) THEN NULL ELSE acp_effort END,
    permission_mode=COALESCE($19,CASE WHEN $4 IS NOT NULL AND $4<>runner THEN 'default' ELSE permission_mode END),
    plan_mode=CASE WHEN COALESCE($4,runner) IN ('codex','pi','pi-local') THEN COALESCE($21,plan_mode) ELSE false END,
    title=COALESCE($22,title),updated_at=clock_timestamp() WHERE id=$1 AND project_id=$2 AND login=$3 AND ($20::text IS NULL OR runner=$20) RETURNING ${conversationFields}`,
  [id, projectId, login, patch.runner, patch.draft, patch.archived, patch.codexModel !== undefined, patch.codexModel,
    patch.codexPreferences !== undefined, patch.codexPreferences, patch.builtinModel !== undefined, patch.builtinModel,
    patch.builtinLevel !== undefined, patch.builtinLevel, patch.acpModel !== undefined, patch.acpModel, patch.acpEffort !== undefined, patch.acpEffort,
    patch.permissionMode, expectedRunner, patch.planMode, patch.title])).rows[0];
  if (!next && expectedRunner) throw new AppError(409, '会话的 Agent 已切换，请重新选择权限。');
  if (!next) throw new AppError(404, '找不到该会话。');
  return next;
}

export async function conversationResumeCommand(db: Executor, projectId: string, login: string, id: string) {
  const row = (await db.query<{ runner: Runner; threadId: string | null; checkpoint: RunCheckpoint | null }>(`
    SELECT c.runner,c.codex_thread AS "threadId",
      (SELECT r.checkpoint FROM agent_runs r WHERE r.conversation_id=c.id AND r.runner=c.runner
        AND r.state='succeeded' AND r.checkpoint->>'runtime'='acp' AND r.image_task IS NULL
        ORDER BY r.created_at DESC,r.id DESC LIMIT 1) AS checkpoint
    FROM conversations c WHERE c.id=$1 AND c.project_id=$2 AND c.login=$3`, [id, projectId, login])).rows[0];
  if (!row) throw new AppError(404, '找不到该会话。');
  const sessionId = row.runner === 'codex' ? row.threadId
    : row.checkpoint?.runtime === 'acp' && row.checkpoint.runner === row.runner ? row.checkpoint.sessionId : null;
  const command = resumeCommands[row.runner];
  return { command: command && sessionId && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(sessionId) ? command + ' ' + sessionId : null };
}

const resumeCommands: Partial<Record<Runner, string>> = {
  codex: 'codex resume',
  claude: 'claude --resume',
  opencode: 'opencode --session',
  'deepseek-harness': 'dsh --profile tui --resume',
  antigravity: 'agy --conversation',
  codebuddy: 'codebuddy --resume',
};

export async function listRuns(db: Executor, projectId: string, login: string, conversationId: string) {
  return (await db.query<AgentRun>(`${conversationHistory} SELECT ${runFields} ${visibleHistoryRuns} ORDER BY r.created_at,r.id`,
    [projectId, login, conversationId])).rows;
}

export async function listSubagents(db: Executor, worker: AgentWorker, projectId: string, login: string, conversationId: string): Promise<AgentSubagentHistory> {
  const { rows } = await db.query<Pick<AgentRun, 'id' | 'subagents' | 'status'>>(`${conversationHistory}
    SELECT r.id,r.subagents,r.state AS status ${visibleHistoryRuns}
    WHERE r.runner='codex' AND (jsonb_array_length(r.subagents)>0 OR r.state IN ('queued','running')) ORDER BY r.created_at,r.id`,
    [projectId, login, conversationId]);
  const waiting = new Set<string>();
  const snapshots = rows.flatMap(row => {
    const live = row.status === 'running' ? worker.output(row.id) : undefined;
    if (live) for (const { subagentId } of worker.pendingInputs(row.id) ?? []) if (subagentId) waiting.add(subagentId);
    return live?.subagents ?? row.subagents ?? [];
  });
  return { agents: mergeSubagents(undefined, snapshots), waiting: [...waiting], active: rows.some(row => row.status === 'queued' || row.status === 'running') };
}

export async function getRun(db: Executor, projectId: string, login: string, id: string, lock = false) {
  const run = (await db.query<AgentRun>(`SELECT ${runFields} FROM agent_runs r JOIN conversations c ON c.id=r.conversation_id
    WHERE c.project_id=$1 AND c.login=$2 AND r.id=$3${lock ? ' FOR UPDATE OF r' : ''}`, [projectId, login, id])).rows[0];
  if (!run) throw new AppError(404, '找不到该任务。');
  return run;
}

function remoteModel(profile: RemoteRunProfile, runner: Runner, selected?: string | null) {
  const model = remoteBuiltinModel(profile.description, runner, selected);
  return model ? { url: '', context: 0, model: model.model, maxReferences: model.maxReferences, input: model.input } : null;
}

function runModel(config: Config, settings: AgentSettings, runner: Runner, imageTask: ImageTask | null | undefined,
  referenceCount: number, remote?: RemoteRunProfile, selected?: string | null, level?: ReasoningLevel | null) {
  if (imageTask) {
    if (imageTask.mode === 'generate' && referenceCount) throw new AppError(400, '文生图无需引用，请切换参考图编辑或移除素材引用。');
    if (imageTask.mode === 'edit' && referenceCount !== 1) throw new AppError(400, '参考图编辑需要一张固定的参考图。');
    if (imageTask.backend === 'codex' && !(remote ? remote.description.codexImage && remote.description.codex.available : config.codexImage)) {
      throw new AppError(503, '执行主机的 Codex Image 未就绪。');
    }
    if (imageTask.backend === 'local' && !(remote ? remote.description.localImage?.available : config.imageLocalUrl)) {
      throw new AppError(503, '执行主机的图像模型未就绪。');
    }
    return null;
  }
  if (isAcpRunner(runner)) {
    if (config.trial || config.localOnly || !(remote ? remote.description.acp?.[runner]?.available : settings.providerEnabled(runner))) {
      throw new AppError(503, `执行主机的 ${runnerNames[runner]} 尚未就绪，请检查智能体供应商设置。`);
    }
    return null;
  }
  if (remote) {
    if (runner === 'codex') {
      if (!remote.description.codex.available) {
        throw new AppError(503, remoteAgentCapabilities(remote.description, undefined, Boolean(remote.transport)).codex.detail);
      }
      return null;
    }
    const model = remoteBuiltinModel(remote.description, runner, selected);
    if (!model?.available) throw new AppError(503, '远程主机上的模型不可用，请检查配置或重新选择。');
    if (level && !model.levels?.includes(level)) throw new AppError(400, '所选模型的推理档位已变更，请重新选择。');
    return remoteModel(remote, runner, selected);
  }
  if (runner === 'codex') {
    if (!config.codexChat) throw new AppError(503, '当前工作区未启用 Codex。');
    return null;
  }
  const model = settings.model(runner, selected);
  if (!model) throw new AppError(503, '所选模型已停用或移除，请检查主机配置。');
  if (level && !modelLevels(model).some(row => row.level === level)) throw new AppError(400, '所选模型的推理档位已变更，请重新选择。');
  return model;
}

function checkReferenceLimits(snapshot: ReferenceSnapshot[], imageTask: ImageTask | null | undefined, model: ModelConfig | null, unlimitedAssets: boolean) {
  const images = snapshot.filter(ref => imageMimes.includes(ref.version.mime));
  const imageCount = images.length;
  const textOnly = model?.input && !model.input.includes('image');
  if (textOnly && images.some(ref => !ref.comments.some(note => note.visual))) throw new AppError(400, '所选模型仅支持文本输入。');
  if (imageTask?.mode === 'edit' && imageCount !== 1) throw new AppError(415, '参考图编辑需要 PNG、JPEG 或 WebP 图片。');
  const visualInputs = snapshot.filter(ref => imageMimes.includes(ref.version.mime) || ref.comments.some(note => note.visual));
  if (!textOnly && model?.maxReferences && visualInputs.length > model.maxReferences) throw new AppError(400, localReferenceLimit);
  if (!unlimitedAssets && snapshot.reduce((total, ref) => total + ref.version.bytes, 0) > maxAgentReferenceBytes) {
    throw new AppError(413, '本轮引用和附件合计上限为 24 MiB。');
  }
}

async function validateRunPlugin(plugin: BuiltinPluginId, project: Project, config: Config, settings: AgentSettings, remote?: RemoteRunProfile, imageTask?: ImageTask | null) {
  if (imageTask) throw new AppError(400, '图像任务不能同时使用 Blender 插件。');
  if (config.trial || project.plugins?.[plugin] === false) throw new AppError(409, '此工程未启用 Blender 插件。');
  if (remote) {
    if (!remote.description.blender) throw new AppError(503, '执行主机的 Blender 未就绪，请检查插件设置。');
  } else {
    const status = settings.hostedBlender === undefined ? await probeBlender(settings.blender()) : await probeHostedBlender(settings);
    if (!status.available) throw new AppError(503, status.detail);
  }
}

async function validateRunSkill(config: Config, login: string, runner: Runner, imageTask: ImageTask | null | undefined,
  remote: RemoteRunProfile | undefined, id: string, studio?: StudioSkills, resolve = false) {
  if (studio) {
    if (!isBuiltinRunner(runner) || imageTask) throw new AppError(409, '请在 Game Sparker Agent 对话中使用此技能。');
    if (resolve) return studio.select(id);
    await studio.requireEnabled(id);
    return;
  }
  if (config.trial || login !== config.owner) throw new AppError(403, '只有私有工作区管理员可以使用主机技能。');
  if (runner !== 'codex' || imageTask) throw new AppError(409, '此技能需要在 Codex 会话中使用。');
  if (remote && !remote.description.codex.skills) throw new AppError(409, '请更新执行主机上的 GameSparker 后使用技能。');
}

const planTools = new Set(['find_assets', 'open_asset', 'get_asset_version', 'read_attachment', 'read_previous_game',
  'list_generated_outputs', 'read_generated_output', 'list_project_tags', 'list_asset_versions', 'list_model_files', 'inspect_repository', 'browser_snapshot', 'browser_screenshot', 'browser_list_devices', 'read_skill_file']);
const planInstructions = '你在 GameSparker 的计划模式。先检查已有资料与相关文件，再用 Markdown 给出实施步骤和验证方式。'
  + '工具仅用于读取。不要编辑文件、生成资源、启动工作流或改变外部状态。缺少关键信息时在回复中直接提问，等用户继续。';

export async function enqueueRun(pool: pg.Pool, projectId: string, login: string, conversationId: string, id: string,
  prompt: string, references: Reference[], imageTask: ImageTask | undefined, config: Config, settings: AgentSettings,
  candidateReference?: CandidateReference, markdownSelection?: MarkdownSelection, attachmentInput: AttachmentInput = [],
  conversationQuotes: ConversationQuote[] = [], remote?: RemoteRunProfile, plugin?: BuiltinPluginId, skillId?: string, queue = false,
  goalAction?: AgentRun['goalAction'], studioSkills?: StudioSkills) {
  const referenceCount = references.length + attachmentInput.length + Number(Boolean(candidateReference));
  if (referenceCount > maxAgentReferences) throw new AppError(400, '每轮最多添加六个引用或附件。');
  const attachments = await prepareAttachments(attachmentInput, projectId, id, login, Boolean(config.desktopWorkspaceToken) || unlimitedAssetBytes());
  return transaction(pool, async db => {
    if (config.trial || attachments.length) await db.query('SELECT id FROM projects WHERE id=$1 FOR UPDATE', [projectId]);
    const conversation = (await db.query<Conversation>(`SELECT ${conversationFields} FROM conversations WHERE id=$1 AND login=$2 AND project_id=$3 FOR UPDATE`,
      [conversationId, login, projectId])).rows[0];
    if (!conversation) throw new AppError(404, '找不到该会话。');
    if (conversation.archived) throw new AppError(409, '请先恢复会话。');
    const replay = (await db.query<{ conversation_id: string; supersedes_run_id: string | null; codex_goal_action: AgentRun['goalAction']; prompt: string; references_snapshot: ReferenceSnapshot[]; image_task: ImageTask | null;
      markdown_quote: MarkdownQuote | null; conversation_quotes: ConversationQuote[]; requested_plugin: BuiltinPluginId | null; requested_skill: string | null }>(
      'SELECT conversation_id,supersedes_run_id,codex_goal_action,prompt,references_snapshot,image_task,markdown_quote,conversation_quotes,requested_plugin,requested_skill FROM agent_runs WHERE id=$1', [id])).rows[0];
    if (replay) {
      const previous = replay.references_snapshot.filter(ref => !ref.candidateRunId && !ref.external).map(({ assetId, versionId }) => ({ assetId, versionId }));
      const attachmentKey = ({ versionId, version, annotation }: ReferenceSnapshot) => [versionId, version.filename, version.sha256, annotation];
      const sameAttachments = isDeepStrictEqual(replay.references_snapshot.filter(ref => ref.external).map(attachmentKey),
        attachments.map(({ ref }) => attachmentKey(ref)));
      const candidate = replay.references_snapshot.find(ref => ref.candidateRunId);
      const sameCandidate = candidate?.candidateRunId === candidateReference?.runId &&
        candidate?.candidateOutputId === candidateReference?.outputId &&
        isDeepStrictEqual(candidate?.comments.map(({ text, region }) => ({ text, region })), candidateReference?.annotations);
      const sameTask = replay.image_task?.template === imageTask?.template && replay.image_task?.mode === imageTask?.mode
        && replay.image_task?.backend === imageTask?.backend;
      const { filename: _filename, ordinal: _ordinal, ...previousSelection } = replay.markdown_quote ?? {};
      const sameQuote = isDeepStrictEqual(replay.markdown_quote ? previousSelection : undefined, markdownSelection);
      if (replay.supersedes_run_id || replay.conversation_id !== conversationId || replay.codex_goal_action !== (goalAction ?? null)
        || replay.prompt !== prompt || replay.requested_plugin !== (plugin ?? null) || !isDeepStrictEqual(previous, references)
        || replay.requested_skill !== (skillId ?? null) || !sameTask || !sameCandidate || !sameQuote || !sameAttachments || !isDeepStrictEqual(replay.conversation_quotes, conversationQuotes)) {
        throw new AppError(409, '任务编号已使用。');
      }
      return getRun(db, projectId, login, id);
    }
    if (plugin) await validateRunPlugin(plugin, await requireProject(db, projectId, login, 'owner'), config, settings, remote, imageTask);
    const { runner } = conversation;
    const planMode = conversation.planMode === true;
    if (goalAction) {
      if (config.trial || planMode || imageTask || runner !== 'codex') throw new AppError(409, '请在 Codex 执行模式中启动目标。');
      if (remote && !remote.description.codex.goals) throw new AppError(409, '请更新执行主机以使用 Codex 原生目标。');
      const pendingGoal = await db.query("SELECT 1 FROM agent_runs WHERE conversation_id=$1 AND codex_goal_action IS NOT NULL AND state IN ('queued','running') LIMIT 1",
        [conversationId]);
      if (pendingGoal.rowCount) throw new AppError(409, '此目标已在执行或排队。');
    }
    if (planMode && imageTask) throw new AppError(409, '请关闭计划模式后使用图像模板。');
    if (skillId) await validateRunSkill(config, login, runner, imageTask, remote, skillId, studioSkills);
    const permissionMode = imageTask || planMode ? 'default' : executionPermission(config, login, runner, conversation.permissionMode, remote) ?? 'default';
    const selected = !isBuiltinRunner(runner) ? null : conversation.builtinModel ?? (remote
      ? remote.description[runner]?.id ?? runner : settings.builtinDefault(runner));
    const level = !isBuiltinRunner(runner) || imageTask ? null : conversation.builtinLevel;
    const model = runModel(config, settings, runner, imageTask, referenceCount, remote, selected, level);
    const pending = (await db.query("SELECT 1 FROM agent_runs WHERE conversation_id=$1 AND state IN ('queued','running') LIMIT 1", [conversationId])).rowCount;
    if (pending && !queue) {
      throw new AppError(409, '会话中的任务还在执行。');
    }
    const snapshot = await snapshotReferences(db, projectId, references);
    snapshot.push(...attachments.map(({ ref }) => ref));
    if (candidateReference) {
      const source = await getRun(db, projectId, login, candidateReference.runId);
      const outputId = candidateReference.outputId;
      const candidate = outputId ? outputFor(source, 'image', outputId).image : source.candidate;
      if (source.conversationId !== conversationId || !candidate || (!outputId && source.status !== 'succeeded')) {
        throw new AppError(404, '找不到当前会话的候选图片。');
      }
      const versionId = outputId ?? source.id;
      const filename = candidate.filename ?? 'candidate.png';
      snapshot.push({
        assetId: source.id, versionId, candidateRunId: source.id, candidateOutputId: outputId, name: candidate.filename ?? '会话候选图',
        version: { id: versionId, ordinal: 1, baseId: null, state: 'draft', filename, mime: 'image/png',
          sha256: candidate.sha256, bytes: candidate.bytes, width: candidate.width, height: candidate.height, alpha: candidate.alpha,
          author: login, note: '', createdAt: source.createdAt, fileUrl: candidate.fileUrl },
        comments: candidateReference.annotations.map((annotation, index) => ({
          ...annotation, id: randomUUID(), number: index + 1, author: login, resolved: false, createdAt: new Date().toISOString(),
        })),
      });
    }
    if (new Set(snapshot.map(ref => ref.versionId)).size !== snapshot.length) throw new AppError(400, '请避免重复引用同一编号。');
    checkReferenceLimits(snapshot, imageTask, model, Boolean(config.desktopWorkspaceToken) || unlimitedAssetBytes());
    let markdownQuote: MarkdownQuote | undefined;
    if (markdownSelection) {
      const { version } = await loadVersion(db, projectId, markdownSelection);
      if (mediaKind(version.mime) !== 'markdown') throw new AppError(400, '只能引用 Markdown 文档中的文字。');
      markdownQuote = { ...markdownSelection, filename: version.filename, ordinal: version.ordinal };
    }
    if (conversationQuotes.length) {
      const { rows } = await db.query<{ id: string; replied: boolean }>(`${conversationHistory}
        SELECT r.id,r.answer<>'' AS replied ${historyRuns} WHERE r.id=ANY($4::uuid[])`,
      [projectId, login, conversationId, conversationQuotes.map(quote => quote.runId)]);
      const sources = new Map(rows.map(({ id, replied }) => [id, replied]));
      if (conversationQuotes.some(quote => !sources.has(quote.runId) || (quote.role === 'assistant' && !sources.get(quote.runId)))) {
        throw new AppError(400, '引用的消息须来自当前会话。');
      }
    }
    const stageBytes = config.trial ? await reserveTrialRun(db, projectId, snapshot) : 0;
    await db.query(`INSERT INTO agent_runs(id,conversation_id,runner,state,prompt,references_snapshot,image_task,stage_bytes,
      requested_model,requested_codex_preferences,requested_connection,markdown_quote,conversation_quotes,builtin_model,builtin_level,requested_acp_effort,permission_mode,desktop_agent,requested_plugin,plan_mode,requested_skill,queued_by_user,codex_goal_action,unlimited_assets,created_at)
      VALUES ($1,$2,$3,'queued',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,clock_timestamp())`,
    [id, conversationId, conversation.runner, prompt, JSON.stringify(snapshot), imageTask, stageBytes, isAcpRunner(runner) ? conversation.acpModel : conversation.codexModel,
      conversation.codexPreferences, remote ? remoteAgentRevision(remote, runner, selected) : model ? connectionRevision(model) : null,
      markdownQuote, JSON.stringify(conversationQuotes), selected, level, isAcpRunner(runner) ? conversation.acpEffort : null,
      permissionMode, Boolean(remote?.transport), plugin, planMode, skillId, Boolean(pending && queue), goalAction, unlimitedAssetBytes()]);
    for (const { ref, bytes } of attachments) {
      await db.query('INSERT INTO agent_run_attachments (run_id,id,content) VALUES ($1,$2,$3)', [id, ref.versionId, bytes]);
    }
    await db.query("UPDATE conversations SET draft=CASE WHEN $3 THEN draft ELSE '' END,title=(CASE WHEN title='新会话' THEN $2 ELSE title END),updated_at=clock_timestamp() WHERE id=$1",
      [conversationId, [...prompt].slice(0, 24).join(''), Boolean(goalAction)]);
    return getRun(db, projectId, login, id);
  });
}

export async function editLatestRun(pool: pg.Pool, projectId: string, login: string, conversationId: string, sourceId: string, id: string,
  prompt: string, config: Config, settings: AgentSettings, remote?: RemoteRunProfile, pluginOverride?: BuiltinPluginId | null,
  skillOverride?: string | null, studioSkills?: StudioSkills) {
  return transaction(pool, async db => {
    if (config.trial) await db.query('SELECT id FROM projects WHERE id=$1 FOR UPDATE', [projectId]);
    const conversation = (await db.query<Pick<Conversation, 'runner' | 'archived' | 'permissionMode'> & { piSession: string | null; piConnection: string | null }>(`
      SELECT archived,runner,permission_mode AS "permissionMode",pi_session AS "piSession",pi_connection AS "piConnection" FROM conversations
      WHERE id=$1 AND login=$2 AND project_id=$3 FOR UPDATE`, [conversationId, login, projectId])).rows[0];
    if (!conversation) throw new AppError(404, '找不到该会话。');
    if (conversation.archived) throw new AppError(409, '请先恢复会话。');
    const replay = (await db.query<{ conversation_id: string; supersedes_run_id: string | null; prompt: string; requested_plugin: BuiltinPluginId | null; requested_skill: string | null }>(
      'SELECT conversation_id,supersedes_run_id,prompt,requested_plugin,requested_skill FROM agent_runs WHERE id=$1', [id])).rows[0];
    if (replay) {
      if (replay.conversation_id !== conversationId || replay.supersedes_run_id !== sourceId || replay.prompt !== prompt
        || (pluginOverride !== undefined && replay.requested_plugin !== pluginOverride)
        || (skillOverride !== undefined && replay.requested_skill !== skillOverride)) {
        throw new AppError(409, '任务编号已使用。');
      }
      return getRun(db, projectId, login, id);
    }

    const source = (await db.query<AgentRun & { requestedModel: string | null; requestedPreferences: CodexPreferences | null; requestedAcpEffort: string | null }>(`
      SELECT ${runFields},r.requested_model AS "requestedModel",r.requested_codex_preferences AS "requestedPreferences",r.requested_acp_effort AS "requestedAcpEffort"
      FROM agent_runs r WHERE r.conversation_id=$1 ORDER BY r.created_at DESC,r.id DESC LIMIT 1`, [conversationId])).rows[0];
    if (source?.id !== sourceId) throw new AppError(409, '只能编辑当前会话中最近一条发送的消息。');
    if (source.goalAction) throw new AppError(409, '请在会话目标中编辑目标。');
    if (source.status === 'queued' || source.status === 'running') throw new AppError(409, '请等当前任务完成，或停止后再编辑。');
    const plugin = pluginOverride === undefined ? source.plugin : pluginOverride;
    if (plugin) await validateRunPlugin(plugin, await requireProject(db, projectId, login, 'owner'), config, settings, remote, source.imageTask);
    const skillId = skillOverride === undefined ? source.skillId : skillOverride;
    if (skillId) await validateRunSkill(config, login, source.runner, source.imageTask, remote, skillId, studioSkills);
    const snapshot = source.references.map(ref => ref.external ? { ...ref, attachmentRunId: ref.attachmentRunId ?? source.id } : ref);
    const permissionMode = source.imageTask || source.planMode || source.runner !== conversation.runner ? 'default'
      : executionPermission(config, login, source.runner, conversation.permissionMode, remote) ?? 'default';
    const model = runModel(config, settings, source.runner, source.imageTask, snapshot.length, remote, source.builtinModel, source.builtinLevel);
    checkReferenceLimits(snapshot, source.imageTask, model, Boolean(config.desktopWorkspaceToken) || unlimitedAssetBytes());
    const revision = remote ? remoteAgentRevision(remote, source.runner, source.builtinModel) : model && connectionRevision(model);
    const stageBytes = config.trial ? await reserveTrialRun(db, projectId, snapshot) : 0;

    // Keep the original run for existing forks, attachments and generated assets.
    await db.query(`INSERT INTO agent_runs(id,conversation_id,runner,state,prompt,references_snapshot,image_task,stage_bytes,
      requested_model,requested_codex_preferences,requested_connection,markdown_quote,conversation_quotes,supersedes_run_id,builtin_model,builtin_level,requested_acp_effort,permission_mode,desktop_agent,requested_plugin,plan_mode,requested_skill,unlimited_assets,created_at)
      VALUES ($1,$2,$3,'queued',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,clock_timestamp())`,
    [id, conversationId, source.runner, prompt, JSON.stringify(snapshot), source.imageTask, stageBytes, source.requestedModel,
    source.requestedPreferences, revision, source.markdownQuote, JSON.stringify(source.conversationQuotes ?? []), source.id, source.builtinModel, source.builtinLevel, source.requestedAcpEffort, permissionMode, Boolean(remote?.transport), plugin, source.planMode === true, skillId, unlimitedAssetBytes()]);
    let transcript: string | undefined;
    if (model && conversation.piSession && (!conversation.piConnection || conversation.piConnection === revision)) {
      const previous = (await db.query<{ checkpoint: RunCheckpoint }>(`${conversationHistory}
        SELECT r.checkpoint ${visibleHistoryRuns} WHERE r.checkpoint->>'runtime'='pi' ORDER BY r.created_at DESC,r.id DESC LIMIT 1`,
      [projectId, login, conversationId])).rows[0]?.checkpoint;
      if (previous?.runtime === 'pi') {
        const { forkPiTranscript } = await import('./pi.ts');
        transcript = forkPiTranscript(conversation.piSession, previous.leaf, join(config.dataDir, 'agent-runs', id));
      }
    }
    await db.query(`UPDATE conversations SET updated_at=now(),
      codex_thread=CASE WHEN $2 THEN NULL ELSE codex_thread END,
      pi_session=CASE WHEN $3 THEN $4 ELSE pi_session END,
      pi_connection=CASE WHEN $3 AND $4::text IS NULL THEN NULL ELSE pi_connection END WHERE id=$1`,
    [conversationId, !source.imageTask && source.runner === 'codex', Boolean(model), transcript ?? null]);
    return getRun(db, projectId, login, id);
  });
}

interface WorkItem extends AgentRun {
  desktopAgent: boolean;
  unlimitedAssets: boolean;
  projectId: string; login: string; expiresAt: Date | null; stageBytes: number; requestedModel: string | null;
  piSession: string | null; codexThread: string | null; piConnection: string | null;
  codexHost: string | null; codexToolsRevision: string | null;
  requestedCodexPreferences: CodexPreferences | null; requestedConnection: string | null;
  requestedAcpEffort: string | null;
  supersedesRunId: string | null;
  forkRunId: string | null;
  projectLocation: ProjectLocation | null;
}

interface RemoteTurn {
  model: string | null;
  transcript?: string;
  checkpoint?: RunCheckpoint;
  metrics?: AgentTurnMetrics;
  image?: { bytes: string; providerRef?: string };
}

type RunOutput = Pick<AgentRun, 'answer' | 'streamingText' | 'tools' | 'goalProgressRevision' | 'subagents'> & { work: AgentWorkEntry[] };
type ActiveRun = {
  controller: AbortController;
  output: RunOutput;
  approvals: TurnApprovals;
  inputs: TurnInputs;
  settled: PromiseWithResolvers<void>;
  activity(): void;
  conversationId: string;
  goal?: (change: GoalChange) => Promise<CodexGoal | null>;
  stage?: AgentStage;
  steer?: SteerTurn;
};
type AdmittedRun = {
  item: WorkItem;
  running: ActiveRun;
  deadline: ReturnType<typeof watchAgentRun>;
  workspaceCanGenerate: boolean;
  interactive: boolean;
  expires?: number;
};
type RunScope = { projectId: string; login: string };
export interface AgentOwnerRuntime {
  run<T>(login: string, work: () => T, destination?: string): T;
  settings(login: string, location?: ProjectLocation | null): Promise<AgentSettings>;
  skills?(login: string, location?: ProjectLocation | null): StudioSkills;
  repository?(project: Project, login: string, query: AgentRepositoryQuery, offset?: number): Promise<unknown>;
}
type SteeringInput = { id: string; prompt: string } | { queuedRunId: string };

async function requireQueuedRun(db: Executor, { projectId, login }: RunScope, id: string) {
  const run = await getRun(db, projectId, login, id, true);
  if (run.status !== 'queued' || !run.queuedByUser) throw new AppError(409, '这条消息已离开队列。');
  return run;
}

export class AgentWorker {
  readonly db: pg.Pool;
  readonly files: FileObjects;
  readonly config: Config;
  readonly onError: (error: unknown) => void;
  private readonly settings: AgentSettings;
  private readonly ownerRuntime?: AgentOwnerRuntime;
  private active = new Map<string, ActiveRun>();
  private readonly progressEvents = new EventEmitter().setMaxListeners(0);
  private stopping = false;
  private admitting?: Promise<unknown>;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private polling: Promise<void> = Promise.resolve();
  private codex: CodexRuntime;
  readonly acp: AcpRuntime;
  readonly remoteAgents = new RemoteAgentTransport();
  readonly browsers = new AgentBrowsers();
  readonly desktopAgents = new DesktopAgents();

  constructor(db: pg.Pool, files: FileObjects, config: Config, settings: AgentSettings, onError: (error: unknown) => void,
    ownerRuntime?: AgentOwnerRuntime) {
    this.db = db;
    this.files = files;
    this.config = config;
    this.settings = settings;
    this.ownerRuntime = ownerRuntime;
    this.onError = onError;
    this.codex = new CodexRuntime(config, join(config.dataDir, 'agent-sessions'));
    this.acp = new AcpRuntime(config.dataDir, () => settings.deepseekHarnessKey(), false, () => settings.enabledMcpServers());
  }

  directory(id: string) { return join(this.config.dataDir, 'agent-runs', id); }
  pendingApprovals(id: string) { return this.active.get(id)?.approvals.current(); }
  pendingInputs(id: string) { return this.active.get(id)?.inputs.current(); }
  respondToInput(runId: string, requestId: string, answers: Record<string, string> | null) {
    const run = this.active.get(runId);
    if (!run) throw new AppError(409, 'Agent 的提问已结束。');
    run.inputs.respond(requestId, answers);
  }
  respondToApproval(id: string, approval: string, allow: boolean) {
    if (!this.active.get(id)?.approvals.respond(approval, allow)) throw new AppError(409, '此审批已结束。');
  }
  isActive(id: string) { return this.active.has(id); }
  output(id: string) { return this.active.get(id)?.output; }
  canSteer(id: string) { return Boolean(this.active.get(id)?.steer); }
  async changeQueuedRun(scope: RunScope, id: string, prompt?: string) {
    const result = await transaction(this.db, async db => {
      const run = await requireQueuedRun(db, scope, id);
      if (prompt === undefined) {
        await db.query('DELETE FROM agent_runs WHERE id=$1', [id]);
        return;
      }
      if (run.goalAction) throw new AppError(409, '请在会话目标中编辑目标。');
      await db.query('UPDATE agent_runs SET prompt=$2,updated_at=now() WHERE id=$1', [id, prompt]);
      return getRun(db, scope.projectId, scope.login, id);
    });
    if (!result) {
      this.desktopAgents.close(id);
      this.browsers.close(id);
    }
    return result;
  }

  async steer(scope: RunScope, runId: string, input: SteeringInput): Promise<AgentRun> {
    const source = 'queuedRunId' in input ? input.queuedRunId : undefined;
    const id = 'id' in input ? input.id : input.queuedRunId;
    const result = await transaction(this.db, async db => {
      const run = await getRun(db, scope.projectId, scope.login, runId, true);
      const previous = run.steering?.find(message => message.id === id);
      if (previous) {
        if ('prompt' in input && input.prompt !== previous.text) throw new AppError(409, '消息编号已使用。');
        return run;
      }
      const running = this.active.get(runId);
      if (!running?.steer || run.status !== 'running') throw new AppError(409, '当前轮次尚未就绪或已结束，请排队或重试。');
      const steer = running.steer;
      let prompt: string;
      if ('prompt' in input) prompt = input.prompt;
      else {
        if (source === runId) throw new AppError(409, '这条消息已离开队列。');
        const queued = await requireQueuedRun(db, scope, input.queuedRunId);
        if (queued.conversationId !== run.conversationId) throw new AppError(404, '找不到当前会话中的排队消息。');
        if (queued.goalAction || queued.imageTask || queued.plugin || queued.skillId || queued.references.length || queued.markdownQuote || queued.conversationQuotes?.length) {
          throw new AppError(409, '带附件、引用、模板或技能的消息须排队发送。');
        }
        prompt = queued.prompt;
      }
      await steer(id, prompt);
      running.activity();
      await db.query('UPDATE agent_runs SET steering=steering || $2::jsonb,updated_at=now() WHERE id=$1',
        [runId, JSON.stringify([{ id, text: prompt, createdAt: new Date().toISOString() }])]);
      if (source) await db.query('DELETE FROM agent_runs WHERE id=$1', [source]);
      return getRun(db, scope.projectId, scope.login, runId);
    });
    if (source) {
      this.desktopAgents.close(source);
      this.browsers.close(source);
    }
    return { ...result, steerReady: this.canSteer(runId) };
  }
  subscribe(id: string, listen: (output: RunOutput) => void) {
    this.progressEvents.on(id, listen);
    return () => { this.progressEvents.off(id, listen); };
  }

  async start() {
    await this.db.query("UPDATE agent_runs SET state='failed',error='服务重启中断了任务。请重新发送。',completed_at=now(),updated_at=now() WHERE state='running'");
    if (this.config.trial) {
      const interrupted = await this.db.query<{ id: string }>("SELECT id FROM agent_runs WHERE stage_bytes>0 AND state<>'queued'");
      for (const { id } of interrupted.rows) await this.measureStage(id);
    }
    const poll = () => {
      this.polling = this.startReadyRuns().catch(this.onError).finally(() => {
        if (!this.stopping) this.timer = setTimeout(poll, 500);
      });
    };
    poll();
  }

  async stop() {
    this.stopping = true;
    clearTimeout(this.timer);
    for (const { controller } of this.active.values()) controller.abort();
    await this.polling;
    await Promise.all([...this.active.values()].map(run => run.settled.promise));
    this.codex.close();
    this.remoteAgents.close();
    this.desktopAgents.stop();
  }

  async cancel(id: string) {
    let running = this.active.get(id);
    if (!running) {
      const queued = await this.db.query("UPDATE agent_runs SET state='cancelled',completed_at=now(),updated_at=now(),stage_bytes=0 WHERE id=$1 AND state='queued'", [id]);
      if (queued.rowCount) {
        this.browsers.close(id);
        this.desktopAgents.close(id);
        return;
      }
      // The database claim may already be committed while the worker is registering the turn.
      await this.admitting;
      running = this.active.get(id);
    }
    if (running) {
      running.steer = undefined;
      running.controller.abort();
      await running.settled.promise;
    }
  }

  async changeCodexGoal(scope: RunScope, project: Project, conversationId: string, change: GoalChange, remote?: RemoteRunProfile) {
    const row = (await this.db.query<{ threadId: string | null; host: string | null; runner: Runner; archived: boolean }>(
      'SELECT codex_thread AS "threadId",codex_host AS host,runner,archived FROM conversations WHERE id=$1 AND project_id=$2 AND login=$3',
      [conversationId, scope.projectId, scope.login])).rows[0];
    if (!row) throw new AppError(404, '找不到该会话。');
    if (row.runner !== 'codex' || row.archived || this.config.trial) throw new AppError(409, '当前会话无法更改 Codex 目标。');
    const current = [...this.active.values()].find(run => run.conversationId === conversationId && run.goal);
    if (current?.goal) {
      const goal = await current.goal(change);
      const conversation = (await this.db.query<Conversation>(`SELECT ${conversationFields} FROM conversations WHERE id=$1`, [conversationId])).rows[0];
      return { ...conversation, goal };
    }
    if (!row.threadId || change.action === 'resume') throw new AppError(409, '当前 Codex 目标连接尚未就绪，请重试。');
    if (projectRunsOnDesktop(project) && !remote) throw desktopAgentUnavailable();
    remote ??= await this.remoteProfile(remoteAgentDestination(this.config, project.location));
    if (row.host !== (remote?.destination ?? null)) throw new AppError(409, '请在原执行主机上管理此 Codex 目标。');
    if (remote && !remote.description.codex.goals) throw new AppError(409, '请更新执行主机以使用 Codex 原生目标。');
    const transport = remote?.transport ?? this.remoteAgents;
    const signal = AbortSignal.timeout(12_000);
    const goal = remote ? await transport.request<CodexGoal | null>(remote.destination, 'goal', { conversationId, threadId: row.threadId, change }, { signal })
      : await this.codex.goal(row.threadId, change, signal);
    const updated = (await this.db.query<Conversation>(`UPDATE conversations SET codex_goal=$4,updated_at=clock_timestamp()
      WHERE id=$1 AND project_id=$2 AND login=$3 RETURNING ${conversationFields}`,
    [conversationId, scope.projectId, scope.login, goal])).rows[0];
    return updated;
  }

  private async measureStage(id: string) {
    await this.db.query('UPDATE agent_runs SET stage_bytes=$2 WHERE id=$1', [id, await stageSize(this.directory(id))]);
  }

  probe() { return this.codex.probe(); }
  hostSkills(verb: string, body?: unknown) { return this.codex.hostSkills(verb, body); }
  async listSkills(project: Project) {
    const destination = remoteAgentDestination(this.config, project.location);
    const projectDirectory = projectExecutionPath(project.location, this.config.localMode);
    if (!destination) return this.codex.listSkills(projectDirectory);
    const signal = AbortSignal.timeout(10_000);
    const remote = await this.remoteProfile(destination, signal);
    if (!remote?.description.codex.skills) return [];
    return this.remoteAgents.request<Awaited<ReturnType<CodexRuntime['listSkills']>>>(destination, 'skills', { projectDirectory }, { signal });
  }
  probeAcp(runner: AcpRunner, refresh = false) { return this.acp.probe(runner, refresh); }
  codexBinding() { return this.codex.binding(); }
  codexWeeklyQuota() { return this.codex.weeklyQuota(); }
  startCodexLogin() { return this.codex.startLogin(); }
  cancelCodexLogin() { return this.codex.cancelLogin(); }

  async remoteProfile(destination: string | undefined, signal?: AbortSignal): Promise<RemoteRunProfile | undefined> {
    if (!destination) return undefined;
    const description = await this.remoteAgents.request<RemoteAgentDescription>(destination, 'describe', {}, { signal });
    return { destination, description };
  }

  private candidateDirectory(runId: string, outputId?: string) {
    const directory = this.directory(runId);
    return outputId ? outputDirectory(directory, outputId) : directory;
  }

  async readCandidate(run: AgentRun, outputId?: string) {
    const output = selectOutput(run, 'image', outputId);
    const candidate = output?.image ?? run.candidate;
    if (!candidate || (!output && run.status !== 'succeeded')) throw new AppError(404, '没有可用的候选图片。');
    return readOutputFile(this.candidateDirectory(run.id, output?.id), 'candidate.png', candidate.sha256);
  }

  async readBlender(run: AgentRun, format: BlenderFileFormat, outputId?: string) {
    const output = selectOutput(run, 'model', outputId);
    const candidate = output?.model ?? run.blenderModel;
    if (!candidate || (!output && run.status !== 'succeeded')) throw new AppError(404, '没有可用的建模候选。');
    const expected = format === 'glb' ? candidate.sha256 : format === 'blend' ? candidate.blendSha256 : candidate.fbx?.sha256;
    if (!expected) throw new AppError(404, '此候选尚未导出 FBX。');
    return readOutputFile(this.candidateDirectory(run.id, output?.id), 'model.' + format, expected);
  }

  async prepareBlenderFbx(run: AgentRun, project: Project, localExport?: string, outputId?: string, settings = this.settings) {
    const output = selectOutput(run, 'model', outputId);
    const candidate = output?.model ?? run.blenderModel;
    if (this.config.trial) throw new AppError(403, '试用工程无法导出 FBX。');
    if (!candidate || (!output && run.status !== 'succeeded')) throw new AppError(404, '没有可用的建模候选。');
    const desktop = projectRunsOnDesktop(project);
    if (localExport && !desktop) throw new AppError(400, '请在工程所在主机导出 FBX。');
    if (candidate.fbx) return candidate.fbx;
    if (desktop && !localExport) return null;

    let data = localExport;
    if (!data) {
      const destination = this.ownerRuntime ? undefined : remoteAgentDestination(this.config, project.location);
      const signal = AbortSignal.timeout(180_000);
      const source = { filename: 'original.blend', data: (await this.readBlender(run, 'blend', output?.id)).toString('base64') };
      const params = { source, operations: [], exportFbx: true };
      const result = destination ? await this.remoteAgents.request<{ fbx?: string }>(destination, 'blender', params, { signal })
        : await runBlender(settings, params, signal, Boolean(this.config.desktopWorkspaceToken) || unlimitedAssetBytes());
      data = result.fbx;
    }
    if (!data || !blenderAssetData(Boolean(this.config.desktopWorkspaceToken) || unlimitedAssetBytes()).safeParse(data).success) throw new AppError(422, '执行主机未返回有效的 FBX 文件。');
    const bytes = Buffer.from(data, 'base64');
    const { sha256, bytes: size } = await inspectMedia(bytes, 'model.fbx', Boolean(this.config.desktopWorkspaceToken) || unlimitedAssetBytes());
    return transaction(this.db, async db => {
      const legacy = (await db.query<{ model: BlenderModel }>('SELECT blender_model AS model FROM agent_runs WHERE id=$1 FOR UPDATE', [run.id])).rows[0]?.model;
      const current = output ? (await db.query<{ model: BlenderModel }>(
        "SELECT data->'model' AS model FROM agent_outputs WHERE run_id=$1 AND id=$2", [run.id, output.id])).rows[0]?.model : legacy;
      if (!current || current.blendSha256 !== candidate.blendSha256) throw new AppError(409, '建模候选已变更，请重新打开。');
      if (current.fbx) return current.fbx;
      const fbx = { sha256, bytes: size };
      await writeFile(join(this.candidateDirectory(run.id, output?.id), 'model.fbx'), bytes, { mode: 0o600 });
      if (output) await updateOutputField(db, run.id, output.id, 'model', 'fbx', fbx);
      else await db.query("UPDATE agent_runs SET blender_model=jsonb_set(blender_model,'{fbx}',$2::jsonb) WHERE id=$1", [run.id, JSON.stringify(fbx)]);
      return fbx;
    });
  }

  async saveBlender(run: AgentRun, project: Project, actor: string, folder: string, basename?: string, localWritten = false,
    format?: BlenderFileFormat, overwrite?: BlenderOverwriteTarget, outputId?: string): Promise<BlenderSavedFiles> {
    const output = selectOutput(run, 'model', outputId);
    const model = output?.model ?? run.blenderModel;
    if (!model) throw new AppError(404, '没有可用的建模候选。');
    const stem = basename ?? model.filename.slice(0, -4);
    if (!validProjectNamePart(stem) || (!overwrite && stem.length > 120)) throw new AppError(400, '请输入有效的模型名称。');
    if (overwrite && (!format || (stem + '.' + format).toLowerCase() !== overwrite.filename.toLowerCase())) {
      throw new AppError(400, '请选择要覆盖的同名同格式模型文件。');
    }
    if (format) {
      let bytes: Buffer;
      if (format === 'fbx' && !model.fbx) {
        const settings = this.ownerRuntime ? await this.ownerRuntime.settings(actor, project.location) : this.settings;
        const fbx = await this.prepareBlenderFbx(run, project, undefined, output?.id, settings);
        if (!fbx) throw new AppError(409, '请在绑定本机工程的桌面客户端里导出 FBX。');
        bytes = await readOutputFile(this.candidateDirectory(run.id, output?.id), 'model.fbx', fbx.sha256);
      } else bytes = await this.readBlender(run, format, output?.id);
      return saveBlenderFiles(this.db, this.files, project.id, actor, run.id, folder, stem, [[format, bytes]], localWritten, overwrite, output?.id, Boolean(this.config.desktopWorkspaceToken) || unlimitedAssetBytes());
    }
    const [glb, blend] = await Promise.all([this.readBlender(run, 'glb', output?.id), this.readBlender(run, 'blend', output?.id)]);
    if (output) return saveBlenderFiles(this.db, this.files, project.id, actor, run.id, folder, stem,
      [['glb', glb], ['blend', blend]], localWritten, undefined, output.id, Boolean(this.config.desktopWorkspaceToken) || unlimitedAssetBytes());
    return saveBlenderAssets(this.db, this.files, project.id, actor, run.id, folder, stem, glb, blend, localWritten, Boolean(this.config.desktopWorkspaceToken) || unlimitedAssetBytes());
  }

  gameOutputId(run: AgentRun, id?: string) {
    if (run.status === 'running') return findOutput(this.active.get(run.id)?.stage?.outputs, 'game', id)?.id;
    return selectOutput(run, 'game', id)?.id;
  }

  async readGame(run: AgentRun, revision?: string, outputId?: string) {
    if (revision && run.status === 'running') {
      const stage = this.active.get(run.id)?.stage;
      if (stage) return stage.readHtmlGame(revision, outputId);
    }
    const output = selectOutput(run, 'game', outputId);
    const game = output?.game ?? run.htmlGame;
    if (!game || (!output && run.status !== 'succeeded')) throw new AppError(404, '本轮没有可试玩的 HTML 游戏。');
    if (revision && game.sha256 !== revision) throw new AppError(404, '找不到此游戏版本。');
    return readOutputFile(this.candidateDirectory(run.id, output?.id), 'game.html', game.sha256);
  }

  async saveGame(run: AgentRun, projectId: string, actor: string, folder: string, base?: Reference, outputId?: string, name?: string,
    writeDesktop?: LibraryPublishScope['writeDesktop']) {
    const output = selectOutput(run, 'game', outputId);
    const game = (output?.game ?? run.htmlGame)!;
    const bytes = await this.readGame(run, undefined, output?.id);
    if (game.saved) return this.confirmSavedOutput(projectId, game.saved, bytes, writeDesktop);
    const previous = game.basedOn;
    if (base && !(previous?.assetId === base.assetId && previous.versionId === base.versionId)
      && !run.references.some(ref => !ref.external && ref.version.mime === 'text/html'
      && ref.assetId === base.assetId && ref.versionId === base.versionId)) throw new AppError(400, '请选择本轮引用的 HTML 文件作为更新目标。');
    const filename = name ?? game.filename;
    if (!validProjectNamePart(filename) || !/\.html?$/i.test(filename)) throw new AppError(400, '请使用有效的 HTML 文件名。');
    const result = await saveAsset(this.db, this.files, { projectId, actor, folder, bytes, base,
      operationId: output?.id ?? sha256(Buffer.from('html-game:' + run.id)).slice(0, 32), filename,
      provenance: { runId: run.id, ...(output && { outputId: output.id }) }, preservePath: true, preserveFormat: true,
      writeDesktop, reuseExactPath: Boolean(writeDesktop), unlimitedAssets: Boolean(this.config.desktopWorkspaceToken) || unlimitedAssetBytes() });
    return this.finishCandidateSave(run.id, 'game', result, output?.id);
  }

  async readOriginal(run: AgentRun, attempt?: number, outputId?: string) {
    const output = selectOutput(run, 'image', outputId);
    const generated = output?.generation ?? run.imageGeneration;
    const selected = attempt === undefined || attempt === generated?.attempt
      ? generated : generated?.previous?.find(item => item.attempt === attempt);
    const image = selected?.original;
    if (!image) throw new AppError(404, '此任务还没有模型原图。');
    const bytes = await readOutputFile(this.candidateDirectory(run.id, output?.id), originalImageName(selected.attempt), image.sha256);
    return { bytes, mime: image.mime };
  }

  async saveCandidate(run: AgentRun, projectId: string, login: string, folder: string, filename: string, base?: Reference, outputId?: string,
    writeDesktop?: LibraryPublishScope['writeDesktop']) {
    const output = selectOutput(run, 'image', outputId);
    const bytes = await this.readCandidate(run, output?.id);
    const saved = (output?.image ?? run.candidate)?.saved;
    if (saved && writeDesktop) return this.confirmSavedOutput(projectId, saved, bytes, writeDesktop);
    const image = output?.generation ?? run.imageGeneration;
    const referenceVersion = image?.referenceVersionId ?? (run.imageTask ? run.references[0]?.versionId : undefined);
    const source = (output?.image ?? run.candidate)?.source;
    if (base && !(source?.assetId === base.assetId && source.versionId === base.versionId) &&
      !run.references.some(ref => !ref.candidateRunId && !ref.external && imageMimes.includes(ref.version.mime) && ref.assetId === base.assetId &&
      ref.versionId === base.versionId && (!referenceVersion || ref.versionId === referenceVersion))) {
      throw new AppError(400, '请选择候选图对应的源素材。');
    }
    const provenance = {
      runId: run.id,
      ...(output && { outputId: output.id }),
      ...(run.imageTask ? { template: run.imageTask.template } : {}),
      ...(image ? { backend: image.backend ?? run.imageTask?.backend ?? 'codex', originalSha256: image.original.sha256 } : {}),
      ...(run.model ? { model: run.model } : {}),
      ...(referenceVersion ? { referenceVersion } : {}),
    };
    const host = remoteAgentDestination(this.config, (await requireProject(this.db, projectId, login, 'owner')).location);
    const result = await saveImage(this.db, this.files, { projectId, actor: login, operationId: output?.id ?? run.id, filename, folder, bytes, base,
      note: 'Agent 检查通过的候选', provenance, autoTag: Boolean(host || this.config.vision), preservePath: Boolean(output),
      writeDesktop, reuseExactPath: Boolean(writeDesktop), unlimitedAssets: Boolean(this.config.desktopWorkspaceToken) || unlimitedAssetBytes() });
    return this.finishCandidateSave(run.id, 'image', result, output?.id);
  }

  async readResource(run: AgentRun, outputId: string) {
    const { file } = outputFor(run, 'file', outputId);
    const bytes = await readOutputFile(this.candidateDirectory(run.id, outputId), 'file', file.sha256);
    return { file, bytes };
  }

  async saveResource(run: AgentRun, projectId: string, actor: string, folder: string, outputId: string, name?: string,
    writeDesktop?: LibraryPublishScope['writeDesktop']) {
    const { file, bytes } = await this.readResource(run, outputId);
    if (file.saved) return this.confirmSavedOutput(projectId, file.saved, bytes, writeDesktop);
    const filename = name ?? file.filename;
    if (!validProjectNamePart(filename) || formatForFilename(filename)?.[1] !== file.mime) {
      throw new AppError(400, '请保留候选的文件格式。');
    }
    const result = await saveAsset(this.db, this.files, { projectId, actor, folder, bytes, filename, operationId: outputId,
      preservePath: true, provenance: { runId: run.id, outputId }, writeDesktop, reuseExactPath: Boolean(writeDesktop),
      unlimitedAssets: Boolean(this.config.desktopWorkspaceToken) || unlimitedAssetBytes() });
    return this.finishCandidateSave(run.id, 'file', result, outputId);
  }

  private async finishCandidateSave(runId: string, kind: Exclude<CandidateKind, 'model'>, result: Reference, outputId?: string) {
    await transaction(this.db, async db => {
      await copyCandidateNotes(db, runId, result.versionId, kind, outputId);
      if (outputId) await updateOutputField(db, runId, outputId, kind, 'saved', result);
      else if (kind === 'image') await db.query("UPDATE agent_runs SET candidate=jsonb_set(candidate,'{saved}',$2::jsonb) WHERE id=$1", [runId, JSON.stringify(result)]);
      else await db.query("UPDATE agent_runs SET html_game=jsonb_set(html_game,'{saved}',$2::jsonb) WHERE id=$1", [runId, JSON.stringify(result)]);
    });
    return result;
  }

  private async confirmSavedOutput(projectId: string, ref: Reference, bytes: Buffer, writeDesktop?: LibraryPublishScope['writeDesktop']) {
    if (writeDesktop) {
      const digest = sha256(bytes);
      const relative = await currentSavedPath(this.db, projectId, ref, digest);
      await writeDesktop(relative, digest, digest, bytes);
    }
    return ref;
  }

  private async admitNext(): Promise<AdmittedRun | undefined> {
    const item = (await this.db.query<WorkItem>(`WITH next AS (
      SELECT r.id FROM agent_runs r JOIN conversations c ON c.id=r.conversation_id
      LEFT JOIN trial_workspaces t ON t.project_id=c.project_id
      WHERE r.state='queued' AND (t.id IS NULL OR (t.status='active' AND t.expires_at>clock_timestamp()))
        AND NOT EXISTS (SELECT 1 FROM agent_runs p WHERE p.conversation_id=r.conversation_id
          AND (p.state='running' OR p.state='queued' AND (p.created_at,p.id)<(r.created_at,r.id)))
      ORDER BY r.created_at,r.id FOR UPDATE OF r SKIP LOCKED LIMIT 1
    ) UPDATE agent_runs r SET state='running',started_at=now(),queued_by_user=false,updated_at=now() FROM next,
      conversations c JOIN projects p ON p.id=c.project_id LEFT JOIN trial_workspaces t ON t.project_id=c.project_id
      WHERE r.id=next.id AND c.id=r.conversation_id
      RETURNING ${runFields},r.desktop_agent AS "desktopAgent",r.unlimited_assets AS "unlimitedAssets",c.project_id AS "projectId",p.location AS "projectLocation",c.login,t.expires_at AS "expiresAt",r.stage_bytes::float8 AS "stageBytes",
        r.requested_model AS "requestedModel",r.requested_codex_preferences AS "requestedCodexPreferences",
        r.requested_acp_effort AS "requestedAcpEffort",r.supersedes_run_id AS "supersedesRunId",
        r.requested_connection AS "requestedConnection",c.pi_session AS "piSession",c.pi_connection AS "piConnection",
        c.codex_thread AS "codexThread",c.codex_host AS "codexHost",c.codex_tools_revision AS "codexToolsRevision",c.fork_run_id AS "forkRunId"`)).rows[0];
    if (!item) return;
    const controller = new AbortController();
    const output: RunOutput = { answer: '', tools: [], work: [] };
    const workspaceCanGenerate = this.config.codexImage || Boolean(this.config.imageLocalUrl);
    const interactive = !this.config.trial && !item.imageTask;
    const duration = interactive ? interactiveTurnTimeout : item.imageTask || workspaceCanGenerate ? imageTaskTimeout : shortAgentRunTimeout;
    const expires = item.expiresAt?.getTime();
    const deadline = watchAgentRun(controller.signal, expires ? Math.max(0, Math.min(duration, expires - Date.now())) : duration,
      interactive ? interactiveTurnIdleTimeout : undefined);
    const { signal, activity } = deadline;
    const running: ActiveRun = { conversationId: item.conversationId, controller, output, activity,
      approvals: new TurnApprovals(signal), inputs: new TurnInputs(signal), settled: Promise.withResolvers<void>() };
    this.active.set(item.id, running);
    return { item, running, deadline, workspaceCanGenerate, interactive, expires };
  }

  private async startReadyRuns() {
    while (!this.stopping) {
      const admission = this.admitNext();
      this.admitting = admission;
      const next = await admission.finally(() => { this.admitting = undefined; });
      if (!next) return;
      if (this.stopping) next.running.controller.abort();
      // The database admits only the first eligible turn in each conversation.
      const execute = () => assetSizePolicy.run(!this.config.trial && (Boolean(this.config.desktopWorkspaceToken) || next.item.unlimitedAssets),
        () => this.execute(next));
      const host = next.item.projectLocation?.host;
      void (this.ownerRuntime ? this.ownerRuntime.run(next.item.login, execute, host?.kind === 'ssh' ? host.destination : undefined) : execute()).catch(this.onError);
    }
  }

  private async execute({ item, running, deadline, workspaceCanGenerate, interactive, expires }: AdmittedRun) {
    const { controller, output } = running;
    const { signal, activity } = deadline;
    const charge = this.config.trial ? (kind: ModelCallKind) => chargeTrialModel(this.db, item.projectId, kind, item.id) : undefined;
    let status: 'succeeded' | 'failed' | 'cancelled' = 'succeeded', error: string | null = null;
    let candidate: Candidate | null = null, pending = Promise.resolve(), nextUpdateAt = 0, piSession: string | undefined;
    let gameSource: Reference | undefined;
    let revision: string | undefined;
    let checkpoint: RunCheckpoint | undefined, metrics: AgentTurnMetrics | undefined;
    let workLength = 0;
    let persistedSubagents: RunOutput['subagents'];
    let progressTimer: ReturnType<typeof setTimeout> | undefined;
    const publish = () => {
      progressTimer = undefined;
      this.progressEvents.emit(item.id, output);
    };
    const publishSoon = () => { progressTimer ??= setTimeout(publish, 40); };
    const clearStreamingText = () => {
      if (!output.streamingText) return;
      output.streamingText = undefined;
      publishSoon();
    };
    const flush = (force = false) => {
      publishSoon();
      if (!force && Date.now() < nextUpdateAt) return;
      nextUpdateAt = Date.now() + 220;
      const text = output.answer, events = JSON.stringify(output.tools), work = JSON.stringify(output.work);
      const subagents = persistedSubagents !== output.subagents ? JSON.stringify(output.subagents ?? []) : null;
      persistedSubagents = output.subagents;
      pending = pending.then(async () => {
        await this.db.query("UPDATE agent_runs SET answer=$2,tools=$3,work=$4,subagents=COALESCE($5::jsonb,subagents),updated_at=now() WHERE id=$1 AND state='running'",
          [item.id, text, events, work, subagents]);
      }).catch(this.onError);
    };
    try {
      if (this.stopping || (await getRun(this.db, item.projectId, item.login, item.id)).status !== 'running') controller.abort();
      signal.throwIfAborted();
      const project = await requireProject(this.db, item.projectId, item.login, 'owner');
      if (this.ownerRuntime && !isDeepStrictEqual(item.projectLocation?.host, project.location?.host)) {
        throw new AppError(409, '工程主机已变化，请重新发送。');
      }
      const settings = this.ownerRuntime ? await this.ownerRuntime.settings(item.login, project.location) : this.settings;
      const runConfig = this.ownerRuntime ? { ...this.config, imageLocalUrl: settings.image().url || undefined, vision: settings.vision() } : this.config;
      const versioned = projectUsesVersions(project);
      if (item.desktopAgent !== projectRunsOnDesktop(project)) throw desktopAgentUnavailable();
      const desktop = item.desktopAgent ? this.desktopAgents.get(item.id, item) : undefined;
      const remote = desktop ? await desktop.profile()
        : this.ownerRuntime ? undefined : await this.remoteProfile(remoteAgentDestination(this.config, project.location), signal);
      if (item.plugin) await validateRunPlugin(item.plugin, project, this.config, settings, remote, item.imageTask);
      const skill = item.skillId ? await validateRunSkill(this.config, item.login, item.runner, item.imageTask, remote,
        item.skillId, this.ownerRuntime?.skills?.(item.login, project.location), true) : undefined;
      const planMode = item.planMode === true;
      const transport = remote?.transport ?? this.remoteAgents;
      const permissionMode = item.imageTask || planMode ? undefined : executionPermission(this.config, item.login, item.runner, item.permissionMode, remote);
      const projectDirectory = permissionMode || ((planMode || item.skillId) && item.login === this.config.owner)
        ? projectExecutionPath(project.location, this.config.localMode) : undefined;
      const canGenerate = !planMode && (remote ? Boolean(remote.description.localImage?.available || remote.description.codexImage && remote.description.codex.available)
        : this.ownerRuntime ? Boolean(runConfig.imageLocalUrl) : workspaceCanGenerate);
      const imageHost = remote && remoteImageService(transport, remote.destination);
      const stage = await AgentStage.prepare(this.directory(item.id), item.references, this.files, this.config.trial ? item.stageBytes : undefined,
        async (id, outputId) => this.readCandidate(await getRun(this.db, item.projectId, item.login, id), outputId),
        ref => readRunAttachment(this.db, item.id, ref), note => visualImage(this.db,item.projectId,note.id,true,item.login), Boolean(this.config.desktopWorkspaceToken) || unlimitedAssetBytes());
      running.stage = stage;
      const publishScope: LibraryPublishScope = { projectId: item.projectId, actor: item.login, runId: item.id,
        checkDesktopDirectory: Boolean(this.config.desktopWorkspaceToken), unlimitedAssets: stage.unlimitedAssets,
        writeDesktop: desktop ? (relative, digest, previous, bytes) => desktop.writeAsset(relative, digest, previous, bytes, signal) : undefined };
      const userInstructions = async () => {
        const { rows: [current] } = await this.db.query<Pick<AgentRun, 'steering'>>('SELECT steering FROM agent_runs WHERE id=$1', [item.id]);
        return [item.prompt, ...(current?.steering ?? []).map(message => message.text)].join('\n');
      };
      const generated = generatedAssets(this.db, this.files, publishScope, item.conversationId, stage, id => this.directory(id), userInstructions, signal);
      const codexChat = item.runner === 'codex' && !item.imageTask && !this.config.trial;
      const sink = {
        activity,
        subagent: codexChat ? (agent: NonNullable<AgentRun['subagents']>[number]) => {
          if ((output.subagents?.length ?? 0) >= maxTurnSubagents && !output.subagents?.some(item => item.id === agent.id)) return;
          output.subagents = mergeSubagents(output.subagents, [agent]);
          activity();
          flush();
        } : undefined,
        requestInput: codexChat ? (value: unknown) => deadline.waitForUser(running.inputs.request(value)) : undefined,
        cancelInput: (key: string) => running.inputs.cancel(key),
        streamText(delta: string) {
          const visible = output.streamingText ?? '';
          const text = delta.slice(0, 60_000 - visible.length);
          if (!text) return;
          output.streamingText = visible + text;
          activity();
          publishSoon();
        },
        text(delta: string, settlesStream?: boolean) {
          if (settlesStream) clearStreamingText();
          if (!delta) return;
          activity();
          if (output.answer.length >= 60_000) return;
          output.answer += delta.slice(0, 60_000 - output.answer.length);
          flush();
        },
        commentary(delta: string, settlesStream?: boolean) {
          if (settlesStream) clearStreamingText();
          activity();
          const text = delta.replaceAll('\u0000', '').slice(0, 40_000 - workLength);
          if (!text) return;
          const afterTools = output.tools.length;
          const last = output.work.at(-1);
          if (last?.kind === 'commentary' && last.afterTools === afterTools) last.text += text;
          else if (output.work.length < 120) output.work.push({ kind: 'commentary', text, afterTools });
          else return;
          workLength += text.length;
          flush();
        },
        thinking() {
          activity();
          const afterTools = output.tools.length;
          const last = output.work.at(-1);
          if (output.work.length >= 120 || last?.kind === 'thinking' && last.afterTools === afterTools) return;
          output.work.push({ kind: 'thinking', afterTools });
          flush();
        },
        tool(event: ToolEvent) {
          activity();
          if (output.tools.length >= 120) return;
          output.tools.push(event);
          flush(true);
        },
        setSteering(steer?: SteerTurn) { running.steer = steer; },
        approve: permissionMode ? (value: unknown) => deadline.waitForUser(running.approvals.request(value)) : undefined,
      } satisfies TurnSink;
      const runUrl = `/api/projects/${item.projectId}/runs/${item.id}`;
      const originalUrl = runUrl + '/original';
      const conversationContext = conversationQuoteContext(item.conversationQuotes);
      const imageSource = (ref?: ReferenceSnapshot): Candidate['source'] => ref && !ref.external && !ref.candidateRunId
        ? { assetId: ref.assetId, versionId: ref.versionId, filename: ref.version.filename, mime: ref.version.mime } : undefined;
      if (item.imageTask) {
        const excerpts = conversationContext + markdownQuoteContext(item.markdownQuote, versioned) + attachmentAnnotationContext(item.references);
        const prompt = excerpts ? excerpts + '本轮需求：' + item.prompt : item.prompt;
        await runImageTask(runConfig, item.imageTask, prompt, stage, originalUrl, signal, sink, async image => {
          await this.db.query("UPDATE agent_runs SET image_generation=$2,model=$3 WHERE id=$1 AND state='running'", [item.id, image, image.model]);
        }, charge, imageHost);
      } else {
        const model = remote ? remoteModel(remote, item.runner, item.builtinModel) : settings.model(item.runner, item.builtinModel);
        const custom = Boolean(remote) || settings.isCustom(item.runner, item.builtinModel);
        revision = remote ? remoteAgentRevision(remote, item.runner, item.builtinModel) : model ? connectionRevision(model) : undefined;
        if (item.requestedConnection && item.requestedConnection !== revision) throw new AppError(409, 'Agent 接入已更新，请重新发送。');
        const compact = Boolean(model?.maxReferences);
        const images = item.references.filter(ref => imageMimes.includes(ref.version.mime));
        if (model?.maxReferences && images.length > model.maxReferences) throw new AppError(400, localReferenceLimit);
        const recent = (await this.db.query<{ prompt: string; answer: string; steering: AgentRun['steering']; runner: Runner; checkpoint: RunCheckpoint | null;
          subagents: AgentRun['subagents']; conversationId: string }>(`${conversationHistory}
          SELECT r.prompt,r.answer,r.steering,r.runner,r.checkpoint,r.subagents,r.conversation_id AS "conversationId" ${visibleHistoryRuns}
          WHERE r.id<>$4 AND (r.id=$5 OR (r.state='succeeded' AND r.image_task IS NULL))
          ORDER BY r.created_at DESC,r.id DESC LIMIT $6`, [item.projectId, item.login, item.conversationId, item.id, item.forkRunId, compact ? 2 : 6])).rows;
        const history = (rows: typeof recent) => [...rows].reverse()
          .map(entry => ({ prompt: entry.prompt.slice(0, compact ? 600 : 2000) +
            (entry.steering ?? []).map(message => '\n用户引导：' + message.text).join('').slice(0, compact ? 400 : 2000),
          answer: entry.answer.slice(0, compact ? 700 : 2600) }));
        const nativeImage = !planMode && item.runner === 'codex' && (remote ? Boolean(remote.description.codexImage && remote.description.codex.available) : this.config.codexImage);
        const browser = this.browsers.forTurn(item.id, item);
        const blenderEnabled = item.plugin === 'blender';
        const instructions = (planMode ? planInstructions :
          workspaceInstructions(canGenerate, nativeImage, true, versioned, Boolean(browser), Boolean(permissionMode))
            + (blenderEnabled ? '\n用户本轮选择了 Blender 插件。' + (project.location || settings.hostedBlender !== undefined ? '用 list_model_files 查找工程里的模型。' : '')
              + '用 blender_model 建模。完成后保存 GLB 和可编辑的 Blender 工程。更新工程里已有的模型时，使用 save_generated_outputs 指定 GLB 和 Blender 原工程各自的准确目标。' : ''));
        const previousOutput = async (kind: 'game' | 'model', outputId?: string, runId?: string) => {
          const legacy = kind === 'game' ? 'html_game' : 'blender_model';
          return (await this.db.query<AgentRun>(`${conversationHistory} SELECT ${runFields} ${visibleHistoryRuns}
            WHERE ($4::uuid IS NULL OR r.id=$4) AND (($5::uuid IS NULL AND r.state='succeeded' AND r.${legacy} IS NOT NULL)
              OR EXISTS(SELECT 1 FROM agent_outputs o WHERE o.run_id=r.id AND o.data->>'kind'=$6 AND ($5::uuid IS NULL OR o.id=$5)))
            ORDER BY r.created_at DESC,r.id DESC LIMIT 1`,
          [item.projectId, item.login, item.conversationId, runId ?? null, outputId ?? null, kind])).rows[0];
        };
        const { workspaceTools } = await import('./agent-tools.ts');
        signal.throwIfAborted();
        const availableTools = workspaceTools(this.db, this.files, item.projectId, item.login, stage, signal, canGenerate, versioned, async (offset, outputId) => {
          const previous = await previousOutput('game', outputId);
          if (!previous) return { found: false };
          const prior = selectOutput(previous, 'game', outputId);
          const game = prior?.game ?? previous.htmlGame!;
          const source = (await this.readGame(previous, undefined, prior?.id)).toString('utf8');
          gameSource = game.saved ?? game.basedOn;
          const end = Math.min(offset + 8000, source.length);
          return { filename: game.filename, outputId: prior?.id, html: source.slice(offset, end), nextOffset: end < source.length ? end : undefined };
        }, {
          readSkillFile: skill?.read,
          runId: item.id,
          gameSource: () => gameSource,
          manageAssets: !desktop || desktop.canManageLibrary ? { runId: item.id, changeDesktop: desktop
            ? change => desktop.request<void>(desktop.destination, 'changeAsset', change, { signal }) : undefined } : undefined,
          repository: !this.config.trial && (desktop ? desktop.canManageLibrary
            : project.location?.host.kind === 'ssh' || !project.location && this.ownerRuntime?.repository)
            ? async (query, offset) => {
              const current = await requireProject(this.db, item.projectId, item.login, 'owner');
              if (!isDeepStrictEqual(current.location, project.location)) throw new AppError(409, '工程目录或版本管理设置已变化，请重新发送。');
              if (!current.location && this.ownerRuntime?.repository) return this.ownerRuntime.repository(current, item.login, query, offset);
              return agentRepository(current.location, query, desktop
                ? (provider, operation) => desktop.request(desktop.destination, 'repository', { provider, query: operation }, { signal }) : undefined, offset);
            } : undefined,
          blender: blenderEnabled ? {
            libraryInputs: settings.hostedBlender !== undefined,
            list: project.location && settings.hostedBlender === undefined ? async input => {
              const params = { ...input, projectDirectory: projectExecutionPath(project.location, this.config.localMode) };
              return remote ? transport.request(remote.destination, 'blenderList', params, { signal }) : listBlenderInputs(settings, params);
            } : undefined,
            build: async (input, source) => {
              if (!validProjectNamePart(input.filename) || !/\.glb$/i.test(input.filename)) throw new AppError(400, '请指定 GLB 文件名。');
              if (input.previous || input.previousRunId || input.previousOutputId) {
                const current = !input.previousRunId && findOutput(stage.outputs, 'model', input.previousOutputId);
                let original: Buffer;
                if (current) original = await readOutputFile(outputDirectory(stage.directory, current.id), 'model.blend', current.model.blendSha256);
                else {
                  const previous = await previousOutput('model', input.previousOutputId, input.previousRunId);
                  if (!previous) throw new AppError(404, '此会话没有可继续编辑的建模候选。');
                  original = await this.readBlender(previous, 'blend', input.previousOutputId);
                }
                source = { filename: 'previous.blend', data: original.toString('base64') };
              }
              const params = { projectDirectory: projectExecutionPath(project.location, this.config.localMode),
                projectPath: input.projectPath, source, operations: input.operations };
              const result = await decodeBlenderResult(remote ? await transport.request(remote.destination, 'blender', params, { signal })
                : await runBlender(settings, params, signal, stage.unlimitedAssets), stage.unlimitedAssets);
              signal.throwIfAborted();
              const model = { filename: input.filename, sha256: result.glbInfo.sha256, bytes: result.glb.length,
                blendSha256: result.blendInfo.sha256, blendBytes: result.blend.length };
              const candidate = await stage.writeBlenderModel(model, result.glb, result.blend, input.temporary);
              return { ...model, outputId: candidate.id, sceneElements: modelSceneTerms(result.glb, 'model/gltf-binary') };
            },
          } : undefined,
          writeDesktop: publishScope.writeDesktop,
          generated,
          generateImage: async request => {
            signal.throwIfAborted();
            const source = request.versionId ? stage.lookup(request.versionId) : undefined;
            const candidateSource = imageSource(source);
            const codexImage = remote ? remote.description.codexImage && remote.description.codex.available : this.config.codexImage;
            const localImage = remote ? remote.description.localImage?.available : runConfig.imageLocalUrl;
            const result = await recordImageOutput(stage, runUrl, request.filename ?? imageName(), async (output, url) => {
              if (codexImage && (!model || !localImage)) return runCodexChatImage(this.config, output, request, url, signal, sink, imageHost);
              let generation: ImageGeneration | undefined;
              await runLocalChatImage(runConfig, output, request, url, signal, sink, async image => { generation = image; }, charge, imageHost);
              if (!generation) throw new AppError(422, '没有可用的生成图像。');
              return generation;
            }, candidateSource, request.temporary);
            return { outputId: result.id, filename: result.image.filename, sha256: result.image.sha256 };
          },
          browser: browser && {
            documentsOnly: Boolean(this.ownerRuntime),
            run: command => browser.execute(command, signal),
            game: async outputId => {
              const draft = findOutput(stage.outputs, 'game', outputId);
              const previous = draft ? undefined : await previousOutput('game', outputId);
              const selected = draft ?? (previous && selectOutput(previous, 'game', outputId));
              const game = selected?.game ?? previous?.htmlGame;
              if (!game && !outputId && this.ownerRuntime) {
                const { rows: [entry] } = await this.db.query<Reference & { filename: string }>(`SELECT a.id AS "assetId",v.id AS "versionId",v.filename
                  FROM assets a JOIN asset_versions v ON a.latest_id=v.id JOIN file_objects f ON f.sha256=v.sha256
                  WHERE a.project_id=$1 AND a.deleted_at IS NULL AND NOT a.host_missing AND COALESCE(v.mime,f.mime)='text/html'
                  ORDER BY (v.filename='index.html' AND a.folder='') DESC,a.updated_at DESC LIMIT 1`, [item.projectId]);
                if (entry) return { filename: entry.filename,
                  previewUrl: `/api/projects/${item.projectId}/assets/${entry.assetId}/versions/${entry.versionId}/html-preview` };
              }
              if (!game) throw new AppError(404, '当前会话没有可试玩的游戏。请先生成 HTML。');
              return { filename: game.filename, previewUrl: `/api/projects/${item.projectId}/runs/${previous?.id ?? item.id}/html-game`
                + outputQuery(selected?.id, { revision: game.sha256 }) };
            },
          },
        });
        const tools = planMode ? availableTools.filter(tool => planTools.has(tool.name)) : availableTools;
        const toolDefinitions = tools.map(({ name, label, description, schema }) => ({ name, label, description, schema }));
        // Codex registers dynamic tools only at thread/start.
        const toolsRevision = sha256(JSON.stringify(toolDefinitions));
        const codexHost = remote?.destination ?? null;
        const codexThread = item.codexHost === codexHost && item.codexToolsRevision === toolsRevision ? item.codexThread : null;
        const previousSubagents = codexThread && codexChat ? [...recent].reverse().reduce((children, run) =>
          run.conversationId === item.conversationId && run.checkpoint?.runtime === 'codex' && run.checkpoint.threadId === codexThread &&
          (run.checkpoint.host ?? null) === codexHost && run.subagents ? mergeSubagents(children, run.subagents).slice(-maxTurnSubagents) : children,
        [] as NonNullable<AgentRun['subagents']>) : undefined;
        const codexSource = item.runner === 'codex' && !codexThread ? recent.find(entry => entry.checkpoint?.runtime === 'codex'
          && (entry.checkpoint.host ?? null) === codexHost && entry.checkpoint.toolsRevision === toolsRevision) : undefined;
        const handoff = recent.findIndex(entry => codexSource ? entry === codexSource : isBuiltinRunner(item.runner)
          ? isBuiltinRunner(entry.runner) : entry.runner === item.runner);
        const transfer = history(handoff === -1 ? recent : recent.slice(0, handoff));
        await refreshHostCatalog(this.db, item.projectId);
        const assetCount = await projectAssetCount(this.db, item.projectId);
        const referenceContext = (blenderEnabled ? (planMode ? '用户希望使用 Blender 实施计划。\n\n' : '本轮使用 Blender 插件，请调用 blender_model 完成建模。\n\n') : '')
          + await stage.attachmentContext() + conversationContext
          + (skill ? '\n用户为本轮选择了以下技能。使用它完成本轮需求，需要更多内容时用 read_skill_file 按相对路径读取。\n'
            + JSON.stringify({ name: skill.skill.name, files: skill.files, ...skill.instruction }) : '');
        const promptWith = (messages: ReturnType<typeof history>) =>
          turnPrompt(item.prompt, item.references, assetCount, messages, item.markdownQuote, referenceContext, versioned);
        const contextWith = (messages: ReturnType<typeof history>) =>
          turnContext(item.references, assetCount, messages, item.markdownQuote, referenceContext, versioned);
        const codexInput = item.runner === 'codex' ? {
          userText: item.prompt,
          context: contextWith(history(recent)),
          resumeContext: contextWith(transfer),
        } : undefined;
        const fork = model && item.forkRunId && !item.piSession
          ? (await this.db.query<{ checkpoint: RunCheckpoint | null; transcript: string | null; connection: string | null }>(
            `SELECT r.checkpoint,c.pi_session AS transcript,c.pi_connection AS connection
            FROM agent_runs r JOIN conversations c ON c.id=r.conversation_id WHERE r.id=$1 AND c.project_id=$2 AND c.login=$3`,
            [item.forkRunId, item.projectId, item.login])).rows[0] : undefined;
        let imageNumber = 0;
        const imageName = () => `候选图-${item.id.slice(0, 8)}-${++imageNumber}.png`;
        const recordNativeImage = async (image: CodexTurnImage) => {
          signal.throwIfAborted();
          const ref = images.length === 1 ? images[0].versionId : undefined;
          await recordImageOutput(stage, runUrl, imageName(), (output, url) =>
            recordConversationImage(output, image, item.prompt, ref, url, signal, sink), imageSource(ref ? images[0] : undefined));
        };
        const reusedTranscript = async () => {
          const compatible = item.piConnection ? item.piConnection === revision : !custom;
          if (compatible && item.piSession != null) return item.piSession;
          if (fork?.checkpoint?.runtime !== 'pi' || fork.connection !== revision || !fork.transcript) return null;
          const { forkPiTranscript } = await import('./pi.ts');
          signal.throwIfAborted();
          return forkPiTranscript(fork.transcript, fork.checkpoint.leaf, stage.directory) ?? null;
        };
        const rememberThread = async (threadId: string) => {
          await this.db.query('UPDATE conversations SET codex_thread=$2,codex_host=$3,codex_tools_revision=$4 WHERE id=$1',
            [item.conversationId, threadId, codexHost, toolsRevision]);
        };
        const acpPrevious = isAcpRunner(item.runner) && !item.supersedesRunId
          ? (await this.db.query<{ checkpoint: RunCheckpoint | null; requestedModel: string | null; requestedEffort: string | null }>(
            `SELECT checkpoint,requested_model AS "requestedModel",requested_acp_effort AS "requestedEffort" FROM agent_runs
              WHERE conversation_id=$1 AND id<>$2 AND image_task IS NULL ORDER BY created_at DESC,id DESC LIMIT 1`,
            [item.conversationId, item.id])).rows[0] : undefined;
        const acpSource = acpPrevious?.requestedModel === item.requestedModel && acpPrevious?.requestedEffort === item.requestedAcpEffort
          ? acpPrevious?.checkpoint : undefined;
        const acpSessionId = acpSource?.runtime === 'acp' && acpSource.runner === item.runner && acpSource.host === remote?.destination &&
          acpSource.permissionMode === permissionMode && acpSource.projectDirectory === projectDirectory
          ? acpSource.sessionId : undefined;
        let lastGoal: CodexGoal | null | undefined;
        const publishGoal = (goal: CodexGoal | null) => {
          if (isDeepStrictEqual(lastGoal, goal)) return;
          lastGoal = goal;
          pending = pending.then(async () => {
            await this.db.query('UPDATE conversations SET codex_goal=$2,updated_at=clock_timestamp() WHERE id=$1',
              [item.conversationId, goal]);
            output.goalProgressRevision = (output.goalProgressRevision ?? 0) + 1;
            progressTimer ??= setTimeout(publish, 40);
          }).catch(this.onError);
        };
        if (remote) {
          if (item.goalAction && !remote.description.codex.goals) throw new AppError(409, '请更新执行主机以使用 Codex 原生目标。');
          const transcript = model ? await reusedTranscript() : null;
          const result = await transport.request<RemoteTurn>(remote.destination, 'turn', {
            runner: !remote.description.builtinModels && isBuiltinRunner(item.runner) && item.builtinModel === 'pi-local' ? 'pi-local' : item.runner,
            builtinModel: item.builtinModel, builtinLevel: item.builtinLevel, conversationId: item.conversationId,
            images: model?.input && !model.input.includes('image') ? [] : await stage.images(),
            tools: toolDefinitions,
            instructions, requestedModel: item.requestedModel, preferences: item.requestedCodexPreferences,
            threadId: codexThread, fork: codexSource?.checkpoint, transcript, acpSessionId, acpEffort: item.requestedAcpEffort,
            permissionMode, projectDirectory, planMode: planMode || undefined, skillId: item.skillId ?? undefined,
            requestedConnection: remoteBuiltinModel(remote.description, item.runner, item.builtinModel)?.revision,
            text: promptWith(transcript ? transfer : history(recent)),
            resumeText: promptWith(transfer),
            streamImages: nativeImage, streamText: true, reportActivity: interactive, reportWork: true, goalAction: item.goalAction ?? undefined,
            reportSubagents: codexChat, requestUserInput: codexChat, previousSubagents,
            ...codexInput,
          }, {
            signal,
            onEvent: async (event, value) => {
              if (event === 'text' && typeof value === 'string') sink.text(value);
              if (event === 'commentary' && typeof value === 'string') sink.commentary(value);
              if (event === 'streamText' && value && typeof value === 'object' && 'delta' in value && typeof value.delta === 'string') {
                const phase = 'phase' in value ? value.phase : undefined;
                if (phase === 'answer') sink.text(value.delta, true);
                else if (phase === 'commentary') sink.commentary(value.delta, true);
                else if (phase === undefined) sink.streamText(value.delta);
              }
              if (event === 'thinking' && value === true) sink.thinking();
              if (event === 'tool' && value && typeof value === 'object') sink.tool(value as ToolEvent);
              if (codexChat && event === 'subagent') {
                const child = subagentSnapshot.safeParse(value);
                if (child.success) sink.subagent?.(child.data);
              }
              if (codexChat && event === 'inputCancelled' && typeof value === 'string') sink.cancelInput(value);
              if (event === 'thread' && typeof value === 'string' && item.runner === 'codex') await rememberThread(value);
              if (event === 'activity' && value === true) activity();
              if (item.goalAction && event === 'goal') publishGoal(value === null ? null : codexGoalSchema.parse(value));
              if (item.goalAction && event === 'goalReady') running.goal = value === true ? change =>
                transport.request<CodexGoal | null>(remote.destination, 'goal', { conversationId: item.conversationId, change },
                  { signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]) }) : undefined;
              if (event === 'steerReady') sink.setSteering(value === true ? (id, prompt) =>
                transport.request<void>(remote.destination, 'steer', { conversationId: item.conversationId, id, prompt },
                  { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) }) : undefined);
            },
            onCall: async (call, name, value) => {
              signal.throwIfAborted();
              if (call === 'approval') return await sink.approve?.(value) === true;
              if (call === 'input') return await sink.requestInput?.(value) ?? {};
              if (call === 'validation') return stage.validation();
              if (call === 'candidate') return stage.candidate();
              if (call === 'image') {
                if (!nativeImage || !value || typeof value !== 'object') throw new AppError(403, '此任务未授权接收生成图像。');
                const image = value as NonNullable<RemoteTurn['image']> & { model?: string };
                if (typeof image.bytes !== 'string') throw new AppError(422, '远程图像数据无效。');
                await recordNativeImage({ bytes: decodeImageBytes(image.bytes, stage.unlimitedAssets),
                  model: typeof image.model === 'string' ? image.model.slice(0, 240) : 'Codex Image',
                  providerRef: typeof image.providerRef === 'string' ? image.providerRef.slice(0, 160) : undefined });
                return true;
              }
              const tool = tools.find(tool => tool.name === name);
              if (!tool) throw new AppError(403, '当前任务未注册该素材工具。');
              return tool.execute(value);
            },
          });
          sink.setSteering();
          signal.throwIfAborted();
          piSession = result.transcript;
          checkpoint = result.checkpoint && result.checkpoint.runtime !== 'pi' ? { ...result.checkpoint, host: remote.destination } : result.checkpoint;
          if (checkpoint?.runtime === 'codex') checkpoint.toolsRevision = toolsRevision;
          if (checkpoint?.runtime === 'acp') checkpoint = { ...checkpoint, permissionMode, projectDirectory };
          metrics = result.metrics;
          await this.db.query("UPDATE agent_runs SET model=$2 WHERE id=$1 AND state='running'", [item.id, result.model]);
          if (result.image && item.runner === 'codex' && canGenerate) {
            await recordNativeImage({ ...result.image, bytes: decodeImageBytes(result.image.bytes, stage.unlimitedAssets), model: result.model ?? 'Codex Image' });
          }
        } else if (isAcpRunner(item.runner)) {
          if (!settings.providerEnabled(item.runner)) throw new AppError(503, '执行主机已停用此智能体。');
          const result = await this.acp.run(item.runner, { conversationId: item.conversationId, sessionId: acpSessionId, permissionMode, projectDirectory,
            model: item.requestedModel, effort: item.requestedAcpEffort, instructions, text: promptWith(history(recent)),
            resumeText: promptWith(transfer), images: () => stage.images(), signal, sink, tools });
          checkpoint = { runtime: 'acp', runner: item.runner, sessionId: result.sessionId, permissionMode, projectDirectory };
          metrics = result.metrics;
          await this.db.query("UPDATE agent_runs SET model=$2 WHERE id=$1 AND state='running'", [item.id, result.model]);
        } else if (model) {
          await this.db.query("UPDATE agent_runs SET model=$2 WHERE id=$1 AND state='running'", [item.id, model.model]);
          const { runPi } = await import('./pi.ts');
          signal.throwIfAborted();
          const transcript = await reusedTranscript();
          const prompt = promptWith(transcript ? transfer : history(recent));
          const result = await runPi(model, stage, prompt, signal, sink, tools, instructions, transcript, charge, item.builtinLevel);
          piSession = result.transcript;
          metrics = result.metrics;
          if (result.leaf) checkpoint = { runtime: 'pi', leaf: result.leaf };
        } else if (item.runner === 'codex') {
          if (!this.config.codexChat) throw new AppError(503, '当前工作区未启用 Codex。');
          const result = await this.codex.run({
            directory: join(this.config.dataDir, 'agent-sessions', item.conversationId), stage, permissionMode, projectDirectory,
            planMode, skillId: item.skillId ?? undefined, goalAction: item.goalAction ?? undefined,
            onGoal: publishGoal, setGoalControl: control => { running.goal = control; },
            threadId: codexThread, model: item.requestedModel, preferences: item.requestedCodexPreferences, signal, sink, tools, instructions,
            previousSubagents,
            fork: codexSource?.checkpoint?.runtime === 'codex' ? codexSource.checkpoint : undefined,
            text: promptWith(history(recent)), resumeText: promptWith(transfer),
            ...codexInput,
            publishImage: recordNativeImage,
            rememberThread,
          });
          signal.throwIfAborted();
          checkpoint = { ...result.checkpoint, runtime: 'codex', toolsRevision };
          metrics = result.metrics;
          await this.db.query("UPDATE agent_runs SET model=$2 WHERE id=$1 AND state='running'", [item.id, result.model]);
        } else throw new AppError(503, '内置模型配置不可用。');
      }
      signal.throwIfAborted();
      const report = await stage.candidate();
      if (report && report.sha256 !== stage.savedCandidateDigest && !stage.outputs.some(output => output.kind === 'file' && output.file.sha256 === report.sha256)) {
        const source = item.imageTask?.mode === 'edit' ? item.references[0]
          : stage.candidateSourceVersion ? stage.findReference(stage.candidateSourceVersion) : undefined;
        candidate = { ...report, source: imageSource(source), fileUrl: runUrl + '/candidate' };
      }
      if (!report && await stage.hasOutput()) throw new AppError(422, '候选未通过本轮规格检查。请查看工具记录后重试。');
      if (!item.planMode && (stage.outputs.length || candidate)) {
        const saved = await generated.finish(candidate, item.imageTask?.mode === 'edit');
        candidate = saved.candidate;
        if (saved.changed) sink.tool({ name: 'save_output_to_library', phase: 'finished', detail: '已保存资源', action: { type: 'refreshAssets' } });
      }
      if ((stage.outputs.length || candidate || stage.savedCandidateDigest) && !output.answer) output.answer = '本轮资源处理已完成。';
      if (!output.answer && !candidate && !item.goalAction) throw new Error('Agent finished without a reply or a verified candidate.');
    } catch (cause) {
      status = controller.signal.aborted || !signal.aborted && cause instanceof AppError && cause.statusCode === 499 ? 'cancelled' : 'failed';
      error = status === 'cancelled' ? null : expires && Date.now() >= expires ? '试用已到期，任务已停止。' : signal.reason instanceof AppError ? signal.reason.message :
        cause instanceof AppError ? cause.message : 'Agent 未完成请求。请检查运行状态后重试。';
      if (status === 'failed') this.onError(cause);
    } finally {
      try {
        deadline.close();
        running.steer = undefined;
        running.approvals.close();
        running.inputs.close();
        this.browsers.close(item.id);
        this.desktopAgents.close(item.id);
        clearStreamingText();
        if (progressTimer) { clearTimeout(progressTimer); publish(); }
        await pending;
        await running.stage?.releaseLibraryAssets().catch(this.onError);
        await rm(join(this.directory(item.id), 'pi-session.jsonl'), { force: true }).catch(this.onError);
        if (this.config.trial) await this.measureStage(item.id).catch(this.onError);
        await transaction(this.db, async db => {
          const finished = await db.query(`UPDATE agent_runs SET state=$2,answer=$3,tools=$4,candidate=$5,error=$6,metrics=$7,checkpoint=$8,work=$9,subagents=$10,updated_at=now(),completed_at=now()
            WHERE id=$1 AND state='running'`,
          [item.id, status, output.answer, JSON.stringify(output.tools), candidate, error, metrics, status === 'succeeded' ? checkpoint : null,
            JSON.stringify(output.work), JSON.stringify(output.subagents ?? [])]);
          if (finished.rowCount && running.stage?.outputs.length) await appendOutputs(db, item.id, running.stage.outputs);
          if (finished.rowCount && status === 'succeeded' && piSession) {
            await db.query('UPDATE conversations SET pi_session=$2,pi_connection=$3 WHERE id=$1', [item.conversationId, piSession, revision]);
          }
        });
      } finally {
        this.active.delete(item.id);
        running.settled.resolve();
      }
    }
  }
}
