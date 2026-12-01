import { getLanguage, uiText } from './language.ts';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { AgentSessionActivity, AgentSubagent, AgentSubagentHistory, Conversation } from '../shared/contracts.ts';
import { conversationTitleLimit } from '../shared/contracts.ts';
import type { AgentSelection, ComposerReference } from './agent-panel.tsx';
import { api, describeError, json, operationId, updateAgentConversation } from './api.ts';
import { useTabStripDrag } from './tab-strip-drag.ts';
import { Icon } from './workspace-chrome.tsx';
import { ContextMenu, type AssetMenuItem } from './asset-context-menu.tsx';
import { batchTabMenu, opensTabMenu, tabMenuRequest, type TabMenuRequest } from './tab-context-menu.ts';
import { copyText } from './agent-copy.tsx';
import { AgentSessionIcon, subagentActivity, subagentTitle } from './agent-subagents.tsx';

interface SessionTab {
  id: string;
  conversationId?: string;
  subagentId?: string;
  references: ComposerReference[];
}
interface OpenSessions { tabs: SessionTab[]; active: string }
interface SessionActivity {
  tabId?: string;
  activity: AgentSessionActivity | null;
  agents: AgentSubagent[];
  waiting: string[];
  error?: string;
}

const newTab = (conversationId?: string, subagentId?: string): SessionTab => ({ id: operationId(), conversationId, subagentId, references: [] });
const storageKey = (projectId: string) => 'gamesparker-agent-tabs:' + projectId;
export const agentSessionTitle = (conversation?: Conversation) => !conversation?.title || conversation.title === '新会话' ? uiText('新会话') : conversation.title;
const sameItems = <T,>(left: T[], right: T[]) => left.length === right.length && left.every((item, i) => item === right[i]);

function restore(projectId: string, conversations: Conversation[]): OpenSessions {
  let saved: { open?: unknown[]; active?: number } | null = null;
  try { saved = JSON.parse(localStorage.getItem(storageKey(projectId)) ?? 'null'); } catch {}
  if (!Array.isArray(saved?.open)) {
    const tab = newTab(conversations.find(item => !item.archived)?.id);
    return { tabs: [tab], active: tab.id };
  }
  const available = new Set(conversations.map(item => item.id));
  const seen = new Set<string>();
  const ordered = saved.open.flatMap((item, index) => {
    if (item === null) return [{ tab: newTab(), index }];
    const child = typeof item === 'object' ? item as { conversationId?: unknown; subagentId?: unknown } : undefined;
    const conversationId = child?.conversationId ?? item;
    const subagentId = child?.subagentId;
    if (typeof conversationId !== 'string' || !available.has(conversationId) ||
      child && (typeof subagentId !== 'string' || !/^[a-z0-9-]{1,128}$/i.test(subagentId))) return [];
    const key = conversationId + ':' + (subagentId ?? '');
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ tab: newTab(conversationId, typeof subagentId === 'string' ? subagentId : undefined), index }];
  });
  const tabs = ordered.length ? ordered.map(item => item.tab) : [newTab()];
  return { tabs, active: ordered.find(item => item.index === saved.active)?.tab.id ?? tabs[0].id };
}

