import { uiText } from './language.ts';
import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, RefObject } from 'react';
import type { AgentRun } from '../shared/contracts.ts';

const tickProfile = [
  { width: 30, opacity: 1 },
  { width: 23, opacity: .75 },
  { width: 17, opacity: .62 },
  { width: 12, opacity: .5 },
];

function summary(prompt: string) {
  const text = prompt.replace(/\s+/g, ' ').trim();
  return text.length > 100 ? text.slice(0, 100) + '…' : text;
}

export function AgentMessageRail({ runs, scroll, jump }: {
  runs: AgentRun[]; scroll: RefObject<HTMLDivElement | null>; jump(id: string, onArrival: () => void): void;
}) {
  const rail = useRef<HTMLDivElement>(null);
  const jumpedTo = useRef<number | undefined>(undefined);
  const [current, setCurrent] = useState(runs.at(-1)?.id);
  const [preview, setPreview] = useState<{ index: number; text: string; top: number }>();
  const latestId = runs.at(-1)?.id;

  useEffect(() => {
    const box = scroll.current;
    const body = box?.firstElementChild;
    if (!box || !body) return;
    const turns = body.querySelectorAll<HTMLElement>('[data-agent-run]');
    jumpedTo.current = undefined;
    let frame = 0;
    function measure() {
      frame = 0;
      if (!turns.length || (jumpedTo.current !== undefined && Math.abs(box!.scrollTop - jumpedTo.current) < 1)) return;
      jumpedTo.current = undefined;
      if (box!.scrollTop + box!.clientHeight >= box!.scrollHeight - 2) {
        setCurrent(turns[turns.length - 1].dataset.agentRun);
        return;
      }
      if (box!.scrollTop <= 1) { setCurrent(turns[0].dataset.agentRun); return; }
      const line = box!.scrollTop + Math.min(90, box!.clientHeight / 4);
      let start = 0, end = turns.length - 1;
      while (start < end) {
        const mid = Math.ceil((start + end) / 2);
        if (turns[mid].offsetTop <= line) start = mid;
        else end = mid - 1;
      }
      setCurrent(turns[start].dataset.agentRun);
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
    const resize = new ResizeObserver(schedule);
    resize.observe(box); resize.observe(body);
    box.addEventListener('scroll', schedule, { passive: true });
    schedule();
    return () => { cancelAnimationFrame(frame); resize.disconnect(); box.removeEventListener('scroll', schedule); };
  }, [scroll, runs.length, latestId]);

  useEffect(() => {
    const strip = rail.current;
    const active = strip?.querySelector('[aria-current="location"]');
    if (!strip || !active || strip.scrollHeight <= strip.clientHeight) return;
    const rect = strip.getBoundingClientRect(), tick = active.getBoundingClientRect();
    if (tick.top < rect.top) strip.scrollTop += tick.top - rect.top;
    else if (tick.bottom > rect.bottom) strip.scrollTop += tick.bottom - rect.bottom;
  }, [current]);

  function previewAt(button: HTMLButtonElement, index: number, text: string) {
    const box = button.closest('nav')!.getBoundingClientRect(), tick = button.getBoundingClientRect();
    setPreview({ index, text, top: tick.top + tick.height / 2 - box.top });
  }

  return <nav className="agent-message-rail" aria-label={uiText("消息导航")} onMouseLeave={() => setPreview(undefined)}>
    <div className="agent-message-ticks" ref={rail} onScroll={() => setPreview(undefined)}>
      {runs.map((run, index) => {
        const label = summary(run.prompt);
        const selected = run.id === current || (!current && index === runs.length - 1);
        const nearby = preview && tickProfile[Math.abs(index - preview.index)];
        const style = nearby ? { '--tick-scale': nearby.width / tickProfile[0].width, '--tick-opacity': nearby.opacity } as CSSProperties : undefined;
        return <button type="button" key={run.id} aria-label={uiText("第 {0} 轮 {1}", index + 1, label)}
          aria-current={selected ? 'location' : undefined} data-preview={preview?.index === index || undefined}
          tabIndex={selected ? 0 : -1} style={style}
          onMouseEnter={event => previewAt(event.currentTarget, index, label)} onFocus={event => previewAt(event.currentTarget, index, label)}
          onBlur={() => setPreview(undefined)} onKeyDown={event => {
            const buttons = rail.current?.querySelectorAll('button');
            const target = event.key === 'Home' ? 0 : event.key === 'End' ? runs.length - 1
              : event.key === 'ArrowUp' ? index - 1 : event.key === 'ArrowDown' ? index + 1 : undefined;
            if (target !== undefined) { event.preventDefault(); buttons?.[Math.min(runs.length - 1, Math.max(0, target))]?.focus(); }
          }} onClick={() => jump(run.id, () => {
            jumpedTo.current = scroll.current?.scrollTop;
            setCurrent(run.id);
          })}><span /></button>;
      })}
    </div>
    {preview && <div className="agent-message-tick-preview" style={{ top: `clamp(24px, ${preview.top}px, calc(100% - 24px))` }}
      aria-hidden="true"><span>{preview.text}</span></div>}
  </nav>;
}
