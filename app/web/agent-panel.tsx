import { useEffect, useRef, useState } from 'react';
import type { AgentRun, Conversation, Project, Reference, Runner } from '../shared/contracts.ts';
import { api, describeError, json, operationId } from './api.ts';
import { Brand } from './brand.tsx';

export interface ComposerReference extends Reference { name: string; ordinal: number; preview: string; count: number }

interface Props {
  project: Project;
  defaultRunner: Runner;
  references: ComposerReference[];
  selected: ComposerReference | null;
  onReference(ref: ComposerReference): void;
  onRemove(versionId: string): void;
  onInspect(ref: Reference): void;
  onSaved(ref: Reference): void;
  folder: string;
  suggestion?: { id: string; text: string };
  onDropReference(ref: Reference): void;
}

const active = (run: AgentRun) => ['queued', 'running'].includes(run.status);

export function AgentPanel({ project, defaultRunner, references, selected, onReference, onRemove, onInspect, onSaved, folder, suggestion, onDropReference }: Props) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [conversation, setConversation] = useState<Conversation>();
  const [runner, setRunner] = useState(defaultRunner);
  const [draft, setDraft] = useState('');
  const [runs, setRuns] = useState<AgentRun[]>([]);
  const [history, toggleHistory] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const messages = useRef<HTMLDivElement>(null);
  const endpoint = `/projects/${project.id}`;
  const activeId = runs.find(active)?.id;
  useEffect(() => { if (suggestion) { setDraft(suggestion.text); toggleHistory(false); } }, [suggestion]);

  async function loadConversations() { const list = await api<Conversation[]>(endpoint + '/conversations'); setConversations(list); return list; }
  useEffect(() => {
    let live = true;
    void api<Conversation[]>(endpoint + '/conversations').then(list => {
      if (!live) return;
      setConversations(list);
      const first = list.find(item => !item.archived);
      if (first) { setConversation(first); setRunner(first.runner); setDraft(first.draft); }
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
      if (!active(next)) source.close();
    };
    return () => source.close();
  }, [activeId, endpoint]);

  useEffect(() => {
    if (!conversation || conversation.archived || draft === conversation.draft) return;
    const timer = setTimeout(() => {
      void api(`${endpoint}/conversations/${conversation.id}`, json('PATCH', { draft })).catch(cause => setError(describeError(cause)));
    }, 350);
    return () => clearTimeout(timer);
  }, [conversation, draft, endpoint]);

  function select(item: Conversation) { setConversation(item); setRunner(item.runner); setDraft(item.draft); setRuns([]); toggleHistory(false); }
  async function create() {
    const item = await api<Conversation>(endpoint + '/conversations', json('POST', { runner }));
    setConversations(rows => [item, ...rows]); select(item); return item;
  }
  async function createNew() {
    setBusy(true); setError('');
    try { await create(); }
    catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }
  async function switchRunner(next: Runner) {
    if (!conversation) { setRunner(next); return; }
    setBusy(true); setError('');
    try {
      const updated = await api<Conversation>(`${endpoint}/conversations/${conversation.id}`, json('PATCH', { runner: next }));
      setConversation(updated);
      setRunner(next);
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }
  async function send() {
    const prompt = draft.trim();
    if (!prompt || busy || loading || activeId) return;
    setBusy(true); setError('');
    try {
      const current = conversation ?? await create();
      const refs = references.length ? references : selected ? [selected] : [];
      const run = await api<AgentRun>(`${endpoint}/conversations/${current.id}/runs`, json('POST', {
        id: operationId(), prompt, references: refs.map(({ assetId, versionId }) => ({ assetId, versionId })),
      }));
      setDraft('');
      setRuns(previous => previous.some(item => item.id === run.id) ? previous : [...previous, run]);
      setTimeout(() => messages.current?.scrollTo({ top: messages.current.scrollHeight, behavior: 'smooth' }), 0);
      void loadConversations().catch(() => {});
    } catch (cause) { setDraft(prompt); setError(describeError(cause)); }
    finally { setBusy(false); }
  }

  async function save(run: AgentRun, replace: boolean) {
    const source = run.references[0];
    const base = replace && source ? { assetId: source.assetId, versionId: source.versionId } : undefined;
    setBusy(true); setError('');
    try {
      const ref = await api<Reference>(`${endpoint}/runs/${run.id}/save`, json('POST', { folder, filename: replace && source ? source.version.filename.replace(/\.[^.]+$/, '') + '.png' : `candidate_${run.id.slice(0, 8)}.png`, base }));
      setRuns(rows => rows.map(item => item.id === run.id && item.candidate ? { ...item, candidate: { ...item.candidate, saved: ref } } : item));
      onSaved(ref);
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }

  return <aside className="assistant-panel" aria-label="Agent 对话" onDragOver={event => {
    if (event.dataTransfer.types.includes('application/x-gamesparker-ref')) event.preventDefault();
  }} onDrop={event => {
    const data = event.dataTransfer.getData('application/x-gamesparker-ref');
    if (data) {
      event.preventDefault();
      try { onDropReference(JSON.parse(data) as Reference); }
      catch { setError('无法读取这次拖入的素材引用。'); }
    }
  }}>
    <header className="pane-heading"><strong>{conversation?.title ?? '新会话'}</strong><span className="edge" />
      <button aria-label="会话历史" aria-pressed={history} onClick={() => toggleHistory(!history)}>历史</button>
      <button aria-label="新建会话" disabled={loading || busy || project.role !== 'owner'} onClick={() => void createNew()}>＋</button>
    </header>
    {history ? <div className="conversation-list">
      {conversations.map(item => <button key={item.id} data-active={conversation?.id === item.id} onClick={() => select(item)}>{item.title}{item.archived && <small>已归档</small>}</button>)}
      {conversation && <button onClick={() => void api<Conversation>(`${endpoint}/conversations/${conversation.id}`, json('PATCH', { archived: !conversation.archived }))
        .then(next => { select(next); return loadConversations(); }).catch(cause => setError(describeError(cause)))}>{conversation.archived ? '恢复会话' : '归档当前会话'}</button>}
    </div> : <div className="messages" ref={messages} aria-label="会话消息">
      {!runs.length && <div className="assistant-empty"><Brand name /><p>选中素材后，描述想做的处理。</p></div>}
      {runs.map(run => <article className="run" key={run.id}>
        <div className="user-message"><p>{run.prompt}</p>{run.references.length > 0 && <small>{run.references.map(ref => `${ref.name} V${ref.version.ordinal}`).join('、')}</small>}</div>
        <div className="assistant-message"><strong>{run.runner === 'pi' ? '内置 Agent' : 'Codex CLI'}</strong>
          {active(run) && <span className="run-status" role="status">{run.status === 'queued' ? '排队中' : '处理中'}</span>}
          {run.answer && <p className="preserve">{run.answer}</p>}
          {run.error && <p className="error">{run.error}</p>}{run.status === 'cancelled' && <p>已停止</p>}
          {run.tools.length > 0 && <details><summary>工具记录 · {run.tools.length}</summary><ul className="tool-log">{run.tools.map((event, index) => <li key={index}>{event.name} · {event.phase === 'started' ? '开始' : '完成'}{event.detail && <code>{event.detail}</code>}</li>)}</ul></details>}
          {run.candidate && <div className="candidate"><img src={run.candidate.fileUrl} alt="通过检查的候选 PNG" /><span>{run.candidate.width} × {run.candidate.height} · PNG</span>
            <small>{run.candidate.checks.join(' · ')}</small>
            {run.candidate.saved ? <button onClick={() => onInspect(run.candidate!.saved!)}>查看已保存草稿</button> : <div className="row">
              <button className="primary" disabled={busy} onClick={() => void save(run, false)}>保存草稿</button>
              {run.references.length > 0 && <button disabled={busy} onClick={() => void save(run, true)}>保存为更新草稿</button>}
            </div>}
          </div>}
        </div>
      </article>)}
    </div>}
    {!history && <div className="composer">
      {references.length > 0 && <div className="reference-list">{references.map(ref => <div className="reference-chip" key={ref.versionId}>
        <img src={ref.preview} alt="" /><button onClick={() => onInspect(ref)} title={ref.name}>{ref.name} V{ref.ordinal}</button>
        <button aria-label={`${ref.name} 的 ${ref.count} 条批注`} onClick={() => onInspect(ref)}>▤ {ref.count}</button>
        <button aria-label={`移除 ${ref.name}`} onClick={() => onRemove(ref.versionId)}>×</button>
      </div>)}</div>}
      {error && <p role="alert" className="error">{error}</p>}
      <textarea aria-label="Agent 需求" placeholder={conversation?.archived ? '已归档的会话' : '描述想做的修改…'} disabled={loading || busy || project.role !== 'owner' || conversation?.archived} maxLength={8000} value={draft} onChange={event => setDraft(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }} />
      <div className="composer-actions"><button disabled={!selected || references.length >= 6} onClick={() => selected && onReference(selected)}>＋ 引用素材</button>
        <select aria-label="Agent" value={runner} disabled={loading || busy || Boolean(activeId) || conversation?.archived} onChange={event => void switchRunner(event.target.value as Runner)}><option value="pi">内置 Agent</option><option value="codex">Codex · ACP</option></select>
        {activeId ? <button className="edge" onClick={() => void api<AgentRun>(`${endpoint}/runs/${activeId}/cancel`, json('POST', {})).then(next => setRuns(rows => rows.map(item => item.id === next.id ? next : item))).catch(cause => setError(describeError(cause)))}>停止</button>
          : <button className="primary edge" disabled={loading || busy || !draft.trim() || conversation?.archived || project.role !== 'owner'} onClick={() => void send()}>发送</button>}
      </div>
    </div>}
  </aside>;
}
