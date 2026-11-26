import { uiText } from './language.ts';
import { useEffect, useState } from 'react';
import { availableProviders, groupUses, isCustomMediaProvider, mediaExtensions, mediaPresets, mediaProviderIds, mediaUses } from '../shared/media-services.ts';
import type { BuiltinMediaProvider, MediaCatalog, MediaGroup, MediaJob, MediaModels, MediaProvider, MediaUse } from '../shared/media-services.ts';
import { api, describeError, json, operationId } from './api.ts';
import { AgentProviderLogo } from './agent-provider-logo.tsx';
import { Icon } from './workspace-chrome.tsx';
import { ModelIdField } from './model-id-field.tsx';
import { desktop } from './desktop.ts';
import bytePlusLogo from './media-provider-logos/byteplus.svg';
import doubaoLogo from './media-provider-logos/doubao.png';
import elevenLabsLogo from './media-provider-logos/elevenlabs.svg';
import hyper3dLogo from './media-provider-logos/hyper3d.webp';
import meshyLogo from './media-provider-logos/meshy.webp';
import miniMaxLogo from './media-provider-logos/minimax.svg';
import openRouterDarkLogo from './media-provider-logos/openrouter-dark.svg';
import openRouterLightLogo from './media-provider-logos/openrouter-light.svg';
import tripoLogo from './media-provider-logos/tripo.svg';
import volcengineLogo from './media-provider-logos/volcengine.svg';
import './generation-settings.css';

const mediaProviderLogos: Record<BuiltinMediaProvider, { src: string; lightSrc?: string }> = {
  openrouter: { src: openRouterDarkLogo, lightSrc: openRouterLightLogo },
  byteplus: { src: bytePlusLogo },
  minimaxCN: { src: miniMaxLogo },
  minimaxGlobal: { src: miniMaxLogo },
  ark: { src: volcengineLogo },
  hyper3d: { src: hyper3dLogo },
  meshy: { src: meshyLogo },
  tripo: { src: tripoLogo },
  doubao: { src: doubaoLogo },
  elevenlabs: { src: elevenLabsLogo },
};

type ImageSettings = { url: string; codex: boolean };

export function GenerationSettings({ group, catalog, hostId, endpoint, image, onSaved }: {
  group: MediaGroup; catalog?: MediaCatalog; hostId: string; endpoint: string;
  image?: { value: ImageSettings; onSaved(next: ImageSettings): void };
  onSaved(next: MediaCatalog): void;
}) {
  const [editing, setEditing] = useState<MediaProvider | 'host-image'>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const uses = groupUses[group];
  const providerName = (id: MediaProvider) => isCustomMediaProvider(id) ? catalog?.providers[id]?.name : uiText(mediaPresets[id].name);
  const ids: MediaProvider[] = mediaProviderIds.filter(id => uses.some(use => Object.hasOwn(mediaPresets[id].models, use)));
  for (const id of Object.keys(catalog?.providers ?? {}) as MediaProvider[]) {
    if (isCustomMediaProvider(id) && uses.some(use => catalog?.providers[id]?.models[use])) ids.push(id);
  }
  const adding = editing && editing !== 'host-image' && isCustomMediaProvider(editing) && !catalog?.providers[editing] ? editing : undefined;
  function saveProvider(next: MediaCatalog) { onSaved(next); setEditing(undefined); }
  async function setDefault(use: MediaUse, value: string) {
    setBusy(true); setError('');
    try { onSaved(await api<MediaCatalog>(endpoint + '/generation/defaults/' + use, json('PUT', { provider: value || null }))); }
    catch (cause) { setError(describeError(cause)); } finally { setBusy(false); }
  }
  return <div className="media-generation-settings">
    {catalog && <section className="media-defaults">{uses.length > 1 && <h4>{uiText("默认模型")}</h4>}{uses.map(use => {
      const options = availableProviders(catalog, use);
      return <label className="media-default" key={use}><span>{uiText(uses.length === 1 ? '默认模型' : mediaUses[use])}</span>
        <select aria-label={uiText('{0}默认模型', uiText(mediaUses[use]))} disabled={busy || !options.length} value={catalog.defaults[use] ?? ''}
          onChange={event => void setDefault(use, event.target.value)}>
          <option value="">{options.length ? uiText("自动 · ") + catalog.providers[options[0]]?.models[use] : uiText("请先连接服务商")}</option>
          {options.map(id => <option value={id} key={id}>{providerName(id)} · {catalog.providers[id]?.models[use]}</option>)}
        </select></label>;
    })}</section>}
    {(catalog || image) && <section className="media-providers">
      <div className="media-providers-header">
        <h4>{uiText("服务商")}</h4>
        {catalog && <button type="button" aria-expanded={Boolean(adding)} onClick={() => setEditing(adding ? undefined : `custom-${operationId()}`)}>
          <Icon name="plus" />{uiText("添加自定义供应商")}
        </button>}
      </div>
      {(image || ids.length > 0) && <div className="media-provider-list">
        {image && <ImageProviders endpoint={endpoint} {...image} open={editing === 'host-image'}
          onToggle={() => setEditing(editing === 'host-image' ? undefined : 'host-image')} />}
        {catalog && ids.map(id => {
          const saved = catalog.providers[id];
          const logo = isCustomMediaProvider(id) ? undefined : mediaProviderLogos[id];
          const name = providerName(id);
          return <div className="media-provider" key={id}>
            <button type="button" className="media-provider-heading" aria-expanded={editing === id}
              onClick={() => setEditing(editing === id ? undefined : id)}><Icon name="down" />
              <span className="media-provider-logo" aria-hidden="true">
                {logo && <img src={logo.src} alt="" className={logo.lightSrc ? 'logo-on-dark' : undefined} />}
                {logo?.lightSrc && <img src={logo.lightSrc} alt="" className="logo-on-light" />}
              </span>
              <strong className="truncate" title={name}>{name}</strong>
              <small>{saved ? saved.enabled ? uiText("已配置") : uiText("已停用") : uiText("未连接")}</small>
            </button>
            {editing === id && <ProviderForm id={id} uses={uses} catalog={catalog} endpoint={endpoint} onSaved={saveProvider} />}
          </div>;
        })}
      </div>}
      {catalog && adding && <ProviderForm key={adding} id={adding} uses={uses} catalog={catalog} endpoint={endpoint} onSaved={saveProvider} />}
    </section>}
    {error && <p role="alert" className="error">{uiText(error)}</p>}
    {catalog ? <GenerationTest group={group} endpoint={endpoint} hostId={hostId} catalog={catalog} />
      : <small>{uiText("请更新该主机的 GameSparker 服务以配置生成模型。")}</small>}
  </div>;
}

