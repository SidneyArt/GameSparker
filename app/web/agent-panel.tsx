import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { iconTemplate } from '../shared/contracts.ts';
import type { AgentRun, Capabilities, CodexPreferences, Conversation, ImageTask, Project, Reference, Runner, WorkspaceAction } from '../shared/contracts.ts';
import { api, describeError, json, operationId } from './api.ts';
import { Brand } from './brand.tsx';
import { CandidatePreviewDialog } from './candidate-preview.tsx';
import type { CandidatePreview } from './candidate-preview.tsx';
import { effortNames } from './agent-settings.tsx';
import { ComposerMenu } from './composer-menu.tsx';
import { Icon } from './workspace-chrome.tsx';

export interface ComposerReference extends Reference { name: string; ordinal: number; preview: string; count: number }
export interface ComposerSuggestion { id: string; text?: string; templateMode?: ImageTask['mode'] }

interface Props {
  project: Project;
  defaultRunner: Runner;
  capabilitiesRevision: number;
  references: ComposerReference[];
  selected: ComposerReference | null;
  onReference(ref: ComposerReference): void;
  onRemove(versionId: string): void;
  onInspect(ref: Reference): void;
  onSaved(ref: Reference): void;
  onWorkspaceAction(action: WorkspaceAction): void;
  folder: string;
  suggestion?: ComposerSuggestion;
  onDropReferences(refs: Reference[], limit: number): void;
  history: boolean;
  setHistory(open: boolean): void;
  hidden: boolean;
  resizer?: ReactNode;
  readOnly?: boolean;
  trial?: boolean;
}

const active = (run: AgentRun) => ['queued', 'running'].includes(run.status);
const runnerNames: Record<Runner, string> = { pi: '内置 Agent', 'pi-local': '内置 Agent', codex: 'Codex' };
const imageBackends = { codex: 'Codex Image', local: 'Stable Diffusion v1.5' };
const speedNames: Record<string, string> = { fast: '快速', priority: '快速', ultrafast: '极速' };
function updateSource(run: AgentRun) {
  const pinned = run.imageGeneration?.referenceVersionId;
  return run.references.find(ref => !ref.candidateRunId && (!pinned || ref.versionId === pinned));
}

