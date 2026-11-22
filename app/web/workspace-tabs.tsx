import { useLayoutEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { browserTabLabel } from './html-browser.tsx';
import { useTabStripDrag } from './tab-strip-drag.ts';
import { Icon, ToolPopover, type IconName } from './workspace-chrome.tsx';
import { otherSide, type Side, type WorkspaceLayout } from './workspace-layout.ts';

const labels: Record<string, string> = { agent: 'Agent', assets: '资产', versions: '版本管理' };
const icons: Record<string, IconName> = { agent: 'agent', assets: 'image', versions: 'branch' };
const dragType = 'application/x-gamesparker-workspace-tab';
export function WorkspaceTabs({ layout, side, compact, online, focus, select, move, split, dragging, onDragTab, create, createTerminal, close, search }: {
  layout: WorkspaceLayout; side: Side; compact: boolean; online: boolean; search?: ReactNode;
  focus(side: Side): void; select(id: string): void; move(id: string, side: Side, before?: string): void;
  split?(id: string, side: Side): void; dragging: boolean; onDragTab(): void;
  create(side: Side): void; createTerminal?(side: Side): void; close(id: string): void;
}) {
  const drag = useTabStripDrag(dragType, (id, before) => move(id, side, before));
  const { strip, insertion } = drag;
  const group = layout[side], name = side === 'left' ? '左栏' : '右栏';
  const shown = !compact || layout.focus === side;
  const other = otherSide(side);
  const showSplitTargets = dragging && split && group.ids.length > 1;
  useLayoutEffect(() => {
    if (shown) strip.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [shown, group.active, group.ids]);
  return <header className="topbar pane-tabbar" data-side={side} hidden={!shown} aria-label={name + '工具栏'}>
    {compact && <button type="button" className="pane-switch" aria-label={'切换到' + (other === 'left' ? '左栏' : '右栏')}
      onClick={() => focus(other)}><Icon name="split" />{name}</button>}
    <nav className="workspace-tabs" aria-label={name + '工作区页面'}>
      {showSplitTargets && <TabSplitTarget side="left" onDrop={split} />}
      <div className="workspace-tab-area" {...drag.target}>
        <div className="tabstrip" ref={strip}>{group.ids.map(id => {
          const terminal = layout.terminals.find(tab => tab.id === id);
          const browser = layout.browsers.find(tab => tab.id === id);
          const title = terminal?.title ?? (browser ? browserTabLabel(browser) : labels[id]);
          const closable = Boolean(terminal || browser);
          const icon = terminal ? 'terminal' : icons[id] ?? 'globe';
          return <div key={id} draggable className="workspace-tab tab-item" data-active={group.active === id} data-tab-id={id}
            onDragStart={event => { drag.start(event, id); onDragTab(); }} onAuxClick={event => {
              if (closable && event.button === 1) { event.preventDefault(); close(id); }
            }}>
            <button type="button" aria-current={group.active === id ? 'page' : undefined} title={title} aria-label={title} onClick={() => select(id)}
              onKeyDown={event => {
                if (!event.altKey || !event.shiftKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
                event.preventDefault();
                const index = group.ids.indexOf(id), left = event.key === 'ArrowLeft';
                if (left && index === 0 || !left && index === group.ids.length - 1) {
                  if (split) split(id, left ? 'left' : 'right');
                  else move(id, other);
                }
                else move(id, side, group.ids[index + (left ? -1 : 2)]);
              }}><Icon name={icon} /><span className="truncate">{title}</span></button>
            {closable && <button type="button" draggable={false} className="tab-close" title={terminal ? '关闭终端' : '关闭浏览器页'}
              aria-label={'关闭 ' + title} onClick={() => close(id)}><Icon name="close" /></button>}
          </div>;
        })}</div>
        {online && <ToolPopover label="" title={name + '添加标签'} icon="plus">{dismiss => <>
          <button onClick={() => { dismiss(); create(side); }}><Icon name="globe" />新建浏览器页</button>
          {createTerminal && <button onClick={() => { dismiss(); createTerminal(side); }}><Icon name="terminal" />新建终端</button>}
        </>
        }</ToolPopover>}
        {insertion !== undefined && <i className="workspace-tab-insertion" aria-hidden="true" style={{ left: insertion }} />}
      </div>
      {showSplitTargets && <TabSplitTarget side="right" onDrop={split} />}
      {search}
    </nav>
  </header>;
}

function TabSplitTarget({ side, onDrop }: { side: Side; onDrop(id: string, side: Side): void }) {
  const [over, setOver] = useState(false);
  const label = side === 'left' ? '左侧分屏' : '右侧分屏';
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
