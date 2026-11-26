import { getLanguage, uiText, useLanguage } from './language.ts';
import { Fragment, lazy, memo, Suspense, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, Ref } from 'react';
import { conversationGoalLimit, iconTemplate, isAcpRunner, isBuiltinRunner, maxAgentAttachmentAnnotationChars, maxAgentAttachmentBytes, maxAgentReferences, maxConversationQuoteChars, maxConversationQuotes, outputQuery, projectRunsOnDesktop, projectUsesVersions, runnerNames, runnerPermissionModes, supportsPlanMode } from '../shared/contracts.ts';
import type { AgentApproval, AgentNotificationTarget, AgentPermissionMode, AgentProgress, AgentRun, BlenderFileFormat, BlenderSavedFiles, BlenderSaveIntent, BuiltinModelChoice, Capabilities, CodexPreferences, Conversation, ConversationQuote, Gallery, ImageTask, MarkdownQuote, Project, ReasoningLevel, Reference, Runner, ToolEvent, Version, WorkspaceAction } from '../shared/contracts.ts';
import type { AgentOutput, BlenderModel, Candidate, CandidateFile, HtmlGame, ImageGeneration } from '../shared/contracts.ts';
import type { AgentFollowupMode, AgentSessionActivity, AgentSkill, AgentSubagent, BuiltinPluginId, GoalChange } from '../shared/contracts.ts';
import { applyAgentProgress, mergeSubagents } from '../shared/agent-progress.ts';
import { activityFromRuns } from '../shared/agent-activity.ts';
import { asepriteMime, imageMimes, mediaKind, mimeNames } from '../shared/media.ts';
import { AttachmentImageDialog, AttachmentChip, encodeAttachment, isAttachmentImage, SentAttachment } from './agent-attachment.tsx';
import type { AttachmentImage, DraftAttachment } from './agent-attachment.tsx';
import { api, describeError, fileSize, json, operationId } from './api.ts';
import { assetDropReferences, hasAssetDrag } from './asset-drop.ts';
import { AgentCopy } from './agent-copy.tsx';
import { AgentMessageRail } from './agent-message-rail.tsx';
import { AgentMessageQueue } from './agent-message-queue.tsx';
import { AgentMetrics } from './agent-metrics.tsx';
import { resultFilename } from './agent-output-cards.ts';
import { agentLibraryResults, indexAgentLibrary } from './agent-library-results.ts';
import type { PendingResultFile } from './agent-library-results.ts';
import { AgentBatchSave } from './agent-batch-save.tsx';
import { saveCandidateReference } from './agent-save-request.ts';
import type { GameOutput } from './agent-output-cards.ts';
import { AgentModelMenu, englishLabel, selectedExternalModel } from './agent-model-menu.tsx';
import { AgentGoalBar, goalShortcut } from './agent-goal.tsx';
import { AgentSelectionToken, AgentSlashMenu } from './agent-slash-menu.tsx';
import type { SlashGroup, SlashItem } from './agent-slash-menu.tsx';
import { notifyRun, stopBackgroundCheck, watchBackgroundRun } from './notifications.ts';
import { Brand } from './brand.tsx';
import { CandidatePreviewDialog, ImageCandidateCard } from './candidate-preview.tsx';
import type { CandidatePreview } from './candidate-preview.tsx';
import type { VisualNote } from '../shared/visual-annotations.ts';
import { annotationFile, annotationPrompt, useCandidateAnnotations } from './annotation-bindings.tsx';
import { blenderPlugin as blender } from './builtin-plugins.ts';
import { BlenderSaveDialog } from './blender-save-dialog.tsx';
import type { BlenderSaveDestination } from './blender-save-dialog.tsx';
import type { DesktopAgentSelection, Theme } from './desktop.ts';
import { ComposerMenu } from './composer-menu.tsx';
import { desktop } from './desktop.ts';
import { QuoteChip, QuoteSelection, SentConversationQuotes } from './conversation-quotes.tsx';
import type { DraftConversationQuote } from './conversation-quotes.tsx';
import { MediaThumbnail, mediaIcon } from './media-thumbnail.tsx';
import { Icon } from './workspace-chrome.tsx';
import { AgentProviderLogo } from './agent-provider-logo.tsx';
import { RunInputRequest, SubagentList } from './agent-subagents.tsx';
import './agent-panel.css';

const AgentMarkdown = lazy(() => import('./agent-markdown.tsx'));
const AgentModelPreview = lazy(() => import('./model-preview.tsx').then(module => ({ default: module.AgentModelPreview })));
const AgentResourcePreview = lazy(() => import('./agent-resource-preview.tsx').then(module => ({ default: module.AgentResourcePreview })));

type OutputTarget = { runId: string; outputId?: string };
const sameOutput = (target: OutputTarget | undefined, runId: string, outputId?: string) =>
  target?.runId === runId && target.outputId === outputId;

export interface ComposerReference extends Reference { name: string; version: Version; count: number }
export interface ComposerReferenceLimits { total: number; images: number; imagesOnly?: boolean }
export interface ComposerAttachments {
  add(files: File[], context?: string): boolean;
  busy: boolean;
  saveDraft(): Promise<void>;
  reloadHistory(): Promise<void>;
  selection: AgentSelection;
}

interface Props {
  project: Project;
  defaultRunner: Runner;
  capabilitiesRevision: number;
  followupMode: AgentFollowupMode;
  references: ComposerReference[];
  markdownQuote?: MarkdownQuote;
  selected: ComposerReference | null;
  onReference(ref: ComposerReference): void;
  onRemove(versionId: string): void;
  onReferencesSent(versionIds: string[]): void;
  onRemoveMarkdownQuote(quote: MarkdownQuote): void;
  openPlugins?(): void;
  onInspect(ref: Reference): void;
  onSaved(): void;
  onPreviewSaved(ref: Reference): void;
  onLocateSaved(ref: Reference): void;
  onPreviewGame(game: { filename: string; previewUrl: string }): void;
  onBrowserRun?(run: AgentRun, key: string): void;
  saveFile(mutate: () => Promise<Reference>): Promise<Reference>;
  saveModel(intent: BlenderSaveIntent, mutate: () => Promise<BlenderSavedFiles>): Promise<BlenderSavedFiles>;
  theme: Theme;
  onWorkspaceAction(action: WorkspaceAction): void;
  syncAssets?(): Promise<unknown>;
  folder: string;
  gallery: Gallery;
  readGallery(): Promise<Gallery>;
  attachmentRef?: Ref<ComposerAttachments>;
  onDropReferences(refs: Reference[], limits: ComposerReferenceLimits): void;
  sessionId: string;
  conversation?: Conversation;
  createConversation(selection: AgentSelection): Promise<Conversation>;
  openConversation(selection: AgentSelection): Promise<Conversation>;
  remember(conversation: Conversation): void;
  onFork(conversation: Conversation): void;
  refreshConversations(): Promise<unknown>;
  runtime: ReturnType<typeof useAgentRuntime>;
  hostname?: string;
  selectedSession: boolean;
  hidden: boolean;
  readOnly?: boolean;
  trial?: boolean;
  showCodexQuota?: boolean;
  notificationRun?: AgentNotificationTarget;
  reportSession(id: string, tabId: string, activity: AgentSessionActivity | null, agents: AgentSubagent[], waiting: string[]): void;
  openSubagent(conversationId: string, subagentId: string): void;
}

const active = (run: AgentRun) => ['queued', 'running'].includes(run.status);
const waiting = (run: AgentRun) => run.queuedByUser && run.status === 'queued';
function RunAnswer({ answer, streamingText }: Pick<AgentRun, 'answer' | 'streamingText'>) {
  const text = answer + (streamingText ?? '');
  return text ? <div className="agent-answer" data-quote-role={streamingText ? undefined : 'assistant'}>
    <Suspense fallback={<p>{text}</p>}><AgentMarkdown answer={text} /></Suspense>
  </div> : null;
}
const queueHasContext = (run: AgentRun) => Boolean(run.goalAction || run.references.length || run.markdownQuote || run.conversationQuotes?.length
  || run.imageTask || run.skillId || run.plugin);
type Sending = { chips?: { name: string; key: string; attachment?: DraftAttachment; imageUrl?: string }[]; id: string; prompt: string; editId?: string; plugin?: BuiltinPluginId; mode?: AgentFollowupMode };
type SlashQuery = { start: number; end: number; query: string; skillsOnly?: boolean; mention?: boolean };
export type AgentSelection = Pick<Conversation, 'runner' | 'builtinModel' | 'builtinLevel' | 'codexModel' | 'codexPreferences' | 'acpModel' | 'acpEffort' | 'permissionMode' | 'planMode'>;
function builtinChoices(caps: Capabilities | undefined, trial?: boolean): BuiltinModelChoice[] {
  if (!caps) return [];
  if (caps.builtinModels) return caps.builtinModels;
  // Older SSH workers advertise their models in the two original capability fields.
  const runners = trial ? ['pi-local'] as const : ['pi', 'pi-local'] as const;
  return runners.flatMap(id => {
    const { model, available } = caps[id];
    return model ? [{ id, model, name: model, available, providerName: id === 'pi-local' ? '主机本地模型' : '模型服务',
      maxReferences: id === 'pi-local' ? 1 : undefined }] : [];
  });
}
const imageBackends = { codex: 'Codex Image', local: '主机图像服务' };
const speedNames: Readonly<Record<string, string>> = { default: 'Standard', fast: 'Fast', priority: 'Fast', ultrafast: 'Ultrafast' };
const permissions = {
  default: { tone: undefined, label: 'Ask for approval', detail: '需要授权的操作由你批准', icon: 'shield' },
  'auto-review': { tone: 'approval', label: 'Approve for me', detail: '由 Codex 审查符合条件的批准请求', icon: 'shieldCheck' },
  'full-access': { tone: 'unrestricted', label: 'Full access', detail: '允许在执行主机上操作，无需逐次批准', icon: 'shieldOff' },
} as const;
const reasoningNames: Readonly<Record<string, string>> = {
  off: 'Off', none: 'Off', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra High', max: 'Max', ultra: 'Ultra',
};
function reasoningName(id: string, name?: string) {
  return Object.hasOwn(reasoningNames, id) ? reasoningNames[id] : englishLabel(name, id, 'Unavailable');
}
const codexReasoningName = (id: string) => id === 'low' ? 'Light' : reasoningName(id);
function concreteEffort(id: string | null | undefined) {
  return Boolean(id && id.toLowerCase() !== 'default');
}
function preferredEffort<T extends string>(options: readonly T[], preferred?: string | null, saved?: string | null): T | null {
  return options.find(option => option === saved) ?? options.find(option => option === preferred)
    ?? options.find(option => option === 'medium') ?? options[0] ?? null;
}
const timeOptions = { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } as const;
const messageTimes = { 'zh-CN': new Intl.DateTimeFormat('zh-CN', timeOptions), en: new Intl.DateTimeFormat('en', timeOptions) };
const quoteLines = (quote: MarkdownQuote) => quote.startLine === quote.endLine
  ? uiText('第 {0} 行', quote.startLine) : uiText('第 {0} 至 {1} 行', quote.startLine, quote.endLine);
const toolNames: Readonly<Record<string, string>> = {
  find_assets: '查找素材', get_asset_version: '读取素材详情', read_attachment: '读取原文件', list_comments: '读取批注',
  rename_asset: '重命名素材', delete_asset: '删除素材', inspect_repository: '查看版本管理', update_repository: '修改版本管理',
  save_output_to_library: '保存生成资源', save_generated_outputs: '批量保存生成资源',
  list_generated_outputs: '查找生成结果', read_generated_output: '读取生成结果',
  run_action: '处理素材', validate_candidate: '验证候选', generate_image: '生成图像', open_asset: '读取素材预览', save_asset_edit: '保存素材修改',
  create_html_game: '制作 HTML 游戏', read_previous_game: '读取上次游戏',
  browser_open: '打开网页', browser_open_game: '打开游戏试玩', browser_snapshot: '读取网页',
  browser_list_devices: '查看设备预设', browser_set_device: '切换预览设备', browser_check_layout: '检查设备布局',
  browser_click: '点击网页', browser_type: '在网页输入', browser_press: '在网页按键', browser_screenshot: '截取网页',
};
const RunActivity = memo(function RunActivity({ run }: { run: AgentRun }) {
  useLanguage();
  const [clock, setClock] = useState(Date.now);
  const running = active(run);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  const ended = running ? clock : Date.parse(run.completedAt || run.updatedAt || run.createdAt);
  const seconds = Math.max(0, Math.floor((ended - Date.parse(run.startedAt || run.createdAt)) / 1000));
  const elapsed = (seconds >= 60 ? uiText('{0} 分 ', Math.floor(seconds / 60)) : '') + uiText('{0} 秒', seconds % 60);
  const status = run.status === 'queued' ? '排队中' : run.status === 'running' ? run.approvals?.length ? '等待批准' : '正在处理'
    : run.status === 'cancelled' ? '已停止' : run.status === 'failed' ? '处理失败' : '本轮已完成';
  const label = <><span className="agent-activity-dot" data-running={running} /><strong>{uiText(status)}</strong><small>{elapsed}</small></>;
  return <>{running && <div className="agent-activity-line">{label}</div>}
    {(run.tools.length > 0 || Boolean(run.work?.length)) && <RunWorkLog tools={run.tools} work={run.work} />}</>;
});

const RunWorkLog = memo(function RunWorkLog({ tools, work }: Pick<AgentRun, 'tools' | 'work'>) {
  useLanguage();
  const entries = [
    ...(work ?? []).map((note, index) => ({ key: 'note-' + index, order: note.afterTools * 2, note })),
    ...tools.map((tool, index) => ({ key: 'tool-' + index, order: index * 2 + 1, tool })),
  ].sort((left, right) => left.order - right.order);
  return <ul className="agent-work-log" aria-label={uiText('工作记录')} tabIndex={0}>
    {entries.map(entry => {
      if ('tool' in entry) {
        const { tool } = entry;
        return <li key={entry.key} className="agent-work-tool" data-failed={tool.failed || undefined}>
          <Icon name={tool.failed ? 'close' : tool.phase === 'started' ? 'clock' : 'check'} />
          <span>{uiText(toolNames[tool.name.replace(/^gamesparker_/, '')] ?? tool.name)}</span>
          <small>{uiText(tool.failed ? '失败' : tool.phase === 'started' ? '开始' : '完成')}</small>
          {tool.detail && <details><summary className="truncate">{tool.detail.split('\n')[0]}</summary><code>{tool.detail}</code></details>}
        </li>;
      }
      if (entry.note.kind === 'thinking') {
        return <li key={entry.key} className="agent-work-thinking"><Icon name="spark" /><span>{uiText('思考')}</span></li>;
      }
      return <li key={entry.key} className="agent-work-commentary agent-answer">
        <Suspense fallback={<p>{entry.note.text}</p>}><AgentMarkdown answer={entry.note.text} /></Suspense>
      </li>;
    })}
  </ul>;
});

