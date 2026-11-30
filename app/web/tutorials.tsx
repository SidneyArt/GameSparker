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
  { id: "first-project", cover: "farm-fishing", caption: { 'zh-CN': "从模板创建像素农场，解锁设施并体验钓鱼。", en: "Create Pixel Farm, unlock facilities, and try fishing." } },
  { id: "assets", cover: "library-assets", caption: { 'zh-CN': "导入、筛选和预览农场图集。", en: "Import, filter, and preview the farm’s atlases." } },
  { id: "first-agent", cover: "agent-reference", caption: { 'zh-CN': "配置供应商，带上农具图集发出第一条消息。", en: "Set up a provider and attach the farm atlas to your first message." } },
  { id: "ssh", cover: "ssh-management", caption: { 'zh-CN': "在 SSH 主机上打开或创建像素农场。", en: "Open or create Pixel Farm on an SSH host." } },
  { id: "shortcuts", cover: "shortcut-menu", caption: { 'zh-CN': "用快捷键搜索、预览和复制图集。", en: "Search for, preview, and duplicate a farm atlas with shortcuts." } },
  { id: "batch", cover: "batch-saved", caption: { 'zh-CN': "从图集提取三个道具图标，一次保存。", en: "Extract three farm item icons and save them together." } },
  { id: "git", cover: "git-changes", caption: { 'zh-CN': "暂存农场游玩说明，提交并查看历史。", en: "Stage and commit the farm guide, then inspect its history." } },
  { id: "svn", cover: "svn-changes", caption: { 'zh-CN': "在农场工作副本里勾选文件并提交。", en: "Select and commit files in a farm working copy." } },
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
