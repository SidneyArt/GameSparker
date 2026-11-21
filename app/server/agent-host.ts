import { createHash } from 'node:crypto';
import type { AgentModel, BuiltinRunner, Capabilities, ProjectLocation, Runner } from '../shared/contracts.ts';
import { AppError } from './config.ts';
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
  disabledProviders?: Runner[];
  codexImage?: boolean;
  vision?: { available: boolean; model?: string };
  localImage?: { available: boolean; model?: string };
}

export interface RemoteRunProfile {
  destination: string;
  description: RemoteAgentDescription;
}

export function hostAgentDestination(config: Config, hostId: string) {
  if (hostId === 'service') return undefined;
  if (!hostId.startsWith('ssh:') || hostId.length <= 4) throw new AppError(400, '无效的模型执行主机。');
  const address = hostId.slice(4);
  return config.nativeAgentHosts?.includes(address) ? undefined : address;
}

export function remoteAgentDestination(config: Config, location: ProjectLocation | null | undefined) {
  return location?.host.kind === 'ssh' ? hostAgentDestination(config, 'ssh:' + location.host.destination) : undefined;
}

export function remoteAgentRevision(profile: RemoteRunProfile, runner: Runner) {
  const model = runner === 'codex' ? null : profile.description[runner];
  return createHash('sha256').update(JSON.stringify(['ssh', profile.destination, runner, model?.revision])).digest('hex');
}

export function remoteAgentCapabilities(description?: RemoteAgentDescription, failure?: string): Capabilities {
  const disabled = (runner: Runner) => description?.disabledProviders?.includes(runner)
    ? { available: false, disabledByHost: true, detail: '此主机已停用该 Agent。' } : {};
  const model = (runner: BuiltinRunner) => {
    const connection = description?.[runner];
    return { available: Boolean(connection?.available), model: connection?.model,
      detail: failure ?? (connection?.available ? '远程模型可用' : '远程主机的语言模型未就绪'), ...disabled(runner) };
  };
  const codex = description?.codex;
  return {
    pi: model('pi'), 'pi-local': model('pi-local'),
    codex: { available: Boolean(codex?.available), model: codex?.model, models: codex?.models,
      detail: failure ?? (codex?.available ? '远程 Codex 已连接' : '远程主机的 Codex 未就绪'), ...disabled('codex') },
    codexImage: { available: Boolean(codex?.available && description?.codexImage),
      detail: description?.codexImage ? '使用主机的 Codex Image' : '主机已关闭 Codex Image' },
    localImage: { available: Boolean(description?.localImage?.available), model: description?.localImage?.model,
      detail: description?.localImage?.available ? '主机图像模型可用' : '主机图像模型未就绪' },
    vision: { available: Boolean(description?.vision?.available), model: description?.vision?.model,
      detail: description?.vision?.available ? '主机图像标签模型可用' : '主机图像标签模型未就绪' },
    godot: { available: false, detail: '交付由工作区服务验证。' },
  };
}
