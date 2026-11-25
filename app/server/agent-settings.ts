import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { z } from 'zod';
import { reasoningLevels } from '../shared/contracts.ts';
import { defaultApi, initialLevels, levelIssue, providerApis, retryDefaults } from '../shared/builtin-models.ts';
import type { ProviderApi } from '../shared/builtin-models.ts';
import { acpRunners, isAcpRunner, isBuiltinRunner } from '../shared/contracts.ts';
import type { AgentConnectionInput, AgentConnections, BuiltinRunner, Runner } from '../shared/contracts.ts';
import type { BuiltinCatalog, BuiltinCatalogInput, BuiltinProviderInput } from '../shared/builtin-models.ts';
import { AppError } from './config.ts';
import type { Config, ModelConfig } from './config.ts';
import { mediaPresets, mediaProviderIds, availableProviders, isCustomMediaProvider } from '../shared/media-services.ts';
import type { MediaCatalog, MediaUse, MediaProvider } from '../shared/media-services.ts';

const endpoint = z.string().trim().min(1).max(1000);
const secretKey = z.string().trim().min(1).max(4096).regex(/^[\x21-\x7e]+$/);
const key = secretKey.nullable().optional();
export const deepseekKeySchema = z.object({ key: secretKey });
const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/);
const label = z.string().trim().min(1).max(240);
const levelEntry = z.object({ level: z.enum(reasoningLevels), value: z.string().trim().min(1).max(100).nullable() })
  .refine(row => row.level === 'off' || row.value !== null, '启用的推理档位需要填写 API 参数值。');
const retryPolicy = z.object({
  mode: z.enum(['normal', 'always']), maxRetries: z.number().int().nonnegative().optional(),
  initialDelayMs: z.number().int().min(1).max(2_147_483_647).optional(),
  maxDelayMs: z.number().int().min(1).max(2_147_483_647).optional(), jitter: z.number().min(0).max(1).optional(),
}).refine(p => (p.initialDelayMs ?? retryDefaults.initialDelayMs) <= (p.maxDelayMs ?? retryDefaults.maxDelayMs), '初始等待时间不能大于最长等待时间。');
const modelReasoning = {
  levels: z.array(levelEntry).max(reasoningLevels.length).refine(rows => new Set(rows.map(row => row.level)).size === rows.length,
    '同一模型的推理档位不能重复。').optional(),
  defaultLevel: z.enum(reasoningLevels).optional(),
};
const providerOptions = { api: z.enum(providerApis).optional(), retry: retryPolicy.optional() };
const modelEntry = z.strictObject({
  id, name: label, model: label, context: z.number().int().min(4096).max(2_097_152),
  maxTokens: z.number().int().positive().optional(),
  input: z.array(z.enum(['text', 'image'])).min(1).max(2)
    .refine(items => new Set(items).size === items.length, '输入类型不可重复。').optional(),
  ...modelReasoning,
}).refine(item => !item.maxTokens || item.maxTokens <= item.context, '最大输出不能超过上下文窗口。');
const providerEntry = z.object({ id, name: label, url: endpoint, key, enabled: z.boolean(), models: z.array(modelEntry).max(256),
  ...providerOptions })
  .superRefine((provider, ctx) => provider.models.forEach((model, i) => {
    const message = levelIssue(provider.api ?? defaultApi, model);
    if (message) ctx.addIssue({ code: 'custom', path: ['models', i, 'levels'], message });
  }));
export const builtinCatalogSchema = z.object({ revision: z.string().min(1).max(100), optionsVersion: z.literal(1).optional(),
  enabled: z.boolean(), providers: z.array(providerEntry).max(128) })
  .refine(data => new Set(data.providers.map(p => p.id)).size === data.providers.length, '提供商标识重复。')
  .refine(data => {
    const ids = data.providers.flatMap(p => p.models.map(m => m.id));
    return new Set(ids).size === ids.length;
  }, '模型标识重复。');
