import { sshRequests } from './ssh-workspace.ts';
import { execFile } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppError } from './config.ts';
import type { Config } from './config.ts';
import type { Executor } from './database.ts';
import type { Project, Role } from '../shared/contracts.ts';
import { ownerLogin, readTrialSession } from './trial-auth.ts';
import type { TrialSession } from './trial-auth.ts';

const exec = promisify(execFile);
declare module 'fastify' {
  interface FastifyRequest { login: string; trialSession: TrialSession | null }
}

function sameSecret(a: string, b: string) {
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function protect(app: FastifyInstance, db: Executor, config: Config) {
  const identities = new Map<string, { login: string; until: number }>();
  app.decorateRequest('login', '');
  app.decorateRequest('trialSession', null);
  app.addHook('onRequest', async request => {
    if (sshRequests.has(request.raw)) {
      if (request.host !== 'workspace.gamesparker.invalid' || request.headers.origin && request.headers.origin !== 'https://workspace.gamesparker.invalid'
        || request.headers['sec-fetch-site'] === 'cross-site') throw new AppError(403, '工作区来源无效。');
      request.login = config.owner;
      return;
    }
    if (config.desktopWorkspaceToken) {
      const token = request.headers['x-gamesparker-workspace-token'];
      if (typeof token !== 'string' || !sameSecret(token, config.desktopWorkspaceToken)) {
        throw new AppError(403, '请从 GameSparker 客户端打开本机工作区。');
      }
    } else if (request.host !== config.origin.host) {
      throw new AppError(403, '请从 GameSparker 的配置地址打开工作区。');
    }
    if (request.headers.origin && request.headers.origin !== config.origin.origin) {
      throw new AppError(403, '此请求的页面来源与工作区不一致。');
    }
    if (request.headers['sec-fetch-site'] === 'cross-site') {
      throw new AppError(403, '请在工作区页面内发起请求。');
    }
    if (config.trial) {
      const route = request.routeOptions.url ?? '';
      if (!route.startsWith('/api/')) return;
      const session = await readTrialSession(db, request.headers.cookie);
      request.trialSession = session;
      if (session) request.login = ownerLogin(session.id);
      if (route === '/api/bootstrap' || route === '/api/health' || route === '/api/trial/start') return;
      if (!session) throw new AppError(401, '请先开始试用。');
      if (!session.projectId || !['active', 'expired_readonly'].includes(session.state)) throw new AppError(410, '试用导出期限已结束。');
      if (session.state === 'expired_readonly' && !['GET', 'HEAD'].includes(request.method)) {
        throw new AppError(409, '试用已到期，导出期限内可继续查看和下载。');
      }
      if ((request.params as { projectId?: string })?.projectId && (request.params as { projectId: string }).projectId !== session.projectId) {
        throw new AppError(404, '找不到该项目。');
      }
      return;
    }
    if (config.localMode || validAdmin(request, config)) {
      request.login = config.owner;
      return;
    }
    const ip = request.ip;
    const cached = identities.get(ip);
    let login = cached?.until && cached.until > Date.now() ? cached.login : '';
    if (!login) {
      try {
        const { stdout } = await exec('tailscale', ['whois', '--json', ip], { timeout: 2000, maxBuffer: 64 * 1024 });
        login = JSON.parse(stdout).UserProfile?.LoginName ?? '';
        if (login) {
          if (identities.size >= 256) identities.clear();
          identities.set(ip, { login, until: Date.now() + 30_000 });
        }
      } catch { /* An unidentified address cannot reach the workspace. */ }
    }
    if (!login) throw new AppError(401, '请从已授权的 Tailscale 设备进入。');
    if (login !== config.owner) {
      const member = await db.query("SELECT 1 FROM project_members WHERE login=$1 AND role='owner' LIMIT 1", [login]);
      if (!member.rowCount) throw new AppError(403, '该账号没有可访问的个人工程。');
    }
    request.login = login;
  });
}

function validAdmin(request: FastifyRequest, config: Config) {
  const authorization = request.headers.authorization;
  return Boolean(config.adminToken && authorization && sameSecret(authorization, `Bearer ${config.adminToken}`));
}

export async function requireProject(db: Executor, projectId: string, login: string, role?: Role): Promise<Project> {
  const result = await db.query<Project>(`${ownedProjects} WHERE p.id=$1 AND m.login=$2`, [projectId, login]);
  const project = result.rows[0];
  if (!project) throw new AppError(404, '找不到该项目。');
  if (role && project.role !== role) throw new AppError(403, '当前角色没有此操作权限。');
  return project;
}

export const projectVersionMode = `((p.location IS NULL AND NOT p.local_sample) OR NULLIF(p.location->>'svnUrl','') IS NOT NULL) AS "usesVersions"`;
export const projectPlugins = `jsonb_build_object('blender',p.blender_enabled) AS plugins`;
export const ownedProjects = `SELECT p.id, p.name, p.tutorial, m.role, p.created_at AS "createdAt", p.location, p.local_sample AS "localSample", md5(p.icon) AS "iconRevision", ${projectVersionMode}, ${projectPlugins}
  FROM projects p JOIN project_members m ON m.project_id=p.id AND m.role='owner'`;
