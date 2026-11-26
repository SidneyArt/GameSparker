import { uiText } from './language.ts';
import { useCallback, useEffect, useId, useState } from 'react';
import { acpRunners, isAcpRunner, runnerNames } from '../shared/contracts.ts';
import type { AcpCapability, AcpRunner, Capabilities, CodexBinding, Runner } from '../shared/contracts.ts';
import { api, describeError, json } from './api.ts';
import type { BuiltinCatalog } from '../shared/builtin-models.ts';
import { BuiltinModelCatalog, saveBuiltinCatalog } from './builtin-model-catalog.tsx';
import { AgentProviderLogo } from './agent-provider-logo.tsx';
import { Icon } from './workspace-chrome.tsx';
import { groupUses, mediaGroups, availableProviders } from '../shared/media-services.ts';
import type { MediaCatalog } from '../shared/media-services.ts';
import { GenerationSettings } from './generation-settings.tsx';
import { ModelIdField } from './model-id-field.tsx';

export const providerRows = ['pi', 'codex', ...acpRunners] as const;
export type ProviderRow = typeof providerRows[number];
const mediaTabs = { vision: '资源打标', ...mediaGroups, semantic: '语义搜索' } as const;
type MediaTab = keyof typeof mediaTabs;
export interface HostProviders { enabled: Partial<Record<Runner, boolean>> }

export type ModelSection = 'providers' | 'services' | 'generation';
const mediaRows = {
  services: ['vision', 'semantic'],
  generation: ['image', 'video', 'model3d', 'audio'],
} as const satisfies Record<Exclude<ModelSection, 'providers'>, readonly MediaTab[]>;

