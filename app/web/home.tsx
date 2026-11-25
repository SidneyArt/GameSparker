import { useLayoutEffect, useRef, useState } from 'react';
import { uiText, useLanguage } from './language.ts';
import { Icon } from './workspace-chrome.tsx';
import { TutorialReader, tutorialContent, tutorials } from './tutorials.tsx';
import pixelFarm from './home-art/pixel-farm.webp';
import realisticInterior from './home-art/realistic-interior.webp';
import cartoonMatch from './home-art/cartoon-match.webp';
import './home.css';

const examples = [
  {
    title: '像素田园',
    caption: '2D 像素 · 休闲种田',
    cover: pixelFarm,
    description: '在像素农场播种、灌溉和收获，随着季节变化布置自己的田园。',
  },
  {
    title: '写实家居',
    caption: '3D 写实 · 家居互动',
    cover: realisticInterior,
    description: '在写实室内场景放置家具，检查材质、灯光和不同视角下的效果。',
  },
  {
    title: '卡通消消乐',
    caption: '欧美卡通 · 三消解谜',
    cover: cartoonMatch,
    description: '交换相邻棋子完成三消，通过连锁消除和特殊棋子达成关卡目标。',
  },
] as const;

type HomeEntry = typeof examples[number];

function EntryDetails({ entry, onClose }: { entry: HomeEntry; onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="modal home-entry-dialog" aria-labelledby="home-entry-title" onClose={onClose}>
    <header>
      <h2 id="home-entry-title">{uiText(entry.title)}</h2>
      <form method="dialog"><button type="submit" className="home-close" aria-label={uiText("关闭")}><Icon name="close" /></button></form>
    </header>
    <>
      <img src={entry.cover} alt="" />
      <p>{uiText(entry.description)}</p>
      <p className="home-entry-availability">{uiText('示例工程尚未接入。')}</p>
    </>
  </dialog>;
}

export function HomeScreen({ create }: { create?: () => void }) {
  const language = useLanguage();
  const [entry, setEntry] = useState<HomeEntry>();
  const [tutorial, setTutorial] = useState<string>();
  const heading = useRef<HTMLHeadingElement>(null);
  const homeScroll = useRef<HTMLElement>(null);
  const homePosition = useRef<{ id: string; scroll: number }>(undefined);
  useLayoutEffect(() => {
    if (tutorial) return;
    const position = homePosition.current;
    if (position) {
      homeScroll.current?.scrollTo(0, position.scroll);
      homeScroll.current?.querySelector<HTMLElement>('[data-tutorial="' + position.id + '"]')?.focus({ preventScroll: true });
    } else heading.current?.focus({ preventScroll: true });
  }, [tutorial]);

  if (tutorial) return <TutorialReader key={tutorial} id={tutorial} language={language} onBack={() => setTutorial(undefined)} />;

  return <div className="home-screen">
    <header className="home-bar">
      <strong className="home-bar-title">{uiText('主页')}</strong>
    </header>
    <main className="home-main" ref={homeScroll}>
      <div className="home-content">
        <div className="home-intro">
          <div>
            <h1 ref={heading} tabIndex={-1}>{uiText('从示例开始创作')}</h1>
          </div>
          {create && <button type="button" className="home-create" onClick={create}><Icon name="plus" />{uiText('新建工程')}</button>}
        </div>
        <section aria-labelledby="home-examples">
          <h2 id="home-examples">{uiText('示例工程')}</h2>
          <div className="home-grid">
            {examples.map(example => <button key={example.title} type="button" className="home-example" aria-haspopup="dialog" onClick={() => setEntry(example)}>
              <img src={example.cover} alt="" width="800" height="533" />
              <span className="home-example-label">
                <span><strong>{uiText(example.title)}</strong><small>{uiText(example.caption)}</small></span>
                <Icon name="arrow" />
              </span>
            </button>)}
          </div>
        </section>
        <section aria-labelledby="home-tutorials">
          <h2 id="home-tutorials">{uiText('教程')}</h2>
          <div className="home-grid">
            {tutorials.map(({ id, caption }) => {
              const { cover, title } = tutorialContent(id, language);
              return <button key={id} type="button" className="home-example" data-tutorial={id}
                onClick={() => {
                  homePosition.current = { id, scroll: homeScroll.current?.scrollTop ?? 0 };
                  setTutorial(id);
                }}>
                <img src={cover} alt="" width="900" height="520" loading="lazy" />
                <span className="home-example-label">
                  <span><strong>{title}</strong><small>{caption[language]}</small></span>
                  <Icon name="arrow" />
                </span>
              </button>;
            })}
          </div>
        </section>

      </div>
    </main>
    {entry && <EntryDetails entry={entry} onClose={() => setEntry(undefined)} />}
  </div>;
}
