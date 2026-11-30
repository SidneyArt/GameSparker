import { useEffect, useId, useRef, useState } from 'react';
import type { MediaModelListing } from '../shared/media-services.ts';
import { api, describeError, json } from './api.ts';
import { uiText } from './language.ts';
import { Icon } from './workspace-chrome.tsx';
import './model-id-field.css';

interface Props {
  path: string;
  connection: { url: string; key?: string | null; providerId?: string; api?: string; use?: string };
  label?: string;
  value: string;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  onChange(value: string): void;
}

export function ModelIdField({ path, connection, label, value, placeholder, disabled, required, onChange }: Props) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [listing, setListing] = useState<MediaModelListing>();
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const open = busy || Boolean(listing) || Boolean(error);
  const filter = query.trim().toLocaleLowerCase();
  const shown = listing?.models.filter(id => id.toLocaleLowerCase().includes(filter)) ?? [];
  const signature = JSON.stringify([path, connection]);
  useEffect(() => {
    setBusy(false);
    setListing(undefined);
    setError('');
    return () => request.current?.abort();
  }, [signature, disabled]);

  async function fetchModels() {
    const controller = new AbortController();
    request.current?.abort();
    request.current = controller;
    setBusy(true);
    setError('');
    setListing(undefined);
    setQuery('');
    try {
      const result = await api<string[] | MediaModelListing>(path, { ...json('POST', connection), signal: controller.signal });
      if (controller.signal.aborted) return;
      const response: MediaModelListing = Array.isArray(result) ? { models: result, source: 'service' } : result;
      setListing({ ...response, models: [...new Set(response.models)] });
    } catch (cause) {
      if (!controller.signal.aborted) setError(describeError(cause));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  function dismiss() { setListing(undefined); setError(''); input.current?.focus({ preventScroll: true }); }

  return <div className="field model-id-field">
    <label htmlFor={id}>{label ?? uiText('模型 ID')}</label>
    <div className="model-id-controls">
      <input ref={input} id={id} value={value} placeholder={placeholder} disabled={disabled} required={required} maxLength={240}
        autoComplete="off" spellCheck={false} onChange={event => onChange(event.target.value)} />
      <button type="button" aria-expanded={open} aria-controls={open ? id + '-options' : undefined}
        className="model-id-fetch" disabled={disabled || busy || !connection.url.trim()} onClick={() => void fetchModels()}>
        <Icon name="refresh" />{uiText(busy ? '正在获取…' : '获取模型列表')}
      </button>
    </div>
    {open && <div className="model-id-options" id={id + '-options'} onKeyDown={event => {
      if (event.key === 'Escape' && !busy) { event.stopPropagation(); dismiss(); }
    }}>
      {busy ? <small role="status">{uiText('正在获取…')}</small> : <>
        <div className="model-id-options-heading">
          {listing?.models.length ? <input type="search" aria-label={uiText('搜索模型')} placeholder={uiText('搜索模型')}
            value={query} onChange={event => setQuery(event.target.value)} /> : null}
          <button type="button" className="plain-icon" aria-label={uiText('关闭')} title={uiText('关闭')} onClick={dismiss}><Icon name="close" /></button>
        </div>
        {error ? <small className="error" role="alert">{uiText(error)}</small>
          : !listing?.models.length ? <small role="status">{uiText('该地址尚未返回模型。')}</small>
            : <>
              {listing.source === 'preset' && <small className="muted">{uiText('预设模型')}</small>}
              {!shown.length && <small role="status">{uiText('没有匹配的模型。')}</small>}
              <ul aria-label={uiText('可选模型')}>{shown.map(model => <li key={model}>
                <button type="button" className="model-id-choice" aria-pressed={value === model} title={model}
                  onClick={() => { onChange(model); dismiss(); }}>
                  <span className="truncate">{model}</span>{value === model && <Icon name="check" />}
                </button>
              </li>)}</ul>
            </>}
      </>}
    </div>}
  </div>;
}
