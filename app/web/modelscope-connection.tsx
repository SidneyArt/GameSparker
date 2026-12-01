import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { ModelScopeStatus } from '../shared/modelscope.ts';
import { api, describeError } from './api.ts';
import { uiText } from './language.ts';
import { Icon } from './workspace-chrome.tsx';
import modelScopeLogo from './media-provider-logos/modelscope.svg';

const endpoint = '/studio/modelscope';
const failures = {
  denied: '尚未完成魔搭推理授权，请重新登录。',
  expired: '魔搭授权已过期，请重新登录。',
  service: '无法连接魔搭账号，请稍后重试。',
} as const;

export function ModelScopeQuickConnect({ initial, open, onToggle, onChanged }: {
  initial: ModelScopeStatus; open: boolean; onToggle(): void; onChanged(): void;
}) {
  const [status, setStatus] = useState(initial);
  const current = useRef(initial);
  const [busy, setBusy] = useState(false);
  const [authorization, setAuthorization] = useState('');
  const [error, setError] = useState('');
  const details = useId();
  const available = initial.status !== 'unavailable';
  const update = useCallback((next: ModelScopeStatus) => {
    const before = current.current;
    current.current = next;
    setStatus(next);
    if (before.status === 'connected' || next.status === 'connected') {
      if (before.status !== 'connected' || next.status !== 'connected' || before.expiresAt !== next.expiresAt) onChanged();
    }
  }, [onChanged]);

  useEffect(() => {
    if (!available || busy) return;
    const request = new AbortController();
    let timer: number | undefined;
    let reading = false;
    async function refresh() {
      if (reading || request.signal.aborted) return;
      reading = true;
      window.clearTimeout(timer);
      try {
        const next = await api<ModelScopeStatus>(endpoint, { signal: request.signal });
        if (request.signal.aborted) return;
        update(next);
        if (next.status === 'connected') timer = window.setTimeout(refresh, Math.max(1000, Math.min(next.expiresAt - Date.now(), 60_000)));
        else if (next.status === 'authorizing') timer = window.setTimeout(refresh, 1500);
      } catch {
        if (!request.signal.aborted && (current.current.status === 'authorizing' || current.current.status === 'connected')) {
          timer = window.setTimeout(refresh, 5000);
        }
      } finally {
        reading = false;
      }
    }
    void refresh();
    window.addEventListener('focus', refresh);
    return () => { request.abort(); window.clearTimeout(timer); window.removeEventListener('focus', refresh); };
  }, [available, busy, update]);

  async function start() {
    const embedded = window.location.hostname.endsWith('.ms.show');
    const popup = embedded ? undefined : window.open('about:blank', '_blank');
    if (!embedded && !popup) {
      setError('请允许弹出窗口，然后重试魔搭登录。');
      return;
    }
    if (popup) popup.opener = null;
    setAuthorization('');
    setBusy(true);
    setError('');
    try {
      const response = await api<{ path: string } | { authorization: string }>(endpoint + '/start', { method: 'POST' });
      if ('authorization' in response) setAuthorization(response.authorization);
      else popup?.location.replace(new URL(response.path, window.location.origin).href);
      update({ status: 'authorizing' });
    } catch (cause) {
      popup?.close();
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    setBusy(true);
    setError('');
    try { update(await api<ModelScopeStatus>(endpoint, { method: 'DELETE' })); }
    catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }

  const connected = status.status === 'connected';
  const pending = status.status === 'authorizing';
  const failure = error || (status.status === 'failed' ? failures[status.reason] : '');
  return <li>
    <button type="button" className="builtin-quick-row" aria-expanded={open} aria-controls={open ? details : undefined} onClick={onToggle}>
      <span className="builtin-provider-symbol" aria-hidden="true"><img src={modelScopeLogo} alt="" /></span>
      <span>{uiText('魔搭 ModelScope')}</span>
      {connected && <small className="truncate" title={status.account}>{status.account}</small>}
      <Icon name={connected ? 'check' : 'key'} />
      <Icon name="down" className="builtin-quick-chevron" />
    </button>
    {open && <div className="builtin-quick-form builtin-modelscope-form" id={details}>
      <small role="status">{!available ? uiText('当前部署尚未启用魔搭推理授权。') :
        connected ? uiText('已连接魔搭账号 {0}，可以在 Agent 中选择模型。', status.account) :
        pending ? uiText('请在新标签页完成魔搭授权。') : uiText('授权后使用你的魔搭账号调用 API-Inference。')}</small>
      {available && (connected
        ? <button type="button" disabled={busy} onClick={() => void disconnect()}>{uiText('断开魔搭')}</button>
        : pending && authorization ? <div className="builtin-modelscope-actions">
          <a href={authorization} target="_blank" rel="noopener noreferrer">{uiText('打开魔搭授权页')}</a>
          <button type="button" disabled={busy} onClick={() => void start()}>{uiText('重新发起授权')}</button>
        </div>
        : <button type="button" className="primary" disabled={busy} onClick={() => void start()}>
          {uiText(pending ? '重新发起授权' : '使用魔搭账号登录')}</button>)}
      {failure && <small role="alert" className="error builtin-quick-feedback">{uiText(failure)}</small>}
    </div>}
  </li>;
}
