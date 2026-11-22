import { uiText } from './language.ts';
import { memo, useLayoutEffect, useRef } from 'react';
import type { EditorView } from '@codemirror/view';
import type { Root } from 'hast';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { DocumentEditor } from './markdown-preview.tsx';

function preserveBlockSpacing() {
  return (tree: Root) => {
    let previousEnd = 0;
    for (const block of tree.children) {
      if (block.type !== 'element' || !block.position) continue;
      const blankLines = block.position.start.line - previousEnd - 1;
      if (blankLines > 0) block.properties.style = `--wb-md-blank-lines: ${blankLines}`;
      previousEnd = block.position.end.line;
    }
  };
}

export const BoardMarkdown = memo(function BoardMarkdown({ text }: { text: string }) {
  return <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={[preserveBlockSpacing]} skipHtml components={{
    a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>,
  }}>{text}</Markdown>;
});

export function BoardTextEditor({ text, onChange, finish, onBlur }: {
  text: string; onChange(text: string): void; finish(): void; onBlur(): void;
}) {
  const initial = useRef(text);
  const view = useRef<EditorView>(null);
  useLayoutEffect(() => { view.current?.focus(); }, []);
  useLayoutEffect(() => {
    const editor = view.current;
    if (editor && editor.state.doc.toString() !== text) {
      editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: text } });
    }
  }, [text]);
  return <div className="wb-live" data-wb-ui onBlur={e => {
    if (!e.currentTarget.contains(e.relatedTarget)) onBlur();
  }} onKeyDownCapture={e => {
    if (!e.nativeEvent.isComposing && (e.key === 'Escape' || e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
      e.preventDefault(); e.stopPropagation(); finish();
    }
  }}>
    <DocumentEditor api={view} source={initial.current} mode="live" readOnly={false} label={uiText("编辑文字节点")} cardLayout
      onPosition={() => { }} onChange={value => { if (value !== text) onChange(value); }} />
  </div>;
}
