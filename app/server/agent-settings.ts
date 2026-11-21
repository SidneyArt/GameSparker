import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { builtinEfforts, reasoningProtocols } from '../shared/contracts.ts';
import type { AgentConnectionInput, AgentConnections, BuiltinRunner, Runner } from '../shared/contracts.ts';
import { AppError } from './config.ts';
import type { Config, ModelConfig } from './config.ts';

const endpoint = z.string().trim().min(1).max(1000);
const key = z.string().trim().min(1).max(4096).regex(/^[\x21-\x7e]+$/).nullable().optional();
export const modelProbeSchema = z.object({ url: endpoint, key });
export const agentConnectionSchema = modelProbeSchema.extend({
  model: z.string().trim().min(1).max(240), context: z.number().int().min(4096).max(262144),
  protocol: z.enum(reasoningProtocols), effort: z.enum(builtinEfforts),
});
export const semanticConnectionSchema = z.object({ url: endpoint, model: z.string().trim().min(1).max(240), audioUrl: endpoint.optional() });
export const visionConnectionSchema = modelProbeSchema.extend({ model: z.string().trim().min(1).max(240) });
export const imageConnectionSchema = z.object({ url: z.string().trim().max(1000), codex: z.boolean() });
const savedSchema = z.object({
  pi: agentConnectionSchema.optional(), 'pi-local': agentConnectionSchema.optional(), semantic: semanticConnectionSchema.optional(),
  vision: visionConnectionSchema.optional(), image: imageConnectionSchema.optional(),
  disabledProviders: z.array(z.enum(['pi', 'pi-local', 'codex'])).max(3).optional(),
});
type Saved = z.infer<typeof savedSchema>;

export function connectionRevision(model: ModelConfig) {
  const { url, model: id, key, context, maxReferences, protocol, effort } = model;
  return createHash('sha256').update(JSON.stringify([url, id, key, context, maxReferences, protocol, effort])).digest('hex');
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

export class AgentSettings {
  private saved: Saved = {};
  private updating = Promise.resolve();
  private readonly path: string;
  private readonly config: Config;

  constructor(config: Config) { this.config = config; this.path = join(config.dataDir, 'agent-connections.json'); }

  load() {
    const work = this.updating.then(async () => {
      const raw = await readFile(this.path, 'utf8').catch(cause => {
        if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw cause;
      });
      this.saved = raw === undefined ? {} : savedSchema.parse(JSON.parse(raw));
    });
    this.updating = work.then(() => {}, () => {});
    return work;
  }

  private builtIn(runner: Runner): BuiltinRunner | null {
    if (runner === 'codex') return null;
    return this.config.localOnly ? 'pi-local' : runner;
  }

  private baseline(runner: BuiltinRunner) { return runner === 'pi' ? this.config.pi : this.config.piLocal; }

  providerEnabled(runner: Runner) {
    if (runner === 'codex' && !this.config.codexChat) return false;
    const id = this.builtIn(runner) ?? runner;
    return !this.saved.disabledProviders?.includes(id);
  }

  providers() {
    const connections = this.publicSettings();
    const runners = this.config.localOnly ? ['pi-local'] as const : ['pi', 'pi-local', 'codex'] as const;
    return { connections, enabled: Object.fromEntries(runners.map(id => [id, this.providerEnabled(id)])) };
  }

  async setProviderEnabled(runner: Runner, enabled: boolean) {
    if (this.config.trial || this.config.localOnly && runner !== 'pi-local') throw new AppError(403, '此主机禁止更改该 Provider。');
    await this.update(next => {
      const disabled = new Set(next.disabledProviders);
      if (enabled) disabled.delete(runner); else disabled.add(runner);
      if (disabled.size) next.disabledProviders = [...disabled]; else delete next.disabledProviders;
    });
    return this.providers();
  }

  model(runner: Runner): ModelConfig | null {
    return this.providerEnabled(runner) ? this.configuredModel(runner) : null;
  }

  private configuredModel(runner: Runner): ModelConfig | null {
    const builtin = this.builtIn(runner);
    if (!builtin) return null;
    const fallback = this.baseline(builtin);
    const override = !this.config.trial && this.saved[builtin];
    if (!override) return fallback;
    return { ...override, key: override.key ?? undefined, ...(builtin === 'pi-local' ? { maxReferences: 1 } : {}) };
  }

  isCustom(runner: Runner) {
    const builtin = this.builtIn(runner);
    return Boolean(!this.config.trial && builtin && this.saved[builtin]);
  }

  publicSettings(): AgentConnections {
    const runners: BuiltinRunner[] = this.config.localOnly ? ['pi-local'] : ['pi', 'pi-local'];
    return Object.fromEntries(runners.map(runner => {
      const config = this.configuredModel(runner);
      return [runner, { url: config?.url ?? '', model: config?.model ?? '', context: config?.context ?? (runner === 'pi-local' ? 8192 : 32768),
        protocol: config?.protocol ?? 'default', effort: config?.effort ?? 'off', hasKey: Boolean(config?.key), custom: this.isCustom(runner) }];
    }));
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

  credentials(runner: BuiltinRunner, input: Pick<AgentConnectionInput, 'url' | 'key'>) {
    if (this.config.localOnly && runner === 'pi') throw new AppError(403, '当前只允许使用本机模型。');
    const url = normalizeUrl(runner, input.url);
    const existing = this.configuredModel(runner);
    const key = input.key === undefined && existing && normalizeUrl(runner, existing.url) === url ? existing.key : input.key ?? undefined;
    return { url, key };
  }

  change(runner: BuiltinRunner, input: AgentConnectionInput | null) {
    return this.update(next => {
      if (this.config.localOnly && runner === 'pi') throw new AppError(403, '当前只允许使用本机模型。');
      if (input) next[runner] = { ...input, ...this.credentials(runner, input) };
      else delete next[runner];
    }).then(() => this.publicSettings());
  }

  private update(mutate: (settings: Saved) => void) {
    const work = this.updating.then(async () => {
      const next = { ...this.saved };
      mutate(next);
      const temporary = this.path + '.' + randomUUID();
      try {
        await writeFile(temporary, JSON.stringify(next), { flag: 'wx', mode: 0o600 });
        await rename(temporary, this.path);
      } finally { await rm(temporary, { force: true }); }
      this.saved = next;
    });
    this.updating = work.then(() => {}, () => {});
    return work;
  }
}
