import { useLayoutEffect, useRef, useState } from 'react';
import { uiText, useLanguage } from './language.ts';
import { Icon } from './workspace-chrome.tsx';
import { TutorialReader, tutorialContent, tutorials } from './tutorials.tsx';
import type { ProjectTemplate } from './project-create.tsx';
import pixelFarm from './home-art/pixel-farm.webp';
import realisticInterior from './home-art/realistic-interior.webp';
import cartoonMatch from './home-art/cartoon-match.webp';
import './home.css';

export const homeTemplates = [
  {
    id: 'pixel-farm',
    title: '像素农场',
    caption: '2D 像素 · 休闲种田',
    cover: pixelFarm,
    description: '种植作物，把收获的菜筐搬到红房子出售，买种子和开垦新地。',
  },
  {
    id: 'realistic-interior',
    title: '窗畔晨昏',
    caption: '3D 写实 · 家居互动',
    cover: realisticInterior,
    description: '在随时间渐变的客厅里切换灯光，摆放家具，调整标题和时钟。',
  },
  {
    id: 'cartoon-match',
    title: '糖果三消',
    caption: '欧美卡通 · 三消解谜',
    cover: cartoonMatch,
    description: '在竖屏 6×6 棋盘上交换糖果，连锁得分，触发小熊的四种动作。',
  },
] as const;

export function HomeScreen({ create, createTemplate, openTemplate, desktopPresentation }: {
  create?: () => void;
  createTemplate?: (template: ProjectTemplate) => void;
  openTemplate?: (template: ProjectTemplate) => void;
  desktopPresentation?: boolean;
}) {
  const language = useLanguage();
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
            <h1 ref={heading} tabIndex={-1}>{uiText('从模板开始创作')}</h1>
          </div>
          {(create || desktopPresentation) && <button type="button" className="home-create" disabled={!create}
            title={!create ? uiText('请使用 Windows 客户端') : undefined} onClick={create}><Icon name="plus" />{uiText('新建工程')}</button>}
        </div>
        <section aria-labelledby="home-templates">
          <h2 id="home-templates">{uiText('模板工程')}</h2>
          <div className="home-grid">
            {homeTemplates.map(example => <button key={example.id} type="button" className="home-example" aria-haspopup={createTemplate ? 'dialog' : undefined}
              disabled={!createTemplate && !openTemplate} onClick={() => (openTemplate ?? createTemplate)?.(example)}>
              <img src={example.cover} alt="" width="1280" height="740" />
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
              return <button key={id} type="button" className="home-example home-tutorial-card" data-tutorial={id}
                onClick={() => {
                  homePosition.current = { id, scroll: homeScroll.current?.scrollTop ?? 0 };
                  setTutorial(id);
                }}>
                <span className="home-tutorial-cover" aria-hidden="true"><img src={cover} alt="" loading="lazy" /></span>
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
  </div>;
}
