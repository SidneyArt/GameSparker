import { syntaxTree } from '@codemirror/language';
import { Facet, StateField } from '@codemirror/state';
import type { EditorState, Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType } from '@codemirror/view';
import type { DecorationSet, ViewUpdate } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import { GFM, parser } from '@lezer/markdown';
import { defaultUrlTransform } from 'react-markdown';
import { uiText } from './language.ts';

export { GFM };
const markdownParser = parser.configure(GFM);
const headingLevel = (name: string) => Number(/^(?:ATX|Setext)Heading([1-6])$/.exec(name)?.[1]) || 0;
const plainLabel = (value: string) => value.replace(/!?\[([^\]]*)\]\([^\n]*?\)/g, '$1')
  .replace(/(\*\*|__|\*|_|~~|`)(.+?)\1/g, '$2').replace(/\\([\\`*_~[\]])/g, '$1').trim();

export interface MarkdownHeading {
  from: number;
  level: number;
  title: string;
  key: string;
  parent?: MarkdownHeading;
}

export function markdownHeadings(source: string) {
  const rows: MarkdownHeading[] = [];
  const parents: MarkdownHeading[] = [];
  const titles = new Map<string, number>();
  markdownParser.parse(source).iterate({ enter({ name, from, to, node }) {
    const level = headingLevel(name);
    if (!level) return;
    let raw = '';
    let position = from;
    for (const mark of node.getChildren('HeaderMark')) {
      raw += source.slice(position, mark.from);
      position = mark.to;
    }
    raw += source.slice(position, to);
    const title = plainLabel(raw).replace(/\s+/g, ' ') || uiText('未命名章节');
    const signature = level + ':' + title;
    const count = (titles.get(signature) ?? 0) + 1;
    titles.set(signature, count);
    while (parents.length && parents.at(-1)!.level >= level) parents.pop();
    const item = { from, level, title, key: signature + ':' + count, parent: parents.at(-1) };
    rows.push(item);
    parents.push(item);
  } });
  return rows;
}

class SymbolWidget extends WidgetType {
  readonly className: string;
  readonly symbol: string;
  constructor(className: string, symbol = '') { super(); this.className = className; this.symbol = symbol; }
  eq(other: SymbolWidget) { return this.className === other.className && this.symbol === other.symbol; }
  toDOM() {
    const element = document.createElement('span');
    element.className = this.className;
    element.textContent = this.symbol;
    element.setAttribute('aria-hidden', 'true');
    return element;
  }
}

class TaskWidget extends WidgetType {
  readonly checked: boolean;
  constructor(checked: boolean) { super(); this.checked = checked; }
  eq(other: TaskWidget) { return this.checked === other.checked; }
  toDOM(view: EditorView) {
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'md-live-task';
    checkbox.checked = this.checked;
    checkbox.disabled = view.state.readOnly;
    checkbox.setAttribute('aria-label', uiText('切换任务完成状态'));
    checkbox.addEventListener('input', () => {
      if (view.state.readOnly) return;
      const from = view.posAtDOM(checkbox);
      view.dispatch({ changes: { from, to: from + 3, insert: checkbox.checked ? '[x]' : '[ ]' }, userEvent: 'input' });
    });
    return checkbox;
  }
}

class ImageWidget extends WidgetType {
  readonly url: string;
  readonly alt: string;
  constructor(url: string, alt: string) { super(); this.url = url; this.alt = alt; }
  eq(other: ImageWidget) { return this.url === other.url && this.alt === other.alt; }
  toDOM(view: EditorView) {
    const media = document.createElement('img');
    media.className = 'md-live-image';
    media.alt = this.alt;
    media.loading = 'lazy';
    media.addEventListener('load', () => view.requestMeasure(), { once: true });
    media.src = this.url;
    return media;
  }
  ignoreEvent() { return false; }
}

