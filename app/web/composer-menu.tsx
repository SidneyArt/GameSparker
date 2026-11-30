import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode, RefObject } from 'react';
import { Icon } from './workspace-chrome.tsx';
import type { IconName } from './workspace-chrome.tsx';
import { stepOption, useWheelSelect } from './wheel-select.ts';
import { uiText } from './language.ts';

export interface ComposerMenuItem {
  value: string;
  label: string;
  detail?: string;
  tone?: Props['tone'];
  icon?: IconName;
  logo?: ReactNode;
  disabled?: boolean;
}

export interface ComposerMenuGroup {
  label: string;
  logo?: ReactNode;
  detail?: string;
  items: readonly ComposerMenuItem[];
}

interface Props {
  label: string;
  icon: IconName;
  logo?: ReactNode;
  items?: readonly ComposerMenuItem[];
  groups?: readonly ComposerMenuGroup[];
  value?: string;
  disabled?: boolean;
  compact?: 'early' | 'late';
  emphasis?: boolean;
  tone?: 'accent' | 'approval' | 'unrestricted';
  triggerRef?: RefObject<HTMLButtonElement | null>;
  onPick(value: string): void;
}

export function positionComposerMenu(popup: HTMLElement, anchor: DOMRect, preferredWidth: number) {
  const margin = 10;
  const gap = 7;
  const width = Math.min(preferredWidth, window.innerWidth - margin * 2);
  const above = anchor.top - gap - margin;
  const below = window.innerHeight - anchor.bottom - gap - margin;
  const upward = above >= below;
  popup.style.setProperty('--menu-width', `${width}px`);
  popup.style.setProperty('--menu-left', `${Math.max(margin, Math.min(anchor.left, window.innerWidth - width - margin))}px`);
  popup.style.setProperty('--menu-top', upward ? 'auto' : `${anchor.bottom + gap}px`);
  popup.style.setProperty('--menu-bottom', upward ? `${window.innerHeight - anchor.top + gap}px` : 'auto');
  popup.style.setProperty('--menu-height', `${Math.max(0, upward ? above : below)}px`);
}

export function ComposerMenu({ label, icon, logo, items = [], groups, value, disabled, compact, emphasis, tone, triggerRef, onPick }: Props) {
  const popupId = useId();
  const ownTrigger = useRef<HTMLButtonElement>(null);
  const trigger = triggerRef ?? ownTrigger;
  const popup = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const rows = groups ? groups.flatMap(group => group.items) : items;
  const selected = rows.find(item => item.value === value);
  const title = selected ? uiText('{0}：{1}', label, selected.label) : label;
  useWheelSelect(trigger, popup, value !== undefined ? direction => {
    const enabled = rows.filter(item => !item.disabled).map(item => item.value);
    const next = stepOption(enabled, value, direction);
    if (next !== undefined) onPick(next);
  } : undefined);

  useEffect(() => {
    if (disabled && popup.current?.matches(':popover-open')) popup.current.hidePopover();
  }, [disabled]);

  function position() {
    if (!trigger.current || !popup.current) return;
    const anchor = trigger.current.getBoundingClientRect();
    positionComposerMenu(popup.current, anchor, Math.max(groups ? 252 : 238, anchor.width));
  }

  function enabledItems() {
    return Array.from(popup.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
  }

  function handleKeys(event: KeyboardEvent) {
    const rows = enabledItems();
    if (!rows.length || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const index = rows.findIndex(row => row === document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 :
      event.key === 'ArrowDown' ? (index + 1) % rows.length : index <= 0 ? rows.length - 1 : index - 1;
    rows[next].focus();
  }

  useEffect(() => {
    if (!open) return;
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, [open]);

  function renderItems(rows: readonly ComposerMenuItem[]) {
    return rows.map(item => <button key={item.value} type="button" className="composer-menu-item" data-tone={item.tone} disabled={item.disabled} tabIndex={-1}
      role={value === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={value === undefined ? undefined : value === item.value}
      onClick={() => {
        popup.current?.hidePopover();
        trigger.current?.focus();
        if (item.value !== value) onPick(item.value);
      }}>
      {item.logo ?? (item.icon && <Icon name={item.icon} />)}
      <span className="composer-menu-copy"><span>{item.label}</span>{item.detail && <small>{uiText(item.detail)}</small>}</span>
      {value === item.value && <Icon name="check" className="composer-menu-check" />}
    </button>);
  }

  return <div className="composer-picker" data-compact={compact || undefined} data-action={value === undefined || undefined}>
    <button ref={trigger} type="button" className="composer-trigger" aria-label={title} title={title} aria-haspopup="menu"
      aria-expanded={open} aria-controls={popupId} popoverTarget={popupId} disabled={disabled}
      data-tone={tone} data-emphasis={emphasis || undefined} onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          if (!popup.current?.matches(':popover-open')) event.currentTarget.click();
        }
      }}>
      {logo ?? selected?.logo ?? <Icon name={icon} />}
      {value !== undefined && <><span className="composer-trigger-value truncate">{selected?.label ?? label}</span><Icon name="down" className="composer-caret" /></>}
    </button>
    <div ref={popup} id={popupId} className="composer-menu" popover="auto" onBeforeToggle={event => {
      if (event.newState === 'open') position();
    }} onToggle={event => {
      const showing = event.newState === 'open';
      setOpen(showing);
      if (showing) {
        const rows = enabledItems();
        (rows.find(row => row.getAttribute('aria-checked') === 'true') ?? rows[0])?.focus();
      }
    }} onBlur={event => {
      if (event.relatedTarget && event.relatedTarget !== trigger.current && !event.currentTarget.contains(event.relatedTarget) &&
        event.currentTarget.matches(':popover-open')) event.currentTarget.hidePopover();
    }}>
      <div className="composer-menu-heading">{logo ?? <Icon name={icon} />}{label}</div>
      <div className="composer-menu-items" role="menu" aria-label={label} onKeyDown={handleKeys}>
        {groups ? groups.map(group => <div key={group.label} role="group" aria-label={group.label} className="composer-menu-group">
          <div className="composer-menu-group-heading">
            {group.logo}<span className="composer-menu-copy"><span>{group.label}</span>{group.detail && <small>{uiText(group.detail)}</small>}</span>
          </div>
          {renderItems(group.items)}
        </div>) : renderItems(items)}
      </div>
    </div>
  </div>;
}
