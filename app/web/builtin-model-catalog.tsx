import { useEffect, useRef, useState } from 'react';
import { builtinEfforts } from '../shared/contracts.ts';
import type { BuiltinCatalog, BuiltinCatalogInput, BuiltinModel, BuiltinProvider, BuiltinProviderInput } from '../shared/builtin-models.ts';
import { api, describeError, json, operationId } from './api.ts';
import { Icon } from './workspace-chrome.tsx';
import './builtin-model-catalog.css';

export function saveBuiltinCatalog(endpoint: string, catalog: BuiltinCatalog, providers: readonly BuiltinProviderInput[], enabled = catalog.enabled) {
  return api<BuiltinCatalog>(endpoint + '/builtin', json('PUT', { revision: catalog.revision, enabled,
    providers: providers.map(({ id, name, url, key, enabled, models }) => ({ id, name, url, key, enabled, models })) } satisfies BuiltinCatalogInput));
}

function newModel(model = ''): BuiltinModel {
  return { id: operationId(), model, name: '', context: 32768, protocol: 'default', effort: 'off' };
}

function newProvider(): BuiltinProviderInput {
  return { id: operationId(), name: '', url: '', enabled: true, models: [] };
}

interface CatalogProps {
  catalog: BuiltinCatalog;
  endpoint: string;
  effortNames: Record<string, string>;
  onSaved(next: BuiltinCatalog): void;
}

export function BuiltinModelCatalog({ catalog, endpoint, effortNames, onSaved }: CatalogProps) {
  const [editing, setEditing] = useState<{ initial: BuiltinProviderInput; original: BuiltinCatalog }>();
  const [deleting, setDeleting] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  function edit(provider: BuiltinProviderInput) {
    setEditing({ initial: provider, original: catalog }); setDeleting(undefined); setError(''); setConflict(false);
  }
  function cancel() { setEditing(undefined); setDeleting(undefined); setError(''); setConflict(false); }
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
    return <ProviderEditor key={initial.id} initial={initial} previous={previous} endpoint={endpoint} localOnly={catalog.localOnly}
      effortNames={effortNames} saving={busy} stale={conflict} cancel={cancel} onSave={draft => void apply(original, previous
        ? original.providers.map(item => item.id === draft.id ? draft : item) : [...original.providers, draft])} />;
  }
  const isNew = editing && !editing.original.providers.some(item => item.id === editing.initial.id);
  return <div className="builtin-catalog">
    <div className="builtin-catalog-title"><strong>模型供应商</strong><small>{catalog.providers.length}</small></div>
    {catalog.providers.map(provider => {
      const open = editing?.initial.id === provider.id;
      const remove = deleting === provider.id;
      return <section key={provider.id} className="builtin-provider">
        <div className="builtin-provider-heading">
          <span className="builtin-provider-symbol"><Icon name="chip" /></span>
          <div className="builtin-provider-name"><strong title={provider.name}>{provider.name}</strong>
            <small>{provider.enabled ? provider.models.length + ' 个模型' : '已停用'}</small></div>
          <button type="button" className="builtin-icon" aria-label={'编辑供应商 ' + provider.name} title="编辑供应商"
            aria-expanded={open} disabled={busy || (Boolean(editing) && !open)} onClick={() => open ? cancel() : edit(provider)}><Icon name="edit" /></button>
          <button type="button" className="builtin-icon" aria-label={'删除供应商 ' + provider.name} title="删除供应商" disabled={busy || Boolean(editing)}
            onClick={() => { setDeleting(remove ? undefined : provider.id); setError(''); setConflict(false); }}><Icon name="trash" /></button>
        </div>
        {open ? form() : remove ? <div className="builtin-delete">
          <span>删除「{provider.name}」{provider.models.length > 0 && '及其 ' + provider.models.length + ' 个模型'}？</span>
          <button type="button" disabled={busy} onClick={cancel}>取消</button>
          <button type="button" className="builtin-delete-action" disabled={busy || conflict}
            onClick={() => void apply(catalog, catalog.providers.filter(item => item.id !== provider.id))}>确认删除</button>
        </div> : provider.models.length > 0 && <ul className="builtin-model-tags" aria-label={provider.name + ' 的模型'}>
          {provider.models.map(model => <li key={model.id} title={model.model}>{model.name || model.model}</li>)}</ul>}
      </section>;
    })}
    {isNew && <section className="builtin-provider">{form()}</section>}
    {error && <div className="row"><small role="alert" className="error">{error}</small>{conflict &&
      <button type="button" disabled={busy} onClick={() => void reload()}>重新载入配置</button>}</div>}
    {!editing && <button type="button" className="builtin-add-provider" disabled={busy} onClick={() => edit(newProvider())}>
      <Icon name="plus" />添加模型供应商</button>}
  </div>;
}

