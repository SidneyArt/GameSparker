import { useLayoutEffect, useRef, useState } from 'react';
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
  const [entry, setEntry] = useState<HomeEntry>();
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);

  return <div className="home-screen">
    <header className="home-bar">
      <strong className="home-bar-title">{uiText('主页')}</strong>
    </header>
    <main className="home-main">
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
        <section aria-labelledby="version-tutorial"><h2 id="version-tutorial">{uiText('教程')}</h2>
          <details><summary>{uiText('常用快捷键')}</summary>
            <p>{uiText('在资源库中，Ctrl+C 复制选中文件，Ctrl+Shift+C 复制工程相对路径，Ctrl+V 粘贴到当前文件夹。Ctrl+A 全选当前显示的资源，Ctrl+D 创建副本，F2 重命名，Delete 删除。')}</p>
            <p>{uiText('Ctrl+Shift+E 打开资源库，Ctrl+Shift+G 打开版本管理。Ctrl+Tab 和 Ctrl+Shift+Tab 切换当前面板的页签，Ctrl+W 关闭当前页签。F1 打开帮助，Ctrl+, 打开设置。')}</p>
            <p>{uiText('Ctrl+I 导入文件，Ctrl+K 搜索资源，F5 刷新资源库。Enter 打开选中的资源，预览时用左右方向键切换，Esc 返回。Ctrl+Enter 提交已暂存或勾选的改动。')}</p>
          </details>
          <details><summary>{uiText('用 Agent 批量整理资源')}</summary>
            <p>{uiText('先看效果时，可以说「生成三张道具图标，先只预览」。下一轮可以直接说「把前两张存到 icons/items/，第三张再调亮一点」。')}</p>
            <p>{uiText('目标已经确定时，可以说「生成三份关卡说明，全部存到 docs/levels/」或「用这版替换 docs/levels/intro.md」。')}</p>
            <p>{uiText('使用 Git 的工程可以继续说「只暂存并提交刚保存的三个文件，提交说明写‘补充关卡说明’」。')}</p>
          </details>
          <details><summary>Git · 文件、提交与分支</summary>
            <p>新建目录工程，在「版本管理」中选择 Git。已有仓库先查看文件状态，新目录选择「初始化仓库」。</p>
            <p>更改列表自动更新。点击文件查看差异，用右侧的 + 暂存，填写说明后提交。提交历史可展开查看每批文件，右键可定位。「取消暂存」保留工作区修改。首次提交前请在执行主机配置 Git 用户名和邮箱。</p>
            <p>在「提交历史」复制哈希，用「回退提交」生成反向提交。创建分支会同时切换到新分支。新仓库先添加远端 origin，然后首次推送当前分支。已有上游的分支可以直接拉取和推送。</p>
          </details>
          <details><summary>SVN · 工作副本与修订</summary>
            <p>新建工程或进入连接设置，填写仓库或 trunk 的 URL，选择空目录检出，也可绑定相同 URL 的工作副本。凭据由执行主机的 SVN 客户端管理。</p>
            <p>工作副本会自动检测更改。勾选本次要提交的文件，填写说明后提交。新目录旁的 + 可展开管理其中的文件。点击文件查看差异，展开历史修订可查看这次提交的文件。</p>
            <p>回退时填写历史中的修订号，反向合并后检查并提交。创建分支前请在仓库根建立 branches 目录，从干净的工作副本创建分支，再用新工程检出对应的分支 URL。</p>
          </details>
        </section>

      </div>
    </main>
    {entry && <EntryDetails entry={entry} onClose={() => setEntry(undefined)} />}
  </div>;
}
