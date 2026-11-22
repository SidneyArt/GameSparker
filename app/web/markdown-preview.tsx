import { uiText } from './language.ts';
import { Compartment, EditorState } from '@codemirror/state';
import { drawSelection, EditorView, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { markdown } from '@codemirror/lang-markdown';
import { tags } from '@lezer/highlight';
import type { Extension } from '@codemirror/state';
import { createElement, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { HTMLAttributes, RefObject } from 'react';
import { createPortal } from 'react-dom';
import Markdown from 'react-markdown';
import type { Components, ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { MarkdownExcerpt, Version } from '../shared/contracts.ts';
import { maxMarkdownBytes, maxMarkdownQuoteChars } from '../shared/media.ts';
import { describeError } from './api.ts';
import { GFM, markdownCardLayout, markdownHeadings, markdownLive } from './markdown-live.ts';
import type { MarkdownHeading } from './markdown-live.ts';
import { Icon } from './workspace-chrome.tsx';
import './markdown-preview.css';

type Mode = 'reading' | 'live' | 'source';
const documentModes = [['live', '编辑模式', 'edit'], ['reading', '阅读模式', 'bookOpen'], ['source', '源码模式', 'code']] as const;
const sourceHighlight = HighlightStyle.define([
  { tag: tags.heading, color: 'var(--text)', fontWeight: '650' },
  { tag: tags.link, textDecoration: 'underline' },
  { tag: [tags.url, tags.labelName], color: 'var(--blue)' },
  { tag: [tags.processingInstruction, tags.meta, tags.comment], color: 'var(--muted)' },
  { tag: tags.monospace, color: 'var(--text)' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strong, fontWeight: '650' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
]);
const modeExtension = (mode: Mode): Extension => mode === 'live' ? markdownLive : [
  lineNumbers(), highlightActiveLineGutter(), syntaxHighlighting(sourceHighlight),
];
const headingTags = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const;
const renderedHeadings: Components = Object.fromEntries(headingTags.map(tag => [tag,
  ({ node, ...props }: HTMLAttributes<HTMLHeadingElement> & ExtraProps) =>
    createElement(tag, { ...props, 'data-md-heading': node?.position?.start.offset }),
]));

function selectedExcerpt(view: EditorView): MarkdownExcerpt | undefined {
  const { doc, selection } = view.state;
  const { from, to } = selection.main;
  if (to === from) return;
  let end = Math.min(to, from + maxMarkdownQuoteChars);
  if (end < to && /[\uD800-\uDBFF]/.test(doc.sliceString(end - 1, end))) end--;
  const text = doc.sliceString(from, end);
  if (!text.trim()) return;
  return { text, startLine: doc.lineAt(from).number, endLine: doc.lineAt(Math.max(from, end - 1)).number, truncated: end < to || undefined };
}

export function DocumentEditor({ source, mode, readOnly, api, onChange, onPosition, onSelection, label = 'Markdown 正文编辑器', cardLayout = false }: {
  source: string; label?: string; mode: Mode; readOnly: boolean; cardLayout?: boolean; api: RefObject<EditorView | null>;
  onChange(value: string): void; onPosition(position: number): void; onSelection?(selection?: MarkdownExcerpt): void;
}) {
  const mount = useRef<HTMLDivElement>(null);
  const display = useMemo(() => new Compartment(), []);
  const permission = useMemo(() => new Compartment(), []);
  const callbacks = useRef({ mode, readOnly, onChange, onPosition, onSelection });
  callbacks.current = { mode, readOnly, onChange, onPosition, onSelection };

  useLayoutEffect(() => {
    const element = mount.current;
    if (!element) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pointerSelecting = false;
    let scrolled: number | undefined;
    function quote() {
      clearTimeout(timer);
      if (pointerSelecting || callbacks.current.mode === 'reading' || !callbacks.current.onSelection) return;
      const selection = selectedExcerpt(view);
      if (!selection) {
        callbacks.current.onSelection(undefined);
        return;
      }
      if (view.hasFocus) timer = setTimeout(() => {
        if (callbacks.current.mode !== 'reading') callbacks.current.onSelection?.(selection);
      }, 140);
    }
    const view = new EditorView({
      parent: element,
      state: EditorState.create({
        doc: source,
        extensions: [
          markdown({ extensions: GFM, completeHTMLTags: false }), history(),
          markdownCardLayout.of(cardLayout),
          keymap.of([...historyKeymap, ...defaultKeymap]), drawSelection(), EditorView.lineWrapping,
          EditorView.contentAttributes.of({ 'aria-label': label, spellcheck: 'false' }),
          permission.of(EditorState.readOnly.of(callbacks.current.readOnly)),
          display.of(modeExtension(callbacks.current.mode)),
          EditorView.updateListener.of(update => {
            if (update.docChanged) callbacks.current.onChange(update.state.doc.toString());
            if (callbacks.current.mode === 'reading') return;
            if (update.selectionSet) callbacks.current.onPosition(update.state.selection.main.head);
            if (update.selectionSet || update.docChanged) quote();
          }),
        ],
      }),
    });
    api.current = view;
    function startSelection(event: PointerEvent) {
      if (event.button === 0) { pointerSelecting = true; clearTimeout(timer); }
    }
    function finishSelection() {
      if (!pointerSelecting) return;
      pointerSelecting = false;
      quote();
    }
    function scroll() {
      if (scrolled !== undefined) return;
      scrolled = requestAnimationFrame(() => {
        scrolled = undefined;
        if (callbacks.current.mode !== 'reading') callbacks.current.onPosition(view.lineBlockAtHeight(view.scrollDOM.scrollTop + 28).from);
      });
    }
    view.contentDOM.addEventListener('pointerdown', startSelection);
    window.addEventListener('pointerup', finishSelection);
    window.addEventListener('pointercancel', finishSelection);
    view.scrollDOM.addEventListener('scroll', scroll, { passive: true });
    return () => {
      clearTimeout(timer);
      if (scrolled !== undefined) cancelAnimationFrame(scrolled);
      window.removeEventListener('pointerup', finishSelection);
      window.removeEventListener('pointercancel', finishSelection);
      view.destroy();
      api.current = null;
    };
  }, [api, source, display, permission, label, cardLayout]);

  useLayoutEffect(() => {
    if (!api.current || mode === 'reading') return;
    api.current.dispatch({ effects: [display.reconfigure(modeExtension(mode)), permission.reconfigure(EditorState.readOnly.of(readOnly))] });
    api.current.requestMeasure();
  }, [api, mode, readOnly, display, permission]);

  return <div className="md-editor" data-mode={mode} ref={mount} hidden={mode === 'reading'} />;
}

function MarkdownOutline({ headings, current, jump }: {
  headings: MarkdownHeading[]; current?: MarkdownHeading; jump(heading: MarkdownHeading): void;
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState(true);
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
      {visible.map(heading => <div className="md-outline-row" key={heading.key} style={{ paddingInlineStart: 4 + depth(heading) * 14 }}>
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

export default function MarkdownPreview({ version, versioned = true, inspector, toolsVisible, showTools, save, drafts, onSelection }: {
  version: Version; versioned?: boolean; inspector: HTMLElement | null; toolsVisible: boolean; showTools(): void;
  save?(source: string): Promise<void>; drafts: Map<string, string>; onSelection?(excerpt?: MarkdownExcerpt): void;
}) {
  const [source, setSource] = useState<string>();
  const initialDraft = useRef(drafts.get(version.id));
  const [draft, setDraft] = useState('');
  const [mode, setMode] = useState<Mode>(save ? 'live' : 'reading');
  const [editorStarted, setEditorStarted] = useState(Boolean(save));
  const [position, setPosition] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const newline = useRef('\n');
  const reading = useRef<HTMLElement>(null);
  const editor = useRef<EditorView>(null);
  const pendingJump = useRef<number | undefined>(undefined);
  const dirty = source !== undefined && draft !== source;
  const deferred = useDeferredValue(draft);
  const headings = useMemo(() => markdownHeadings(deferred), [deferred]);
  const current = headings.findLast(heading => heading.from <= position) ?? headings[0];

  useEffect(() => {
    const request = new AbortController();
    void fetch(version.fileUrl, { signal: request.signal }).then(async response => {
      if (!response.ok) throw new Error('无法加载 Markdown。');
      const raw = await response.text();
      newline.current = raw.includes('\r\n') && !/(?<!\r)\n|\r(?!\n)/.test(raw) ? '\r\n' : '\n';
      const text = raw.replace(/\r\n?/g, '\n');
      setSource(text); setDraft(initialDraft.current ?? text);
    }).catch(cause => { if (!request.signal.aborted) setError(describeError(cause)); });
    return () => request.abort();
  }, [version.fileUrl]);

  function jumpTo(from: number, focus = false) {
    if (mode === 'reading') {
      const target = reading.current?.querySelector<HTMLElement>('[data-md-heading="' + from + '"]');
      if (target && reading.current) {
        const top = target.getBoundingClientRect().top - reading.current.getBoundingClientRect().top + reading.current.scrollTop;
        reading.current.scrollTop = Math.max(0, top - 14);
      }
    } else if (editor.current) {
      const view = editor.current;
      const anchor = Math.min(view.state.doc.length, from);
      view.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: 'start', yMargin: 18 }) });
      if (focus) view.focus();
    }
    setPosition(from);
  }

  useLayoutEffect(() => {
    const from = pendingJump.current;
    if (from !== undefined) {
      pendingJump.current = undefined;
      jumpTo(from);
    }
  }, [mode]);

  function chooseMode(next: Mode) {
    if (next === mode) return;
    if (next === 'reading') {
      const view = editor.current;
      if (view && !view.state.selection.main.empty) view.dispatch({ selection: { anchor: view.state.selection.main.head } });
      onSelection?.(undefined);
    }
    if (next !== 'reading') setEditorStarted(true);
    if ((next === 'reading' || mode === 'reading') && current) pendingJump.current = current.from;
    setMode(next);
  }

  async function persist() {
    if (!save || saving || !dirty) return;
    const text = draft.replace(/\n/g, newline.current);
    if (new Blob([text]).size > maxMarkdownBytes) { setError('Markdown 文件上限为 2 MiB。'); return; }
    setError(''); setSaving(true);
    try { await save(text); drafts.delete(version.id); }
    catch (cause) { setError(describeError(cause)); }
    finally { setSaving(false); }
  }

  return <section className="markdown-preview" aria-label={uiText("Markdown 预览")}>
    <div className="preview-tools markdown-toolbar">
      <div className="markdown-modes" role="group" aria-label={uiText("Markdown 显示模式")}>
        {documentModes.map(([value, label, icon]) => <button type="button" key={value} className="plain"
          aria-pressed={mode === value} onClick={() => chooseMode(value)} disabled={source === undefined}><Icon name={icon} />{label}</button>)}
      </div>
      <div className="markdown-actions">
        {dirty && <><small>{save ? uiText("有未保存的修改") : uiText("文件已更新，可复制此处未保存的修改")}</small><button className="primary" disabled={saving || !save} onClick={() => void persist()}>
          {saving ? uiText("正在保存…") : versioned ? uiText("保存为新版本") : uiText("保存文件")}
        </button></>}
        {!toolsVisible && <button className="plain" onClick={showTools}><Icon name="list" />{uiText("打开大纲")}</button>}
      </div>
    </div>
    {error && <p className="empty-note error" role="alert">{uiText(error)}</p>}
    {source === undefined ? !error && <p className="empty-note" role="status">{uiText("正在读取 Markdown…")}</p> :
      <div className="md-document">
        <div className="md-body">
          {mode === 'reading' && <article className="markdown-content" aria-label={uiText("Markdown 阅读")} ref={reading} onScroll={event => {
            const view = event.currentTarget;
            if (view.scrollHeight > view.clientHeight + 2 && view.scrollHeight - view.clientHeight - view.scrollTop < 3) {
              setPosition(draft.length);
              return;
            }
            const top = view.getBoundingClientRect().top + 38;
            let from = 0;
            for (const heading of view.querySelectorAll<HTMLElement>('[data-md-heading]')) {
              if (heading.getBoundingClientRect().top > top) break;
              from = Number(heading.dataset.mdHeading);
            }
            setPosition(from);
          }}><div><Markdown skipHtml remarkPlugins={[remarkGfm]} components={renderedHeadings}>{draft}</Markdown></div></article>}
          {editorStarted && <DocumentEditor api={editor} source={initialDraft.current ?? source} mode={mode} readOnly={!save || saving}
            onChange={value => {
              setDraft(value);
              if (value === source) drafts.delete(version.id);
              else drafts.set(version.id, value);
            }} onPosition={setPosition} onSelection={onSelection} />}
        </div>
        {inspector && createPortal(<MarkdownOutline headings={headings} current={current} jump={heading => jumpTo(heading.from, true)} />, inspector)}
      </div>}
  </section>;
}
