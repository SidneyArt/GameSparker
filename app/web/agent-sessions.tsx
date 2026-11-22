import { getLanguage, uiText } from './language.ts';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Conversation } from '../shared/contracts.ts';
import type { AgentSelection, ComposerReference, ComposerSuggestion } from './agent-panel.tsx';
import { AgentProviderLogo } from './agent-provider-logo.tsx';
import { api, describeError, json, operationId } from './api.ts';
import { useTabStripDrag } from './tab-strip-drag.ts';
import { Icon } from './workspace-chrome.tsx';

interface SessionTab {
  id: string;
  conversationId?: string;
  references: ComposerReference[];
  suggestion?: ComposerSuggestion;
}
interface OpenSessions { tabs: SessionTab[]; active: string }

const newTab = (conversationId?: string): SessionTab => ({ id: operationId(), conversationId, references: [] });
const storageKey = (projectId: string) => 'gamesparker-agent-tabs:' + projectId;
const titleOf = (conversation?: Conversation) => !conversation?.title || conversation.title === '新会话' ? uiText('新会话') : conversation.title;

function restore(projectId: string, conversations: Conversation[]): OpenSessions {
  let saved: { open?: unknown[]; active?: number } | null = null;
  try { saved = JSON.parse(localStorage.getItem(storageKey(projectId)) ?? 'null'); } catch {}
  if (!Array.isArray(saved?.open)) {
    const tab = newTab(conversations.find(item => !item.archived)?.id);
    return { tabs: [tab], active: tab.id };
  }
  const available = new Set(conversations.map(item => item.id));
  const ordered = saved.open.flatMap((id, index) => id === null || typeof id === 'string' && available.delete(id)
    ? [{ tab: newTab(typeof id === 'string' ? id : undefined), index }] : []);
  const tabs = ordered.length ? ordered.map(item => item.tab) : [newTab()];
  return { tabs, active: ordered.find(item => item.index === saved.active)?.tab.id ?? tabs[0].id };
}

export function useAgentSessions(projectId: string) {
  const [open, setOpen] = useState<OpenSessions>();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [history, setHistory] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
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
    if (!open) return;
    try {
      localStorage.setItem(storageKey(projectId), JSON.stringify({
        open: open.tabs.map(tab => tab.conversationId ?? null), active: open.tabs.findIndex(tab => tab.id === open.active),
      }));
    } catch {}
  }, [open, projectId]);

  function select(id: string) {
    setOpen(current => current && (current.active === id ? current : { ...current, active: id }));
    setHistory(false);
  }
  const openTab = useCallback((conversationId: string) => {
    const tab = newTab(conversationId);
    setOpen(current => {
      const tabs = current?.tabs ?? [];
      const existing = tabs.find(item => item.conversationId === conversationId);
      return existing ? { tabs, active: existing.id } : { tabs: [...tabs, tab], active: tab.id };
    });
    setHistory(false);
  }, []);
  function closeTab(id: string) {
    const blank = newTab();
    setOpen(current => {
      if (!current) return current;
      const index = current.tabs.findIndex(tab => tab.id === id);
      if (index < 0) return current;
      const tabs = current.tabs.filter(tab => tab.id !== id);
      if (!tabs.length) return { tabs: [blank], active: blank.id };
      return { tabs, active: current.active === id ? tabs[Math.min(index, tabs.length - 1)].id : current.active };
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
  return { tabs: open?.tabs ?? [], active: open?.active, conversations, history, setHistory, error, loading,
    path, refresh, select, openTab, closeTab, moveTab, updateTabs, remember, create };
}

type Sessions = ReturnType<typeof useAgentSessions>;

export function AgentSessionTabs({ sessions, visible, onNew, onClose }: {
  sessions: Sessions; visible: boolean; onNew?: () => Promise<unknown>; onClose(id: string): void;
}) {
  const drag = useTabStripDrag('application/x-gamesparker-agent-tab', sessions.moveTab);
  const { strip, insertion } = drag;
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const { tabs, active, history } = sessions;
  const activeConversation = tabs.find(tab => tab.id === active)?.conversationId;
  const activeTitle = titleOf(sessions.conversations.find(item => item.id === activeConversation));
  useLayoutEffect(() => {
    if (visible) strip.current?.querySelector('.agent-session-tab[data-active="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active, activeTitle, history, visible]);

  return <><header className="agent-session-heading">
    <div className="agent-session-tab-area" {...drag.target}>
    <div className="tabstrip agent-session-tabs" role="tablist" aria-label={uiText("Agent 会话")} ref={strip}>
      {tabs.map((tab, index) => {
        const conversation = sessions.conversations.find(item => item.id === tab.conversationId);
        const title = titleOf(conversation);
        const selected = active === tab.id && !history;
        return <div key={tab.id} className="agent-session-tab tab-item" role="presentation" data-active={selected}
          draggable data-tab-id={tab.id} onDragStart={event => drag.start(event, tab.id)}
          onAuxClick={event => { if (event.button === 1) { event.preventDefault(); onClose(tab.id); } }}>
          <button type="button" id={'agent-tab-' + tab.id} role="tab" aria-selected={selected}
            aria-controls={'agent-session-' + tab.id} tabIndex={active === tab.id ? 0 : -1} title={title}
            aria-keyshortcuts={tabs.length > 1 ? 'Alt+Shift+ArrowLeft Alt+Shift+ArrowRight' : undefined}
            onClick={() => sessions.select(tab.id)} onKeyDown={event => {
              if (event.key === 'Delete') { event.preventDefault(); onClose(tab.id); return; }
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
            }}>{conversation ? <AgentProviderLogo runner={conversation.runner} /> : <Icon name="chat" />}
            <span className="truncate">{title}</span>
          </button>
          <button type="button" draggable={false} className="tab-close agent-session-close" aria-label={uiText("关闭会话：") + title}
            title={uiText("关闭会话标签")} onClick={() => onClose(tab.id)}><Icon name="close" /></button>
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
  </header>{createError && <p className="agent-session-error error" role="alert">{createError}</p>}</>;
}

export function AgentHistory({ sessions, writable }: { sessions: Sessions; writable: boolean }) {
  const [query, setQuery] = useState('');
  const [archiving, setArchiving] = useState<string>();
  const [error, setError] = useState('');
  const archiveSummary = useRef<HTMLElement>(null);
  const search = query.trim().toLocaleLowerCase();
  const rows = sessions.conversations.filter(item => [item.title, titleOf(item)].some(title => title.toLocaleLowerCase().includes(search)));
  const current = rows.filter(item => !item.archived);
  const archived = rows.filter(item => item.archived);
  const active = sessions.tabs.find(tab => tab.id === sessions.active)?.conversationId;

  function row(item: Conversation) {
    const action = item.archived ? uiText('恢复会话') : uiText('归档会话');
    const title = titleOf(item);
    return <div key={item.id} className="conversation-row" data-active={active === item.id}>
      <button type="button" className="conversation-select" aria-current={active === item.id || undefined}
        title={title} onClick={() => sessions.openTab(item.id)}>
        <span className="truncate">{title}</span><small>{new Date(item.updatedAt).toLocaleDateString(getLanguage())}</small>
      </button>
      {writable && <button type="button" className="plain-icon archive-session" aria-label={uiText('{0}：{1}', action, title)}
        title={action} aria-disabled={Boolean(archiving)} aria-busy={archiving === item.id} onClick={async event => {
          if (archiving) return;
          const button = event.currentTarget;
          setArchiving(item.id); setError('');
          try {
            const updated = await api<Conversation>(sessions.path + '/' + item.id, json('PATCH', { archived: !item.archived }));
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
