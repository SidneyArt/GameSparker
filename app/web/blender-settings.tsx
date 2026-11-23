import { useEffect, useId, useState } from 'react';
import { api, describeError, json } from './api.ts';
import type { BlenderSettings as Settings } from '../shared/contracts.ts';
import { desktop } from './desktop.ts';
import { uiText } from './language.ts';
import { findProjectHost, projectHostName } from './project-hosts.ts';
import type { ProjectHostEntry } from './project-hosts.ts';
import { Icon } from './workspace-chrome.tsx';

export function BlenderSettings({ hosts, projectHostKey, changed }: {
  hosts: readonly ProjectHostEntry[];
  projectHostKey?: string;
  changed(): void;
}) {
  const hostField = useId();
  const [selection, setSelection] = useState<string>();
  const [saving, setSaving] = useState(false);
  const workspaceHost = findProjectHost(hosts, 'service');
  const service: ProjectHostEntry = workspaceHost ?? { id: 'service', host: null, name: location.host, saved: false, projectCount: 0 };
  const projectHost = projectHostKey === undefined ? undefined : findProjectHost(hosts, projectHostKey) ?? service;
  const options = workspaceHost ? hosts : [...hosts, service];
  const host = findProjectHost(options, selection ?? projectHostKey ?? 'service') ?? projectHost ?? service;

  return <section className="plugin-settings-group" aria-labelledby={hostField + '-label'}>
    <div className="plugin-setting-row">
      <div className="plugin-setting-copy">
        <label id={hostField + '-label'} htmlFor={hostField}><strong>{uiText('执行主机')}</strong></label>
        {projectHost && <small>{uiText('当前工程的执行主机是 {0}。', projectHostName(projectHost))}</small>}
      </div>
      <div className="plugin-host-picker">
        <Icon name={host.host?.kind === 'local' ? 'monitor' : 'hosts'} />
        <select id={hostField} value={host.id} disabled={saving} onChange={event => setSelection(event.target.value)}>
          {options.map(option => <option key={option.id} value={option.id}>{projectHostName(option)}</option>)}
        </select>
      </div>
    </div>
    {host.host?.kind === 'local' && !desktop?.agent
      ? <p className="plugin-host-unavailable muted">{uiText('请在 GameSparker Windows 客户端中配置本机 Blender。')}</p>
      : <BlenderHostSettings key={host.id} hostId={host.id} changed={changed} onSaving={setSaving} />}
  </section>;
}

function BlenderHostSettings({ hostId, changed, onSaving }: { hostId: string; changed(): void; onSaving(value: boolean): void }) {
  const url = '/hosts/' + encodeURIComponent(hostId) + '/agent-settings/blender';
  const [settings, setSettings] = useState<Settings>();
  const [executable, setExecutable] = useState('');
  const [detection, setDetection] = useState<Settings>();
  const [error, setError] = useState('');
  const [action, setAction] = useState<'check' | 'save'>();
  const [revision, retry] = useState(0);
  const dirty = executable.trim() !== settings?.executable;
  const result = detection ?? (!dirty ? settings : undefined);
  useEffect(() => {
    const request = new AbortController();
    setError('');
    void api<Settings>(url, { signal: request.signal }).then(result => {
      if (!request.signal.aborted) { setSettings(result); setExecutable(result.executable); }
    }).catch(cause => { if (!request.signal.aborted) setError(describeError(cause)); });
    return () => request.abort();
  }, [url, revision]);

  async function save(enabled: boolean, check = false) {
    if (action) return;
    setAction(check ? 'check' : 'save'); setDetection(undefined); setError('');
    if (!check) onSaving(true);
    try {
      const updated = await api<Settings>(url + (check ? '/check' : ''), json(check ? 'POST' : 'PUT',
        check ? { executable: executable.trim() } : { enabled, executable: executable.trim() }));
      if (check) setDetection(updated);
      else { setSettings(updated); setExecutable(updated.executable); changed(); }
    } catch (cause) { setError(describeError(cause)); }
    finally {
      if (!check) onSaving(false);
      setAction(undefined);
    }
  }
  return <div className="plugin-host-settings">
    {settings ? <>
      <div className="plugin-setting-row">
        <strong>{uiText('允许 Agent 在此主机上使用 Blender')}</strong>
        <button type="button" role="switch" className="host-provider-switch" aria-label={uiText('允许 Agent 在此主机上使用 Blender')}
          aria-checked={settings.enabled} disabled={Boolean(action)} onClick={() => void save(!settings.enabled)}><span /></button>
      </div>
      <label className="field">{uiText('可执行文件路径')}
        <input spellCheck={false} autoComplete="off" value={executable} disabled={Boolean(action)} maxLength={4096}
          placeholder={uiText('自动查找已安装的 Blender')} onChange={event => {
            setExecutable(event.target.value); setDetection(undefined); setError('');
          }} />
      </label>
      <div className="plugin-host-actions">
        <button type="button" disabled={Boolean(action)} onClick={() => void save(settings.enabled, true)}>
          <Icon name="refresh" />{uiText('检测 Blender')}
        </button>
        <button type="button" disabled={Boolean(action) || !dirty} onClick={() => void save(settings.enabled)}>{uiText('保存路径')}</button>
      </div>
      <div className="plugin-host-status" role="status">
        {action ? uiText(action === 'check' ? '正在检测…' : '正在保存…') : !error && result &&
          <><span data-ready={result.available} aria-hidden="true" />{uiText(result.detail)}</>}
      </div>
    </> : !error && <small role="status">{uiText('正在读取 Blender 配置…')}</small>}
    {error && <div role="alert" className="error">{uiText(error)} {!settings && <button type="button" onClick={() => retry(n => n + 1)}>{uiText("重试")}</button>}</div>}
  </div>;
}