export const builtinProbeSchema = z.object({ providerId: id.optional(), url: endpoint, key, api: z.enum(providerApis).optional() });
export const modelProbeSchema = z.object({ url: endpoint, key });
export const agentConnectionSchema = z.strictObject({ ...modelProbeSchema.shape,
  model: z.string().trim().min(1).max(240), context: z.number().int().min(4096).max(262144),
  ...providerOptions, ...modelReasoning,
}).superRefine((connection, ctx) => {
  const message = levelIssue(connection.api ?? defaultApi, connection);
  if (message) ctx.addIssue({ code: 'custom', path: ['levels'], message });
});
export const semanticConnectionSchema = z.object({ url: endpoint, model: z.string().trim().min(1).max(240), audioUrl: endpoint.optional() });
export const visionConnectionSchema = modelProbeSchema.extend({ model: z.string().trim().min(1).max(240) });
export const imageConnectionSchema = z.object({ url: z.string().trim().max(1000), codex: z.boolean() });
export const mediaUseSchema = z.enum(['image', 'video', 'model3d', 'speech', 'sound', 'music']);
export const mediaProviderSchema = z.union([z.enum(mediaProviderIds), z.templateLiteral(['custom-', z.uuid()])]);
export const generatorSchema = z.strictObject({ url: endpoint, key, enabled: z.boolean(), voice: z.string().trim().max(140),
  name: z.string().trim().min(1).max(80).optional(), models: z.partialRecord(mediaUseSchema, z.string().trim().min(1).max(240)) });
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Import the selection from old settings into the provider's ordinary level map.
function upgradeStoredModel(value: unknown) {
  if (!isRecord(value) || !('protocol' in value || 'effort' in value)) return value;
  const { protocol, effort, ...model } = value;
  if (model.levels || protocol !== 'openai' && protocol !== 'vllm') return model;
  const levels = initialLevels(defaultApi);
  const defaultLevel = levels.find(row => row.level === effort)?.level;
  return { ...model, levels, defaultLevel };
}

function upgradeStoredCatalog(value: unknown) {
  if (!isRecord(value) || !Array.isArray(value.providers)) return value;
  return { ...value, providers: value.providers.map(provider => isRecord(provider) && Array.isArray(provider.models)
    ? { ...provider, models: provider.models.map(upgradeStoredModel) } : provider) };
}

export const blenderConfigSchema = z.strictObject({ enabled: z.boolean(), executable: z.string().trim().max(4096) });
const storedConnection = z.preprocess(upgradeStoredModel, agentConnectionSchema).optional();
const savedSchema = z.object({
  blender: blenderConfigSchema.optional(),
  builtin: z.preprocess(upgradeStoredCatalog, builtinCatalogSchema).optional(),
  pi: storedConnection, 'pi-local': storedConnection, semantic: semanticConnectionSchema.optional(),
  vision: visionConnectionSchema.optional(), image: imageConnectionSchema.optional(),
  generators: z.partialRecord(mediaProviderSchema, generatorSchema).optional(),
  mediaDefaults: z.partialRecord(mediaUseSchema, mediaProviderSchema).optional(),
  disabledProviders: z.array(z.enum(['pi', 'pi-local', 'codex'])).max(3).optional(),
  acpEnabled: z.partialRecord(z.enum(acpRunners), z.boolean()).optional(),
  deepseekHarnessKey: secretKey.optional(),
});
type Saved = z.infer<typeof savedSchema>;
const lockFile = createRequire(import.meta.url)('proper-lockfile') as {
  lock(path: string, options: { realpath: boolean; retries: { retries: number; minTimeout: number; maxTimeout: number } }): Promise<() => Promise<void>>;
};

export function connectionRevision(model: ModelConfig) {
  const { url, model: id, key, context, maxReferences } = model;
  // Keep the digest of unchanged, unconfigured connections for pending runs.
  const fields: unknown[] = [url, id, key, context, maxReferences, null, null];
  if (model.maxTokens !== undefined || model.input !== undefined) fields.push(model.maxTokens, model.input);
  if ((model.api ?? defaultApi) !== defaultApi || model.retry || model.defaultLevel || model.levels?.length) {
    fields.push({ api: model.api ?? defaultApi, retry: model.retry, levels: model.levels, defaultLevel: model.defaultLevel });
  }
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}

