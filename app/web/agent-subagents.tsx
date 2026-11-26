import { lazy, Suspense, useId, useLayoutEffect, useRef, useState } from 'react';
import type { AgentInputRequest, AgentSessionActivity, AgentSubagent, Runner } from '../shared/contracts.ts';
import { AgentProviderLogo } from './agent-provider-logo.tsx';
import { api, describeError, json } from './api.ts';
import { uiText } from './language.ts';
import { Icon, ToolPopover } from './workspace-chrome.tsx';
import './agent-subagents.css';

const Markdown = lazy(() => import('./agent-markdown.tsx'));
const activityLabel = {
  queued: 'Agent 已排队', running: 'Agent 正在工作', approval: 'Agent 等待审批', input: 'Agent 等待回复', failed: 'Agent 运行失败',
};
const subagentStatusLabel = {
  pending: '等待开始', running: '工作中', completed: '已完成', failed: '处理失败', stopped: '已停止', unknown: '状态暂不可用',
};
export const subagentTitle = (agent?: AgentSubagent) => agent?.name || agent?.role || uiText('子代理');

export function AgentSessionIcon({ runner, activity }: { runner?: Runner; activity?: AgentSessionActivity | null }) {
  const label = activity && uiText(activityLabel[activity]);
  return <span className="agent-session-icon" title={label || undefined}>
    {runner ? <AgentProviderLogo runner={runner} /> : <Icon name="chat" />}
    {activity && <span className="agent-session-badge" data-state={activity} role="img" aria-label={label || undefined}>
      {(activity === 'approval' || activity === 'input' || activity === 'failed') && <span aria-hidden="true">!</span>}
    </span>}
  </span>;
}

export function subagentActivity(agent: AgentSubagent | undefined, waiting = false): AgentSessionActivity | null {
  if (waiting) return 'input';
  if (agent?.status === 'pending') return 'queued';
  return agent?.status === 'running' || agent?.status === 'failed' ? agent.status : null;
}

const focusActiveTab = () => requestAnimationFrame(() =>
  document.querySelector<HTMLElement>('#agent-panel [role="tab"][aria-selected="true"]')?.focus({ preventScroll: true }));

export function SubagentList({ agents, waiting, scope, openAgent }: {
  agents: AgentSubagent[]; waiting: string[]; scope: string; openAgent(id: string): void;
}) {
  const key = 'gamesparker-subagents-hide-finished:' + scope;
  const [hideFinished, setHideFinished] = useState(() => {
    try { return localStorage.getItem(key) === '1'; } catch { return false; }
  });
  if (!agents.length) return null;
  const finished = agents.filter(agent => agent.status === 'completed' || agent.status === 'stopped');
  const visible = hideFinished ? agents.filter(agent => !finished.includes(agent) || waiting.includes(agent.id)) : agents;
  const label = uiText('{0} 个子代理', visible.length);
  return <div className="agent-subagent-list">
    <ToolPopover label={label} icon="branch" menuWidth={300} placement="above">
      {close => <div className="agent-subagent-menu">
        {finished.length > 0 && <button type="button" className="agent-subagent-filter" onClick={() => {
          setHideFinished(!hideFinished);
          try { localStorage.setItem(key, hideFinished ? '0' : '1'); } catch { /* Keep this view usable without local storage. */ }
        }}><Icon name={hideFinished ? 'restoreArchive' : 'archive'} />
          {uiText(hideFinished ? '显示已完成的子代理' : '收起已完成的子代理')}
          <small>{finished.length}</small></button>}
        <ul>{visible.map(agent => {
          const needsInput = waiting.includes(agent.id);
          const status = uiText(needsInput ? activityLabel.input : subagentStatusLabel[agent.status]);
          return <li key={agent.id}>
            <button type="button" title={agent.task || subagentTitle(agent)} onClick={() => {
              close();
              openAgent(agent.id);
              focusActiveTab();
            }}>
              <AgentSessionIcon runner="codex" activity={subagentActivity(agent, needsInput)} />
              <span className="agent-subagent-option"><strong className="truncate">{subagentTitle(agent)}</strong>
                {(agent.role && agent.role !== subagentTitle(agent) || agent.task) && <small className="truncate">{agent.role && agent.role !== subagentTitle(agent) ? agent.role : agent.task}</small>}
              </span>
              <small className="agent-subagent-status" data-state={agent.status}>{status}</small>
            </button>
          </li>;
        })}</ul>
        {!visible.length && <p className="muted">{uiText('暂无进行中的子代理。')}</p>}
      </div>}
    </ToolPopover>
  </div>;
}

function ChildMessage({ text }: { text: string }) {
  return <div className="agent-answer"><Suspense fallback={<p>{text}</p>}><Markdown answer={text} /></Suspense></div>;
}

