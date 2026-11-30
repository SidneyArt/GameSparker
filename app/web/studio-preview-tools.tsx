import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { describeError } from './api.ts';
import { uiText } from './language.ts';
import { studioPlaytest, type PreviewDiagnosticsSection } from './studio-playtest.ts';
import { Icon } from './workspace-chrome.tsx';

interface DiagnosticRow { id: number; kind: string; text: string; detail: string }
const sections = [['elements', '元素'], ['console', '控制台'], ['network', '网络']] as const;
const emptyRows = { elements: '暂无可查看的元素。', console: '暂无控制台消息。', network: '暂无资源加载记录。' };

function makeRows(value: unknown): DiagnosticRow[] {
  if (!Array.isArray(value)) throw new Error('无法读取试玩调试信息。');
  return value.slice(0, 50).filter(entry => entry && Number.isSafeInteger(entry.id)
    && typeof entry.kind === 'string' && typeof entry.text === 'string' && typeof entry.detail === 'string').map(entry => ({
    id: entry.id, kind: entry.kind.slice(0, 100), text: entry.text.slice(0, 350), detail: entry.detail.slice(0, 180),
  }));
}

export function StudioPreviewTools({ id, frame, close }: { id: string; frame: RefObject<HTMLIFrameElement | null>; close(): void }) {
  const [section, setSection] = useState<PreviewDiagnosticsSection>('console');
  const [refresh, setRefresh] = useState(0);
  const [data, setData] = useState<{ section: PreviewDiagnosticsSection; rows: DiagnosticRow[]; error?: string }>();
  const clearPending = useRef(false);

  useEffect(() => {
    if (!frame.current) return;
    const target = frame.current;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load(clear = false) {
      try {
        const reply = await studioPlaytest(target, { action: 'previewDiagnostics', section, clear },
          AbortSignal.any([controller.signal, AbortSignal.timeout(2500)]));
        if (controller.signal.aborted) return;
        if ('error' in reply) throw new Error(reply.error);
        setData({ section, rows: makeRows(reply.value.rows) });
      } catch (error) {
        if (!controller.signal.aborted) setData({ section, rows: [], error: describeError(error) });
      }
      if (!controller.signal.aborted && section !== 'elements') timer = setTimeout(load, 700);
    }
    const clear = clearPending.current && section === 'console';
    clearPending.current = false;
    void load(clear);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [frame, refresh, section]);

  const current = data?.section === section ? data : undefined;
  return <section id={id} className="studio-preview-tools" aria-label={uiText('试玩开发者工具')}>
    <header>
      <div role="group" aria-label={uiText('调试面板')}>
        {sections.map(([key, label]) => <button key={key} type="button" className="plain" aria-pressed={section === key}
          onClick={() => setSection(key)}>{uiText(label)}</button>)}
      </div>
      <div className="row">
        {section === 'console' && <button type="button" className="plain" onClick={() => {
          clearPending.current = true; setRefresh(value => value + 1);
        }}>{uiText('清空控制台')}</button>}
        <button type="button" className="plain-icon" aria-label={uiText('刷新调试信息')} onClick={() => setRefresh(value => value + 1)}><Icon name="refresh" /></button>
        <button type="button" className="plain-icon" aria-label={uiText('关闭开发者工具')} onClick={close}><Icon name="close" /></button>
      </div>
    </header>
    <div className="studio-preview-diagnostics" aria-label={uiText(sections.find(([key]) => key === section)![1])}>
      {current?.error ? <p role="alert">{uiText(current.error)}</p>
        : !current ? <p role="status">{uiText('正在读取调试信息…')}</p>
        : !current.rows.length ? <p>{uiText(emptyRows[section])}</p>
        : <ul>{current.rows.map((row, index) => <li key={`${row.id}:${index}`} data-kind={row.kind}>
          {section !== 'elements' && <span className="studio-diagnostic-kind">{row.kind === 'blocked' ? uiText('已阻止') : row.kind}</span>}
          <code>{row.text}</code>{row.detail && <small>{row.detail}</small>}
        </li>)}</ul>}
    </div>
  </section>;
}
