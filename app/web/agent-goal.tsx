import type { AgentRun, ConversationGoal, GoalChange } from '../shared/contracts.ts';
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

export function AgentGoalProgress({ goal, runStatus, starting, planMode, busy, edit, change }: {
  goal: ConversationGoal;
  runStatus?: AgentRun['status'];
  starting: boolean;
  planMode: boolean;
  busy: boolean;
  edit?: () => void;
  change(value: GoalChange): void;
}) {
  const stages = goal.stages ?? [];
  const running = runStatus === 'running';
  const queued = runStatus === 'queued';
  let state = '目标尚未开始';
  if (goal.status === 'completed') state = '目标已完成';
  else if (goal.status === 'paused') state = '目标已暂停';
  else if (queued) state = '目标已排队';
  else if (running) state = stages.length ? '目标进行中' : '正在拆分目标阶段';
  else if (starting) state = '正在启动目标…';
  else if (planMode) state = '请关闭计划模式后启动目标。';
  else if (runStatus === 'failed') state = '目标运行失败';
  else if (stages.length) state = '目标待继续';
  else if (runStatus === 'succeeded') state = '本轮未报告目标阶段';
  const startLabel = runStatus === 'failed' ? '重试目标' : stages.length || runStatus ? '继续目标' : '开始目标';
  return <section className="agent-goal-progress" aria-label={uiText('会话目标')}>
    <div className="agent-goal-heading">
      <Icon name="target" /><strong>{uiText('会话目标')}</strong>
      <small className="agent-goal-state truncate" role="status" title={uiText(state)} data-status={goal.status}>{uiText(state)}</small>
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
    {edit && goal.status === 'active' && !running && !queued && !starting && !planMode &&
      <button type="button" className="plain agent-goal-start" disabled={busy} onClick={() => change({ action: 'resume' })}>
        <Icon name="play" />{uiText(startLabel)}
      </button>}
  </section>;
}
