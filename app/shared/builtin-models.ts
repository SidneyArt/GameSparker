import type { BuiltinEffort, ReasoningProtocol } from './contracts.ts';

export interface BuiltinModel {
  id: string;
  name: string;
  model: string;
  context: number;
  maxTokens?: number;
  input?: ('text' | 'image')[];
  protocol: ReasoningProtocol;
  effort: BuiltinEffort;
}

export interface BuiltinProvider {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  hasKey: boolean;
  models: BuiltinModel[];
}

export interface BuiltinCatalog {
  revision: string;
  localOnly: boolean;
  enabled: boolean;
  providers: BuiltinProvider[];
}

export interface BuiltinProviderInput extends Omit<BuiltinProvider, 'hasKey'> {
  key?: string | null;
}

export interface BuiltinCatalogInput {
  revision: string;
  enabled: boolean;
  providers: BuiltinProviderInput[];
}