function normalizeUrl(runner: BuiltinRunner, input: string) {
  const url = URL.canParse(input) ? new URL(input) : null;
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new AppError(400, '请填写不含账号、查询参数或片段的 HTTP 或 HTTPS API 地址。');
  }
  if (runner === 'pi-local' && !['127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new AppError(400, '本机模型的 API 地址必须使用 127.0.0.1 或 [::1]。');
  }
  return url.href.replace(/\/+$/, '');
}

function isLoopback(address: string) {
  const url = URL.parse(address);
  return Boolean(url && ['127.0.0.1', '[::1]'].includes(url.hostname));
}

export class AgentSettings {
  private saved: Saved = {};
  private updating = Promise.resolve();
  private readonly path: string;
  private readonly config: Config;

  constructor(config: Config) { this.config = config; this.path = join(config.dataDir, 'agent-connections.json'); }

  private async readDisk(): Promise<Saved> {
    const raw = await readFile(this.path, 'utf8').catch(cause => {
      if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw cause;
    });
    return raw === undefined ? {} : savedSchema.parse(JSON.parse(raw));
  }

  load() {
    const work = this.updating.then(async () => {
      this.saved = await this.readDisk();
    });
    this.updating = work.then(() => {}, () => {});
    return work;
  }

  private builtIn(runner: Runner): BuiltinRunner | null {
    if (!isBuiltinRunner(runner)) return null;
    return this.config.localOnly ? 'pi-local' : runner;
  }

  private baseline(runner: BuiltinRunner) { return runner === 'pi' ? this.config.pi : this.config.piLocal; }

  private legacyProvider(runner: BuiltinRunner, saved: Saved): BuiltinProviderInput | undefined {
    const override = this.config.trial ? undefined : saved[runner];
    const model = override ?? this.baseline(runner);
    if (!model) return;
    return { id: runner, name: runner === 'pi' ? '默认模型接口' : '主机本地接口', url: model.url,
      enabled: !saved.disabledProviders?.includes(runner), key: override ? override.key ?? null : undefined, api: model.api ?? defaultApi, retry: model.retry,
      models: [{ id: runner, name: model.model, model: model.model, context: model.context,
        levels: model.levels, defaultLevel: model.defaultLevel }] };
  }

  private storedEntries(saved: Saved): BuiltinProviderInput[] {
    if (saved.builtin && !this.config.trial) return saved.builtin.providers;
    const runners: BuiltinRunner[] = this.config.localOnly && (!saved.pi || this.config.trial) ? ['pi-local'] : ['pi', 'pi-local'];
    return runners.flatMap(runner => this.legacyProvider(runner, saved) ?? []);
  }

  private entries(saved = this.saved) {
    const providers = this.storedEntries(saved);
    return this.config.localOnly ? providers.filter(p => isLoopback(p.url)) : providers;
  }

  private builtinEnabled(saved = this.saved) {
    if (saved.builtin && !this.config.trial) return saved.builtin.enabled;
    const possible: BuiltinRunner[] = this.config.localOnly ? ['pi-local'] : ['pi', 'pi-local'];
    return possible.some(runner => !saved.disabledProviders?.includes(runner));
  }

  private providerKey(provider: BuiltinProviderInput) {
    if (provider.key !== undefined) return provider.key ?? undefined;
    const fallback = provider.id === 'pi-local' || provider.id === 'pi' ? this.baseline(provider.id) : undefined;
    return fallback && normalizeUrl('pi', fallback.url) === normalizeUrl('pi', provider.url) ? fallback.key : undefined;
  }

  builtinCatalog(): BuiltinCatalog {
    const providers = this.entries().map(provider => {
      const { key: _secret, ...publicFields } = provider;
      const baseline = provider.id === 'pi' || provider.id === 'pi-local' ? this.legacyProvider(provider.id, {}) : undefined;
      const defaultModels = baseline && normalizeUrl('pi', baseline.url) === normalizeUrl('pi', provider.url) ? baseline.models : undefined;
      return { ...publicFields, defaultModels, hasKey: Boolean(this.providerKey(provider)) };
    });
    const enabled = this.builtinEnabled();
    const revision = this.saved.builtin?.revision ?? createHash('sha256').update(JSON.stringify([providers, enabled])).digest('hex');
    return { enabled, revision, optionsVersion: 1, localOnly: this.config.localOnly, providers };
  }

