import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import type { AgentRun } from '../shared/contracts.ts';
import { Icon } from './workspace-chrome.tsx';

const number = new Intl.NumberFormat('zh-CN');
const decimal = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const tokens = (value: number) => value >= 1_000_000 ? decimal.format(value / 1_000_000) + 'M'
  : value >= 1000 ? decimal.format(value / 1000) + 'K' : number.format(value);
const duration = (ms: number) => ms >= 60_000 ? `${Math.floor(ms / 60_000)} 分 ${Math.floor(ms / 1000) % 60} 秒`
  : decimal.format(ms / 1000) + ' 秒';

function summarize(runs: AgentRun[]) {
  let rounds = 0, steps = 0, modelMs = 0, toolMs = 0, firstMs = 0, firstSamples = 0;
  let uncached = 0, cached = 0, output = 0, timedTokens = 0, timedMs = 0, hasTokens = false;
  let context: NonNullable<AgentRun['metrics']>['context'];
  for (const run of runs) {
    if (run.status !== 'queued' && run.status !== 'running') rounds++;
    const measured = run.metrics;
    if (!measured) continue;
    steps += measured.steps;
    modelMs += measured.modelMs;
    toolMs += measured.toolMs;
    if (measured.firstTokenMs !== undefined) { firstMs += measured.firstTokenMs; firstSamples++; }
    if (measured.tokens) {
      hasTokens = true;
      uncached += measured.tokens.uncachedInput;
      cached += measured.tokens.cachedInput;
      output += measured.tokens.output;
    }
    if (measured.throughput) { timedTokens += measured.throughput.tokens; timedMs += measured.throughput.milliseconds; }
    if (measured.context) context = measured.context;
  }
  return { rounds, steps, modelMs, toolMs, uncached, cached, output, hasTokens, context,
    first: firstSamples ? firstMs / firstSamples : undefined,
    cacheHit: uncached + cached > 0 ? Math.round(cached / (uncached + cached) * 100) + '%' : '—',
    rate: timedMs > 0 ? decimal.format(timedTokens * 1000 / timedMs) + ' tok/s' : '— tok/s' };
}

function StatPopover({ title, summary, children }: { title: string; summary: ReactNode; children: ReactNode }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const pinned = useRef(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const cancelClose = () => clearTimeout(closeTimer.current);
  useEffect(() => () => clearTimeout(closeTimer.current), []);

  function show() {
    cancelClose();
    const trigger = button.current!;
    const popup = panel.current!;
    const anchor = trigger.getBoundingClientRect();
    const area = trigger.closest('.composer')!.getBoundingClientRect();
    const width = Math.min(300, area.width - 24);
    popup.style.width = width + 'px';
    popup.style.left = Math.max(8, Math.min(anchor.left, area.right - width - 12, innerWidth - width - 8)) + 'px';
    popup.style.bottom = innerHeight - anchor.top + 5 + 'px';
    if (!popup.matches(':popover-open')) popup.showPopover();
  }
  function closeSoon() {
    cancelClose();
    closeTimer.current = setTimeout(() => { if (!pinned.current) panel.current?.hidePopover(); }, 170);
  }
  return <>
    <button type="button" ref={button} className="agent-stat" aria-label={title} aria-expanded={open} aria-controls={id} popoverTarget={id}
      onPointerEnter={event => { if (event.pointerType === 'mouse') show(); }} onPointerLeave={closeSoon}
      onClick={event => {
        event.preventDefault();
        if (pinned.current) panel.current?.hidePopover();
        else { pinned.current = true; show(); }
      }}>{summary}</button>
    <div id={id} ref={panel} popover="auto" className="agent-stat-popover" role="region" aria-label={title}
      onPointerEnter={cancelClose} onPointerLeave={closeSoon}
      onToggle={event => {
        setOpen(event.newState === 'open');
        if (event.newState === 'closed') pinned.current = false;
      }}>{children}</div>
  </>;
}

export function AgentMetrics({ runs }: { runs: AgentRun[] }) {
  const s = useMemo(() => summarize(runs), [runs]);
  const { context } = s;
  const percent = context ? Math.min(100, Math.max(0, Math.round(context.used / context.limit * 100))) : undefined;
  const total = s.uncached + s.cached + s.output;
  return <div className="agent-metrics" aria-label="Agent 用量统计">
    <StatPopover title="会话统计" summary={<><Icon name="gauge" /><span className="agent-stat-rounds">{s.rounds} 轮{s.steps > 0 && ` ${s.steps} 步`} · </span><span>{s.rate}</span></>}>
      <header><Icon name="gauge" /><strong>会话统计</strong><span>{s.rounds} 轮{s.steps > 0 && ` · ${s.steps} 步`}</span></header>
      <dl>
        <dt>模型用时</dt><dd>{s.steps ? duration(s.modelMs) : '—'}</dd>
        <dt>工具执行用时</dt><dd>{s.steps ? duration(s.toolMs) : '—'}</dd>
        <dt>平均首 token 等待</dt><dd>{s.first === undefined ? '—' : duration(s.first)}</dd>
        <dt>平均输出速度</dt><dd>{s.rate}</dd>
      </dl>
    </StatPopover>
    <StatPopover title="Token 用量" summary={<><Icon name="database" />
      {s.hasTokens && <span className="agent-stat-token-count">{tokens(total)} tok · </span>}<span>缓存命中 {s.cacheHit}</span></>}>
      <header><Icon name="database" /><strong>Token 用量</strong><span>{s.hasTokens ? number.format(total) + ' tok' : '—'}</span></header>
      <dl>
        <dt>缓存命中率</dt><dd>{s.cacheHit}</dd>
        <dt>未缓存输入</dt><dd>{s.hasTokens ? number.format(s.uncached) + ' tok' : '—'}</dd>
        <dt>缓存读取</dt><dd>{s.hasTokens ? number.format(s.cached) + ' tok' : '—'}</dd>
        <dt>输出</dt><dd>{s.hasTokens ? number.format(s.output) + ' tok' : '—'}</dd>
      </dl>
    </StatPopover>
    <StatPopover title="上下文占用" summary={<><span className="agent-context-ring" aria-hidden="true"
      style={{ '--context-used': `${percent ?? 0}%` } as CSSProperties} /><span>{percent === undefined ? '上下文 —' : percent + '%'}</span></>}>
      <header><strong>上下文占用{percent !== undefined && ` ${percent}%`}</strong>
        {context && <span>{context.estimated ? '约 ' : ''}{tokens(context.used)} / {tokens(context.limit)} tok</span>}
      </header>
      {context ? <div className="agent-context-details">
        <progress aria-label="上下文占用" max={context.limit} value={Math.min(context.used, context.limit)} />
        {context.output !== undefined && <small>最近一次模型回复生成了 {number.format(context.output)} 个 token。</small>}
      </div> : <p>暂无实测数据</p>}
    </StatPopover>
  </div>;
}
