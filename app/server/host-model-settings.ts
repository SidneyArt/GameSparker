import { unlimitedAssetBytes } from './asset-size-policy.ts';
import { probeBlender } from './blender.ts';
import { blenderConfigSchema } from './agent-settings.ts';
import { z } from 'zod';
import { acpRunners, runnerIds } from '../shared/contracts.ts';
import { AgentSettings, agentConnectionSchema, builtinCatalogSchema, builtinProbeSchema, deepseekKeySchema, hostMcpDeleteSchema, hostMcpServerSchema, hostMcpToggleSchema, imageConnectionSchema,
  semanticConnectionSchema, visionConnectionSchema, generatorSchema, mediaProviderSchema, mediaUseSchema, modelProbeSchema } from './agent-settings.ts';
import { mediaJobs } from './media-jobs.ts';
import type { AgentWorker } from './agent.ts';
import { AppError, modelApiUrl, type Config } from './config.ts';
import { boardJobs } from './whiteboard-jobs.ts';
import { listElevenLabsSpeechModels, listModels, ModelListingUnsupported } from './model.ts';
import { checkEmbedding, embeddingBaseUrl } from './semantic-search.ts';
import { isCustomMediaProvider, mediaPresets, meshyTextTo3DModels } from '../shared/media-services.ts';
import type { MediaModelListing, MediaModels, MediaProvider } from '../shared/media-services.ts';
import { defaultApi, quickProviderIds, quickProviders } from '../shared/builtin-models.ts';

type AgentRuntimeSettings = Pick<AgentWorker, 'codexBinding' | 'startCodexLogin' | 'cancelCodexLogin' | 'codexWeeklyQuota' | 'probeAcp' | 'hostSkills'>;
const generatorProbe = modelProbeSchema.extend({ use: mediaUseSchema });
const quickConnectSchema = z.strictObject({ provider: z.enum(quickProviderIds), revision: z.string().min(1).max(1000),
  key: z.string().trim().min(1).max(4096).regex(/^[\x21-\x7e]+$/) });

async function connectBuiltin(settings: AgentSettings, { provider, revision, key }: z.infer<typeof quickConnectSchema>) {
  await settings.load();
  const catalog = settings.builtinCatalog();
  if (catalog.revision !== revision || catalog.providers.some(entry => entry.id === provider)) {
    throw new AppError(409, '模型目录已更新，请重新打开设置后再保存。');
  }
  const preset = quickProviders[provider];
  const connection = { url: preset.url, api: defaultApi, key };
  const listed = preset.list ? await listModels(connection).catch(cause => {
    if (!(cause instanceof ModelListingUnsupported)) throw cause;
    return undefined;
  }) : undefined;
  const models = preset.models.filter(model => !listed || listed.includes(model.model))
    .map(model => ({ ...model, id: randomUUID(), name: model.model }));
  if (!models.length) throw new AppError(400, '当前密钥未返回可用的预设模型，请检查模型权限。');
  const existing = catalog.providers.map(({ hasKey: _hasKey, defaultModels: _defaultModels, ...entry }) => entry);
  return settings.changeBuiltin({ optionsVersion: 1, revision, enabled: true,
    providers: [...existing, { ...connection, id: provider, name: preset.name, enabled: true, models }] });
}

async function generationModels(settings: AgentSettings, id: MediaProvider, input: z.infer<typeof generatorProbe>): Promise<MediaModelListing> {
  const connection = settings.generatorCredentials(id, input);
  const { use } = input;
  if (isCustomMediaProvider(id)) {
    const url = new URL(connection.url);
    // The saved custom URL names its generation route. Prefer a versioned API root if present.
    const versioned = url.pathname.match(/^.*?\/v\d+(?=\/|$)/i)?.[0];
    url.pathname = versioned ?? url.pathname.slice(0, url.pathname.lastIndexOf('/'));
    const models = await listModels({ ...connection, url: url.href.replace(/\/+$/, '') });
    return { models, source: 'service' };
  }
  const preset: MediaModels = mediaPresets[id].models;
  if (!Object.hasOwn(preset, use)) throw new AppError(400, '供应商不支持该用途。');
  if (id === 'openrouter') return { models: await listModels(connection, { path: '/videos/models' }), source: 'service' };
  if (id === 'ark' || id === 'byteplus') return { models: await listModels(connection, { domain: 'VideoGeneration' }), source: 'service' };
  if (id === 'elevenlabs' && use === 'speech') return { models: await listElevenLabsSpeechModels(connection), source: 'service' };
  const configured = preset[use];
  return { models: id === 'meshy' ? meshyTextTo3DModels.map(model => model.id) : configured ? [configured] : [], source: 'preset' };
}

export async function hostModelSettings(settings: AgentSettings, runtime: AgentRuntimeSettings, verb: string, path: string, body?: unknown, config?: Config) {
  if (config && (path === '/board-jobs' || path.startsWith('/board-jobs/'))) return boardJobs(config, settings, verb, path, body);
  if (path === '/media-jobs' || path.startsWith('/media-jobs/')) return mediaJobs(settings, verb, path, body, Boolean(config?.desktopWorkspaceToken || config?.desktopAgent || unlimitedAssetBytes()));
  if (path === '/skills') return runtime.hostSkills(verb, body);
  if (path === '/mcp') {
    if (verb === 'GET') { await settings.load(); return settings.mcpServers(); }
    if (verb === 'POST') return settings.saveMcpServer(hostMcpServerSchema.parse(body));
    if (verb === 'PUT') {
      const parsed = hostMcpToggleSchema.safeParse(body);
      if (parsed.success) return settings.setMcpServerEnabled(parsed.data.id, parsed.data.enabled);
      return settings.saveMcpServer(hostMcpServerSchema.parse(body));
    }
    if (verb === 'DELETE') return settings.deleteMcpServer(hostMcpDeleteSchema.parse(body).id);
  }
  if (path === '/agents/scan' && verb === 'GET') return settings.scanAgents();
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
  if (path === '/builtin/connect' && verb === 'POST') return connectBuiltin(settings, quickConnectSchema.parse(body));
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
    const [name, operation, ...extra] = path.slice('/generation/providers/'.length).split('/');
    if (extra.length) throw new AppError(404, '主机设置项不存在。');
    const id = mediaProviderSchema.parse(name);
    if (operation === 'models' && verb === 'POST') return generationModels(settings, id, generatorProbe.parse(body));
    if (operation) throw new AppError(404, '主机设置项不存在。');
    if (verb === 'PUT') return settings.changeGenerator(id, generatorSchema.parse(body));
    if (verb === 'DELETE') return settings.changeGenerator(id, null);
  }
  if (path.startsWith('/generation/defaults/') && verb === 'PUT') {
    const use = mediaUseSchema.parse(path.slice('/generation/defaults/'.length));
    const { provider } = z.object({ provider: mediaProviderSchema.nullable() }).parse(body);
    return settings.changeMediaDefault(use, provider);
  }
  if (path === '/media-models' && verb === 'GET') return settings.mediaSettings();
  if (path === '/media-models/vision/models' && verb === 'POST') return listModels(settings.visionCredentials(modelProbeSchema.parse(body)));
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
  if (path === '/semantic/models' && verb === 'POST') {
    const { url } = modelProbeSchema.parse(body);
    return listModels({ url: embeddingBaseUrl(modelApiUrl.parse(url)) });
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
import { randomUUID } from 'node:crypto';