export function HostModelSettings({ hostId, section, onChanged }: {
  hostId: string; section: ModelSection; onChanged?(): void;
}) {
  const [catalog, setCatalog] = useState<BuiltinCatalog>();
  const [services, setServices] = useState<MediaSettings & { semantic: { model: string } | null }>();
  const [enabled, setEnabled] = useState<HostProviders['enabled']>({});
  const [saving, setSaving] = useState(false);
  const [probeFailed, setProbeFailed] = useState(false);
  const [capabilities, setCapabilities] = useState<Capabilities>();
  const [checked, setChecked] = useState<Partial<Record<AcpRunner, AcpCapability>>>({});
  const [expanded, setExpanded] = useState<ProviderRow | MediaTab>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const disclosure = useId();
  const prefix = '/hosts/' + encodeURIComponent(hostId);
  const endpoint = prefix + '/agent-settings';
  const changed = useCallback(() => { setRevision(value => value + 1); onChanged?.(); }, [onChanged]);
  useEffect(() => {
    const request = new AbortController();
    setError('');
    setProbeFailed(false);
    if (section !== 'providers') {
      void api<MediaSettings & { semantic: { model: string } | null }>(endpoint + '/services', { signal: request.signal })
        .then(value => { if (!request.signal.aborted) setServices(value); })
        .catch(cause => { if (!request.signal.aborted) setError(describeError(cause)); });
      return () => request.abort();
    }
    void Promise.all([api<HostProviders>(endpoint + '/providers', { signal: request.signal }),
      api<BuiltinCatalog>(endpoint + '/builtin', { signal: request.signal })]).then(([providers, builtin]) => {
      if (!request.signal.aborted) { setCatalog(builtin); setEnabled(providers.enabled); }
    }).catch(cause => { if (!request.signal.aborted) setError(describeError(cause)); });
    void api<Capabilities>(prefix + '/capabilities', { signal: request.signal }).then(value => {
      if (!request.signal.aborted) setCapabilities(value);
    }).catch(() => { if (!request.signal.aborted) setProbeFailed(true); });
    return () => request.abort();
  }, [endpoint, prefix, revision, section]);
  async function toggle(runner: ProviderRow) {
    if (!catalog) return;
    setSaving(true);
    try {
      if (runner === 'pi') {
        setCatalog(await saveBuiltinCatalog(endpoint, catalog, catalog.providers, !catalog.enabled));
      } else {
        const next = await api<HostProviders>(endpoint + '/providers', json('PUT', { runner, enabled: !enabled[runner] }));
        setEnabled(next.enabled);
      }
      changed();
    } catch (cause) { setError(describeError(cause)); }
    finally { setSaving(false); }
  }
  const providers = providerRows.filter(key => key === 'pi' || key in enabled);
  const isProvider = (key: ProviderRow | MediaTab): key is ProviderRow => (providerRows as readonly string[]).includes(key);
  const rows = section === 'providers' ? providers : mediaRows[section];
  if (error) return <div role="alert" className="host-model-error"><p>{uiText(error)}</p>
    <button onClick={() => setRevision(value => value + 1)}>{uiText("重新连接")}</button></div>;
  if (section === 'providers' ? !catalog : !services) return <small role="status">{uiText("正在读取主机配置…")}</small>;
  return <div className="host-model-list">{rows.map(key => {
    const provider = isProvider(key);
    const external = provider && isAcpRunner(key) ? key : undefined;
    const generator = key === 'image' || key === 'video' || key === 'model3d' || key === 'audio';
    const active = provider && (key === 'pi' ? catalog?.enabled : enabled[key]);
    const detected = external ? checked[external] : undefined;
    const state = external ? detected ?? capabilities?.acp?.[external]
      : key === 'pi' || key === 'codex' ? capabilities?.[key] : undefined;
    const generationSummary = generator && services?.generation ? groupUses[key].map(use => {
        const id = services.generation!.defaults[use] ?? availableProviders(services.generation!, use)[0];
        return id && services.generation!.providers[id]?.models[use];
      }).filter(Boolean).join(' · ') : undefined;
    const serviceSummary = key === 'vision' ? services?.vision.model : key === 'semantic' ? services?.semantic?.model
      : key === 'image' ? [services?.image.codex && 'Codex Image', generationSummary].filter(Boolean).join(' · ')
      : generationSummary;
    const count = key === 'pi' ? catalog?.providers.reduce((total, item) => total + (item.enabled ? item.models.length : 0), 0) : state?.models?.length;
    const detail = provider ? count ? uiText('{0} 个模型', count) : state?.model : serviceSummary || uiText('未配置');
    const status = !active ? '已停用' : state && !state.disabledByHost ? state.available ? '可用' : '未就绪' : probeFailed ? '未检测' : '检测中';
    const indicator = status === '可用' ? 'ready' : status === '未就绪' ? 'unavailable' : status === '检测中' ? 'checking' : undefined;
    const open = expanded === key;
    return <section className="host-model-row" key={key}>
      <div className="host-model-heading"><button type="button" className="host-model-summary" aria-expanded={open}
        aria-controls={open ? disclosure + key : undefined} onClick={() => setExpanded(open ? undefined : key)}>
        <Icon name="down" className="host-model-chevron" />
        <span className="host-model-mark">{provider ? <AgentProviderLogo runner={key} />
          : <Icon name={key === 'semantic' ? 'semantic' : key === 'video' ? 'play' : key === 'model3d' ? 'box' : key === 'audio' ? 'music' : 'image'} />}</span>
        <strong className="host-model-label">{provider ? runnerNames[key] : uiText(mediaTabs[key])}</strong>
        <small className="host-model-status" title={state?.detail ? uiText(state.detail) : detail}>
          {provider && <span className="host-model-state"><i data-state={indicator} aria-hidden="true" />{uiText(status)}</span>}
          {provider && detail && <span aria-hidden="true">·</span>}
          {key === 'image' && services?.image.codex && <AgentProviderLogo runner="codex" />}
          {detail && <span className="truncate">{detail}</span>}
        </small>
      </button>
      {provider && <button type="button" className="host-provider-switch" role="switch" aria-label={runnerNames[key]}
        aria-checked={active ?? false} disabled={saving} onClick={() => void toggle(key)}><span /></button>}</div>
      {open && <div className="host-model-editor" id={disclosure + key}>
        {provider ? <AgentProviderConfiguration runner={key} hostId={hostId} catalog={catalog} state={state} onChanged={changed}
          onCatalogSaved={next => { setCatalog(next); changed(); }}
          onChecked={result => {
            if (external) setChecked(previous => ({ ...previous, [external]: result }));
            changed();
          }} /> : key === 'semantic' ? <SemanticConnection endpoint={endpoint} onChanged={changed} />
          : key === 'vision' ? <VisionConnection endpoint={endpoint} onChanged={changed} />
          : generator && services ? <GenerationSettings group={key} hostId={hostId} endpoint={endpoint} catalog={services.generation}
            image={key === 'image' ? { value: services.image, onSaved: next => {
              setServices(value => value && { ...value, image: next }); onChanged?.();
            } } : undefined}
            onSaved={next => setServices(value => value && { ...value, generation: next })} />
          : null}
      </div>}
    </section>;
  })}</div>;
}

