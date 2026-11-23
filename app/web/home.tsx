import { useLayoutEffect, useRef, useState } from 'react';
import { Brand } from './brand.tsx';
import { uiText } from './language.ts';
import { Icon } from './workspace-chrome.tsx';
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

const tutorials = [
  {
    title: '导入与预览素材',
    caption: '从本地文件到资产库',
    icon: 'image',
    steps: [
      '在工作区右侧打开「资产」，点击「导入素材」，也可以把文件拖进资源列表。',
      '双击一张图片或一个 3D 模型查看预览。',
      '使用颜色、尺寸或类型筛选素材，或按名称搜索。',
    ],
  },
  {
    title: '用 Agent 制作网页游戏',
    caption: '生成 HTML 并打开试玩',
    icon: 'agent',
    steps: [
      '在「Agent」里新建会话，选一个可用模型，描述玩法和想用的素材。',
      'Agent 返回 HTML 后，点击「试玩」。在预览工具栏切换设备尺寸，检查画面和操作。',
      '满意后点击「保存到资源库」。',
    ],
  },
  {
    title: '检查 3D 模型',
    caption: '查看材质、线框和尺寸',
    icon: 'box',
    steps: [
      '双击资产库中的 3D 模型。拖动旋转，滚轮缩放。',
      '在视口工具栏打开「叠加线框」，在材质上查看模型的三角面。',
      '打开「两点测量」，在模型上依次点击两个点查看距离。',
    ],
  },
] as const;

type HomeEntry = typeof examples[number] | typeof tutorials[number];

function EntryDetails({ entry, onClose }: { entry: HomeEntry; onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="modal home-entry-dialog" aria-labelledby="home-entry-title" onClose={onClose}>
    <header>
      <h2 id="home-entry-title">{uiText(entry.title)}</h2>
      <form method="dialog"><button type="submit" className="home-close" aria-label={uiText("关闭")}><Icon name="close" /></button></form>
    </header>
    {'cover' in entry ? <>
      <img src={entry.cover} alt="" />
      <p>{uiText(entry.description)}</p>
      <p className="home-entry-availability">{uiText('示例工程尚未接入。')}</p>
    </> : <ol>{entry.steps.map(step => <li key={step}>{uiText(step)}</li>)}</ol>}
  </dialog>;
}

export function HomeScreen({ create, returnToWorkspace }: { create?: () => void; returnToWorkspace(): void }) {
  const [entry, setEntry] = useState<HomeEntry>();
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);

  return <div className="home-screen">
    <header className="home-bar">
      <Brand name />
      <button type="button" className="home-nav" onClick={returnToWorkspace}>
        <Icon name="arrow" className="back-arrow" />{uiText('返回工作区')}
      </button>
    </header>
    <main className="home-main">
      <div className="home-content">
        <div className="home-intro">
          <div>
            <h1 ref={heading} tabIndex={-1}>{uiText('从示例开始创作')}</h1>
            <p>{uiText('浏览不同风格的示例，或跟着教程熟悉工作区。')}</p>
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
            {tutorials.map(tutorial => <button key={tutorial.title} type="button" className="home-tutorial" aria-haspopup="dialog" onClick={() => setEntry(tutorial)}>
              <span className="home-tutorial-icon"><Icon name={tutorial.icon} /></span>
              <span><strong>{uiText(tutorial.title)}</strong><small>{uiText(tutorial.caption)}</small></span>
              <Icon name="arrow" />
            </button>)}
          </div>
        </section>
      </div>
    </main>
    {entry && <EntryDetails entry={entry} onClose={() => setEntry(undefined)} />}
  </div>;
}
