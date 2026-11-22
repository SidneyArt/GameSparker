import { useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import type { Asset } from '../shared/contracts.ts';
import { describeError } from './api.ts';
import { Icon } from './workspace-chrome.tsx';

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

export function AssetFileDrag({ asset, actions }: { asset: Asset; actions: AssetFileDragActions }) {
  const press = useRef<HeldDrag>(undefined);
  const cached = useRef<Preparation>(undefined);
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const suppressClick = useRef(false);
  const [preparing, setPreparing] = useState<Preparation>();

  function prepare() {
    const existing = cached.current;
    if (existing?.versionId === asset.latest.id && existing.prepare === actions.prepare && existing.expires > Date.now()) return existing;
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

  function end(event: PointerEvent<HTMLAnchorElement>, released = false) {
    const held = press.current;
    if (held?.pointerId !== event.pointerId) return;
    press.current = undefined;
    if (released && held.moved && !held.preparation.token) {
      actions.onNotice('原文件还在准备。等拖出图标恢复后，可以再拖一次。');
    }
  }

  function start(handle: HTMLAnchorElement, held: HeldDrag) {
    if (held.moved) return;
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

  return <a className="plain-icon asset-file-drag" href={asset.latest.fileUrl + '?download=1'} draggable
    aria-label={'拖出原文件 ' + asset.latest.filename} aria-busy={Boolean(preparing)}
    title={preparing ? '正在准备原文件，请保持按住鼠标' : '按住拖出原文件，点击下载'}
    onPointerEnter={event => {
      if (event.pointerType !== 'mouse' || event.buttons) return;
      const handle = event.currentTarget;
      hoverTimer.current = setTimeout(() => { if (handle.isConnected) prepare(); }, 160);
    }} onPointerLeave={() => clearTimeout(hoverTimer.current)}
    onPointerDown={event => {
      if (event.button !== 0 || event.pointerType !== 'mouse') return;
      clearTimeout(hoverTimer.current);
      suppressClick.current = false;
      const preparation = prepare();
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
      event.preventDefault();
      event.stopPropagation();
      if (press.current) start(event.currentTarget, press.current);
    }}
    onClick={event => {
      event.stopPropagation();
      if (suppressClick.current && event.detail > 0) event.preventDefault();
      suppressClick.current = false;
    }} onDoubleClick={event => event.stopPropagation()}>
    <Icon name={preparing ? 'clock' : 'openExternal'} />
  </a>;
}
