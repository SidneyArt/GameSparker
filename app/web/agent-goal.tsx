import type { ConversationGoal, GoalChange } from '../shared/contracts.ts';
import { uiText } from './language.ts';
import { Icon, ToolPopover } from './workspace-chrome.tsx';

export function goalShortcut(draft: string): 'open' | GoalChange | undefined {
  const match = /^\s*[/／]goal(?:\s+([\s\S]*))?$/i.exec(draft);
  if (!match) return;
  const objective = match[1]?.trim();
  if (!objective) return 'open';
  const action = objective.toLowerCase();
  if (action === 'pause' || action === 'resume' || action === 'clear') return { action };
  return { action: 'set', objective };
}

export function AgentGoalProgress({ goal, running, busy, edit, change }: {
  goal: ConversationGoal;
  running: boolean;
  busy: boolean;
  edit?: () => void;
  change(value: GoalChange): void;
}) {
  const stages = goal.stages ?? [];
  const state = goal.status === 'completed' ? '目标已完成' : goal.status === 'paused' ? '目标已暂停'
    : !stages.length ? running ? '正在拆分目标阶段' : '目标待拆分' : running ? '目标进行中' : '目标待继续';
  return <section className="agent-goal-progress" aria-label={uiText('会话目标')}>
    <div className="agent-goal-heading">
      <Icon name="target" /><strong>{uiText('会话目标')}</strong>
      <small className="agent-goal-state" role="status" data-status={goal.status}>{uiText(state)}</small>
      {edit && <ToolPopover label="" title={uiText('目标操作')} tooltip={uiText('目标操作')} icon="dots" placement="above" menuWidth={140}>
        {close => <>
          <button type="button" disabled={busy} onClick={() => { close(); edit(); }}>{uiText('编辑目标')}</button>
          {goal.status !== 'completed' && <button type="button" disabled={busy} onClick={() => {
            close(); change({ action: goal.status === 'paused' ? 'resume' : 'pause' });
          }}>{uiText(goal.status === 'paused' ? '恢复目标' : '暂停目标')}</button>}
          <button type="button" disabled={busy} onClick={() => { close(); change({ action: 'clear' }); }}>{uiText('清除目标')}</button>
        </>}
      </ToolPopover>}
    </div>
    <p className="agent-goal-objective">{goal.objective}</p>
    {stages.length > 0 && <ol className="agent-goal-stages" aria-label={uiText('目标阶段')}>
      {stages.map(({ step, status }, index) => <li key={index} data-status={status}>
        <Icon name={status === 'completed' ? 'check' : status === 'in_progress' ? 'clock' : 'circle'} />
        <span>{step}</span>
        <small>{uiText(status === 'completed' ? '已完成' : status === 'pending' ? '待开始'
          : goal.status === 'paused' ? '已暂停' : running ? '进行中' : '待继续')}</small>
      </li>)}
    </ol>}
  </section>;
}