function RunApproval({ approval, path }: { approval: AgentApproval; path: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function respond(allow: boolean) {
    setBusy(true); setError('');
    try { await api(path, json('POST', { allow })); }
    catch (cause) { setError(describeError(cause)); setBusy(false); }
  }
  return <section className="agent-approval" aria-label={uiText(approval.title)}>
    <strong><Icon name="shield" />{uiText(approval.title)}</strong>
    {approval.cwd && <small title={approval.cwd}>{approval.cwd}</small>}
    {approval.detail && <pre tabIndex={0}><code>{approval.detail}</code></pre>}
    {error && <p className="error" role="alert">{uiText(error)}</p>}
    <div className="row">
      <button type="button" disabled={busy} onClick={() => void respond(false)}>{uiText("拒绝")}</button>
      <button type="button" className="primary" disabled={busy} onClick={() => void respond(true)}>{uiText("批准一次")}</button>
    </div>
  </section>;
}

function updateSource(run: AgentRun, versioned: boolean, image: Candidate, generation?: ImageGeneration) {
  const pinned = generation?.referenceVersionId;
  const ref = run.references.find(ref => !ref.candidateRunId && !ref.external && imageMimes.includes(ref.version.mime) && (!pinned || ref.versionId === pinned));
  const source = image.source ?? (ref && { assetId: ref.assetId, versionId: ref.versionId, filename: ref.version.filename, mime: ref.version.mime });
  return versioned || source?.mime === 'image/png' ? source : undefined;
}

export function useAgentRuntime(project: Project, readOnly: boolean, trial: boolean, revision: number) {
  const [caps, setCaps] = useState<Capabilities>();
  const [capabilitiesError, setCapabilitiesError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const probe = useRef<AbortController>(undefined);
  const lastRevision = useRef(revision);
  const onDesktop = !trial && projectRunsOnDesktop(project);
  const sshHost = !trial && project.location?.host.kind === 'ssh' ? project.location.host.destination : undefined;
  const executionHost = onDesktop ? '本机' : sshHost;
  const runtimePrefix = onDesktop ? '/hosts/local' : sshHost ? `/projects/${project.id}` : '';
  const refresh = useCallback(async (force = false) => {
    if (readOnly || project.role !== 'owner') return;
    probe.current?.abort();
    const controller = new AbortController();
    probe.current = controller;
    if (executionHost) setCaps(undefined);
    setCapabilitiesError('');
    try {
      const suffix = force && !onDesktop ? '?refresh=1' : '';
      const result = await api<Capabilities>(runtimePrefix + '/capabilities' + suffix, { signal: controller.signal });
      if (!controller.signal.aborted) {
        setCaps(result);
        if (force) setAttempt(value => value + 1);
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      setCapabilitiesError(describeError(cause));
      throw cause;
    }
  }, [executionHost, runtimePrefix, project.role, readOnly, onDesktop]);
  useEffect(() => {
    const changed = lastRevision.current !== revision;
    lastRevision.current = revision;
    void refresh(changed).catch(() => {});
    return () => probe.current?.abort();
  }, [refresh, revision]);
  return { caps, capabilitiesError, executionHost, runtimePrefix, onDesktop, attempt,
    reload: () => refresh(true), retry: () => { void refresh(true).catch(() => {}); } };
}

export function AgentPanel({ project, hostname, defaultRunner, capabilitiesRevision, followupMode, references, markdownQuote, selected, onReference, onRemove, onReferencesSent, onRemoveMarkdownQuote, openPlugins, onInspect, onSaved, onPreviewSaved, onLocateSaved, onPreviewGame, onBrowserRun, saveFile, onWorkspaceAction, syncAssets, folder, gallery, readGallery, attachmentRef, onDropReferences,
  sessionId, conversation, createConversation, openConversation, remember, onFork, refreshConversations, runtime, selectedSession, hidden, readOnly, trial, showCodexQuota, theme, saveModel, notificationRun,
  reportSession, openSubagent }: Props) {
  const [runner, setRunner] = useState(conversation?.runner ?? defaultRunner);
  const [builtinModel, setBuiltinModel] = useState(conversation?.builtinModel ?? null);
  const [builtinLevel, setBuiltinLevel] = useState(conversation?.builtinLevel ?? null);
  const [codexModel, setCodexModel] = useState(conversation?.codexModel ?? null);
  const [codexPreferences, setCodexPreferences] = useState(conversation?.codexPreferences ?? null);
  const [acpModel, setAcpModel] = useState(conversation?.acpModel ?? null);
  const [acpEffort, setAcpEffort] = useState(conversation?.acpEffort ?? null);
  const [permissionMode, setPermissionMode] = useState<AgentPermissionMode>(conversation?.permissionMode ?? 'default');
  const [planMode, setPlanMode] = useState(conversation?.planMode === true);
  const [draft, setDraft] = useState(conversation?.draft ?? '');
  const [editing, setEditing] = useState<{ runId: string; prompt: string; withoutPlugin?: boolean; withoutSkill?: boolean; requestId?: string; browserKey?: string; error?: string }>();
  const [attachments, setAttachments] = useState<DraftAttachment[]>([]);
  const [quotes, setQuotes] = useState<DraftConversationQuote[]>([]);
  const [imageTask, setImageTask] = useState<ImageTask | null>(null);
  const [plugin, setPlugin] = useState<BuiltinPluginId>();
  const [skillSelection, selectSkill] = useState<{ host: string; item: AgentSkill }>();
  const [loadedSkills, setSkillCatalog] = useState<{ key: string; items: AgentSkill[]; error?: string }>();
  const [slash, setSlash] = useState<SlashQuery>();
  const [highlighted, highlight] = useState<string>();
  const [goalEditor, setGoalEditor] = useState<{ objective: string; sourceDraft?: string }>();
  const [goalBusy, setGoalBusy] = useState(false);
  const goalRequest = useRef(false);
  const slashId = useId();
  const { caps, capabilitiesError, executionHost, runtimePrefix, onDesktop } = runtime;
  const [runs, setRuns] = useState<AgentRun[]>([]);
  const conversationId = conversation?.id;
  const children = useMemo(() => mergeSubagents(undefined, runs.flatMap(run => run.subagents ?? [])), [runs]);
  const waitingChildren = useMemo(() => runs.flatMap(run =>
    run.inputRequests?.flatMap(request => request.subagentId ? [request.subagentId] : []) ?? []), [runs]);
  const historyRequest = useRef<AbortController>(undefined);
  const [modeOverride, setModeOverride] = useState<{ runId: string; mode: AgentFollowupMode; defaultMode: AgentFollowupMode }>();
  const [loading, setLoading] = useState(Boolean(conversation));
  useEffect(() => {
    if (!conversationId || loading) return;
    const activity = activityFromRuns(runs.filter(run => run.conversationId === conversationId));
    reportSession(conversationId, sessionId, activity, children, waitingChildren);
  }, [conversationId, loading, runs, reportSession, sessionId, children, waitingChildren]);
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState<string>();
  const [sending, setSending] = useState<Sending>();
  const submitting = useRef(false);
  const pendingMessage = sending && !sending.editId && !sending.mode ? sending : undefined;
  const [error, setError] = useState('');
  const [jumpVisible, setJumpVisible] = useState(false);
  const [attachmentImage, setAttachmentImage] = useState<AttachmentImage>();
  const [imagePreview, setImagePreview] = useState<CandidatePreview>();
  const [modelTarget, setModelTarget] = useState<OutputTarget & { filename: string }>();
  const [filePreview, setFilePreview] = useState<{ runId: string; outputId: string; file: CandidateFile }>();
  const [modelSave, setModelSave] = useState<OutputTarget & { folder: string; format: BlenderFileFormat }>();
  const [candidateDraft, setCandidateDraft] = useState<CandidatePreview>();
  const messages = useRef<HTMLDivElement>(null);
  const messageRows = useRef<HTMLDivElement>(null);
  const lastScrollTop = useRef(0);
  const atLatest = useRef(true);
  const runJump = useRef<AbortController | undefined>(undefined);
  const openedNotification = useRef<AgentNotificationTarget | undefined>(undefined);
  const runHighlight = useRef<Animation | undefined>(undefined);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const composerTokens = useRef<HTMLDivElement>(null);
  const composerSurface = useRef<HTMLDivElement>(null);
  const modelTrigger = useRef<HTMLButtonElement>(null);
  const contextTrigger = useRef<HTMLButtonElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const attachmentPicker = useRef<HTMLInputElement>(null);
  const savedDraft = useRef(conversation?.draft ?? '');
  const latestDraft = useRef(draft);
  latestDraft.current = draft;
  const draftWrites = useRef(Promise.resolve());
  const workspaceAction = useRef(onWorkspaceAction);
  const applied = useRef<{ runId: string; count: number } | undefined>(undefined);
  workspaceAction.current = onWorkspaceAction;
  const endpoint = `/projects/${project.id}`;
  const noteTarget = imagePreview ? { ...imagePreview, kind: imagePreview.kind ?? 'image', filename: imagePreview.image.filename }
    : filePreview ? { ...filePreview, kind: 'file', filename: filePreview.file.filename }
      : modelTarget && { ...modelTarget, kind: 'model' };
  const candidateNotes = useCandidateAnnotations(noteTarget && `${endpoint}/runs/${noteTarget.runId}/${noteTarget.kind}/visual-notes${outputQuery(noteTarget.outputId)}`,
    note => attachNote(note),setError);

  async function attachNote(note: VisualNote) {
    const file = await annotationFile(note);
    const target = noteTarget && [noteTarget.filename ?? '会话候选', noteTarget.outputId ?? noteTarget.runId].join(' · ');
    if (!addWithContext([file],annotationPrompt(note,target,getLanguage()))) throw new Error('当前会话无法添加批注，请检查附件数量及大小。');
    if (noteTarget?.kind === 'model' && !imageTask && pluginAvailable) setPlugin(blender.id);
    setImagePreview(undefined); setModelTarget(undefined); setFilePreview(undefined);
    requestAnimationFrame(() => composerInput.current?.focus());
  }
  const versioned = projectUsesVersions(project);
  const localAgent = onDesktop ? desktop?.agent : undefined;
  const queue = runs.filter(waiting);
  const timeline = runs.filter(run => !waiting(run));
  const activeTurn = timeline.find(active);
  const activeId = activeTurn?.id ?? queue[0]?.id;
  const chatVisible = useRef(false);
  chatVisible.current = !hidden;
  const latestRun = timeline.at(-1);
  const deferHistory = timeline.length > 24;
  const templateOpen = imageTask !== null;
  const availableImageBackends = (['codex', 'local'] as const).filter(backend =>
    backend === 'local' ? caps?.localImage.available : !trial && caps?.codexImage.available);
  const imageCapability = imageTask?.backend === 'local' ? caps?.localImage : caps?.codexImage;
  const models = builtinChoices(caps, trial);
  const defaultBuiltin = (id: Runner) => caps?.[id === 'pi-local' ? 'pi-local' : 'pi'].defaultBuiltinModel
    ?? (id === 'pi-local' ? 'pi-local' : models.find(model => model.available)?.id ?? models[0]?.id);
  const selectedBuiltinId = builtinModel ?? defaultBuiltin(runner);
  const selectedBuiltin = models.find(item => item.id === selectedBuiltinId);
  function runtimeFor(id: Runner, selection?: string | null) {
    if (isAcpRunner(id)) return caps?.acp?.[id];
    if (!caps || id === 'codex') return caps?.[id];
    const model = models.find(item => item.id === (selection ?? defaultBuiltin(id)));
    if (caps[id].disabledByHost) return caps[id];
    return model ? { ...caps[id], available: model.available, detail: model.available ? model.name : '所选模型当前不可用。' }
      : { available: false, disabledByHost: true, detail: '请在主机设置中启用模型，或选择其他模型。' };
  }
  const selectedRuntime = imageTask ? imageCapability : runtimeFor(runner, selectedBuiltinId);
  const editingRuntime = latestRun?.imageTask
    ? latestRun.imageTask.backend === 'local' ? caps?.localImage : caps?.codexImage
    : latestRun && runtimeFor(latestRun.runner, latestRun.builtinModel);
  const sendRuntimeBlocked = Boolean(selectedRuntime?.disabledByHost || (executionHost || !imageTask && isAcpRunner(runner)) && selectedRuntime?.available !== true);
  const editRuntimeBlocked = Boolean(editingRuntime?.disabledByHost || (executionHost || latestRun && !latestRun.imageTask && isAcpRunner(latestRun.runner)) && editingRuntime?.available !== true);
  const imageReferences = references.filter(ref => imageMimes.includes(ref.version.mime));
  const referencesForEditing = imageTask?.mode === 'edit';
  const outgoingRefs = imageTask?.mode === 'generate' ? [] : referencesForEditing ? imageReferences : references;
  const outgoingCandidate = imageTask?.mode === 'generate' ? undefined : candidateDraft;
  const outgoingAttachments = imageTask?.mode === 'generate' ? []
    : imageTask?.mode === 'edit' ? attachments.filter(({ file }) => isAttachmentImage(file)) : attachments;
  const outgoingPrompt = draft.trim() || (outgoingAttachments.some(item => item.annotation) ? '请查看画面批注。' : '');
  const candidateCount = Number(Boolean(outgoingCandidate));
  const attachedImageCount = outgoingAttachments.filter(({ file }) => isAttachmentImage(file)).length;
  const referenceCount = outgoingRefs.length + outgoingAttachments.length + candidateCount;
  const imageCount = (imageTask?.mode === 'generate' ? 0 : imageReferences.length) + attachedImageCount + candidateCount;
  const referenceLimit = imageTask ? 1 : maxAgentReferences;
  const imageLimit = imageTask || trial ? 1 : !isBuiltinRunner(runner) ? maxAgentReferences
    : selectedBuiltin?.input && !selectedBuiltin.input.includes('image') ? 0 : selectedBuiltin?.maxReferences ?? maxAgentReferences;
  const tooManyReferences = referenceCount > referenceLimit || imageCount > imageLimit;
  const hasOneImage = imageReferences.length + attachments.filter(({ file }) => isAttachmentImage(file)).length + Number(Boolean(candidateDraft)) === 1;
  const selectedImage = Boolean(selected && imageMimes.includes(selected.version.mime));
  const missingReference = imageTask?.mode === 'edit' && referenceCount !== 1;
  const writable = !readOnly && project.role === 'owner';
  const showComposer = !readOnly && (!trial || writable);
  const disabled = loading || busy || !writable || Boolean(conversation?.archived);
  const pluginAvailable = project.plugins?.blender !== false && caps?.blender?.available !== false;
  const pluginUnavailable = project.plugins?.blender === false ? uiText('此工程已停用 Blender。')
    : uiText(caps?.blender?.detail || '请在插件设置中配置 Blender。');
  const outgoingPlugin = imageTask ? undefined : plugin;
  const skillHost = JSON.stringify([project.id, onDesktop, executionHost, project.location?.directory]);
  const skillKey = skillHost + ':' + capabilitiesRevision + ':' + runtime.attempt;
  const skill = skillSelection?.host === skillHost ? skillSelection.item : undefined;
  const skillCatalog = loadedSkills?.key === skillKey ? loadedSkills : undefined;
  const outgoingSkill = !imageTask && runner === 'codex' ? skill : undefined;
  const pluginBlocked = Boolean(outgoingPlugin && !pluginAvailable);
  const plainFollowup = !referenceCount && !markdownQuote && !quotes.length && !outgoingPlugin && !outgoingSkill && !imageTask;
  const steerReady = Boolean(activeTurn?.steerReady && activeTurn.id !== stopping);
  const canSteerDraft = steerReady && plainFollowup;
  const preferredMode = modeOverride && modeOverride.runId === activeId && modeOverride.defaultMode === followupMode ? modeOverride.mode : followupMode;
  const sendMode = activeId ? canSteerDraft ? preferredMode : 'queue' : undefined;
  const sendLabel = sendMode === 'steer' ? '引导当前轮次' : sendMode === 'queue' ? '加入队列' : imageTask ? '开始创作' : '发送 Agent 需求';
  const goal = runner === 'codex' ? conversation?.goal : undefined;
  const goalRun = runs.findLast(run => run.goalAction && active(run));
  const goalAvailable = runner === 'codex' && caps?.codex.goals === true && !trial && !imageTask;
  const goalEditing = goalEditor !== undefined;
  const goalCommand = !goalEditing && !trial && !imageTask ? goalShortcut(draft) : undefined;
  const planCommand = !goalEditing && !trial && !imageTask && /^\s*[/／]plan\s*$/i.test(draft);
  const canPlan = supportsPlanMode(runner);
  const wantsSlash = Boolean(slash && !goalEditing && !disabled && !imageTask && !trial && !hidden && !editing
    && (!goalCommand || goalCommand === 'open' || slash.end < draft.length));
  const canLoadSkills = runner === 'codex' && Boolean(showCodexQuota && caps?.codex.skills);
  const skillStatus = runner !== 'codex' ? uiText('切换到 Codex 以查看主机技能。')
    : !canLoadSkills ? uiText('当前主机未提供 Codex 技能。')
    : skillCatalog ? uiText(skillCatalog.error || '没有已启用的技能。') : uiText('正在读取技能…');
  const groups: SlashGroup[] = [
    { kind: 'commands', label: uiText('命令'), items: [
      ...(canPlan ? [{ id: 'plan', label: '/plan', icon: 'checklist' as const, selected: planMode, disabled: Boolean(activeId),
        detail: uiText(planMode ? '关闭计划模式' : '开启计划模式'), run: togglePlan }] : []),
      ...(goalAvailable ? [{ id: 'goal', label: '/goal', icon: 'target' as const, disabled: goalBusy || Boolean(sending || editing),
        detail: uiText('设置、暂停、恢复或清除会话目标') }] : []),
      { id: 'new', label: '/new', icon: 'plus', detail: uiText('新建会话'), run: openNewConversation },
      { id: 'model', label: '/model', icon: 'chip', disabled: !caps || Boolean(activeId),
        detail: uiText('选择模型和 Agent'), run: () => modelTrigger.current?.click() },
      { id: 'status', label: '/status', icon: 'gauge',
        detail: uiText('查看上下文用量和额度'), run: () => contextTrigger.current?.click() },
      { id: 'skills', label: '/skills', icon: 'star', detail: uiText('查找执行主机上的技能') },
    ] },
    { kind: 'skills', label: uiText('技能'), source: onDesktop ? uiText('本机') : executionHost || uiText('工作区服务'),
      items: canLoadSkills ? (skillCatalog?.items ?? []).map(item => ({
      id: 'skill-' + item.id, label: item.name, detail: item.description, icon: 'star' as const, selected: skill?.id === item.id,
      command: item.command, run: () => selectSkill({ host: skillHost, item }),
    })) : [], empty: skillStatus },
    { kind: 'plugins', label: uiText('插件'), items: [
      { id: blender.id, label: blender.name, logo: blender.logo, disabled: !pluginAvailable,
        detail: pluginAvailable ? uiText(blender.summary) : pluginUnavailable, selected: plugin === blender.id, run: () => setPlugin(blender.id) },
      ...(openPlugins ? [{ id: 'manage', label: uiText('管理插件'), icon: 'settings' as const, run: openPlugins }] : []),
    ] },
  ];
  const query = slash?.query;
  const visibleGroups = groups.filter(group => !slash?.skillsOnly || group.kind === 'skills').map(group => {
    const items = group.items.filter(item => !query || item.label.toLowerCase().replace(/^\//, '').includes(query)
      || item.command?.toLowerCase().includes(query) || item.id === query);
    const empty = items.length || (slash?.mention && query) ? undefined : slash?.skillsOnly && group.items.length ? uiText('找不到符合条件的技能。')
      : slash?.skillsOnly || !query ? group.empty : undefined;
    return { ...group, items, empty };
  }).filter(group => group.items.length || group.empty);
  const slashOptions = visibleGroups.flatMap(group => group.items).filter(item => !item.disabled);
  const activeOption = slashOptions.find(item => item.id === highlighted) ?? slashOptions[0];
  const slashOpen = wantsSlash && visibleGroups.length > 0;
  const canAttach = !disabled && !goalEditing && imageTask?.mode !== 'generate';
  const selectionDisabled = disabled || goalBusy || Boolean(activeId);
  const selectedCodexId = selectedExternalModel(caps?.codex, codexModel);
  const codexModels = caps?.codex.models ?? [];
  const codexChoice = codexModels.find(model => model.id === selectedCodexId);
  const codexEfforts = (codexChoice?.efforts ?? []).filter(concreteEffort);
  const codexTiers = [{ id: 'default', name: speedNames.default }, ...(codexChoice?.serviceTiers ?? []).filter(tier => tier.id !== 'default')];
  const effort = preferredEffort(codexEfforts, codexChoice?.defaultEffort, codexPreferences?.effort);
  const speed = codexTiers.find(tier => tier.id === codexPreferences?.serviceTier)?.id
    ?? codexTiers.find(tier => tier.id === codexChoice?.defaultServiceTier)?.id ?? 'default';
  const external = isAcpRunner(runner) ? caps?.acp?.[runner] : undefined;
  const selectedAcpId = selectedExternalModel(external, acpModel);
  const acpEfforts = (external?.reasoning?.options ?? []).filter(item => concreteEffort(item.id));
  const externalEffort = preferredEffort(acpEfforts.map(item => item.id), external?.reasoning?.current, acpEffort);
  const builtinEfforts = selectedBuiltin?.levels ?? [];
  const builtinEffort = preferredEffort(builtinEfforts, selectedBuiltin?.defaultLevel ?? 'off', builtinLevel);
  const permissionOptions = caps?.agentPermissions ? runnerPermissionModes(runner) : [];
  const selection: AgentSelection = { runner, codexModel: runner === 'codex' ? selectedCodexId : codexModel,
    codexPreferences, builtinModel: selectedBuiltinId ?? null, builtinLevel,
    acpModel: isAcpRunner(runner) ? selectedAcpId : acpModel, acpEffort, permissionMode: caps?.agentPermissions ? permissionMode : undefined, planMode,
    ...(runner === 'codex' && codexChoice && { codexPreferences: { effort, serviceTier: speed } }),
    ...(isAcpRunner(runner) && external?.available && { acpEffort: externalEffort }),
    ...(isBuiltinRunner(runner) && selectedBuiltin?.available && { builtinLevel: builtinEffort }),
  };

  useEffect(() => {
    if ((!wantsSlash && !skill) || !canLoadSkills || skillCatalog) return;
    const request = new AbortController();
    const read = onDesktop ? desktop?.agent?.skills?.(project.id) ?? Promise.resolve([])
      : api<AgentSkill[]>(endpoint + '/agent-skills', { signal: request.signal });
    void read.then(items => {
      if (!request.signal.aborted) {
        setSkillCatalog({ key: skillKey, items });
        selectSkill(current => current?.host === skillHost && !items.some(item => item.id === current.item.id) ? undefined : current);
      }
    }).catch(cause => {
      if (!request.signal.aborted) setSkillCatalog({ key: skillKey, items: [], error: describeError(cause) });
    });
    return () => request.abort();
  }, [wantsSlash, canLoadSkills, skillCatalog, skill, skillHost, skillKey, onDesktop, project.id, endpoint]);

  function cancelRunJump() {
    runJump.current?.abort();
    runJump.current = undefined;
  }
  function updateScrollPosition(box: HTMLDivElement) {
    lastScrollTop.current = box.scrollTop;
    if (runJump.current) return;
    atLatest.current = box.scrollHeight - box.scrollTop - box.clientHeight < 75;
    setJumpVisible(!atLatest.current);
  }
  function jumpToLatest() {
    const box = messages.current;
    if (!box) return;
    cancelRunJump();
    atLatest.current = true; setJumpVisible(false);
    box.scrollTop = box.scrollHeight;
    lastScrollTop.current = box.scrollTop;
  }
  function jumpToRun(id: string, onArrival: () => void) {
    const box = messages.current;
    const turn = messageRows.current?.querySelector<HTMLElement>(`[data-agent-run="${id}"]`);
    if (!box || !turn) return;
    cancelRunJump();
    runHighlight.current?.cancel();
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const destination = () => Math.max(0, Math.min(turn.offsetTop - 10, box.scrollHeight - box.clientHeight));
    const top = destination();
    const arrive = () => {
      cancelRunJump();
      // A late image or detail panel resize can move this turn during the scroll.
      box.scrollTo({ top: destination(), behavior: 'instant' });
      updateScrollPosition(box);
      onArrival();
      const highlight = turn.animate(reducedMotion ? [{ opacity: 1 }, { opacity: 1 }]
        : [{ opacity: 0 }, { opacity: 1, offset: 0.16 }, { opacity: 0 }],
      { pseudoElement: '::after', duration: 800, easing: 'ease-out' });
      runHighlight.current = highlight;
      highlight.onfinish = () => { if (runHighlight.current === highlight) runHighlight.current = undefined; };
    };
    if (reducedMotion || Math.abs(box.scrollTop - top) <= 1) { arrive(); return; }

    atLatest.current = false;
    const controller = new AbortController();
    runJump.current = controller;
    const { signal } = controller;
    const reached = () => Math.abs(box.scrollTop - Math.min(top, box.scrollHeight - box.clientHeight)) <= 2;
    const settle = () => { if (reached()) arrive(); };
    const interrupt = () => {
      cancelRunJump();
      box.scrollTo({ top: box.scrollTop, behavior: 'instant' });
      updateScrollPosition(box);
    };
    box.addEventListener('scrollend', settle, { signal });
    box.addEventListener('wheel', interrupt, { passive: true, signal });
    box.addEventListener('pointerdown', interrupt, { passive: true, signal });
    // Check the resting position if the browser never dispatches scrollend.
    const timeout = window.setTimeout(() => { if (reached()) arrive(); else interrupt(); }, 1400);
    let quiet = 0;
    if (!Reflect.has(box, 'onscrollend')) box.addEventListener('scroll', () => {
      window.clearTimeout(quiet);
      quiet = window.setTimeout(settle, 100);
    }, { passive: true, signal });
    signal.addEventListener('abort', () => { window.clearTimeout(timeout); window.clearTimeout(quiet); }, { once: true });
    box.scrollTo({ top, behavior: 'smooth' });
  }
  useLayoutEffect(() => {
    const box = messages.current, rows = messageRows.current;
    if (hidden || !box || !rows) return;
    if (atLatest.current) jumpToLatest();
    else box.scrollTop = lastScrollTop.current;
    const resize = new ResizeObserver(() => { if (atLatest.current) jumpToLatest(); });
    resize.observe(box); resize.observe(rows);
    return () => { resize.disconnect(); cancelRunJump(); runHighlight.current?.cancel(); };
  }, [hidden]);
  useLayoutEffect(() => {
    if (hidden || !deferHistory || !messageRows.current) return;
    // Measure the real height before skipping offscreen layout so message navigation keeps its offsets.
    const resize = new ResizeObserver(entries => {
      for (const { target, contentRect } of entries) {
        if (!(target instanceof HTMLElement) || !contentRect.height) continue;
        const height = contentRect.height + 'px';
        if (target.style.getPropertyValue('--agent-history-height') === height) continue;
        target.style.setProperty('--agent-history-height', height);
        target.dataset.historyMeasured = 'true';
      }
    });
    for (const row of messageRows.current.querySelectorAll('[data-history-turn] > .assistant-message')) resize.observe(row);
    return () => resize.disconnect();
  }, [hidden, deferHistory, timeline.length, latestRun?.id]);
  useLayoutEffect(() => {
    const input = composerInput.current, tokens = composerTokens.current;
    if (!input || !tokens) return;
    const measure = () => {
      const width = tokens.getBoundingClientRect().width;
      input.style.setProperty('--composer-indent', width ? `${width + 6}px` : '0px');
    };
    const scroll = () => { tokens.style.translate = `0 ${-input.scrollTop}px`; };
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.shiftKey || event.deltaX || !event.deltaY) return;
      const current = tokens.scrollLeft;
      const step = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 24 :
        event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? tokens.clientWidth : 1;
      tokens.scrollLeft += event.deltaY * step;
      if (tokens.scrollLeft !== current) event.preventDefault();
    };
    measure();
    scroll();
    const resize = new ResizeObserver(measure);
    resize.observe(tokens);
    tokens.addEventListener('wheel', wheel, { passive: false });
    input.addEventListener('scroll', scroll, { passive: true });
    return () => {
      resize.disconnect();
      tokens.removeEventListener('wheel', wheel);
      input.removeEventListener('scroll', scroll);
    };
  }, [showComposer]);
  useEffect(() => {
    if (!notificationRun || hidden || loading || openedNotification.current === notificationRun
        || !runs.some(run => run.id === notificationRun.runId)) return;
    openedNotification.current = notificationRun;
    jumpToRun(notificationRun.runId, () => {});
  }, [notificationRun, hidden, loading, runs]);

  function openTemplate(mode: ImageTask['mode']) {
    if (planMode) { setError('请关闭计划模式后使用图像模板。'); return; }
    const preferred = runner !== 'codex' && selectedBuiltinId === 'pi-local' ? 'local' : 'codex';
    const backend = availableImageBackends.find(option => option === preferred) ?? availableImageBackends[0];
    if (!backend) return;
    setPlugin(undefined);
    selectSkill(undefined);
    setSlash(undefined);
    setImageTask({ template: iconTemplate.id, mode, backend });
  }

  function updateSlash(input: HTMLTextAreaElement) {
    const end = input.selectionStart;
    const token = /[\p{L}\p{N}_-]/u;
    const before = input.value.slice(0, end);
    const collapsed = end === input.selectionEnd;
    const atTokenEnd = collapsed && !token.test(input.value.slice(end, end + 1));
    const skills = atTokenEnd && /(?:^|\s)[/／]skills?[\t ]+([^/／\n]*)$/i.exec(before);
    const mention = atTokenEnd && /(?:^|\s)\$([\p{L}][\p{L}\p{N}_-]*|)$/u.exec(before);
    const command = collapsed && (atTokenEnd ? /(?:^|\s)[/／]([\p{L}\p{N}_-]*)$/u : /^\s*[/／]([\p{L}\p{N}_-]*)$/u).exec(before);
    const match = skills || mention || command;
    const next = match ? { start: end - match[0].trimStart().length, end, query: match[1].trim().toLowerCase(),
      skillsOnly: Boolean(skills || mention), mention: Boolean(mention) } : undefined;
    if (next?.start !== slash?.start || next?.end !== slash?.end || next?.query !== slash?.query || next?.skillsOnly !== slash?.skillsOnly
      || next?.mention !== slash?.mention) {
      setSlash(next || undefined);
      highlight(undefined);
    }
  }

  function pickSlashOption(option: SlashItem) {
    if (!slash || option.disabled) return;
    const { start, end } = slash;
    const browse = option.id === 'skills' ? '/skills ' : '';
    const cursor = start + browse.length;
    setDraft(text => text.slice(0, start) + browse + text.slice(end));
    setSlash(browse ? { start, end: cursor, query: '', skillsOnly: true } : undefined);
    highlight(undefined);
    if (option.id === 'goal') {
      const objective = draft.slice(0, start) + draft.slice(end);
      openGoal(objective.trim() ? objective : undefined, objective);
      return;
    }
    option.run?.();
    requestAnimationFrame(() => {
      if (document.activeElement === composerInput.current) composerInput.current?.setSelectionRange(cursor, cursor);
    });
  }

  async function openNewConversation() {
    if (disabled || goalBusy) return;
    setBusy(true); setError('');
    try { await openConversation(selection); }
    catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }

  function togglePlan() {
    if (disabled || activeId || imageTask || !canPlan) return;
    void switchRunner(runner, { planMode: !planMode });
  }

  function openGoal(objective = goal?.objective ?? '', sourceDraft?: string) {
    if (disabled || goalRequest.current || submitting.current || editing || trial || imageTask) return;
    setError('');
    setSlash(undefined);
    if (!goalAvailable) { setError('执行主机的 Codex 版本不支持原生目标。'); return; }
    setGoalEditor({ objective, sourceDraft });
    requestAnimationFrame(() => {
      const input = composerInput.current;
      input?.focus();
      input?.setSelectionRange(input.value.length, input.value.length);
    });
  }

  function closeGoal() {
    if (goalRequest.current) return;
    setGoalEditor(undefined);
    setError('');
    composerInput.current?.focus();
  }

  async function changeGoal(change: GoalChange, sourceDraft?: string) {
    if (disabled || goalRequest.current || submitting.current) return;
    goalRequest.current = true;
    setGoalBusy(true); setError('');
    try {
      if (!goalAvailable) throw new Error('执行主机的 Codex 版本不支持原生目标。');
      if ('objective' in change && (!change.objective || change.objective.length > conversationGoalLimit)) {
        throw new Error(uiText('会话目标最多 {0} 个字符。', conversationGoalLimit));
      }
      const start = change.action === 'set' && !goalRun && goal?.status !== 'paused' || change.action === 'resume' && !goalRun;
      if (start && planMode) throw new Error('请关闭计划模式后启动目标。');
      const current = start ? await conversationForRun() : conversation;
      if (!current) throw new Error('当前会话还没有目标。');
      if (start) {
        const prompt = 'objective' in change ? change.objective : goal?.objective;
        if (!prompt) throw new Error('当前会话还没有目标。');
        await startGoal(current, prompt, change.action === 'resume' ? 'resume' : 'set');
      } else {
        const action = change.action === 'set' ? { action: 'edit', objective: change.objective } : change;
        const id = operationId();
        const connection = onDesktop && !goalRun ? localAgent?.prepare(project.id, id, { runner: 'codex', permissionMode }) : undefined;
        try {
          const key = await connection;
          const updated = await api<Conversation>(`${endpoint}/conversations/${current.id}/goal`,
            json('PATCH', { change: action, desktop: key && { id, key } }));
          remember(updated);
        } finally {
          if (connection) void connection.then(() => localAgent?.release(id)).catch(() => {});
        }
      }
      if (sourceDraft !== undefined && latestDraft.current === sourceDraft) {
        setDraft(text => text === sourceDraft ? '' : text);
        await saveDraft('', current).catch(() => {});
      }
      setGoalEditor(undefined);
      requestAnimationFrame(() => composerInput.current?.focus());
    } catch (cause) {
      setError(describeError(cause));
    } finally { goalRequest.current = false; setGoalBusy(false); }
  }

  async function startGoal(current: Conversation, prompt: string, goalAction: 'set' | 'resume') {
    const id = operationId();
    const browserKey = onBrowserRun ? operationId() : undefined;
    jumpToLatest();
    const run = await submitTurn(id, { runner: 'codex', permissionMode: current.permissionMode ?? 'default' }, async signal => {
      await Promise.all([syncAssets?.(), draftWrites.current.catch(() => {})]);
      signal.throwIfAborted();
      return { path: `${endpoint}/conversations/${current.id}/runs`, body: {
        id, prompt, references: [], browserKey, queue: true, goalAction,
      } };
    });
    setRuns(previous => previous.some(item => item.id === run.id) ? previous : [...previous, run]);
    if (browserKey) onBrowserRun?.(run, browserKey);
    void refreshConversations();
  }

  function submitDraft() {
    if (goalEditor) {
      void changeGoal({ action: 'set', objective: goalEditor.objective.trim() }, goalEditor.sourceDraft);
      return;
    }
    if (!disabled && (goalCommand || planCommand)) {
      setSlash(undefined);
      const clear = () => setDraft(current => current === draft ? '' : current);
      if (planCommand) {
        if (canPlan && !activeId) { clear(); togglePlan(); }
        else if (!canPlan) setError('当前 Agent 不支持计划模式。');
        else setError('请在本轮结束后切换计划模式。');
      } else if (goalCommand === 'open') {
        clear(); openGoal();
      } else if (goalCommand) {
        void changeGoal(goalCommand, draft);
      }
      return;
    }
    void send();
  }

  function composerKeys(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;
    if (goalEditing && event.key === 'Escape') {
      event.preventDefault();
      closeGoal();
      return;
    }
    if (slashOpen) {
      if (event.key === 'Escape') {
        event.preventDefault();
        setSlash(undefined);
        return;
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (slashOptions.length) {
          const direction = event.key === 'ArrowDown' ? 1 : -1;
          const current = activeOption ? slashOptions.indexOf(activeOption) : 0;
          highlight(slashOptions[(current + direction + slashOptions.length) % slashOptions.length]?.id);
        }
        return;
      }
      if (event.key === 'Enter' && !event.shiftKey || event.key === 'Tab' && !event.shiftKey && activeOption) {
        event.preventDefault();
        if (activeOption) pickSlashOption(activeOption);
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); submitDraft(); }
  }
  useEffect(() => {
    if (templateOpen && !disabled && !hidden) composerInput.current?.focus();
  }, [templateOpen, disabled, hidden]);

  const historyPath = conversation && `${endpoint}/conversations/${conversation.id}/runs`;
  // Older hosts may omit the pending flag, so restore those conversations eagerly.
  const restoreHistory = selectedSession || conversation?.hasPendingRuns !== false;
  useEffect(() => () => {
    historyRequest.current?.abort();
    historyRequest.current = undefined;
  }, [historyPath]);
  useEffect(() => {
    if (!historyPath || !restoreHistory || historyRequest.current) return;
    const controller = new AbortController();
    historyRequest.current = controller;
    void api<AgentRun[]>(historyPath, { signal: controller.signal }).then(rows => {
      if (controller.signal.aborted) return;
      setRuns(current => {
        const turns = new Map(rows.map(run => [run.id, run]));
        for (const run of current) turns.set(run.id, run);
        return [...turns.values()];
      });
    })
      .catch(cause => { if (!controller.signal.aborted) setError(describeError(cause)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
  }, [historyPath, restoreHistory]);

  async function reloadHistory() {
    if (!historyPath) return;
    const firstLoad = !historyRequest.current;
    historyRequest.current?.abort();
    const controller = new AbortController();
    historyRequest.current = controller;
    const original = new Map(runs.map(run => [run.id, run]));
    try {
      const rows = await api<AgentRun[]>(historyPath, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setRuns(current => {
        const local = new Map(current.map(run => [run.id, run]));
        const history = rows.flatMap(run => {
          const updated = local.get(run.id);
          local.delete(run.id);
          if (!updated && original.has(run.id)) return [];
          if (updated && (updated !== original.get(run.id) || (active(run) && active(updated)))) return [updated];
          return [run];
        });
        return [...history, ...[...local.values()].filter(run => !original.has(run.id) || run !== original.get(run.id))];
      });
      setError('');
    } catch (cause) {
      if (firstLoad && !controller.signal.aborted) historyRequest.current = undefined;
      throw cause;
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  const refreshSavedHistory = useRef(reloadHistory);
  refreshSavedHistory.current = reloadHistory;
  useEffect(() => {
    if (!activeId) return;
    const runId = activeId;
    stopBackgroundCheck(runId);
    const controller = new AbortController();
    let finished = false;
    let goalProgressRevision = 0;
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    let source: EventSource;
    const path = `${endpoint}/runs/${runId}`;
    function applyTools(tools: ToolEvent[], offset = 0) {
      const seen = applied.current;
      const count = seen?.runId === runId ? seen.count : 0;
      applied.current = { runId, count: Math.max(count, offset + tools.length) };
      for (const item of tools.slice(Math.max(0, count - offset))) if (item.action) workspaceAction.current(item.action);
    }
    function applyRun(next: AgentRun) {
      setRuns(rows => rows.map(item => item.id === next.id && (active(item) || !active(next)) ? {
        ...next, steering: (item.steering?.length ?? 0) > (next.steering?.length ?? 0) ? item.steering : next.steering,
      } : item));
      applyTools(next.tools);
      const revision = next.goalProgressRevision ?? 0;
      if (revision > goalProgressRevision) {
        goalProgressRevision = revision;
        workspaceAction.current({ type: 'refreshGoal' });
      }
      if (!active(next)) {
        finished = true; source.close();
        if (next.outputs?.length || next.candidate || next.htmlGame || next.blenderModel) workspaceAction.current({ type: 'refreshAssets' });
        if (next.tools.some(tool => /^(?:gamesparker_)?(?:save_output_to_library|save_generated_outputs)$/.test(tool.name) && tool.action?.type === 'refreshAssets')) {
          void refreshSavedHistory.current().catch(cause => setError(describeError(cause)));
        }
        if (next.goalAction || conversation?.goal) workspaceAction.current({ type: 'refreshGoal' });
        void notifyRun(next, project, chatVisible.current && !document.querySelector('dialog[open]')).catch(() => {});
      }
    }
    function connect() {
      source = new EventSource('/api' + path + '/events?progress=work');
      source.onmessage = event => applyRun(JSON.parse(event.data) as AgentRun);
      source.addEventListener('progress', event => {
        const progress = JSON.parse((event as MessageEvent<string>).data) as AgentProgress;
        setRuns(rows => rows.map(item => item.id !== runId || !active(item) ? item : {
          ...item, ...applyAgentProgress(item, progress), status: 'running',
        }));
        if (progress.tools.length) applyTools(progress.tools, progress.toolOffset);
      });
      source.onerror = () => {
        if (source.readyState !== EventSource.CLOSED || controller.signal.aborted) return;
        void api<AgentRun>(path, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]) }).then(next => {
          if (!controller.signal.aborted) applyRun(next);
        }).catch(cause => {
          if (!controller.signal.aborted && cause instanceof Error && cause.cause === 404) {
            finished = true;
            setRuns(rows => rows.filter(item => item.id !== runId));
          }
        }).finally(() => {
          if (!finished && !controller.signal.aborted) reconnect = setTimeout(connect, 2000);
        });
      };
    }
    connect();
    return () => {
      controller.abort();
      clearTimeout(reconnect);
      source.close();
      if (!finished) watchBackgroundRun(project, runId);
    };
  }, [activeId, endpoint]);

  function saveDraft(text = draft, current = conversation) {
    if (!writable || !current || current.archived) return Promise.resolve();
    const path = `${endpoint}/conversations/${current.id}`;
    const next = draftWrites.current.catch(() => {}).then(async () => {
      if (text === savedDraft.current) return;
      const updated = await api<Conversation>(path, json('PATCH', { draft: text }));
      savedDraft.current = updated.draft;
      remember(updated);
    });
    draftWrites.current = next;
    return next;
  }
  useEffect(() => {
    if (busy || goalBusy || !writable || !conversation || conversation.archived) return;
    const timer = setTimeout(() => {
      if (!submitting.current && !goalRequest.current) void saveDraft().catch(cause => setError(describeError(cause)));
    }, 350);
    return () => clearTimeout(timer);
  }, [conversation?.id, conversation?.archived, draft, endpoint, writable, busy, goalBusy]);

  function applyAgent(item: AgentSelection) {
    setRunner(item.runner);
    setBuiltinModel(item.builtinModel ?? null);
    setBuiltinLevel(item.builtinLevel ?? null);
    setCodexModel(item.codexModel ?? null);
    setCodexPreferences(item.codexPreferences ?? null);
    setAcpModel(item.acpModel ?? null);
    setAcpEffort(item.acpEffort ?? null);
    setPermissionMode(item.permissionMode ?? 'default');
    setPlanMode(item.planMode === true);
    if (item.runner !== 'codex') selectSkill(undefined);
  }
  async function fork(run: AgentRun) {
    if (!conversation || !writable || busy) return;
    setBusy(true); setError('');
    try {
      const item = await api<Conversation>(`${endpoint}/conversations/${conversation.id}/fork`, json('POST', { id: operationId(), runId: run.id }));
      onFork(item);
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }
  async function switchRunner(next: Runner, selected: Partial<AgentSelection> = {}) {
    const agent: AgentSelection = { runner: next, codexModel, codexPreferences, builtinModel: selectedBuiltinId ?? null, builtinLevel,
      acpModel: next === runner ? acpModel : null, acpEffort: next === runner ? acpEffort : null,
      permissionMode: caps?.agentPermissions ? (next === runner ? permissionMode : 'default') : undefined,
      planMode: supportsPlanMode(next) && planMode, ...selected };
    if (!conversation) { applyAgent(agent); return; }
    setBusy(true); setError('');
    try {
      const updated = await api<Conversation>(`${endpoint}/conversations/${conversation.id}`, json('PATCH', agent));
      remember(updated);
      applyAgent(updated);
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }
  async function conversationForRun(current = conversation) {
    if (!current) return createConversation(selection);
    if (imageTask) return current;
    const changes: Partial<AgentSelection> = {};
    if (runner === 'codex' && selectedCodexId !== codexModel && caps?.codex.available) changes.codexModel = selectedCodexId;
    if (runner === 'codex' && codexChoice && (effort !== (codexPreferences?.effort ?? null) || speed !== codexPreferences?.serviceTier)) {
      changes.codexPreferences = selection.codexPreferences;
    }
    if (external?.available && selectedAcpId !== acpModel) changes.acpModel = selectedAcpId;
    if (external?.available && externalEffort !== acpEffort) changes.acpEffort = externalEffort;
    if (isBuiltinRunner(runner) && selectedBuiltin?.available && builtinEffort !== builtinLevel) changes.builtinLevel = builtinEffort;
    if (!Object.keys(changes).length) return current;
    const updated = await api<Conversation>(`${endpoint}/conversations/${current.id}`, json('PATCH', changes));
    remember(updated);
    applyAgent(updated);
    return updated;
  }
  function startSending(message: Sending) {
    submitting.current = true;
    setSending(message); setBusy(true); setError('');
  }
  function finishSending() {
    submitting.current = false;
    setSending(undefined); setBusy(false);
  }
  async function submitTurn(id: string, agent: DesktopAgentSelection, prepareRequest: (signal: AbortSignal) => Promise<{
    path: string; body: Record<string, unknown>;
  }>) {
    const preparation = new AbortController();
    let connection: Promise<string> | undefined;
    try {
      connection = localAgent?.prepare(project.id, id, agent);
      const [{ path, body }, desktopKey] = await Promise.all([prepareRequest(preparation.signal), connection]);
      try {
        return await api<AgentRun>(path, json('POST', { ...body, desktopKey }));
      } catch (cause) {
        if (cause instanceof TypeError || cause instanceof Error && Number(cause.cause) >= 500) {
          const accepted = await api<AgentRun>(`${endpoint}/runs/${id}`, { signal: AbortSignal.timeout(5000) }).catch(() => undefined);
          if (accepted?.id === id) return accepted;
        }
        throw cause;
      }
    } catch (cause) {
      preparation.abort();
      void connection?.then(() => localAgent?.release(id)).catch(() => {});
      throw cause;
    }
  }

  async function steerTurn(runId: string, input: { id: string; prompt: string } | { queuedRunId: string }) {
    const path = `${endpoint}/runs/${runId}`;
    const messageId = 'id' in input ? input.id : input.queuedRunId;
    let accepted: AgentRun;
    try {
      accepted = await api<AgentRun>(path + '/steer', json('POST', input));
    } catch (cause) {
      if (!(cause instanceof TypeError || cause instanceof Error && Number(cause.cause) >= 500)) throw cause;
      const current = await api<AgentRun>(path, { signal: AbortSignal.timeout(5000) }).catch(() => undefined);
      if (!current?.steering?.some(message => message.id === messageId)) throw cause;
      accepted = current;
    }
    setRuns(rows => rows.filter(row => row.id !== messageId).map(row => row.id === runId &&
      (row.steering?.length ?? 0) < (accepted.steering?.length ?? 0) ? { ...row, steering: accepted.steering } : row));
  }

  async function changeQueued(runId: string, prompt?: string) {
    setError('');
    try {
      const path = `${endpoint}/runs/${runId}/queue`;
      if (prompt === undefined) {
        await api(path, { method: 'DELETE' });
        setRuns(rows => rows.filter(row => row.id !== runId));
      } else {
        const next = await api<AgentRun>(path, json('PATCH', { prompt }));
        setRuns(rows => rows.map(row => row.id === runId && waiting(row) ? next : row));
      }
      return true;
    } catch (cause) { setError(describeError(cause)); return false; }
  }

  async function steerQueued(runId: string) {
    if (!activeTurn || !steerReady) return false;
    setError('');
    try { await steerTurn(activeTurn.id, { queuedRunId: runId }); return true; }
    catch (cause) { setError(describeError(cause)); return false; }
  }

  async function stopTurn(runId: string) {
    if (stopping === runId) return;
    setStopping(runId);
    setError('');
    try {
      const next = await api<AgentRun>(`${endpoint}/runs/${runId}/cancel`, json('POST', {}));
      setRuns(rows => rows.map(item => item.id === next.id ? next : item));
    } catch (cause) { setError(describeError(cause)); }
    finally { setStopping(current => current === runId ? undefined : current); }
  }

  function inspectMessageReference(ref: Reference & Pick<ComposerReference, 'name' | 'version'>) {
    if (imageMimes.includes(ref.version.mime)) {
      setAttachmentImage({ name: ref.version.filename || ref.name, source: ref.version.fileUrl, download: ref.version.fileUrl });
    } else {
      onInspect(ref);
    }
  }

  async function send() {
    const prompt = outgoingPrompt;
    if (submitting.current || goalRequest.current || !prompt || editing || disabled || missingReference || tooManyReferences ||
      (sendMode !== 'steer' && sendRuntimeBlocked) || pluginBlocked
      || (imageTask && imageCapability?.available === false)) return;
    const id = operationId();
    if (sendMode === 'steer' && activeTurn) {
      startSending({ id, prompt, mode: sendMode });
      setSlash(undefined);
      try {
        await steerTurn(activeTurn.id, { id, prompt });
        setDraft(current => current === draft ? '' : current);
        jumpToLatest();
      } catch (cause) { setError(uiText('发送失败。{0}', uiText(describeError(cause)))); }
      finally { finishSending(); }
      return;
    }
    const browserKey = onBrowserRun && !imageTask ? operationId() : undefined;
    startSending({ id, prompt, plugin: outgoingPlugin, mode: sendMode, chips: [
      ...outgoingRefs.map(ref => ({ name: ref.version.filename || ref.name, key: ref.versionId, imageUrl: imageMimes.includes(ref.version.mime) ? ref.version.fileUrl : undefined })),
      ...outgoingAttachments.map(item => ({ name: item.file.name, key: item.id, attachment: item })),
      ...(markdownQuote ? [{name: markdownQuote.filename, key:'excerpt'}] : []),
      ...(outgoingCandidate ? [{name: uiText('候选图'), key:'candidate', imageUrl: outgoingCandidate.image.fileUrl}] : []),
    ] });
    setSlash(undefined);
    if (sendMode !== 'queue') jumpToLatest();
    try {
      const run = await submitTurn(id, { runner, permissionMode: imageTask || planMode ? 'default' : permissionMode, image: imageTask?.backend }, async signal => {
        const [files] = await Promise.all([Promise.all(outgoingAttachments.map(encodeAttachment)), syncAssets?.(), draftWrites.current.catch(() => {})]);
        signal.throwIfAborted();
        const current = await conversationForRun();
        const markdownSelection = markdownQuote && {
          assetId: markdownQuote.assetId, versionId: markdownQuote.versionId, text: markdownQuote.text,
          startLine: markdownQuote.startLine, endLine: markdownQuote.endLine, truncated: markdownQuote.truncated,
        };
        return { path: `${endpoint}/conversations/${current.id}/runs`, body: {
          id, prompt, plugin: outgoingPlugin, skillId: outgoingSkill?.id, imageTask: imageTask ?? undefined, browserKey, queue: sendMode === 'queue',
          references: outgoingRefs.map(({ assetId, versionId }) => ({ assetId, versionId })),
          attachments: files.length ? files : undefined,
          candidateReference: outgoingCandidate && { runId: outgoingCandidate.runId, outputId: outgoingCandidate.outputId, annotations: outgoingCandidate.annotations },
          conversationQuotes: quotes.length ? quotes.map(({ id: _id, ...quote }) => quote) : undefined,
          markdownSelection,
        } };
      });
      setRuns(previous => previous.some(item => item.id === run.id) ? previous : [...previous, run]);
      savedDraft.current = '';
      setDraft(current => current === draft ? '' : current);
      setImageTask(current => current === imageTask ? null : current);
      setPlugin(current => current === outgoingPlugin ? undefined : current);
      selectSkill(current => current?.item === outgoingSkill ? undefined : current);
      if (outgoingRefs.length) onReferencesSent(outgoingRefs.map(ref => ref.versionId));
      setQuotes([]);
      if (outgoingAttachments.length) {
        const sent = new Set(outgoingAttachments.map(file => file.id));
        setAttachments(previous => previous.filter(file => !sent.has(file.id)));
      }
      if (outgoingCandidate) setCandidateDraft(current => current === outgoingCandidate ? undefined : current);
      if (markdownQuote) onRemoveMarkdownQuote(markdownQuote);
      if (browserKey) onBrowserRun?.(run, browserKey);
      void refreshConversations();
    } catch (cause) {
      setError(uiText('发送失败。{0}', uiText(describeError(cause))));
    } finally { finishSending(); }
  }

  function addQuote(quote: ConversationQuote) {
    if (disabled || !conversation) return false;
    if (!quotes.some(item => item.runId === quote.runId && item.role === quote.role && item.text === quote.text)) {
      if (quotes.length >= maxConversationQuotes) { setError(uiText('每轮最多添加 {0} 条会话引用。', maxConversationQuotes)); return false; }
      if (quotes.reduce((total, item) => total + item.text.length, quote.text.length) > maxConversationQuoteChars) {
        setError(uiText('会话引用合计最多 {0} 个字符。', maxConversationQuoteChars)); return false;
      }
      setQuotes(current => [...current, { ...quote, id: operationId() }]);
    }
    setError('');
    requestAnimationFrame(() => composerInput.current?.focus({ preventScroll: true }));
    return true;
  }

  function addWithContext(files: File[], context?: string) {
    if (!canAttach) return false;
    const text = context?.trim();
    const annotation = text && text.length > maxAgentAttachmentAnnotationChars
      ? text.slice(0, maxAgentAttachmentAnnotationChars - 1).toWellFormed() + '…' : text;
    const attachments = annotation && imageLimit === 0 ? files.filter(file => !isAttachmentImage(file)) : files;
    if (annotation && !attachments.length) {
      return addAttachments([new File([annotation], uiText('画面批注.txt'), { type: 'text/plain' })], true, annotation);
    }
    return addAttachments(attachments, true, annotation);
  }
  useImperativeHandle(attachmentRef, () => ({ add: addWithContext, busy: busy || goalBusy, saveDraft, reloadHistory, selection }));

  function addAttachments(files: File[], allOrNothing = false, annotation?: string) {
    if (!canAttach) return false;
    const added: DraftAttachment[] = [];
    const failures: string[] = [];
    let bytes = attachments.reduce((total, item) => total + item.file.size, 0);
    let images = imageCount;
    for (const file of files) {
      if (!file.size) { failures.push(uiText('{0} 是空文件或目录。', file.name)); continue; }
      if (referenceCount + added.length >= referenceLimit) { failures.push(uiText('当前每轮最多添加 {0} 个引用或附件。', referenceLimit)); break; }
      const image = isAttachmentImage(file);
      if (imageTask && !image) { failures.push(uiText('参考图编辑支持 PNG、JPEG 和 WebP 图片。')); continue; }
      if (image && images >= imageLimit) { failures.push(uiText('当前每轮最多引用 {0} 张图片。', imageLimit)); continue; }
      if (bytes + file.size > maxAgentAttachmentBytes) { failures.push(uiText('外部附件合计上限为 8 MiB。')); continue; }
      bytes += file.size;
      if (image) images++;
      added.push({ id: operationId(), file, ...(!added.length && annotation && { annotation }) });
    }
    setError([...new Set(failures)].join(' '));
    if (allOrNothing && added.length !== files.length) return false;
    if (added.length) {
      setAttachments(previous => [...previous, ...added]);
      composerInput.current?.focus({ preventScroll: true });
    }
    return added.length > 0;
  }

  function updateSaved(runId: string, output: AgentOutput | undefined, legacy?: Partial<AgentRun>) {
    setRuns(rows => rows.map(run => {
      if (run.id !== runId) return run;
      if (output) return { ...run, outputs: run.outputs?.map(item => item.id === output.id ? output : item) };
      return { ...run, ...legacy };
    }));
  }

  async function saveOne(work: () => Promise<void>) {
    setBusy(true); setError('');
    try {
      await work();
      onSaved();
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }

  function writeResult(runId: string, kind: 'image' | 'game' | 'file', outputId: string | undefined, body: { folder: string; filename: string; base?: Reference }) {
    if (project.location?.host.kind === 'local') {
      const directories = desktop?.projectDirectories;
      if (!directories?.saveAgentOutput) throw new Error(uiText('请升级桌面客户端后再将生成结果保存到本机工程。'));
      return directories.saveAgentOutput(project.id, runId, kind, outputId, body);
    }
    const route = { image: 'save', game: 'html-game/save', file: 'output-file/save' }[kind];
    const path = `${endpoint}/runs/${runId}/${route}${outputQuery(outputId)}`;
    const request = json('POST', body);
    return saveFile(() => saveCandidateReference(() => api<Reference>(path, request)));
  }

  async function saveImageCandidate(run: AgentRun, image: Candidate, generation: ImageGeneration | undefined, outputId?: string,
    replace = false, destination = folder, name?: string) {
    const source = updateSource(run, versioned, image, generation);
    const base = replace && source ? { assetId: source.assetId, versionId: source.versionId } : undefined;
    const filename = name ?? (replace && source ? source.filename.replace(/\.[^.]+$/, '') + '.png'
      : resultFilename(run, image.filename ?? `candidate_${run.id.slice(0, 8)}.png`, outputId));
    const ref = await writeResult(run.id, 'image', outputId, { folder: destination, filename, base });
    const saved = { ...image, filename, librarySave: undefined, saved: ref };
    updateSaved(run.id, outputId && generation ? { id: outputId, kind: 'image', image: saved, generation } : undefined, { candidate: saved });
  }

  async function saveGame(run: AgentRun, game: HtmlGame, outputId?: string, base?: Reference, destination = folder, name?: string) {
    const filename = name ?? (base ? game.filename : resultFilename(run, game.filename, outputId));
    const ref = await writeResult(run.id, 'game', outputId, { folder: destination, base, filename });
    const saved = { ...game, filename, saved: ref };
    updateSaved(run.id, outputId ? { id: outputId, kind: 'game', game: saved } : undefined, { htmlGame: saved });
  }

  async function saveResource(run: AgentRun, output: Extract<AgentOutput, { kind: 'file' }>, destination = folder,
    filename = resultFilename(run, output.file.filename, output.id)) {
    const ref = await writeResult(run.id, 'file', output.id, { folder: destination, filename });
    updateSaved(run.id, { ...output, librarySave: undefined, file: { ...output.file, filename, saved: ref } });
  }

  function showImage(preview: CandidatePreview) {
    setImagePreview(sameOutput(candidateDraft, preview.runId, preview.outputId) ? candidateDraft : preview);
  }
  function chooseBlenderFile(runId: string, format: BlenderFileFormat, outputId?: string) {
    setModelSave({ runId, outputId, folder, format });
  }

  async function saveBlender(run: AgentRun, model: BlenderModel, destination: BlenderSaveDestination, outputId?: string) {
    const saved = await saveModel({ ...destination, runId: run.id, outputId, sha256: model.sha256,
      blendSha256: model.blendSha256 }, () => api<BlenderSavedFiles>(`${endpoint}/runs/${run.id}/blender-model/save${outputQuery(outputId)}`,
      json('POST', destination)));
    const reference = saved[destination.format];
    if (!reference) throw new Error('未收到保存文件的确认。');
    const next = { ...model, saved };
    updateSaved(run.id, outputId ? { id: outputId, kind: 'model', model: next } : undefined, { blenderModel: next });
  }

  function saveBatchFile(run: AgentRun, item: PendingResultFile, destination: string, filename: string) {
    switch (item.kind) {
      case 'file': return saveResource(run, item.output, destination, filename);
      case 'game': return saveGame(run, item.game, item.outputId, undefined, destination, filename);
      case 'image': return saveImageCandidate(run, item.image, item.generation, item.outputId, false, destination, filename);
      case 'model': return saveBlender(run, item.model, { folder: destination, format: item.format,
        basename: filename.slice(0, -(item.format.length + 1)) }, item.outputId);
    }
  }
  function editPrompt(run: AgentRun) {
    cancelRunJump();
    atLatest.current = false;
    setEditing({ runId: run.id, prompt: run.prompt });
  }

  function cancelEdit() {
    if (busy) return;
    setEditing(undefined);
    requestAnimationFrame(() => editButton.current?.focus({ preventScroll: true }));
  }

  async function resendEdit() {
    if (submitting.current || !editing || !conversation || disabled || activeId || editRuntimeBlocked
      || latestRun?.id !== editing.runId || latestRun.conversationId !== conversation.id) return;
    const prompt = editing.prompt.trim();
    if (!prompt) return;
    const { runId } = editing;
    const id = editing.requestId ?? operationId();
    const browserKey = onBrowserRun && !latestRun.imageTask ? editing.browserKey ?? operationId() : undefined;
    const plugin = editing.withoutPlugin ? null : undefined;
    const skillId = editing.withoutSkill ? null : undefined;
    startSending({ id, prompt, editId: runId });
    setEditing({ ...editing, requestId: id, browserKey, error: undefined });
    try {
      const next = await submitTurn(id, { runner: latestRun.runner, image: latestRun.imageTask?.backend,
        permissionMode: latestRun.imageTask || latestRun.planMode || latestRun.runner !== runner ? 'default' : permissionMode }, async () => {
        await syncAssets?.();
        return { path: `${endpoint}/conversations/${conversation.id}/runs/${runId}/edit`, body: { id, prompt, plugin, skillId, browserKey } };
      });
      if (browserKey) onBrowserRun?.(next, browserKey);
      cancelRunJump();
      atLatest.current = true; setJumpVisible(false);
      setRuns(rows => rows.map(run => run.id === runId ? next : run));
      setEditing(undefined);
      void refreshConversations();
    } catch (cause) {
      setEditing(current => current?.runId === runId ? { ...current, error: describeError(cause) } : current);
    } finally { finishSending(); }
  }

  const canAnnotate = writable && !conversation?.archived;

  function renderImage(run: AgentRun, image: Candidate, generation?: ImageGeneration, outputId?: string, saveError = image.librarySave?.error) {
    const checks = generation && !run.imageTask
      ? (image.transparentPixels ? uiText('存在透明像素') : uiText('全图不透明')) : image.checks.map(check => uiText(check)).join(' · ');
    return <ImageCandidateCard image={image} originalUrl={generation?.original.fileUrl} checks={checks}
      open={() => showImage({ runId: run.id, outputId, image, annotations: [] })}>
      {writable && <>
          <button className="primary" disabled={busy} onClick={() => void saveOne(() => saveImageCandidate(run, image, generation, outputId))}>{versioned ? uiText("保存草稿") : uiText("保存到资源库")}</button>
          {updateSource(run, versioned, image, generation) && <button disabled={busy} onClick={() => void saveOne(() => saveImageCandidate(run, image, generation, outputId, true))}>{versioned ? uiText("保存为更新草稿") : uiText("更新原文件")}</button>}
        </>}
      {saveError && <small className="error">{uiText(saveError)}</small>}
    </ImageCandidateCard>;
  }

  function renderGameActions(run: AgentRun, game: HtmlGame, outputId: string | undefined) {
    const previewUrl = `/api${endpoint}/runs/${run.id}/html-game${outputQuery(outputId, { revision: game.sha256 })}`;
    return <div className="row">
      <button className="agent-game-play" onClick={() => onPreviewGame({ filename: game.filename, previewUrl })}><Icon name="play" />{uiText("试玩")}</button>
      {writable && <>
          <button disabled={busy} onClick={() => void saveOne(() => saveGame(run, game, outputId))}>{uiText("保存到资源库")}</button>
          {game.basedOn && <button disabled={busy} onClick={() => void saveOne(() => saveGame(run, game, outputId, game.basedOn))}>{uiText("更新上次保存的游戏")}</button>}
          {run.references.filter(ref => !ref.external && ref.version.mime === 'text/html' && ref.versionId !== game.basedOn?.versionId).map(ref =>
            <button key={ref.versionId} disabled={busy} onClick={() => void saveOne(() => saveGame(run, game, outputId, ref))}>{uiText("更新") + " "}{ref.version.filename}</button>)}
        </>}
    </div>;
  }

  function renderGame(run: AgentRun, game: HtmlGame, outputId?: string, earlierGames: GameOutput[] = [], saveError?: string) {
    return <section className="agent-game-card" aria-label={uiText("HTML 游戏")}>
      <strong><Icon name="code" />{game.filename}</strong>
      {renderGameActions(run, game, outputId)}
      {saveError && <small className="error">{uiText(saveError)}</small>}
      {earlierGames.length > 0 && <details className="agent-game-history">
        <summary>{uiText("本轮早期版本（{0}）", earlierGames.length)}</summary>
        <ol reversed>{earlierGames.map(output => <li key={output.id}>{renderGameActions(run, output.game, output.id)}</li>)}</ol>
      </details>}
    </section>;
  }

  function renderModelSaveOptions(run: AgentRun, model: BlenderModel, outputId?: string) {
    if (!writable) return null;
    const destination = sameOutput(modelSave, run.id, outputId) ? modelSave : undefined;
    return <>
      <div className="row agent-model-actions">
        {(!model.saved?.glb || !model.saved.fbx) && <button type="button" className="primary" disabled={busy}
          onClick={() => chooseBlenderFile(run.id, model.saved?.glb ? 'fbx' : 'glb', outputId)}>{uiText("保存模型文件")}</button>}
        {!model.saved?.blend && <button type="button" className={model.saved?.glb && model.saved?.fbx ? 'primary' : undefined} disabled={busy}
          onClick={() => chooseBlenderFile(run.id, 'blend', outputId)}>{uiText("保存 Blender 原工程")}</button>}
      </div>
      {destination && <BlenderSaveDialog filename={model.filename} initialFolder={destination.folder}
        initialFormat={destination.format} formats={destination.format === 'blend' ? ['blend']
          : (['glb', 'fbx'] as const).filter(format => !model.saved?.[format])}
        gallery={gallery} readGallery={readGallery} save={async value => {
          await saveBlender(run, model, value, outputId);
          setModelSave(undefined);
          onSaved();
        }} close={() => setModelSave(undefined)} />}
    </>;
  }

  function renderModel(run: AgentRun, model: BlenderModel, outputId?: string, saveError?: string) {
    const expanded = sameOutput(modelTarget, run.id, outputId);
    return <section className="agent-game-card agent-model-card" aria-label={uiText("Blender 模型候选")}>
      <strong><Icon name="box" />{model.filename}</strong>
      <Suspense fallback={<div className="agent-model-preview agent-model-pending" role="status">{uiText("正在读取 3D 模型…")}</div>}>
        <AgentModelPreview active={!hidden} expanded={expanded} theme={theme} canAnnotate={canAnnotate}
          expand={() => setModelTarget({ runId: run.id, outputId, filename: model.filename })} close={() => setModelTarget(undefined)}
          notes={expanded ? candidateNotes?.notes : undefined} annotationActions={expanded && canAnnotate ? candidateNotes : undefined}
          version={{ id: outputId ?? run.id, ordinal: 1, baseId: null, state: 'draft', filename: model.filename, mime: 'model/gltf-binary',
            width: 0, height: 0, alpha: false, bytes: model.bytes, sha256: model.sha256,
            author: 'Blender', note: '', createdAt: run.createdAt, fileUrl: `/api${endpoint}/runs/${run.id}/blender-model/glb${outputQuery(outputId)}` }} />
      </Suspense>
      {renderModelSaveOptions(run, model, outputId)}
      {saveError && <small className="error">{uiText(saveError)}</small>}
    </section>;
  }

  function renderResource(run: AgentRun, output: Extract<AgentOutput, { kind: 'file' }>) {
    const { id, file } = output;
    const isImage = mediaKind(file.mime) === 'image';
    const fileUrl = file.mime === asepriteMime ? file.fileUrl + '&preview=1' : file.fileUrl;
    const open = () => {
      if (isImage) showImage({ runId: run.id, outputId: id, kind: 'file', image: { ...file, fileUrl }, annotations: [] });
      else setFilePreview({ runId: run.id, outputId: id, file });
    };
    const saveAction = writable && <button className={isImage ? 'primary' : undefined} disabled={busy}
      onClick={() => void saveOne(() => saveResource(run, output))}>{uiText("保存到资源库")}</button>;
    const saveError = output.librarySave?.error && <small className="error">{uiText(output.librarySave.error)}</small>;
    if (isImage) return <ImageCandidateCard image={{ ...file, fileUrl }} open={open}>{saveAction}{saveError}</ImageCandidateCard>;
    return <section className="agent-game-card" aria-label={uiText("候选资源")}>
      <strong><Icon name={mediaIcon(file.mime)} />{file.filename}</strong>
      <small>{mimeNames[file.mime] ?? file.mime} · {fileSize(file.bytes)}</small>
      <div className="row">
        <button type="button" className="primary" aria-haspopup="dialog" onClick={open}>{uiText("预览资源")}</button>
        {saveAction}
      </div>
      {saveError}
    </section>;
  }

  function renderOutput(run: AgentRun, output: AgentOutput, earlierGames?: GameOutput[]) {
    switch (output.kind) {
      case 'image': return renderImage(run, output.image, output.generation, output.id, output.librarySave?.error);
      case 'model': return renderModel(run, output.model, output.id, output.librarySave?.error);
      case 'game': return renderGame(run, output.game, output.id, earlierGames, output.librarySave?.error);
      case 'file': return renderResource(run, output);
    }
  }

  function renderResults(run: AgentRun) {
    if (!run.outputs?.length && !run.candidate && !run.htmlGame && !run.blenderModel) return null;
    const results = agentLibraryResults(run, indexAgentLibrary(gallery.assets));
    return <>
      {writable && !active(run) && <AgentBatchSave files={results.pending} initialFolder={folder} gallery={gallery}
        disabled={busy} finalized={results.finalized} setBusy={setBusy} readGallery={readGallery} onSaved={onSaved}
        readRun={() => api<AgentRun>(`${endpoint}/runs/${run.id}`)}
        save={(item, destination, filename) => saveBatchFile(run, item, destination, filename)} />}
      {results.saved.length > 0 && <section className="agent-saved-results" aria-label={uiText('已保存到资源库')}>
        <header><Icon name="check" /><strong>{uiText('已保存到资源库')}</strong>{results.saved.length > 1 && <small>{results.saved.length}</small>}</header>
        <ul>{results.saved.map(file => <li key={file.ref.assetId}>
          <div className="agent-saved-file">
            <Icon name={mediaIcon(file.mime)} />
            <div>
              <strong className="truncate" title={file.filename}>{file.filename}</strong>
              {file.folder !== undefined && <small className="truncate" title={file.folder || uiText('根目录')}>{file.folder || uiText('根目录')}</small>}
            </div>
          </div>
          <div className="row agent-saved-actions">
            <button type="button" className="plain" onClick={() => onPreviewSaved(file.ref)}><Icon name="eye" />{uiText('预览资源')}</button>
            <button type="button" className="plain" onClick={() => onLocateSaved(file.ref)}><Icon name="folderLocate" />{uiText('在资源库中查看')}</button>
          </div>
        </li>)}</ul>
        {writable && results.modelExports.map(({ model, outputId, saveError }) => <details key={outputId ?? run.id} className="agent-model-exports">
          <summary>{uiText('导出其他格式')} · {model.filename}</summary>
          {saveError && <small className="error">{uiText(saveError)}</small>}
          {renderModelSaveOptions(run, model, outputId)}
        </details>)}
      </section>}
      {!results.finalized && <>
        {results.candidates.map(({ output, earlierGames }) => <Fragment key={output.id}>{renderOutput(run, output, earlierGames)}</Fragment>)}
        {results.game && renderGame(run, results.game)}
        {results.model && renderModel(run, results.model)}
        {results.image && renderImage(run, results.image, run.imageGeneration ?? undefined)}
      </>}
    </>;
  }

  const hostLabel = hostname || (executionHost && uiText('主机名未知'));
  const hostStatus = hostLabel && <div className="agent-execution-host" title={uiText("执行主机 ·") + " " + hostLabel}>
    <Icon name={onDesktop ? 'monitor' : 'hosts'} /><span className="truncate">{hostLabel}</span>
  </div>;
  return <section id={'agent-session-' + sessionId} className="agent-session" role="tabpanel"
    aria-labelledby={'agent-tab-' + sessionId} hidden={hidden} inert={hidden}
    onPaste={event => {
      if (goalEditing) return;
      const files = [...event.clipboardData.files];
      if (!files.length) return;
      event.preventDefault();
      addAttachments(files);
    }}
    onDragOver={event => {
    if (event.dataTransfer.types.includes('Files') || hasAssetDrag(event.dataTransfer)) {
      event.preventDefault();
      event.dataTransfer.dropEffect = canAttach ? 'copy' : 'none';
    }
  }} onDrop={event => {
    if (!event.dataTransfer.files.length && !hasAssetDrag(event.dataTransfer)) return;
    event.preventDefault();
    try {
      const refs = assetDropReferences(event.dataTransfer);
      if (!refs) addAttachments(Array.from(event.dataTransfer.files));
      else if (canAttach) {
        const total = referenceLimit - outgoingAttachments.length - candidateCount;
        const images = imageLimit - attachedImageCount - candidateCount;
        if (total > 0) onDropReferences(refs, { total, images, imagesOnly: referencesForEditing });
        else setError('当前轮的引用已满。');
      }
    } catch { setError('无法读取这次拖入的素材引用。'); }
  }}>
    <div className="agent-panel-body">
    <div className="agent-conversation" data-message-rail={timeline.length > 0 || undefined}>
      <div className="agent-welcome" aria-hidden="true" data-empty={!loading && !pendingMessage && runs.length === 0}><Brand name /></div>
      <div className="messages" ref={messages} aria-label={uiText("会话消息")} onScroll={event => updateScrollPosition(event.currentTarget)}>
      <div ref={messageRows}>
      {loading && <small className="agent-loading" role="status">{uiText("正在读取会话…")}</small>}
      {timeline.map(run => <article className="run" key={run.id} data-agent-run={run.id}
        data-history-turn={(deferHistory && run !== latestRun && !active(run)) || undefined}>
        <div className="agent-user-turn">
        <div className="user-message" data-editing={editing?.runId === run.id || undefined}>
          {run.references.some(ref => !ref.candidateRunId) && <div className="agent-sent-assets">{run.references.filter(ref => !ref.candidateRunId).map(ref =>
            ref.external ? <SentAttachment key={ref.versionId} reference={ref} onPreview={setAttachmentImage} /> : <button className="plain" key={ref.versionId} title={ref.name} onClick={() => inspectMessageReference(ref)}>
              <Icon name={mediaIcon(ref.version.mime)} /><span className="truncate">{ref.version.filename || ref.name}</span>{versioned && <small>V{ref.version.ordinal}</small>}
            </button>)}</div>}
          {run.markdownQuote && <details className="sent-markdown-quote">
            <summary><Icon name="document" />{run.markdownQuote.filename}{versioned && ` V${run.markdownQuote.ordinal}`} · {quoteLines(run.markdownQuote)}</summary>
            <p>{run.markdownQuote.text}{run.markdownQuote.truncated && '…'}</p>
          </details>}
          {Boolean(run.conversationQuotes?.length) && <SentConversationQuotes quotes={run.conversationQuotes!} />}
          {run.references.map(ref => ref.candidateRunId && <button key={ref.versionId} className="candidate-sent-reference"
            aria-haspopup="dialog" onClick={() => showImage({ runId: ref.candidateRunId!, outputId: ref.candidateOutputId, image: ref.version,
              annotations: ref.comments.flatMap(({ text, region }) => region ? [{ text, region }] : []) })}>
            <Icon name="image" />{uiText("候选图 ·") + " "}{ref.comments.length}{" " + uiText("条临时批注")}</button>)}
          {editing?.runId === run.id ? <form className="agent-message-editor" onSubmit={event => { event.preventDefault(); void resendEdit(); }}>
            <textarea aria-label={uiText("编辑消息")} autoFocus maxLength={8000} value={editing.prompt} disabled={disabled}
              onChange={event => setEditing({ runId: run.id, prompt: event.currentTarget.value, withoutPlugin: editing.withoutPlugin, withoutSkill: editing.withoutSkill })}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === 'Escape') { event.preventDefault(); cancelEdit(); }
                if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void resendEdit(); }
              }} />
            {run.plugin === blender.id && <label className="agent-edit-plugin">
              <input type="checkbox" checked={!editing.withoutPlugin} disabled={disabled}
                onChange={event => setEditing({ runId: run.id, prompt: editing.prompt, withoutPlugin: !event.currentTarget.checked, withoutSkill: editing.withoutSkill })} />
              {uiText('使用 {0} 插件', blender.name)}
            </label>}
            {run.skillId && <label className="agent-edit-plugin">
              <input type="checkbox" checked={!editing.withoutSkill} disabled={disabled}
                onChange={event => setEditing({ runId: run.id, prompt: editing.prompt, withoutPlugin: editing.withoutPlugin, withoutSkill: !event.currentTarget.checked })} />
              {uiText('保留本轮技能')}
            </label>}
            {(editing.error || editRuntimeBlocked) && <p className="error" role="alert">
              {uiText(editing.error || capabilitiesError || editingRuntime?.detail || '正在检测该主机的 Agent…')}
            </p>}
            {sending?.editId === run.id && <small className="agent-send-status" role="status">{uiText("正在发送…")}</small>}
            <div className="row agent-edit-actions">
              <button type="button" disabled={busy} onClick={cancelEdit}>{uiText("取消")}</button>
              <button type="submit" className="primary" disabled={disabled || editRuntimeBlocked || !editing.prompt.trim()}>{uiText("重新发送")}</button>
            </div>
          </form> : <p data-quote-role="user">{run.plugin === blender.id && <AgentSelectionToken label={blender.name} logo={blender.logo} />}
            {run.goalAction && <AgentSelectionToken label={uiText('目标')} icon="target" />}{run.prompt}</p>}
        </div>
        <div className="agent-message-actions">
          <AgentCopy text={run.prompt} label={uiText("复制")} />
          {run === latestRun && !run.goalAction && run.conversationId === conversation?.id && writable && !conversation.archived && !editing &&
            <button ref={editButton} type="button" className="plain-icon" aria-label={uiText("编辑")} title={uiText("编辑")} disabled={disabled || Boolean(activeId)}
              onClick={() => editPrompt(run)}><Icon name="edit" /></button>}
        </div>
        </div>
        {run.steering?.map(message => <div className="agent-user-turn agent-steering-message" key={message.id}>
          <div className="user-message"><p><small>{uiText('引导')}</small>{message.text}</p></div>
          <div className="agent-message-actions"><AgentCopy text={message.text} label={uiText('复制')} /></div>
        </div>)}
        <div className="assistant-message"><header>{run.imageTask ? <Icon name="spark" /> : <AgentProviderLogo runner={run.runner} />}
          <strong>{run.imageTask ? uiText(imageBackends[run.imageTask.backend]) : runnerNames[run.runner]}</strong>
          {run.planMode && <small className="agent-plan-label">Plan</small>}
          {run.model && <small>{englishLabel(run.model, null, 'Model')}</small>}</header>
          <RunActivity run={run} />
          {active(run) && writable && run.approvals?.map(approval => <RunApproval key={approval.id} approval={approval}
            path={endpoint + '/runs/' + run.id + '/approvals/' + approval.id} />)}
          {active(run) && writable && run.inputRequests?.map(request => <RunInputRequest key={request.id} request={request}
            path={endpoint + '/runs/' + run.id + '/input-requests/' + request.id} child={children.find(child => child.id === request.subagentId)}
            openChild={conversationId && request.subagentId ? () => openSubagent(conversationId, request.subagentId!) : undefined} />)}
          <RunAnswer answer={run.answer} streamingText={run.streamingText} />
          {run.error && <p className="error" role="alert">{uiText(run.error)}</p>}
          {run.imageGeneration && !run.candidate && <a className="original-image" href={run.imageGeneration.original.fileUrl} target="_blank" rel="noreferrer">{uiText("查看模型原图")}</a>}
          {Boolean(run.imageGeneration?.previous?.length) && <details className="disclosure"><summary>{uiText("重试原图")}</summary>
            <ul className="tool-log">{run.imageGeneration?.previous?.map(item => <li key={item.attempt}>
              <a href={item.original.fileUrl} target="_blank" rel="noreferrer">{uiText('第 {0} 次原图', item.attempt)}</a><small>{uiText(item.error)}</small>
            </li>)}</ul>
          </details>}
          {renderResults(run)}
          {!active(run) && <div className="agent-message-actions">
            {run.answer && <AgentCopy text={run.answer} label={uiText("复制")} />}
            {writable && <button type="button" className="plain-icon" aria-label={uiText("在新聊天中创建分支")} title={uiText("在新聊天中创建分支")}
              disabled={busy} onClick={() => void fork(run)}><Icon name="branch" /></button>}
            <time className="agent-message-time" dateTime={run.completedAt || run.updatedAt} title={new Date(run.completedAt || run.updatedAt).toLocaleString(getLanguage())}>
              <span>{uiText(run.status === 'failed' ? '处理失败' : run.status === 'cancelled' ? '已停止' : '工作了')} {Math.max(0, Math.round((Date.parse(run.completedAt || run.updatedAt) - Date.parse(run.startedAt || run.createdAt)) / 1000))}s</span>
              <span>{messageTimes[getLanguage()].format(new Date(run.completedAt || run.updatedAt))}</span>
            </time>
          </div>}
        </div>
      </article>)}
      {pendingMessage && !timeline.some(item => item.id === pendingMessage.id) && <article className="run" data-pending-send={pendingMessage.id}>
        <div className="agent-user-turn">
          <div className="user-message">{Boolean(pendingMessage.chips?.length) && <div className="agent-sent-assets">{pendingMessage.chips?.map(chip =>
            chip.attachment ? <AttachmentChip key={chip.key} item={chip.attachment} onPreview={setAttachmentImage} />
            : chip.imageUrl ? <button type="button" className="attachment-download" key={chip.key} aria-haspopup="dialog" onClick={() => setAttachmentImage({ name: chip.name, source: chip.imageUrl! })}><img src={chip.imageUrl} alt="" />{chip.name}</button>
            : <span className="agent-pending-chip" key={chip.key}><Icon name="document" />{chip.name}</span>)}</div>}<p>{pendingMessage.plugin === blender.id && <AgentSelectionToken label={blender.name} logo={blender.logo} />}{pendingMessage.prompt}</p></div>
          <small className="agent-send-status" role="status">{uiText("正在发送…")}</small>
        </div>
      </article>}
      </div>
      </div>
      {timeline.length > 0 && <AgentMessageRail key={conversation?.id ?? sessionId} conversationId={conversation?.id ?? sessionId}
        runs={timeline} scroll={messages} jump={jumpToRun} />}
      <QuoteSelection scroll={messages} enabled={!disabled && !hidden && Boolean(conversation)} onAdd={addQuote} />
      {jumpVisible && <button className="agent-jump-latest outline-control" onClick={jumpToLatest}><Icon name="down" />{uiText("跳到最新")}</button>}
    </div>
    {showComposer ? <div className="composer">
      {!runs.length && !pendingMessage && !imageTask && !goalEditing && project.role === 'owner' && <>
        <div className="composer-intro"><span className="intro-symbol"><Icon name="spark" /></span><div>
          <strong>{referenceCount ? uiText("想怎么处理这些素材？") : uiText("开始对话")}</strong>
          <p>{referenceCount ? uiText("写下你的需求，或试试快捷建议。") : uiText("拖入素材，或粘贴图片和文件。")}</p>
        </div></div>
        <div className="composer-quick-actions" aria-label={uiText("快捷建议")}>
          <button disabled={disabled} onClick={() => {
            setDraft(uiText('帮我做一个可以直接试玩的 HTML 小游戏，玩法是')); composerInput.current?.focus();
          }}><Icon name="code" />{uiText("制作 HTML 游戏")}</button>
          {availableImageBackends.length > 0 && <button disabled={disabled || planMode}
            onClick={() => openTemplate(hasOneImage ? 'edit' : 'generate')}><Icon name="image" />{uiText("从模板创作")}</button>}
          <button disabled={disabled || !references.length} onClick={() => {
            setDraft(uiText('整理引用素材的标签和描述，先给出建议。')); composerInput.current?.focus();
          }}><Icon name="tag" />{uiText("整理资源标签")}</button>
        </div>
      </>}
      {error && <p role="alert" className="error">{uiText(error)}</p>}
      {(sendRuntimeBlocked || capabilitiesError) && writable && !goalEditing && <div className="agent-execution-status">
        {capabilitiesError || selectedRuntime ? <>
          <small role="alert" className="error">{uiText(capabilitiesError || selectedRuntime?.detail || '该主机的运行时未就绪。')}</small>
          <button type="button" className="plain" onClick={runtime.retry}>{uiText("重新检测")}</button>
        </> : <small role="status">{uiText("正在检测该主机的 Agent…")}</small>}
      </div>}
      {tooManyReferences && !goalEditing && <p role="alert" className="error">{referenceCount > referenceLimit
        ? uiText("当前每轮最多添加 {0} 个引用或附件。", referenceLimit) : uiText("当前每轮最多引用 {0} 张图片。", imageLimit)}</p>}
      <AgentMessageQueue runs={queue} disabled={disabled} canSteer={run => steerReady && !queueHasContext(run)}
        change={changeQueued} steer={steerQueued} />
      {conversationId && <SubagentList key={conversationId} agents={children.filter(child => !child.parentId)} waiting={waitingChildren}
        scope={project.id + ':' + conversationId} openAgent={id => openSubagent(conversationId, id)} />}
      {goal && !goalEditing && <AgentGoalBar goal={goal}
        running={goalRun?.status === 'running'} busy={goalBusy}
        edit={disabled || sending || editing || !goalAvailable ? undefined : openGoal} change={value => void changeGoal(value)} />}
      <div className="composer-surface" ref={composerSurface}>
      {imageTask && <div className="image-task">
        <div className="row"><strong>{uiText(iconTemplate.name)}</strong><small>{iconTemplate.size} × {iconTemplate.size} · RGBA PNG</small>
          <button className="edge" aria-label={uiText("关闭图像模板")} onClick={() => setImageTask(null)}>×</button></div>
        <div className="image-task-selects">
          <ComposerMenu label={uiText("生成方式")} icon="image" value={imageTask.mode} disabled={disabled} items={[
            { value: 'generate', label: uiText("文生图"), detail: '根据文字描述生成新图像' },
            { value: 'edit', label: uiText("参考图编辑"), detail: '在一张引用素材的基础上修改' },
          ]} onPick={mode => setImageTask({ ...imageTask, mode: mode as ImageTask['mode'] })} />
          {availableImageBackends.length > 0 && (availableImageBackends.length > 1 || availableImageBackends[0] !== imageTask.backend) &&
            <ComposerMenu label={uiText("图像模型")} icon="chip" value={imageTask.backend} disabled={disabled}
              items={availableImageBackends.map(backend => ({ value: backend, label: uiText(imageBackends[backend]) }))}
              onPick={backend => setImageTask({ ...imageTask, backend: backend as ImageTask['backend'] })} />}
        </div>
        <small>{imageCapability?.detail ?? uiText("正在检测图像模型")}</small>
        {imageTask.mode === 'edit' && <small>{missingReference ? uiText("请引用一张参考图。") : outgoingCandidate
          ? uiText("将使用带临时批注的候选图") : uiText("将使用 {0}", outgoingRefs[0]?.name ?? outgoingAttachments[0]?.file.name)}</small>}
      </div>}
      {pluginBlocked && !goalEditing && <p className="error" role="alert">{pluginUnavailable}</p>}
      <div className="composer-input-wrap">
        <div className="composer-tokens" ref={composerTokens} onFocusCapture={() => {
          if (composerInput.current?.scrollTop) composerInput.current.scrollTop = 0;
        }}>
          {goalEditing ? <AgentSelectionToken label={uiText('目标')} icon="target" disabled={goalBusy} remove={closeGoal} /> : pendingMessage ? null : <>
            {outgoingPlugin === blender.id && <AgentSelectionToken label={blender.name} logo={blender.logo} disabled={busy} remove={() => {
              setPlugin(undefined); composerInput.current?.focus();
            }} />}
            {outgoingSkill && <AgentSelectionToken label={outgoingSkill.name} icon="star" disabled={busy} remove={() => {
              selectSkill(undefined); composerInput.current?.focus();
            }} />}
            {outgoingRefs.map(ref => <div className="reference-chip" key={ref.versionId}>
              <button className="reference-name" onClick={() => inspectMessageReference(ref)} title={ref.name}>
                <span className="reference-media"><MediaThumbnail version={ref.version} /></span>
                <span className="truncate">{ref.name}</span>{versioned && <strong>V{ref.version.ordinal}</strong>}
              </button>
              <button aria-label={uiText("{0} 的 {1} 条批注", ref.name, ref.count)} onClick={() => onInspect(ref)}><Icon name="chat" />{ref.count}</button>
              <button aria-label={uiText("移除 {0}", ref.name)} onClick={() => onRemove(ref.versionId)}><Icon name="close" /></button>
            </div>)}
            {outgoingAttachments.map(item => <AttachmentChip key={item.id} item={item} onPreview={setAttachmentImage}
              remove={() => setAttachments(previous => previous.filter(file => file.id !== item.id))} />)}
            {quotes.length > 0 && <QuoteChip quotes={quotes} clear={() => setQuotes([])}
              remove={id => setQuotes(current => current.filter(quote => quote.id !== id))}
              update={(id, text) => setQuotes(current => current.map(quote => quote.id === id ? { ...quote, text } : quote))} />}
            {outgoingCandidate && <div className="reference-chip">
              <button className="reference-name" aria-label={uiText("编辑候选图临时批注")} aria-haspopup="dialog" onClick={() => showImage(outgoingCandidate)}>
                <img src={outgoingCandidate.image.fileUrl} alt="" /><span className="truncate">{uiText("候选图")}</span><Icon name="chat" />{outgoingCandidate.annotations.length}
              </button>
              <button aria-label={uiText("移除候选图引用")} onClick={() => setCandidateDraft(undefined)}><Icon name="close" /></button>
            </div>}
            {markdownQuote && <div className="reference-chip markdown-quote-chip" aria-label={uiText("Markdown 摘录")}>
              <Icon name="document" />
              <div className="markdown-quote-label" title={markdownQuote.text}>
                <strong className="truncate">{markdownQuote.filename} · {quoteLines(markdownQuote)}</strong>
                <span className="truncate">{markdownQuote.text}{markdownQuote.truncated && '…'}</span>
              </div>
              <button aria-label={uiText("移除 Markdown 摘录")} onClick={() => onRemoveMarkdownQuote(markdownQuote)}><Icon name="close" /></button>
            </div>}
          </>}
        </div>
        <textarea ref={composerInput} aria-label={uiText(goalEditing ? '目标内容' : "Agent 需求")}
          placeholder={goalEditing ? uiText('写下目标和验收标准…') : conversation?.archived ? uiText("已归档的会话") : imageTask?.mode === 'generate'
          ? uiText("例如 黄铜提灯，青绿色灯芯，复古像素风") : outgoingPlugin || outgoingSkill || referenceCount ? uiText("描述想做的修改…")
            : trial || imageTask ? uiText("描述需求，或拖入、粘贴文件…") : uiText("描述需求，输入 / 浏览命令、技能或插件…")}
          disabled={disabled} readOnly={goalEditing && goalBusy} maxLength={goalEditing ? conversationGoalLimit : 8000}
          value={goalEditor?.objective ?? (pendingMessage ? '' : draft)}
          aria-controls={slashOpen ? slashId : undefined} aria-autocomplete={goalEditing ? undefined : "list"}
          aria-activedescendant={slashOpen && activeOption ? slashId + '-' + activeOption.id : undefined}
          onChange={event => {
            if (goalEditor) setGoalEditor({ ...goalEditor, objective: event.currentTarget.value });
            else { setDraft(event.currentTarget.value); updateSlash(event.currentTarget); }
          }}
          onSelect={event => { if (!goalEditing) updateSlash(event.currentTarget); }} onBlur={() => setSlash(undefined)} onKeyDown={composerKeys} />
        {slashOpen && <AgentSlashMenu id={slashId} anchor={composerSurface} groups={visibleGroups}
          active={activeOption?.id} onHighlight={highlight} onPick={pickSlashOption} />}
      </div>
      <div className="composer-actions">
        {imageTask?.mode !== 'generate' && <ComposerMenu label={uiText("添加素材或模板")} icon="plus" disabled={disabled || goalEditing} items={[
          { value: 'reference', label: uiText("引用选中素材"), icon: selected ? mediaIcon(selected.version.mime) : 'document',
            detail: selected?.name ?? '先在资源库选中一个素材',
            disabled: !selected || referenceCount >= referenceLimit || (referencesForEditing && !selectedImage) || (selectedImage && imageCount >= imageLimit) },
          { value: 'attachment', label: uiText("添加外部文件"), icon: 'document', disabled: referenceCount >= referenceLimit },
          ...(!imageTask && availableImageBackends.length ? [{ value: 'template', label: uiText("从模板创作"), icon: 'spark' as const, detail: iconTemplate.name,
            disabled: Boolean(activeId) || planMode }] : []),
        ]} onPick={action => {
          if (action === 'reference' && selected) onReference(selected);
          if (action === 'attachment') attachmentPicker.current?.click();
          if (action === 'template') openTemplate(hasOneImage ? 'edit' : 'generate');
        }} />}
        <input type="file" ref={attachmentPicker} hidden multiple onChange={event => {
          addAttachments(Array.from(event.target.files ?? []));
          event.target.value = '';
        }} />
        <div className="composer-providers" aria-label={uiText("Agent 配置")}>
          {!imageTask && <>
          <AgentModelMenu caps={caps} models={models} selected={selection} disabled={selectionDisabled} trial={trial} triggerRef={modelTrigger}
              onPick={(provider, model) => void switchRunner(provider, model)} />
            {runner === 'codex' ? <>
              {codexEfforts.length > 1 && <ComposerMenu label={uiText("推理强度")} icon="layers" compact="late" value={effort ?? undefined}
                disabled={selectionDisabled || !caps?.codex.available}
                items={codexEfforts.map(option => ({ value: option, label: codexReasoningName(option) }))}
                onPick={option => void switchRunner('codex', { codexPreferences: { effort: option, serviceTier: speed } })} />}
              {codexTiers.length > 1 && <ComposerMenu label={uiText("速度")} icon="bolt" tone={speed === 'default' ? undefined : 'accent'}
                compact="early" value={speed} disabled={selectionDisabled || !caps?.codex.available}
                items={codexTiers.map(tier => ({ value: tier.id, label: speedNames[tier.id] ?? tier.name }))}
                onPick={option => void switchRunner('codex', { codexPreferences: { effort, serviceTier: option } })} />}
            </> : isAcpRunner(runner) ? acpEfforts.length > 1 && <ComposerMenu label={uiText("推理强度")} icon="layers" compact="late"
                value={externalEffort ?? undefined} disabled={selectionDisabled || !external?.available}
                items={acpEfforts.map(item => ({ value: item.id, label: reasoningName(item.id, item.name) }))}
                onPick={value => void switchRunner(runner, { acpEffort: value })} />
            : builtinEfforts.length > 1 && <ComposerMenu label={uiText("推理强度")} icon="layers" compact="late"
                value={builtinEffort ?? undefined} disabled={selectionDisabled || !selectedBuiltin?.available}
                items={builtinEfforts.map(level => ({ value: level, label: reasoningName(level) }))}
                onPick={value => void switchRunner(runner, { builtinLevel: value as ReasoningLevel })} />}
            {!planMode && permissionOptions.length > 1 && <ComposerMenu label={uiText("权限")} icon={permissions[permissionMode].icon} tone={permissions[permissionMode].tone} compact="early"
              value={permissionMode} disabled={selectionDisabled} items={permissionOptions.map(mode => ({ value: mode, ...permissions[mode], detail: uiText(permissions[mode].detail) }))}
              onPick={value => void switchRunner(runner, { permissionMode: value as AgentPermissionMode })} />}
          </>}
        </div>
          {!trial && !imageTask && canPlan && <button type="button" className="composer-trigger composer-plan" aria-label={uiText('计划模式')}
            title={uiText('计划模式')} aria-pressed={planMode} disabled={selectionDisabled}
            onClick={togglePlan}><Icon name="checklist" /></button>}
          {activeId && steerReady && <ComposerMenu label={uiText('运行中发送方式')} icon={sendMode === 'steer' ? 'target' : 'clock'}
            compact="early" value={sendMode} disabled={disabled}
            items={[
              { value: 'steer', label: uiText('引导'), icon: 'target', disabled: !canSteerDraft,
                detail: !plainFollowup ? '带附件、引用、模板或技能的消息须排队发送。'
                  : canSteerDraft ? '发送到当前轮次' : '当前轮次尚不能接收引导。' },
              { value: 'queue', label: uiText('排队'), icon: 'clock', detail: '本轮结束后发送' },
            ]}
            onPick={value => setModeOverride({ runId: activeId, mode: value === 'steer' ? 'steer' : 'queue', defaultMode: followupMode })} />}
          {activeTurn && <button type="button" className="agent-send agent-stop" aria-label={uiText(stopping === activeTurn.id ? '正在停止任务…' : '停止')}
            title={uiText(stopping === activeTurn.id ? '正在停止任务…' : '停止任务')} disabled={disabled || stopping === activeTurn.id}
            onClick={() => void stopTurn(activeTurn.id)}><Icon name="square" /></button>}
          <button type="button" className={imageTask && !sendMode ? 'primary agent-send agent-create' : 'primary agent-send'}
              aria-label={uiText(goalEditing ? '发送目标' : sendLabel)}
              title={uiText(goalEditing ? '发送目标' : sendMode ? sendLabel : '发送') + ' · Enter'}
              disabled={disabled || goalBusy || Boolean(editing) || (goalEditor ? !goalEditor.objective.trim() : !(goalCommand || planCommand) &&
                (!outgoingPrompt || missingReference || tooManyReferences || sendMode !== 'steer' && sendRuntimeBlocked || pluginBlocked
                || Boolean(imageTask && imageCapability?.available === false)))} onClick={submitDraft}>
              <Icon name={imageTask && !sendMode ? 'spark' : 'up'} />{imageTask && !sendMode && uiText("开始创作")}
            </button>
      </div>
      </div>
      <div className="agent-composer-status">{hostStatus}
        <AgentMetrics runs={timeline} codexRevision={showCodexQuota ? capabilitiesRevision : undefined} contextTrigger={contextTrigger}
          codexUsagePath={runtimePrefix + '/agent-settings/codex-usage'} />
      </div>
    </div> : hostStatus && <div className="agent-composer-status">{hostStatus}</div>}
    </div>
    {!hidden && attachmentImage && <AttachmentImageDialog preview={attachmentImage} close={() => setAttachmentImage(undefined)} />}
    {!hidden && imagePreview && <CandidatePreviewDialog key={imagePreview.outputId ?? imagePreview.runId}
      preview={imagePreview} close={() => setImagePreview(undefined)}
      notes={candidateNotes?.notes} annotationActions={canAnnotate ? candidateNotes : undefined}
      attach={canAnnotate && imagePreview.kind !== 'file' ? annotations => {
        setCandidateDraft({ ...imagePreview, annotations });
        setImageTask(task => task?.mode === 'generate' ? { ...task, mode: 'edit' } : task);
        requestAnimationFrame(() => composerInput.current?.focus());
      } : undefined} />}
    {!hidden && filePreview && <Suspense fallback={null}>
      <AgentResourcePreview key={filePreview.outputId} file={filePreview.file} outputId={filePreview.outputId}
        projectId={project.id} assets={gallery.assets} theme={theme} actions={canAnnotate ? candidateNotes : undefined}
        notes={candidateNotes?.notes} close={() => setFilePreview(undefined)} />
    </Suspense>}
  </section>;
}