const latent = Decoration.replace({});
const delimiter = Decoration.mark({ class: 'md-live-delimiter' });
const inlineStyles: Readonly<Record<string, string>> = {
  Emphasis: 'md-live-emphasis', StrongEmphasis: 'md-live-strong', Strikethrough: 'md-live-strike',
  InlineCode: 'md-live-inline-code', Autolink: 'md-live-link',
};
const hiddenMarks = new Set(['EmphasisMark', 'StrikethroughMark', 'CodeMark', 'Escape', 'QuoteMark']);
const atSelection = (state: EditorState, from: number, to: number) =>
  state.selection.ranges.some(range => range.from <= to && range.to >= from);

export const markdownCardLayout = Facet.define<boolean, boolean>({ combine: values => values.includes(true) });

// Give live list markers the same column as the markers in the rendered card.
function cardListMarker(view: EditorView, node: SyntaxNode, ranges: Range<Decoration>[]) {
  const { state } = view;
  const line = state.doc.lineAt(node.from);
  if (state.doc.sliceString(line.from, node.from).trim()) return false;
  const trailingSpace = state.doc.sliceString(node.to, line.to).match(/^[ \t]*/)?.[0].length ?? 0;
  const end = node.to + trailingSpace;
  let depth = 0;
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.name === 'BulletList' || parent.name === 'OrderedList') depth++;
  }
  const marker = state.doc.sliceString(node.from, node.to);
  const symbol = node.nextSibling?.name === 'Task' ? '' : /^[-+*]$/.test(marker) ? '•' : marker;
  const active = view.hasFocus && atSelection(state, line.from, end - 1);
  ranges.push(
    Decoration.line({ attributes: { class: 'md-live-card-list', style: `--md-list-depth: ${depth}` } }).range(line.from),
    (active ? Decoration.mark({ class: 'md-live-delimiter md-live-card-marker' })
      : Decoration.replace({ widget: new SymbolWidget('md-live-card-marker', symbol) })).range(line.from, end),
  );
  return true;
}

function inlineDecorations(view: EditorView) {
  const { state } = view;
  const cardLayout = state.facet(markdownCardLayout);
  const ranges: Range<Decoration>[] = [];
  const from = view.viewport.from;
  const to = view.viewport.to;
  const decorate = (start: number, end: number, widget?: WidgetType) => {
    if (start >= end) return;
    const close = view.hasFocus && atSelection(state, start - 1, end + 1);
    ranges.push((close ? delimiter : widget ? Decoration.replace({ widget }) : latent).range(start, end));
  };
  const lineStyle = (position: number, className: string) => {
    ranges.push(Decoration.line({ class: className }).range(state.doc.lineAt(position).from));
  };
  syntaxTree(state).iterate({ from, to, enter({ name, from: start, to: end, node }) {
    const level = headingLevel(name);
    if (level) lineStyle(start, 'md-live-h' + level);
    const style = inlineStyles[name];
    if (style && end > start) ranges.push(Decoration.mark({ class: style }).range(start, end));
    if (name === 'HeaderMark' || name === 'QuoteMark') {
      if (name === 'QuoteMark') lineStyle(start, 'md-live-blockquote');
      const whitespace = state.doc.sliceString(end, end + 1);
      decorate(start, end + Number(whitespace === ' '));
    } else if (name === 'HorizontalRule') {
      decorate(start, end, new SymbolWidget('md-live-rule'));
    } else if (name === 'TaskMarker') {
      decorate(start, end, new TaskWidget(/x/i.test(state.doc.sliceString(start, end))));
    } else if (name === 'ListMark') {
      if (cardLayout && cardListMarker(view, node, ranges)) return;
      if (/^[-+*]$/.test(state.doc.sliceString(start, end))) {
        decorate(start, end, node.nextSibling?.name === 'Task' ? undefined : new SymbolWidget('md-live-bullet', '•'));
      }
    } else if (name === 'Link' || name === 'Image') {
      const [open, close] = node.getChildren('LinkMark');
      if (!open || !close) return;
      const url = node.getChild('URL');
      if (name === 'Image' && url && !(view.hasFocus && atSelection(state, start - 1, end + 1))) {
        const src = defaultUrlTransform(state.doc.sliceString(url.from, url.to).replace(/^<|>$/g, ''));
        if (src) {
          ranges.push(Decoration.replace({ widget: new ImageWidget(src, plainLabel(state.doc.sliceString(open.to, close.from))) }).range(start, end));
          return false;
        }
      }
      if (close.from > open.to) ranges.push(Decoration.mark({ class: 'md-live-link' }).range(open.to, close.from));
      decorate(open.from, open.to);
      decorate(close.from, end);
      // Interpret inline formatting in the label, while hiding the destination together with its delimiters.
    } else if (name === 'FencedCode' || name === 'CodeBlock') {
      const first = state.doc.lineAt(Math.max(start, from)).number;
      const last = state.doc.lineAt(Math.min(end, to)).number;
      for (let line = first; line <= last; line++) lineStyle(state.doc.line(line).from, 'md-live-code-block');
    } else if (hiddenMarks.has(name)) {
      decorate(start, name === 'Escape' ? Math.min(start + 1, end) : end);
    }
  } });
  return Decoration.set(ranges, true);
}

