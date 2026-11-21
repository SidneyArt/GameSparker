import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { ProjectHost } from '../shared/contracts.ts';
import { api, describeError, json } from './api.ts';
import { HostModelSettings } from './agent-settings.tsx';
import type { ModelSection } from './agent-settings.tsx';
import { desktop } from './desktop.ts';
import { findProjectHost, normalizeProjectHostDestination, projectHostId } from './project-hosts.ts';
import type { ProjectHostEntry } from './project-hosts.ts';
import { Icon } from './workspace-chrome.tsx';
import './host-management.css';

export interface HostCheck {
  state: 'checking' | 'available' | 'unreachable';
  detail?: string;
  startedAt?: number;
  finishedAt?: number;
  durationMs?: number;
}

export function useHostChecks() {
  const [checks, setChecks] = useState<Record<string, HostCheck>>({});
  const pending = useRef(new Map<string, Promise<HostCheck>>());
  const verified = useCallback((host: ProjectHost) => {
    setChecks(previous => ({ ...previous, [projectHostId(host)]: { state: 'available' } }));
  }, []);
  const check = useCallback((host: ProjectHost): Promise<HostCheck> => {
    if (host.kind === 'local') return Promise.resolve(desktop?.projectDirectories ? { state: 'available' }
      : { state: 'unreachable', detail: '请在绑定目录的桌面客户端打开本机工程。' });
    const id = projectHostId(host);
    const active = pending.current.get(id);
    if (active) return active;
    const startedAt = Date.now();
    const start = performance.now();
    setChecks(previous => ({ ...previous, [id]: { state: 'checking', startedAt } }));
    const probe = api('/hosts/check', { ...json('POST', { destination: host.destination }), signal: AbortSignal.timeout(18_000) })
      .then<HostCheck>(() => ({ state: 'available' })).catch((cause: unknown): HostCheck => ({
      state: 'unreachable', detail: cause instanceof DOMException && cause.name === 'TimeoutError'
        ? '18 秒内未收到主机响应。' : describeError(cause),
    })).then(result => {
      const measured = { ...result, startedAt, finishedAt: Date.now(), durationMs: Math.round(performance.now() - start) };
      setChecks(previous => ({ ...previous, [id]: measured }));
      pending.current.delete(id);
      return measured;
    });
    pending.current.set(id, probe);
    return probe;
  }, []);
  return { checks, check, verified };
}

const checkLabels = { checking: '检测中…', available: '上次检测可用', unreachable: '上次检测失败' };

function CheckFeedback({ result }: { result?: HostCheck }) {
  const state = result?.startedAt !== undefined ? result.state : undefined;
  const finished = result?.finishedAt ? new Date(result.finishedAt) : undefined;
  const ms = result?.durationMs;
  return <div role="status" aria-atomic="true" className="host-check-feedback" data-state={state}>
    {state && <>
      <span className="check-symbol" aria-hidden="true"><Icon name={state === 'checking' ? 'refresh' : state === 'available' ? 'check' : 'close'} /></span>
      <div><strong>{state === 'checking' ? '正在检测 SSH 连接…' : state === 'available' ? 'SSH 连接成功' : 'SSH 连接失败'}</strong>
        {finished && ms !== undefined && <small><time dateTime={finished.toISOString()}>{finished.toLocaleString('zh-CN', {
          month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
        })}</time> · 耗时 {ms < 1000 ? ms + ' 毫秒' : (ms / 1000).toFixed(1) + ' 秒'}</small>}
        {result?.detail && <small className="host-check-detail">{result.detail}</small>}
      </div>
    </>}
  </div>;
}

interface HostEditor {
  entry?: ProjectHostEntry;
  name: string;
  destination: string;
}

export interface HostSettingsPage { hostId: string; section: ModelSection | 'overview' }

