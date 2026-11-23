import { useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { blenderPlugin } from './builtin-plugins.ts';
import { positionComposerMenu } from './composer-menu.tsx';
import { uiText } from './language.ts';
import { Icon } from './workspace-chrome.tsx';

export type PluginOption = 'blender' | 'manage';

export function AgentPluginMenu({ id, anchor, active, available, detail, canManage, onHighlight, onPick }: {
  id: string;
  anchor: RefObject<HTMLDivElement | null>;
  active?: PluginOption;
  available: boolean;
  detail: string;
  canManage: boolean;
  onHighlight(option: PluginOption): void;
  onPick(option: PluginOption): void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const target = anchor.current;
    const popup = menu.current;
    if (!target || !popup) return;
    const position = () => {
      const rect = target.getBoundingClientRect();
      positionComposerMenu(popup, rect, Math.min(460, rect.width));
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

  return <div ref={menu} className="agent-plugin-menu" popover="manual">
    <div className="agent-plugin-menu-heading" id={id + '-label'}>{uiText('插件')}</div>
    <div className="agent-plugin-options" role="listbox" id={id} aria-labelledby={id + '-label'}>
      <button type="button" className="agent-plugin-option" role="option" id={id + '-blender'} tabIndex={-1}
        aria-selected={active === 'blender'} disabled={!available} onMouseDown={event => event.preventDefault()}
        onMouseEnter={() => available && onHighlight('blender')} onClick={() => onPick('blender')}>
        <Icon name={blenderPlugin.icon} className="agent-plugin-icon" />
        <span className="agent-plugin-option-name">{blenderPlugin.name}</span>
        <small className="agent-plugin-option-detail" title={detail}>{detail}</small>
      </button>
      {canManage && <button type="button" className="agent-plugin-option agent-plugin-manage" role="option" id={id + '-manage'} tabIndex={-1}
        aria-selected={active === 'manage'} onMouseDown={event => event.preventDefault()}
        onMouseEnter={() => onHighlight('manage')} onClick={() => onPick('manage')}>
        <Icon name="settings" /><span className="agent-plugin-option-name">{uiText('管理插件')}</span>
        <Icon name="arrow" className="agent-plugin-option-arrow" />
      </button>}
    </div>
    <div className="agent-plugin-shortcuts" aria-hidden="true">
      <span><kbd>↑↓</kbd>{uiText('选择')}</span>
      <span><kbd>↵</kbd>{uiText('确认')}</span>
      <span><kbd>Esc</kbd>{uiText('关闭')}</span>
    </div>
  </div>;
}

export function BlenderToken({ remove, disabled }: { remove?: () => void; disabled?: boolean }) {
  return <span className="agent-plugin-token" data-removable={Boolean(remove) || undefined}>
    <Icon name={blenderPlugin.icon} className="agent-plugin-icon" />
    <span>{blenderPlugin.name}</span>
    {remove && <button type="button" aria-label={uiText('移除 {0}', blenderPlugin.name)} disabled={disabled} onClick={remove}>
      <Icon name="close" />
    </button>}
  </span>;
}
