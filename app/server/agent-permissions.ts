import { randomUUID } from 'node:crypto';
import { mkdir, realpath, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { z } from 'zod';
import type { AgentApproval, AgentPermissionMode, ProjectLocation } from '../shared/contracts.ts';
import { AppError } from './config.ts';

const intent = z.object({ title: z.string().min(1).max(200), detail: z.string().max(16_000).optional(), cwd: z.string().max(4096).optional() });

export class TurnApprovals {
  private pending = new Map<string, { approval: AgentApproval; resolve(value: boolean): void }>();
  private readonly signal: AbortSignal;
  private closed = false;

  constructor(signal: AbortSignal) { this.signal = signal; }

  current() { return [...this.pending.values()].map(item => item.approval); }

  async request(input: unknown): Promise<boolean> {
    const parsed = intent.safeParse(input);
    if (!parsed.success || this.closed || this.signal.aborted || this.pending.size >= 4) return false;
    const approval = { ...parsed.data, id: randomUUID() };
    const result = Promise.withResolvers<boolean>();
    const abort = () => this.respond(approval.id, false);
    this.pending.set(approval.id, { approval, resolve: result.resolve });
    this.signal.addEventListener('abort', abort, { once: true });
    try { return await result.promise; }
    finally { this.signal.removeEventListener('abort', abort); }
  }

  respond(id: string, allow: boolean) {
    const item = this.pending.get(id);
    if (!item) return false;
    this.pending.delete(id);
    item.resolve(allow && !this.signal.aborted);
    return true;
  }

  close() {
    this.closed = true;
    for (const id of this.pending.keys()) this.respond(id, false);
  }
}

export function codexPermission(mode: AgentPermissionMode) {
  const approvalsReviewer = mode === 'auto-review' ? 'auto_review' : 'user';
  if (mode === 'full-access') return {
    approvalPolicy: 'never', approvalsReviewer, sandbox: 'danger-full-access', sandboxPolicy: { type: 'dangerFullAccess' },
  };
  return { approvalPolicy: 'on-request', approvalsReviewer, sandbox: 'workspace-write',
    sandboxPolicy: { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false } };
}

export function projectExecutionPath(location: ProjectLocation | null | undefined, localService: boolean) {
  if (location?.host.kind === 'ssh' || (localService && location?.host.kind === 'local')) return location.directory;
}

export async function agentWorkingDirectory(sessionDirectory: string, projectDirectory?: string) {
  if (projectDirectory) {
    if (!isAbsolute(projectDirectory)) throw new AppError(409, '执行主机上的项目路径无效。');
    try {
      const cwd = await realpath(projectDirectory);
      if ((await stat(cwd)).isDirectory()) return cwd;
    } catch { /* A configured project directory must exist on this execution host. */ }
    throw new AppError(409, '执行主机无法访问项目目录。');
  }
  await mkdir(sessionDirectory, { recursive: true, mode: 0o700 });
  return sessionDirectory;
}
