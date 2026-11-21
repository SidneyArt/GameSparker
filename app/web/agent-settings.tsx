import { useCallback, useEffect, useState } from 'react';
import { builtinEfforts } from '../shared/contracts.ts';
import type { AgentConnection, AgentConnectionInput, AgentConnections, BuiltinRunner, Capabilities, CodexBinding, Runner } from '../shared/contracts.ts';
import { api, describeError, json } from './api.ts';
import { AgentProviderLogo } from './agent-provider-logo.tsx';
import { Icon } from './workspace-chrome.tsx';

const labels: Record<Runner, string> = { pi: '内置 Agent', 'pi-local': '主机本地模型', codex: 'Codex' };
const mediaTabs = { vision: '图片识别与标签', image: '图像生成与编辑', semantic: '语义搜索' } as const;
type MediaTab = keyof typeof mediaTabs;
export const effortNames: Record<string, string> = {
  off: '关闭', none: '关闭', minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高', ultra: '超高',
};

interface HostProviders { connections: AgentConnections; enabled: Partial<Record<Runner, boolean>> }

export type ModelSection = 'providers' | 'services';

export function HostModelSettings({ hostId, section, onChanged }: {
  hostId: string; section: ModelSection; onChanged(): void;
}) {
  const [connections, setConnections] = useState<AgentConnections>();
  const [services, setServices] = useState<MediaSettings & { semantic: { model: string } | null }>();
  const [enabled, setEnabled] = useState<HostProviders['enabled']>({});
  const [saving, setSaving] = useState(false);
  const [probeFailed, setProbeFailed] = useState(false);
  const [capabilities, setCapabilities] = useState<Capabilities>();
  const [expanded, setExpanded] = useState<Runner | MediaTab>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const prefix = '/hosts/' + encodeURIComponent(hostId);
  const endpoint = prefix + '/agent-settings';
  const changed = useCallback(() => { setRevision(value => value + 1); onChanged(); }, [onChanged]);
  useEffect(() => {
    const request = new AbortController();
    setError('');
    setProbeFailed(false);
    if (section === 'services') {
      void api<MediaSettings & { semantic: { model: string } | null }>(endpoint + '/services', { signal: request.signal })
        .then(value => { if (!request.signal.aborted) setServices(value); })
        .catch(cause => { if (!request.signal.aborted) setError(describeError(cause)); });
      return () => request.abort();
    }
    void api<HostProviders>(endpoint + '/providers', { signal: request.signal }).then(value => {
      if (!request.signal.aborted) { setConnections(value.connections); setEnabled(value.enabled); }
    }).catch(cause => { if (!request.signal.aborted) setError(describeError(cause)); });
    void api<Capabilities>(prefix + '/capabilities', { signal: request.signal }).then(value => {
      if (!request.signal.aborted) setCapabilities(value);
    }).catch(() => { if (!request.signal.aborted) setProbeFailed(true); });
    return () => request.abort();
  }, [endpoint, prefix, revision, section]);
  async function toggle(runner: Runner) {
    setSaving(true);
    try {
      const next = await api<HostProviders>(endpoint + '/providers', json('PUT', { runner, enabled: !enabled[runner] }));
      setEnabled(next.enabled); changed();
    } catch (cause) { setError(describeError(cause)); }
    finally { setSaving(false); }
  }
  const providers = (['pi', 'pi-local', 'codex'] as const).filter(key => key in enabled);
  const rows = section === 'providers' ? providers : Object.keys(mediaTabs) as MediaTab[];
  if (error) return <div role="alert" className="host-model-error"><p>{error}</p>
    <button onClick={() => setRevision(value => value + 1)}>重新连接</button></div>;
  if (section === 'providers' ? !connections : !services) return <small role="status">正在读取主机配置…</small>;
  return <div className="host-model-list">{rows.map(key => {
    const provider = key === 'pi' || key === 'pi-local' || key === 'codex';
    const state = provider ? capabilities?.[key] : undefined;
    const serviceSummary = key === 'vision' ? services?.vision.model : key === 'semantic' ? services?.semantic?.model
      : key === 'image' ? [services?.image.url && '主机图像服务', services?.image.codex && 'Codex Image'].filter(Boolean).join(' · ') : undefined;
    const detail = !provider ? serviceSummary || '未配置' : key === 'codex' && state?.models?.length ? state.models.length + ' 个模型'
      : state?.model ?? (provider && key !== 'codex' ? connections?.[key]?.model : '');
    const open = expanded === key;
    return <section className="host-model-row" key={key}>
      <div className="host-model-heading"><button type="button" className="host-model-summary" aria-expanded={open} onClick={() => setExpanded(open ? undefined : key)}>
        {provider ? <AgentProviderLogo runner={key} /> : <Icon name={key === 'semantic' ? 'semantic' : 'image'} />}
        <strong>{provider ? labels[key] : mediaTabs[key]}</strong>
        {provider && <small className="host-model-status" title={state?.detail}><i data-state={Boolean(enabled[key] && state?.available)} />
          {!enabled[key] ? '已停用' : state ? state.available ? '可用' : '未就绪' : probeFailed ? '未检测' : '检测中'}</small>}
        {detail && <small className="host-model-detail">{detail}</small>}
        <Icon name="down" className="host-model-chevron" />
      </button>
      {provider && <button type="button" className="host-provider-switch" role="switch" aria-label={labels[key]}
        aria-checked={enabled[key] ?? false} disabled={saving} onClick={() => void toggle(key)}><span /></button>}</div>
      {open && <div className="host-model-editor">
        {key === 'semantic' ? <SemanticConnection endpoint={endpoint} onChanged={changed} />
          : key === 'vision' || key === 'image' ? <MediaConnection endpoint={endpoint} kind={key} onChanged={changed} />
          : key === 'codex' ? <CodexLogin endpoint={endpoint} onChanged={changed} /> : connections?.[key] &&
          <ConnectionEditor runner={key} connection={connections[key]} endpoint={endpoint} onSaved={next => {
            setConnections(next); changed();
          }} />}
      </div>}
    </section>;
  })}</div>;
}

