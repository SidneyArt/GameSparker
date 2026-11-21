import { createHash } from 'node:crypto';
import type { AgentModel, BuiltinRunner, Capabilities, ProjectLocation, Runner } from '../shared/contracts.ts';
import type { Config } from './config.ts';

export interface RemoteModel {
  model: string;
  revision: string;
  available: boolean;
  maxReferences?: number;
}

export interface RemoteAgentDescription {
  pi: RemoteModel | null;
  'pi-local': RemoteModel | null;
  codex: { available: boolean; model?: string; models?: AgentModel[] };
  codexImage?: boolean;
}

export interface RemoteRunProfile {
  destination: string;
  description: RemoteAgentDescription;
}

export function remoteAgentDestination(config: Config, location: ProjectLocation | null | undefined) {
  if (location?.host.kind !== 'ssh') return undefined;
  return config.nativeAgentHosts?.includes(location.host.destination) ? undefined : location.host.destination;
}

export function remoteAgentRevision(profile: RemoteRunProfile, runner: Runner) {
  const model = runner === 'codex' ? null : profile.description[runner];
  return createHash('sha256').update(JSON.stringify(['ssh', profile.destination, runner, model?.revision])).digest('hex');
}

export function remoteAgentCapabilities(description?: RemoteAgentDescription, failure?: string): Capabilities {
  const model = (runner: BuiltinRunner) => {
    const connection = description?.[runner];
    return { available: Boolean(connection?.available), model: connection?.model,
      detail: failure ?? (connection?.available ? '远程模型可用' : '远程主机的语言模型未就绪') };
  };
  const codex = description?.codex;
  return {
    pi: model('pi'), 'pi-local': model('pi-local'),
    codex: { available: Boolean(codex?.available), model: codex?.model, models: codex?.models,
      detail: failure ?? (codex?.available ? '远程 Codex 已连接' : '远程主机的 Codex 未就绪') },
    // Standalone image templates and tagging retain the workspace service's separate settings.
    codexImage: { available: false, detail: '远程会话可通过 Codex 使用主机的图像能力。' },
    localImage: { available: false, detail: '图像模板由工作区服务配置。' },
    vision: { available: false, detail: '图像标签由工作区服务配置。' },
    godot: { available: false, detail: '交付由工作区服务验证。' },
  };
}