export function HostManagementDialog({ hosts, checks, check, save, remove, initialPage, onChanged, close }: {
  hosts: readonly ProjectHostEntry[];
  checks: Readonly<Record<string, HostCheck>>;
  check(host: ProjectHost): Promise<HostCheck>;
  save(destination: string, name: string, replacingId?: string): void;
  remove(id: string): void;
  initialPage?: HostSettingsPage;
  onChanged(): void;
  close(): void;
}) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const localAvailable = Boolean(desktop?.projectDirectories);
  const [query, setQuery] = useState('');
  const [editor, setEditor] = useState<HostEditor>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const search = query.trim().toLocaleLowerCase();
  const rows = hosts.filter(item => [item.name, item.host?.kind === 'ssh' ? item.host.destination : '']
    .some(value => value.toLocaleLowerCase().includes(search)));
  const [page, setPage] = useState(initialPage);
  const selected = page && findProjectHost(hosts, page.hostId);
  const runtimeHost = selected?.host?.kind === 'ssh' ? selected : findProjectHost(hosts, 'service');
  const runtime = runtimeHost?.name ?? location.host;
  const runtimeId = runtimeHost?.id ?? 'service';
  const address = selected?.host?.kind === 'local' ? '本机文件系统' : selected?.host?.destination ?? location.host;
  useEffect(() => { dialog.current?.showModal(); }, []);

  function edit(entry?: ProjectHostEntry) {
    setError('');
    setEditor({ entry, name: entry?.name ?? '', destination: entry?.host?.kind === 'ssh' ? entry.host.destination : '' });
  }

  async function submit() {
    if (!editor || saving) return;
    setSaving(true);
    setError('');
    try {
      const destination = normalizeProjectHostDestination(editor.destination);
      const host: ProjectHost = { kind: 'ssh', destination };
      const key = projectHostId(host);
      const existing = findProjectHost(hosts, key);
      if (existing && existing.id !== editor.entry?.id) throw new Error('此 SSH 主机已在列表中。');
      if (!editor.entry || key !== editor.entry.id) {
        const result = await check(host);
        if (result.state !== 'available') throw new Error(result.detail ?? '无法连接此主机。');
      }
      save(destination, editor.name, editor.entry?.id);
      setQuery(''); setPage({ hostId: key, section: 'overview' });
      setEditor(undefined);
    } catch (cause) { setError(describeError(cause)); }
    finally { setSaving(false); }
  }

  return <dialog ref={dialog} className={'agent-settings-dialog host-management-dialog' + (selected ? ' host-settings-open' : '')} aria-labelledby={titleId}
    onCancel={event => {
      event.preventDefault();
      if (!saving) { if (editor) setEditor(undefined); else if (page) setPage(undefined); else close(); }
    }}>
    <header className="agent-settings-title">
      <h2 id={titleId}>{selected && <button className="plain-icon host-back" type="button" disabled={saving} aria-label="返回主机列表" onClick={() => { setPage(undefined); setEditor(undefined); }}><Icon name="arrow" /></button>}
        <Icon name="hosts" />{selected?.name ?? '主机管理'}</h2>
      <button type="button" className="plain-icon" aria-label="关闭主机管理" disabled={saving} onClick={close}><Icon name="close" /></button>
    </header>
    {editor ? <form className="host-manager-content" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <h3>{editor.entry ? '主机设置' : '添加 SSH 主机'}</h3>
      <label className="field">主机名称
        <input autoFocus value={editor.name} placeholder="例如 渲染工作站" maxLength={80} disabled={saving}
          onChange={event => setEditor({ ...editor, name: event.target.value })} />
      </label>
      <label className="field">SSH 地址
        <input value={editor.destination} required placeholder="deployment_host 或 ssh://user@host:22" maxLength={512} disabled={saving}
          readOnly={Boolean(editor.entry?.projectCount)}
          spellCheck={false} autoComplete="off" autoCapitalize="none" onChange={event => setEditor({ ...editor, destination: event.target.value })} />
      </label>
      {editor.entry?.projectCount
        ? <small>已有 {editor.entry.projectCount} 个工程绑定到此地址。</small>
        : <small>使用 {findProjectHost(hosts, 'service')?.name ?? location.host} 上的 OpenSSH 配置和密钥。</small>}
      {error && <p className="error host-check-detail" role="alert">{error}</p>}
      <footer className="host-manager-actions">
        {editor.entry?.saved && <button type="button" className="host-forget" disabled={saving} onClick={() => {
          remove(editor.entry!.id);
          setEditor(undefined); setPage(undefined);
        }}>移出已保存</button>}
        <button type="button" disabled={saving} onClick={() => setEditor(undefined)}>取消</button>
        <button className="primary" disabled={saving || !editor.destination.trim()}>
          {saving ? '正在保存…' : editor.entry ? '保存设置' : '连接并保存'}
        </button>
      </footer>
    </form> : selected && page ? <div className="host-configuration">
      <nav aria-label="主机配置">
        {([['overview', 'hosts', '概览'], ['providers', 'agent', 'Agent Providers'], ['services', 'chip', '服务模型']] as const)
          .map(([section, icon, name]) => <button type="button" key={section} aria-current={page.section === section ? 'page' : undefined}
            onClick={() => setPage({ hostId: section === 'overview' ? selected.id : runtimeId, section })}><Icon name={icon} />{name}</button>)}
      </nav>
      <section className="host-configuration-page">
        <h3>{page.section === 'overview' ? '主机概览' : page.section === 'providers' ? 'Agent Providers' : '服务模型'}</h3>
        {page.section === 'overview' ? <>
          <dl className="host-facts">
            <div><dt>连接方式</dt><dd>{selected.host?.kind === 'ssh' ? 'SSH' : selected.host ? '本机目录' : '工作区连接'}</dd></div>
            <div><dt>{selected.host?.kind === 'local' ? '文件位置' : '地址'}</dt><dd>{address}</dd></div>
            <div><dt>模型执行主机</dt><dd>{runtime}</dd></div>
            <div><dt>工程</dt><dd>{selected.projectCount}</dd></div>
          </dl>
          {selected.host?.kind === 'ssh' && <><CheckFeedback result={checks[selected.id]} /><div className="host-manager-actions">
            <button disabled={checks[selected.id]?.state === 'checking'} onClick={() => selected.host && void check(selected.host)}>
              {checks[selected.id]?.state === 'checking' ? '正在检测…' : checks[selected.id]?.state === 'unreachable' ? '重新检测' : '检测连接'}</button>
            <button type="button" onClick={() => edit(selected)}><Icon name="edit" />编辑主机</button>
          </div></>}
        </> : <>
          <small className="host-settings-runtime"><Icon name="hosts" />执行主机 · {runtime}</small>
          <HostModelSettings key={runtimeId + ':' + page.section} hostId={runtimeId} section={page.section} onChanged={onChanged} />
        </>}
      </section>
    </div> : <div className="host-manager-content">
      <div className="host-manager-tools">
        <input type="search" aria-label="搜索主机" placeholder="搜索主机…" value={query} onChange={event => setQuery(event.target.value)} />
        <button type="button" className="primary" onClick={() => edit()}><Icon name="plus" />添加主机</button>
      </div>
      <div className="host-manager-list">
        {rows.map(entry => {
          const host = entry.host;
          const status = checks[entry.id];
          const connectedBackend = !host || entry.aliasIds?.includes('service');
          const label = host?.kind === 'local' ? (localAvailable ? '本机可用' : '需 Windows 客户端')
            : status ? checkLabels[status.state] : connectedBackend ? '已连接' : '未检测';
          const state = host?.kind === 'local' ? (localAvailable ? 'available' : undefined)
            : status?.state ?? (connectedBackend ? 'available' : undefined);
          return <section className="host-manager-row" key={entry.id} aria-label={entry.name}>
            <span className="host-manager-icon"><Icon name={host?.kind === 'local' ? 'monitor' : 'hosts'} /></span>
            <div className="host-manager-info">
              <strong className="truncate" title={entry.name}>{entry.name}</strong>
              {host?.kind === 'ssh' && host.destination !== entry.name && <code className="truncate" title={host.destination}>{host.destination}</code>}
              <small className="host-manager-status" aria-live="polite">
                {status?.startedAt === undefined && <><i data-state={state} aria-hidden="true" />
                  <span>{label}</span><span aria-hidden="true">·</span></>}<span>{entry.projectCount} 个工程</span>
                {host?.kind === 'ssh' && !entry.saved && entry.projectCount > 0 && !entry.aliasIds?.includes('service') && <><span aria-hidden="true">·</span><span>来自工程</span></>}
              </small>
              <CheckFeedback result={status} />
              {status?.startedAt === undefined && status?.detail && <small className="error host-check-detail">{status.detail}</small>}
            </div>
            <div className="host-row-actions">
              {host?.kind === 'ssh' && <button type="button" className="plain-icon" title="检测连接" aria-label={'检测 ' + entry.name + ' 的连接'}
                disabled={status?.state === 'checking'} onClick={() => void check(host)}><Icon name="refresh" /></button>}
              <button type="button" className="plain-icon" title="主机设置" aria-label={entry.name + ' 的主机设置'}
                onClick={() => setPage({ hostId: entry.id, section: 'overview' })}><Icon name="settings" /></button>
            </div>
          </section>;
        })}
        {!rows.length && <p className="host-manager-empty" role="status">没有匹配的主机。</p>}
      </div>
    </div>}
  </dialog>;
}
