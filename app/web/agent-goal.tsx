import type { CodexGoal, GoalChange } from '../shared/contracts.ts';
import { getLanguage, uiText } from './language.ts';
import { Icon, ToolPopover } from './workspace-chrome.tsx';

export function goalShortcut(draft: string): 'open' | GoalChange | undefined {
  const match = /^\s*[/／]goal(?:\s+([\s\S]*))?$/i.exec(draft);
  if (!match) return;
  const objective = match[1]?.trim();
  if (!objective || objective.toLowerCase() === 'edit') return 'open';
  const action = objective.toLowerCase();
  if (action === 'pause' || action === 'resume' || action === 'clear') return { action };
  return { action: 'set', objective };
}

const statusLabels: Record<CodexGoal['status'], string> = {
  active: '目标进行中', paused: '目标已暂停', blocked: '目标受阻',
  usageLimited: '已达用量上限', budgetLimited: '已达目标预算', complete: '目标已完成',
};

export function AgentGoalBar({ goal, running, busy, edit, change }: {
  goal: CodexGoal;
  running: boolean;
  busy: boolean;
  edit?: () => void;
  change(value: GoalChange): void;
}) {
  const pause = goal.status === 'active' && running;
  const action = pause ? '暂停目标' : '恢复目标';
  const usage = new Intl.NumberFormat(getLanguage(), { notation: 'compact' });
  const duration = goal.timeUsedSeconds >= 60
    ? uiText('{0} 分 ', Math.floor(goal.timeUsedSeconds / 60)) + uiText('{0} 秒', goal.timeUsedSeconds % 60)
    : uiText('{0} 秒', goal.timeUsedSeconds);
  return <section className="agent-goal" aria-label={uiText('会话目标')}>
    <details>
      <summary>
        <Icon name="target" />
        <span className="truncate" title={goal.objective}>{goal.objective}</span>
        <small data-status={goal.status} role="status">
          {uiText(goal.status === 'active' && !running ? '目标待恢复' : statusLabels[goal.status])}
        </small>
        <Icon name="down" />
      </summary>
      <div className="agent-goal-details">
        <p>{goal.objective}</p>
        <small>{duration} · {usage.format(goal.tokensUsed)}{goal.tokenBudget != null && ' / ' + usage.format(goal.tokenBudget)} tokens</small>
      </div>
    </details>
    {edit && <div className="agent-goal-actions">
      {goal.status !== 'complete' && <button type="button" className="plain-icon" disabled={busy}
        aria-label={uiText(action)} title={uiText(action)} onClick={() => change({ action: pause ? 'pause' : 'resume' })}>
        <Icon name={pause ? 'pause' : 'play'} />
      </button>}
      <ToolPopover label="" title={uiText('目标操作')} tooltip={uiText('目标操作')} icon="dots" placement="above" menuWidth={140}>
        {close => <>
          <button type="button" disabled={busy} onClick={() => { close(); edit(); }}>{uiText('编辑目标')}</button>
          <button type="button" disabled={busy} onClick={() => { close(); change({ action: 'clear' }); }}>{uiText('清除目标')}</button>
        </>}
      </ToolPopover>
    </div>}
  </section>;
}
