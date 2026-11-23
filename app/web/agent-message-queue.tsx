import { useState } from 'react';
import type { AgentRun } from '../shared/contracts.ts';
import { uiText } from './language.ts';
import { Icon } from './workspace-chrome.tsx';

interface Props {
  runs: AgentRun[];
  disabled: boolean;
  canSteer(run: AgentRun): boolean;
  change(id: string, prompt?: string): Promise<boolean>;
  steer(id: string): Promise<boolean>;
}

export function AgentMessageQueue({ runs, disabled, canSteer, change, steer }: Props) {
  const [editing, setEditing] = useState<{ id: string; prompt: string }>();
  const [busy, setBusy] = useState(false);
  const locked = disabled || busy;
  if (!runs.length) return null;

  async function act(operation: () => Promise<boolean>) {
    if (locked) return;
    setBusy(true);
    try { if (await operation()) setEditing(undefined); }
    finally { setBusy(false); }
  }

  return <section className="agent-message-queue" aria-label={uiText('排队消息')}>
    <header><Icon name="clock" /><strong>{uiText('排队消息')}</strong><span>{runs.length}</span></header>
    <ul>
      {runs.map(run => <li key={run.id}>
        {editing?.id === run.id ? <form onSubmit={event => { event.preventDefault(); void act(() => change(run.id, editing.prompt.trim())); }}>
          <textarea aria-label={uiText('编辑排队消息')} autoFocus value={editing.prompt} maxLength={8000} disabled={locked}
            onChange={event => setEditing({ id: run.id, prompt: event.currentTarget.value })}
            onKeyDown={event => {
              if (event.key === 'Escape' && !busy) { event.preventDefault(); setEditing(undefined); }
            }} />
          <div className="agent-queue-actions">
            <button type="button" disabled={locked} onClick={() => setEditing(undefined)}>{uiText('取消')}</button>
            <button type="submit" disabled={locked || !editing.prompt.trim()}>{uiText('保存')}</button>
          </div>
        </form> : <>
          <span className="truncate" title={run.prompt}>{run.prompt}</span>
          <div className="agent-queue-actions">
            {!run.goalAction && <>
              <button type="button" className="queue-steer" disabled={locked || !canSteer(run)}
                title={uiText(canSteer(run) ? '引导当前轮次' : '此消息当前只能排队发送。')}
                onClick={() => void act(() => steer(run.id))}><Icon name="target" />{uiText('引导')}</button>
              <button type="button" className="plain-icon" disabled={locked} aria-label={uiText('编辑排队消息')} title={uiText('编辑排队消息')}
                onClick={() => setEditing({ id: run.id, prompt: run.prompt })}><Icon name="edit" /></button>
            </>}
            <button type="button" className="plain-icon" disabled={locked} aria-label={uiText('移出队列')} title={uiText('移出队列')}
              onClick={() => void act(() => change(run.id))}><Icon name="close" /></button>
          </div>
        </>}
      </li>)}
    </ul>
  </section>;
}
