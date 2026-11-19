import { execFile } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppError } from './config.ts';
import type { Config } from './config.ts';
import type { Executor } from './database.ts';
import type { Project, Role } from '../shared/contracts.ts';

const exec = promisify(execFile);
declare module 'fastify' {
  interface FastifyRequest { login: string }
}

function sameSecret(a: string, b: string) {
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function protect(app: FastifyInstance, db: Executor, config: Config) {
  const identities = new Map<string, { login: string; until: number }>();
  app.decorateRequest('login', '');
  app.addHook('onRequest', async request => {
    const expected = config.origin.host;
    if (request.host !== expected) throw new AppError(403, '请从 GameSparker 的配置地址打开工作区。');
    if (request.headers.origin && request.headers.origin !== config.origin.origin) {
      throw new AppError(403, '此请求的页面来源与工作区不一致。');
    }
    if (request.headers['sec-fetch-site'] === 'cross-site') {
      throw new AppError(403, '请在工作区页面内发起请求。');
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
      const member = await db.query('SELECT 1 FROM project_members WHERE login = $1 LIMIT 1', [login]);
      if (!member.rowCount) throw new AppError(403, '该账号尚未被加入 GameSparker 项目。');
    }
    request.login = login;
  });
}

function validAdmin(request: FastifyRequest, config: Config) {
  const authorization = request.headers.authorization;
  return Boolean(config.adminToken && authorization && sameSecret(authorization, `Bearer ${config.adminToken}`));
}

export async function requireProject(db: Executor, projectId: string, login: string, role?: Role): Promise<Project> {
  const result = await db.query<Project>(`SELECT p.id, p.name, p.tutorial, m.role, p.created_at AS "createdAt"
    FROM projects p JOIN project_members m ON m.project_id = p.id
    WHERE p.id = $1 AND m.login = $2`, [projectId, login]);
  const project = result.rows[0];
  if (!project) throw new AppError(404, '找不到该项目。');
  if (role && project.role !== role) throw new AppError(403, '当前角色没有此操作权限。');
  return project;
}
