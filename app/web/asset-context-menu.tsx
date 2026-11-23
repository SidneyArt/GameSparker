import { uiText } from './language.ts';
import { Fragment, useLayoutEffect, useRef } from 'react';
import type { MouseEvent } from 'react';
import type { Asset } from '../shared/contracts.ts';
import { Icon } from './workspace-chrome.tsx';
import type { IconName } from './workspace-chrome.tsx';

export type AssetMenuTarget = { asset: Asset } | {
  folder: string;
  background?: boolean;
  disclosure?: { expanded: boolean; toggle(): void };
  addFolder?(): void;
};
export type OpenAssetMenu = (event: MouseEvent<HTMLElement>, target: AssetMenuTarget) => void;

export interface MenuPosition {
  anchor: HTMLElement;
  x: number;
  y: number;
}

export interface AssetMenuRequest extends MenuPosition {
  target: AssetMenuTarget;
}

export type AssetMenuItem = { label: string; icon: IconName; disabled?: boolean; title?: string; hint?: string; separator?: boolean; destructive?: boolean }
  & ({ run(): void } | { href: string });

function menuItems(menu: HTMLDivElement) {
  return Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)'));
}

export function AssetContextMenu({ request, items, onClose }: {
  request: AssetMenuRequest; items: AssetMenuItem[]; onClose(): void;
}) {
  const { target } = request;
  const name = 'asset' in target ? target.asset.name : target.folder.split('/').at(-1) || uiText('根目录');
  return <ContextMenu name={name} className="asset-context-menu" request={request} items={items} onClose={onClose} />;
}

export function ContextMenu({ name, className, request, items, onClose }: {
  name: string; className: string; request: MenuPosition; items: AssetMenuItem[]; onClose(): void;
}) {
  const popup = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = popup.current!;
    if (!menu.matches(':popover-open')) menu.showPopover();
    menu.style.left = Math.max(8, Math.min(request.x, innerWidth - menu.offsetWidth - 8)) + 'px';
    menu.style.top = Math.max(8, Math.min(request.y, innerHeight - menu.offsetHeight - 8)) + 'px';
    (menuItems(menu)[0] ?? menu).focus({ preventScroll: true });
    const dismissOnScroll = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(request.anchor)) menu.hidePopover();
    };
    const dismissOnResize = () => menu.hidePopover();
    window.addEventListener('scroll', dismissOnScroll, true);
    window.addEventListener('resize', dismissOnResize);
    return () => {
      window.removeEventListener('scroll', dismissOnScroll, true);
      window.removeEventListener('resize', dismissOnResize);
    };
  }, [request]);

  function dismiss() {
    popup.current?.hidePopover();
    request.anchor.focus({ preventScroll: true });
  }
  return <div className={'tool-menu ' + className} ref={popup} popover="auto" role="menu" tabIndex={-1} aria-label={name + uiText("的操作")}
    onContextMenu={event => { event.preventDefault(); event.stopPropagation(); }}
    onToggle={event => { if (event.newState === 'closed') onClose(); }}
    onKeyDown={event => {
      if (event.key === 'Escape' || event.key === 'Tab') {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); }
        dismiss();
        return;
      }
      if (event.key === ' ' && event.target instanceof HTMLAnchorElement) {
        event.preventDefault();
        event.target.click();
        return;
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const choices = menuItems(event.currentTarget);
      const index = choices.indexOf(document.activeElement as HTMLElement);
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1
        : (index + step + choices.length) % choices.length;
      choices[next]?.focus();
    }}>
    {items.map(item => {
      const content = <><Icon name={item.icon} />{item.label}{item.hint && <small className="menu-item-hint" aria-hidden="true">{item.hint}</small>}</>;
      return <Fragment key={item.label}>
        {item.separator && <hr role="separator" />}
        {'href' in item
          ? <a role="menuitem" tabIndex={-1} href={item.href} onClick={dismiss}>{content}</a>
          : <button type="button" role="menuitem" tabIndex={-1} disabled={item.disabled} title={item.title}
            className={item.destructive ? 'library-delete' : undefined} onClick={() => { dismiss(); item.run(); }}>{content}</button>}
      </Fragment>;
    })}
  </div>;
}
