import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import type { ModelScopeAuthorization, ModelScopeStatus } from '../shared/modelscope.ts';
import { api, describeError, json } from './api.ts';
import { uiText } from './language.ts';
import { Icon } from './workspace-chrome.tsx';
import modelScopeLogo from './media-provider-logos/modelscope.svg';

const endpoint = '/studio/modelscope';
const accountSettings = 'https://www.modelscope.cn/my/settings/account';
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
  const [prepared, setPrepared] = useState<ModelScopeAuthorization | null>(null);
  const [prepareError, setPrepareError] = useState('');
  const [prepareAgain, setPrepareAgain] = useState(0);
  const [error, setError] = useState('');
  const details = useId();
  const available = initial.status !== 'unavailable';
  const embedded = window.location.hostname.endsWith('.ms.show');
  const connected = status.status === 'connected';
  const pending = status.status === 'authorizing';
  const update = useCallback((next: ModelScopeStatus) => {
    const before = current.current;
    current.current = next;
    setStatus(next);
    if (before.status !== next.status && (next.status === 'connected' || next.status === 'failed')) setPrepared(null);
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

  useEffect(() => {
    if (!embedded || !open || !available || connected) return;
    const request = new AbortController();
    let timer: number | undefined;
    async function prepare() {
      setPrepareError('');
      try {
        const next = await api<ModelScopeAuthorization | null>(endpoint + '/prepare', { method: 'POST', signal: request.signal });
        if (request.signal.aborted) return;
        setPrepared(next);
        if (next) timer = window.setTimeout(prepare, Math.max(1000, next.expiresAt - Date.now() - (pending ? 0 : 5000)));
      } catch (cause) {
        if (request.signal.aborted) return;
        setPrepared(null);
        setPrepareError(describeError(cause));
      }
    }
    void prepare();
    return () => { request.abort(); window.clearTimeout(timer); };
  }, [available, connected, embedded, open, pending, prepareAgain, status.status]);

  function openAuthorization(event: MouseEvent<HTMLAnchorElement>) {
    if (!prepared || prepared.expiresAt <= Date.now()) {
      event.preventDefault();
      setPrepared(null);
      setPrepareAgain(count => count + 1);
      return;
    }
    if (pending) return;
    setError('');
    setBusy(true);
    update({ status: 'authorizing' });
    void api<ModelScopeStatus>(endpoint + '/start', json('POST', { state: prepared.state }))
      .then(update).catch(cause => setError(describeError(cause))).finally(() => setBusy(false));
  }

  async function start() {
    const popup = window.open('about:blank', '_blank');
    if (!popup) {
      setError('请允许弹出窗口，然后重试魔搭登录。');
      return;
    }
    popup.opener = null;
    setBusy(true);
    setError('');
    try {
      const response = await api<{ path: string }>(endpoint + '/start', { method: 'POST' });
      popup.location.replace(new URL(response.path, window.location.origin).href);
      update({ status: 'authorizing' });
    } catch (cause) {
      popup.close();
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

  const failure = error || prepareError || (status.status === 'failed' ? failures[status.reason] : '');
  return <li>
    <button type="button" className="builtin-quick-row" aria-expanded={open} aria-controls={open ? details : undefined} onClick={onToggle}>
      <span className="builtin-provider-symbol" aria-hidden="true"><img src={modelScopeLogo} alt="" /></span>
      <span>{uiText('魔搭 ModelScope')}</span>
      {connected && <small className="truncate" title={status.account}>{status.account}</small>}
      <Icon name={connected ? 'check' : 'key'} />
      <Icon name="down" className="builtin-quick-chevron" />
    </button>
    {open && <div className="builtin-quick-form builtin-modelscope-form" id={details}>
      <div className="builtin-modelscope-copy">
        <small role="status">{!available ? uiText('当前部署尚未启用魔搭推理授权。') :
          connected ? uiText('已连接魔搭账号 {0}，可以在 Agent 中选择模型。', status.account) :
          pending ? uiText('在魔搭页面点「确认授权」，完成后回到这里。') :
          uiText('登录并授权后，可在 Agent 中使用魔搭 API-Inference。')}</small>
        {available && !connected && !pending && <small>{uiText('开通推理需要绑定已实名认证的阿里云账号。')}{' '}
          <a href={accountSettings} target="_blank" rel="noopener noreferrer">{uiText('检查账号绑定')}</a></small>}
      </div>
      {available && (connected
        ? <button type="button" disabled={busy} onClick={() => void disconnect()}>{uiText('断开魔搭')}</button>
        : embedded ? prepared
          ? <a className={`button builtin-modelscope-login${pending ? '' : ' primary'}`} href={prepared.authorization}
            target="_blank" rel="noopener noreferrer" onClick={openAuthorization}>
            {uiText(pending ? '重新打开授权页' : '使用魔搭账号登录')}<Icon name="openExternal" /></a>
          : <button type="button" className="builtin-modelscope-login primary" disabled={!prepareError} onClick={() => setPrepareAgain(count => count + 1)}>
            {uiText(prepareError ? '重试魔搭登录' : pending ? '正在检查授权…' : '正在准备魔搭登录…')}</button>
        : <button type="button" className={`builtin-modelscope-login${pending ? '' : ' primary'}`} disabled={busy} onClick={() => void start()}>
          {uiText(pending ? '重新打开授权页' : '使用魔搭账号登录')}</button>)}
      {failure && <small role="alert" className="error builtin-quick-feedback">{uiText(failure)}</small>}
    </div>}
  </li>;
}
