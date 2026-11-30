import { useEffect, useRef, useState } from 'react';
import { AgentCopy } from './agent-copy.tsx';
import { api, describeError } from './api.ts';
import { desktop } from './desktop.ts';
import type { DesktopLanPreview } from './desktop.ts';
import { uiText } from './language.ts';
import { Icon, ToolPopover } from './workspace-chrome.tsx';

type StudioLink = { token: string; url: string; qr: string; expiresAt: number };

function revoke(token: string) {
  return api('/phone-preview/' + token, { method: 'DELETE' });
}

export function BrowserLanPreview({ id, previewUrl, hosted = false, localFile }: {
  id: string; previewUrl: string; hosted?: boolean; localFile?: { html?: string };
}) {
  const [preview, setPreview] = useState<DesktopLanPreview | StudioLink>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(false);
  const localToken = useRef<string>(undefined);
  const { shareLan, stopLan } = desktop?.browser ?? {};
  const studioLink = preview && 'token' in preview ? preview : undefined;
  const network = preview && 'networks' in preview ? preview : undefined;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (localToken.current) void revoke(localToken.current).catch(() => {});
    };
  }, []);

  useEffect(() => {
    if (!studioLink) return;
    const timer = window.setTimeout(() => {
      setPreview(undefined);
      setError('此手机预览链接已失效。');
    }, Math.max(0, studioLink.expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [studioLink]);

  if (!hosted && (!shareLan || !stopLan)) return null;

  const start = async (address?: string) => {
    if (busy || (localFile && !localFile.html)) return;
    setBusy(true);
    setError('');
    setPreview(undefined);
    try {
      if (hosted) {
        const url = new URL(previewUrl, window.location.origin);
        const link = await api<StudioLink>(url.pathname.slice('/api'.length) + '/phone-link' + url.search, {
          method: 'POST',
          ...(localFile ? { headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body: localFile.html } : {}),
        });
        if (localFile) {
          if (!mounted.current) { await revoke(link.token); return; }
          localToken.current = link.token;
        }
        setPreview(link);
      } else if (shareLan) setPreview(await shareLan(id, previewUrl, address));
    }
    catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  };

  const stop = async (close: () => void) => {
    setBusy(true);
    try {
      if (studioLink) {
        await revoke(studioLink.token);
        localToken.current = undefined;
      }
      else await stopLan?.(id, previewUrl);
      setPreview(undefined);
      close();
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  };

  return <ToolPopover label="" title={uiText('手机预览')} tooltip={uiText('手机预览')} icon="qrCode" menuWidth={208}
    selected={Boolean(preview)} onOpen={() => { if (!preview && !localFile) void start(); }}>{close => <section className="browser-lan-preview" aria-label={uiText('手机预览')}>
    {localFile && !preview && !busy && <div>
      <p>{uiText('共享当前 HTML 的临时副本。获得链接的人可在 30 分钟内试玩。')}</p>
      <button type="button" disabled={!localFile.html} onClick={() => void start()}>{uiText('共享到手机')}</button>
    </div>}
    {preview && <>
      <div className="browser-lan-code">
        <img src={preview.qr} width="128" height="128" alt={uiText('手机预览二维码')} />
        <button type="button" className="plain-icon" disabled={busy} aria-label={uiText('停止手机预览')} title={uiText('停止手机预览')}
          onClick={() => void stop(close)}><Icon name="square" /></button>
      </div>
      <p>{uiText(hosted ? '扫码或打开链接，30 分钟内有效' : '同一局域网扫码或打开链接')}</p>
      <div className="browser-lan-address">
        <input type="text" readOnly value={preview.url} title={preview.url} aria-label={uiText('手机预览地址')}
          onFocus={event => event.currentTarget.select()} />
        <AgentCopy text={preview.url} label={uiText('复制预览地址')} />
      </div>
      {network && network.networks.length > 1 && <select aria-label={uiText('预览网卡')} value={network.address} disabled={busy}
        onChange={event => void start(event.currentTarget.value)}>
        {network.networks.map(({ name, address }) => <option key={address} value={address}>{name} · {address}</option>)}
      </select>}
    </>}
    {busy && !preview && <p role="status">{uiText('正在启动手机预览…')}</p>}
    {error && <p className="error" role="alert">{uiText(error)}</p>}
    {error && !preview && !localFile && <button type="button" disabled={busy} onClick={() => void start()}>{uiText('重试')}</button>}
  </section>}</ToolPopover>;
}
