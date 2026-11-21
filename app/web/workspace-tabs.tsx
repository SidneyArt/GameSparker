import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { DragEvent, ReactNode } from 'react';
import { browserTabLabel } from './html-browser.tsx';
import { Icon, ToolPopover, type IconName } from './workspace-chrome.tsx';
import type { Side, WorkspaceLayout } from './workspace-layout.ts';

const labels: Record<string, string> = { agent: '当前会话', assets: '资产', versions: '版本管理' };
const icons: Record<string, IconName> = { agent: 'chat', assets: 'image', versions: 'branch' };
const dragType = 'application/x-gamesparker-workspace-tab';
export function WorkspaceTabs({ layout, side, compact, online, focus, select, move, create, close, search }: {
  layout: WorkspaceLayout; side: Side; compact: boolean; online: boolean; search?: ReactNode;
  focus(side: Side): void; select(id: string): void; move(id: string, side: Side, before?: string): void;
  create(side: Side): void; close(id: string): void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const [insertion, setInsertion] = useState<string | null>(null);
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
    return () => el.removeEventListener('wheel', wheel);
  }, []);
  function placement(event: DragEvent<HTMLElement>) {
    const target = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-tab-id]') : null;
    if (!target) return '';
    const bounds = target.getBoundingClientRect();
    return event.clientX < bounds.left + bounds.width / 2 ? target.dataset.tabId! : group.ids[group.ids.indexOf(target.dataset.tabId!) + 1] ?? '';
  }
  return <header className="topbar pane-tabbar" data-side={side} hidden={!shown} aria-label={name + '工具栏'}>
    {compact && <button type="button" className="pane-switch" aria-label={'切换到' + (other === 'left' ? '左栏' : '右栏')}
      onClick={() => focus(other)}><Icon name="split" />{name}</button>}
    <nav className="workspace-tabs" aria-label={name + '工作区页面'}>
      <div className="workspace-tab-area" data-drop-end={insertion === '' || undefined}
        onDragOver={event => {
          if (!event.dataTransfer.types.includes(dragType)) return;
          event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setInsertion(placement(event));
          const el = strip.current;
          if (el && el.scrollWidth > el.clientWidth) {
            const box = el.getBoundingClientRect();
            if (event.clientX < box.left + 20) el.scrollLeft -= 12;
            if (event.clientX > box.right - 20) el.scrollLeft += 12;
          }
        }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setInsertion(null); }}
        onDrop={event => {
          if (!event.dataTransfer.types.includes(dragType)) return;
          event.preventDefault(); move(event.dataTransfer.getData(dragType), side, placement(event)); setInsertion(null);
        }}>
        <div className="tabstrip" ref={strip}>{group.ids.map(id => {
          const title = label(id), active = group.active === id, browser = !(id in labels);
          return <div key={id} draggable className="browser-tab workspace-tab" data-active={active} data-tab-id={id}
            data-insert={insertion === id || undefined} onDragStart={event => {
              event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData(dragType, id);
            }} onDragEnd={() => setInsertion(null)} onAuxClick={event => {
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
        <ToolPopover label="" title={name + '添加标签'} icon="plus">{dismiss => <>
          {online && <button onClick={() => { dismiss(); create(side); }}><Icon name="globe" />新建浏览器页</button>}
          {layout[other].ids.map(id => <button key={id} onClick={() => { dismiss(); move(id, side); }}>
            <Icon name={icons[id] ?? 'globe'} />移入{label(id)}</button>)}
        </>}</ToolPopover>
      </div>{search}
    </nav>
  </header>;
}
