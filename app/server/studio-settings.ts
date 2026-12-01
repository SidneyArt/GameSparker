import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AgentSettings } from './agent-settings.ts';
import { probeHostedBlender } from './blender.ts';
import { AppError, type Config } from './config.ts';
import { sha256 } from './files.ts';
import { hostModelSettings } from './host-model-settings.ts';
import type { BuiltinCatalog, BuiltinProviderInput } from '../shared/builtin-models.ts';
import { maxHostSkillBytes, type ProjectLocation } from '../shared/contracts.ts';
import type { ModelScopeStatus } from '../shared/modelscope.ts';
import type { StudioNetwork } from './studio-network.ts';
import { StudioSkills } from './studio-skills.ts';
import type { StudioSsh } from './studio-ssh.ts';

export class StudioSettings {
  private readonly visitors = new Map<string, Promise<AgentSettings>>();
  private readonly skillStores = new Map<string, StudioSkills>();
  private readonly defaults: Config;
  private readonly blenderExecutable: string;
  private readonly accountProvider?: (login: string) => BuiltinProviderInput | undefined;

  constructor(defaults: Config, blenderExecutable = '',
    accountProvider?: (login: string) => BuiltinProviderInput | undefined) {
    this.defaults = defaults;
    this.blenderExecutable = blenderExecutable;
    this.accountProvider = accountProvider;
  }

  private profileDirectory(login: string, destination?: string) {
    const visitor = join(this.defaults.dataDir, 'visitors', sha256(login));
    return destination ? join(visitor, 'hosts', sha256(destination)) : visitor;
  }

  skills(login: string, destination?: string): StudioSkills {
    const key = login + '\0' + (destination ?? '');
    let store = this.skillStores.get(key);
    if (!store) {
      store = new StudioSkills(join(this.profileDirectory(login, destination), 'skills'), destination ? this.skills(login) : undefined);
      this.skillStores.set(key, store);
    }
    return store;
  }

  async forVisitor(login: string, destination?: string) {
    const key = login + '\0' + (destination ?? '');
    let entry = this.visitors.get(key);
    if (!entry) {
      const visitor = this.profileDirectory(login);
      const dataDir = this.profileDirectory(login, destination);
      entry = mkdir(dataDir, { recursive: true, mode: 0o700 }).then(() => new AgentSettings({ ...this.defaults, dataDir },
        this.blenderExecutable, destination ? visitor : undefined, () => this.accountProvider?.(login)));
      this.visitors.set(key, entry);
      void entry.catch(() => { if (this.visitors.get(key) === entry) this.visitors.delete(key); });
    }
    const settings = await entry;
    await settings.load();
    return settings;
  }

  forProject(login: string, location?: ProjectLocation | null) {
    return this.forVisitor(login, location?.host.kind === 'ssh' ? location.host.destination : undefined);
  }

  skillsForProject(login: string, location?: ProjectLocation | null) {
    return this.skills(login, location?.host.kind === 'ssh' ? location.host.destination : undefined);
  }
}

export async function studioSettingsDestination(ssh: StudioSsh, login: string, hostId: string) {
  if (hostId === 'service') return undefined;
  if (!hostId.startsWith('ssh:')) throw new AppError(404, '找不到此主机。');
  return (await ssh.record(login, hostId.slice(4))).destination;
}

const unavailable = () => { throw new AppError(403, '此执行环境不提供原生智能体。'); };
const piRuntime: Parameters<typeof hostModelSettings>[1] = {
  codexBinding: unavailable, startCodexLogin: unavailable, cancelCodexLogin: unavailable, codexWeeklyQuota: unavailable,
  probeAcp: unavailable, hostSkills: unavailable,
};

const read = /^\/(?:providers|builtin|services|media-models|semantic)$/;
const write = /^\/(?:builtin|providers|pi(?:-local)?|media-models\/(?:vision|image)|semantic|generation\/(?:providers|defaults)\/[a-z0-9-]+)$/;
const probe = /^\/(?:builtin\/(?:models|connect)|pi(?:-local)?\/models|media-models\/vision\/models|semantic\/(?:models|test)|generation\/providers\/[a-z0-9-]+\/models)$/;

export function studioModelRoutes(app: FastifyInstance, registry: StudioSettings, network: StudioNetwork, ssh: StudioSsh, identity: (request: FastifyRequest) => string,
  modelScopeStatus: (login: string) => ModelScopeStatus) {
  app.route({ method: ['GET', 'PUT', 'POST', 'DELETE'], url: '/api/hosts/:hostId/agent-settings/skills',
    bodyLimit: Math.ceil(maxHostSkillBytes / 3) * 4 + 256 * 1024,
    async handler(request) {
      const login = identity(request);
      const { hostId } = request.params as { hostId: string };
      const destination = await studioSettingsDestination(ssh, login, hostId);
      return registry.skills(login, destination).manage(request.method, request.body);
    } });
  app.route({
    method: ['GET', 'PUT', 'POST', 'DELETE'], url: '/api/hosts/:hostId/agent-settings/*', bodyLimit: 256 * 1024,
    async handler(request) {
      const login = identity(request);
      const { hostId, '*': setting } = request.params as { hostId: string; '*': string };
      const destination = await studioSettingsDestination(ssh, login, hostId);
      const path = '/' + setting;
      const verb = request.method;
      if (verb === 'GET' && path === '/agents/scan') return [];
      if (path === '/blender' && (verb === 'GET' || verb === 'PUT') || path === '/blender/check' && verb === 'POST') {
        const settings = await registry.forVisitor(login, destination);
        if (verb === 'POST') z.strictObject({}).parse(request.body);
        if (verb === 'PUT') {
          const { enabled } = z.strictObject({ enabled: z.boolean() }).parse(request.body);
          if (!settings.hostedBlender) throw new AppError(503, '托管工作区未配置 Blender 执行环境。');
          await settings.changeBlender({ enabled, executable: '' });
        }
        return probeHostedBlender(settings, verb === 'POST');
      }
      if (!(verb === 'GET' ? read.test(path) : verb === 'POST' ? probe.test(path) : write.test(path))) {
        throw new AppError(404, '主机设置项不存在。');
      }
      const settings = await registry.forVisitor(login, destination);
      return network.run(async () => {
        const body = request.body as { url?: unknown; audioUrl?: unknown; providers?: unknown } | undefined;
        if (verb === 'PUT' || verb === 'POST') {
          const urls = [body?.url, body?.audioUrl];
          if (Array.isArray(body?.providers)) urls.push(...body.providers.map(row => row?.url));
          for (const url of urls) if (typeof url === 'string' && url) network.modelUrl(url);
        }
        const result = await hostModelSettings(settings, piRuntime, verb, path, request.body);
        if (path === '/builtin' || path === '/builtin/connect') return { ...(result as BuiltinCatalog), modelScope: modelScopeStatus(login) };
        return result;
      }, destination ? ssh.modelForward(login, destination) : undefined);
    },
  });
}