export function useAgentSessions(projectId: string) {
  const [open, setOpen] = useState<OpenSessions>();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [history, setHistory] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [details, setDetails] = useState<Record<string, SessionActivity>>({});
  const path = `/projects/${projectId}/conversations`;
  const refresh = useCallback(async (signal?: AbortSignal) => {
    setError('');
    try {
      const rows = await api<Conversation[]>(path, { signal });
      if (signal?.aborted) return;
      setConversations(current => {
        const latest = new Map(current.map(item => [item.id, item]));
        for (const item of rows) {
          const previous = latest.get(item.id);
          if (!previous || previous.updatedAt <= item.updatedAt) latest.set(item.id, item);
        }
        return [...latest.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      });
      setOpen(current => current ?? restore(projectId, rows));
      return rows;
    } catch (cause) {
      if (!signal?.aborted) setError(describeError(cause));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [path, projectId]);
  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [refresh]);
  useEffect(() => {
    if (!history) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      await refresh(controller.signal);
      if (!controller.signal.aborted) timer = setTimeout(poll, 2300);
    };
    timer = setTimeout(poll, 2300);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [history, refresh]);
  useEffect(() => {
    if (!open) return;
    try {
      localStorage.setItem(storageKey(projectId), JSON.stringify({
        open: open.tabs.map(tab => tab.subagentId ? { conversationId: tab.conversationId, subagentId: tab.subagentId } : tab.conversationId ?? null),
        active: open.tabs.findIndex(tab => tab.id === open.active),
      }));
    } catch {}
  }, [open, projectId]);
  const activeTab = open?.tabs.find(tab => tab.id === open.active);
  const childConversation = activeTab?.subagentId ? activeTab.conversationId : undefined;
  const childId = activeTab?.subagentId;
  const parentOpen = Boolean(childConversation && open?.tabs.some(tab => tab.conversationId === childConversation && !tab.subagentId));
  useEffect(() => {
    if (!childConversation || history) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const result = await api<AgentSubagentHistory>(`${path}/${childConversation}/subagents`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setDetails(current => {
          if (parentOpen && current[childConversation]?.tabId) return current;
          return { ...current, [childConversation]: { activity: null, agents: result.agents, waiting: result.waiting } };
        });
        if (!parentOpen && result.active) timer = setTimeout(poll, 1800);
      } catch (cause) {
        if (controller.signal.aborted) return;
        setDetails(current => {
          if (current[childConversation]?.agents.length) return current;
          return { ...current, [childConversation]: { activity: null, agents: [], waiting: [], error: describeError(cause) } };
        });
        if (!parentOpen) timer = setTimeout(poll, 3000);
      }
    };
    if (!parentOpen) void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [childConversation, childId, parentOpen, path, history]);

  const report = useCallback((id: string, tabId: string, activity: AgentSessionActivity | null, agents: AgentSubagent[], waiting: string[]) => {
    setDetails(current => {
      const previous = current[id];
      return previous?.tabId === tabId && previous.activity === activity && sameItems(previous.agents, agents) && sameItems(previous.waiting, waiting)
        ? current : { ...current, [id]: { tabId, activity, agents, waiting } };
    });
  }, []);
  function activityOf(conversation: Conversation | undefined) {
    if (!conversation) return null;
    const detail = details[conversation.id];
    if (detail?.tabId && open?.tabs.some(tab => tab.id === detail.tabId)) return detail.activity;
    return conversation.activity ?? (conversation.hasPendingRuns ? 'running' : null);
  }

  function select(id: string) {
    setOpen(current => current && (current.active === id ? current : { ...current, active: id }));
    setHistory(false);
  }
  const openTab = useCallback((conversationId: string) => {
    const tab = newTab(conversationId);
    setOpen(current => {
      const tabs = current?.tabs ?? [];
      const existing = tabs.find(item => item.conversationId === conversationId && !item.subagentId);
      return existing ? { tabs, active: existing.id } : { tabs: [...tabs, tab], active: tab.id };
    });
    setHistory(false);
  }, []);
  const openSubagent = useCallback((conversationId: string, subagentId: string) => {
    const tab = newTab(conversationId, subagentId);
    setOpen(current => {
      const tabs = current?.tabs ?? [];
      const existing = tabs.find(item => item.conversationId === conversationId && item.subagentId === subagentId);
      return existing ? { tabs, active: existing.id } : { tabs: [...tabs, tab], active: tab.id };
    });
    setHistory(false);
  }, []);
  function closeTabs(ids: string[]) {
    const blank = newTab();
    const closing = new Set(ids);
    setOpen(current => {
      if (!current) return current;
      const tabs = current.tabs.filter(tab => !closing.has(tab.id));
      if (tabs.length === current.tabs.length) return current;
      if (!tabs.length) return { tabs: [blank], active: blank.id };
      if (!closing.has(current.active)) return { tabs, active: current.active };
      const index = current.tabs.findIndex(tab => tab.id === current.active);
      const next = current.tabs.slice(index + 1).find(tab => !closing.has(tab.id)) ?? tabs.at(-1)!;
      return { tabs, active: next.id };
    });
  }
  function moveTab(id: string, before?: string) {
    setOpen(current => {
      const tab = current?.tabs.find(item => item.id === id);
      if (!current || !tab || id === before) return current;
      const tabs = current.tabs.filter(item => item.id !== id);
      const index = before ? tabs.findIndex(item => item.id === before) : tabs.length;
      if (index < 0) return current;
      tabs.splice(index, 0, tab);
      return { ...current, tabs };
    });
  }
  function updateTabs(update: (tab: SessionTab) => SessionTab) {
    setOpen(current => {
      if (!current) return current;
      const tabs = current.tabs.map(update);
      return tabs.every((tab, index) => tab === current.tabs[index]) ? current : { ...current, tabs };
    });
  }
  function remember(conversation: Conversation, tabId?: string) {
    setConversations(current => current.some(item => item.id === conversation.id && item.updatedAt > conversation.updatedAt)
      ? current : [conversation, ...current.filter(item => item.id !== conversation.id)]);
    if (tabId) updateTabs(tab => tab.id === tabId && tab.conversationId !== conversation.id
      ? { ...tab, conversationId: conversation.id } : tab);
  }
  async function create(selection: AgentSelection, tabId?: string) {
    const conversation = await api<Conversation>(path, json('POST', selection));
    remember(conversation, tabId);
    if (!tabId) openTab(conversation.id);
    return conversation;
  }
  function openDraft() {
    const tab = newTab();
    setOpen(current => ({ tabs: [...current?.tabs ?? [], tab], active: tab.id }));
    setHistory(false);
  }
  return { tabs: open?.tabs ?? [], active: open?.active, conversations, history, setHistory, error, loading,
    path, refresh, select, openTab, openSubagent, closeTabs, moveTab, updateTabs, remember, create, openDraft, details, report, activityOf };
}

type Sessions = ReturnType<typeof useAgentSessions>;

export function AgentSessionTabs({ sessions, visible, writable, onNew, onClose, onReload }: {
  sessions: Sessions; visible: boolean; writable: boolean; onNew?: () => Promise<unknown>;
  onClose(ids: string[]): void; onReload(id: string): Promise<void>;
}) {
  const drag = useTabStripDrag('application/x-gamesparker-agent-tab', sessions.moveTab);
  const { strip, insertion } = drag;
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const [menu, setMenu] = useState<TabMenuRequest>();
  const [rename, setRename] = useState<Conversation>();
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean }>();
  const [reloading, setReloading] = useState<string>();
  const feedbackTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const { tabs, active, history } = sessions;
  const activeTab = tabs.find(tab => tab.id === active);
  const activeTitle = activeTab?.subagentId ? subagentTitle(sessions.details[activeTab.conversationId!]?.agents.find(item => item.id === activeTab.subagentId))
    : agentSessionTitle(sessions.conversations.find(item => item.id === activeTab?.conversationId));
  useLayoutEffect(() => {
    if (visible) strip.current?.querySelector('.agent-session-tab[data-active="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active, activeTitle, history, visible]);
  useEffect(() => { if (!visible) setMenu(undefined); }, [visible]);
  useEffect(() => () => clearTimeout(feedbackTimer.current), []);

  async function report(action: () => Promise<void>, done: string) {
    clearTimeout(feedbackTimer.current);
    setFeedback(undefined);
    try { await action(); setFeedback({ message: uiText(done) }); }
    catch (cause) { setFeedback({ message: describeError(cause), error: true }); }
    feedbackTimer.current = setTimeout(() => setFeedback(undefined), 2500);
  }
  function actions(tab: SessionTab, conversation?: Conversation): AssetMenuItem[] {
    if (tab.subagentId) return [
      ...batchTabMenu(tabs.map(item => item.id), tab.id, onClose, true),
      { label: uiText('关闭'), icon: 'close', run: () => onClose([tab.id]) },
    ];
    const id = conversation?.id;
    const copy = async (value: string) => {
      try { await copyText(value); }
      catch { throw new Error('无法访问剪贴板'); }
    };
    return [
      { label: uiText('复制恢复命令'), icon: 'copy', disabled: !id, title: uiText('在会话的原执行主机运行恢复命令。'),
        run: () => void report(async () => {
          const { command } = await api<{ command: string | null }>(`${sessions.path}/${id}/resume-command`);
          if (!command) throw new Error('此会话没有可用的原生恢复命令。');
          await copy(command);
        }, '已复制恢复命令') },
      { label: uiText('复制 Agent ID'), icon: 'copy', disabled: !id, hint: id?.slice(0, 7),
        run: () => void report(() => copy(id!), '已复制 Agent ID') },
      { label: uiText('重命名'), icon: 'edit', disabled: !id || !writable, run: () => setRename(conversation) },
      ...batchTabMenu(tabs.map(item => item.id), tab.id, onClose, true),
      { label: uiText('重新加载 Agent'), icon: 'reload', separator: true, disabled: !id || Boolean(reloading),
        run: () => {
          setReloading(tab.id);
          void report(() => onReload(tab.id), '已重新加载 Agent').finally(() => setReloading(undefined));
        } },
      { label: uiText('关闭'), icon: 'close', run: () => onClose([tab.id]) },
    ];
  }

  return <><header className="agent-session-heading">
    <div className="agent-session-tab-area" {...drag.target}>
    <div className="tabstrip agent-session-tabs" role="tablist" aria-label={uiText("Agent 会话")} ref={strip}>
      {tabs.map((tab, index) => {
        const conversation = sessions.conversations.find(item => item.id === tab.conversationId);
        const detail = conversation && sessions.details[conversation.id];
        const child = tab.subagentId && detail ? detail.agents.find(item => item.id === tab.subagentId) : undefined;
        const title = tab.subagentId ? subagentTitle(child) : agentSessionTitle(conversation);
        const activity = tab.subagentId ? subagentActivity(child, detail?.waiting.includes(tab.subagentId)) : sessions.activityOf(conversation);
        const selected = active === tab.id && !history;
        return <div key={tab.id} className="agent-session-tab tab-item" role="presentation" data-active={selected}
          draggable data-tab-id={tab.id} onDragStart={event => drag.start(event, tab.id)}
          onContextMenu={event => setMenu(tabMenuRequest(event, tab.id))}
          onAuxClick={event => { if (event.button === 1) { event.preventDefault(); onClose([tab.id]); } }}>
          <button type="button" id={'agent-tab-' + tab.id} role="tab" aria-selected={selected}
            aria-controls={'agent-session-' + tab.id} tabIndex={active === tab.id ? 0 : -1} title={title} aria-haspopup="menu"
            aria-keyshortcuts={tabs.length > 1 ? 'Alt+Shift+ArrowLeft Alt+Shift+ArrowRight' : undefined}
            onClick={() => sessions.select(tab.id)} onKeyDown={event => {
              if (opensTabMenu(event)) { setMenu(tabMenuRequest(event, tab.id)); return; }
              if (event.key === 'Delete') { event.preventDefault(); onClose([tab.id]); return; }
              if (event.altKey && event.shiftKey && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
                event.preventDefault();
                const left = event.key === 'ArrowLeft';
                if (left ? index > 0 : index < tabs.length - 1) sessions.moveTab(tab.id, tabs[index + (left ? -1 : 2)]?.id);
                return;
              }
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
                : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length
                : event.key === 'ArrowRight' ? (index + 1) % tabs.length : undefined;
              if (next === undefined) return;
              event.preventDefault();
              sessions.select(tabs[next].id);
              document.getElementById('agent-tab-' + tabs[next].id)?.focus({ preventScroll: true });
            }}><AgentSessionIcon runner={tab.subagentId ? 'codex' : conversation?.runner} activity={activity} />
            <span className="truncate">{title}</span>
          </button>
          <button type="button" draggable={false} className="tab-close agent-session-close" aria-label={uiText("关闭会话：") + title}
            title={uiText("关闭会话标签")} onClick={() => onClose([tab.id])}><Icon name="close" /></button>
          {visible && menu?.id === tab.id && <ContextMenu className="tab-context-menu" name={title} request={menu}
            items={actions(tab, conversation)} onClose={() => setMenu(current => current === menu ? undefined : current)} />}
        </div>;
      })}
    </div>
    {onNew && <button type="button" className="plain-icon agent-session-new" aria-label={uiText("新建会话")} title={uiText("新建会话")}
      disabled={sessions.loading || creating} aria-busy={creating} onClick={async () => {
        setCreating(true); setCreateError('');
        try { await onNew(); }
        catch (cause) { setCreateError(describeError(cause)); }
        finally { setCreating(false); }
      }}><Icon name="plus" /></button>}
    {insertion !== undefined && <i className="workspace-tab-insertion" aria-hidden="true" style={{ left: insertion }} />}
    </div>
    <button type="button" className="plain-icon agent-history-toggle" aria-label={history ? uiText("返回会话") : uiText("会话历史")}
      title={history ? uiText("返回会话") : uiText("会话历史")} aria-expanded={history} aria-controls={history ? 'agent-history' : undefined}
      onClick={() => { sessions.setHistory(!history); if (!history) void sessions.refresh(); }}>
      <Icon name={history ? 'arrow' : 'history'} className={history ? 'back-arrow' : ''} />
    </button>
  </header>
  {createError && <p className="agent-session-error error" role="alert">{createError}</p>}
  {feedback && <p className={'agent-session-feedback' + (feedback.error ? ' error' : '')}
    role={feedback.error ? 'alert' : 'status'}>{uiText(feedback.message)}</p>}
  {rename && <RenameAgentDialog conversation={rename} close={() => setRename(undefined)} save={async title => {
    sessions.remember(await updateAgentConversation(`${sessions.path}/${rename.id}`, { title }));
  }} />}</>;
}

function RenameAgentDialog({ conversation, close, save }: {
  conversation: Conversation; close(): void; save(title: string): Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const lock = useRef(false);
  const label = useId();
  const [title, setTitle] = useState(() => agentSessionTitle(conversation));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const cleanTitle = title.trim();
  const valid = !!cleanTitle && cleanTitle !== agentSessionTitle(conversation);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    input.current?.select();
    return () => element.close();
  }, []);
  return <dialog ref={dialog} className="modal library-entry-dialog" aria-labelledby={label}
    onCancel={event => { event.preventDefault(); if (!lock.current) close(); }}>
    <h3 id={label}>{uiText('重命名会话')}</h3>
    <form onSubmit={async event => {
      event.preventDefault();
      if (!valid || lock.current) return;
      lock.current = true;
      setSaving(true); setError('');
      try { await save(cleanTitle); close(); }
      catch (cause) { setError(describeError(cause)); }
      finally { lock.current = false; setSaving(false); }
    }}>
      <label className="field">{uiText('名称')}<input ref={input} autoFocus maxLength={conversationTitleLimit} value={title}
        onChange={event => setTitle(event.target.value)} disabled={saving} required /></label>
      {error && <p className="error" role="alert">{uiText(error)}</p>}
      <footer className="row">
        <button type="button" onClick={close} disabled={saving}>{uiText('取消')}</button>
        <button type="submit" className="primary" disabled={saving || !valid}>{uiText('保存')}</button>
      </footer>
    </form>
  </dialog>;
}

export function AgentHistory({ sessions, writable }: { sessions: Sessions; writable: boolean }) {
  const [query, setQuery] = useState('');
  const [archiving, setArchiving] = useState<string>();
  const [error, setError] = useState('');
  const archiveSummary = useRef<HTMLElement>(null);
  const search = query.trim().toLocaleLowerCase();
  const rows = sessions.conversations.filter(item => [item.title, agentSessionTitle(item)].some(title => title.toLocaleLowerCase().includes(search)));
  const current = rows.filter(item => !item.archived);
  const archived = rows.filter(item => item.archived);
  const active = sessions.tabs.find(tab => tab.id === sessions.active)?.conversationId;

  function row(item: Conversation) {
    const action = item.archived ? uiText('恢复会话') : uiText('归档会话');
    const title = agentSessionTitle(item);
    return <div key={item.id} className="conversation-row" data-active={active === item.id}>
      <button type="button" className="conversation-select" aria-current={active === item.id || undefined}
        title={title} onClick={() => sessions.openTab(item.id)}>
        <AgentSessionIcon runner={item.runner} activity={sessions.activityOf(item)} />
        <span className="truncate">{title}</span><small>{new Date(item.updatedAt).toLocaleDateString(getLanguage())}</small>
      </button>
      {writable && <button type="button" className="plain-icon archive-session" aria-label={uiText('{0}：{1}', action, title)}
        title={action} aria-disabled={Boolean(archiving)} aria-busy={archiving === item.id} onClick={async event => {
          if (archiving) return;
          const button = event.currentTarget;
          setArchiving(item.id); setError('');
          try {
            const updated = await updateAgentConversation(sessions.path + '/' + item.id, { archived: !item.archived });
            if (document.activeElement === button) archiveSummary.current?.focus({ preventScroll: true });
            sessions.remember(updated);
          } catch (cause) { setError(describeError(cause)); }
          finally { setArchiving(undefined); }
        }}><Icon name={item.archived ? 'restoreArchive' : 'archive'} /></button>}
    </div>;
  }

  return <div className="conversation-list" id="agent-history" aria-label={uiText("会话记录")}>
    <label className="agent-history-search"><Icon name="search" />
      <input type="search" aria-label={uiText("搜索会话")} placeholder={uiText("搜索会话")} value={query}
        onChange={event => setQuery(event.target.value)} autoFocus />
    </label>
    {!current.length && <p className="muted">{query ? uiText("没有匹配的会话。") : uiText("暂无会话记录。")}</p>}
    {current.map(row)}
    <details className="conversation-archives">
      <summary ref={archiveSummary}><Icon name="archive" /><span>{uiText("已归档")}</span><Icon name="down" className="chevron edge" /></summary>
      <div className="conversation-archived-rows">{archived.length ? archived.map(row) : <p className="muted">{uiText("暂无归档会话。")}</p>}</div>
    </details>
    {(error || sessions.error) && <p role="alert" className="error">{error || sessions.error}</p>}
  </div>;
}
