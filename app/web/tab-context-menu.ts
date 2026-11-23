import type { KeyboardEvent, MouseEvent } from 'react';
import { uiText } from './language.ts';
import type { AssetMenuItem, MenuPosition } from './asset-context-menu.tsx';

export interface TabMenuRequest extends MenuPosition { id: string }

export function tabMenuRequest(event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>, id: string): TabMenuRequest {
  event.preventDefault();
  event.stopPropagation();
  const anchor = event.currentTarget instanceof HTMLButtonElement
    ? event.currentTarget : event.currentTarget.querySelector('button')!;
  if ('clientX' in event) return { id, anchor, x: event.clientX, y: event.clientY };
  const bounds = anchor.getBoundingClientRect();
  return { id, anchor, x: bounds.left, y: bounds.bottom };
}

export function opensTabMenu(event: KeyboardEvent) {
  return event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10');
}

export function batchTabMenu(ids: string[], target: string, close: (ids: string[]) => void, separator = false): AssetMenuItem[] {
  const index = ids.indexOf(target);
  const left = ids.slice(0, index);
  const right = ids.slice(index + 1);
  return [
    { label: uiText('关闭左侧标签'), icon: 'closeLeft', disabled: !left.length, separator, run: () => close(left) },
    { label: uiText('关闭右侧标签'), icon: 'closeRight', disabled: !right.length, run: () => close(right) },
    { label: uiText('关闭其他标签'), icon: 'closeOthers', disabled: ids.length < 2, run: () => close([...left, ...right]) },
  ];
}
