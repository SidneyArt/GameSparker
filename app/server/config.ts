import { resolve } from 'node:path';
import { z } from 'zod';
import type { BuiltinEffort, ReasoningProtocol } from '../shared/contracts.ts';

const url = z.url({ protocol: /^https?$/ });
const localUrl = url.refine(value => {
  const endpoint = new URL(value);
  return ['127.0.0.1', '[::1]'].includes(endpoint.hostname) && !endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash;
}, 'A deployment_host-local model endpoint must use loopback.');
const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  GAMESPARKER_BIND: z.string().default('127.0.0.1'),
  GAMESPARKER_PORT: z.coerce.number().int().min(1).max(65535).default(8770),
  GAMESPARKER_ORIGIN: url.optional(),
  GAMESPARKER_OWNER: z.string().min(1).optional(),
  GAMESPARKER_ADMIN_TOKEN: z.string().min(32).optional(),
  GAMESPARKER_DATA_DIR: z.string().default('.data'),
  GAMESPARKER_PROJECT_BYTES: z.coerce.number().int().min(1024 * 1024).max(1024 ** 4).default(2 * 1024 ** 3),
  GAMESPARKER_PI_URL: url.optional(),
  GAMESPARKER_PI_MODEL: z.string().default('qwen3.8-flash-next'),
  GAMESPARKER_PI_KEY: z.string().optional(),
  GAMESPARKER_PI_CONTEXT: z.coerce.number().int().min(4096).max(262144).default(32768),
  GAMESPARKER_PI_LOCAL_URL: localUrl.optional(),
  GAMESPARKER_PI_LOCAL_MODEL: z.string().default('qwen3.5-4b-nvfp4'),
  GAMESPARKER_IMAGE_LOCAL_URL: localUrl.optional(),
  GAMESPARKER_CODEX_IMAGE: z.stringbool().default(true),
  GAMESPARKER_SINGLE_DGX: z.stringbool().default(false),
  GAMESPARKER_VISION_URL: url.optional(),
  GAMESPARKER_VISION_MODEL: z.string().default('qwen3.5-4b-nvfp4'),
  GAMESPARKER_VISION_KEY: z.string().optional(),
  GAMESPARKER_CODEX_BIN: z.string().default('codex'),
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
  protocol?: ReasoningProtocol; effort?: BuiltinEffort;
}

export function readConfig(env: NodeJS.ProcessEnv) {
  const options = envSchema.parse(env);
  const loopback = ['127.0.0.1', '::1'].includes(options.GAMESPARKER_BIND);
  const trial = options.GAMESPARKER_TRIAL_SECRET ? {
    secret: options.GAMESPARKER_TRIAL_SECRET,
    activeMinutes: options.GAMESPARKER_TRIAL_MINUTES,
    exportMinutes: options.GAMESPARKER_TRIAL_EXPORT_MINUTES,
    maxProjects: options.GAMESPARKER_TRIAL_PROJECTS,
    versions: options.GAMESPARKER_TRIAL_VERSIONS,
    modelCalls: options.GAMESPARKER_TRIAL_MODEL_CALLS,
  } : null;
  const databaseName = URL.canParse(options.DATABASE_URL) ? new URL(options.DATABASE_URL).pathname.slice(1) : '';
  const trialDatabase = /^gamesparker_trial(?:_[a-z0-9_]+)?$/.test(databaseName);
  if (Boolean(trial) !== trialDatabase) throw new Error('The gamesparker_trial database is exclusive to trial mode.');
  if (!trial && !loopback && !options.GAMESPARKER_OWNER) {
    throw new Error('GAMESPARKER_OWNER is required when serving a private network address.');
  }
  const host = options.GAMESPARKER_BIND;
  const port = options.GAMESPARKER_PORT;
  const origin = new URL(options.GAMESPARKER_ORIGIN ?? `http://${host === '::1' ? '[::1]' : host}:${port}`);
  const model = (endpoint: string | undefined, name: string, key: string | undefined, context: number): ModelConfig | null =>
    endpoint ? { url: endpoint.replace(/\/+$/, ''), model: name, key, context } : null;
  const local = model(options.GAMESPARKER_PI_LOCAL_URL, options.GAMESPARKER_PI_LOCAL_MODEL, undefined, 8192);
  const piLocal = local && { ...local, maxReferences: 1 };
  const singleDgx = Boolean(trial) || options.GAMESPARKER_SINGLE_DGX;
  const visionUrl = singleDgx ? localUrl.optional().parse(options.GAMESPARKER_VISION_URL) : options.GAMESPARKER_VISION_URL;
  return {
    databaseUrl: options.DATABASE_URL,
    host, port, origin,
    trial, singleDgx,
    owner: options.GAMESPARKER_OWNER ?? 'local-owner',
    localMode: loopback && !options.GAMESPARKER_OWNER,
    adminToken: options.GAMESPARKER_ADMIN_TOKEN,
    dataDir: trial ? resolve(options.GAMESPARKER_DATA_DIR, 'trial-data', databaseName) : resolve(options.GAMESPARKER_DATA_DIR),
    quota: options.GAMESPARKER_PROJECT_BYTES,
    pi: singleDgx ? piLocal : model(options.GAMESPARKER_PI_URL, options.GAMESPARKER_PI_MODEL, options.GAMESPARKER_PI_KEY, options.GAMESPARKER_PI_CONTEXT),
    piLocal,
    imageLocalUrl: options.GAMESPARKER_IMAGE_LOCAL_URL?.replace(/\/+$/, ''),
    codexChat: !singleDgx,
    codexImage: !singleDgx && options.GAMESPARKER_CODEX_IMAGE,
    vision: model(visionUrl, options.GAMESPARKER_VISION_MODEL, options.GAMESPARKER_VISION_KEY, 4096),
    codexBin: options.GAMESPARKER_CODEX_BIN,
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