export function AgentProviderConfiguration({ runner, hostId, catalog, state, onCatalogSaved, onChanged, onChecked }: {
  runner: ProviderRow; hostId: string; catalog?: BuiltinCatalog; state?: AcpCapability;
  onCatalogSaved(next: BuiltinCatalog): void; onChanged(): void; onChecked(result?: AcpCapability): void;
}) {
  const endpoint = '/hosts/' + encodeURIComponent(hostId) + '/agent-settings';
  if (isAcpRunner(runner)) return <AcpConnection runner={runner} endpoint={endpoint} state={state} onChecked={onChecked} />;
  if (runner === 'codex') return <CodexLogin endpoint={endpoint} onChanged={onChanged} />;
  return catalog && <BuiltinModelCatalog catalog={catalog} endpoint={endpoint} onSaved={onCatalogSaved} />;
}

const acpHelp = {
  claude: { command: 'claude auth login', text: '在执行主机安装 Claude Code 的 ACP 适配器，并使用该主机上的 Claude 账号或模型凭据。' },
  opencode: { command: 'opencode auth login', text: '使用执行主机上 OpenCode 已配置的账号和模型。' },
  'deepseek-harness': { command: 'dsh --profile acp', text: '使用执行主机上 DeepSeek Harness 的 ACP 配置和模型。' },
  antigravity: { command: 'agy acp --login', text: '在执行主机安装支持 ACP 的 Antigravity CLI。登录后点击检测连接。' },
  codebuddy: { command: 'codebuddy', text: '在执行主机运行 CodeBuddy Code 并登录。检测连接后，模型列表会从 CLI 读取。' },
} as const;

const acpInstallUrls = {
  antigravity: 'https://antigravity.google/docs/cli-getting-started',
  codebuddy: 'https://www.codebuddy.cn/docs/cli/installation',
} as const;
type InstallableAgent = keyof typeof acpInstallUrls;
export const installableAgents = Object.keys(acpInstallUrls) as InstallableAgent[];

export function AcpInstallLink({ runner }: { runner: InstallableAgent }) {
  return <a className="acp-install-link" href={acpInstallUrls[runner]}
    target="_blank" rel="noopener noreferrer">{uiText('安装 {0}', runnerNames[runner])}<Icon name="openExternal" /></a>;
}

