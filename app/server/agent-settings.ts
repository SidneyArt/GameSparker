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
const savedSchema = z.object({ pi: agentConnectionSchema.optional(), 'pi-local': agentConnectionSchema.optional() });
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
    throw new AppError(400, 'deployment_host 本机模型的 API 地址必须使用 127.0.0.1 或 [::1]。');
  }
  return url.href.replace(/\/+$/, '');
}

export class AgentSettings {
  private saved: Saved = {};
  private updating = Promise.resolve();
  private readonly path: string;
  private readonly config: Config;

  constructor(config: Config) { this.config = config; this.path = join(config.dataDir, 'agent-connections.json'); }

  async load() {
    let raw: string;
    try { raw = await readFile(this.path, 'utf8'); }
    catch (cause) { if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return; throw cause; }
    this.saved = savedSchema.parse(JSON.parse(raw));
  }

  private builtIn(runner: Runner): BuiltinRunner | null {
    if (runner === 'codex') return null;
    return this.config.singleDgx ? 'pi-local' : runner;
  }

  private baseline(runner: BuiltinRunner) { return runner === 'pi' ? this.config.pi : this.config.piLocal; }

  model(runner: Runner): ModelConfig | null {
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
    const runners: BuiltinRunner[] = this.config.singleDgx ? ['pi-local'] : ['pi', 'pi-local'];
    return Object.fromEntries(runners.map(runner => {
      const config = this.model(runner);
      return [runner, { url: config?.url ?? '', model: config?.model ?? '', context: config?.context ?? (runner === 'pi-local' ? 8192 : 32768),
        protocol: config?.protocol ?? 'default', effort: config?.effort ?? 'off', hasKey: Boolean(config?.key), custom: this.isCustom(runner) }];
    }));
  }

  credentials(runner: BuiltinRunner, input: Pick<AgentConnectionInput, 'url' | 'key'>) {
    if (this.config.singleDgx && runner === 'pi') throw new AppError(403, '当前只允许使用 deployment_host 本机模型。');
    const url = normalizeUrl(runner, input.url);
    const existing = this.model(runner);
    const key = input.key === undefined && existing && normalizeUrl(runner, existing.url) === url ? existing.key : input.key ?? undefined;
    return { url, key };
  }

  change(runner: BuiltinRunner, input: AgentConnectionInput | null) {
    const work = this.updating.then(async () => {
      if (this.config.singleDgx && runner === 'pi') throw new AppError(403, '当前只允许使用 deployment_host 本机模型。');
      const next = { ...this.saved };
      if (input) next[runner] = { ...input, ...this.credentials(runner, input) };
      else delete next[runner];
      const temporary = this.path + '.' + randomUUID();
      try {
        await writeFile(temporary, JSON.stringify(next), { flag: 'wx', mode: 0o600 });
        await rename(temporary, this.path);
      } finally { await rm(temporary, { force: true }); }
      this.saved = next;
      return this.publicSettings();
    });
    this.updating = work.then(() => {}, () => {});
    return work;
  }
}
