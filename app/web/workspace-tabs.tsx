import { uiText } from './language.ts';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { browserTabLabel } from './html-browser.tsx';
import { useTabStripDrag } from './tab-strip-drag.ts';
import { Icon, ToolPopover, type IconName } from './workspace-chrome.tsx';
import { fixedTabs, otherSide, type Side, type WorkspaceLayout } from './workspace-layout.ts';
import { ContextMenu } from './asset-context-menu.tsx';
import { batchTabMenu, opensTabMenu, tabMenuRequest, type TabMenuRequest } from './tab-context-menu.ts';

const labels: Record<string, string> = { agent: 'Agent', assets: '资产库', versions: '版本管理' };
const icons: Record<string, IconName> = { agent: 'agent', assets: 'image', versions: 'branch' };
const dragType = 'application/x-gamesparker-workspace-tab';
export function WorkspaceTabs({ layout, side, compact, online, focus, select, move, split, dragging, onDragTab, create, createTerminal, close, reopen, desktopPresentation }: {
  layout: WorkspaceLayout; side: Side; compact: boolean; online: boolean;
  focus(side: Side): void; select(id: string): void; move(id: string, side: Side, before?: string): void;
  split?(id: string, side: Side): void; dragging: boolean; onDragTab(): void;
  create?(side: Side): void; createTerminal?(side: Side): void; close(ids: string[]): void; reopen(id: string, side: Side): void;
  desktopPresentation?: boolean;
}) {
  const drag = useTabStripDrag(dragType, (id, before) => move(id, side, before));
  const { strip, insertion } = drag;
  const group = layout[side], name = side === 'left' ? uiText('左栏') : uiText('右栏');
  const [menu, setMenu] = useState<TabMenuRequest>();
  const closed = fixedTabs.filter(id => !layout.left.ids.includes(id) && !layout.right.ids.includes(id));
  const shown = !compact || layout.focus === side;
  const other = otherSide(side);
  const showSplitTargets = dragging && split && group.ids.length > 1;
  const hover = useRef<{ id: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  function clearBoardHover() {
    if (hover.current) clearTimeout(hover.current.timer);
    hover.current = null;
  }
  useEffect(() => {
    document.addEventListener('dragend', clearBoardHover);
    document.addEventListener('drop', clearBoardHover);
    return () => {
      clearBoardHover();
      document.removeEventListener('dragend', clearBoardHover);
      document.removeEventListener('drop', clearBoardHover);
    };
  }, []);
  useLayoutEffect(() => {
    if (shown) strip.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [shown, group.active, group.ids]);
  useEffect(() => {
    if (!shown || (menu && !group.ids.includes(menu.id))) setMenu(undefined);
  }, [shown, group.ids, menu]);
  return <header className="topbar pane-tabbar" data-side={side} hidden={!shown} aria-label={name + uiText("工具栏")}>
    {compact && <button type="button" className="pane-switch" aria-label={uiText("切换到") + (other === 'left' ? uiText("左栏") : uiText("右栏"))}
      onClick={() => focus(other)}><Icon name="split" />{name}</button>}
    <nav className="workspace-tabs" aria-label={name + uiText("工作区页面")}>
      {showSplitTargets && <TabSplitTarget side="left" onDrop={split} />}
      <div className="workspace-tab-area" {...drag.target}>
        <div className="tabstrip" ref={strip}>{group.ids.map(id => {
          const terminal = layout.terminals.find(tab => tab.id === id);
          const browser = layout.browsers.find(tab => tab.id === id);
          const board = layout.whiteboards.find(tab => tab.id === id);
          const title = board?.title ?? terminal?.title ?? (browser ? browserTabLabel(browser) : uiText(labels[id] ?? ''));
          const closable = Boolean(terminal || browser || board);
          const icon = board ? 'whiteboard' : terminal ? 'terminal' : icons[id] ?? 'globe';
          return <div key={id} draggable className="workspace-tab tab-item" data-active={group.active === id} data-tab-id={id}
            onContextMenu={event => setMenu(tabMenuRequest(event, id))}
            onDragOver={event => {
              if (!board || group.active === id || !event.dataTransfer.types.some(type => type === 'application/x-gamesparker-ref' || type === 'Files')) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = 'copy';
              if (hover.current?.id === id) return;
              clearBoardHover();
              hover.current = { id, timer: setTimeout(() => { clearBoardHover(); select(id); }, 350) };
            }}
            onDragLeave={event => {
              if (hover.current?.id === id && (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget))) clearBoardHover();
            }}
            onDragStart={event => { drag.start(event, id); onDragTab(); }} onAuxClick={event => {
              if (closable && event.button === 1) { event.preventDefault(); close([id]); }
            }}>
            <button type="button" aria-current={group.active === id ? 'page' : undefined} title={title} aria-label={title} onClick={() => select(id)}
              aria-haspopup="menu"
              onKeyDown={event => {
                if (opensTabMenu(event)) { setMenu(tabMenuRequest(event, id)); return; }
                if (!event.altKey || !event.shiftKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
                event.preventDefault();
                const index = group.ids.indexOf(id), left = event.key === 'ArrowLeft';
                if (left && index === 0 || !left && index === group.ids.length - 1) {
                  if (split) split(id, left ? 'left' : 'right');
                  else move(id, other);
                }
                else move(id, side, group.ids[index + (left ? -1 : 2)]);
              }}><Icon name={icon} /><span className="truncate">{title}</span></button>
            {closable && <button type="button" draggable={false} className="tab-close" title={board ? uiText("关闭白板") : terminal ? uiText("关闭终端") : uiText("关闭浏览器页")}
              aria-label={uiText("关闭 ") + title} onClick={() => close([id])}><Icon name="close" /></button>}
            {shown && menu?.id === id && <ContextMenu className="tab-context-menu" name={title} request={menu}
              items={batchTabMenu(group.ids, id, close)} onClose={() => setMenu(current => current === menu ? undefined : current)} />}
          </div>;
        })}</div>
        {(online && (create || createTerminal) || closed.length > 0) && <ToolPopover label="" title={name + uiText("添加标签")} icon="plus">{dismiss => <>
          {closed.map(id => <button key={id} onClick={() => { dismiss(); reopen(id, side); }}><Icon name={icons[id]} />{uiText(labels[id])}</button>)}
          {online && create && <button onClick={() => { dismiss(); create(side); }}><Icon name="globe" />{uiText("新建浏览器页")}</button>}
          {(createTerminal || desktopPresentation) && <button disabled={!createTerminal} onClick={() => { dismiss(); createTerminal?.(side); }}><Icon name="terminal" />{uiText("新建终端")}</button>}
        </>
        }</ToolPopover>}
        {insertion !== undefined && <i className="workspace-tab-insertion" aria-hidden="true" style={{ left: insertion }} />}
      </div>
      {showSplitTargets && <TabSplitTarget side="right" onDrop={split} />}
    </nav>
  </header>;
}

function TabSplitTarget({ side, onDrop }: { side: Side; onDrop(id: string, side: Side): void }) {
  const [over, setOver] = useState(false);
  const label = side === 'left' ? uiText('左侧分屏') : uiText('右侧分屏');
  return <div className="workspace-tab-split" data-side={side} data-over={over} title={label} aria-hidden="true"
    onDragOver={event => {
      if (!event.dataTransfer.types.includes(dragType)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      setOver(true);
    }} onDragLeave={() => setOver(false)} onDrop={event => {
      const id = event.dataTransfer.getData(dragType);
      if (!id) return;
      event.preventDefault();
      onDrop(id, side);
    }}>
    <Icon name="split" /><span>{label}</span>
  </div>;
}