interface MediaSettings {
  vision: { url: string; model: string; hasKey: boolean };
  image: { url: string; codex: boolean };
}

function MediaConnection({ endpoint, kind, onChanged }: { endpoint: string; kind: 'vision' | 'image'; onChanged(): void }) {
  const path = endpoint + '/media-models';
  const [view, setView] = useState<MediaSettings>();
  const [url, setUrl] = useState('');
  const [model, setModel] = useState('');
  const [key, setKey] = useState('');
  const [codex, setCodex] = useState(false);
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  function fill(next: MediaSettings) {
    setView(next); setUrl(next[kind].url); setModel(next.vision.model); setCodex(next.image.codex); setKey('');
  }
  useEffect(() => {
    const request = new AbortController();
    void api<MediaSettings>(path, { signal: request.signal }).then(fill)
      .catch(cause => { if (!request.signal.aborted) setError(describeError(cause)); })
      .finally(() => { if (!request.signal.aborted) setBusy(false); });
    return () => request.abort();
  }, [kind, path]);
  async function save(reset = false) {
    setBusy(true); setError(''); setNotice('');
    try {
      const data = kind === 'vision' ? { url, model, key: key.trim() || undefined } : { url, codex };
      fill(await api<MediaSettings>(path + '/' + kind, reset ? { method: 'DELETE' } : json('PUT', data)));
      onChanged();
      setNotice(reset ? '已恢复主机默认。' : '模型设置已保存。');
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }
  return <form className="connection-form" onSubmit={event => { event.preventDefault(); void save(); }}>

    <label className="field">{kind === 'vision' ? '视觉 API 地址' : '主机图像服务'}<input type="url" value={url} disabled={busy} required={kind === 'vision'}
      placeholder={kind === 'vision' ? 'http://127.0.0.1:8000/v1' : 'http://127.0.0.1:7871'} onChange={event => setUrl(event.target.value)} /></label>
    {kind === 'vision' ? <>
      <label className="field">模型 ID<input required value={model} disabled={busy} onChange={event => setModel(event.target.value)} /></label>
      <label className="field">API Key<input type="password" autoComplete="new-password" value={key} disabled={busy}
        placeholder={view?.vision.hasKey && url === view.vision.url ? '已保存，留空继续使用' : '按服务要求填写'} onChange={event => setKey(event.target.value)} /></label>
    </> : <label className="agent-setting-check"><input type="checkbox" checked={codex} disabled={busy}
      onChange={event => setCodex(event.target.checked)} />允许使用 Codex Image</label>}
    <div className="row">
      <button className="primary" disabled={busy}>保存</button>
      <button type="button" disabled={busy} onClick={() => void save(true)}>恢复主机默认</button>
    </div>
    {notice && <p className="success" role="status">{notice}</p>}{error && <p className="error" role="alert">{error}</p>}
  </form>;
}

function SemanticConnection({ endpoint, onChanged }: { endpoint: string; onChanged(): void }) {
  const path = endpoint + '/semantic';
  const empty = { url: '', model: 'gamesparker-qwen3-vl-embedding', audioUrl: '' };
  type Connection = Omit<typeof empty, 'audioUrl'> & { audioUrl?: string };
  const [values, setValues] = useState(empty);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const [saved, setSaved] = useState<Connection | null>(null);
  useEffect(() => {
    const request = new AbortController();
    void api<Connection | null>(path, { signal: request.signal }).then(connection => {
      setSaved(connection); setValues({ ...empty, ...connection });
    }).catch(cause => { if (!request.signal.aborted) setError(describeError(cause)); })
      .finally(() => { if (!request.signal.aborted) setBusy(false); });
    return () => request.abort();
  }, [path]);

  async function action(kind: 'save' | 'reset' | 'test') {
    setBusy(true); setError(''); setNotice('');
    try {
      if (kind === 'test') {
        const result = await api<{ dimensions: number; model: string; audioDimensions: number }>(path + '/test', json('POST', {}));
        setNotice(`连接成功，Qwen ${result.dimensions} 维${result.audioDimensions ? `，CLAP ${result.audioDimensions} 维` : ''}。`);
      } else {
        const connection = await api<Connection | null>(path, kind === 'reset' ? { method: 'DELETE' }
          : json('PUT', { ...values, audioUrl: values.audioUrl.trim() || undefined }));
        setValues({ ...empty, ...connection }); setSaved(connection); onChanged();
        setNotice(kind === 'reset' ? '已恢复主机默认。' : '已保存语义搜索模型。');
      }
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }

  return <form className="connection-form" onSubmit={event => { event.preventDefault(); void action('save'); }}>

    <label className="field">主机 API 地址<input type="url" required placeholder="http://127.0.0.1:8782/v1" value={values.url}
      disabled={busy} onChange={event => setValues({ ...values, url: event.target.value })} /></label>
    <label className="field">模型 ID<input required value={values.model} disabled={busy} onChange={event => setValues({ ...values, model: event.target.value })} /></label>
    <label className="field">CLAP 音频服务<input type="url" placeholder="http://127.0.0.1:8783" value={values.audioUrl}
      disabled={busy} onChange={event => setValues({ ...values, audioUrl: event.target.value })} /></label>
    <div className="row">
      <button className="primary" disabled={busy}>保存</button>
      <button type="button" disabled={busy || saved?.url !== values.url || saved?.model !== values.model || (saved?.audioUrl ?? '') !== values.audioUrl}
        onClick={() => void action('test')}>测试连接</button>
      <button type="button" disabled={busy} onClick={() => void action('reset')}>恢复主机默认</button>
    </div>
    {notice && <p role="status" className="success">{notice}</p>}{error && <p role="alert" className="error">{error}</p>}
  </form>;
}

function ConnectionEditor({ runner, connection, endpoint, onSaved }: {
  runner: BuiltinRunner; connection: AgentConnection; endpoint: string; onSaved(value: AgentConnections): void;
}) {
  const [draft, setDraft] = useState<AgentConnectionInput>(connection);
  const [models, setModels] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const path = `${endpoint}/${runner}`;
  const sameUrl = draft.url.trim().replace(/\/+$/, '') === connection.url.replace(/\/+$/, '');
  const retainedKey = connection.hasKey && sameUrl;

  async function action(work: () => Promise<void>) {
    setBusy(true); setError(''); setNotice('');
    try { await work(); }
    catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }
  function update(next: Partial<AgentConnectionInput>) { setDraft(current => ({ ...current, ...next })); setNotice(''); }
  function probe() {
    return action(async () => {
      const choices = await api<string[]>(path + '/models', json('POST', { url: draft.url, key: draft.key }));
      setModels(choices);
      if (!draft.model && choices.length) update({ model: choices[0] });
      setNotice(choices.length ? `已获取 ${choices.length} 个模型。` : '服务返回了空模型列表。');
    });
  }
  async function persist(reset = false) {
    await action(async () => {
      const next = await api<AgentConnections>(path, reset ? { method: 'DELETE' } : json('PUT', draft));
      setDraft(next[runner]!);
      if (reset) setModels(undefined);
      setNotice(reset ? '已恢复主机默认设置。' : '已保存。下一条消息将使用此接入配置。');
      onSaved(next);
    });
  }

  return <form className="connection-form" onSubmit={event => { event.preventDefault(); void persist(); }}>

    <label className="field">API 地址<input type="url" required maxLength={1000} value={draft.url} disabled={busy}
      placeholder={runner === 'pi-local' ? 'http://127.0.0.1:8000/v1' : 'https://api.example.com/v1'}
      onChange={event => { update({ url: event.target.value }); setModels(undefined); }} /></label>
    <label className="field">API Key<input type="password" autoComplete="new-password" maxLength={4096} value={draft.key ?? ''} disabled={busy}
      placeholder={retainedKey && draft.key !== null ? '已保存，留空继续使用' : '按服务要求填写'}
      onChange={event => { update({ key: event.target.value || undefined }); setModels(undefined); }} /></label>
    {retainedKey && <label className="agent-setting-check"><input type="checkbox" checked={draft.key === null} disabled={busy}
      onChange={event => { update({ key: event.target.checked ? null : undefined }); setModels(undefined); }} />移除已保存的 API Key</label>}
    <div className="model-setting-row">
      <label className="field">模型{models?.length ? <select aria-label="模型" value={draft.model} required disabled={busy} onChange={event => update({ model: event.target.value })}>
        {!models.includes(draft.model) && <option value={draft.model}>{draft.model || '选择模型'}</option>}
        {models.map(model => <option key={model} value={model}>{model}</option>)}
      </select> : <input required maxLength={240} value={draft.model} disabled={busy} placeholder="模型 ID"
        onChange={event => update({ model: event.target.value })} />}</label>
      <button type="button" disabled={busy || !draft.url.trim()} onClick={() => void probe()}>获取模型列表</button>
    </div>
    <div className="agent-setting-columns">
      <label className="field">推理协议<select aria-label="推理协议" value={draft.protocol} disabled={busy} onChange={event => update({ protocol: event.target.value as AgentConnectionInput['protocol'] })}>
        <option value="default">服务端默认</option><option value="openai">OpenAI 兼容</option><option value="vllm">Qwen / vLLM</option>
      </select></label>
      <label className="field">推理强度<select aria-label="推理强度" value={draft.protocol === 'default' ? '' : draft.effort} disabled={busy || draft.protocol === 'default'}
        onChange={event => update({ effort: event.target.value as AgentConnectionInput['effort'] })}>
        <option value="" disabled>服务端默认</option>
        {builtinEfforts.map(effort => <option key={effort} value={effort}>{effortNames[effort]}</option>)}
      </select></label>
      <label className="field">上下文长度<input type="number" required min={4096} max={262144} step={1} value={Number.isNaN(draft.context) ? '' : draft.context}
        disabled={busy} onChange={event => update({ context: event.target.valueAsNumber })} /></label>
    </div>
    {error && <p role="alert" className="error">{error}</p>}
    {notice && <p role="status" className="success">{notice}</p>}
    <footer className="row agent-settings-actions"><button className="primary" disabled={busy} type="submit">保存接入设置</button>
      {connection.custom && <button type="button" disabled={busy} onClick={() => void persist(true)}>恢复主机默认</button>}</footer>
  </form>;
}

function CodexLogin({ endpoint, onChanged }: { endpoint: string; onChanged(): void }) {
  const path = endpoint + '/codex-login';
  const [binding, setBinding] = useState<CodexBinding>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = Boolean(binding?.device);
  useEffect(() => {
    const request = new AbortController();
    async function refresh() {
      try {
        const next = await api<CodexBinding>(path, { signal: request.signal });
        if (request.signal.aborted) return;
        setBinding(next); setError('');
        if (pending && next.available && !next.device) onChanged();
      } catch (cause) { if (!request.signal.aborted) setError(describeError(cause)); }
    }
    void refresh();
    const interval = pending ? setInterval(() => void refresh(), 2000) : undefined;
    return () => { request.abort(); clearInterval(interval); };
  }, [pending, onChanged, path]);

  async function act(method: 'POST' | 'DELETE' | 'GET') {
    setBusy(true); setError('');
    try { setBinding(await api<CodexBinding>(path, method === 'POST' ? json('POST', {}) : { method })); if (method !== 'POST') onChanged(); }
    catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }
  const account = binding?.account;
  return <section className="connection-form">
    <h3>Codex 账号绑定</h3>
    <p role="status" className={account ? 'success' : 'muted'}>{account ? `已绑定${account.email ? ' · ' + account.email : account.type === 'apiKey' ? ' · API Key' : ''}`
      : binding ? '尚未绑定 Codex' : '正在检查 Codex 连接…'}</p>
    {binding?.device && <div className="agent-device">
      <p>在 OpenAI 验证页登录并输入设备代码。</p>
      <div className="row"><code>{binding.device.userCode}</code><a className="button" href={binding.device.verificationUrl} target="_blank"
        rel="noreferrer">打开验证页 <span aria-hidden="true">↗</span></a></div>
    </div>}
    {(error || binding?.error) && <p role="alert" className="error">{error || binding?.error}</p>}
    <footer className="row agent-settings-actions">
      {pending ? <button type="button" disabled={busy} onClick={() => void act('DELETE')}>取消绑定</button> :
        <button type="button" className="primary" disabled={busy || !binding?.available} onClick={() => void act('POST')}>{account ? '重新绑定' : '绑定 Codex'}</button>}
      <button type="button" disabled={busy || pending} onClick={() => void act('GET')}>重新检测</button>
    </footer>
  </section>;
}