function ImageProviders({ endpoint, value, onSaved, open, onToggle }: {
  endpoint: string; value: ImageSettings; onSaved(next: ImageSettings): void; open: boolean; onToggle(): void;
}) {
  const [draftUrl, setDraftUrl] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const url = draftUrl ?? value.url;

  async function save(action: 'codex' | 'url' | 'reset') {
    setBusy(true); setError(''); setNotice('');
    try {
      const { image } = await api<{ image: ImageSettings }>(endpoint + '/media-models/image', action === 'reset' ? { method: 'DELETE' }
        : json('PUT', action === 'codex' ? { url: value.url, codex: !value.codex } : { url, codex: value.codex }));
      onSaved(image);
      if (action !== 'codex') {
        setDraftUrl(undefined);
        setNotice(uiText(action === 'reset' ? '已恢复主机默认。' : '模型设置已保存。'));
      }
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }

  return <>
    <div className="media-provider">
      <div className="media-provider-static">
        <span className="media-provider-logo"><AgentProviderLogo runner="codex" /></span>
        <div className="media-provider-name"><strong>Codex Image</strong><small>{uiText('使用执行主机的 Codex 账号')}</small></div>
        <button type="button" className="host-provider-switch" role="switch" aria-label={uiText('允许使用 Codex Image')}
          aria-checked={value.codex} disabled={busy} onClick={() => void save('codex')}><span /></button>
      </div>
    </div>
    <div className="media-provider">
      <button type="button" className="media-provider-heading" aria-expanded={open} onClick={onToggle}>
        <Icon name="down" /><span className="media-provider-logo" aria-hidden="true"><Icon name="image" /></span>
        <strong className="truncate">{uiText('主机图像服务')}</strong><small>{uiText(value.url ? '已配置' : '未连接')}</small>
      </button>
      {open && <form className="connection-form media-provider-form media-host-image-form" onSubmit={event => { event.preventDefault(); void save('url'); }}>
        <input type="url" aria-label={uiText('主机图像服务')} value={url} disabled={busy}
          placeholder="http://image-worker.example.com:7871" onChange={event => setDraftUrl(event.target.value)} />
        <div className="media-settings-actions">
          <button type="button" disabled={busy} onClick={() => void save('reset')}>{uiText('恢复内置图像服务默认')}</button>
          <button type="submit" className="primary" disabled={busy || url === value.url}>{uiText('保存')}</button>
        </div>
        {notice && <p role="status" className="success">{notice}</p>}
      </form>}
    </div>
    {error && <p role="alert" className="error media-image-error">{uiText(error)}</p>}
  </>;
}

function ProviderForm({ id, uses, catalog, endpoint, onSaved }: { id: MediaProvider; uses: MediaUse[]; catalog: MediaCatalog; endpoint: string; onSaved(value: MediaCatalog): void }) {
  const saved = catalog.providers[id], preset = isCustomMediaProvider(id) ? undefined : mediaPresets[id];
  const fields = preset ? Object.keys(preset.models) as MediaUse[] : uses;
  const [url, setUrl] = useState(saved?.url ?? preset?.url ?? '');
  const [name, setName] = useState(saved?.name ?? '');
  const [models, setModels] = useState<MediaModels>(saved?.models ?? preset?.models ?? {});
  const [key, setKey] = useState(''), [voice, setVoice] = useState(saved?.voice ?? '');
  const [enabled, setEnabled] = useState(saved?.enabled ?? true);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const path = endpoint + '/generation/providers/' + id;
  const retained = saved?.url === url.trim().replace(/\/+$/, '') && saved.hasKey;
  async function save(remove = false) {
    setBusy(true); setError('');
    try {
      const data = { url, key: key.trim() || undefined, enabled, voice, name: preset ? undefined : name,
        models: Object.fromEntries(Object.entries(models).filter(([, value]) => value.trim())) };
      onSaved(await api<MediaCatalog>(path, remove ? { method: 'DELETE' } : json('PUT', data)));
    } catch (cause) { setError(describeError(cause)); } finally { setBusy(false); }
  }
  return <form className="connection-form media-provider-form" onSubmit={event => { event.preventDefault(); void save(); }}>
    {!preset && <label className="field">{uiText("供应商名称")}<input required maxLength={80} value={name} onChange={e => setName(e.target.value)} /></label>}
    <label className="field">{uiText("API 地址")}<input type="url" required value={url} onChange={e => setUrl(e.target.value)} /></label>
    {!preset && <small>{uiText("填入完整生成接口地址。接口接收 JSON 请求，并直接返回媒体文件。")} <code>POST { '{use, model, prompt, voice?}' }</code></small>}
    <label className="field">{uiText("API 密钥")}<input type="password" autoComplete="new-password" required={Boolean(preset) && !retained} value={key} onChange={e => setKey(e.target.value)}
      placeholder={retained ? uiText("已保存，留空继续使用") : preset ? uiText("输入服务商 API 密钥") : uiText("选填")} /></label>
    {fields.map(use => <ModelIdField key={use} path={path + '/models'} connection={{ url: url.trim(), key: key.trim() || undefined, use }}
      label={use === 'model3d' ? uiText('3D 模型 ID') : uiText('{0}模型 ID', uiText(mediaUses[use]))}
      value={models[use] ?? ''} placeholder={uiText("填写账户可用的模型 ID")} disabled={busy}
      onChange={model => setModels(current => ({ ...current, [use]: model }))} />)}
    {fields.includes('speech') && <label className="field">{uiText("配音音色 ID")}<input value={voice} onChange={e => setVoice(e.target.value)} placeholder={uiText("使用语音合成时填写")} /></label>}
    <label className="agent-setting-check"><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} />{uiText("启用服务商")}</label>
    <div className="media-settings-actions">
      {saved && <button type="button" disabled={busy} onClick={() => void save(true)}>{uiText("断开连接")}</button>}
      <button type="submit" className="primary" disabled={busy}>{uiText("保存配置")}</button>
    </div>
    {error && <p role="alert" className="error">{uiText(error)}</p>}
  </form>;
}

