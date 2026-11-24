import { resolve } from 'node:path';
import { z } from 'zod';
import type { ReasoningLevel } from '../shared/contracts.ts';
import type { LevelMapping, ProviderApi, ProviderRetry } from '../shared/builtin-models.ts';

const url = z.url({ protocol: /^https?$/ });
const modelName = z.string().trim().min(1).max(240).optional();
const contextWindow = z.coerce.number().int().min(4096).max(262144);
const databaseUrl = z.string().min(1);
const localUrl = url.refine(value => {
  const endpoint = new URL(value);
  return ['127.0.0.1', '[::1]'].includes(endpoint.hostname) && !endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash;
}, 'A local model endpoint must use a loopback address.');
const envSchema = z.object({
  DATABASE_URL: databaseUrl.optional(),
  GAMESPARKER_BIND: z.string().default('127.0.0.1'),
  GAMESPARKER_PORT: z.coerce.number().int().min(1).max(65535).default(8770),
  GAMESPARKER_ORIGIN: url.optional(),
  GAMESPARKER_OWNER: z.string().min(1).optional(),
  GAMESPARKER_ADMIN_TOKEN: z.string().min(32).optional(),
  GAMESPARKER_DATA_DIR: z.string().default('.data'),
  GAMESPARKER_PROJECT_BYTES: z.coerce.number().int().min(1024 * 1024).max(1024 ** 4).default(2 * 1024 ** 3),
  GAMESPARKER_PI_URL: url.optional(),
  GAMESPARKER_PI_MODEL: modelName,
  GAMESPARKER_PI_KEY: z.string().optional(),
  GAMESPARKER_PI_CONTEXT: contextWindow.default(32768),
  GAMESPARKER_PI_LOCAL_URL: localUrl.optional(),
  GAMESPARKER_PI_LOCAL_MODEL: modelName,
  GAMESPARKER_PI_LOCAL_KEY: z.string().optional(),
  GAMESPARKER_PI_LOCAL_CONTEXT: contextWindow.default(8192),
  GAMESPARKER_IMAGE_LOCAL_URL: localUrl.optional(),
  GAMESPARKER_CODEX_IMAGE: z.stringbool().default(true),
  GAMESPARKER_LOCAL_ONLY: z.stringbool().default(false),
  GAMESPARKER_VISION_URL: url.optional(),
  GAMESPARKER_VISION_MODEL: modelName,
  GAMESPARKER_VISION_KEY: z.string().optional(),
  GAMESPARKER_EMBEDDING_URL: localUrl.optional(),
  GAMESPARKER_EMBEDDING_MODEL: z.string().trim().min(1).max(240).default('gamesparker-qwen3-vl-embedding'),
  GAMESPARKER_AUDIO_EMBEDDING_URL: localUrl.optional(),
  GAMESPARKER_CODEX_BIN: z.string().default('codex'),
  GAMESPARKER_NATIVE_AGENT_HOSTS: z.string().default(''),
  GAMESPARKER_DESKTOP_AGENT: z.stringbool().default(false),
  GAMESPARKER_DESKTOP_WORKSPACE_TOKEN: z.string().min(32).optional(),
  GAMESPARKER_GODOT_BIN: z.string().optional(),
  GAMESPARKER_TRIAL_SECRET: z.string().min(32).optional(),
  GAMESPARKER_TRIAL_MINUTES: z.coerce.number().int().min(1).max(1440).default(1440),
  GAMESPARKER_TRIAL_EXPORT_MINUTES: z.coerce.number().int().min(1).max(10080).default(1440),
  GAMESPARKER_TRIAL_PROJECTS: z.coerce.number().int().min(1).max(20).default(8),
  GAMESPARKER_TRIAL_VERSIONS: z.coerce.number().int().min(4).max(30).default(24),
  GAMESPARKER_TRIAL_MODEL_CALLS: z.coerce.number().int().min(1).max(40).default(18),
});

export interface ModelConfig {
  url: string; model: string; key?: string; context: number; maxReferences?: number;
  maxTokens?: number; input?: ('text' | 'image')[];
  api?: ProviderApi; retry?: ProviderRetry; levels?: LevelMapping[];
  defaultLevel?: ReasoningLevel;
}