function AcpConnection({ runner, endpoint, state, onChecked }: {
  runner: AcpRunner; endpoint: string; state?: AcpCapability; onChecked(result?: AcpCapability): void;
}) {
  const [busy, setBusy] = useState<'check' | 'save'>();
  const [result, setResult] = useState<AcpCapability>();
  const [hasKey, setHasKey] = useState<boolean>();
  const [key, setKey] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const harness = runner === 'deepseek-harness';
  const checksModel = harness || runner === 'antigravity' || runner === 'codebuddy';
  const installable = installableAgents.find(id => id === runner);
  const inheritsDesktop = harness && endpoint === '/hosts/local/agent-settings';
  const canSetKey = harness && !inheritsDesktop;
  const credentialPath = endpoint + '/acp/deepseek-harness';
  const displayed = result ?? (state?.disabledByHost ? undefined : state);
  useEffect(() => {
    if (!canSetKey) return;
    const request = new AbortController();
    void api<{ hasKey: boolean }>(credentialPath, { signal: request.signal })
      .then(value => { if (!request.signal.aborted) setHasKey(value.hasKey); })
      .catch(cause => { if (!request.signal.aborted) setError(describeError(cause)); });
    return () => request.abort();
  }, [credentialPath, canSetKey]);
  async function changeKey(remove = false) {
    setBusy('save'); setError(''); setNotice('');
    try {
      const next = await api<{ hasKey: boolean }>(credentialPath, remove ? { method: 'DELETE' } : json('PUT', { key: key.trim() }));
      setHasKey(next.hasKey); setKey(''); setResult(undefined); onChecked();
      setNotice(remove ? '已移除保存的密钥。' : '密钥已保存。');
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(undefined); }
  }
  async function check() {
    setBusy('check'); setResult(undefined); setError(''); setNotice('');
    try {
      const next = await api<AcpCapability>(endpoint + '/acp/check', json('POST', { runner }));
      setResult(next); onChecked(next);
    } catch (cause) {
      const failed = { available: false, detail: describeError(cause) };
      setResult(failed); onChecked(failed);
    }
    finally { setBusy(undefined); }
  }
  return <div className="settings-acp">
    <p>{uiText(inheritsDesktop ? "使用 Windows 上 DeepSeek Harness 已登录的账号和模型设置。" : acpHelp[runner].text)}</p>
    {canSetKey && <form className="connection-form" onSubmit={event => { event.preventDefault(); void changeKey(); }}>
      <label className="field">DeepSeek API Key<input type="password" autoComplete="new-password" required maxLength={4096}
        placeholder={hasKey ? uiText("已保存密钥") : uiText("输入 DeepSeek API Key")} value={key} disabled={Boolean(busy)}
        onChange={event => setKey(event.target.value)} /></label>
      <div className="row">
        <button type="submit" disabled={Boolean(busy) || !key.trim()}>{busy === 'save' ? uiText("正在保存…") : uiText("保存密钥")}</button>
        {hasKey && <button type="button" disabled={Boolean(busy)} onClick={() => void changeKey(true)}>{uiText("移除密钥")}</button>}
      </div>
    </form>}
    <div className="settings-acp-actions">
      {!inheritsDesktop && <code>{acpHelp[runner].command}</code>}
      <button type="button" disabled={Boolean(busy)} onClick={() => void check()}><Icon name="refresh" />{busy === 'check' ? uiText("正在检测…") : uiText("检测连接")}</button>
    </div>
    {installable && !displayed?.available && <AcpInstallLink runner={installable} />}
    {error && <p className="error" role="alert">{uiText(error)}</p>}
    {(busy === 'check' || notice || displayed?.detail) && <p role="status" className={'settings-acp-output ' +
      (!busy && !notice && displayed?.available === false ? 'error' : !busy && (notice || result?.available) ? 'success' : '')}>
      {busy === 'check' ? (checksModel ? uiText("正在验证模型回复…") : uiText("正在读取 CLI 和模型列表…")) : uiText(notice || displayed?.detail || '')}
    </p>}
  </div>;
}

interface MediaSettings {
  generation?: MediaCatalog;
  vision: { url: string; model: string; hasKey: boolean };
  image: { url: string; codex: boolean };
}

