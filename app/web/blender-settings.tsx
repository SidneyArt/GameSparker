import { useEffect, useRef, useState } from 'react';
import { api, describeError, json } from './api.ts';
import type { BlenderSettings as Settings } from '../shared/contracts.ts';
import { desktop } from './desktop.ts';
import { uiText } from './language.ts';
import { Icon } from './workspace-chrome.tsx';

export function useBlenderHostSettings(hostId: string, changed: () => void, onSaving: (value: boolean) => void, hosted = false) {
  const url = '/hosts/' + encodeURIComponent(hostId) + '/agent-settings/blender';
  const [settings, setSettings] = useState<Settings>();
  const [detection, setDetection] = useState<Settings>();
  const [error, setError] = useState('');
  const [action, setAction] = useState<'check' | 'save'>();
  const [revision, retry] = useState(0);
  const pending = useRef(false);
  const unavailable = !hosted && hostId === 'local' && !desktop?.agent;

  useEffect(() => {
    if (unavailable) return;
    const request = new AbortController();
    setError('');
    void api<Settings>(url, { signal: request.signal }).then(result => {
      if (!request.signal.aborted) setSettings(result);
    }).catch(cause => { if (!request.signal.aborted) setError(describeError(cause)); });
    return () => request.abort();
  }, [url, revision, unavailable]);

  async function save(enabled: boolean, executable: string, check = false) {
    if (pending.current) return;
    pending.current = true;
    setAction(check ? 'check' : 'save');
    setDetection(undefined);
    setError('');
    onSaving(true);
    try {
      const values = hosted ? {} : { executable: executable.trim() };
      const updated = await api<Settings>(url + (check ? '/check' : ''), json(check ? 'POST' : 'PUT', check ? values : { enabled, ...values }));
      if (check) setDetection(updated);
      else { setSettings(updated); changed(); }
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      pending.current = false;
      setAction(undefined);
      onSaving(false);
    }
  }

  return {
    settings, detection, action, error, unavailable, hosted, save,
    clearFeedback() { setDetection(undefined); setError(''); },
    retry() { retry(n => n + 1); },
  };
}

type HostSettings = ReturnType<typeof useBlenderHostSettings>;

export function BlenderSettings({ host }: { host: HostSettings }) {
  const [draft, setDraft] = useState<string>();
  const { settings, detection, action, error, unavailable, hosted, save, retry, clearFeedback } = host;
  const executable = draft ?? settings?.executable ?? '';
  const dirty = executable.trim() !== settings?.executable;
  const result = detection ?? (!dirty ? settings : undefined);

  return <div className="settings-group plugin-host-settings">
    {unavailable ? <small>{uiText(hosted ? '托管工作区未配置 Blender 执行环境。' : '请在 Game Sparker Windows 客户端中配置本机 Blender。')}</small> : settings ? <>
      {!hosted && <label className="field">{uiText('可执行文件路径')}
        <input spellCheck={false} autoComplete="off" value={executable} disabled={Boolean(action)} maxLength={4096}
          placeholder={uiText('自动查找已安装的 Blender')} onChange={event => {
            setDraft(event.target.value);
            clearFeedback();
          }} />
      </label>}
      <div className="plugin-host-actions">
        <button type="button" disabled={Boolean(action)} onClick={() => void save(settings.enabled, executable, true)}>
          <Icon name="refresh" />{uiText('检测 Blender')}
        </button>
        {!hosted && <button type="button" disabled={Boolean(action) || !dirty} onClick={() => void save(settings.enabled, executable)}>{uiText('保存路径')}</button>}
      </div>
      <div className="plugin-host-status" role="status">
        {action ? uiText(action === 'check' ? '正在检测…' : '正在保存…') : !error && result &&
          <><span data-ready={result.available} aria-hidden="true" />{uiText(result.detail)}</>}
      </div>
    </> : !error && <small role="status">{uiText('正在读取 Blender 配置…')}</small>}
    {error && <div role="alert" className="plugin-error">{uiText(error)} {!settings && <button type="button" onClick={retry}>{uiText('重试')}</button>}</div>}
  </div>;
}
