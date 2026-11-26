import { createElement, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { HTMLAttributes } from 'react';
import Markdown from 'react-markdown';
import type { Components, ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { uiText } from './language.ts';
import type { Language } from './language.ts';
import { markdownHeadings } from './markdown-live.ts';
import { MarkdownOutline } from './markdown-outline.tsx';
import { Icon } from './workspace-chrome.tsx';
import './markdown-preview.css';
import './tutorials.css';

const articles = import.meta.glob<string>('./tutorials/*.md', { eager: true, import: 'default', query: '?raw' });
const screenshots = import.meta.glob<string>('./tutorials/screens/*.webp', { eager: true, import: 'default', query: '?url' });

export const tutorials = [
  { id: "first-project", cover: "template-create", caption: { 'zh-CN': "从空目录开始，找到工作区入口。", en: "Start with an empty folder and get to know your workspace." } },
  { id: "assets", cover: "library-assets", caption: { 'zh-CN': "用一张图片走完整理素材的流程。", en: "Organize and preview an image in your library." } },
  { id: "first-agent", cover: "agent-providers", caption: { 'zh-CN': "选一个供应商，带上素材发出第一条消息。", en: "Choose a provider and send your first message with an attachment." } },
  { id: "ssh", cover: "ssh-add", caption: { 'zh-CN': "用本机客户端管理远程工程。", en: "Browse remote projects from the desktop client." } },
  { id: "shortcuts", cover: "shortcut-menu", caption: { 'zh-CN': "快速切换面板、导入文件和操作选中项。", en: "Switch panes, import files, and manage selections." } },
  { id: "batch", cover: "batch-saved", caption: { 'zh-CN': "自动保存生成资源，按路径更新并查看结果。", en: "Save generated files automatically and update assets by path." } },
  { id: "git", cover: "git-changes", caption: { 'zh-CN': "从暂存文件到查看历史和同步分支。", en: "Stage files, inspect history, and sync branches." } },
  { id: "svn", cover: "svn-changes", caption: { 'zh-CN': "检出工程，按文件提交并检查修订。", en: "Check out a project, commit selected files, and inspect revisions." } },
] as const;

export function tutorialContent(id: string, language: Language) {
  const source = articles['./tutorials/' + id + '.' + language + '.md'];
  return {
    title: source.slice(2, source.indexOf('\n')).trim(),
    source,
    cover: screenshots['./tutorials/screens/' + tutorials.find(item => item.id === id)?.cover + '.webp'],
  };
}

const headingsHtml = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const;

export function TutorialReader({ id, language, onBack }: { id: string; language: Language; onBack(): void }) {
  const { source, title } = tutorialContent(id, language);
  const headings = useMemo(() => markdownHeadings(source), [source]);
  const [active, setActive] = useState(0);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const scroll = useRef<HTMLElement>(null);
  const article = useRef<HTMLElement>(null);
  const jumpedTo = useRef<number>(undefined);
  const anchor = (from: number) => article.current?.querySelector<HTMLElement>('[data-md-heading="' + from + '"]');
  const components: Components = useMemo(() => ({
    ...Object.fromEntries(headingsHtml.map(tag => [tag,
      ({ node, ...props }: HTMLAttributes<HTMLHeadingElement> & ExtraProps) =>
        createElement(tag, { ...props, tabIndex: -1, 'data-md-heading': node?.position?.start.offset }),
    ])),
    img: ({ alt, src }) => {
      const key = typeof src === 'string' ? './tutorials/' + src.replace(/^\.\//, '') : '';
      const url = screenshots[key];
      return url ? <img src={url} alt={alt ?? ''} /> : null;
    },
  }), []);

  useLayoutEffect(() => {
    setActive(0);
    jumpedTo.current = undefined;
    scroll.current?.scrollTo(0, 0);
    article.current?.querySelector('h1')?.focus({ preventScroll: true });
  }, [source]);

  function readPosition() {
    const view = scroll.current;
    if (!view) return;
    if (jumpedTo.current === view.scrollTop) return;
    jumpedTo.current = undefined;
    if (view.scrollHeight - view.clientHeight - view.scrollTop < 2 && view.scrollTop > 0) {
      setActive(headings.at(-1)?.from ?? 0);
      return;
    }
    const threshold = view.getBoundingClientRect().top + 42;
    const current = headings.findLast(({ from }) => (anchor(from)?.getBoundingClientRect().top ?? Infinity) <= threshold);
    setActive(current?.from ?? 0);
  }

  function jump(from: number) {
    const view = scroll.current;
    const target = anchor(from);
    if (!view || !target) return;
    target.focus({ preventScroll: true });
    const offset = target.getBoundingClientRect().top - view.getBoundingClientRect().top;
    view.scrollTo({ top: view.scrollTop + offset - 24, behavior: 'instant' });
    jumpedTo.current = view.scrollTop;
    setActive(from);
  }

  return <div className="home-screen tutorial-screen">
    <header className="home-bar">
      <button className="tutorial-back" type="button" onClick={onBack}>
        <Icon name="arrow" />{uiText('返回主页')}
      </button>
      <strong className="home-bar-title truncate">{title}</strong>
    </header>
    <div className="tutorial-layout">
      <main ref={scroll} className="tutorial-scroll" onScroll={readPosition}>
        <article ref={article} className="markdown-content tutorial-article">
          <div><Markdown skipHtml remarkPlugins={[remarkGfm]} components={components}>{source}</Markdown></div>
        </article>
      </main>
      <aside className="tutorial-outline" data-open={outlineOpen}>
        <button className="tutorial-outline-toggle" type="button" aria-expanded={outlineOpen}
          onClick={() => setOutlineOpen(value => !value)}>
          {uiText('章节大纲')}<Icon name="down" />
        </button>
        <MarkdownOutline headings={headings} current={headings.find(item => item.from === active)}
          jump={heading => jump(heading.from)} />
      </aside>
    </div>
  </div>;
}