  builtinCredentials(input: { providerId?: string; url: string; key?: string | null; api?: ProviderApi }) {
    const url = normalizeUrl(this.config.localOnly ? 'pi-local' : 'pi', input.url);
    const provider = this.entries().find(p => p.id === input.providerId && normalizeUrl('pi', p.url) === url);
    return { url, api: input.api ?? provider?.api, key: input.key === undefined && provider ? this.providerKey(provider) : input.key ?? undefined };
  }

  private storeCatalog(next: Saved, enabled: boolean, providers: BuiltinProviderInput[]) {
    next.builtin = { revision: randomUUID(), enabled, providers };
    delete next.pi;
    delete next['pi-local'];
    next.disabledProviders = next.disabledProviders?.filter(runner => runner === 'codex');
  }

  async changeBuiltin(input: BuiltinCatalogInput) {
    if (this.config.trial) throw new AppError(403, '试用模式不支持更改模型目录。');
    await this.update(next => {
      if (this.builtinCatalog().revision !== input.revision) throw new AppError(409, '模型目录已更新，请重新打开设置后再保存。');
      const prior = new Map(this.entries().map(provider => [provider.id, provider]));
      const providers = input.providers.map(provider => {
        const url = normalizeUrl(this.config.localOnly ? 'pi-local' : 'pi', provider.url);
        const previous = prior.get(provider.id);
        const retained = previous && normalizeUrl('pi', previous.url) === url ? previous.key : null;
        // The earlier client sent model fields back intact but omitted both provider options.
        return { ...(!input.optionsVersion && previous && { api: previous.api, retry: previous.retry }),
          ...provider, url, key: provider.key === undefined ? retained : provider.key };
      });
      // A temporary local-only policy hides existing external endpoints without erasing them.
      const hidden = this.config.localOnly ? this.storedEntries(next).filter(p => !isLoopback(p.url)) : [];
      const combined = [...providers, ...hidden];
      const parsed = builtinCatalogSchema.parse({ ...input, providers: combined });
      for (const provider of providers) {
        if (provider.api === 'google-generative-ai' && !this.providerKey(provider)) throw new AppError(400, 'Gemini API 需要 API 密钥。');
      }
      this.storeCatalog(next, input.enabled, parsed.providers);
    });
    return this.builtinCatalog();
  }

  builtinModels() {
    if (!this.builtinEnabled()) return [];
    return this.entries().filter(p => p.enabled).flatMap(provider => provider.models.map(entry => {
      const config: ModelConfig = { url: provider.url, key: this.providerKey(provider), model: entry.model, context: entry.context,
        maxTokens: entry.maxTokens, input: entry.input,
        api: provider.api ?? defaultApi, retry: provider.retry, levels: entry.levels, defaultLevel: entry.defaultLevel,
        maxReferences: this.config.localOnly || entry.id === 'pi-local' ? 1 : undefined };
      return { id: entry.id, name: entry.name, providerName: provider.name, config };
    }));
  }

  private preferredModel(runner: Runner, models: ReturnType<AgentSettings['builtinModels']>) {
    const preferred = this.builtIn(runner);
    if (!preferred) return;
    return models.find(entry => entry.id === preferred && (preferred !== 'pi-local' || isLoopback(entry.config.url)))
      ?? (preferred === 'pi' || this.config.localOnly ? models[0] : undefined);
  }

  builtinDefault(runner: Runner): string | null { return this.preferredModel(runner, this.builtinModels())?.id ?? null; }

