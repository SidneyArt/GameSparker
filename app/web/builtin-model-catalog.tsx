import { uiText } from './language.ts';
import { useEffect, useId, useRef, useState } from 'react';
import { apiNames, defaultApi, levelIssue, modelDefaultLevel, providerApis, quickProviderIds, quickProviders } from '../shared/builtin-models.ts';
import type { BuiltinCatalog, BuiltinCatalogInput, BuiltinModel, BuiltinProvider, BuiltinProviderInput, ProviderApi, QuickProviderId } from '../shared/builtin-models.ts';
import { ModelOptions, RetryOptions } from './builtin-model-options.tsx';
import { api, describeError, json, operationId } from './api.ts';
import { Icon } from './workspace-chrome.tsx';
import { ModelIdField } from './model-id-field.tsx';
import { ModelScopeQuickConnect } from './modelscope-connection.tsx';
import deepseekLogo from './media-provider-logos/deepseek.svg';
import qwenLogo from './media-provider-logos/qwen.png';
import kimiLogo from './media-provider-logos/kimi.png';
import glmLogo from './media-provider-logos/glm.png';
import minimaxLogo from './media-provider-logos/minimax.png';
import arkLogo from './media-provider-logos/ark.svg';
import './builtin-model-catalog.css';

const presetMarks: Record<QuickProviderId, string> = {
  'preset-deepseek': deepseekLogo,
  'preset-qwen': qwenLogo,
  'preset-kimi': kimiLogo,
  'preset-glm': glmLogo,
  'preset-minimax': minimaxLogo,
  'preset-ark': arkLogo,
};

function BuiltinProviderMark({ id }: { id: string }) {
  const preset = quickProviderIds.find(candidate => candidate === id);
  return <span className="builtin-provider-symbol" aria-hidden="true">
    {preset ? <img src={presetMarks[preset]} alt="" /> : <Icon name="chip" />}
  </span>;
}

export function saveBuiltinCatalog(endpoint: string, catalog: BuiltinCatalog, providers: readonly BuiltinProviderInput[], enabled = catalog.enabled) {
  return api<BuiltinCatalog>(endpoint + '/builtin', json('PUT', { revision: catalog.revision, optionsVersion: 1, enabled,
    providers: providers.map(({ id, name, url, key, enabled, models, api, retry }) => ({ id, name, url, key, enabled, models, api, retry })) } satisfies BuiltinCatalogInput));
}

function newModel(model = ''): BuiltinModel {
  return { id: operationId(), model, name: '', context: 32768, input: ['text'] };
}

function newProvider(): BuiltinProviderInput {
  return { id: 'gateway-' + operationId().slice(0, 8), name: '', url: '', api: defaultApi, enabled: true, models: [] };
}

interface CatalogProps {
  catalog: BuiltinCatalog;
  endpoint: string;
  onSaved(next: BuiltinCatalog): void;
  onChanged(): void;
}

