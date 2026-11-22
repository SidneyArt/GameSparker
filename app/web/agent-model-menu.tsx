import { acpRunners, isBuiltinRunner, runnerNames } from '../shared/contracts.ts';
import type { AcpRunner, BuiltinModelChoice, Capabilities, Capability, Runner } from '../shared/contracts.ts';
import type { AgentSelection } from './agent-panel.tsx';
import { AgentProviderLogo } from './agent-provider-logo.tsx';
import { ComposerMenu } from './composer-menu.tsx';
import type { ComposerMenuItem } from './composer-menu.tsx';

export function englishLabel(name?: string | null, id?: string | null, fallback = 'Default model') {
  return [name, id].find(text => text && /^[\x20-\x7e]+$/.test(text)) ?? fallback;
}

type Provider = 'pi' | 'codex' | AcpRunner;
type ModelItem = ComposerMenuItem & { runner: Runner; selection: Partial<AgentSelection> };
const modelKey = (provider: Provider, id: string | null | undefined) => provider + ':' + (id ?? '');

function externalModels(runner: Exclude<Provider, 'pi'>, capability: Capability, current: string | null | undefined): ModelItem[] {
  const catalog = capability.models ?? [];
  const { available, model: defaultModel } = capability;
  const option = (id: string | null, label: string, detail?: string, disabled = !available): ModelItem => ({
    value: modelKey(runner, id), label, detail, disabled, runner,
    selection: runner === 'codex' ? { codexModel: id, codexPreferences: null } : { acpModel: id, acpEffort: null },
  });
  const choices = [
    option(null, englishLabel(catalog.find(model => model.id === defaultModel)?.name, defaultModel), runner === 'codex' ? 'Codex default' : 'Host default'),
    ...catalog.map(model => option(model.id, englishLabel(model.name, model.id))),
  ];
  if (current && !catalog.some(model => model.id === current)) choices.push(option(current, englishLabel(current, null, 'Unavailable'), 'Unavailable', true));
  return available ? choices : choices.filter(item => current !== undefined && item.value === modelKey(runner, current));
}

export function AgentModelMenu({ caps, models, selected, disabled, trial, onPick }: {
  caps?: Capabilities;
  models: BuiltinModelChoice[];
  selected: AgentSelection;
  disabled: boolean;
  trial?: boolean;
  onPick(runner: Runner, model: Partial<AgentSelection>): void;
}) {
  const activeProvider = isBuiltinRunner(selected.runner) ? 'pi' : selected.runner;
  const providers: Provider[] = trial ? [activeProvider] : ['pi', 'codex', ...acpRunners];
  const modelId = isBuiltinRunner(selected.runner) ? selected.builtinModel : selected.runner === 'codex' ? selected.codexModel : selected.acpModel;
  const groups = providers.flatMap(provider => {
    if (!caps) return [];
    const group = { provider, label: runnerNames[provider], logo: <AgentProviderLogo runner={provider} /> };
    if (provider === 'pi') {
      if (caps.pi.disabledByHost && caps['pi-local'].disabledByHost) return [];
      const items: ModelItem[] = models.flatMap(model => {
        const runner = model.id === 'pi-local' ? 'pi-local' : 'pi';
        if (caps[runner].disabledByHost) return [];
        return [{ value: modelKey(provider, model.id), runner, label: englishLabel(model.name, model.model),
          detail: englishLabel(model.providerName, null, ''), disabled: !model.available,
          selection: { builtinModel: model.id, builtinLevel: null } }];
      });
      if (isBuiltinRunner(selected.runner) && !caps[selected.runner].disabledByHost && !items.some(item => item.value === modelKey(provider, modelId))) {
        items.push({ value: modelKey(provider, modelId), runner: selected.runner, selection: {}, label: englishLabel(modelId, null, 'Unavailable'), disabled: true });
      }
      return [{ ...group, items, detail: items.some(item => !item.disabled) ? undefined : '主机模型未就绪' }];
    }
    const capability = provider === 'codex' ? caps.codex : caps.acp?.[provider];
    if (!capability || capability.disabledByHost) return [];
    const items = externalModels(provider, capability, activeProvider === provider ? modelId : undefined);
    const detail = capability.available ? undefined : capability.detail || '主机模型未就绪';
    return [{ ...group, items, detail }];
  });

  return <ComposerMenu label="模型" icon="chip" logo={groups.find(group => group.provider === activeProvider)?.logo} emphasis
    value={modelKey(activeProvider, modelId)} groups={groups} disabled={disabled || !groups.length} onPick={value => {
      const choice = groups.flatMap(group => group.items).find(item => item.value === value && !item.disabled);
      if (choice) onPick(choice.runner, choice.selection);
    }} />;
}