  providerEnabled(runner: Runner) {
    if (runner === 'codex') return this.config.codexChat && !this.saved.disabledProviders?.includes('codex');
    if (isAcpRunner(runner)) return !this.config.trial && !this.config.localOnly &&
      (this.saved.acpEnabled?.[runner] ?? (this.config.desktopAgent && runner === 'deepseek-harness'));
    if (!this.builtinEnabled()) return false;
    if (runner === 'pi-local') return !this.saved.disabledProviders?.includes('pi-local')
      && this.entries().find(provider => provider.id === 'pi-local')?.enabled !== false;
    return true;
  }

  deepseekHarnessKey() {
    return this.config.localOnly ? undefined : this.saved.deepseekHarnessKey;
  }

  async changeDeepSeekHarnessKey(value: string | null) {
    if (this.config.localOnly) throw new AppError(403, '此主机仅运行本机模型。');
    await this.update(next => {
      if (value === null) delete next.deepseekHarnessKey;
      else next.deepseekHarnessKey = value;
    });
    return { hasKey: Boolean(this.deepseekHarnessKey()) };
  }

  providers() {
    const connections = this.publicSettings();
    const runners = this.config.localOnly ? ['pi-local'] as const : ['pi', 'pi-local', 'codex', ...acpRunners] as const;
    return { connections, enabled: Object.fromEntries(runners.map(id => [id, this.providerEnabled(id)])) };
  }

  async setProviderEnabled(runner: Runner, enabled: boolean) {
    if (this.config.trial || this.config.localOnly && runner !== 'pi-local') throw new AppError(403, '此主机禁止更改该 Provider。');
    await this.update(next => {
      if (isAcpRunner(runner)) {
        next.acpEnabled = { ...next.acpEnabled, [runner]: enabled };
        return;
      }
      if (isBuiltinRunner(runner)) {
        const providers = this.storedEntries(next);
        if (runner === 'pi' || this.config.localOnly) this.storeCatalog(next, enabled, providers);
        else this.storeCatalog(next, this.builtinEnabled(next), providers.map(p => p.id === runner ? { ...p, enabled } : p));
        return;
      }
      const disabled = new Set(next.disabledProviders);
      if (enabled) disabled.delete(runner); else disabled.add(runner);
      if (disabled.size) next.disabledProviders = [...disabled]; else delete next.disabledProviders;
    });
    return this.providers();
  }

  model(runner: Runner, modelId?: string | null): ModelConfig | null {
    if (!isBuiltinRunner(runner)) return null;
    const models = this.builtinModels();
    const selected = modelId == null ? this.preferredModel(runner, models) : models.find(entry => entry.id === modelId);
    return selected?.config ?? null;
  }

  private configuredModel(runner: Runner): ModelConfig | null {
    const builtin = this.builtIn(runner);
    if (!builtin) return null;
    const provider = this.entries().find(p => p.id === builtin);
    const entry = provider?.models.find(m => m.id === builtin);
    if (!provider || !entry) return null;
    return { url: provider.url, key: this.providerKey(provider), model: entry.model, context: entry.context,
      api: provider.api ?? defaultApi, retry: provider.retry, levels: entry.levels, defaultLevel: entry.defaultLevel,
      ...(builtin === 'pi-local' ? { maxReferences: 1 } : {}) };
  }

  isCustom(runner: Runner, modelId?: string | null) {
    const builtin = this.builtIn(runner);
    return Boolean(!this.config.trial && builtin && (this.saved.builtin || this.saved[builtin] || modelId && modelId !== builtin));
  }

  publicSettings(): AgentConnections {
    const runners: BuiltinRunner[] = this.config.localOnly ? ['pi-local'] : ['pi', 'pi-local'];
    return Object.fromEntries(runners.map(runner => {
      const config = this.configuredModel(runner);
      return [runner, { url: config?.url ?? '', model: config?.model ?? '', context: config?.context ?? (runner === 'pi-local' ? 8192 : 32768),
        api: config?.api ?? defaultApi, retry: config?.retry, levels: config?.levels, defaultLevel: config?.defaultLevel,
        hasKey: Boolean(config?.key), custom: this.isCustom(runner) }];
    }));
  }

  blender() { return this.saved.blender ?? { enabled: false, executable: '' }; }

  async changeBlender(value: z.infer<typeof blenderConfigSchema>) {
    await this.update(next => { next.blender = value; });
  }

