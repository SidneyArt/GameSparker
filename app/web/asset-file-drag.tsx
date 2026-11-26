import { useRef, useState } from 'react';
import type { HTMLAttributes, MouseEvent, PointerEvent } from 'react';
import type { Asset } from '../shared/contracts.ts';
import { describeError } from './api.ts';

export interface AssetFileDragActions {
  prepare(asset: Asset): Promise<string>;
  start(token: string): void;
  onError(message: string): void;
  onNotice(message: string): void;
}

interface Preparation {
  versionId: string;
  prepare: AssetFileDragActions['prepare'];
  promise: Promise<string>;
  token?: string;
  expires: number;
}

interface HeldDrag {
  pointerId: number;
  x: number;
  y: number;
  captured: boolean;
  moved: boolean;
  preparation: Preparation;
}

interface AssetDragSourceProps extends HTMLAttributes<HTMLElement> {
  tag: 'article' | 'tr';
  asset: Asset;
  actions?: AssetFileDragActions;
}

export function AssetDragSource({ tag: Tag, asset, actions, onDragStart, ...props }: AssetDragSourceProps) {
  const press = useRef<HeldDrag>(undefined);
  const cached = useRef<Preparation>(undefined);
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const suppressClick = useRef(false);
  const [preparing, setPreparing] = useState<Preparation>();

  function prepare(revalidate = false) {
    if (!actions) return;
    const existing = cached.current;
    if (existing?.versionId === asset.latest.id && existing.prepare === actions.prepare && existing.expires > Date.now()
      && (!revalidate || !existing.token)) return existing;
    const pending: Preparation = {
      versionId: asset.latest.id, prepare: actions.prepare, promise: actions.prepare(asset), expires: Infinity,
    };
    cached.current = pending;
    void pending.promise.then(token => {
      pending.token = token;
      pending.expires = Date.now() + 60_000;
    }, () => { if (cached.current === pending) cached.current = undefined; });
    return pending;
  }

  function end(event: PointerEvent<HTMLElement>, released = false) {
    const held = press.current;
    if (held?.pointerId !== event.pointerId) return;
    press.current = undefined;
    if (released && held.moved && !held.preparation.token) {
      actions?.onNotice('原文件还在准备。准备完成后可以再拖一次。');
    }
  }

  function start(handle: HTMLElement, held: HeldDrag) {
    if (held.moved || !actions) return;
    held.moved = true;
    suppressClick.current = true;
    const { preparation } = held;
    if (preparation.token) {
      actions.start(preparation.token);
      return;
    }
    setPreparing(preparation);
    const stillHeld = () => press.current === held && handle.isConnected && handle.hasPointerCapture(held.pointerId);
    void preparation.promise.then(token => {
      if (stillHeld()) actions.start(token);
    }, cause => {
      if (handle.isConnected && (press.current === held || !press.current)) actions.onError('无法拖出原文件。' + describeError(cause));
    }).finally(() => {
      if (handle.isConnected) setPreparing(current => current === preparation ? undefined : current);
    });
  }

  function blockClick(event: MouseEvent<HTMLElement>) {
    if (!suppressClick.current || event.detail === 0) return;
    event.preventDefault();
    event.stopPropagation();
  }

  return <Tag {...props} draggable onClickCapture={blockClick} onDoubleClickCapture={blockClick}
    data-preparing-drag={preparing ? true : undefined}
    onPointerEnter={event => {
      if (!actions || event.pointerType !== 'mouse' || event.buttons) return;
      const handle = event.currentTarget;
      hoverTimer.current = setTimeout(() => { if (handle.isConnected) prepare(); }, 160);
    }} onPointerLeave={() => clearTimeout(hoverTimer.current)}
    onPointerDown={event => {
      suppressClick.current = false;
      if (event.button !== 0 || event.pointerType !== 'mouse') return;
      const button = (event.target as Element).closest('button');
      if (button && !button.classList.contains('asset-list-name')) return;
      clearTimeout(hoverTimer.current);
      const preparation = prepare(true);
      if (!preparation) return;
      const captured = !preparation.token;
      press.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, captured, moved: false, preparation };
      if (captured) {
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
      }
    }}
    onPointerMove={event => {
      const held = press.current;
      if (!held?.captured || held.pointerId !== event.pointerId) return;
      if (!(event.buttons & 1)) { end(event); return; }
      if (Math.hypot(event.clientX - held.x, event.clientY - held.y) >= 5) start(event.currentTarget, held);
    }} onPointerUp={event => end(event, true)} onPointerCancel={end} onLostPointerCapture={end}
    onDragStart={event => {
      if (!actions) { onDragStart?.(event); return; }
      event.preventDefault();
      event.stopPropagation();
      if (press.current) start(event.currentTarget, press.current);
    }} />;
}
