import { useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { positionComposerMenu } from './composer-menu.tsx';
import { uiText } from './language.ts';
import { Icon } from './workspace-chrome.tsx';
import type { IconName } from './workspace-chrome.tsx';

export type SlashItem = { id: string; label: string; detail?: string; icon?: IconName; logo?: string;
  command?: string; disabled?: boolean; selected?: boolean; run?(): void };
export type SlashGroup = { kind: 'commands' | 'skills' | 'plugins'; label: string; items: SlashItem[]; source?: string; empty?: string };

export function AgentSlashMenu({ id, anchor, groups, active, onHighlight, onPick }: {
  id: string;
  anchor: RefObject<HTMLDivElement | null>;
  groups: SlashGroup[];
  active?: string;
  onHighlight(id: string): void;
  onPick(item: SlashItem): void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const target = anchor.current;
    const popup = menu.current;
    if (!target || !popup) return;
    const position = () => {
      const rect = target.getBoundingClientRect();
      positionComposerMenu(popup, rect, Math.min(400, rect.width));
    };
    position();
    popup.showPopover();
    const observer = new ResizeObserver(position);
    observer.observe(target);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      if (popup.matches(':popover-open')) popup.hidePopover();
      observer.disconnect();
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, [anchor]);
  useLayoutEffect(() => {
    if (active && menu.current?.matches(':popover-open')) document.getElementById(id + '-' + active)?.scrollIntoView({ block: 'nearest' });
  }, [id, active]);

  return <div ref={menu} className="agent-slash-menu" popover="manual">
    <div className="agent-slash-options" role="listbox" id={id} aria-label={uiText('命令、技能和插件')}>
      {groups.map(group => <div key={group.kind} role="group" aria-label={group.label} className="agent-slash-group">
        <div className="agent-slash-heading" aria-hidden="true">
          <span>{group.label}</span>{group.source && <span className="truncate" title={group.source}>{group.source}</span>}
        </div>
        {group.empty && <small className="agent-slash-empty">{group.empty}</small>}
        {group.items.map(item => <button key={item.id} type="button" className="agent-slash-option" role="option" id={id + '-' + item.id} tabIndex={-1}
          aria-selected={active === item.id} disabled={item.disabled} onMouseDown={event => event.preventDefault()}
          onMouseEnter={() => !item.disabled && onHighlight(item.id)} onClick={() => onPick(item)}>
          {item.logo ? <img className="icon" src={item.logo} alt="" /> : item.icon && <Icon name={item.icon} />}
          <span className="agent-slash-name" title={item.command ? '/' + item.command : undefined}>{item.label}</span>
          {item.detail && <small className="agent-slash-detail" title={item.detail}>{item.detail}</small>}
          {item.selected && <Icon name="check" className="agent-slash-check" />}
        </button>)}
      </div>)}
    </div>
    <div className="agent-slash-shortcuts" aria-hidden="true">
      <span><kbd>↑↓</kbd>{uiText('选择')}</span>
      <span><kbd>↵</kbd>{uiText('确认')}</span>
      <span><kbd>Esc</kbd>{uiText('关闭')}</span>
    </div>
  </div>;
}

export function AgentSelectionToken({ label, logo, icon, remove, disabled }: {
  label: string; logo?: string; icon?: IconName; remove?: () => void; disabled?: boolean;
}) {
  return <span className="agent-plugin-token" data-removable={Boolean(remove) || undefined}>
    {logo ? <img className="icon" src={logo} alt="" /> : icon && <Icon name={icon} />}
    <span className="truncate" title={label}>{label}</span>
    {remove && <button type="button" aria-label={uiText('移除 {0}', label)} disabled={disabled} onClick={remove}>
      <Icon name="close" />
    </button>}
  </span>;
}