export function BuiltinModelCatalog({ catalog, endpoint, onSaved, onChanged }: CatalogProps) {
  const readOnly = catalog.optionsVersion !== 1;
  const [editing, setEditing] = useState<{ initial: BuiltinProviderInput; original: BuiltinCatalog }>();
  const [deleting, setDeleting] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [quick, setQuick] = useState<QuickProviderId | 'modelscope' | undefined>(() => catalog.modelScope && !catalog.providers.length &&
    catalog.modelScope.status !== 'unavailable' && catalog.modelScope.status !== 'connected' ? 'modelscope' : undefined);
  const quickHeading = useId();
  const keyForm = useId();
  const keyInput = keyForm + '-key';
  const presets = quickProviderIds.filter(id => !catalog.providers.some(item => item.id === id));
  function edit(provider: BuiltinProviderInput) {
    setQuick(undefined);
    setEditing({ initial: provider, original: catalog }); setDeleting(undefined); setError(''); setConflict(false);
  }
  function cancel() { setQuick(undefined); setEditing(undefined); setDeleting(undefined); setError(''); setConflict(false); }
  async function connect(key: string) {
    if (!quick || quick === 'modelscope' || busy || conflict) return;
    setBusy(true); setError('');
    try {
      const next = await api<BuiltinCatalog>(endpoint + '/builtin/connect', json('POST', { provider: quick, revision: catalog.revision, key }));
      cancel(); onSaved(next);
    } catch (cause) {
      setError(describeError(cause)); setConflict(cause instanceof Error && cause.cause === 409);
    } finally { setBusy(false); }
  }
  async function apply(original: BuiltinCatalog, providers: BuiltinProviderInput[]) {
    setBusy(true); setError('');
    try {
      const next = await saveBuiltinCatalog(endpoint, original, providers);
      cancel(); onSaved(next);
    } catch (cause) {
      setError(describeError(cause)); setConflict(cause instanceof Error && cause.cause === 409);
    } finally { setBusy(false); }
  }
  async function reload() {
    setBusy(true); setError('');
    try { const next = await api<BuiltinCatalog>(endpoint + '/builtin'); cancel(); onSaved(next); }
    catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }
  function form() {
    if (!editing) return null;
    const { original, initial } = editing;
    const previous = original.providers.find(item => item.id === initial.id);
    return <ProviderEditor key={initial.id} initial={initial} previous={previous} endpoint={endpoint}
      saving={busy} stale={conflict} cancel={cancel} onSave={draft => void apply(original, previous
        ? original.providers.map(item => item.id === draft.id ? draft : item) : [...original.providers, draft])} />;
  }
  const isNew = editing && !editing.original.providers.some(item => item.id === editing.initial.id);
  const feedback = error && <div className="row"><small role="alert" className="error">{uiText(error)}</small>{conflict &&
    <button type="button" disabled={busy} onClick={() => void reload()}>{uiText("重新载入配置")}</button>}</div>;
  return <div className="builtin-catalog">
    <div className="builtin-catalog-title"><strong>{uiText("模型供应商")}</strong>
      <small>{catalog.providers.length + Number(catalog.modelScope?.status === 'connected')}</small></div>
    {readOnly && <small>{uiText("更新这台主机上的 GameSparker 后即可编辑模型配置。")}</small>}
    {!readOnly && !editing && !deleting && (catalog.modelScope || presets.length > 0) && <section className="builtin-quick" aria-labelledby={quickHeading}>
      <h4 id={quickHeading}>{uiText('快捷接入')}</h4>
      <ul className="builtin-quick-list">
        {catalog.modelScope && <ModelScopeQuickConnect initial={catalog.modelScope} open={quick === 'modelscope'}
          onChanged={onChanged} onToggle={() => { if (!busy) { cancel(); setQuick(quick === 'modelscope' ? undefined : 'modelscope'); } }} />}
        {presets.map(id => <li key={id}>
          <button type="button" className="builtin-quick-row" aria-expanded={quick === id}
            aria-controls={quick === id ? keyForm : undefined} disabled={busy}
            onClick={() => { cancel(); setQuick(quick === id ? undefined : id); }}>
            <BuiltinProviderMark id={id} />
            <span>{uiText(quickProviders[id].name)}</span>
            <Icon name="key" />
            <Icon name="down" className="builtin-quick-chevron" />
          </button>
          {quick === id && <form id={keyForm} className="builtin-quick-form" onSubmit={event => {
            event.preventDefault();
            const value = new FormData(event.currentTarget).get('apiKey');
            if (typeof value === 'string' && value.trim()) void connect(value.trim());
          }}>
            <label htmlFor={keyInput}>{uiText('API 密钥')}</label>
            <input id={keyInput} type="password" name="apiKey" autoComplete="new-password"
              autoFocus required maxLength={4096} disabled={busy || conflict} />
            <button type="submit" className="primary" disabled={busy || conflict}>{uiText(busy ? '正在连接…' : '连接')}</button>
            {feedback && <div className="builtin-quick-feedback">{feedback}</div>}
          </form>}
        </li>)}
      </ul>
    </section>}
    {catalog.providers.map(provider => {
      const open = editing?.initial.id === provider.id;
      const remove = deleting === provider.id;
      return <section key={provider.id} className="builtin-provider">
        <div className="builtin-provider-heading">
          <BuiltinProviderMark id={provider.id} />
          <div className="builtin-provider-name"><strong title={provider.name}>{provider.name}</strong>
            <small>{provider.enabled ? provider.models.length + uiText(" 个模型") : uiText("已停用")}</small></div>
          <button type="button" className="builtin-icon" aria-label={uiText("编辑供应商 ") + provider.name} title={uiText("编辑供应商")}
            aria-expanded={open} disabled={readOnly || busy || (Boolean(editing) && !open)} onClick={() => open ? cancel() : edit(provider)}><Icon name="edit" /></button>
          <button type="button" className="builtin-icon" aria-label={uiText("删除供应商 ") + provider.name} title={uiText("删除供应商")} disabled={readOnly || busy || Boolean(editing)}
            onClick={() => { cancel(); setDeleting(remove ? undefined : provider.id); }}><Icon name="trash" /></button>
        </div>
        {open ? form() : remove ? <div className="builtin-delete">
          <span>{uiText("删除「")}{provider.name}」{provider.models.length > 0 && uiText("及其 ") + provider.models.length + uiText(" 个模型")}？</span>
          <button type="button" disabled={busy} onClick={cancel}>{uiText("取消")}</button>
          <button type="button" className="builtin-delete-action" disabled={busy || conflict}
            onClick={() => void apply(catalog, catalog.providers.filter(item => item.id !== provider.id))}>{uiText("确认删除")}</button>
        </div> : provider.models.length > 0 && <ul className="builtin-model-tags" aria-label={provider.name + uiText(" 的模型")}>
          {provider.models.map(model => <li key={model.id} title={model.model}>{model.name || model.model}</li>)}</ul>}
      </section>;
    })}
    {isNew && <section className="builtin-provider">{form()}</section>}
    {!quick && feedback}
    {!editing && !readOnly && <button type="button" className="builtin-add-provider" disabled={busy} onClick={() => edit(newProvider())}>
      <Icon name="plus" />{uiText("添加模型供应商")}</button>}
  </div>;
}

