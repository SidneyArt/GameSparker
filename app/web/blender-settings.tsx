import { uiText } from './language.ts';
import { useEffect, useState } from 'react';
import { api, describeError, json } from './api.ts';
import type { BlenderSettings as Settings } from '../shared/contracts.ts';

export function BlenderSettings({ hostId, changed }: { hostId: string; changed(): void }) {
  const url = '/hosts/' + encodeURIComponent(hostId) + '/agent-settings/blender';
  const [settings, setSettings] = useState<Settings>();
  const [executable, setExecutable] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, retry] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    setError('');
    void api<Settings>(url,{ signal: request.signal }).then(result => {
      if (!request.signal.aborted) { setSettings(result); setExecutable(result.executable); }
    }).catch(cause => { if (!request.signal.aborted) setError(describeError(cause)); });
    return () => request.abort();
  }, [url,revision]);
  async function save(enabled: boolean, check = false) {
    if (busy) return;
    setBusy(true); setStatus(''); setError('');
    try {
      const result = await api<Settings>(url + (check ? '/check' : ''),json(check ? 'POST' : 'PUT',
        check ? { executable: executable.trim() } : { enabled, executable: executable.trim() }));
      if (check) setStatus(result.detail);
      else { setSettings(result); setExecutable(result.executable); changed(); setStatus(result.enabled ? '此主机已启用 Blender 建模。' : '此主机已关闭 Blender 建模。'); }
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }
  return <section className="blender-host-settings" aria-label={uiText("Blender 建模")}>
    <h3 className="settings-section-title">{uiText("Blender 建模")}</h3>
    {settings ? <>
      <label><input type="checkbox" checked={settings.enabled} disabled={busy}
        onChange={event => void save(event.target.checked)} />{uiText("允许 Agent 在此主机上使用 Blender")}</label>
      <label className="field">{uiText("可执行文件路径")}<input spellCheck={false} value={executable} disabled={busy} maxLength={4096}
        placeholder={uiText("自动查找已安装的 Blender")} onChange={event => { setExecutable(event.target.value); setStatus(''); }} /></label>
      <div className="host-manager-actions"><button type="button" disabled={busy} onClick={() => void save(settings.enabled,true)}>{uiText("检测 Blender")}</button>
        <button type="button" disabled={busy || executable.trim() === settings.executable} onClick={() => void save(settings.enabled)}>{uiText("保存路径")}</button></div>
      {status && <small role="status">{uiText(status)}</small>}
    </> : !error && <small role="status">{uiText("正在读取 Blender 配置…")}</small>}
    {error && <div role="alert" className="error">{uiText(error)} {!settings && <button type="button" onClick={() => retry(n => n + 1)}>{uiText("重试")}</button>}</div>}
  </section>;
}
