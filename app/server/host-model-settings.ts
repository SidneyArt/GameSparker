import { probeBlender } from './blender.ts';
import { blenderConfigSchema } from './agent-settings.ts';
import { z } from 'zod';
import { acpRunners, runnerIds } from '../shared/contracts.ts';
import { AgentSettings, agentConnectionSchema, builtinCatalogSchema, builtinProbeSchema, deepseekKeySchema, imageConnectionSchema,
  semanticConnectionSchema, visionConnectionSchema, generatorSchema, mediaProviderSchema, mediaUseSchema } from './agent-settings.ts';
import { mediaJobs } from './media-jobs.ts';
import type { AgentWorker } from './agent.ts';
import { AppError } from './config.ts';
import { listModels } from './model.ts';
import { checkEmbedding } from './semantic-search.ts';

type AgentRuntimeSettings = Pick<AgentWorker, 'codexBinding' | 'startCodexLogin' | 'cancelCodexLogin' | 'codexWeeklyQuota' | 'probeAcp' | 'hostSkills'>;

export async function hostModelSettings(settings: AgentSettings, runtime: AgentRuntimeSettings, verb: string, path: string, body?: unknown) {
  if (path === '/media-jobs' || path.startsWith('/media-jobs/')) return mediaJobs(settings, verb, path, body);
  if (path === '/skills') return runtime.hostSkills(verb, body);
  if (verb === 'GET' || verb === 'POST' && path.endsWith('/models')) await settings.load();
  if (path === '/blender' && (verb === 'GET' || verb === 'PUT')) {
    if (verb === 'PUT') {
      const value = blenderConfigSchema.parse(body);
      const status = await probeBlender(value);
      if (value.enabled && !status.available) throw new AppError(422, status.detail);
      await settings.changeBlender(value);
      return status;
    }
    return probeBlender(settings.blender());
  }
  if (path === '/blender/check' && verb === 'POST') {
    const { executable } = blenderConfigSchema.pick({ executable: true }).parse(body);
    return probeBlender({ ...settings.blender(), executable }, true);
  }
  if (path === '/builtin') {
    if (verb === 'GET') return settings.builtinCatalog();
    if (verb === 'PUT') return settings.changeBuiltin(builtinCatalogSchema.parse(body));
  }
  if (path === '/builtin/models' && verb === 'POST') return listModels(settings.builtinCredentials(builtinProbeSchema.parse(body)));
  if (verb === 'GET' && (path === '' || path === '/')) return settings.publicSettings();
  if (path === '/providers') {
    if (verb === 'GET') return settings.providers();
    if (verb === 'PUT') {
      const input = z.object({ runner: z.enum(runnerIds), enabled: z.boolean() }).parse(body);
      return settings.setProviderEnabled(input.runner, input.enabled);
    }
  }
  if (path === '/acp/check' && verb === 'POST') {
    if (!('codex' in settings.providers().enabled)) throw new AppError(403, '此主机仅运行本机模型。');
    return runtime.probeAcp(z.object({ runner: z.enum(acpRunners) }).parse(body).runner, true);
  }
  if (path === '/acp/deepseek-harness') {
    if (verb === 'GET') return { hasKey: Boolean(settings.deepseekHarnessKey()) };
    if (verb === 'PUT') return settings.changeDeepSeekHarnessKey(deepseekKeySchema.parse(body).key);
    if (verb === 'DELETE') return settings.changeDeepSeekHarnessKey(null);
  }
  if (path === '/codex-login') {
    if (verb === 'GET') return runtime.codexBinding();
    if (verb === 'POST') return runtime.startCodexLogin();
    if (verb === 'DELETE') return runtime.cancelCodexLogin();
  }
  if (path === '/codex-usage' && verb === 'GET') return { weekly: await runtime.codexWeeklyQuota() };
  if (path === '/services' && verb === 'GET') return { ...settings.mediaSettings(), semantic: settings.semantic(), generation: settings.mediaCatalog() };
  if (path.startsWith('/generation/providers/')) {
    const id = mediaProviderSchema.parse(path.slice('/generation/providers/'.length));
    if (verb === 'PUT') return settings.changeGenerator(id, generatorSchema.parse(body));
    if (verb === 'DELETE') return settings.changeGenerator(id, null);
  }
  if (path.startsWith('/generation/defaults/') && verb === 'PUT') {
    const use = mediaUseSchema.parse(path.slice('/generation/defaults/'.length));
    const { provider } = z.object({ provider: mediaProviderSchema.nullable() }).parse(body);
    return settings.changeMediaDefault(use, provider);
  }
  if (path === '/media-models' && verb === 'GET') return settings.mediaSettings();
  if (path === '/media-models/vision') {
    if (verb === 'PUT') return settings.changeVision(visionConnectionSchema.parse(body));
    if (verb === 'DELETE') return settings.changeVision(null);
  }
  if (path === '/media-models/image') {
    if (verb === 'PUT') return settings.changeImage(imageConnectionSchema.parse(body));
    if (verb === 'DELETE') return settings.changeImage(null);
  }
  if (path === '/semantic') {
    if (verb === 'GET') return settings.semantic();
    if (verb === 'PUT') return settings.changeSemantic(semanticConnectionSchema.parse(body));
    if (verb === 'DELETE') return settings.changeSemantic(null);
  }
  if (path === '/semantic/test' && verb === 'POST') {
    const model = settings.semantic();
    if (!model) throw new AppError(503, '尚未配置语义搜索模型。');
    try { return await checkEmbedding(model); }
    catch { throw new AppError(502, '无法取得语义向量，请检查主机上的服务地址、模型和连接。'); }
  }
  for (const runner of ['pi', 'pi-local'] as const) {
    if (path === '/' + runner + '/models' && verb === 'POST') return listModels(settings.credentials(runner, builtinProbeSchema.parse(body)));
    if (path === '/' + runner && verb === 'PUT') return settings.change(runner, agentConnectionSchema.parse(body));
    if (path === '/' + runner && verb === 'DELETE') return settings.change(runner, null);
  }
  throw new AppError(404, '主机设置项不存在。');
}
