import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { DragEvent, ReactNode } from 'react';
import { browserTabLabel } from './html-browser.tsx';
import { Icon, ToolPopover, type IconName } from './workspace-chrome.tsx';
import type { Side, WorkspaceLayout } from './workspace-layout.ts';

const labels: Record<string, string> = { agent: 'Agent', assets: '资产', versions: '版本管理' };
const icons: Record<string, IconName> = { agent: 'agent', assets: 'image', versions: 'branch' };
const dragType = 'application/x-gamesparker-workspace-tab';
export function WorkspaceTabs({ layout, side, compact, online, focus, select, move, create, close, search }: {
  layout: WorkspaceLayout; side: Side; compact: boolean; online: boolean; search?: ReactNode;
  focus(side: Side): void; select(id: string): void; move(id: string, side: Side, before?: string): void;
  create(side: Side): void; close(id: string): void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const [insertion, setInsertion] = useState<number>();
  const group = layout[side], name = side === 'left' ? '左栏' : '右栏';
  const shown = !compact || layout.focus === side;
  const other = side === 'left' ? 'right' : 'left';
  const label = (id: string) => labels[id] ?? browserTabLabel(layout.browsers.find(item => item.id === id)!);
  useLayoutEffect(() => {
    if (shown) strip.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [shown, group.active, group.ids]);
  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.deltaX || el.scrollWidth <= el.clientWidth) return;
      event.preventDefault(); el.scrollLeft += event.deltaY * (event.deltaMode === 1 ? 24 : 1);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    const clear = () => setInsertion(undefined);
    document.addEventListener('dragend', clear);
    return () => {
      el.removeEventListener('wheel', wheel);
      document.removeEventListener('dragend', clear);
    };
  }, []);
  function placement(event: DragEvent<HTMLDivElement>, scrolling: boolean) {
    const el = strip.current!;
    const box = el.getBoundingClientRect();
    if (scrolling && el.scrollWidth > el.clientWidth) {
      if (event.clientX < box.left + 18) el.scrollLeft -= 10;
      if (event.clientX > box.right - 18) el.scrollLeft += 10;
    }
    const tabs = [...el.querySelectorAll<HTMLElement>('[data-tab-id]')].map(tab => ({
      id: tab.dataset.tabId, bounds: tab.getBoundingClientRect(),
    }));
    const index = tabs.findIndex(({ bounds }) => event.clientX < bounds.left + bounds.width / 2);
    const next = tabs[index], previous = index < 0 ? tabs.at(-1) : tabs[index - 1];
    const edge = next && previous ? (next.bounds.left + previous.bounds.right) / 2
      : next ? next.bounds.left - 2 : previous ? previous.bounds.right + 2 : box.left + 3;
    const x = Math.max(box.left + 1, Math.min(box.right, edge)) - event.currentTarget.getBoundingClientRect().left;
    return { before: next?.id, x };
  }
  return <header className="topbar pane-tabbar" data-side={side} hidden={!shown} aria-label={name + '工具栏'}>
    {compact && <button type="button" className="pane-switch" aria-label={'切换到' + (other === 'left' ? '左栏' : '右栏')}
      onClick={() => focus(other)}><Icon name="split" />{name}</button>}
    <nav className="workspace-tabs" aria-label={name + '工作区页面'}>
      <div className="workspace-tab-area"
        onDragOver={event => {
          if (!event.dataTransfer.types.includes(dragType)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          setInsertion(placement(event, true).x);
        }} onDragLeave={event => {
          if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setInsertion(undefined);
        }}
        onDrop={event => {
          if (!event.dataTransfer.types.includes(dragType)) return;
          event.preventDefault();
          move(event.dataTransfer.getData(dragType), side, placement(event, false).before);
          setInsertion(undefined);
        }}>
        <div className="tabstrip" ref={strip}>{group.ids.map(id => {
          const title = label(id), active = group.active === id, browser = !(id in labels);
          return <div key={id} draggable className="browser-tab workspace-tab" data-active={active} data-tab-id={id}
            onDragStart={event => {
              event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData(dragType, id);
            }} onAuxClick={event => {
              if (browser && event.button === 1) { event.preventDefault(); close(id); }
            }}>
            <button type="button" aria-current={active ? 'page' : undefined} title={title} aria-label={title} onClick={() => select(id)}
              onKeyDown={event => {
                if (!event.altKey || !event.shiftKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
                event.preventDefault();
                const index = group.ids.indexOf(id), left = event.key === 'ArrowLeft';
                if (left && index === 0 || !left && index === group.ids.length - 1) move(id, other);
                else move(id, side, group.ids[index + (left ? -1 : 2)]);
              }}><Icon name={icons[id] ?? 'globe'} /><span className="truncate">{title}</span></button>
            {browser && <button type="button" draggable={false} className="browser-tab-close" title="关闭浏览器页"
              aria-label={'关闭 ' + title} onClick={() => close(id)}><Icon name="close" /></button>}
          </div>;
        })}</div>
        {online && <ToolPopover label="" title={name + '添加标签'} icon="plus">{dismiss =>
          <button onClick={() => { dismiss(); create(side); }}><Icon name="globe" />新建浏览器页</button>
        }</ToolPopover>}
        {insertion !== undefined && <i className="workspace-tab-insertion" aria-hidden="true" style={{ left: insertion }} />}
      </div>{search}
    </nav>
  </header>;
}