const liveInline = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = inlineDecorations(view); }
  update(update: ViewUpdate) {
    if (update.docChanged || update.selectionSet || update.viewportChanged || update.focusChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
      this.decorations = inlineDecorations(update.view);
    }
  }
}, { decorations: value => value.decorations });

class TableWidget extends WidgetType {
  readonly rows: { text: string; position: number }[][];
  constructor(rows: TableWidget['rows']) { super(); this.rows = rows; }
  eq(other: TableWidget) { return JSON.stringify(this.rows) === JSON.stringify(other.rows); }
  toDOM(view: EditorView) {
    const wrapper = document.createElement('div');
    wrapper.className = 'md-live-table';
    const table = document.createElement('table');
    const head = table.createTHead();
    const body = table.createTBody();
    this.rows.forEach((row, index) => {
      const tr = (index === 0 ? head : body).insertRow();
      for (const cell of row) {
        const td = document.createElement(index === 0 ? 'th' : 'td');
        td.textContent = cell.text;
        td.dataset.sourceOffset = String(cell.position);
        tr.append(td);
      }
    });
    wrapper.addEventListener('mousedown', event => {
      const cell = (event.target as Element).closest<HTMLElement>('[data-source-offset]');
      if (!cell) return;
      event.preventDefault();
      view.dispatch({ selection: { anchor: Number(cell.dataset.sourceOffset) } });
      view.focus();
    });
    wrapper.append(table);
    return wrapper;
  }
}

function tablesIn(state: EditorState) {
  const ranges: Range<Decoration>[] = [];
  syntaxTree(state).iterate({ enter({ name, from, to, node }) {
    if (name !== 'Table') return;
    if (atSelection(state, from, to) || state.doc.lineAt(from).from !== from || state.doc.lineAt(to).number - state.doc.lineAt(from).number > 80) return false;
    const rows = [node.getChild('TableHeader'), ...node.getChildren('TableRow')].flatMap(row => row
      ? [row.getChildren('TableCell').map(cell => ({ position: cell.from, text: plainLabel(state.doc.sliceString(cell.from, cell.to)) }))] : []);
    ranges.push(Decoration.replace({ block: true, widget: new TableWidget(rows) }).range(from, to));
    return false;
  } });
  return Decoration.set(ranges, true);
}

const liveTables = StateField.define<DecorationSet>({
  create: tablesIn,
  update(value, transaction) {
    return transaction.docChanged || transaction.selection || syntaxTree(transaction.startState) !== syntaxTree(transaction.state)
      ? tablesIn(transaction.state) : value;
  },
  provide: field => EditorView.decorations.from(field),
});

export const markdownLive = [liveInline, liveTables];
