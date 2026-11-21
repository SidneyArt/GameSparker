import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { Icon } from './workspace-chrome.tsx';
import type { IconName } from './workspace-chrome.tsx';

interface MenuItem {
  value: string;
  label: string;
  detail?: string;
  icon?: IconName;
  logo?: ReactNode;
  disabled?: boolean;
}

interface Props {
  label: string;
  icon: IconName;
  items: readonly MenuItem[];
  value?: string;
  disabled?: boolean;
  compact?: boolean;
  emphasis?: boolean;
  agentPicker?: boolean;
  onPick(value: string): void;
}

export function ComposerMenu({ label, icon, items, value, disabled, compact, emphasis, agentPicker, onPick }: Props) {
  const popupId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const selected = items.find(item => item.value === value);
  const title = selected ? `${label}：${selected.label}` : label;

  useEffect(() => {
    if (disabled && popup.current?.matches(':popover-open')) popup.current.hidePopover();
  }, [disabled]);

  function position() {
    if (!trigger.current || !popup.current) return;
    const anchor = trigger.current.getBoundingClientRect();
    const margin = 10;
    const gap = 7;
    const width = Math.min(Math.max(agentPicker ? 220 : 238, anchor.width), window.innerWidth - margin * 2);
    const above = anchor.top - gap - margin;
    const below = window.innerHeight - anchor.bottom - gap - margin;
    const upward = above >= below;
    const style = popup.current.style;
    style.setProperty('--menu-width', `${width}px`);
    style.setProperty('--menu-left', `${Math.max(margin, Math.min(anchor.left, window.innerWidth - width - margin))}px`);
    style.setProperty('--menu-top', upward ? 'auto' : `${anchor.bottom + gap}px`);
    style.setProperty('--menu-bottom', upward ? `${window.innerHeight - anchor.top + gap}px` : 'auto');
    style.setProperty('--menu-height', `${Math.max(0, upward ? above : below)}px`);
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

  return <div className="composer-picker" data-compact={compact || undefined} data-action={value === undefined || undefined}>
    <button ref={trigger} type="button" className="composer-trigger" aria-label={title} title={title} aria-haspopup="menu"
      aria-expanded={open} aria-controls={popupId} popoverTarget={popupId} disabled={disabled}
      data-emphasis={emphasis || undefined} onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          if (!popup.current?.matches(':popover-open')) event.currentTarget.click();
        }
      }}>
      {selected?.logo ?? <Icon name={icon} />}
      {value !== undefined && <><span className="composer-trigger-value truncate">{selected?.label ?? label}</span><Icon name="down" className="composer-caret" /></>}
    </button>
    <div ref={popup} id={popupId} className="composer-menu" data-agent-picker={agentPicker || undefined} popover="auto" onBeforeToggle={event => {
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
      {!agentPicker && <div className="composer-menu-heading"><Icon name={icon} />{label}</div>}
      <div className="composer-menu-items" role="menu" aria-label={label} onKeyDown={handleKeys}>
        {items.map(item => <button key={item.value} type="button" className="composer-menu-item" disabled={item.disabled} tabIndex={-1}
          role={value === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={value === undefined ? undefined : value === item.value}
          onClick={() => {
            popup.current?.hidePopover();
            trigger.current?.focus();
            if (item.value !== value) onPick(item.value);
          }}>
          {item.logo ?? (item.icon && <Icon name={item.icon} />)}
          <span className="composer-menu-copy"><span>{item.label}</span>{item.detail && <small>{item.detail}</small>}</span>
          {value === item.value && <Icon name="check" className="composer-menu-check" />}
        </button>)}
      </div>
    </div>
  </div>;
}
