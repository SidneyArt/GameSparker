import { useEffect, useRef, useState } from 'react';
import { builtinEfforts } from '../shared/contracts.ts';
import type { AgentConnection, AgentConnectionInput, AgentConnections, BuiltinRunner, CodexBinding, Runner } from '../shared/contracts.ts';
import { api, describeError, json } from './api.ts';
import { Icon } from './workspace-chrome.tsx';

const endpoint = '/agent-settings';
const labels: Record<Runner, string> = { pi: '内置 Agent', 'pi-local': 'deployment_host 本机模型', codex: 'Codex' };
export const effortNames: Record<string, string> = {
  off: '关闭', none: '关闭', minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高', ultra: '超高',
};

export function AgentSettingsDialog({ close, onChanged }: { close(): void; onChanged(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [connections, setConnections] = useState<AgentConnections>();
  const [tab, setTab] = useState<Runner>();
  const [error, setError] = useState('');
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    const request = new AbortController();
    void api<AgentConnections>(endpoint, { signal: request.signal }).then(connections => {
      setConnections(connections);
      setTab(connections.pi ? 'pi' : 'pi-local');
    }).catch(cause => { if (!request.signal.aborted) setError(describeError(cause)); });
    return () => request.abort();
  }, []);
  function saved(next: AgentConnections) { setConnections(next); onChanged(); }
  return <dialog className="agent-settings-dialog" ref={dialog} aria-labelledby="agent-settings-title"
    onCancel={event => { event.preventDefault(); close(); }}>
    <header className="agent-settings-title"><h2 id="agent-settings-title">Agent 设置</h2>
      <button type="button" className="plain-icon" aria-label="关闭设置" onClick={close}><Icon name="close" /></button></header>
    {connections && tab ? <div className="agent-settings-content">
      <nav aria-label="Agent 接入方式">{(['pi', 'pi-local', 'codex'] as const).filter(runner => runner === 'codex' || connections[runner])
        .map(runner => <button key={runner} type="button" aria-current={tab === runner ? 'page' : undefined}
          onClick={() => setTab(runner)}>{labels[runner]}</button>)}</nav>
      <div className="agent-settings-panel">
        {tab === 'codex' ? <CodexLogin onChanged={onChanged} /> : connections[tab] &&
          <ConnectionEditor key={tab} runner={tab} connection={connections[tab]} onSaved={saved} />}
      </div>
    </div> : <p className={error ? 'error' : 'muted'} role={error ? 'alert' : 'status'}>{error || '正在读取接入设置…'}</p>}
  </dialog>;
}

function ConnectionEditor({ runner, connection, onSaved }: {
  runner: BuiltinRunner; connection: AgentConnection; onSaved(value: AgentConnections): void;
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
      setNotice(reset ? '已恢复服务器默认设置。' : '已保存。下一条消息将使用此接入配置。');
      onSaved(next);
    });
  }

  return <form className="connection-form" onSubmit={event => { event.preventDefault(); void persist(); }}>
    <h3>{labels[runner]}</h3>
    <label className="field">API 地址<input type="url" required maxLength={1000} value={draft.url} disabled={busy}
      placeholder={runner === 'pi-local' ? 'http://127.0.0.1:8094/v1' : 'https://api.example.com/v1'}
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
      {connection.custom && <button type="button" disabled={busy} onClick={() => void persist(true)}>恢复服务器默认</button>}</footer>
  </form>;
}

function CodexLogin({ onChanged }: { onChanged(): void }) {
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
  }, [pending, onChanged]);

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
