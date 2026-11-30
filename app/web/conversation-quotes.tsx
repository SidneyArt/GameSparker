import { uiText } from './language.ts';
import { useEffect, useId, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { maxConversationQuoteChars } from '../shared/contracts.ts';
import type { ConversationQuote } from '../shared/contracts.ts';
import { Icon } from './workspace-chrome.tsx';

export interface DraftConversationQuote extends ConversationQuote { id: string }
const speakers = { user: '用户消息', assistant: 'Agent 回复' };
type Offer = { quote: ConversationQuote; left: number; top: number };

function messageAt(node: Node) {
  return (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>('[data-quote-role]');
}

export function QuoteSelection({ scroll, enabled, onAdd }: {
  scroll: RefObject<HTMLDivElement | null>; enabled: boolean; onAdd(quote: ConversationQuote): boolean;
}) {
  const [offer, setOffer] = useState<Offer>();
  useEffect(() => {
    const box = scroll.current;
    if (!enabled || !box) { setOffer(undefined); return; }
    let dragging = false;
    let frame = 0;
    function measure() {
      frame = 0;
      const selection = document.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount !== 1) { setOffer(undefined); return; }
      const range = selection.getRangeAt(0);
      const source = messageAt(range.startContainer);
      const role = source?.dataset.quoteRole;
      const runId = source?.closest<HTMLElement>('[data-agent-run]')?.dataset.agentRun;
      if (!source || !box!.contains(source) || messageAt(range.endContainer) !== source || !runId || (role !== 'user' && role !== 'assistant')) {
        setOffer(undefined); return;
      }
      const text = selection.toString().trim();
      const viewport = box!.getBoundingClientRect();
      const region = Array.from(range.getClientRects()).find(rect => rect.width && rect.bottom > viewport.top && rect.top < viewport.bottom);
      if (!text || !region) { setOffer(undefined); return; }
      setOffer({ quote: { runId, role, text }, left: Math.max(4, Math.min(region.left - viewport.left, viewport.width - 115)),
        top: Math.max(2, region.top - viewport.top - 32) });
    }
    const schedule = () => { if (!dragging && !frame) frame = requestAnimationFrame(measure); };
    function pointerDown(event: PointerEvent) {
      if (event.button !== 0) return;
      dragging = true;
      if (frame) { cancelAnimationFrame(frame); frame = 0; }
      setOffer(undefined);
    }
    const pointerUp = () => { dragging = false; schedule(); };
    const resize = new ResizeObserver(schedule);
    resize.observe(box);
    document.addEventListener('selectionchange', schedule);
    document.addEventListener('pointerup', pointerUp);
    document.addEventListener('pointercancel', pointerUp);
    box.addEventListener('pointerdown', pointerDown);
    box.addEventListener('scroll', schedule, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      document.removeEventListener('selectionchange', schedule);
      document.removeEventListener('pointerup', pointerUp);
      document.removeEventListener('pointercancel', pointerUp);
      box.removeEventListener('pointerdown', pointerDown);
      box.removeEventListener('scroll', schedule);
    };
  }, [enabled, scroll]);
  if (!enabled || !offer) return null;
  function clearSelection() { document.getSelection()?.removeAllRanges(); setOffer(undefined); }
  return <button type="button" className="quote-selection-action" style={{ left: offer.left, top: offer.top }}
    onPointerDown={event => event.preventDefault()}
    onKeyDown={event => { if (event.key === 'Escape') clearSelection(); }}
    onClick={() => { if (onAdd(offer.quote)) clearSelection(); }}><Icon name="plus" />{uiText("添加到会话")}</button>;
}

export function QuoteChip({ quotes, update, remove, clear }: {
  quotes: DraftConversationQuote[]; update(id: string, text: string): void; remove(id: string): void; clear(): void;
}) {
  const id = useId();
  const popover = useRef<HTMLDivElement>(null);
  const [edit, setEdit] = useState<{ id: string; text: string }>();
  const count = uiText('{0} 条引用', quotes.length);
  const remaining = maxConversationQuoteChars - quotes.reduce((sum, quote) => sum + (quote.id === edit?.id ? 0 : quote.text.length), 0);
  return <><div className="reference-chip conversation-quote-chip">
    <button type="button" popoverTarget={id} aria-label={uiText("查看 {0}", count)} onClick={event => {
      const rect = event.currentTarget.getBoundingClientRect();
      const composer = event.currentTarget.closest('.composer')!.getBoundingClientRect();
      const width = Math.min(360, composer.width - 24);
      const style = popover.current!.style;
      style.width = width + 'px';
      style.left = Math.max(8, Math.min(rect.left, composer.right - width - 10, innerWidth - width - 8)) + 'px';
      style.bottom = innerHeight - rect.top + 6 + 'px';
      style.maxHeight = Math.min(330, rect.top - 10) + 'px';
    }}><Icon name="chat" />{count}</button>
    <button type="button" aria-label={uiText("移除全部会话引用")} title={uiText("移除会话引用")} onClick={clear}><Icon name="close" /></button>
    </div>
    <div id={id} ref={popover} className="agent-stat-popover conversation-quote-popover" popover="auto" aria-label={uiText("会话引用")} role="region"
      onToggle={event => { if (event.newState === 'closed') setEdit(undefined); }}>
      {quotes.map(quote => <div key={quote.id} className="conversation-quote-entry">
        <header><strong>{uiText(speakers[quote.role])}</strong><div className="edge" />
          <button type="button" className="plain-icon" aria-label={uiText("编辑引用")} title={uiText("编辑引用")} onClick={() => setEdit({ id: quote.id, text: quote.text })}><Icon name="edit" /></button>
          <button type="button" className="plain-icon" aria-label={uiText("移除此引用")} title={uiText("移除此引用")} onClick={() => {
            if (edit?.id === quote.id) setEdit(undefined);
            remove(quote.id);
          }}><Icon name="trash" /></button>
        </header>
        {quote.id === edit?.id ? <>
          <textarea autoFocus aria-label={uiText("引用文字")} rows={3} maxLength={remaining} value={edit.text} onChange={event => setEdit({ id: quote.id, text: event.target.value })} />
          <div className="row conversation-quote-edit-actions">
            <button type="button" onClick={() => setEdit(undefined)}>{uiText("取消")}</button>
            <button type="button" className="primary" disabled={!edit.text.trim()} onClick={() => {
              update(quote.id, edit.text.trim()); setEdit(undefined);
            }}>{uiText("保存")}</button>
          </div>
        </> : <p>{quote.text}</p>}
      </div>)}
    </div>
  </>;
}

export function SentConversationQuotes({ quotes }: { quotes: ConversationQuote[] }) {
  return <details className="sent-conversation-quotes">
    <summary><Icon name="chat" />{quotes.length}{" " + uiText("条会话引用")}</summary>
    {quotes.map((quote, index) => <blockquote key={index}><small>{speakers[quote.role]}</small><p>{quote.text}</p></blockquote>)}
  </details>;
}
