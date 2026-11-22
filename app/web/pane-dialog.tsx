import { useLayoutEffect, useRef, useState } from 'react';
import type { ComponentProps, RefObject } from 'react';
import { createPortal } from 'react-dom';

/** Keep an inspector attached to its tab while the workspace rearranges its panes. */
export function PaneDialog({ dialogRef, withinPreview, children, ...props }: ComponentProps<'dialog'> & {
  dialogRef: RefObject<HTMLDialogElement | null>; withinPreview?: boolean;
}) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const node = anchor.current;
    const preview = withinPreview && (node?.closest<HTMLElement>('[data-annotation-viewport]')
      ?? node?.closest('.studio-workspace')?.querySelector<HTMLElement>('[data-annotation-viewport]'));
    setHost(preview || (node?.closest<HTMLElement>(':fullscreen, .agent-model-mount[data-expanded=true] > .agent-model-view, .model-body:popover-open, .time-media-preview[data-expanded=true], .pane-content')
      ?? node?.closest<HTMLElement>('.workspace') ?? document.body));
  }, [withinPreview]);
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!host || !dialog) return;
    const previous = document.activeElement;
    dialog.show();
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected && (dialog.contains(document.activeElement) || document.activeElement === document.body)) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [host, dialogRef]);
  // Keep pointerup available to document listeners that end a drag inside the pane.
  return <><span hidden ref={anchor} />{host && createPortal(<div className="visual-pane-layer" data-preview={withinPreview ? host.dataset.annotationViewport : undefined}
    onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
    <dialog {...props} ref={dialogRef} onKeyDown={event => {
      props.onKeyDown?.(event);
      if (event.key !== 'Escape' || event.defaultPrevented || !event.currentTarget.contains(document.activeElement)) return;
      event.preventDefault(); event.stopPropagation();
      if (event.currentTarget.dispatchEvent(new Event('cancel', { cancelable: true }))) event.currentTarget.close();
    }}>{children}</dialog>
  </div>, host)}</>;
}
