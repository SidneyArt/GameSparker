import { createHmac } from 'node:crypto';
import type { FastifyReply } from 'fastify';
import type { Role, TrialStatus } from '../shared/contracts.ts';
import type { Config } from './config.ts';
import type { Executor } from './database.ts';
import { sha256 } from './files.ts';

const cookie = 'gs_trial';
export const trialToken = /^[a-f0-9]{64}$/;
export const ownerLogin = (id: string) => '访客-' + id;
export const reviewerLogin = (id: string) => '试用评审-' + id;

export interface TrialSession {
  id: string;
  projectId: string | null;
  state: TrialStatus['state'];
  role: Role;
  expiresAt: Date;
  exportUntil: Date;
}

export function trialKey(config: Config, scope: 'owner' | 'reviewer', value: string) {
  return createHmac('sha256', config.trial!.secret).update(scope + ':' + value).digest('hex');
}

export async function readTrialSession(db: Executor, header: string | undefined) {
  const key = header?.split(';').map(part => part.trim()).find(part => part.startsWith(cookie + '='))?.slice(cookie.length + 1);
  if (!key || !trialToken.test(key)) return null;
  return (await db.query<TrialSession>(`SELECT id,project_id AS "projectId",
    CASE WHEN export_until<=clock_timestamp() AND status IN ('active','expired_readonly') THEN 'cleanup_pending'
         WHEN status='active' AND expires_at<=clock_timestamp() THEN 'expired_readonly' ELSE status END AS state,
    CASE WHEN owner_key=$1 THEN 'owner' ELSE 'reviewer' END AS role,
    expires_at AS "expiresAt",export_until AS "exportUntil"
    FROM trial_workspaces WHERE owner_key=$1 OR reviewer_key=$1`, [sha256(key)])).rows[0] ?? null;
}

export function trialCookie(config: Config, reply: FastifyReply, key: string, until: Date) {
  const seconds = Math.max(60, Math.ceil((until.getTime() - Date.now()) / 1000) + 86400);
  const attributes = 'Path=/api; HttpOnly; SameSite=Strict; Max-Age=' + seconds;
  reply.header('Set-Cookie', cookie + '=' + key + '; ' + attributes + (config.origin.protocol === 'https:' ? '; Secure' : ''));
}
