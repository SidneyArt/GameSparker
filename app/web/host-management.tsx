import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { ProjectHost } from '../shared/contracts.ts';
import { describeError } from './api.ts';
import { desktop } from './desktop.ts';
import { normalizeProjectHostDestination, projectHostId } from './project-hosts.ts';
import type { ProjectHostEntry } from './project-hosts.ts';
import { Icon } from './workspace-chrome.tsx';
import './host-management.css';

export interface HostCheck {
  state: 'checking' | 'available' | 'unreachable';
  detail?: string;
}

export function useHostChecks() {
  const [checks, setChecks] = useState<Record<string, HostCheck>>({});
  const pending = useRef(new Map<string, Promise<HostCheck>>());
  const verified = useCallback((host: ProjectHost) => {
    setChecks(previous => ({ ...previous, [projectHostId(host)]: { state: 'available' } }));
  }, []);
  const check = useCallback((host: ProjectHost): Promise<HostCheck> => {
    const bridge = desktop?.projectDirectories;
    if (!bridge) return Promise.resolve({ state: 'unreachable', detail: '请在 Windows 客户端检测连接。' });
    if (host.kind === 'local') return Promise.resolve({ state: 'available' });
    const id = projectHostId(host);
    const active = pending.current.get(id);
    if (active) return active;
    setChecks(previous => ({ ...previous, [id]: { state: 'checking' } }));
    const probe = bridge.browse(host).then<HostCheck>(() => ({ state: 'available' })).catch((cause: unknown): HostCheck => ({
      state: 'unreachable', detail: describeError(cause),
    })).then(result => {
      setChecks(previous => ({ ...previous, [id]: result }));
      pending.current.delete(id);
      return result;
    });
    pending.current.set(id, probe);
    return probe;
  }, []);
  return { checks, check, verified };
}

const checkLabels = { checking: '检测中…', available: '上次检测可用', unreachable: '上次检测失败' };

interface HostEditor {
  entry?: ProjectHostEntry;
  name: string;
  destination: string;
}