export function SubagentPanel({ tabId, hidden, agent, loading, error, pending, parent, openParent, children, waiting, openAgent }: {
  tabId: string; hidden: boolean; agent?: AgentSubagent; loading: boolean; error?: string; pending: boolean;
  parent: string; openParent(): void; children: AgentSubagent[]; waiting: string[]; openAgent(id: string): void;
}) {
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    if (!hidden && follow.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [agent?.entries, hidden]);
  return <section id={'agent-session-' + tabId} className="agent-session agent-subagent-panel" role="tabpanel"
    aria-labelledby={'agent-tab-' + tabId} tabIndex={0} hidden={hidden}>
    <div className="agent-panel-body">
      <div className="agent-subagent-header">
        <AgentSessionIcon runner="codex" activity={subagentActivity(agent, pending)} />
        <div className="agent-subagent-identity"><strong className="truncate">{subagentTitle(agent)}</strong>
          {agent && <small className="truncate">{[agent.role !== subagentTitle(agent) && agent.role, agent.model].filter(Boolean).join(' · ')}</small>}
        </div>
        {agent && <small className="agent-subagent-status" data-state={agent.status}>{uiText(pending ? activityLabel.input : subagentStatusLabel[agent.status])}</small>}
      </div>
      <div className="messages agent-subagent-messages" ref={log} onScroll={event => {
        const box = event.currentTarget;
        follow.current = box.scrollHeight - box.scrollTop - box.clientHeight < 48;
      }}>
        {agent?.task && <div className="agent-subagent-task"><small>{uiText('委派任务')}</small><ChildMessage text={agent.task} /></div>}
        {agent?.entries.map(entry => entry.kind === 'tool'
          ? <div key={entry.id} className="agent-subagent-tool" title={entry.detail} data-failed={entry.failed || undefined}>
            <Icon name={entry.phase === 'started' ? 'reload' : 'terminal'} /><span className="truncate">{uiText(entry.name)}</span>
            {entry.detail && <small className="truncate">{entry.detail}</small>}
          </div>
          : entry.kind === 'task' ? <div key={entry.id} className="agent-subagent-task"><small>{uiText('后续指示')}</small><ChildMessage text={entry.text} /></div>
            : <ChildMessage key={entry.id} text={entry.text} />)}
        {error && <p className="error" role="alert">{uiText(error)}</p>}
        {!agent?.entries.length && !error && <p className="muted">
          {uiText(loading ? '正在读取子代理…' : agent ? '暂时没有子代理活动。' : '找不到该子代理的记录。')}
        </p>}
      </div>
      <div className="agent-subagent-footer">
        {agent && <SubagentList agents={children} waiting={waiting} scope={tabId} openAgent={openAgent} />}
        <div className="agent-subagent-parent">
          <span className="truncate" title={parent}>{parent}</span>
          <button type="button" onClick={() => { openParent(); focusActiveTab(); }}><Icon name="arrow" className="back-arrow" />
            {uiText('返回父会话')}
          </button>
        </div>
      </div>
    </div>
  </section>;
}

export function RunInputRequest({ request, path, child, openChild }: {
  request: AgentInputRequest; path: string; child?: AgentSubagent; openChild?: () => void;
}) {
  const id = useId();
  const [choices, setChoices] = useState<Record<string, number>>({});
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [resolved, setResolved] = useState(false);
  const [error, setError] = useState('');
  const answers = request.questions.map(question => {
    const choice = Object.hasOwn(choices, question.id) ? choices[question.id] : undefined;
    const custom = Object.hasOwn(values, question.id) ? values[question.id].trim() : undefined;
    return [question.id, choice !== undefined && choice >= 0 ? question.options[choice]?.label
      : !question.options.length || choice === -1 ? custom : undefined] as const;
  });
  async function respond(skip = false) {
    setBusy(true);
    setError('');
    try {
      await api(path, json('POST', { answers: skip ? null : Object.fromEntries(answers) }));
      setResolved(true);
      setValues({});
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }
  if (resolved) return null;
  return <form className="agent-approval agent-input-request" aria-labelledby={id} onSubmit={event => {
    event.preventDefault();
    if (!busy && answers.every(([, value]) => value)) void respond();
  }}>
    <strong id={id}><Icon name="chat" />{uiText('Agent 需要你的回复')}
      {child && openChild && <button className="plain truncate" type="button" onClick={openChild}>{subagentTitle(child)}</button>}
    </strong>
    {request.questions.map((question, index) => {
      const choice = Object.hasOwn(choices, question.id) ? choices[question.id] : undefined;
      return <fieldset key={question.id} disabled={busy}>
        <legend>{question.header && <span>{question.header}</span>}{question.question}</legend>
        {question.options.map((option, i) => <label className="agent-input-option" key={i}>
          <input type="radio" name={id + '-' + index} checked={choice === i}
            onChange={() => setChoices(current => ({ ...current, [question.id]: i }))} />
          <span>{option.label}{option.description && <small>{option.description}</small>}</span>
        </label>)}
        {Boolean(question.options.length) && question.isOther && <label className="agent-input-option">
          <input type="radio" name={id + '-' + index} checked={choice === -1}
            onChange={() => setChoices(current => ({ ...current, [question.id]: -1 }))} />{uiText('其他')}
        </label>}
        {(!question.options.length || choice === -1) && <input type={question.isSecret ? 'password' : 'text'} autoComplete="off"
          aria-label={question.question} placeholder={uiText('输入答案')} value={Object.hasOwn(values, question.id) ? values[question.id] : ''} maxLength={4000}
          onChange={event => setValues(current => ({ ...current, [question.id]: event.target.value }))} />}
      </fieldset>;
    })}
    {error && <p role="alert" className="error">{uiText(error)}</p>}
    <div className="row">
      <button type="button" onClick={() => void respond(true)} disabled={busy}>{uiText('跳过')}</button>
      <button type="submit" className="primary" disabled={busy || answers.some(([, value]) => !value)}>{uiText('提交')}</button>
    </div>
  </form>;
}
