import { reasoningLevels, type ReasoningLevel } from './contracts.ts';

export const providerApis = ['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai'] as const;
export type ProviderApi = typeof providerApis[number];
export const apiNames: Record<ProviderApi, string> = {
  'openai-completions': 'OpenAI Chat Completions', 'openai-responses': 'OpenAI Responses',
  'anthropic-messages': 'Anthropic Messages', 'google-generative-ai': 'Gemini API',
};
export interface LevelMapping { level: ReasoningLevel; value: string | null }
export interface ProviderRetry {
  mode: 'normal' | 'always';
  maxRetries?: number;
  initialDelayMs?: number;
  maxDelayMs?: number;
  jitter?: number;
}
export const retryDefaults = { maxRetries: 5, initialDelayMs: 500, maxDelayMs: 10000, jitter: 0.1 };
export const defaultApi: ProviderApi = 'openai-completions';
export function allowedLevels(api: ProviderApi): readonly ReasoningLevel[] {
  return api === 'google-generative-ai' ? ['minimal', 'low', 'medium', 'high'] : reasoningLevels;
}

export function initialLevels(api: ProviderApi): LevelMapping[] {
  const defaults: ReasoningLevel[] = ['off', 'low', 'medium', 'high'];
  return defaults.filter(level => allowedLevels(api).includes(level))
    .map(level => ({ level, value: level === 'off' ? null : level }));
}

export function modelLevels(model: { levels?: LevelMapping[] }): LevelMapping[] {
  return model.levels ?? [];
}

export function modelDefaultLevel(model: { levels?: LevelMapping[]; defaultLevel?: ReasoningLevel }) {
  const level = model.defaultLevel;
  return level && modelLevels(model).some(row => row.level === level) ? level : undefined;
}

export function levelIssue(api: ProviderApi, model: Pick<BuiltinModel, 'levels' | 'defaultLevel'>) {
  const rows = modelLevels(model);
  if (model.defaultLevel && !rows.some(row => row.level === model.defaultLevel)) return '默认推理档位必须在该模型的档位列表中。';
  if (!rows.length) return;
  if (rows.every(row => row.level === 'off')) return '请至少保留一个 off 以外的推理档位，或关闭推理等级。';
  if (api === 'google-generative-ai' && rows.some(row => !allowedLevels(api).includes(row.level) || row.value !== row.level)) {
    return 'Gemini 的档位支持 minimal、low、medium、high，API 参数值与档位同名。';
  }
  if (rows.some(row => row.level !== 'off' && !row.value?.trim())) return '请填写每个启用档位的 API 参数值。';
}

export interface BuiltinModel {
  id: string;
  name: string;
  model: string;
  context: number;
  maxTokens?: number;
  input?: ('text' | 'image')[];
  levels?: LevelMapping[];
  defaultLevel?: ReasoningLevel;
}

export interface BuiltinProvider {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  hasKey: boolean;
  api?: ProviderApi;
  retry?: ProviderRetry;
  models: BuiltinModel[];
  defaultModels?: BuiltinModel[];
}

export interface BuiltinCatalog {
  optionsVersion?: 1;
  revision: string;
  localOnly: boolean;
  enabled: boolean;
  providers: BuiltinProvider[];
}

export interface BuiltinProviderInput extends Omit<BuiltinProvider, 'hasKey' | 'defaultModels'> {
  key?: string | null;
}

export interface BuiltinCatalogInput {
  optionsVersion?: 1;
  revision: string;
  enabled: boolean;
  providers: BuiltinProviderInput[];
}
