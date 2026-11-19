import { resolve } from 'node:path';
import { z } from 'zod';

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
  GAMESPARKER_ACP_BIN: z.string().optional(),
  GAMESPARKER_GODOT_BIN: z.string().optional(),
});

export interface ModelConfig { url: string; model: string; key?: string; context: number; maxReferences?: number }

export function readConfig(env: NodeJS.ProcessEnv) {
  const options = envSchema.parse(env);
  const loopback = ['127.0.0.1', '::1'].includes(options.GAMESPARKER_BIND);
  if (!loopback && !options.GAMESPARKER_OWNER) {
    throw new Error('GAMESPARKER_OWNER is required when serving a private network address.');
  }
  const host = options.GAMESPARKER_BIND;
  const port = options.GAMESPARKER_PORT;
  const origin = new URL(options.GAMESPARKER_ORIGIN ?? `http://${host === '::1' ? '[::1]' : host}:${port}`);
  const model = (endpoint: string | undefined, name: string, key: string | undefined, context: number): ModelConfig | null =>
    endpoint ? { url: endpoint.replace(/\/+$/, ''), model: name, key, context } : null;
  const local = model(options.GAMESPARKER_PI_LOCAL_URL, options.GAMESPARKER_PI_LOCAL_MODEL, undefined, 8192);
  const piLocal = local && { ...local, maxReferences: 1 };
  const singleDgx = options.GAMESPARKER_SINGLE_DGX;
  const visionUrl = singleDgx ? localUrl.optional().parse(options.GAMESPARKER_VISION_URL) : options.GAMESPARKER_VISION_URL;
  return {
    databaseUrl: options.DATABASE_URL,
    host, port, origin,
    owner: options.GAMESPARKER_OWNER ?? 'local-owner',
    localMode: loopback && !options.GAMESPARKER_OWNER,
    adminToken: options.GAMESPARKER_ADMIN_TOKEN,
    dataDir: resolve(options.GAMESPARKER_DATA_DIR),
    quota: options.GAMESPARKER_PROJECT_BYTES,
    pi: singleDgx ? piLocal : model(options.GAMESPARKER_PI_URL, options.GAMESPARKER_PI_MODEL, options.GAMESPARKER_PI_KEY, options.GAMESPARKER_PI_CONTEXT),
    piLocal,
    imageLocalUrl: options.GAMESPARKER_IMAGE_LOCAL_URL?.replace(/\/+$/, ''),
    codexAcp: !singleDgx,
    codexImage: !singleDgx && options.GAMESPARKER_CODEX_IMAGE,
    vision: model(visionUrl, options.GAMESPARKER_VISION_MODEL, options.GAMESPARKER_VISION_KEY, 4096),
    codexBin: options.GAMESPARKER_CODEX_BIN,
    acpBin: options.GAMESPARKER_ACP_BIN,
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
