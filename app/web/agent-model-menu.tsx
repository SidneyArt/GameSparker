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

function externalModels(runner: Exclude<Provider, 'pi'>, capability: Capability | undefined, current: string | null | undefined): ModelItem[] {
  const catalog = capability?.models ?? [];
  const available = capability?.available === true && !capability.disabledByHost;
  const option = (id: string | null, label: string, detail?: string, disabled = !available): ModelItem => ({
    value: modelKey(runner, id), label, detail, disabled, runner,
    selection: runner === 'codex' ? { codexModel: id, codexPreferences: null } : { acpModel: id, acpEffort: null },
  });
  const choices = [
    option(null, englishLabel(catalog.find(model => model.id === capability?.model)?.name, capability?.model), runner === 'codex' ? 'Codex default' : 'Host default'),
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
  const groups = providers.map(provider => {
    const group = { label: runnerNames[provider], logo: <AgentProviderLogo runner={provider} /> };
    if (provider === 'pi') {
      const items: ModelItem[] = models.map(model => {
        const runner = model.id === 'pi-local' ? 'pi-local' : 'pi';
        return { value: modelKey(provider, model.id), runner, label: englishLabel(model.name, model.model),
          detail: englishLabel(model.providerName, null, ''), disabled: !model.available || caps?.[runner].disabledByHost,
          selection: { builtinModel: model.id, builtinLevel: null } };
      });
      if (activeProvider === provider && !items.some(item => item.value === modelKey(provider, modelId))) {
        items.push({ value: modelKey(provider, modelId), runner: selected.runner, selection: {}, label: englishLabel(modelId, null, 'Unavailable'), disabled: true });
      }
      return { ...group, items, detail: items.some(item => !item.disabled) ? undefined : '主机模型未就绪' };
    }
    const capability = provider === 'codex' ? caps?.codex : caps?.acp?.[provider];
    const items = externalModels(provider, capability, activeProvider === provider ? modelId : undefined);
    const detail = capability?.disabledByHost ? '在主机设置中启用'
      : capability?.available ? undefined : capability?.detail || '当前主机未提供此智能体';
    return { ...group, items, detail };
  });

  return <ComposerMenu label="模型" icon="chip" logo={<AgentProviderLogo runner={selected.runner} />} emphasis
    value={modelKey(activeProvider, modelId)} groups={groups} disabled={disabled || !caps} onPick={value => {
      const choice = groups.flatMap(group => group.items).find(item => item.value === value && !item.disabled);
      if (choice) onPick(choice.runner, choice.selection);
    }} />;
}
