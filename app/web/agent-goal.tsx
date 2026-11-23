import { useEffect, useId, useRef, useState } from 'react';
import { conversationGoalLimit } from '../shared/contracts.ts';
import type { ConversationGoal, GoalChange } from '../shared/contracts.ts';
import { uiText } from './language.ts';
import { Icon } from './workspace-chrome.tsx';

export function goalShortcut(draft: string): 'open' | GoalChange | undefined {
  const match = /^\s*[/／]goal(?:\s+([\s\S]*))?$/i.exec(draft);
  if (!match) return;
  const objective = match[1]?.trim();
  if (!objective) return 'open';
  const action = objective.toLowerCase();
  if (action === 'pause' || action === 'resume' || action === 'clear') return { action };
  return { action: 'set', objective };
}

export function AgentGoalDialog({ goal, busy, error, change, close }: {
  goal?: ConversationGoal | null;
  busy: boolean;
  error: string;
  change(value: GoalChange): void;
  close(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [objective, setObjective] = useState(goal?.objective ?? '');
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="modal agent-goal-dialog" aria-labelledby={title}
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <form onSubmit={event => { event.preventDefault(); change({ action: 'set', objective: objective.trim() }); }}>
      <header><Icon name="target" /><h2 id={title}>{uiText('会话目标')}</h2>
        {goal && <small>{uiText(goal.status === 'active' ? '目标进行中' : '目标已暂停')}</small>}</header>
      <label className="field">{uiText('要达成的结果')}
        <textarea value={objective} onChange={event => setObjective(event.target.value)} maxLength={conversationGoalLimit}
          placeholder={uiText('写下目标和验收标准…')} autoFocus disabled={busy} required />
      </label>
      {error && <p role="alert" className="error">{uiText(error)}</p>}
      <div className="agent-goal-actions">
        {goal && <>
          <button type="button" disabled={busy} onClick={() => change({ action: goal.status === 'active' ? 'pause' : 'resume' })}>
            {uiText(goal.status === 'active' ? '暂停目标' : '恢复目标')}
          </button>
          <button type="button" disabled={busy} onClick={() => change({ action: 'clear' })}>{uiText('清除目标')}</button>
        </>}
        <button type="button" className="edge" disabled={busy} onClick={close}>{uiText('取消')}</button>
        <button type="submit" className="primary" disabled={busy || !objective.trim()}>{uiText('保存目标')}</button>
      </div>
    </form>
  </dialog>;
}