export function HostManagementDialog({ hosts, checks, check, save, remove, configureAgent, close }: {
  hosts: readonly ProjectHostEntry[];
  checks: Readonly<Record<string, HostCheck>>;
  check(host: ProjectHost): Promise<HostCheck>;
  save(destination: string, name: string, replacingId?: string): void;
  remove(id: string): void;
  configureAgent?(hostId: string): void;
  close(): void;
}) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const canConnect = Boolean(desktop?.projectDirectories);
  const [query, setQuery] = useState('');
  const [editor, setEditor] = useState<HostEditor>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const search = query.trim().toLocaleLowerCase();
  const rows = hosts.filter(item => item.host && [item.name, item.host.kind === 'ssh' ? item.host.destination : '本机']
    .some(value => value.toLocaleLowerCase().includes(search)));
  const workspaceProjects = hosts.find(item => item.host === null);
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
      const existing = hosts.find(item => item.id === key);
      if (existing && existing.id !== editor.entry?.id) throw new Error('此 SSH 主机已在列表中。');
      if (!editor.entry || key !== editor.entry.id) {
        const result = await check(host);
        if (result.state !== 'available') throw new Error(result.detail ?? '无法连接此主机。');
      }
      save(destination, editor.name, editor.entry?.id);
      setQuery('');
      setEditor(undefined);
    } catch (cause) { setError(describeError(cause)); }
    finally { setSaving(false); }
  }

  return <dialog ref={dialog} className="agent-settings-dialog host-management-dialog" aria-labelledby={titleId}
    onCancel={event => {
      event.preventDefault();
      if (!saving) { if (editor) setEditor(undefined); else close(); }
    }}>
    <header className="agent-settings-title">
      <h2 id={titleId}><Icon name="hosts" />主机管理</h2>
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
          readOnly={Boolean(editor.entry?.projectCount) || !canConnect}
          spellCheck={false} autoComplete="off" autoCapitalize="none" onChange={event => setEditor({ ...editor, destination: event.target.value })} />
      </label>
      {editor.entry?.projectCount
        ? <small>已有 {editor.entry.projectCount} 个工程绑定到此地址。</small>
        : <small>使用本机 OpenSSH 配置和密钥。首次连接请先在终端验证主机指纹。</small>}
      {error && <p className="error host-check-detail" role="alert">{error}</p>}
      <footer className="host-manager-actions">
        {editor.entry?.saved && <button type="button" className="host-forget" disabled={saving} onClick={() => {
          remove(editor.entry!.id);
          setEditor(undefined);
        }}>移出已保存</button>}
        <button type="button" disabled={saving} onClick={() => setEditor(undefined)}>取消</button>
        <button className="primary" disabled={saving || !editor.destination.trim()}>
          {saving ? '正在保存…' : editor.entry ? '保存设置' : '连接并保存'}
        </button>
      </footer>
    </form> : <div className="host-manager-content">
      <section className="host-manager-service" aria-label="工作区服务">
        <span className="host-manager-icon"><Icon name="database" /></span>
        <div className="host-manager-info">
          <strong>工作区服务</strong>
          <code className="truncate" title={location.origin}>{location.origin}</code>
          <small>提供项目列表、素材库和会话</small>
        </div>
      </section>
      <h3 className="host-manager-section-title">工程目录主机</h3>
      <div className="host-manager-tools">
        <input type="search" aria-label="搜索主机" placeholder="搜索主机…" value={query} onChange={event => setQuery(event.target.value)} />
        <button type="button" className="primary" disabled={!canConnect} onClick={() => edit()}><Icon name="plus" />添加主机</button>
      </div>
      {!canConnect && <small>请在 Windows 客户端添加主机或检测连接。</small>}
      <div className="host-manager-list">
        {rows.map(entry => {
          const host = entry.host;
          if (!host) return null;
          const status = checks[entry.id];
          const label = host.kind === 'local' ? (canConnect ? '本机可用' : '需 Windows 客户端')
            : status ? checkLabels[status.state] : '未检测';
          return <section className="host-manager-row" key={entry.id} aria-label={entry.name}>
            <span className="host-manager-icon"><Icon name={host.kind === 'local' ? 'monitor' : 'hosts'} /></span>
            <div className="host-manager-info">
              <strong className="truncate" title={entry.name}>{entry.name}</strong>
              {host.kind === 'ssh' && <code className="truncate" title={host.destination}>{host.destination}</code>}
              <small className="host-manager-status" aria-live="polite">
                <i data-state={host.kind === 'local' && canConnect ? 'available' : status?.state} aria-hidden="true" />
                <span>{label}</span><span aria-hidden="true">·</span><span>{entry.projectCount} 个工程</span>
                {host.kind === 'ssh' && !entry.saved && <><span aria-hidden="true">·</span><span>来自工程</span></>}
              </small>
              {status?.detail && <small className="error host-check-detail">{status.detail}</small>}
            </div>
            {host.kind === 'ssh' && <div className="host-row-actions">
              <button type="button" className="plain-icon" title="检测连接" aria-label={'检测 ' + entry.name + ' 的连接'}
                disabled={!canConnect || status?.state === 'checking'} onClick={() => void check(host)}><Icon name="refresh" /></button>
              {configureAgent && entry.projectCount > 0 && <button type="button" className="plain-icon"
                title="模型设置" aria-label={entry.name + ' 的模型设置'} onClick={() => configureAgent(entry.id)}><Icon name="chip" /></button>}
              <button type="button" className="plain-icon" title="主机设置" aria-label={entry.name + ' 的主机设置'}
                onClick={() => edit(entry)}><Icon name="settings" /></button>
            </div>}
          </section>;
        })}
        {!rows.length && <p className="host-manager-empty" role="status">没有匹配的主机。</p>}
      </div>
      {!!workspaceProjects?.projectCount && <small>工作区工程 · {workspaceProjects.projectCount} 个项目未显示目录</small>}
    </div>}
  </dialog>;
}
