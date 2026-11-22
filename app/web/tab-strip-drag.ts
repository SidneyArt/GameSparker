import { useEffect, useRef, useState } from 'react';
import type { DragEvent } from 'react';

export function useTabStripDrag(format: string, move: (id: string, before?: string) => void) {
  const strip = useRef<HTMLDivElement>(null);
  const [insertion, setInsertion] = useState<number>();

  useEffect(() => {
    const element = strip.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.deltaX || element.scrollWidth <= element.clientWidth) return;
      event.preventDefault();
      element.scrollLeft += event.deltaY * (event.deltaMode === 1 ? 24 : 1);
    };
    const clear = () => setInsertion(undefined);
    element.addEventListener('wheel', wheel, { passive: false });
    document.addEventListener('dragend', clear);
    return () => {
      element.removeEventListener('wheel', wheel);
      document.removeEventListener('dragend', clear);
    };
  }, []);

  function placement(event: DragEvent<HTMLDivElement>, scrolling: boolean) {
    const element = strip.current!;
    const box = element.getBoundingClientRect();
    if (scrolling && element.scrollWidth > element.clientWidth) {
      if (event.clientX < box.left + 18) element.scrollLeft -= 10;
      if (event.clientX > box.right - 18) element.scrollLeft += 10;
    }
    const tabs = [...element.querySelectorAll<HTMLElement>('[data-tab-id]')].map(tab => ({
      id: tab.dataset.tabId, bounds: tab.getBoundingClientRect(),
    }));
    const index = tabs.findIndex(({ bounds }) => event.clientX < bounds.left + bounds.width / 2);
    const next = tabs[index], previous = index < 0 ? tabs.at(-1) : tabs[index - 1];
    const edge = next && previous ? (next.bounds.left + previous.bounds.right) / 2
      : next ? next.bounds.left - 2 : previous ? previous.bounds.right + 2 : box.left + 3;
    const x = Math.max(box.left + 1, Math.min(box.right, edge)) - event.currentTarget.getBoundingClientRect().left;
    return { before: next?.id, x };
  }

  return {
    strip, insertion,
    start(event: DragEvent, id: string) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData(format, id);
    },
    target: {
      onDragOver(event: DragEvent<HTMLDivElement>) {
        if (!event.dataTransfer.types.includes(format)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        setInsertion(placement(event, true).x);
      },
      onDragLeave(event: DragEvent<HTMLDivElement>) {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setInsertion(undefined);
      },
      onDrop(event: DragEvent<HTMLDivElement>) {
        if (!event.dataTransfer.types.includes(format)) return;
        event.preventDefault();
        move(event.dataTransfer.getData(format), placement(event, false).before);
        setInsertion(undefined);
      },
    },
  };
}