function ProviderEditor({ initial, previous, endpoint, localOnly, effortNames, saving, stale, onSave, cancel }: {
  initial: BuiltinProviderInput; previous?: BuiltinProvider; endpoint: string; localOnly: boolean; saving: boolean; stale: boolean;
  effortNames: Record<string, string>; onSave(draft: BuiltinProviderInput): void; cancel(): void;
}) {
  const [draft, setDraft] = useState(initial);
  const [choices, setChoices] = useState<string[]>();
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
  function update(values: Partial<BuiltinProviderInput>) { setDraft(current => ({ ...current, ...values })); setError(''); }
  function changeModel(id: string, changes: Partial<BuiltinModel>) {
    setDraft(current => ({ ...current, models: current.models.map(model => model.id === id ? { ...model, ...changes } : model) }));
    setError('');
  }
  function addModel(model = '') {
    const blank = draft.models.find(item => !item.model.trim() && !item.name.trim());
    if (model && blank) changeModel(blank.id, { model });
    else update({ models: [...draft.models, newModel(model)] });
  }
  async function probe() {
    const controller = new AbortController(); request.current = controller;
    setError(''); setProbeBusy(true); setChoices(undefined);
    try {
      const result = await api<string[]>(endpoint + '/builtin/models', { ...json('POST', {
        providerId: previous?.id, url: draft.url.trim(), key: draft.key,
      }), signal: controller.signal });
      if (!controller.signal.aborted) setChoices([...new Set(result)]);
    } catch (cause) { if (!controller.signal.aborted) setError(describeError(cause)); }
    finally { if (!controller.signal.aborted) setProbeBusy(false); }
  }
  function persist() {
    const models = draft.models.map(item => ({ ...item, model: item.model.trim(), name: item.name.trim() || item.model.trim() }));
    onSave({ ...draft, name: draft.name.trim(), url: draft.url.trim(), models });
  }
  return <form className="builtin-editor" onSubmit={event => { event.preventDefault(); if (!busy) persist(); }}>
    <fieldset disabled={busy}>
      <div className="builtin-editor-head"><strong>{previous ? '供应商设置' : '新供应商'}</strong>
        <label className="agent-setting-check"><input type="checkbox" checked={draft.enabled}
          onChange={event => update({ enabled: event.target.checked })} />启用供应商</label></div>
      <label className="field">显示名称<input ref={nameField} required maxLength={240} value={draft.name}
        placeholder="例如 DGX Spark" onChange={event => update({ name: event.target.value })} /></label>
      <label className="field">API 地址<input type="url" required maxLength={1000} value={draft.url}
        placeholder={localOnly ? 'http://127.0.0.1:8000/v1' : 'https://api.example.com/v1'}
        onChange={event => { update({ url: event.target.value }); setChoices(undefined); }} /></label>
      {localOnly && <small>此主机仅允许 127.0.0.1 或 [::1] 地址。</small>}
      <label className="field">API 密钥<input type="password" autoComplete="new-password" maxLength={4096} value={draft.key ?? ''}
        placeholder={keepKey && draft.key !== null ? '已保存，留空继续使用' : '按服务要求填写'}
        onChange={event => { update({ key: event.target.value || undefined }); setChoices(undefined); }} /></label>
      {keepKey && <label className="agent-setting-check"><input type="checkbox" checked={draft.key === null}
        onChange={event => { update({ key: event.target.checked ? null : undefined }); setChoices(undefined); }} />清除已保存的密钥</label>}
      <div className="builtin-model-directory">
        <div className="builtin-editor-head"><strong>模型目录</strong><button type="button" disabled={!draft.url.trim() || busy} onClick={() => void probe()}>
          <Icon name="refresh" />{probeBusy ? '正在获取…' : '获取可用模型'}</button></div>
        {choices && (choices.length ? <label className="field">从可用模型添加<select value="" onChange={event => { if (event.target.value) addModel(event.target.value); }}>
          <option value="" disabled>选择模型（共 {choices.length} 个）</option>
          {choices.map(id => <option key={id} value={id} disabled={draft.models.some(item => item.model === id)}>{id}</option>)}
        </select></label> : <small role="status">该地址尚未返回模型。</small>)}
        {draft.models.map((model, index) => <div className="builtin-model-item" key={model.id}>
          <div className="builtin-model-fields">
            <label className="field">模型 ID<input required maxLength={240} value={model.model} placeholder="服务端模型 ID"
              onChange={event => changeModel(model.id, { model: event.target.value })} /></label>
            <label className="field">模型名称<input maxLength={240} value={model.name} placeholder={model.model || '同模型 ID'}
              onChange={event => changeModel(model.id, { name: event.target.value })} /></label>
            <button type="button" className="builtin-icon" title="移除模型" aria-label={'移除模型 ' + (model.name || model.model || index + 1)}
              onClick={() => update({ models: draft.models.filter(item => item.id !== model.id) })}><Icon name="trash" /></button>
          </div>
          <details className="builtin-model-advanced"><summary>模型参数</summary>
            <div className="builtin-parameters">
              <label className="field">上下文窗口<input required type="number" min={4096} max={2097152} step={1}
                value={Number.isFinite(model.context) ? model.context : ''} onChange={event => changeModel(model.id, { context: event.target.valueAsNumber })} /></label>
              <label className="field">最大输出 tokens<input type="number" min={1} max={model.context} step={1} placeholder="默认"
                value={model.maxTokens ?? ''} onChange={event => changeModel(model.id, { maxTokens: event.target.value ? event.target.valueAsNumber : undefined })} /></label>
              <label className="field">推理协议<select value={model.protocol} onChange={event => changeModel(model.id, { protocol: event.target.value as BuiltinModel['protocol'] })}>
                <option value="default">服务端默认</option><option value="openai">OpenAI 兼容</option><option value="vllm">Qwen / vLLM</option>
              </select></label>
              <label className="field">推理强度<select disabled={model.protocol === 'default'} value={model.protocol === 'default' ? '' : model.effort}
                onChange={event => changeModel(model.id, { effort: event.target.value as BuiltinModel['effort'] })}>
                <option value="" disabled>服务端默认</option>{builtinEfforts.map(value => <option key={value} value={value}>{effortNames[value]}</option>)}
              </select></label>
            </div>
            <label className="agent-setting-check"><input type="checkbox" checked={!model.input || model.input.includes('image')}
              onChange={event => changeModel(model.id, { input: event.target.checked ? ['text','image'] : ['text'] })} />支持图片输入</label>
          </details>
        </div>)}
        <button type="button" className="builtin-add-model" onClick={() => addModel()}><Icon name="plus" />添加模型</button>
      </div>
    </fieldset>
    {error && <small role="alert" className="error">{error}</small>}
    <footer className="builtin-form-actions"><button type="button" disabled={saving} onClick={cancel}>取消</button>
      <button type="submit" className="primary" disabled={busy}>保存</button></footer>
  </form>;
}