export function readConfig(env: NodeJS.ProcessEnv) {
  const options = envSchema.parse(env);
  const desktopWorkspaceToken = options.GAMESPARKER_DESKTOP_WORKSPACE_TOKEN;
  const database = desktopWorkspaceToken === undefined
    ? { databaseUrl: databaseUrl.parse(options.DATABASE_URL), desktopWorkspaceToken }
    : { databaseUrl: undefined, desktopWorkspaceToken };
  const host = desktopWorkspaceToken ? '127.0.0.1' : options.GAMESPARKER_BIND;
  const loopback = ['127.0.0.1', '::1'].includes(host);
  const trial = options.GAMESPARKER_TRIAL_SECRET ? {
    secret: options.GAMESPARKER_TRIAL_SECRET,
    activeMinutes: options.GAMESPARKER_TRIAL_MINUTES,
    exportMinutes: options.GAMESPARKER_TRIAL_EXPORT_MINUTES,
    maxProjects: options.GAMESPARKER_TRIAL_PROJECTS,
    versions: options.GAMESPARKER_TRIAL_VERSIONS,
    modelCalls: options.GAMESPARKER_TRIAL_MODEL_CALLS,
  } : null;
  const databaseName = database.databaseUrl && URL.canParse(database.databaseUrl) ? new URL(database.databaseUrl).pathname.slice(1) : '';
  const trialDatabase = /^gamesparker_trial(?:_[a-z0-9_]+)?$/.test(databaseName);
  if (Boolean(trial) !== trialDatabase) throw new Error('The gamesparker_trial database is exclusive to trial mode.');
  if (!trial && !loopback && !options.GAMESPARKER_OWNER) {
    throw new Error('GAMESPARKER_OWNER is required when serving a private network address.');
  }
  const port = desktopWorkspaceToken ? 0 : options.GAMESPARKER_PORT;
  const origin = new URL(options.GAMESPARKER_ORIGIN ?? `http://${host === '::1' ? '[::1]' : host}:${port}`);
  const model = (prefix: 'GAMESPARKER_PI' | 'GAMESPARKER_PI_LOCAL' | 'GAMESPARKER_VISION', context: number): ModelConfig | null => {
    const endpoint = options[`${prefix}_URL`];
    if (!endpoint) return null;
    const name = options[`${prefix}_MODEL`];
    if (!name) throw new Error(`${prefix}_MODEL is required when ${prefix}_URL is configured.`);
    return { url: endpoint.replace(/\/+$/, ''), model: name, key: options[`${prefix}_KEY`], context };
  };
  const local = model('GAMESPARKER_PI_LOCAL', options.GAMESPARKER_PI_LOCAL_CONTEXT);
  const piLocal = local && { ...local, maxReferences: 1 };
  const localOnly = Boolean(trial) || options.GAMESPARKER_LOCAL_ONLY;
  if (localOnly) localUrl.optional().parse(options.GAMESPARKER_VISION_URL);
  return {
    ...database,
    host, port, origin,
    trial, localOnly,
    owner: options.GAMESPARKER_OWNER ?? 'local-owner',
    localMode: loopback && !options.GAMESPARKER_OWNER,
    adminToken: options.GAMESPARKER_ADMIN_TOKEN,
    dataDir: trial ? resolve(options.GAMESPARKER_DATA_DIR, 'trial-data', databaseName) : resolve(options.GAMESPARKER_DATA_DIR),
    quota: options.GAMESPARKER_PROJECT_BYTES,
    pi: localOnly ? piLocal : model('GAMESPARKER_PI', options.GAMESPARKER_PI_CONTEXT),
    piLocal,
    imageLocalUrl: options.GAMESPARKER_IMAGE_LOCAL_URL?.replace(/\/+$/, ''),
    codexChat: !localOnly,
    codexImage: !localOnly && options.GAMESPARKER_CODEX_IMAGE,
    vision: model('GAMESPARKER_VISION', 4096),
    semantic: options.GAMESPARKER_EMBEDDING_URL ? {
      url: options.GAMESPARKER_EMBEDDING_URL.replace(/\/+$/, ''), model: options.GAMESPARKER_EMBEDDING_MODEL,
      audioUrl: options.GAMESPARKER_AUDIO_EMBEDDING_URL?.replace(/\/+$/, ''),
    } : null,
    codexBin: options.GAMESPARKER_CODEX_BIN,
    nativeAgentHosts: options.GAMESPARKER_NATIVE_AGENT_HOSTS.split(',').map(alias => alias.trim()).filter(Boolean),
    desktopAgent: options.GAMESPARKER_DESKTOP_AGENT,
    godotBin: options.GAMESPARKER_GODOT_BIN,
  };
}

export type Config = ReturnType<typeof readConfig>;

export class AppError extends Error {
  readonly statusCode: number;
  constructor(status: number, message: string) {
    super(message);
    this.statusCode = status;
  }
}