function GenerationTest({ group, endpoint, hostId, catalog }: { group: MediaGroup; endpoint: string; hostId: string; catalog: MediaCatalog }) {
  const sessionKey = 'gamesparker-media-test:' + endpoint + ':' + group;
  const [use, setUse] = useState(groupUses[group][0]), [prompt, setPrompt] = useState('');
  const [job, setJob] = useState<MediaJob | null>(() => {
    const id = sessionStorage.getItem(sessionKey);
    return id ? { id, state: 'running' } : null;
  });
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [provider, setProvider] = useState<MediaProvider>();
  const path = endpoint + '/media-jobs';
  useEffect(() => {
    if (!job || job.state !== 'running' || busy) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const value = await api<MediaJob>(path + '/' + job!.id, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setJob(value); setError('');
        if (value.state === 'running') timer = setTimeout(check, 2000);
      } catch (cause) {
        if (controller.signal.aborted) return;
        if (cause instanceof Error && cause.cause === 404) { sessionStorage.removeItem(sessionKey); setJob(null); }
        setError(describeError(cause));
      }
    }
    void check();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [path, job?.id, job?.state, sessionKey, busy, attempt]);

  async function submit() {
    const id = operationId();
    setBusy(true); setError(''); sessionStorage.setItem(sessionKey, id);
    try { setJob(await api<MediaJob>(path, json('POST', { id, use, prompt, provider: selectedProvider || undefined }))); }
    catch (cause) {
      if (cause instanceof Error && typeof cause.cause === 'number' && cause.cause < 500) {
        sessionStorage.removeItem(sessionKey); setJob(null);
      } else setJob({ id, state: 'running' });
      setError(describeError(cause));
    }
    finally { setBusy(false); }
  }
  async function download() {
    if (!job?.bytes || !job.mime) return;
    setBusy(true); setError('');
    try {
      const parts: Uint8Array<ArrayBuffer>[] = [];
      let offset = 0;
      while (offset < job.bytes) {
        const chunk = await api<{ offset: number; data: string }>(path + '/' + job.id + '/' + offset);
        const data = Uint8Array.from(atob(chunk.data), char => char.charCodeAt(0));
        if (offset !== chunk.offset || !data.length) throw new Error('生成结果下载不完整。');
        parts.push(data); offset += data.length;
      }
      const object = URL.createObjectURL(new Blob(parts, { type: job.mime }));
      const a = document.createElement('a'); a.href = object; a.download = 'GameSparker-' + job.id + (mediaExtensions[job.mime] ?? '.mp3');
      a.click(); setTimeout(() => URL.revokeObjectURL(object), 60_000);
    } catch (cause) { setError(describeError(cause)); } finally { setBusy(false); }
  }
  const options = groupUses[group].filter(value => availableProviders(catalog, value).length);
  const selectedUse = options.includes(use) ? use : options[0];
  const providers = selectedUse ? availableProviders(catalog, selectedUse) : [];
  const selectedProvider = provider && providers.includes(provider) ? provider : '';
  useEffect(() => { if (selectedUse) setUse(selectedUse); }, [selectedUse]);
  if (!options.length && !job) return null;
  return <details className="media-generation-test" open={job ? true : undefined}>
    <summary><Icon name="down" />{uiText("生成测试")}</summary>
    <form className="connection-form" onSubmit={e => { e.preventDefault(); void submit(); }}>
      {group === 'audio' && <label className="field">{uiText("用途")}<select aria-label={uiText("用途")} value={selectedUse ?? ''} onChange={e => setUse(e.target.value as MediaUse)}>
        {options.map(value => <option value={value} key={value}>{uiText(mediaUses[value])}</option>)}</select></label>}
      {providers.length > 1 && <label className="field">{uiText("测试模型")}<select value={selectedProvider} onChange={e => setProvider(e.target.value as MediaProvider || undefined)}>
        <option value="">{uiText("默认模型")}</option>
        {providers.map(id => <option value={id} key={id}>{isCustomMediaProvider(id) ? catalog.providers[id]?.name : uiText(mediaPresets[id].name)} · {catalog.providers[id]?.models[selectedUse]}</option>)}
      </select></label>}
      <label className="field">{selectedUse === 'speech' ? uiText("配音文本") : uiText("生成描述")}<textarea value={prompt} maxLength={3000} required
        onChange={e => setPrompt(e.target.value)} /></label>
      <div className="media-settings-actions media-test-actions">
        <small>{uiText("使用所选服务商的额度")}</small>
        <button type="submit" className="primary" disabled={busy || job?.state === 'running' || !selectedUse || !prompt.trim()}>{uiText("提交生成测试")}</button>
      </div>
    </form>
    {job?.state === 'running' && <p role="status" className="media-test-result">
      <span>{uiText("正在等待供应商返回结果…")}</span>{error && <button type="button" onClick={() => setAttempt(n => n + 1)}>{uiText("重新查询")}</button>}</p>}
    {job?.state === 'failed' && <p role="alert" className="error">{job.message && uiText(job.message)}</p>}
    {job?.state === 'done' && <p role="status" className="media-test-result success">
      <span>{uiText("生成完成")}{job.elapsedMs !== undefined && ' · ' + (job.elapsedMs / 1000).toFixed(1) + ' s'}</span>{job.url
      ? <a href={job.url} target="_blank" rel="noreferrer" onClick={event => {
        if (!desktop?.openMediaResult) return;
        event.preventDefault();
        void desktop.openMediaResult(hostId, job.id).catch(cause => setError(describeError(cause)));
      }}>{uiText("打开生成文件")}</a>
      : <button type="button" disabled={busy} onClick={() => void download()}>{uiText("下载生成文件")}</button>}</p>}
    {error && <p role="alert" className="error">{uiText(error)}</p>}
  </details>;
}
