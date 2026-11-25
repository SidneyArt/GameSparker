import { useEffect, useMemo, useRef, useState } from 'react';
import { uiText } from './language.ts';
import type { MarkdownHeading } from './markdown-live.ts';
import { Icon } from './workspace-chrome.tsx';
import './markdown-outline.css';

export function MarkdownOutline({ headings, current, jump }: {
  headings: MarkdownHeading[]; current?: MarkdownHeading; jump(heading: MarkdownHeading): void;
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState(false);
  const [follow, setFollow] = useState(true);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const term = query.trim().toLocaleLowerCase();
  const parents = useMemo(() => new Set(headings.flatMap(heading => heading.parent ? [heading.parent.key] : [])), [headings]);
  const depth = (heading: MarkdownHeading): number => heading.parent ? depth(heading.parent) + 1 : 0;
  const included = useMemo(() => {
    if (!term) return undefined;
    const found = new Set<string>();
    for (const heading of headings) {
      if (!heading.title.toLocaleLowerCase().includes(term)) continue;
      for (let item: MarkdownHeading | undefined = heading; item; item = item.parent) found.add(item.key);
    }
    return found;
  }, [headings, term]);
  const visible = headings.filter(heading => {
    if (included) return included.has(heading.key);
    for (let parent = heading.parent; parent; parent = parent.parent) if (collapsed.has(parent.key)) return false;
    return true;
  });
  const visibleKeys = new Set(visible.map(heading => heading.key));
  let active = current;
  while (active && !visibleKeys.has(active.key)) active = active.parent;
  const allCollapsed = Boolean(parents.size) && [...parents].every(key => collapsed.has(key));
  const activeKey = active?.key;
  useEffect(() => {
    const box = list.current;
    if (!follow || !box || !activeKey) return;
    const row = box.querySelector<HTMLElement>('[aria-current="location"]');
    if (!row) return;
    const boundary = box.getBoundingClientRect();
    const item = row.getBoundingClientRect();
    if (item.top < boundary.top) box.scrollTop += item.top - boundary.top;
    else if (item.bottom > boundary.bottom) box.scrollTop += item.bottom - boundary.bottom;
  }, [activeKey, follow]);
  return <section className="md-outline" aria-label={uiText("Markdown 大纲")}>
    <header>
      <strong><Icon name="list" />{uiText("大纲")}</strong>
      <button className="plain-icon" title={uiText("筛选大纲")} aria-label={uiText("筛选大纲")} aria-pressed={filter} onClick={() => {
        if (filter) { setFilter(false); setQuery(''); }
        else { setFilter(true); requestAnimationFrame(() => field.current?.focus()); }
      }}><Icon name="search" /></button>
      <button className="plain-icon" title={uiText("自动滚动至当前章节")} aria-label={uiText("自动滚动至当前章节")} aria-pressed={follow}
        onClick={() => setFollow(!follow)}><Icon name="locate" /></button>
      <button className="plain-icon md-fold-all" title={allCollapsed ? uiText("全部展开") : uiText("全部折叠")} aria-label={allCollapsed ? uiText("全部展开") : uiText("全部折叠")}
        data-collapsed={allCollapsed}
        disabled={!parents.size} onClick={() => { setQuery(''); setCollapsed(allCollapsed ? new Set() : new Set(parents)); }}>
        <Icon name="down" /><Icon name="down" />
      </button>
    </header>
    {filter && <label className="md-outline-search"><Icon name="search" />
      <input ref={field} type="search" aria-label={uiText("搜索章节")} placeholder={uiText("搜索章节…")} value={query} onChange={event => setQuery(event.target.value)} />
      {query && <button className="plain-icon" aria-label={uiText("清除大纲筛选")} onClick={() => { setQuery(''); field.current?.focus(); }}><Icon name="close" /></button>}
    </label>}
    <div className="md-outline-list" ref={list}>
      {visible.map(heading => <div className="md-outline-row" key={heading.key} style={{ paddingInlineStart: 2 + Math.min(depth(heading), 5) * 10 }}>
        {parents.has(heading.key) && !term
          ? <button className="plain-icon md-outline-toggle" aria-expanded={!collapsed.has(heading.key)}
            aria-label={(collapsed.has(heading.key) ? uiText("展开 ") : uiText("折叠 ")) + heading.title} onClick={() => setCollapsed(previous => {
              const next = new Set(previous);
              if (next.has(heading.key)) next.delete(heading.key); else next.add(heading.key);
              return next;
            })}><Icon name="down" /></button>
          : <span className="md-outline-spacer" />}
        <button className="plain md-outline-heading" title={heading.title} aria-current={activeKey === heading.key ? 'location' : undefined}
          onClick={() => jump(heading)}>{heading.title}</button>
      </div>)}
      {!visible.length && <small className="md-outline-empty">{term ? uiText("未找到匹配的章节。") : uiText("此文档暂无标题。")}</small>}
    </div>
  </section>;
}