export function AgentPanel({ project, defaultRunner, capabilitiesRevision, references, selected, onReference, onRemove, onInspect, onSaved, onWorkspaceAction, folder, suggestion, onDropReferences,
  history, setHistory, hidden, resizer, readOnly, trial }: Props) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [conversation, setConversation] = useState<Conversation>();
  const [runner, setRunner] = useState(defaultRunner);
  const [codexModel, setCodexModel] = useState<string | null>(null);
  const [codexPreferences, setCodexPreferences] = useState<CodexPreferences | null>(null);
  const [draft, setDraft] = useState('');
  const [imageTask, setImageTask] = useState<ImageTask | null>(null);
  const [caps, setCaps] = useState<Capabilities>();
  const [runs, setRuns] = useState<AgentRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [archiving, setArchiving] = useState<string>();
  const [error, setError] = useState('');
  const [imagePreview, setImagePreview] = useState<CandidatePreview>();
  const [candidateDraft, setCandidateDraft] = useState<CandidatePreview>();
  const messages = useRef<HTMLDivElement>(null);
  const archiveSummary = useRef<HTMLElement>(null);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const conversationRevision = useRef(0);
  const workspaceAction = useRef(onWorkspaceAction);
  const applied = useRef<{ runId: string; count: number } | undefined>(undefined);
  workspaceAction.current = onWorkspaceAction;
  const endpoint = `/projects/${project.id}`;
  const activeId = runs.find(active)?.id;
  const templateOpen = imageTask !== null;
  const imageCapability = imageTask?.backend === 'local' ? caps?.localImage : caps?.codexImage;
  const outgoingRefs = imageTask?.mode === 'generate' ? [] : references;
  const outgoingCandidate = imageTask?.mode === 'generate' ? undefined : candidateDraft;
  const referenceCount = outgoingRefs.length + Number(Boolean(outgoingCandidate));
  const referenceLimit = trial || imageTask || runner === 'pi-local' ? 1 : 6;
  const missingReference = imageTask?.mode === 'edit' && referenceCount !== 1;
  const writable = !readOnly && project.role === 'owner';
  const disabled = loading || busy || !writable || Boolean(conversation?.archived);
  const selectionDisabled = disabled || Boolean(activeId);
  const piModels: Array<'pi' | 'pi-local'> = trial ? ['pi-local'] : ['pi', 'pi-local'];
  const defaultPi = caps?.pi.available ? 'pi' : caps?.['pi-local'].available ? 'pi-local' : defaultRunner === 'codex' ? 'pi' : defaultRunner;
  const codexModels = caps?.codex.models ?? [];
  const codexChoice = codexModels.find(model => model.id === (codexModel ?? caps?.codex.model));
  const codexEfforts = codexChoice?.efforts ?? [];
  const codexTiers = (codexChoice?.serviceTiers ?? []).filter(tier => tier.id !== 'default');
  const effort = codexPreferences?.effort ?? '';
  const speed = codexPreferences?.serviceTier ?? '';

  function openTemplate(mode: ImageTask['mode']) {
    setImageTask(current => ({
      template: iconTemplate.id, mode,
      backend: current?.backend ?? (trial || runner === 'pi-local' || (caps?.localImage.available && !caps.codexImage.available) ? 'local' : 'codex'),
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
    void api<Capabilities>('/capabilities', { signal: controller.signal }).then(setCaps)
      .catch(cause => { if (!controller.signal.aborted) setError(describeError(cause)); });
    return () => controller.abort();
  }, [endpoint, project.role, readOnly, capabilitiesRevision]);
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
        setConversation(first); setRunner(first.runner); setCodexModel(first.codexModel ?? null);
        setCodexPreferences(first.codexPreferences ?? null); setDraft(first.draft);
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
    const source = new EventSource(`/api${endpoint}/runs/${activeId}/events`);
    source.onmessage = event => {
      const next = JSON.parse(event.data) as AgentRun;
      setRuns(rows => rows.map(item => item.id === next.id ? next : item));
      const count = applied.current?.runId === next.id ? applied.current.count : 0;
      applied.current = { runId: next.id, count: next.tools.length };
      for (const item of next.tools.slice(count)) if (item.action) workspaceAction.current(item.action);
      if (!active(next)) source.close();
    };
    return () => source.close();
  }, [activeId, endpoint]);

  useEffect(() => {
    if (!writable || !conversation || conversation.archived || draft === conversation.draft) return;
    const timer = setTimeout(() => {
      void api(`${endpoint}/conversations/${conversation.id}`, json('PATCH', { draft })).catch(cause => setError(describeError(cause)));
    }, 350);
    return () => clearTimeout(timer);
  }, [conversation, draft, endpoint, writable]);

  function select(item: Conversation) {
    if (conversation?.id !== item.id) {
      setRunner(item.runner); setCodexModel(item.codexModel ?? null); setCodexPreferences(item.codexPreferences ?? null);
      setDraft(item.draft); setRuns([]); setImageTask(null);
      setCandidateDraft(undefined);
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
  async function create() {
    const item = await api<Conversation>(endpoint + '/conversations', json('POST', { runner, codexModel, codexPreferences }));
    setConversations(rows => [item, ...rows]); select(item); return item;
  }
  async function createNew() {
    if (loading || busy || !writable) return;
    setBusy(true); setError('');
    try { await create(); }
    catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }
  async function switchRunner(next: Runner, model = codexModel, preferences = codexPreferences) {
    if (!conversation) { setRunner(next); setCodexModel(model); setCodexPreferences(preferences); return; }
    setBusy(true); setError('');
    try {
      const updated = await api<Conversation>(`${endpoint}/conversations/${conversation.id}`, json('PATCH', { runner: next, codexModel: model, codexPreferences: preferences }));
      setConversation(updated);
      setConversations(items => items.map(item => item.id === updated.id ? updated : item));
      setRunner(next);
      setCodexModel(updated.codexModel ?? null);
      setCodexPreferences(updated.codexPreferences ?? null);
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }
  async function send() {
    const prompt = draft.trim();
    if (!prompt || disabled || activeId || missingReference || (imageTask && imageCapability?.available === false)) return;
    setBusy(true); setError('');
    try {
      const current = conversation ?? await create();
      const run = await api<AgentRun>(`${endpoint}/conversations/${current.id}/runs`, json('POST', {
        id: operationId(), prompt, imageTask: imageTask ?? undefined,
        references: outgoingRefs.map(({ assetId, versionId }) => ({ assetId, versionId })),
        candidateReference: outgoingCandidate && { runId: outgoingCandidate.runId, annotations: outgoingCandidate.annotations },
      }));
      setDraft('');
      setImageTask(null);
      if (outgoingCandidate) setCandidateDraft(current => current === outgoingCandidate ? undefined : current);
      setRuns(previous => previous.some(item => item.id === run.id) ? previous : [...previous, run]);
      const behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
      setTimeout(() => messages.current?.scrollTo({ top: messages.current.scrollHeight, behavior }), 0);
      void loadConversations().catch(() => {});
    } catch (cause) { setDraft(prompt); setImageTask(imageTask); setError(describeError(cause)); }
    finally { setBusy(false); }
  }

  async function save(run: AgentRun, replace: boolean) {
    const source = updateSource(run);
    const base = replace && source ? { assetId: source.assetId, versionId: source.versionId } : undefined;
    setBusy(true); setError('');
    try {
      const ref = await api<Reference>(`${endpoint}/runs/${run.id}/save`, json('POST', { folder, filename: replace && source ? source.version.filename.replace(/\.[^.]+$/, '') + '.png' : `candidate_${run.id.slice(0, 8)}.png`, base }));
      setRuns(rows => rows.map(item => item.id === run.id && item.candidate ? { ...item, candidate: { ...item.candidate, saved: ref } } : item));
      onSaved(ref);
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }

  function showImage(preview: CandidatePreview) {
    setImagePreview(candidateDraft?.runId === preview.runId ? candidateDraft : preview);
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
  const currentSessions = conversations.filter(item => !item.archived);
  const archivedSessions = conversations.filter(item => item.archived);

  return <aside id="agent-panel" className="assistant-panel" aria-label="Agent 对话" inert={hidden}
    onDragOver={event => {
    if (writable && event.dataTransfer.types.includes('application/x-gamesparker-ref')) {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    }
  }} onDrop={event => {
    const data = event.dataTransfer.getData('application/x-gamesparker-ref');
    if (writable && data) {
      event.preventDefault();
      try {
        const parsed: unknown = JSON.parse(data);
        const refs: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
        if (!refs.length || !refs.every((ref): ref is Reference => typeof ref === 'object' && ref !== null
          && 'assetId' in ref && typeof ref.assetId === 'string' && 'versionId' in ref && typeof ref.versionId === 'string')) {
          throw new Error('Invalid asset reference');
        }
        onDropReferences(refs, referenceLimit);
      }
      catch { setError('无法读取这次拖入的素材引用。'); }
    }
  }}>
    <div className="agent-panel-body">
    <header className="agent-session-heading">
      <Icon name={history ? 'history' : 'chat'} />
      <strong>{history ? '会话历史' : conversation?.title ?? '新会话'}</strong>
      <div className="agent-session-actions">
        <button className="plain-icon" aria-label={history ? '返回会话' : '会话历史'} title={history ? '返回会话' : '会话历史'}
          aria-expanded={history} onClick={() => setHistory(!history)}><Icon name={history ? 'arrow' : 'history'} className={history ? 'back-arrow' : ''} /></button>
        <button className="plain-icon" aria-label="新建会话" title="新建会话" disabled={!writable || loading || busy}
          onClick={() => void createNew()}><Icon name="plus" /></button>
      </div>
    </header>
    {history ? <div className="conversation-list" aria-label="会话记录">
      {!currentSessions.length && <p className="muted">暂无会话记录。</p>}
      {currentSessions.map(conversationRow)}
      <details className="conversation-archives">
        <summary ref={archiveSummary}><Icon name="archive" /><span>已归档</span><Icon name="down" className="chevron edge" /></summary>
        <div className="conversation-archived-rows">
          {archivedSessions.length ? archivedSessions.map(conversationRow) : <p className="muted">暂无归档会话。</p>}
        </div>
      </details>
      {error && <p role="alert" className="error">{error}</p>}
    </div> : <div className="messages" ref={messages} aria-label="会话消息">
      <div className="assistant-empty" aria-hidden="true" data-empty={runs.length === 0}><Brand name /></div>
      {runs.map(run => <article className="run" key={run.id}>
        <div className="user-message"><p>{run.prompt}</p>
          <small>{run.references.filter(ref => !ref.candidateRunId).map(ref => `${ref.name} V${ref.version.ordinal}`).join('、')}</small>
          {run.references.map(ref => ref.candidateRunId && <button key={ref.versionId} className="candidate-sent-reference"
            aria-haspopup="dialog" onClick={() => showImage({ runId: ref.candidateRunId!, image: ref.version,
              annotations: ref.comments.flatMap(({ text, region }) => region ? [{ text, region }] : []) })}>
            <Icon name="image" />候选图 · {ref.comments.length} 条临时批注
          </button>)}
        </div>
        <div className="assistant-message"><header><Icon name="spark" /><strong>{run.imageTask ? imageBackends[run.imageTask.backend] : runnerNames[run.runner]}</strong>
          {run.model && <small>{run.model}</small>}</header>
          {active(run) && <span className="run-status" role="status">{run.status === 'queued' ? '排队中' : '处理中'}</span>}
          {run.answer && <p className="preserve">{run.answer}</p>}
          {run.error && <p className="error">{run.error}</p>}{run.status === 'cancelled' && <p>已停止</p>}
          {run.tools.length > 0 && <details className="disclosure"><summary>工具记录 · {run.tools.length}</summary><ul className="tool-log">{run.tools.map((event, index) => <li key={index}>{event.name} · {event.phase === 'started' ? '开始' : '完成'}{event.detail && <code>{event.detail}</code>}</li>)}</ul></details>}
          {run.imageGeneration && <a className="original-image" href={run.imageGeneration.original.fileUrl} target="_blank" rel="noreferrer">
            查看模型原图 · {run.imageGeneration.original.width} × {run.imageGeneration.original.height}
          </a>}
          {Boolean(run.imageGeneration?.previous?.length) && <details className="disclosure"><summary>重试原图</summary>
            <ul className="tool-log">{run.imageGeneration?.previous?.map(item => <li key={item.attempt}>
              <a href={item.original.fileUrl} target="_blank" rel="noreferrer">第 {item.attempt} 次原图</a><small>{item.error}</small>
            </li>)}</ul>
          </details>}
          {run.candidate && <div className="candidate">
            <button type="button" className="candidate-preview" aria-label="预览候选图片" aria-haspopup="dialog"
              onClick={() => run.candidate && showImage({ runId: run.id, image: run.candidate, annotations: [] })}>
              <img className="checker" src={run.candidate.fileUrl} alt="" />
            </button>
            <span>{run.candidate.width} × {run.candidate.height} · PNG</span>
            <small>{run.imageGeneration && !run.imageTask
              ? (run.candidate.transparentPixels ? 'PNG 文件已检查 · 存在透明像素' : 'PNG 文件已检查 · 全图不透明')
              : run.candidate.checks.join(' · ')}</small>
            {run.candidate.saved ? <button onClick={() => onInspect(run.candidate!.saved!)}>查看已保存草稿</button> : writable && <div className="row">
              <button className="primary" disabled={busy} onClick={() => void save(run, false)}>保存草稿</button>
              {updateSource(run) && <button disabled={busy} onClick={() => void save(run, true)}>保存为更新草稿</button>}
            </div>}
          </div>}
        </div>
      </article>)}
    </div>}
    {!history && !readOnly && (!trial || writable) && <div className="composer">
      {!runs.length && !imageTask && project.role === 'owner' && <>
        <div className="composer-intro"><span className="intro-symbol"><Icon name="spark" /></span><div>
          <strong>{references.length ? '想怎么处理这些素材？' : '开始对话'}</strong>
          <p>{references.length ? '写下你的需求，或试试快捷建议。' : '从资源库拖入素材，或通过「＋」引用选中素材。'}</p>
        </div></div>
        <div className="composer-quick-actions" aria-label="快捷建议">
          <button disabled={disabled} onClick={() => openTemplate(references.length === 1 ? 'edit' : 'generate')}><Icon name="image" />从模板创作</button>
          <button disabled={disabled || !references.length} onClick={() => {
            setDraft('整理引用素材的标签和描述，先给出建议。'); composerInput.current?.focus();
          }}><Icon name="tag" />整理资源标签</button>
        </div>
      </>}
      {error && <p role="alert" className="error">{error}</p>}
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
          ? '将使用带临时批注的候选图' : `将使用 ${outgoingRefs[0].name} V${outgoingRefs[0].ordinal}`}</small>}
      </div>}
      {referenceCount > 0 && <div className="reference-list">{outgoingRefs.map(ref => <div className="reference-chip" key={ref.versionId}>
        <button className="reference-name" onClick={() => onInspect(ref)} title={ref.name}><img src={ref.preview} alt="" /><span className="truncate">{ref.name}</span><strong>V{ref.ordinal}</strong></button>
        <button aria-label={`${ref.name} 的 ${ref.count} 条批注`} onClick={() => onInspect(ref)}><Icon name="chat" />{ref.count}</button>
        <button aria-label={`移除 ${ref.name}`} onClick={() => onRemove(ref.versionId)}><Icon name="close" /></button>
      </div>)}
        {outgoingCandidate && <div className="reference-chip">
          <button className="reference-name" aria-label="编辑候选图临时批注" aria-haspopup="dialog" onClick={() => showImage(outgoingCandidate)}>
            <img src={outgoingCandidate.image.fileUrl} alt="" /><span className="truncate">候选图</span><Icon name="chat" />{outgoingCandidate.annotations.length}
          </button>
          <button aria-label="移除候选图引用" onClick={() => setCandidateDraft(undefined)}><Icon name="close" /></button>
        </div>}
      </div>}
      <textarea ref={composerInput} aria-label="Agent 需求" placeholder={conversation?.archived ? '已归档的会话' : imageTask?.mode === 'generate'
        ? '例如 黄铜提灯，青绿色灯芯，复古像素风' : referenceCount ? '描述想做的修改…' : '描述你的需求，或拖入素材…'} disabled={disabled} maxLength={8000} value={draft} onChange={event => setDraft(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }} />
      <div className="composer-actions">
        {imageTask?.mode !== 'generate' && <ComposerMenu label="添加素材或模板" icon="plus" disabled={disabled} items={[
          { value: 'reference', label: '引用选中素材', icon: 'image', detail: selected?.name ?? '先在资源库选中一张素材',
            disabled: !selected || references.length >= referenceLimit },
          ...(!imageTask ? [{ value: 'template', label: '从模板创作', icon: 'spark' as const, detail: iconTemplate.name, disabled: Boolean(activeId) }] : []),
        ]} onPick={action => {
          if (action === 'reference' && selected) onReference(selected);
          if (action === 'template') openTemplate(references.length === 1 ? 'edit' : 'generate');
        }} />}
        <div className="composer-providers" aria-label="Agent 配置">
          {!imageTask && <>
            {!trial && <ComposerMenu label="Agent" icon="agent" value={runner === 'codex' ? 'codex' : 'pi'} disabled={selectionDisabled} items={[
              { value: 'pi', label: '内置 Agent', detail: '使用 GameSparker 配置的模型' },
              { value: 'codex', label: 'Codex', detail: caps?.codex.available === false ? '当前连接不可用' : '使用 Codex App Server', disabled: caps?.codex.available === false },
            ]} onPick={provider => void switchRunner(provider === 'codex' ? 'codex' : defaultPi)} />}
            {runner === 'codex' ? <>
              <ComposerMenu label="模型" icon="chip" emphasis value={codexModel ?? ''} disabled={selectionDisabled || !caps?.codex.available} items={[
                { value: '', label: caps?.codex.model ?? '默认模型', detail: '跟随 Codex 默认配置' },
                ...(codexModel && !codexModels.some(model => model.id === codexModel) ? [{ value: codexModel, label: codexModel, detail: '当前不可用', disabled: true }] : []),
                ...codexModels.map(model => ({ value: model.id, label: model.name })),
              ]} onPick={model => void switchRunner('codex', model || null, { effort: null, serviceTier: null })} />
              <ComposerMenu label="推理强度" icon="layers" compact value={effort} disabled={selectionDisabled || !codexEfforts.length} items={[
                { value: '', label: '默认', detail: '跟随所选模型的推理设置' },
                ...(effort && !codexEfforts.includes(effort) ? [{ value: effort, label: effortNames[effort] ?? effort, detail: '当前不可用', disabled: true }] : []),
                ...codexEfforts.map(option => ({ value: option, label: effortNames[option] ?? option })),
              ]} onPick={option => void switchRunner('codex', codexModel, { effort: option || null, serviceTier: speed || null })} />
              <ComposerMenu label="速度" icon="bolt" compact value={speed} disabled={selectionDisabled || !codexChoice} items={[
                { value: '', label: '默认', detail: '跟随 Codex 默认配置' }, { value: 'default', label: '标准' },
                ...(speed && speed !== 'default' && !codexTiers.some(tier => tier.id === speed) ? [{ value: speed, label: speedNames[speed] ?? speed, detail: '当前不可用', disabled: true }] : []),
                ...codexTiers.map(tier => ({ value: tier.id, label: speedNames[tier.id] ?? tier.name })),
              ]} onPick={option => void switchRunner('codex', codexModel, { effort: effort || null, serviceTier: option || null })} />
            </> : <ComposerMenu label="模型" icon="chip" emphasis value={runner} disabled={selectionDisabled || !caps}
              items={piModels.filter(model => model === runner || caps?.[model].model).map(model => ({
                value: model, label: caps?.[model].model ?? '默认模型', detail: model === 'pi-local' ? '本机模型' : '已配置的模型服务',
                disabled: caps?.[model].available === false,
              }))} onPick={model => void switchRunner(model as Runner)} />}
          </>}
        </div>
          {activeId ? <button className="agent-send agent-stop" aria-label="停止" title="停止任务" onClick={() => void api<AgentRun>(`${endpoint}/runs/${activeId}/cancel`, json('POST', {})).then(next => setRuns(rows => rows.map(item => item.id === next.id ? next : item))).catch(cause => setError(describeError(cause)))}><Icon name="square" /></button>
            : <button className={imageTask ? 'agent-send agent-create' : 'agent-send'} aria-label={imageTask ? '开始创作' : '发送 Agent 需求'} title="发送 · Enter"
              disabled={disabled || !draft.trim() || missingReference || Boolean(imageTask && imageCapability?.available === false)} onClick={() => void send()}>
              <Icon name={imageTask ? 'spark' : 'up'} />{imageTask && '开始创作'}
            </button>}
      </div>
      </div>
      <div className="composer-status"><span><Icon name="monitor" />{trial ? '限额试用' : '私有工作区'}</span><span className="composer-shortcut">Shift + Enter 换行</span></div>
    </div>}
    </div>
    {imagePreview && <CandidatePreviewDialog preview={imagePreview} close={() => setImagePreview(undefined)}
      attach={writable && !conversation?.archived ? annotations => {
        setCandidateDraft({ ...imagePreview, annotations });
        setImageTask(task => task?.mode === 'generate' ? { ...task, mode: 'edit' } : task);
        requestAnimationFrame(() => composerInput.current?.focus());
      } : undefined} />}
    {resizer}
  </aside>;
}
