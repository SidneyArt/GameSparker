import { useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import type { Asset } from '../shared/contracts.ts';
import { describeError } from './api.ts';
import { Icon } from './workspace-chrome.tsx';

export interface AssetFileDragActions {
  prepare(asset: Asset): Promise<string>;
  start(token: string): void;
  onError(message: string): void;
}

export function AssetFileDrag({ asset, actions }: { asset: Asset; actions: AssetFileDragActions }) {
  const press = useRef<{ pointerId: number; x: number; y: number; moved: boolean }>(undefined);
  const suppressClick = useRef(false);
  const [preparing, setPreparing] = useState(false);

  function end(event: PointerEvent<HTMLAnchorElement>) {
    if (press.current?.pointerId !== event.pointerId) return;
    press.current = undefined;
    setPreparing(false);
  }

  async function move(event: PointerEvent<HTMLAnchorElement>) {
    const held = press.current;
    if (!held || held.pointerId !== event.pointerId) return;
    if (!(event.buttons & 1)) { end(event); return; }
    if (held.moved || Math.hypot(event.clientX - held.x, event.clientY - held.y) < 5) return;

    held.moved = true;
    suppressClick.current = true;
    setPreparing(true);
    const handle = event.currentTarget;
    const stillHeld = () => press.current === held && handle.isConnected && handle.hasPointerCapture(held.pointerId);
    try {
      const token = await actions.prepare(asset);
      if (stillHeld()) actions.start(token);
    } catch (cause) {
      if (stillHeld()) actions.onError('无法拖出原文件。' + describeError(cause));
    } finally {
      if (stillHeld()) setPreparing(false);
    }
  }

  return <a className="plain-icon asset-file-drag" href={asset.latest.fileUrl + '?download=1'} draggable={false}
    aria-label={'拖出原文件 ' + asset.latest.filename} aria-busy={preparing}
    title={preparing ? '正在准备原文件，请保持按住鼠标' : '按住拖出原文件，点击下载'}
    onPointerDown={event => {
      if (event.button !== 0 || event.pointerType !== 'mouse') return;
      event.preventDefault();
      suppressClick.current = false;
      press.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
      event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={event => { void move(event); }} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
    onDragStart={event => { event.preventDefault(); event.stopPropagation(); }}
    onClick={event => {
      event.stopPropagation();
      if (suppressClick.current && event.detail > 0) event.preventDefault();
      suppressClick.current = false;
    }} onDoubleClick={event => event.stopPropagation()}>
    <Icon name={preparing ? 'clock' : 'openExternal'} />
  </a>;
}
