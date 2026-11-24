import { uiText } from './language.ts';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, RefObject } from 'react';
import type { AgentRun } from '../shared/contracts.ts';
import { Icon } from './workspace-chrome.tsx';

const tickProfile = [
  { width: 22, opacity: 1 },
  { width: 17, opacity: .75 },
  { width: 12, opacity: .62 },
  { width: 9, opacity: .5 },
];

function summary(prompt: string) {
  const text = prompt.replace(/\s+/g, ' ').trim();
  return text.length > 100 ? text.slice(0, 100) + '…' : text;
}

function readBookmarks(key: string): Set<string> | undefined {
  try {
    const entries: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return new Set(Array.isArray(entries) ? entries.filter((id): id is string => typeof id === 'string') : []);
  } catch { return undefined; }
}

export function AgentMessageRail({ conversationId, runs, scroll, jump }: {
  conversationId: string; runs: AgentRun[]; scroll: RefObject<HTMLDivElement | null>; jump(id: string, onArrival: () => void): void;
}) {
  const nav = useRef<HTMLElement>(null);
  const rail = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const jumpedTo = useRef<number | undefined>(undefined);
  const [current, setCurrent] = useState(runs.at(-1)?.id);
  const [preview, setPreview] = useState<{ id: string; anchor: HTMLButtonElement }>();
  const bookmarkKey = 'gamesparker-message-bookmarks:' + conversationId;
  const [bookmarks, setBookmarks] = useState(() => readBookmarks(bookmarkKey) ?? new Set<string>());
  const previewIndex = preview ? runs.findIndex(run => run.id === preview.id) : -1;
  const previewed = runs[previewIndex];
  const latestId = runs.at(-1)?.id;

  useEffect(() => {
    const box = scroll.current;
    const body = box?.firstElementChild;
    if (!box || !body) return;
    const turns = body.querySelectorAll<HTMLElement>('[data-agent-run]');
    jumpedTo.current = undefined;
    let frame = 0;
    function measure() {
      frame = 0;
      if (!turns.length || (jumpedTo.current !== undefined && Math.abs(box!.scrollTop - jumpedTo.current) < 1)) return;
      jumpedTo.current = undefined;
      if (box!.scrollTop + box!.clientHeight >= box!.scrollHeight - 2) {
        setCurrent(turns[turns.length - 1].dataset.agentRun);
        return;
      }
      if (box!.scrollTop <= 1) { setCurrent(turns[0].dataset.agentRun); return; }
      const line = box!.scrollTop + Math.min(90, box!.clientHeight / 4);
      let start = 0, end = turns.length - 1;
      while (start < end) {
        const mid = Math.ceil((start + end) / 2);
        if (turns[mid].offsetTop <= line) start = mid;
        else end = mid - 1;
      }
      setCurrent(turns[start].dataset.agentRun);
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
    const resize = new ResizeObserver(schedule);
    resize.observe(box); resize.observe(body);
    box.addEventListener('scroll', schedule, { passive: true });
    schedule();
    return () => { cancelAnimationFrame(frame); resize.disconnect(); box.removeEventListener('scroll', schedule); };
  }, [scroll, runs.length, latestId]);

  useEffect(() => {
    const strip = rail.current;
    const active = strip?.querySelector('[aria-current="location"]');
    if (!strip || !active || strip.scrollHeight <= strip.clientHeight) return;
    const rect = strip.getBoundingClientRect(), tick = active.getBoundingClientRect();
    if (tick.top < rect.top) strip.scrollTop += tick.top - rect.top;
    else if (tick.bottom > rect.bottom) strip.scrollTop += tick.bottom - rect.bottom;
  }, [current]);

  useLayoutEffect(() => {
    const box = nav.current, strip = rail.current, card = popup.current;
    if (!preview || !box || !strip || !card) return;
    const { anchor } = preview;
    const place = () => {
      const bounds = box.getBoundingClientRect(), ticks = strip.getBoundingClientRect(), tick = anchor.getBoundingClientRect();
      if (tick.bottom <= ticks.top || tick.top >= ticks.bottom) {
        setPreview(undefined);
        return;
      }
      const height = card.getBoundingClientRect().height;
      const center = (tick.top + tick.bottom) / 2 - bounds.top;
      const top = Math.max(4, Math.min(center - height / 2, bounds.height - height - 4));
      card.style.top = top + 'px';
      // Keep the bookmark in line with the tick so the pointer can move straight across.
      card.style.setProperty('--bookmark-offset', Math.max(0, Math.min(center - top - 17, height - 34)) + 'px');
    };
    place();
    const resize = new ResizeObserver(place);
    resize.observe(box); resize.observe(strip); resize.observe(card);
    strip.addEventListener('scroll', place, { passive: true });
    return () => { resize.disconnect(); strip.removeEventListener('scroll', place); };
  }, [preview, previewed?.id]);

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === bookmarkKey || event.key === null) setBookmarks(readBookmarks(bookmarkKey) ?? new Set<string>());
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [bookmarkKey]);

  function toggleBookmark(id: string) {
    const next = readBookmarks(bookmarkKey) ?? new Set(bookmarks);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setBookmarks(next);
    try { localStorage.setItem(bookmarkKey, JSON.stringify([...next])); } catch {}
  }

  return <nav ref={nav} className="agent-message-rail" aria-label={uiText("消息导航")}
    onMouseLeave={event => {
      if (!event.currentTarget.querySelector(':focus-visible')) setPreview(undefined);
    }} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget) && !event.currentTarget.matches(':hover')) setPreview(undefined);
    }} onKeyDown={event => {
      if (event.key !== 'Escape' || !preview) return;
      event.preventDefault();
      event.stopPropagation();
      if (popup.current?.contains(document.activeElement)) preview.anchor.focus({ preventScroll: true });
      setPreview(undefined);
    }}>
    <div className="agent-message-ticks" ref={rail}>
      {runs.map((run, index) => {
        const label = summary(run.prompt);
        const selected = run.id === current || (!current && index === runs.length - 1);
        const marked = bookmarks.has(run.id);
        const nearby = previewed && tickProfile[Math.abs(index - previewIndex)];
        const style = nearby ? { '--tick-width': nearby.width + 'px', '--tick-opacity': nearby.opacity } as CSSProperties : undefined;
        return <button type="button" key={run.id} aria-label={uiText("第 {0} 轮 {1}", index + 1, label)}
          aria-current={selected ? 'location' : undefined} aria-description={marked ? uiText("已加书签") : undefined}
          data-bookmarked={marked || undefined} data-preview={previewed?.id === run.id || undefined}
          tabIndex={(previewed ? previewed.id === run.id : selected) ? 0 : -1} style={style}
          onMouseEnter={event => setPreview({ id: run.id, anchor: event.currentTarget })}
          onFocus={event => setPreview({ id: run.id, anchor: event.currentTarget })}
          onKeyDown={event => {
            const buttons = rail.current?.querySelectorAll('button');
            const target = event.key === 'Home' ? 0 : event.key === 'End' ? runs.length - 1
              : event.key === 'ArrowUp' ? index - 1 : event.key === 'ArrowDown' ? index + 1 : undefined;
            if (target !== undefined) { event.preventDefault(); buttons?.[Math.min(runs.length - 1, Math.max(0, target))]?.focus(); }
          }} onClick={() => jump(run.id, () => {
            jumpedTo.current = scroll.current?.scrollTop;
            setCurrent(run.id);
          })}><span /></button>;
      })}
    </div>
    {previewed && <div key={previewed.id} className="agent-message-tick-preview" ref={popup}>
      <button type="button" className="plain-icon message-bookmark" aria-label={uiText("消息书签")}
        title={uiText(bookmarks.has(previewed.id) ? "移除书签" : "添加书签")} aria-pressed={bookmarks.has(previewed.id)}
        onClick={() => toggleBookmark(previewed.id)}><Icon name="bookmark" /></button>
      <p>{previewed.prompt.trim()}</p>
    </div>}
  </nav>;
}