function ProviderEditor({ initial, previous, endpoint, saving, stale, onSave, cancel }: {
  initial: BuiltinProviderInput; previous?: BuiltinProvider; endpoint: string; saving: boolean; stale: boolean;
  onSave(draft: BuiltinProviderInput): void; cancel(): void;
}) {
  const [draft, setDraft] = useState(initial);
  const [choices, setChoices] = useState<string[]>();
  const [expanded, setExpanded] = useState<string>();
  const dragging = useRef<string | null>(null);
  const [probeBusy, setProbeBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | undefined>(undefined);
  const nameField = useRef<HTMLInputElement>(null);
  useEffect(() => {
    nameField.current?.focus();
    return () => request.current?.abort();
  }, []);
  const busy = saving || probeBusy || stale;
  const sameUrl = previous?.url.replace(/\/+$/, '') === draft.url.trim().replace(/\/+$/, '');
  const keepKey = sameUrl && previous?.hasKey;
  const protocol = draft.api ?? defaultApi;
  const Settings = previous ? 'details' : 'div';
  function update(values: Partial<BuiltinProviderInput>) { setDraft(current => ({ ...current, ...values })); setError(''); }
  function changeModel(id: string, changes: Partial<BuiltinModel>) {
    setDraft(current => ({ ...current, models: current.models.map(model => {
      if (model.id !== id) return model;
      const previousLevel = modelDefaultLevel(model);
      const defaultLevel = changes.levels && previousLevel && changes.levels.some(row => row.level === previousLevel) ? previousLevel : undefined;
      return { ...model, ...changes, ...(changes.levels && { defaultLevel }) };
    }) }));
    setError('');
  }
  function addModel() {
    const item = newModel();
    update({ models: [...draft.models, item] }); setExpanded(item.id);
  }
  function reorder(from: string | null, to: number) {
    const index = draft.models.findIndex(item => item.id === from);
    if (index < 0 || index === to || to < 0 || to >= draft.models.length) return;
    const models = draft.models.slice();
    models.splice(to, 0, ...models.splice(index, 1));
    update({ models });
  }
  function changeApi(api: ProviderApi) {
    update({ api }); setChoices(undefined);
  }
  async function probe() {
    const controller = new AbortController(); request.current = controller;
    setError(''); setProbeBusy(true); setChoices(undefined);
    try {
      const result = await api<string[]>(endpoint + '/builtin/models', { ...json('POST', {
        providerId: previous?.id, url: draft.url.trim(), key: draft.key, api: protocol,
      }), signal: controller.signal });
      if (!controller.signal.aborted) setChoices([...new Set(result)]);
    } catch (cause) { if (!controller.signal.aborted) setError(describeError(cause)); }
    finally { if (!controller.signal.aborted) setProbeBusy(false); }
  }
  function persist() {
    const models = draft.models.map(item => ({ ...item, model: item.model.trim(), name: item.name.trim() || item.model.trim() }));
    if (!models.length) { setError('请先添加一个模型。'); return; }
    for (const model of models) {
      const issue = levelIssue(protocol, model) ?? (!Number.isSafeInteger(model.context) || model.context < 4096 || model.context > 2097152
        ? '上下文窗口须在 4096 到 2097152 之间。' : model.maxTokens && model.maxTokens > model.context ? '最大输出不能超过上下文窗口。' : undefined);
      if (issue) { setExpanded(model.id); setError(model.name + ' · ' + issue); return; }
    }
    onSave({ ...draft, name: draft.name.trim(), url: draft.url.trim(), models });
  }
  return <form className="builtin-editor" onSubmit={event => { event.preventDefault(); if (!busy) persist(); }}>
    <fieldset disabled={busy}>
      <div className="builtin-editor-head"><strong>{previous ? uiText("供应商设置") : uiText("新供应商")}</strong>
        <label className="agent-setting-check"><input type="checkbox" checked={draft.enabled}
          onChange={event => update({ enabled: event.target.checked })} />{uiText("启用供应商")}</label></div>
      <Settings className={previous ? 'builtin-custom-settings' : undefined} open={previous ? true : undefined}>
      {previous && <summary>{uiText("自定义设置")}</summary>}
      <div className="builtin-custom-fields">
        <div className="builtin-parameters">
          <label className="field">{uiText("显示名称")}<input ref={nameField} required maxLength={240} value={draft.name}
            placeholder={uiText("输入供应商显示名称")} onChange={event => update({ name: event.target.value })} /></label>
          <label className="field">{uiText("供应商 ID")}<input required readOnly={Boolean(previous)} maxLength={80} value={draft.id}
            pattern={previous ? undefined : '[a-z0-9]+(-[a-z0-9]+)*'} title={uiText("小写字母、数字和连字符，创建后固定")}
            onChange={event => update({ id: event.target.value })} /></label>
        </div>
        <label className="field">{uiText("API 地址")}<input type="url" required maxLength={1000} value={draft.url}
          placeholder={protocol === 'google-generative-ai' ? 'https://generativelanguage.googleapis.com/v1beta' : 'https://api.example.com/v1'}
          onChange={event => { update({ url: event.target.value }); setChoices(undefined); }} /></label>
        <div className="builtin-provider-options"><label className="field">{uiText("API 协议")}<select aria-label={uiText("API 协议")} value={protocol}
          onChange={event => changeApi(event.target.value as ProviderApi)}>{providerApis.map(api => <option value={api} key={api}>{apiNames[api]}</option>)}</select></label>
          <RetryOptions value={draft.retry} onChange={retry => update({ retry })} /></div>
        <label className="field">{uiText("API 密钥")}<input type="password" autoComplete="new-password" maxLength={4096} value={draft.key ?? ''}
          required={protocol === 'google-generative-ai' && !(keepKey && draft.key !== null)}
          placeholder={keepKey && draft.key !== null ? uiText("已保存，留空继续使用") : uiText("按服务要求填写")}
          onChange={event => { update({ key: event.target.value || undefined }); setChoices(undefined); }} /></label>
        {keepKey && <label className="agent-setting-check"><input type="checkbox" checked={draft.key === null}
          onChange={event => { update({ key: event.target.checked ? null : undefined }); setChoices(undefined); }} />{uiText("清除已保存的密钥")}</label>}
      </div>
      <div className="builtin-model-directory">
        <div className="builtin-editor-head"><strong>{uiText("模型目录")}</strong><div className="builtin-directory-actions">
          {previous?.defaultModels && sameUrl && protocol === defaultApi && <button type="button" onClick={() => {
            update({ models: previous.defaultModels ?? [] }); setChoices(undefined); setExpanded(undefined);
          }}>{uiText("恢复默认模型")}</button>}
          <button type="button" disabled={!draft.url.trim() || busy || protocol === 'google-generative-ai' && !draft.key && !(keepKey && draft.key !== null)}
            onClick={() => void probe()}><Icon name="refresh" />{probeBusy ? uiText("正在获取…") : uiText("获取可用模型")}</button></div></div>
        {choices && (choices.length ? <DiscoveryPicker choices={choices} models={draft.models} onCancel={() => setChoices(undefined)}
          onApply={models => { update({ models }); setChoices(undefined); }} /> : <small role="status">{uiText("该地址尚未返回模型。")}</small>)}
        {draft.models.map((model, index) => <div className="builtin-model-item" key={model.id}
          onDragOver={event => { if (dragging.current) event.preventDefault(); }}
          onDrop={event => { if (dragging.current) { event.preventDefault(); reorder(dragging.current, index); dragging.current = null; } }}>
          <div className="builtin-model-fields">
            <button type="button" className="builtin-icon builtin-drag" draggable title={uiText("拖动排序，也可使用上下方向键")} aria-label={uiText("调整模型顺序 ") + (model.name || model.model)}
              onDragStart={event => { dragging.current = model.id; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', model.id); }}
              onDragEnd={() => { dragging.current = null; }} onKeyDown={event => {
                if (event.key === 'ArrowUp' || event.key === 'ArrowDown') { event.preventDefault(); reorder(model.id, index + (event.key === 'ArrowUp' ? -1 : 1)); }
              }}><span aria-hidden="true">≡</span></button>
            <ModelIdField path={endpoint + '/builtin/models'} connection={{ providerId: previous?.id, url: draft.url.trim(), key: draft.key, api: protocol }}
              value={model.model} placeholder={uiText("服务端模型 ID")} disabled={busy} required
              onChange={value => changeModel(model.id, { model: value })} />
            <label className="field">{uiText("模型名称")}<input maxLength={240} value={model.name} placeholder={model.model || uiText("同模型 ID")}
              onChange={event => changeModel(model.id, { name: event.target.value })} /></label>
            <button type="button" className="builtin-icon builtin-expand" aria-expanded={expanded === model.id}
              title={uiText("模型参数")} aria-label={uiText("模型参数 ") + (model.name || model.model || index + 1)} onClick={() => setExpanded(expanded === model.id ? undefined : model.id)}>
              <Icon name="down" /></button>
            <button type="button" className="builtin-icon" title={uiText("移除模型")} aria-label={uiText("移除模型 ") + (model.name || model.model || index + 1)}
              onClick={() => update({ models: draft.models.filter(item => item.id !== model.id) })}><Icon name="trash" /></button>
          </div>
          {expanded === model.id && <ModelOptions model={model} api={protocol} onChange={changes => changeModel(model.id, changes)} />}
        </div>)}
        <button type="button" className="builtin-add-model" onClick={() => addModel()}><Icon name="plus" />{uiText("添加模型")}</button>
      </div>
      </Settings>
    </fieldset>
    {error && <small role="alert" className="error">{uiText(error)}</small>}
    <footer className="builtin-form-actions"><button type="button" disabled={saving} onClick={cancel}>{uiText("取消")}</button>
      <button type="submit" className="primary" disabled={busy}>{uiText("保存")}</button></footer>
  </form>;
}

function DiscoveryPicker({ choices, models, onApply, onCancel }: {
  choices: string[]; models: BuiltinModel[]; onApply(models: BuiltinModel[]): void; onCancel(): void;
}) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(() => new Set(models.map(model => model.model)));
  const shown = choices.filter(id => id.toLowerCase().includes(query.trim().toLowerCase()));
  function apply() {
    const existing = new Set(models.map(model => model.model));
    const listed = new Set(choices);
    onApply([...models.filter(model => !listed.has(model.model) || selected.has(model.model)),
      ...choices.filter(id => selected.has(id) && !existing.has(id)).map(id => newModel(id))]);
  }
  return <div className="builtin-discovery"><input aria-label={uiText("筛选可用模型")} placeholder={uiText("搜索模型")} value={query} onChange={event => setQuery(event.target.value)} />
    <div className="builtin-discovery-list">{shown.map(id => <label className="agent-setting-check" key={id}>
      <input type="checkbox" checked={selected.has(id)} onChange={event => {
        const next = new Set(selected); if (event.target.checked) next.add(id); else next.delete(id); setSelected(next);
      }} />{id}</label>)}{!shown.length && <small>{uiText("没有匹配的模型")}</small>}</div>
    <div className="builtin-directory-actions"><button type="button" onClick={onCancel}>{uiText("取消选择")}</button><button type="button" onClick={apply}>{uiText("更新列表")}</button></div>
  </div>;
}
