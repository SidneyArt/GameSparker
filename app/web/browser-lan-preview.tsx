import { useState } from 'react';
import { AgentCopy } from './agent-copy.tsx';
import { describeError } from './api.ts';
import { desktop } from './desktop.ts';
import type { DesktopLanPreview } from './desktop.ts';
import { uiText } from './language.ts';
import { Icon, ToolPopover } from './workspace-chrome.tsx';

export function BrowserLanPreview({ id, previewUrl }: { id: string; previewUrl: string }) {
  const [preview, setPreview] = useState<DesktopLanPreview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { shareLan, stopLan } = desktop?.browser ?? {};
  if (!shareLan || !stopLan) return null;

  const start = async (address?: string) => {
    if (busy) return;
    setBusy(true);
    setError('');
    setPreview(undefined);
    try { setPreview(await shareLan(id, previewUrl, address)); }
    catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  };

  const stop = async (close: () => void) => {
    setBusy(true);
    try {
      await stopLan(id, previewUrl);
      setPreview(undefined);
      close();
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  };

  return <ToolPopover label="" title={uiText('手机预览')} tooltip={uiText('手机预览')} icon="qrCode" menuWidth={208}
    selected={Boolean(preview)} onOpen={() => { if (!preview) void start(); }}>{close => <section className="browser-lan-preview" aria-label={uiText('手机预览')}>
    {preview && <>
      <div className="browser-lan-code">
        <img src={preview.qr} width="128" height="128" alt={uiText('手机预览二维码')} />
        <button type="button" className="plain-icon" disabled={busy} aria-label={uiText('停止手机预览')} title={uiText('停止手机预览')}
          onClick={() => void stop(close)}><Icon name="square" /></button>
      </div>
      <p>{uiText('同一局域网扫码或打开链接')}</p>
      <div className="browser-lan-address">
        <input type="text" readOnly value={preview.url} title={preview.url} aria-label={uiText('手机预览地址')}
          onFocus={event => event.currentTarget.select()} />
        <AgentCopy text={preview.url} label={uiText('复制预览地址')} />
      </div>
      {preview.networks.length > 1 && <select aria-label={uiText('预览网卡')} value={preview.address} disabled={busy}
        onChange={event => void start(event.currentTarget.value)}>
        {preview.networks.map(({ name, address }) => <option key={address} value={address}>{name} · {address}</option>)}
      </select>}
    </>}
    {busy && !preview && <p role="status">{uiText('正在启动手机预览…')}</p>}
    {error && <p className="error" role="alert">{uiText(error)}</p>}
    {error && !preview && <button type="button" disabled={busy} onClick={() => void start()}>{uiText('重试')}</button>}
  </section>}</ToolPopover>;
}
