import { useLayoutEffect, useState, type RefObject } from 'react';

interface DragRange { left: number; width: number }
const desktopOrigin = 'https://workspace.gamesparker.invalid';

// Electron reads draggable regions from the top document. Mirror only the unused parts of the guest tab bars.
export function useRemoteWindowDrag(embedded: boolean, frame: RefObject<HTMLIFrameElement | null>, url?: string) {
  const [ranges, setRanges] = useState<DragRange[]>([]);
  useLayoutEffect(() => {
    if (!embedded) return;
    let scheduled = 0;
    let last = '';
    const resize = new ResizeObserver(queue);
    const watched = new Set<Element>();
    function measure() {
      scheduled = 0;
      const bars = Array.from(document.querySelectorAll<HTMLElement>('.pane-tabbar:not([hidden])'));
      const elements = new Set<Element>();
      const gaps: DragRange[] = [];
      for (const bar of bars) {
        const rect = bar.getBoundingClientRect();
        if (rect.top !== 0 && Math.abs(rect.top) > 2 || !rect.width) continue;
        elements.add(bar);
        let left = Math.ceil(rect.left);
        const right = Math.floor(rect.right);
        const occupied = Array.from(bar.querySelectorAll('button, [draggable=true]')).map(el => {
          elements.add(el); return el.getBoundingClientRect();
        }).filter(box => box.width).sort((a, b) => a.left - b.left);
        for (const box of occupied) {
          const end = Math.min(right, Math.floor(box.left) - 2);
          if (end > left) gaps.push({ left, width: end - left });
          left = Math.max(left, Math.ceil(box.right) + 2);
        }
        if (right > left) gaps.push({ left, width: right - left });
      }
      for (const el of watched) if (!elements.has(el)) { resize.unobserve(el); watched.delete(el); }
      for (const el of elements) if (!watched.has(el)) { resize.observe(el); watched.add(el); }
      const dragRanges = document.querySelector('dialog[open], :popover-open, [data-tab-dragging=true]') ? [] : gaps;
      const snapshot = JSON.stringify(dragRanges);
      if (snapshot !== last) { parent.postMessage({ dragRanges }, desktopOrigin); last = snapshot; }
    }
    function queue() { if (!scheduled) scheduled = requestAnimationFrame(measure); }
    const observer = new MutationObserver(records => {
      if (records.some(record => record.target instanceof Element && (record.target.closest('.pane-tabbar,dialog')
        || record.target.matches('.workspace') || Array.from(record.addedNodes).some(n => n instanceof Element && (n.matches('.workspace,.pane-tabbar,dialog') || n.querySelector('.pane-tabbar,dialog')))))) queue();
    });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class','hidden','open','data-tab-dragging'] });
    document.addEventListener('toggle', queue, true);
    window.addEventListener('resize', queue);
    queue();
    return () => { observer.disconnect(); resize.disconnect(); cancelAnimationFrame(scheduled); document.removeEventListener('toggle', queue, true); window.removeEventListener('resize', queue); };
  }, [embedded]);
  useLayoutEffect(() => {
    setRanges([]);
    if (!url) return;
    const origin = new URL(url).origin;
    function receive(event: MessageEvent) {
      const value = event.data?.dragRanges;
      if (event.origin !== origin || event.source !== frame.current?.contentWindow || !Array.isArray(value)) return;
      setRanges(value.filter((r: DragRange) => r && Number.isFinite(r.left) && Number.isFinite(r.width) && r.left >= 0 && r.width > 0));
    }
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [url, frame]);
  return ranges;
}
