import type { AgentRun, AgentSessionActivity, JobStatus } from './contracts.ts';

export function agentSessionActivity(status?: JobStatus, approval = false, input = false): AgentSessionActivity | null {
  if (status === 'running') return input ? 'input' : approval ? 'approval' : 'running';
  return status === 'queued' || status === 'failed' ? status : null;
}

export function activityFromRuns(runs: AgentRun[]): AgentSessionActivity | null {
  const run = runs.findLast(item => item.status === 'running') ??
    runs.findLast(item => item.status === 'queued') ?? runs.at(-1);
  return agentSessionActivity(run?.status, Boolean(run?.approvals?.length), Boolean(run?.inputRequests?.length));
}
