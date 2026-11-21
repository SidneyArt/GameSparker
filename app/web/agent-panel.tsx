import { lazy, Suspense, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import type { Ref } from 'react';
import { acpRunners, iconTemplate, isAcpRunner, isBuiltinRunner, maxAgentAttachmentBytes, maxAgentReferences, maxConversationQuoteChars, maxConversationQuotes, projectRunsOnDesktop, projectUsesVersions, runnerNames, runnerPermissionModes } from '../shared/contracts.ts';
import type { AgentApproval, AgentPermissionMode, AgentProgress, AgentRun, BuiltinModelChoice, Capabilities, CodexPreferences, Conversation, ConversationQuote, ImageTask, MarkdownQuote, Project, ReasoningLevel, Reference, Runner, ToolEvent, Version, WorkspaceAction } from '../shared/contracts.ts';
import { imageMimes } from '../shared/media.ts';
import { AttachmentChip, encodeAttachment, isAttachmentImage } from './agent-attachment.tsx';
import type { DraftAttachment } from './agent-attachment.tsx';
import { api, describeError, json, operationId } from './api.ts';
import { AgentCopy } from './agent-copy.tsx';
import { AgentMessageRail } from './agent-message-rail.tsx';
import { AgentMetrics } from './agent-metrics.tsx';
import { notifyRun, stopBackgroundCheck, watchBackgroundRun } from './notifications.ts';
import { Brand } from './brand.tsx';
import { CandidatePreviewDialog } from './candidate-preview.tsx';
import type { CandidatePreview } from './candidate-preview.tsx';
import type { VisualNote } from '../shared/visual-annotations.ts';
import { annotationFile, annotationPrompt, useCandidateAnnotations } from './annotation-bindings.tsx';
import { BlenderInputPicker } from './blender-input-picker.tsx';
import type { Theme } from './desktop.ts';
import { ComposerMenu } from './composer-menu.tsx';
import { desktop } from './desktop.ts';
import { QuoteChip, QuoteSelection, SentConversationQuotes } from './conversation-quotes.tsx';
import type { DraftConversationQuote } from './conversation-quotes.tsx';
import { MediaThumbnail, mediaIcon } from './media-thumbnail.tsx';
import { Icon } from './workspace-chrome.tsx';
import { AgentProviderLogo } from './agent-provider-logo.tsx';
import './agent-panel.css';

const AgentMarkdown = lazy(() => import('./agent-markdown.tsx'));
const ModelCandidateDialog = lazy(() => import('./model-preview.tsx').then(module => ({ default: module.ModelCandidatePreviewDialog })));
type ModelPair = { glb: Reference; blend: Reference };

export interface ComposerReference extends Reference { name: string; version: Version; count: number }
export interface ComposerReferenceLimits { total: number; images: number; imagesOnly?: boolean }
export interface ComposerSuggestion { id: string; text?: string; templateMode?: ImageTask['mode'] }
export interface ComposerAttachments { add(files: File[], context?: string): boolean }

interface Props {
  project: Project;
  defaultRunner: Runner;
  capabilitiesRevision: number;
  references: ComposerReference[];
  markdownQuote?: MarkdownQuote;
  selected: ComposerReference | null;
  onReference(ref: ComposerReference): void;
  onRemove(versionId: string): void;
  onRemoveMarkdownQuote(quote: MarkdownQuote): void;
  onInspect(ref: Reference): void;
  onSaved(ref: Reference, gameFilename?: string): void;
  onPreviewGame(game: { filename: string; previewUrl: string }): void;
  onBrowserRun?(run: AgentRun, key: string): void;
  saveFile(mutate: () => Promise<Reference>): Promise<Reference>;
  saveModelPair(intent: import('../shared/contracts.ts').BlenderSaveIntent, mutate: () => Promise<ModelPair>): Promise<ModelPair>;
  theme: Theme;
  onWorkspaceAction(action: WorkspaceAction): void;
  syncAssets?(): Promise<unknown>;
  folder: string;
  suggestion?: ComposerSuggestion;
  attachmentRef?: Ref<ComposerAttachments>;
  onDropReferences(refs: Reference[], limits: ComposerReferenceLimits): void;
  history: boolean;
  setHistory(open: boolean): void;
  hidden: boolean;
  readOnly?: boolean;
  trial?: boolean;
  showCodexQuota?: boolean;
}

const active = (run: AgentRun) => ['queued', 'running'].includes(run.status);
type AgentSelection = Pick<Conversation, 'runner' | 'builtinModel' | 'builtinLevel' | 'codexModel' | 'codexPreferences' | 'acpModel' | 'acpEffort' | 'permissionMode'>;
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
const imageBackends = { codex: 'Codex Image', local: 'Stable Diffusion v1.5' };
const speedNames: Record<string, string> = { fast: '快速', priority: '快速', ultrafast: '极速' };
const permissions = {
  default: { label: '默认权限', icon: 'shield' },
  'auto-review': { label: '自动审核', icon: 'shieldCheck' },
  'full-access': { label: '完全访问', icon: 'shieldOff' },
} as const;
const reasoningNames: Readonly<Record<string, string>> = {
  off: 'Off', none: 'Off', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra High', max: 'Max', ultra: 'Ultra',
};
function englishLabel(name?: string | null, id?: string | null, fallback = 'Default model') {
  return [name, id].find(text => text && /^[\x20-\x7e]+$/.test(text)) ?? fallback;
}
function reasoningName(id: string, name?: string) {
  return Object.hasOwn(reasoningNames, id) ? reasoningNames[id] : englishLabel(name, id, 'Default');
}
const messageTime = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const quoteLines = (quote: MarkdownQuote) => quote.startLine === quote.endLine
  ? `第 ${quote.startLine} 行` : `第 ${quote.startLine} 至 ${quote.endLine} 行`;
const toolNames: Readonly<Record<string, string>> = {
  find_assets: '查找素材', get_asset_version: '读取素材详情', read_attachment: '读取原文件', list_comments: '读取批注',
  run_action: '处理素材', validate_candidate: '验证候选', generate_image: '生成图像', open_asset: '读取素材预览', save_asset_edit: '保存素材修改',
  create_html_game: '制作 HTML 游戏', read_previous_game: '读取上次游戏',
  browser_open: '打开网页', browser_open_game: '打开游戏试玩', browser_snapshot: '读取网页',
  browser_click: '点击网页', browser_type: '在网页输入', browser_press: '在网页按键', browser_screenshot: '截取网页',
};
function RunActivity({ run }: { run: AgentRun }) {
  const [clock, setClock] = useState(Date.now);
  const running = active(run);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  const ended = running ? clock : Date.parse(run.updatedAt || run.createdAt);
  const seconds = Math.max(0, Math.floor((ended - Date.parse(run.createdAt)) / 1000));
  const elapsed = (seconds >= 60 ? Math.floor(seconds / 60) + ' 分 ' : '') + seconds % 60 + ' 秒';
  const status = run.status === 'queued' ? '排队中' : run.status === 'running' ? run.approvals?.length ? '等待授权' : '正在处理'
    : run.status === 'cancelled' ? '已停止' : run.status === 'failed' ? '处理失败' : '本轮已完成';
  const tools = run.tools.filter(tool => tool.phase === 'started').length || run.tools.length;
  const label = <><span className="agent-activity-dot" data-running={running} /><strong>{status}</strong><small>{elapsed}</small></>;
  if (!tools) return <div className="agent-activity-line">{label}</div>;
  return <details className="agent-activity">
    <summary>{label}<span className="edge" /><small>工具活动 {tools}</small><Icon name="down" /></summary>
    <ul>{run.tools.map((event, index) => <li key={index}>
      <Icon name={event.phase === 'started' ? 'clock' : 'check'} />
      <span>{toolNames[event.name.replace(/^gamesparker_/, '')] ?? event.name}</span>
      <small>{event.phase === 'started' ? '开始' : '完成'}</small>
      {event.detail && <code>{event.detail}</code>}
    </li>)}</ul>
  </details>;
}

function RunApproval({ approval, path }: { approval: AgentApproval; path: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function respond(allow: boolean) {
    setBusy(true); setError('');
    try { await api(path, json('POST', { allow })); }
    catch (cause) { setError(describeError(cause)); setBusy(false); }
  }
  return <section className="agent-approval" aria-label={approval.title}>
    <strong><Icon name="shield" />{approval.title}</strong>
    {approval.cwd && <small title={approval.cwd}>{approval.cwd}</small>}
    {approval.detail && <pre tabIndex={0}><code>{approval.detail}</code></pre>}
    {error && <p className="error" role="alert">{error}</p>}
    <div className="row">
      <button type="button" disabled={busy} onClick={() => void respond(false)}>拒绝</button>
      <button type="button" className="primary" disabled={busy} onClick={() => void respond(true)}>允许</button>
    </div>
  </section>;
}

function updateSource(run: AgentRun, versioned: boolean) {
  const pinned = run.imageGeneration?.referenceVersionId;
  const ref = run.references.find(ref => !ref.candidateRunId && !ref.external && imageMimes.includes(ref.version.mime) && (!pinned || ref.versionId === pinned));
  const source = run.candidate?.source ?? (ref && { assetId: ref.assetId, versionId: ref.versionId, filename: ref.version.filename, mime: ref.version.mime });
  return versioned || source?.mime === 'image/png' ? source : undefined;
}

export function AgentPanel({ project, defaultRunner, capabilitiesRevision, references, markdownQuote, selected, onReference, onRemove, onRemoveMarkdownQuote, onInspect, onSaved, onPreviewGame, onBrowserRun, saveFile, onWorkspaceAction, syncAssets, folder, suggestion, attachmentRef, onDropReferences,
  history, setHistory, hidden, readOnly, trial, showCodexQuota, theme, saveModelPair }: Props) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [conversation, setConversation] = useState<Conversation>();
  const [runner, setRunner] = useState(defaultRunner);
  const [builtinModel, setBuiltinModel] = useState<string | null>(null);
  const [builtinLevel, setBuiltinLevel] = useState<ReasoningLevel | null>(null);
  const [codexModel, setCodexModel] = useState<string | null>(null);
  const [codexPreferences, setCodexPreferences] = useState<CodexPreferences | null>(null);
  const [acpModel, setAcpModel] = useState<string | null>(null);
  const [acpEffort, setAcpEffort] = useState<string | null>(null);
  const [permissionMode, setPermissionMode] = useState<AgentPermissionMode>('default');
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState<{ runId: string; prompt: string; requestId?: string; browserKey?: string; error?: string }>();
  const [attachments, setAttachments] = useState<DraftAttachment[]>([]);
  const [quotes, setQuotes] = useState<DraftConversationQuote[]>([]);
  const [imageTask, setImageTask] = useState<ImageTask | null>(null);
  const [caps, setCaps] = useState<Capabilities>();
  const [capabilitiesError, setCapabilitiesError] = useState('');
  const [capabilitiesAttempt, setCapabilitiesAttempt] = useState(0);
  const [runs, setRuns] = useState<AgentRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [archiving, setArchiving] = useState<string>();
  const [error, setError] = useState('');
  const [historyQuery, setHistoryQuery] = useState('');
  const [jumpVisible, setJumpVisible] = useState(false);
  const [imagePreview, setImagePreview] = useState<CandidatePreview>();
  const [modelRunId,setModelRunId] = useState<string>();
  const [pickingModel,setPickingModel] = useState(false);
  const [saveModelName,setSaveModelName] = useState<{ id: string; name: string }>();
  const [candidateDraft, setCandidateDraft] = useState<CandidatePreview>();
  const messages = useRef<HTMLDivElement>(null);
  const messageRows = useRef<HTMLDivElement>(null);
  const lastScrollTop = useRef(0);
  const atLatest = useRef(true);
  const runJump = useRef<AbortController | undefined>(undefined);
  const runHighlight = useRef<Animation | undefined>(undefined);
  const archiveSummary = useRef<HTMLElement>(null);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const attachmentPicker = useRef<HTMLInputElement>(null);
  const conversationRevision = useRef(0);
  const workspaceAction = useRef(onWorkspaceAction);
  const applied = useRef<{ runId: string; count: number } | undefined>(undefined);
  workspaceAction.current = onWorkspaceAction;
  const endpoint = `/projects/${project.id}`;
  const modelRun = runs.find(item => item.id === modelRunId);
  const model = modelRun?.blenderModel;
  const noteTarget = imagePreview ? { id: imagePreview.runId, kind: 'image' } : modelRun ? { id: modelRun.id, kind: 'model' } : undefined;
  const candidateNotes = useCandidateAnnotations(noteTarget && `${endpoint}/runs/${noteTarget.id}/${noteTarget.kind}/visual-notes`,
    note => attachNote(note),setError);

  async function attachNote(note: VisualNote) {
    const file = await annotationFile(note);
    const target = noteTarget && (noteTarget.kind === 'model' ? 'Blender 模型候选 ' : '图片候选 ') + noteTarget.id;
    if (!addWithContext([file],annotationPrompt(note,target))) throw new Error('当前会话无法添加批注，请检查附件数量及大小。');
    setImagePreview(undefined); setModelRunId(undefined);
    requestAnimationFrame(() => composerInput.current?.focus());
  }
  const versioned = projectUsesVersions(project);
  const onDesktop = !trial && projectRunsOnDesktop(project);
  const sshHost = !trial && project.location?.host.kind === 'ssh' ? project.location.host.destination : undefined;
  const executionHost = onDesktop ? '本机' : sshHost;
  const runtimePrefix = onDesktop ? '/hosts/local' : sshHost ? endpoint : '';
  const localAgent = onDesktop ? desktop?.agent : undefined;
  const activeId = runs.find(active)?.id;
  const chatVisible = useRef(false);
  chatVisible.current = !hidden && !history;
  const latestRun = runs.at(-1);
  const templateOpen = imageTask !== null;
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
  const disabled = loading || busy || !writable || Boolean(conversation?.archived);
  const canAttach = !disabled && !history && imageTask?.mode !== 'generate';
  const selectionDisabled = disabled || Boolean(activeId);
  const codexModels = caps?.codex.models ?? [];
  const codexChoice = codexModels.find(model => model.id === (codexModel ?? caps?.codex.model));
  const codexEfforts = codexChoice?.efforts ?? [];
  const codexTiers = (codexChoice?.serviceTiers ?? []).filter(tier => tier.id !== 'default');
  const effort = codexPreferences?.effort ?? '';
  const speed = codexPreferences?.serviceTier ?? '';
  const external = isAcpRunner(runner) ? caps?.acp?.[runner] : undefined;
  const permissionOptions = caps?.agentPermissions ? runnerPermissionModes(runner) : [];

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
    if (!box || !rows) return;
    if (atLatest.current) jumpToLatest();
    else box.scrollTop = lastScrollTop.current;
    const resize = new ResizeObserver(() => { if (atLatest.current) jumpToLatest(); });
    resize.observe(box); resize.observe(rows);
    return () => { resize.disconnect(); cancelRunJump(); runHighlight.current?.cancel(); };
  }, [history]);

  function openTemplate(mode: ImageTask['mode']) {
    setImageTask(current => ({
      template: iconTemplate.id, mode,
      backend: current?.backend ?? (trial || runner !== 'codex' && selectedBuiltinId === 'pi-local' || (caps?.localImage.available && !caps.codexImage.available) ? 'local' : 'codex'),
    }));
    setHistory(false);
  }
  useEffect(() => {
    if (!suggestion) return;
    if (suggestion.text !== undefined) setDraft(suggestion.text);
    if (suggestion.templateMode) openTemplate(suggestion.templateMode);
    else { setImageTask(null); setHistory(false); }
  }, [suggestion]);

  useEffect(() => {
    if (readOnly || project.role !== 'owner') return;
    const controller = new AbortController();
    if (executionHost) { setCaps(undefined); setCapabilitiesError(''); }
    void api<Capabilities>(runtimePrefix + '/capabilities', { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setCaps(result);
    }).catch(cause => {
      if (controller.signal.aborted) return;
      if (executionHost) setCapabilitiesError(describeError(cause));
      else setError(describeError(cause));
    });
    return () => controller.abort();
  }, [executionHost, runtimePrefix, project.role, readOnly, capabilitiesRevision, capabilitiesAttempt]);
  useEffect(() => {
    if (templateOpen && !disabled) composerInput.current?.focus();
  }, [templateOpen, disabled]);

  async function loadConversations() {
    const revision = ++conversationRevision.current;
    const list = await api<Conversation[]>(endpoint + '/conversations');
    if (revision === conversationRevision.current) setConversations(list);
  }
  useEffect(() => {
    let live = true;
    void api<Conversation[]>(endpoint + '/conversations').then(list => {
      if (!live) return;
      setConversations(list);
      const first = list.find(item => !item.archived);
      if (first) {
        setConversation(first); applyAgent(first); setDraft(first.draft);
      }
    }).catch(cause => { if (live) setError(describeError(cause)); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [endpoint]);

  useEffect(() => {
    if (!conversation) { setRuns([]); return; }
    const controller = new AbortController();
    const id = conversation.id;
    void api<AgentRun[]>(`${endpoint}/conversations/${id}/runs`, { signal: controller.signal }).then(rows => {
      if (controller.signal.aborted) return;
      setRuns(current => [...rows, ...current.filter(run => run.conversationId === id && !rows.some(item => item.id === run.id))]);
    })
      .catch(cause => { if (!controller.signal.aborted) setError(describeError(cause)); });
    return () => controller.abort();
  }, [endpoint, conversation?.id]);

  useEffect(() => {
    if (!activeId) return;
    const runId = activeId;
    stopBackgroundCheck(runId);
    let finished = false;
    const source = new EventSource(`/api${endpoint}/runs/${runId}/events`);
    function applyTools(tools: ToolEvent[], offset = 0) {
      const seen = applied.current;
      const count = seen?.runId === runId ? seen.count : 0;
      applied.current = { runId, count: Math.max(count, offset + tools.length) };
      for (const item of tools.slice(Math.max(0, count - offset))) if (item.action) workspaceAction.current(item.action);
    }
    source.onmessage = event => {
      const next = JSON.parse(event.data) as AgentRun;
      setRuns(rows => rows.map(item => item.id === next.id && (active(item) || !active(next)) ? next : item));
      applyTools(next.tools);
      if (!active(next)) {
        finished = true; source.close();
        void notifyRun(next, project.name, chatVisible.current && !document.querySelector('dialog[open]')).catch(() => {});
      }
    };
    source.addEventListener('progress', event => {
      const { delta, tools, answerOffset, toolOffset } = JSON.parse((event as MessageEvent<string>).data) as AgentProgress;
      setRuns(rows => rows.map(item => item.id !== runId || !active(item) ? item : {
        ...item, status: 'running',
        answer: delta ? item.answer.slice(0, answerOffset) + delta : item.answer,
        tools: tools.length ? [...item.tools.slice(0, toolOffset), ...tools] : item.tools,
      }));
      if (tools.length) applyTools(tools, toolOffset);
    });
    return () => {
      source.close();
      if (!finished) watchBackgroundRun(project.id, project.name, runId);
    };
  }, [activeId, endpoint]);

  useEffect(() => {
    if (!writable || !conversation || conversation.archived || draft === conversation.draft) return;
    const timer = setTimeout(() => {
      void api(`${endpoint}/conversations/${conversation.id}`, json('PATCH', { draft })).catch(cause => setError(describeError(cause)));
    }, 350);
    return () => clearTimeout(timer);
  }, [conversation, draft, endpoint, writable]);

  function applyAgent(item: AgentSelection) {
    setRunner(item.runner);
    setBuiltinModel(item.builtinModel ?? null);
    setBuiltinLevel(item.builtinLevel ?? null);
    setCodexModel(item.codexModel ?? null);
    setCodexPreferences(item.codexPreferences ?? null);
    setAcpModel(item.acpModel ?? null);
    setAcpEffort(item.acpEffort ?? null);
    setPermissionMode(item.permissionMode ?? 'default');
  }
  function select(item: Conversation, keepDraft = false) {
    if (conversation?.id !== item.id) {
      cancelRunJump(); runHighlight.current?.cancel();
      atLatest.current = true; setJumpVisible(false);
      applyAgent(item);
      setRuns([]);
      setEditing(undefined);
      if (!keepDraft) { setDraft(item.draft); setImageTask(null); setCandidateDraft(undefined); setAttachments([]); setQuotes([]); }
    }
    setConversation(item); setHistory(false);
  }
  async function toggleArchive(item: Conversation, button: HTMLButtonElement) {
    if (archiving || busy || !writable) return;
    setArchiving(item.id); setError('');
    try {
      const updated = await api<Conversation>(`${endpoint}/conversations/${item.id}`, json('PATCH', { archived: !item.archived }));
      conversationRevision.current++;
      if (document.activeElement === button) archiveSummary.current?.focus({ preventScroll: true });
      setConversations(rows => rows.map(row => row.id === updated.id ? updated : row));
      setConversation(current => current?.id === updated.id ? { ...current, archived: updated.archived, updatedAt: updated.updatedAt } : current);
    } catch (cause) { setError(describeError(cause)); }
    finally { setArchiving(undefined); }
  }
  async function create(keepDraft = false) {
    const item = await api<Conversation>(endpoint + '/conversations', json('POST',
      { runner, codexModel, codexPreferences, builtinModel: selectedBuiltinId ?? null, builtinLevel, acpModel, acpEffort,
        permissionMode: caps?.agentPermissions ? permissionMode : undefined }));
    setConversations(rows => [item, ...rows]); select(item, keepDraft); return item;
  }
  async function createNew() {
    if (loading || busy || !writable) return;
    setBusy(true); setError('');
    try { await create(); }
    catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }
  async function fork(run: AgentRun) {
    if (!conversation || !writable || busy) return;
    setBusy(true); setError('');
    try {
      const item = await api<Conversation>(`${endpoint}/conversations/${conversation.id}/fork`, json('POST', { id: operationId(), runId: run.id }));
      conversationRevision.current++;
      setConversations(rows => [item, ...rows.filter(row => row.id !== item.id)]);
      select(item);
      requestAnimationFrame(() => composerInput.current?.focus({ preventScroll: true }));
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }
  async function switchRunner(next: Runner, selected: Partial<AgentSelection> = {}) {
    const agent: AgentSelection = { runner: next, codexModel, codexPreferences, builtinModel: selectedBuiltinId ?? null, builtinLevel,
      acpModel: next === runner ? acpModel : null, acpEffort: next === runner ? acpEffort : null,
      permissionMode: caps?.agentPermissions ? (next === runner ? permissionMode : 'default') : undefined, ...selected };
    if (!conversation) { applyAgent(agent); return; }
    setBusy(true); setError('');
    try {
      const updated = await api<Conversation>(`${endpoint}/conversations/${conversation.id}`, json('PATCH', agent));
      setConversation(updated);
      setConversations(items => items.map(item => item.id === updated.id ? updated : item));
      applyAgent(updated);
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }
  async function send() {
    const prompt = draft.trim();
    if (!prompt || editing || disabled || activeId || missingReference || tooManyReferences || sendRuntimeBlocked
      || (imageTask && imageCapability?.available === false)) return;
    setBusy(true); setError('');
    const id = operationId();
    let desktopKey: string | undefined;
    try {
      await syncAssets?.();
      desktopKey = await localAgent?.prepare(project.id, id, { runner, permissionMode: imageTask ? 'default' : permissionMode, image: imageTask?.backend });
      const files = await Promise.all(outgoingAttachments.map(encodeAttachment));
      const current = conversation ?? await create(true);
      const markdownSelection = markdownQuote && {
        assetId: markdownQuote.assetId, versionId: markdownQuote.versionId, text: markdownQuote.text,
        startLine: markdownQuote.startLine, endLine: markdownQuote.endLine, truncated: markdownQuote.truncated,
      };
      const browserKey = onBrowserRun && !imageTask ? operationId() : undefined;
      const run = await api<AgentRun>(`${endpoint}/conversations/${current.id}/runs`, json('POST', {
        id, prompt, imageTask: imageTask ?? undefined, browserKey, desktopKey,
        references: outgoingRefs.map(({ assetId, versionId }) => ({ assetId, versionId })),
        attachments: files.length ? files : undefined,
        candidateReference: outgoingCandidate && { runId: outgoingCandidate.runId, annotations: outgoingCandidate.annotations },
        conversationQuotes: quotes.length ? quotes.map(({ id: _id, ...quote }) => quote) : undefined,
        markdownSelection,
      }));
      if (browserKey) onBrowserRun?.(run, browserKey);
      setDraft('');
      setImageTask(null);
      setQuotes([]);
      if (files.length) {
        const sent = new Set(files.map(file => file.id));
        setAttachments(previous => previous.filter(file => !sent.has(file.id)));
      }
      if (outgoingCandidate) setCandidateDraft(current => current === outgoingCandidate ? undefined : current);
      if (markdownQuote) onRemoveMarkdownQuote(markdownQuote);
      cancelRunJump();
      atLatest.current = true; setJumpVisible(false);
      setRuns(previous => previous.some(item => item.id === run.id) ? previous : [...previous, run]);
      void loadConversations().catch(() => {});
    } catch (cause) {
      if (desktopKey) void localAgent?.release(id).catch(() => {});
      setDraft(prompt); setImageTask(imageTask); setError(describeError(cause));
    }
    finally { setBusy(false); }
  }

  function addQuote(quote: ConversationQuote) {
    if (disabled || !conversation) return false;
    if (!quotes.some(item => item.runId === quote.runId && item.role === quote.role && item.text === quote.text)) {
      if (quotes.length >= maxConversationQuotes) { setError(`每轮最多添加 ${maxConversationQuotes} 条会话引用。`); return false; }
      if (quotes.reduce((total, item) => total + item.text.length, quote.text.length) > maxConversationQuoteChars) {
        setError(`会话引用合计最多 ${maxConversationQuoteChars} 个字符。`); return false;
      }
      setQuotes(current => [...current, { ...quote, id: operationId() }]);
    }
    setError('');
    requestAnimationFrame(() => composerInput.current?.focus({ preventScroll: true }));
    return true;
  }

  function addWithContext(files: File[], context?: string) {
    if (!canAttach) return false;
    const images = context && imageLimit === 0 ? files.filter(file => !isAttachmentImage(file)) : files;
    if (context && draft.length + 1 + context.length > 8000) {
      return addAttachments([...images, new File([context], '画面批注.txt', { type: 'text/plain' })], true);
    }
    if (images.length && !addAttachments(images,true)) return false;
    if (context) setDraft(current => [current,context].filter(Boolean).join('\n'));
    return Boolean(context || images.length);
  }
  useImperativeHandle(attachmentRef, () => ({ add: addWithContext }));

  function addAttachments(files: File[], allOrNothing = false) {
    if (!canAttach) return false;
    const added: DraftAttachment[] = [];
    const failures: string[] = [];
    let bytes = attachments.reduce((total, item) => total + item.file.size, 0);
    let images = imageCount;
    for (const file of files) {
      if (!file.size) { failures.push(file.name + ' 是空文件或目录。'); continue; }
      if (referenceCount + added.length >= referenceLimit) { failures.push(`当前每轮最多添加 ${referenceLimit} 个引用或附件。`); break; }
      const image = isAttachmentImage(file);
      if (imageTask && !image) { failures.push('参考图编辑支持 PNG、JPEG 和 WebP 图片。'); continue; }
      if (image && images >= imageLimit) { failures.push(`当前每轮最多引用 ${imageLimit} 张图片。`); continue; }
      if (bytes + file.size > maxAgentAttachmentBytes) { failures.push('外部附件合计上限为 8 MiB。'); continue; }
      bytes += file.size;
      if (image) images++;
      added.push({ id: operationId(), file });
    }
    setError([...new Set(failures)].join(' '));
    if (allOrNothing && added.length !== files.length) return false;
    if (added.length) {
      setAttachments(previous => [...previous, ...added]);
      composerInput.current?.focus({ preventScroll: true });
    }
    return added.length > 0;
  }

  async function save(run: AgentRun, replace: boolean) {
    const source = updateSource(run, versioned);
    const base = replace && source ? { assetId: source.assetId, versionId: source.versionId } : undefined;
    setBusy(true); setError('');
    try {
      const ref = await saveFile(() => api<Reference>(`${endpoint}/runs/${run.id}/save`, json('POST', { folder, filename: replace && source ? source.filename.replace(/\.[^.]+$/, '') + '.png' : `candidate_${run.id.slice(0, 8)}.png`, base })));
      setRuns(rows => rows.map(item => item.id === run.id && item.candidate ? { ...item, candidate: { ...item.candidate, saved: ref } } : item));
      onSaved(ref);
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }

  async function saveGame(run: AgentRun, base?: Reference) {
    const game = run.htmlGame;
    if (!game) return;
    setBusy(true); setError('');
    try {
      const ref = await saveFile(() => api<Reference>(`${endpoint}/runs/${run.id}/html-game/save`, json('POST', { folder, base })));
      setRuns(rows => rows.map(item => item.id === run.id ? { ...item, htmlGame: { ...game, saved: ref } } : item));
      onSaved(ref, game.filename);
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }

  function showImage(preview: CandidatePreview) {
    setImagePreview(candidateDraft?.runId === preview.runId ? candidateDraft : preview);
  }
  async function saveBlender(run: AgentRun, basename: string) {
    if (busy || !run.blenderModel || !basename.trim()) return;
    setBusy(true); setError('');
    try {
      const saved = await saveModelPair({ runId: run.id, folder, basename: basename.trim(), sha256: run.blenderModel.sha256,
        blendSha256: run.blenderModel.blendSha256 }, () => api<ModelPair>(`${endpoint}/runs/${run.id}/blender-model/save`,
        json('POST',{ folder,basename: basename.trim() })));
      setRuns(rows => rows.map(item => item.id === run.id && item.blenderModel ? { ...item,blenderModel: { ...item.blenderModel,saved } } : item));
      setSaveModelName(undefined); onSaved(saved.glb);
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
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
    if (!editing || !conversation || disabled || activeId || editRuntimeBlocked
      || latestRun?.id !== editing.runId || latestRun.conversationId !== conversation.id) return;
    const prompt = editing.prompt.trim();
    if (!prompt) return;
    const { runId } = editing;
    const id = editing.requestId ?? operationId();
    const browserKey = onBrowserRun && !latestRun.imageTask ? editing.browserKey ?? operationId() : undefined;
    setEditing({ ...editing, requestId: id, browserKey, error: undefined });
    setBusy(true); setError('');
    let desktopKey: string | undefined;
    try {
      await syncAssets?.();
      desktopKey = await localAgent?.prepare(project.id, id, { runner: latestRun.runner, image: latestRun.imageTask?.backend,
        permissionMode: latestRun.imageTask || latestRun.runner !== runner ? 'default' : permissionMode });
      const next = await api<AgentRun>(`${endpoint}/conversations/${conversation.id}/runs/${runId}/edit`, json('POST', { id, prompt, browserKey, desktopKey }));
      if (browserKey) onBrowserRun?.(next, browserKey);
      cancelRunJump();
      atLatest.current = true; setJumpVisible(false);
      setRuns(rows => rows.map(run => run.id === runId ? next : run));
      setEditing(undefined);
      void loadConversations().catch(() => {});
    } catch (cause) {
      if (desktopKey) void localAgent?.release(id).catch(() => {});
      setEditing(current => current?.runId === runId ? { ...current, error: describeError(cause) } : current);
    } finally { setBusy(false); }
  }

  function conversationRow(item: Conversation) {
    const action = item.archived ? '恢复会话' : '归档会话';
    return <div key={item.id} className="conversation-row" data-active={conversation?.id === item.id}>
      <button type="button" className="conversation-select" aria-current={conversation?.id === item.id || undefined}
        title={item.title} onClick={() => select(item)}>
        <span className="truncate">{item.title}</span><small>{new Date(item.updatedAt).toLocaleDateString('zh-CN')}</small>
      </button>
      {writable && <button type="button" className="plain-icon archive-session" aria-label={action + '：' + item.title}
        title={action} aria-disabled={Boolean(archiving) || busy} aria-busy={archiving === item.id} onClick={event => void toggleArchive(item, event.currentTarget)}>
        <Icon name={item.archived ? 'restoreArchive' : 'archive'} />
      </button>}
    </div>;
  }
  const filteredSessions = conversations.filter(item => item.title.toLocaleLowerCase().includes(historyQuery.trim().toLocaleLowerCase()));
  const currentTitle = conversations.find(item => item.id === conversation?.id)?.title ?? conversation?.title ?? '新会话';
  const currentSessions = filteredSessions.filter(item => !item.archived);
  const archivedSessions = filteredSessions.filter(item => item.archived);

  return <aside id="agent-panel" className="assistant-panel" aria-label="Agent 对话" inert={hidden}
    onPaste={event => {
      const files = [...event.clipboardData.files];
      if (!files.length) return;
      event.preventDefault();
      addAttachments(files);
    }}
    onDragOver={event => {
    if (event.dataTransfer.types.includes('Files') || event.dataTransfer.types.includes('application/x-gamesparker-ref')) {
      event.preventDefault();
      event.dataTransfer.dropEffect = canAttach ? 'copy' : 'none';
    }
  }} onDrop={event => {
    const data = event.dataTransfer.getData('application/x-gamesparker-ref');
    const files = [...event.dataTransfer.files];
    if (files.length) {
      event.preventDefault();
      addAttachments(files);
    } else if (canAttach && data) {
      event.preventDefault();
      try {
        const parsed: unknown = JSON.parse(data);
        const refs: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
        if (!refs.length || !refs.every((ref): ref is Reference => typeof ref === 'object' && ref !== null
          && 'assetId' in ref && typeof ref.assetId === 'string' && 'versionId' in ref && typeof ref.versionId === 'string')) {
          throw new Error('Invalid asset reference');
        }
        const total = referenceLimit - outgoingAttachments.length - candidateCount;
        const images = imageLimit - attachedImageCount - candidateCount;
        if (total > 0) onDropReferences(refs, { total, images, imagesOnly: referencesForEditing });
        else setError('当前轮的引用已满。');
      }
      catch { setError('无法读取这次拖入的素材引用。'); }
    }
  }}>
    <div className="agent-panel-body">
    <header className="agent-session-heading">
      <Icon name={history ? 'history' : 'chat'} />
      <strong title={history ? undefined : currentTitle}>{history ? '会话历史' : currentTitle}</strong>
      <div className="agent-session-actions">
        <button className="plain-icon" aria-label={history ? '返回会话' : '会话历史'} title={history ? '返回会话' : '会话历史'}
          aria-expanded={history} onClick={() => setHistory(!history)}><Icon name={history ? 'arrow' : 'history'} className={history ? 'back-arrow' : ''} /></button>
        <button className="plain-icon" aria-label="新建会话" title="新建会话" disabled={!writable || loading || busy}
          onClick={() => void createNew()}><Icon name="plus" /></button>
      </div>
    </header>
    {executionHost && <div className="agent-execution-host" title={executionHost}>
      <Icon name={onDesktop ? 'monitor' : 'hosts'} /><span className="truncate">执行主机 · {executionHost}</span>
    </div>}
    {history ? <div className="conversation-list" aria-label="会话记录">
      <label className="agent-history-search"><Icon name="search" />
        <input type="search" aria-label="搜索会话" placeholder="搜索会话" value={historyQuery} onChange={event => setHistoryQuery(event.target.value)} />
      </label>
      {!currentSessions.length && <p className="muted">{historyQuery ? '没有匹配的会话。' : '暂无会话记录。'}</p>}
      {currentSessions.map(conversationRow)}
      <details className="conversation-archives">
        <summary ref={archiveSummary}><Icon name="archive" /><span>已归档</span><Icon name="down" className="chevron edge" /></summary>
        <div className="conversation-archived-rows">
          {archivedSessions.length ? archivedSessions.map(conversationRow) : <p className="muted">暂无归档会话。</p>}
        </div>
      </details>
      {error && <p role="alert" className="error">{error}</p>}
    </div> : <div className="agent-conversation" data-message-rail={runs.length > 0 || undefined}>
      <div className="agent-welcome" aria-hidden="true" data-empty={!loading && runs.length === 0}><Brand name /></div>
      <div className="messages" ref={messages} aria-label="会话消息" onScroll={event => updateScrollPosition(event.currentTarget)}>
      <div ref={messageRows}>
      {loading && <small className="agent-loading" role="status">正在读取会话…</small>}
      {runs.map(run => <article className="run" key={run.id} data-agent-run={run.id}>
        <div className="agent-user-turn">
        <div className="user-message" data-editing={editing?.runId === run.id || undefined}>
          {editing?.runId === run.id ? <form className="agent-message-editor" onSubmit={event => { event.preventDefault(); void resendEdit(); }}>
            <textarea aria-label="编辑消息" autoFocus maxLength={8000} value={editing.prompt} disabled={disabled}
              onChange={event => setEditing({ runId: run.id, prompt: event.currentTarget.value })}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === 'Escape') { event.preventDefault(); cancelEdit(); }
                if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void resendEdit(); }
              }} />
            {(editing.error || editRuntimeBlocked) && <p className="error" role="alert">
              {editing.error || capabilitiesError || editingRuntime?.detail || '正在检测该主机的 Agent…'}
            </p>}
            <div className="row agent-edit-actions">
              <button type="button" disabled={busy} onClick={cancelEdit}>取消</button>
              <button type="submit" className="primary" disabled={disabled || editRuntimeBlocked || !editing.prompt.trim()}>重新发送</button>
            </div>
          </form> : <p data-quote-role="user">{run.prompt}</p>}
          {run.references.some(ref => !ref.candidateRunId) && <div className="agent-sent-assets">{run.references.filter(ref => !ref.candidateRunId).map(ref =>
            ref.external ? <a className="button attachment-download" key={ref.versionId} href={ref.version.fileUrl} download={ref.name}
              title={'下载附件 ' + ref.name}>
              {imageMimes.includes(ref.version.mime) ? <img src={ref.version.fileUrl} alt="" loading="lazy" /> : <Icon name="document" />}
              <span className="truncate">{ref.name}</span>
            </a> : <button className="plain" key={ref.versionId} title={ref.name} onClick={() => onInspect(ref)}>
              <Icon name={mediaIcon(ref.version.mime)} /><span className="truncate">{ref.name}</span>{versioned && <small>V{ref.version.ordinal}</small>}
            </button>)}</div>}
          {run.markdownQuote && <details className="sent-markdown-quote">
            <summary><Icon name="document" />{run.markdownQuote.filename}{versioned && ` V${run.markdownQuote.ordinal}`} · {quoteLines(run.markdownQuote)}</summary>
            <p>{run.markdownQuote.text}{run.markdownQuote.truncated && '…'}</p>
          </details>}
          {Boolean(run.conversationQuotes?.length) && <SentConversationQuotes quotes={run.conversationQuotes!} />}
          {run.references.map(ref => ref.candidateRunId && <button key={ref.versionId} className="candidate-sent-reference"
            aria-haspopup="dialog" onClick={() => showImage({ runId: ref.candidateRunId!, image: ref.version,
              annotations: ref.comments.flatMap(({ text, region }) => region ? [{ text, region }] : []) })}>
            <Icon name="image" />候选图 · {ref.comments.length} 条临时批注
          </button>)}
        </div>
        <div className="agent-message-actions">
          <AgentCopy text={run.prompt} label="复制" />
          {run === latestRun && run.conversationId === conversation?.id && writable && !conversation.archived && !editing &&
            <button ref={editButton} type="button" className="plain-icon" aria-label="编辑" title="编辑" disabled={disabled || Boolean(activeId)}
              onClick={() => editPrompt(run)}><Icon name="edit" /></button>}
        </div>
        </div>
        <div className="assistant-message"><header>{run.imageTask ? <Icon name="spark" /> : <AgentProviderLogo runner={run.runner} />}
          <strong>{run.imageTask ? imageBackends[run.imageTask.backend] : runnerNames[run.runner]}</strong>
          {run.model && <small>{englishLabel(run.model, null, 'Model')}</small>}</header>
          <RunActivity run={run} />
          {active(run) && writable && run.approvals?.map(approval => <RunApproval key={approval.id} approval={approval}
            path={endpoint + '/runs/' + run.id + '/approvals/' + approval.id} />)}
          {run.answer && <div className="agent-answer" data-quote-role="assistant">
            <Suspense fallback={null}><AgentMarkdown answer={run.answer} /></Suspense>
          </div>}
          {run.error && <p className="error" role="alert">{run.error}</p>}
          {run.imageGeneration && !run.candidate && <a className="original-image" href={run.imageGeneration.original.fileUrl} target="_blank" rel="noreferrer">
            查看模型原图
          </a>}
          {Boolean(run.imageGeneration?.previous?.length) && <details className="disclosure"><summary>重试原图</summary>
            <ul className="tool-log">{run.imageGeneration?.previous?.map(item => <li key={item.attempt}>
              <a href={item.original.fileUrl} target="_blank" rel="noreferrer">第 {item.attempt} 次原图</a><small>{item.error}</small>
            </li>)}</ul>
          </details>}
          {run.htmlGame && <section className="agent-game-card" aria-label="HTML 游戏">
            <strong><Icon name="code" />{run.htmlGame.filename}</strong>
            <div className="row">
              <button className="primary" onClick={() => onPreviewGame({ filename: run.htmlGame!.filename, previewUrl: `/api${endpoint}/runs/${run.id}/html-game?revision=${run.htmlGame!.sha256}` })}><Icon name="play" />试玩</button>
              {run.htmlGame.saved ? <button onClick={() => onPreviewGame({ filename: run.htmlGame!.filename, previewUrl: `/api${endpoint}/assets/${run.htmlGame!.saved!.assetId}/versions/${run.htmlGame!.saved!.versionId}/html-preview` })}>查看已保存文件</button>
                : writable && <><button disabled={busy} onClick={() => void saveGame(run)}>保存到资源库</button>
                {run.htmlGame.basedOn && <button disabled={busy} onClick={() => void saveGame(run, run.htmlGame?.basedOn)}>更新上次保存的游戏</button>}
                {run.references.filter(ref => !ref.external && ref.version.mime === 'text/html' && ref.versionId !== run.htmlGame?.basedOn?.versionId).map(ref =>
                  <button key={ref.versionId} disabled={busy} onClick={() => void saveGame(run, { assetId: ref.assetId, versionId: ref.versionId })}>更新 {ref.version.filename}</button>)}</>}
            </div>
          </section>}
          {run.blenderModel && <section className="agent-game-card" aria-label="Blender 模型候选">
            <strong><Icon name="box" />{run.blenderModel.filename}</strong>
            <div className="row"><button type="button" onClick={() => setModelRunId(run.id)}>预览与批注</button>
              {run.blenderModel.saved ? <button type="button" onClick={() => onInspect(run.blenderModel!.saved!.glb)}>查看已保存模型</button>
                : writable && <button type="button" onClick={() => setSaveModelName({ id: run.id,name: run.blenderModel!.filename.replace(/\.glb$/i,'') })}>保存到工程</button>}</div>
            {saveModelName?.id === run.id && <form onSubmit={event => { event.preventDefault(); void saveBlender(run,saveModelName.name); }}>
              <label className="field">模型文件名<input autoFocus value={saveModelName.name} maxLength={96}
                onChange={event => setSaveModelName({ id: run.id,name: event.target.value })} /></label>
              <small>{[folder,saveModelName.name].filter(Boolean).join('/')}（.blend / .glb）</small>
              <div className="row"><button disabled={busy || !saveModelName.name.trim()}>保存两个文件</button>
              <button type="button" disabled={busy} onClick={() => setSaveModelName(undefined)}>取消</button></div></form>}
          </section>}
          {run.candidate && <div className="candidate">
            <div className="agent-candidate-heading"><strong>候选图</strong>
              {run.imageGeneration && <a className="edge" href={run.imageGeneration.original.fileUrl} target="_blank" rel="noreferrer">模型原图</a>}
            </div>
            <button type="button" className="candidate-preview" aria-label="预览候选图片" aria-haspopup="dialog"
              onClick={() => run.candidate && showImage({ runId: run.id, image: run.candidate, annotations: [] })}>
              <img className="checker" src={run.candidate.fileUrl} alt="" />
            </button>
            <div className="agent-candidate-info"><span>{run.candidate.width} × {run.candidate.height} · PNG</span>
            <small>{run.imageGeneration && !run.imageTask
              ? (run.candidate.transparentPixels ? 'PNG 文件已检查 · 存在透明像素' : 'PNG 文件已检查 · 全图不透明')
              : run.candidate.checks.join(' · ')}</small></div>
            {run.candidate.saved ? <button className="agent-candidate-open" onClick={() => onInspect(run.candidate!.saved!)}>{versioned ? '查看已保存草稿' : '查看已保存文件'}</button> : writable && <div className="row agent-candidate-actions">
              <button className="primary" disabled={busy} onClick={() => void save(run, false)}>{versioned ? '保存草稿' : '保存为新文件'}</button>
              {updateSource(run, versioned) && <button disabled={busy} onClick={() => void save(run, true)}>{versioned ? '保存为更新草稿' : '更新原文件'}</button>}
            </div>}
          </div>}
          {!active(run) && (run.answer || run.candidate) && <div className="agent-message-actions">
            {run.answer && <AgentCopy text={run.answer} label="复制" />}
            {writable && <button type="button" className="plain-icon" aria-label="在新聊天中创建分支" title="在新聊天中创建分支"
              disabled={busy} onClick={() => void fork(run)}><Icon name="branch" /></button>}
            <time className="agent-message-time" dateTime={run.updatedAt} title={new Date(run.updatedAt).toLocaleString('zh-CN')}>
              {messageTime.format(new Date(run.updatedAt))}
            </time>
          </div>}
        </div>
      </article>)}
      </div>
      </div>
      {runs.length > 0 && <AgentMessageRail key={conversation?.id} runs={runs} scroll={messages} jump={jumpToRun} />}
      <QuoteSelection scroll={messages} enabled={!disabled && !hidden && Boolean(conversation)} onAdd={addQuote} />
      {jumpVisible && <button className="agent-jump-latest outline-control" onClick={jumpToLatest}><Icon name="down" />跳到最新</button>}
    </div>}
    {!history && !readOnly && (!trial || writable) && <div className="composer">
      {!runs.length && !imageTask && project.role === 'owner' && <>
        <div className="composer-intro"><span className="intro-symbol"><Icon name="spark" /></span><div>
          <strong>{referenceCount ? '想怎么处理这些素材？' : '开始对话'}</strong>
          <p>{referenceCount ? '写下你的需求，或试试快捷建议。' : '拖入素材，或粘贴图片和文件。'}</p>
        </div></div>
        <div className="composer-quick-actions" aria-label="快捷建议">
          <button disabled={disabled} onClick={() => {
            setDraft('帮我做一个可以直接试玩的 HTML 小游戏，玩法是'); composerInput.current?.focus();
          }}><Icon name="code" />制作 HTML 游戏</button>
          <button disabled={disabled} onClick={() => openTemplate(hasOneImage ? 'edit' : 'generate')}><Icon name="image" />从模板创作</button>
          <button disabled={disabled || !references.length} onClick={() => {
            setDraft('整理引用素材的标签和描述，先给出建议。'); composerInput.current?.focus();
          }}><Icon name="tag" />整理资源标签</button>
        </div>
      </>}
      {error && <p role="alert" className="error">{error}</p>}
      {sendRuntimeBlocked && writable && <div className="agent-execution-status">
        {capabilitiesError || selectedRuntime ? <>
          <small role="alert" className="error">{capabilitiesError || selectedRuntime?.detail || '该主机的运行时未就绪。'}</small>
          <button type="button" className="plain" onClick={() => setCapabilitiesAttempt(value => value + 1)}>重新检测</button>
        </> : <small role="status">正在检测该主机的 Agent…</small>}
      </div>}
      {tooManyReferences && <p role="alert" className="error">{referenceCount > referenceLimit
        ? `当前每轮最多添加 ${referenceLimit} 个引用或附件。` : `当前每轮最多引用 ${imageLimit} 张图片。`}</p>}
      <div className="composer-surface">
      {imageTask && <div className="image-task">
        <div className="row"><strong>{iconTemplate.name}</strong><small>{iconTemplate.size} × {iconTemplate.size} · RGBA PNG</small>
          <button className="edge" aria-label="关闭图像模板" onClick={() => setImageTask(null)}>×</button></div>
        <div className="image-task-selects">
          <ComposerMenu label="生成方式" icon="image" value={imageTask.mode} disabled={disabled} items={[
            { value: 'generate', label: '文生图', detail: '根据文字描述生成新图像' },
            { value: 'edit', label: '参考图编辑', detail: '在一张引用素材的基础上修改' },
          ]} onPick={mode => setImageTask({ ...imageTask, mode: mode as ImageTask['mode'] })} />
          <ComposerMenu label="图像模型" icon="chip" value={imageTask.backend} disabled={disabled}
            items={(trial ? ['local'] as const : ['codex', 'local'] as const).map(backend => ({ value: backend, label: imageBackends[backend] }))}
            onPick={backend => setImageTask({ ...imageTask, backend: backend as ImageTask['backend'] })} />
        </div>
        <small>{imageCapability?.detail ?? '正在检测图像模型'}</small>
        {imageTask.mode === 'edit' && <small>{missingReference ? '请引用一张参考图。' : outgoingCandidate
          ? '将使用带临时批注的候选图' : `将使用 ${outgoingRefs[0]?.name ?? outgoingAttachments[0]?.file.name}`}</small>}
      </div>}
      {(referenceCount > 0 || markdownQuote || quotes.length > 0) && <div className="reference-list">{outgoingRefs.map(ref => <div className="reference-chip" key={ref.versionId}>
        <button className="reference-name" onClick={() => onInspect(ref)} title={ref.name}>
          <span className="reference-media"><MediaThumbnail version={ref.version} /></span>
          <span className="truncate">{ref.name}</span>{versioned && <strong>V{ref.version.ordinal}</strong>}
        </button>
        <button aria-label={`${ref.name} 的 ${ref.count} 条批注`} onClick={() => onInspect(ref)}><Icon name="chat" />{ref.count}</button>
        <button aria-label={`移除 ${ref.name}`} onClick={() => onRemove(ref.versionId)}><Icon name="close" /></button>
      </div>)}
        {outgoingAttachments.map(item => <AttachmentChip key={item.id} file={item.file}
          remove={() => setAttachments(previous => previous.filter(file => file.id !== item.id))} />)}
        {quotes.length > 0 && <QuoteChip quotes={quotes} clear={() => setQuotes([])}
          remove={id => setQuotes(current => current.filter(quote => quote.id !== id))}
          update={(id, text) => setQuotes(current => current.map(quote => quote.id === id ? { ...quote, text } : quote))} />}
        {outgoingCandidate && <div className="reference-chip">
          <button className="reference-name" aria-label="编辑候选图临时批注" aria-haspopup="dialog" onClick={() => showImage(outgoingCandidate)}>
            <img src={outgoingCandidate.image.fileUrl} alt="" /><span className="truncate">候选图</span><Icon name="chat" />{outgoingCandidate.annotations.length}
          </button>
          <button aria-label="移除候选图引用" onClick={() => setCandidateDraft(undefined)}><Icon name="close" /></button>
        </div>}
        {markdownQuote && <div className="reference-chip markdown-quote-chip" aria-label="Markdown 摘录">
          <Icon name="document" />
          <div className="markdown-quote-label" title={markdownQuote.text}>
            <strong className="truncate">{markdownQuote.filename} · {quoteLines(markdownQuote)}</strong>
            <span className="truncate">{markdownQuote.text}{markdownQuote.truncated && '…'}</span>
          </div>
          <button aria-label="移除 Markdown 摘录" onClick={() => onRemoveMarkdownQuote(markdownQuote)}><Icon name="close" /></button>
        </div>}
      </div>}
      <textarea ref={composerInput} aria-label="Agent 需求" placeholder={conversation?.archived ? '已归档的会话' : imageTask?.mode === 'generate'
        ? '例如 黄铜提灯，青绿色灯芯，复古像素风' : referenceCount ? '描述想做的修改…' : '描述需求，或拖入、粘贴文件…'} disabled={disabled} maxLength={8000} value={draft} onChange={event => setDraft(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }} />
      <div className="composer-actions">
        {imageTask?.mode !== 'generate' && <ComposerMenu label="添加素材或模板" icon="plus" disabled={disabled} items={[
          { value: 'reference', label: '引用选中素材', icon: selected ? mediaIcon(selected.version.mime) : 'document',
            detail: selected?.name ?? '先在资源库选中一个素材',
            disabled: !selected || referenceCount >= referenceLimit || (referencesForEditing && !selectedImage) || (selectedImage && imageCount >= imageLimit) },
          { value: 'attachment', label: '添加外部文件', icon: 'document', disabled: referenceCount >= referenceLimit },
          ...(!imageTask && project.location && !trial ? [{ value: 'blender-input',label: '选择 Blender 工程文件',icon: 'box' as const }] : []),
          ...(!imageTask ? [{ value: 'template', label: '从模板创作', icon: 'spark' as const, detail: iconTemplate.name, disabled: Boolean(activeId) }] : []),
        ]} onPick={action => {
          if (action === 'reference' && selected) onReference(selected);
          if (action === 'attachment') attachmentPicker.current?.click();
          if (action === 'blender-input') setPickingModel(true);
          if (action === 'template') openTemplate(hasOneImage ? 'edit' : 'generate');
        }} />}
        <input type="file" ref={attachmentPicker} hidden multiple onChange={event => {
          addAttachments(Array.from(event.target.files ?? []));
          event.target.value = '';
        }} />
        <div className="composer-providers" aria-label="Agent 配置">
          {!imageTask && <>
            {!trial && <ComposerMenu label="Agent" icon="agent" agentPicker value={isBuiltinRunner(runner) ? 'pi' : runner} disabled={selectionDisabled} items={[
              { value: 'pi', label: runnerNames.pi, logo: <AgentProviderLogo runner="pi" />,
                detail: caps && !caps.pi.available && !caps['pi-local'].available ? '主机模型未就绪' : undefined,
                disabled: Boolean(caps && !caps.pi.available && !caps['pi-local'].available) },
              { value: 'codex', label: runnerNames.codex, logo: <AgentProviderLogo runner="codex" />,
                detail: caps?.codex.available === false ? caps.codex.detail : undefined, disabled: caps?.codex.available === false },
              ...acpRunners.map(id => {
                const status = caps?.acp?.[id];
                return { value: id, label: runnerNames[id], logo: <AgentProviderLogo runner={id} />, disabled: !status?.available,
                  detail: status?.disabledByHost ? '在主机设置中启用' : status?.available ? undefined
                    : status?.detail ?? (caps ? '当前主机未提供此智能体' : undefined) };
              }),
            ]} onPick={provider => {
              if (provider === 'pi') void switchRunner(selectedBuiltinId === 'pi-local' ? 'pi-local' : 'pi');
              else if (provider === 'codex' || acpRunners.some(id => id === provider)) void switchRunner(provider as Runner);
            }} />}
            {runner === 'codex' ? <>
              <ComposerMenu label="模型" icon="chip" emphasis value={codexModel ?? ''} disabled={selectionDisabled || !caps?.codex.available} items={[
                { value: '', label: englishLabel(codexModels.find(model => model.id === caps?.codex.model)?.name, caps?.codex.model), detail: 'Codex default' },
                ...(codexModel && !codexModels.some(model => model.id === codexModel) ? [{ value: codexModel, label: englishLabel(codexModel, null, 'Unavailable'), detail: 'Unavailable', disabled: true }] : []),
                ...codexModels.map(model => ({ value: model.id, label: englishLabel(model.name, model.id) })),
              ]} onPick={model => void switchRunner('codex', { codexModel: model || null, codexPreferences: null })} />
              <ComposerMenu label="推理强度" icon="layers" compact value={effort} disabled={selectionDisabled || !codexEfforts.length} items={[
                { value: '', label: 'Default', detail: 'Model default' },
                ...(effort && !codexEfforts.includes(effort) ? [{ value: effort, label: reasoningName(effort), detail: 'Unavailable', disabled: true }] : []),
                ...codexEfforts.map(option => ({ value: option, label: reasoningName(option) })),
              ]} onPick={option => void switchRunner('codex', { codexPreferences: { effort: option || null, serviceTier: speed || null } })} />
              <ComposerMenu label="速度" icon="bolt" compact value={speed} disabled={selectionDisabled || !codexChoice} items={[
                { value: '', label: '默认', detail: '跟随 Codex 默认配置' }, { value: 'default', label: '标准' },
                ...(speed && speed !== 'default' && !codexTiers.some(tier => tier.id === speed) ? [{ value: speed, label: speedNames[speed] ?? speed, detail: '当前不可用', disabled: true }] : []),
                ...codexTiers.map(tier => ({ value: tier.id, label: speedNames[tier.id] ?? tier.name })),
              ]} onPick={option => void switchRunner('codex', { codexPreferences: { effort: effort || null, serviceTier: option || null } })} />
            </> : isAcpRunner(runner) ? <>
              <ComposerMenu label="模型" icon="chip" emphasis value={acpModel ?? ''} disabled={selectionDisabled || !external?.available} items={[
                { value: '', label: englishLabel(external?.models?.find(item => item.id === external?.model)?.name, external?.model), detail: 'Host default' },
                ...(acpModel && !external?.models?.some(model => model.id === acpModel) ? [{ value: acpModel, label: 'Unavailable', disabled: true }] : []),
                ...(external?.models ?? []).map(model => ({ value: model.id, label: englishLabel(model.name, model.id) })),
              ]} onPick={model => void switchRunner(runner, { acpModel: model || null, acpEffort: null })} />
              {(Boolean(external?.reasoning?.options.length) || Boolean(acpEffort)) && <ComposerMenu label="推理强度" icon="layers" compact
                value={acpEffort ?? ''} disabled={selectionDisabled || !external?.available} items={[
                  { value: '', label: 'Default' },
                  ...(acpEffort && !external?.reasoning?.options.some(item => item.id === acpEffort) ? [{ value: acpEffort, label: 'Unavailable', disabled: true }] : []),
                  ...(external?.reasoning?.options ?? []).map(item => ({ value: item.id, label: reasoningName(item.id, item.name) })),
                ]} onPick={value => void switchRunner(runner, { acpEffort: value || null })} />}
            </> : <><ComposerMenu label="模型" icon="chip" emphasis value={selectedBuiltinId} disabled={selectionDisabled || !caps}
              items={[
                ...(selectedBuiltinId && !selectedBuiltin ? [{ value: selectedBuiltinId, label: 'Unavailable', disabled: true }] : []),
                ...models.map(model => ({ value: model.id, label: englishLabel(model.name, model.model),
                  detail: englishLabel(model.providerName, null, ''), disabled: !model.available })),
              ]} onPick={id => void switchRunner(id === 'pi-local' ? 'pi-local' : 'pi', { builtinModel: id, builtinLevel: null })} />
              {(Boolean(selectedBuiltin?.levels?.length) || Boolean(builtinLevel)) && <ComposerMenu label="推理强度" icon="layers" compact
                value={builtinLevel ?? ''} disabled={selectionDisabled || !selectedBuiltin} items={[
                  { value: '', label: 'Default', detail: selectedBuiltin?.defaultLevel ? reasoningName(selectedBuiltin.defaultLevel) : 'Model default' },
                  ...(builtinLevel && !selectedBuiltin?.levels?.includes(builtinLevel) ? [{ value: builtinLevel, label: reasoningName(builtinLevel), detail: 'Unavailable', disabled: true }] : []),
                  ...(selectedBuiltin?.levels ?? []).map(level => ({ value: level, label: reasoningName(level) })),
                ]} onPick={value => void switchRunner(runner, { builtinLevel: value as ReasoningLevel || null })} />}
            </>}
            {permissionOptions.length > 1 && <ComposerMenu label="权限" icon={permissions[permissionMode].icon} compact
              value={permissionMode} disabled={selectionDisabled} items={permissionOptions.map(mode => ({ value: mode, ...permissions[mode] }))}
              onPick={value => void switchRunner(runner, { permissionMode: value as AgentPermissionMode })} />}
          </>}
        </div>
          {activeId ? <button className="agent-send agent-stop" aria-label="停止" title="停止任务" onClick={() => void api<AgentRun>(`${endpoint}/runs/${activeId}/cancel`, json('POST', {})).then(next => setRuns(rows => rows.map(item => item.id === next.id ? next : item))).catch(cause => setError(describeError(cause)))}><Icon name="square" /></button>
            : <button className={imageTask ? 'agent-send agent-create' : 'agent-send'} aria-label={imageTask ? '开始创作' : '发送 Agent 需求'} title="发送 · Enter"
              disabled={disabled || Boolean(editing) || !draft.trim() || missingReference || tooManyReferences || sendRuntimeBlocked
                || Boolean(imageTask && imageCapability?.available === false)} onClick={() => void send()}>
              <Icon name={imageTask ? 'spark' : 'up'} />{imageTask && '开始创作'}
            </button>}
      </div>
      </div>
      <AgentMetrics runs={runs} codexRevision={showCodexQuota ? capabilitiesRevision : undefined}
        codexUsagePath={runtimePrefix + '/agent-settings/codex-usage'} />
    </div>}
    </div>
    {pickingModel && <BlenderInputPicker project={project} close={() => setPickingModel(false)} choose={path => {
      setDraft(current => [current,'Blender 工程文件：' + JSON.stringify(path)].filter(Boolean).join('\n'));
      setPickingModel(false); requestAnimationFrame(() => composerInput.current?.focus());
    }} />}
    {model && modelRun && <Suspense fallback={<small role="status">正在打开 3D 预览…</small>}><ModelCandidateDialog theme={theme}
      close={() => setModelRunId(undefined)} notes={candidateNotes?.notes} annotationActions={writable && !conversation?.archived ? candidateNotes : undefined}
      version={{ id: modelRun.id, ordinal: 1,baseId: null,state: 'draft',filename: model.filename,mime: 'model/gltf-binary',
        width: 0,height: 0,alpha: false,bytes: model.bytes,sha256: model.sha256,author: 'Blender',note: '',createdAt: modelRun.createdAt,
        fileUrl: `/api${endpoint}/runs/${modelRun.id}/blender-model/glb` }} /></Suspense>}
    {imagePreview && <CandidatePreviewDialog preview={imagePreview} close={() => setImagePreview(undefined)}
      notes={candidateNotes?.notes} annotationActions={writable && !conversation?.archived ? candidateNotes : undefined}
      attach={writable && !conversation?.archived ? annotations => {
        setCandidateDraft({ ...imagePreview, annotations });
        setImageTask(task => task?.mode === 'generate' ? { ...task, mode: 'edit' } : task);
        requestAnimationFrame(() => composerInput.current?.focus());
      } : undefined} />}
  </aside>;
}