  semantic() { return this.saved.semantic ?? this.config.semantic; }

  changeSemantic(input: z.infer<typeof semanticConnectionSchema> | null) {
    return this.update(saved => {
      if (input) saved.semantic = { ...input, url: normalizeUrl('pi-local', input.url),
        audioUrl: input.audioUrl && normalizeUrl('pi-local', input.audioUrl) };
      else delete saved.semantic;
    }).then(() => this.semantic());
  }

  vision(): ModelConfig | null {
    const saved = !this.config.trial && this.saved.vision;
    return saved ? { ...saved, key: saved.key ?? undefined, context: 4096 } : this.config.vision;
  }

  image() {
    const saved = !this.config.trial && this.saved.image;
    return { url: saved ? saved.url : this.config.imageLocalUrl ?? '', codex: this.providerEnabled('codex') && (saved ? saved.codex : this.config.codexImage) };
  }

  mediaSettings() {
    const vision = this.vision();
    return {
      vision: { url: vision?.url ?? '', model: vision?.model ?? '', hasKey: Boolean(vision?.key) },
      image: this.image(),
    };
  }

  mediaCatalog(): MediaCatalog {
    const providers: MediaCatalog['providers'] = {};
    if (!this.config.trial) for (const id of Object.keys(this.saved.generators ?? {}) as MediaProvider[]) {
      const entry = this.saved.generators?.[id];
      if (!entry) continue;
      const { key: secret, ...fields } = entry;
      providers[id] = { ...fields, hasKey: Boolean(secret) };
    }
    return { providers, defaults: this.saved.mediaDefaults ?? {} };
  }

  changeGenerator(id: MediaProvider, input: z.infer<typeof generatorSchema> | null) {
    return this.update(saved => {
      const entries = { ...saved.generators };
      if (input) {
        const url = normalizeUrl(this.config.localOnly ? 'pi-local' : 'pi', input.url);
        const previous = entries[id];
        const secret = input.key === undefined && previous?.url === url ? previous.key : input.key;
        if (isCustomMediaProvider(id)) {
          if (!input.name || !Object.keys(input.models).length) throw new AppError(400, '请填写供应商名称和至少一个模型 ID。');
          if (secret && !isLoopback(url) && !url.startsWith('https:')) throw new AppError(400, '带密钥的自定义远程服务需要使用 HTTPS。');
        } else {
          const supported = mediaPresets[id].models;
          if (!secret || !Object.keys(input.models).length) throw new AppError(400, '请填写 API 密钥和至少一个模型 ID。');
          if (Object.keys(input.models).some(use => !Object.hasOwn(supported, use))) throw new AppError(400, '供应商不支持该用途。');
        }
        entries[id] = { ...input, url, key: secret };
      } else delete entries[id];
      saved.generators = entries;
      const defaults = { ...saved.mediaDefaults };
      for (const use of mediaUseSchema.options) {
        if (defaults[use] === id && (!entries[id]?.enabled || !entries[id]?.models[use])) delete defaults[use];
      }
      saved.mediaDefaults = defaults;
    }).then(() => this.mediaCatalog());
  }

  changeMediaDefault(use: MediaUse, id: MediaProvider | null) {
    return this.update(saved => {
      if (id && !availableProviders(this.mediaCatalog(), use).includes(id)) throw new AppError(400, '请先配置并启用对应模型。');
      const next = { ...saved.mediaDefaults };
      if (id) next[use] = id;
      else delete next[use];
      saved.mediaDefaults = next;
    }).then(() => this.mediaCatalog());
  }

  generationConnection(use: MediaUse, provider?: MediaProvider) {
    const catalog = this.mediaCatalog();
    const id = provider ?? catalog.defaults[use] ?? availableProviders(catalog, use)[0];
    const entry = id && this.saved.generators?.[id];
    const model = entry?.models[use];
    if (!id || !model || !entry?.enabled || (!isCustomMediaProvider(id) && !entry.key)) throw new AppError(409, '请先为该用途配置并启用服务模型。');
    if (this.config.localOnly && !isLoopback(entry.url)) throw new AppError(403, '当前主机仅允许本机模型。');
    return { id, model, url: entry.url, key: entry.key ?? '', voice: entry.voice };
  }

