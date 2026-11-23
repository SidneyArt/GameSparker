import { createHash } from 'node:crypto';
import { acpRunners, isBuiltinRunner, reasoningLevels } from '../shared/contracts.ts';
import type { AcpCapability, AcpRunner, AgentModel, BuiltinModelChoice, BuiltinRunner, Capabilities, ProjectLocation, ReasoningLevel, Runner } from '../shared/contracts.ts';
import { defaultApi, modelDefaultLevel, modelLevels } from '../shared/builtin-models.ts';
import { AppError } from './config.ts';
import type { Config } from './config.ts';
import { connectionRevision, type AgentSettings } from './agent-settings.ts';
import { listModels, ModelListingUnsupported } from './model.ts';
import type { AgentHostTransport } from './remote-agent-transport.ts';

export interface RemoteModel {
  id?: string;
  model: string;
  revision: string;
  available: boolean;
  maxReferences?: number;
  input?: ('text' | 'image')[];
  levels?: ReasoningLevel[];
  defaultLevel?: ReasoningLevel;
}

export const codexLoginRequired = '请在执行主机的智能体供应商设置中登录 Codex。';

export interface RemoteAgentDescription {
  blender?: boolean;
  agentPermissions?: boolean;
  acp?: Partial<Record<AcpRunner, AcpCapability>>;
  builtinModels?: (BuiltinModelChoice & { revision: string })[];
  pi: RemoteModel | null;
  'pi-local': RemoteModel | null;
  codex: { available: boolean; model?: string; models?: AgentModel[]; skills?: boolean; goals?: boolean; requiresLogin?: boolean };
  disabledProviders?: Runner[];
  codexImage?: boolean;
  vision?: { available: boolean; model?: string };
  localImage?: { available: boolean; model?: string };
}

export interface RemoteRunProfile {
  destination: string;
  description: RemoteAgentDescription;
  transport?: AgentHostTransport;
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

export async function describeBuiltinModels(settings: AgentSettings) {
  const primary = settings.builtinDefault('pi');
  const local = settings.builtinDefault('pi-local');
  const endpoints = new Map<string, Promise<Set<string> | null>>();
  const builtinModels = await Promise.all(settings.builtinModels().map(async ({ id, name, providerName, config }) => {
    const endpoint = JSON.stringify([config.url, config.key, config.api ?? defaultApi]);
    let probe = endpoints.get(endpoint);
    if (!probe) {
      probe = listModels(config).then(ids => new Set(ids), cause => cause instanceof ModelListingUnsupported ? null : new Set<string>());
      endpoints.set(endpoint, probe);
    }
    const levels = reasoningLevels.filter(level => modelLevels(config).some(row => row.level === level));
    const defaultLevel = modelDefaultLevel(config);
    return { id, name, providerName, model: config.model, revision: connectionRevision(config), levels, defaultLevel,
      maxReferences: config.maxReferences, input: config.input, available: (await probe)?.has(config.model) ?? true };
  }));
  return { builtinModels, pi: builtinModels.find(model => model.id === primary) ?? null,
    'pi-local': builtinModels.find(model => model.id === local) ?? null };
}

export function remoteBuiltinModel(description: RemoteAgentDescription, runner: Runner, selected?: string | null) {
  if (!isBuiltinRunner(runner)) return null;
  if (!selected) return description[runner];
  if (description.builtinModels) return description.builtinModels.find(item => item.id === selected) ?? null;
  return selected === 'pi' || selected === 'pi-local' ? description[selected] : null;
}

export function remoteAgentRevision(profile: RemoteRunProfile, runner: Runner, selected?: string | null) {
  const model = remoteBuiltinModel(profile.description, runner, selected);
  return createHash('sha256').update(JSON.stringify(['ssh', profile.destination, runner, model?.revision])).digest('hex');
}

export function remoteAgentCapabilities(description?: RemoteAgentDescription, failure?: string, local = false): Capabilities {
  const host = local ? '本机' : '远程主机';
  const disabled = (runner: Runner) => description?.disabledProviders?.includes(runner)
    ? { available: false, disabledByHost: true, detail: '此主机已停用该 Agent。' } : {};
  const model = (runner: BuiltinRunner) => {
    const connection = description?.[runner];
    const available = runner === 'pi' && description?.builtinModels ? description.builtinModels.some(item => item.available) : Boolean(connection?.available);
    return { available, model: connection?.model, defaultBuiltinModel: connection?.id,
      detail: failure ?? (available ? host + '模型可用' : host + '的语言模型未就绪'), ...disabled(runner) };
  };
  const codex = description?.codex;
  return {
    agentPermissions: Boolean(description?.agentPermissions),
    blender: { available: description?.blender === true,
      detail: failure ?? (description?.blender ? host + '的 Blender 可以执行后台建模。' : host + '的 Blender 未就绪，请检查插件设置。') },
    builtinModels: description?.builtinModels?.map(({ revision, ...choice }) => choice),
    acp: description?.acp ?? (failure ? Object.fromEntries(acpRunners.map(id => [id, { available: false, detail: failure }])) : undefined),
    pi: model('pi'), 'pi-local': model('pi-local'),
    codex: { available: Boolean(codex?.available), model: codex?.model, models: codex?.models, skills: codex?.skills, goals: codex?.goals,
      detail: failure ?? (codex?.requiresLogin ? codexLoginRequired : host + (codex?.available ? '的 Codex 已连接' : '的 Codex 未就绪')), ...disabled('codex') },
    codexImage: { available: Boolean(codex?.available && description?.codexImage),
      detail: description?.codexImage ? '使用主机的 Codex Image' : '主机已关闭 Codex Image' },
    localImage: { available: Boolean(description?.localImage?.available), model: description?.localImage?.model,
      detail: description?.localImage?.available ? '主机图像模型可用' : '主机图像模型未就绪' },
    vision: { available: Boolean(description?.vision?.available), model: description?.vision?.model,
      detail: description?.vision?.available ? '主机图像标签模型可用' : '主机图像标签模型未就绪' },
    godot: { available: false, detail: '此连接未提供 Godot 检测。' },
  };
}