function VisionConnection({ endpoint, onChanged }: { endpoint: string; onChanged(): void }) {
  const path = endpoint + '/media-models';
  const [view, setView] = useState<MediaSettings>();
  const [url, setUrl] = useState('');
  const [model, setModel] = useState('');
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  function fill(next: MediaSettings) {
    setView(next); setUrl(next.vision.url); setModel(next.vision.model); setKey('');
  }
  useEffect(() => {
    const request = new AbortController();
    void api<MediaSettings>(path, { signal: request.signal }).then(fill)
      .catch(cause => { if (!request.signal.aborted) setError(describeError(cause)); })
      .finally(() => { if (!request.signal.aborted) setBusy(false); });
    return () => request.abort();
  }, [path]);
  async function save(reset = false) {
    setBusy(true); setError(''); setNotice('');
    try {
      const data = { url, model, key: key.trim() || undefined };
      fill(await api<MediaSettings>(path + '/vision', reset ? { method: 'DELETE' } : json('PUT', data)));
      onChanged();
      setNotice(reset ? '已恢复主机默认。' : '模型设置已保存。');
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }
  return <form className="connection-form media-connection" onSubmit={event => { event.preventDefault(); void save(); }}>

    <label className="field">{uiText("视觉 API 地址")}<input type="url" value={url} disabled={busy} required
      placeholder="https://api.example.com/v1" onChange={event => setUrl(event.target.value)} /></label>
    <ModelIdField path={path + '/vision/models'} connection={{ url: url.trim(), key: key.trim() || undefined }}
      value={model} onChange={setModel} disabled={busy} required />
    <label className="field">API Key<input type="password" autoComplete="new-password" value={key} disabled={busy}
      placeholder={view?.vision.hasKey && url === view.vision.url ? uiText("已保存，留空继续使用") : uiText("按服务要求填写")} onChange={event => setKey(event.target.value)} /></label>
    <div className="media-settings-actions">
      <button type="button" disabled={busy} onClick={() => void save(true)}>{uiText("恢复主机默认")}</button>
      <button type="submit" className="primary" disabled={busy}>{uiText("保存")}</button>
    </div>
    {notice && <p className="success" role="status">{uiText(notice)}</p>}{error && <p className="error" role="alert">{uiText(error)}</p>}
  </form>;
}

function SemanticConnection({ endpoint, onChanged }: { endpoint: string; onChanged(): void }) {
  const path = endpoint + '/semantic';
  const empty = { url: '', model: '', audioUrl: '' };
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
        setNotice(result.audioDimensions ? uiText('连接成功，文字和图像向量 {0} 维，音频向量 {1} 维。', result.dimensions, result.audioDimensions)
          : uiText('连接成功，向量 {0} 维。', result.dimensions));
      } else {
        const connection = await api<Connection | null>(path, kind === 'reset' ? { method: 'DELETE' }
          : json('PUT', { ...values, audioUrl: values.audioUrl.trim() || undefined }));
        setValues({ ...empty, ...connection }); setSaved(connection); onChanged();
        setNotice(kind === 'reset' ? '已恢复主机默认。' : '已保存语义搜索模型。');
      }
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }

  return <form className="connection-form media-connection" onSubmit={event => { event.preventDefault(); void action('save'); }}>

    <label className="field">{uiText("主机 API 地址")}<input type="url" required placeholder="http://embedding.example.com:8782/v1" value={values.url}
      disabled={busy} onChange={event => setValues({ ...values, url: event.target.value })} /></label>
    <ModelIdField path={path + '/models'} connection={{ url: values.url.trim() }} value={values.model} disabled={busy}
      onChange={model => setValues(current => ({ ...current, model }))} required />
    <label className="field">{uiText("音频向量服务")}<input type="url" placeholder="http://audio-embedding.example.com:8783" value={values.audioUrl}
      disabled={busy} onChange={event => setValues({ ...values, audioUrl: event.target.value })} /></label>
    <div className="media-settings-actions">
      <button type="button" disabled={busy} onClick={() => void action('reset')}>{uiText("恢复主机默认")}</button>
      <button type="button" disabled={busy || saved?.url !== values.url || saved?.model !== values.model || (saved?.audioUrl ?? '') !== values.audioUrl}
        onClick={() => void action('test')}>{uiText("测试连接")}</button>
      <button type="submit" className="primary" disabled={busy}>{uiText("保存")}</button>
    </div>
    {notice && <p role="status" className="success">{uiText(notice)}</p>}{error && <p role="alert" className="error">{uiText(error)}</p>}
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
    <h3>{uiText("Codex 账号绑定")}</h3>
    <p role="status" className={account ? 'success' : 'muted'}>{account ? uiText("已绑定{0}", account.email ? ' · ' + account.email : account.type === 'apiKey' ? ' · API Key' : '')
      : binding ? uiText("尚未绑定 Codex") : uiText("正在检查 Codex 连接…")}</p>
    {binding?.device && <div className="agent-device">
      <p>{uiText("在 OpenAI 验证页登录并输入设备代码。")}</p>
      <div className="row"><code>{binding.device.userCode}</code><a className="button" href={binding.device.verificationUrl} target="_blank"
        rel="noreferrer">{uiText("打开验证页") + " "}<span aria-hidden="true">↗</span></a></div>
    </div>}
    {(error || binding?.error) && <p role="alert" className="error">{error || binding?.error}</p>}
    <footer className="row agent-settings-actions">
      {pending ? <button type="button" disabled={busy} onClick={() => void act('DELETE')}>{uiText("取消绑定")}</button> :
        <button type="button" className="primary" disabled={busy || !binding?.available} onClick={() => void act('POST')}>{account ? uiText("重新绑定") : uiText("绑定 Codex")}</button>}
      <button type="button" disabled={busy || pending} onClick={() => void act('GET')}>{uiText("重新检测")}</button>
    </footer>
  </section>;
}