  changeVision(input: z.infer<typeof visionConnectionSchema> | null) {
    return this.update(saved => {
      if (!input) { delete saved.vision; return; }
      const normalize = (url: string) => normalizeUrl(this.config.localOnly ? 'pi-local' : 'pi', url);
      const url = normalize(input.url);
      const current = this.vision();
      const retained = current && normalize(current.url) === url ? current.key : undefined;
      saved.vision = { ...input, url, key: input.key === undefined ? retained : input.key };
    }).then(() => this.mediaSettings());
  }

  changeImage(input: z.infer<typeof imageConnectionSchema> | null) {
    return this.update(saved => {
      if (input) saved.image = { url: input.url && normalizeUrl('pi-local', input.url), codex: input.codex && !this.config.localOnly };
      else delete saved.image;
    }).then(() => this.mediaSettings());
  }

  credentials(runner: BuiltinRunner, input: Pick<AgentConnectionInput, 'url' | 'key' | 'api'>) {
    if (this.config.localOnly && runner === 'pi') throw new AppError(403, '当前只允许使用本机模型。');
    const url = normalizeUrl(runner, input.url);
    const existing = this.configuredModel(runner);
    const sameEndpoint = existing && normalizeUrl(runner, existing.url) === url ? existing : undefined;
    return { url, key: input.key === undefined ? sameEndpoint?.key : input.key ?? undefined,
      api: input.api ?? sameEndpoint?.api ?? defaultApi };
  }

  change(runner: BuiltinRunner, input: AgentConnectionInput | null) {
    return this.update(next => {
      if (this.config.localOnly && runner === 'pi') throw new AppError(403, '当前只允许使用本机模型。');
      if (input) {
        input = agentConnectionSchema.parse(input);
        if (input.api === 'google-generative-ai' && !this.credentials(runner, input).key) throw new AppError(400, 'Gemini API 需要 API 密钥。');
      }
      if (!next.builtin) {
        if (input) next[runner] = { ...input, ...this.credentials(runner, input) };
        else delete next[runner];
        return;
      }
      const replacement = this.legacyProvider(runner, input ? { [runner]: { ...input, ...this.credentials(runner, input) } } : {});
      const providers = [...next.builtin.providers];
      const index = providers.findIndex(provider => provider.id === runner);
      if (index < 0) {
        if (replacement) providers.push(replacement);
      } else {
        const provider = providers[index];
        const extra = provider.models.filter(model => model.id !== runner);
        if (extra.length && replacement && (normalizeUrl('pi', replacement.url) !== normalizeUrl('pi', provider.url)
          || (replacement.api ?? defaultApi) !== (provider.api ?? defaultApi) || JSON.stringify(replacement.retry) !== JSON.stringify(provider.retry))) {
          throw new AppError(409, '此接口下有多个模型，请在GameSparker Agent 设置中编辑提供商。');
        }
        if (replacement) providers[index] = { ...replacement, name: provider.name, enabled: provider.enabled, models: [...replacement.models, ...extra] };
        else if (extra.length) providers[index] = { ...provider, models: extra };
        else providers.splice(index, 1);
      }
      this.storeCatalog(next, next.builtin.enabled, providers);
    }).then(() => this.publicSettings());
  }

  private update(mutate: (settings: Saved) => void) {
    const work = this.updating.then(async () => {
      const release = await lockFile.lock(this.path, { realpath: false, retries: { retries: 8, minTimeout: 25, maxTimeout: 250 } });
      const temporary = this.path + '.' + randomUUID();
      try {
        this.saved = await this.readDisk();
        const next = { ...this.saved };
        mutate(next);
        await writeFile(temporary, JSON.stringify(next), { flag: 'wx', mode: 0o600 });
        await rename(temporary, this.path);
        this.saved = next;
      } finally {
        try { await rm(temporary, { force: true }); } finally { await release(); }
      }
    });
    this.updating = work.then(() => {}, () => {});
    return work;
  }
}
