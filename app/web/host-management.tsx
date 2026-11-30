import { getLanguage, uiText } from './language.ts';
import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import type { AgentFollowupMode, Project, ProjectHost } from '../shared/contracts.ts';
import { api, describeError, json } from './api.ts';
import { HostModelSettings } from './agent-settings.tsx';
import type { ModelSection } from './agent-settings.tsx';
import { HostSkillsSettings } from './host-skills-settings.tsx';
import { HostMcpSettings } from './host-mcp-settings.tsx';
import { desktop } from './desktop.ts';
import { HostLogo, HostLogoEditor } from './host-logo.tsx';
import type { HostAppearance } from './project-hosts.ts';
import type { ThemePreference } from './desktop.ts';
import type { Language } from './language.ts';
import { defaultFonts, fontSizes, type FontPreferences } from './font-preferences.ts';
import { NotificationSettings } from './notification-settings.tsx';
import { PluginManagement } from './plugin-management.tsx';
import { findProjectHost, normalizeProjectHostDestination, projectHostId, projectHostName } from './project-hosts.ts';
import type { ProjectHostEntry } from './project-hosts.ts';
import { Icon } from './workspace-chrome.tsx';
import './host-management.css';

export interface HostCheck {
  state: 'checking' | 'available' | 'unreachable';
  detail?: string;
  hostname?: string;
  startedAt?: number;
  finishedAt?: number;
  durationMs?: number;
  workspaceError?: string;
  projects?: { id: string; name: string; createdAt: string }[];
}

export function useHostChecks() {
  const [checks, setChecks] = useState<Record<string, HostCheck>>({});
  const pending = useRef(new Map<string, Promise<HostCheck>>());
  const verified = useCallback((host: ProjectHost) => {
    setChecks(previous => ({ ...previous, [projectHostId(host)]: { ...previous[projectHostId(host)], state: 'available' } }));
  }, []);
  const check = useCallback((host: ProjectHost): Promise<HostCheck> => {
    if (host.kind === 'local') return Promise.resolve(desktop?.projectDirectories ? { state: 'available' }
      : { state: 'unreachable', detail: '请在绑定目录的桌面客户端打开本机工程。' });
    const id = projectHostId(host);
    const active = pending.current.get(id);
    if (active) return active;
    const startedAt = Date.now();
    const start = performance.now();
    setChecks(previous => ({ ...previous, [id]: { ...previous[id], state: 'checking', startedAt } }));
    const probe = api<{ hostname?: string }>('/hosts/check', { ...json('POST', { destination: host.destination }), signal: AbortSignal.timeout(18_000) })
      .then(async ({ hostname }): Promise<HostCheck> => {
        if (!desktop?.sshWorkspaces) return { state: 'available', hostname };
        try {
          const catalog = await desktop.sshWorkspaces.catalog(host.destination);
          return { state: 'available', hostname: catalog.hostname, projects: catalog.projects };
        } catch (error) {
          return { state: 'available', hostname, workspaceError: describeError(error) };
        }
      }).catch((cause: unknown): HostCheck => ({
      state: 'unreachable', detail: cause instanceof DOMException && cause.name === 'TimeoutError'
        ? '18 秒内未收到主机响应。' : describeError(cause),
    })).then(result => {
      const measured = { ...result, startedAt, finishedAt: Date.now(), durationMs: Math.round(performance.now() - start) };
      setChecks(previous => ({ ...previous, [id]: { ...measured, hostname: measured.hostname ?? previous[id]?.hostname } }));
      pending.current.delete(id);
      return measured;
    });
    pending.current.set(id, probe);
    return probe;
  }, []);
  return { checks, check, verified };
}

const checkLabels = { checking: '检测中…', available: '连接成功', unreachable: '连接失败' };

function CheckFeedback({ result, destination }: { result?: HostCheck; destination?: string }) {
  const state = result?.startedAt !== undefined ? result.state : undefined;
  const finished = result?.finishedAt ? new Date(result.finishedAt) : undefined;
  const ms = result?.durationMs;
  return <div role="status" aria-atomic="true" className="host-check-feedback" data-state={state}>
    {state && <>
      <span className="check-symbol" aria-hidden="true"><Icon name={state === 'checking' ? 'refresh' : state === 'available' ? 'check' : 'close'} /></span>
      <div><div className="host-check-heading"><strong>{state === 'checking' ? uiText("正在检测 SSH 连接…") : state === 'available' ? uiText("SSH 连接成功") : uiText("SSH 连接失败")}</strong>
        {destination && <code>{destination}</code>}</div>
        {finished && ms !== undefined && <small><time dateTime={finished.toISOString()}>{finished.toLocaleString(getLanguage(), {
          month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
        })}</time>{" " + uiText("· 耗时") + " "}{ms < 1000 ? ms + uiText(" 毫秒") : (ms / 1000).toFixed(1) + uiText(" 秒")}</small>}
        {result?.workspaceError && <small className="host-check-detail">{uiText(result.workspaceError)}</small>}
        {result?.detail && <small className="host-check-detail">{uiText(result.detail)}</small>}
      </div>
    </>}
  </div>;
}

interface HostEditor {
  password?: string;
  reveal?: boolean;
  entry?: ProjectHostEntry;
  name: string;
  destination: string;
  hostKey?: string;
}

export interface HostSettingsPage { hostId: string; section: ModelSection | 'overview' | 'skills' | 'plugins' | 'mcp' }
export type AppSettingsSection = 'hosts' | 'appearance' | 'notifications' | 'agent';

const hostSettingsPages = [
  ['overview', 'list', '概览'],
  ['providers', 'agent', '智能体供应商'],
  ['skills', 'spark', '技能管理'],
  ['plugins', 'plug', '插件管理'],
  ['mcp', 'link', 'MCP 管理'],
  ['services', 'chip', '服务模型'],
  ['generation', 'spark', '资源生成模型'],
] as const;

export function HostManagementDialog({ saveAppearance, browseHost, hosts, checks, check, save, saveStudio, remove, initialPage, initialSection, canManage, desktopPresentation, theme, onTheme, language, onLanguage,
  fonts, onFonts, followupMode, onFollowupMode, project, updateProject, onChanged, embedded, backLabel, localHostname, openGuide, close }: {
  hosts: readonly ProjectHostEntry[];
  saveAppearance(id: string, value: HostAppearance): void;
  browseHost(destination: string): void;
  checks: Readonly<Record<string, HostCheck>>;
  check(host: ProjectHost): Promise<HostCheck>;
  save(destination: string, name: string, replacingId?: string): void;
  saveStudio?(input: { destination: string; name: string; hostKey?: string }): Promise<string>;
  remove(id: string): void | Promise<void>;
  initialPage?: HostSettingsPage;
  initialSection?: AppSettingsSection;
  canManage: boolean;
  desktopPresentation?: boolean;
  theme: ThemePreference;
  onTheme(value: ThemePreference): void;
  language: Language;
  onLanguage(value: Language): void;
  fonts: FontPreferences;
  onFonts(value: FontPreferences): void;
  followupMode: AgentFollowupMode;
  onFollowupMode(value: AgentFollowupMode): void;
  project?: Project;
  updateProject(project: Project): void;
  onChanged(): void;
  embedded: boolean;
  backLabel: string;
  localHostname?: string;
  openGuide?(): void;
  close(): void;
}) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const settingsPage = useRef<HTMLElement>(null);
  const localAvailable = Boolean(desktop?.projectDirectories);
  const studio = Boolean(desktopPresentation);
  const visibleHosts = hosts;
  const [query, setQuery] = useState('');
  const [editor, setEditor] = useState<HostEditor>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [publicKey, setPublicKey] = useState('');
  const search = query.trim().toLocaleLowerCase();
  const machineName = (entry: ProjectHostEntry) => entry.host?.kind === 'local' ? localHostname : entry.hostname || checks[entry.id]?.hostname;
  const rows = visibleHosts.filter(item => [machineName(item) ?? '', projectHostName(item), item.name, item.host?.kind === 'ssh' ? item.host.destination : '']
    .some(value => value.toLocaleLowerCase().includes(search)));
  const canOpenPage = (value: HostSettingsPage) => value.section === 'overview' || canManage
    && (!studio || value.hostId === 'service' || value.hostId.startsWith('ssh:'));
  const firstPage = initialPage && canOpenPage(initialPage) ? initialPage : undefined;
  const [requestedPage, setPage] = useState(firstPage);
  const page = requestedPage && canOpenPage(requestedPage) ? requestedPage : undefined;
  const [section, setSection] = useState<AppSettingsSection | undefined>(initialSection ?? (firstPage ? undefined : 'hosts'));
  const selected = (page && findProjectHost(visibleHosts, page.hostId)) ?? visibleHosts[0];
  const localAgent = selected?.host?.kind === 'local' && (!page || ['overview', 'providers', 'skills', 'plugins', 'mcp'].includes(page.section));
  const runtimeHost = localAgent || selected?.host?.kind === 'ssh' ? selected : findProjectHost(visibleHosts, 'service');
  const runtime = runtimeHost ? machineName(runtimeHost) || projectHostName(runtimeHost) : location.host;
  const runtimeId = !localAgent && selected?.host?.kind !== 'ssh' ? 'service' : runtimeHost?.id ?? 'service';
  const address = selected?.host?.kind === 'local' ? '本机文件系统' : selected?.host?.destination ?? location.host;
  useLayoutEffect(() => {
    if (embedded) settingsPage.current?.focus({ preventScroll: true });
    else dialog.current?.showModal();
  }, [embedded]);

  function dismiss() {
    if (saving) return;
    if (editor) setEditor(undefined);
    else close();
  }

  function go(next: AppSettingsSection | HostSettingsPage) {
    if (typeof next !== 'string' && !canOpenPage(next)) return;
    setEditor(undefined); setError('');
    if (typeof next === 'string') setSection(next);
    else { setPage(next); setSection(undefined); }
  }

  function edit(entry?: ProjectHostEntry) {
    setError('');
    setEditor({ entry, name: entry?.name ?? '', destination: entry?.host?.kind === 'ssh' ? entry.host.destination : '' });
    if (studio && !publicKey) void api<{ publicKey: string }>('/hosts/ssh-key')
      .then(result => setPublicKey(result.publicKey)).catch(cause => setError(describeError(cause)));
  }

  async function submit() {
    if (!editor || saving) return;
    setSaving(true);
    setError('');
    try {
      if (saveStudio) {
        const hostId = await saveStudio({ destination: editor.destination, name: editor.name, hostKey: editor.hostKey?.trim() || undefined });
        setQuery(''); go({ hostId, section: 'overview' });
        return;
      }
      const destination = normalizeProjectHostDestination(editor.destination);
      const host: ProjectHost = { kind: 'ssh', destination };
      const key = projectHostId(host);
      const existing = findProjectHost(hosts, key);
      if (existing && existing.id !== editor.entry?.id) throw new Error('此 SSH 主机已在列表中。');
      const changedHost = !editor.entry || key !== editor.entry.id;
      if (desktop?.sshWorkspaces?.connect && editor.password) {
        await desktop.sshWorkspaces.connect(destination, editor.password);
      }
      if (changedHost || editor.password !== undefined) {
        const result = await check(host);
        if (result.state !== 'available') throw new Error(result.detail ?? '无法连接此主机。');
      }
      save(destination, editor.name, editor.entry?.id);
      setQuery(''); go({ hostId: key, section: 'overview' });
    } catch (cause) { setError(describeError(cause)); }
    finally { setSaving(false); }
  }

  async function forget(id: string) {
    setError('');
    setSaving(true);
    try { await remove(id); setPage(undefined); go('hosts'); }
    catch (cause) { setError(describeError(cause)); }
    finally { setSaving(false); }
  }

  const pageTitle = page?.section !== 'overview' && hostSettingsPages.find(([id]) => id === page?.section)?.[2];
  const title = editor ? uiText(editor.entry ? '编辑主机' : '添加 SSH 主机')
    : section === 'hosts' ? uiText('主机管理') : section === 'appearance' ? uiText('外观') : section === 'notifications' ? uiText('通知')
    : section === 'agent' ? uiText('Agent 会话')
    : pageTitle ? uiText(pageTitle) : selected ? machineName(selected) || projectHostName(selected) : uiText('主机概览');
  const modelPage = !section && !editor && page && page.section !== 'overview';
  const content = <>
    <header className="settings-bar">
      <div className="settings-back"><button type="button" disabled={saving} title={backLabel} onClick={close}>
        <Icon name="arrow" /><span className="truncate">{backLabel}</span>
      </button></div>
    </header>
    <aside className="settings-sidebar">
      <nav aria-label={uiText("设置导航")}>
        <div className="settings-nav-group" role="group" aria-label={uiText("应用")}>
          <h3>{uiText("应用")}</h3>
          {([['appearance', 'sun', '外观'], ['notifications', 'bell', '通知'], ['agent', 'agent', 'Agent 会话']] as const).map(([id, icon, label]) =>
            <button key={id} disabled={saving} aria-current={section === id ? 'page' : undefined} onClick={() => go(id)}><Icon name={icon} />{uiText(label)}</button>)}
          {(canManage || desktopPresentation) && <button disabled={saving} aria-current={section === 'hosts' ? 'page' : undefined}
            onClick={() => go('hosts')}><Icon name="hosts" />{uiText("主机管理")}</button>
          }
          {openGuide && <button disabled={saving} type="button" aria-haspopup="dialog" onClick={openGuide}>
            <Icon name="spark" />{uiText('新手引导')}
          </button>}
        </div>
        {(canManage || desktopPresentation) && selected && <div className="settings-nav-group settings-host-nav" role="group" aria-label={uiText("主机配置")}>
          <h3>{uiText("主机配置")}</h3>
          <label className="settings-host-picker"><HostLogo host={selected} />
            <select aria-label={uiText("配置主机")} value={selected.id} disabled={saving || !canManage}
              onChange={event => {
                const hostId = event.target.value;
                const next = { hostId, section: page?.section ?? 'overview' } satisfies HostSettingsPage;
                go(canOpenPage(next) ? next : { hostId, section: 'overview' });
              }}>
              {visibleHosts.map(host => {
                const status = checks[host.id];
                const hostname = machineName(host);
                const label = hostname || (status?.state === 'checking' ? uiText('正在读取主机名…') : uiText('主机名未知'));
                return <option key={host.id} value={host.id}>{hostname ? label : label + ' · ' + projectHostName(host)}</option>;
              })}</select></label>
          {hostSettingsPages.map(([tab, icon, label]) =>
            <button key={tab} disabled={saving || !canOpenPage({ hostId: selected.id, section: tab })}
              aria-current={!section && !editor && page?.section === tab ? 'page' : undefined}
              onClick={() => go({ hostId: selected.id, section: tab })}><Icon name={icon} />{uiText(label)}</button>)}
        </div>}
      </nav>
    </aside>
    <section className="settings-scroll" key={editor ? 'editor' : section ?? page?.section}>
      <div className="settings-content">
      <header className="settings-page-heading">
        <h2 id={titleId}>{title}</h2>
        {modelPage && <div className="host-settings-runtime"><Icon name={localAgent ? 'monitor' : 'hosts'} /><span>{uiText(studio && runtimeHost?.host?.kind === 'ssh' ? '配置主机' : '执行主机')}</span>
          <strong className="truncate" title={runtime}>{runtime}</strong></div>}
      </header>
      {modelPage && studio && runtimeHost?.host?.kind === 'ssh' && page.section !== 'skills' && page.section !== 'plugins' &&
        <p className="muted">{uiText('仅监听 SSH 主机本机的 HTTP 模型可填写 http://ssh.localhost:端口，保留原 API 路径。')}</p>}
    {section === 'agent' ? <section aria-labelledby={`${titleId}-sending`}>
        <h3 className="settings-section-title" id={`${titleId}-sending`}>{uiText('发送')}</h3>
        <div className="settings-group">
          <div className="settings-row"><div>
            <label htmlFor="settings-agent-followup">{uiText('运行中默认发送方式')}</label>
            <small>{uiText('引导发送到当前轮次，排队在本轮结束后发送。')}</small>
          </div><select id="settings-agent-followup" value={followupMode}
            onChange={event => onFollowupMode(event.target.value === 'queue' ? 'queue' : 'steer')}>
            <option value="steer">{uiText('引导')}</option>
            <option value="queue">{uiText('排队')}</option>
          </select></div>
        </div>
      </section>
      : section === 'notifications' ? <NotificationSettings /> : section === 'appearance' ? <><section aria-labelledby={`${titleId}-display`}>
      <h3 className="settings-section-title" id={`${titleId}-display`}>{uiText("显示与语言")}</h3>
      <div className="settings-group">
        <div className="settings-row"><label htmlFor="settings-theme">{uiText("颜色主题")}</label><select id="settings-theme" value={theme} onChange={event => onTheme(event.target.value as ThemePreference)}>
          <option value="system">{uiText("跟随系统")}</option><option value="light">{uiText("浅色")}</option><option value="dark">{uiText("深色")}</option></select></div>
        <div className="settings-row"><label htmlFor="settings-language">{uiText("语言")}</label>
          <select id="settings-language" value={language} onChange={event => onLanguage(event.target.value === 'en' ? 'en' : 'zh-CN')}>
            <option value="zh-CN" lang="zh-CN">中文</option><option value="en" lang="en">English</option>
          </select>
        </div>
      </div>
    </section><section className="settings-font-section" aria-labelledby={`${titleId}-font`}>
      <h3 className="settings-section-title" id={`${titleId}-font`}>{uiText('字号')}</h3>
      <div className="settings-group">
        {([['general', '常规内容字号'], ['agent', 'Agent 内容字号'], ['markdown', 'Markdown 预览字号']] as const).map(([kind, label]) => <div className="settings-row" key={kind}>
          <label htmlFor={'settings-font-' + kind}>{uiText(label)}</label>
          <select id={'settings-font-' + kind} data-wheel-reverse="" value={fonts[kind] ?? ''} onChange={event => {
            onFonts({ ...fonts, [kind]: event.target.value === '' ? null : Number(event.target.value) });
          }}>
            {kind === 'markdown' && <option value="">{uiText('跟随常规字号')}</option>}
            {fontSizes[kind].map(size => <option key={size} value={size}>
              {size === defaultFonts[kind] ? uiText('{0} px（默认）', size) : size + ' px'}
            </option>)}
          </select>
        </div>)}
      </div>
    </section></> : editor ? <form className="host-manager-content" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <label className="field">{uiText("主机名称")}<input autoFocus value={editor.name} placeholder={uiText("例如 渲染工作站")} maxLength={80} disabled={saving}
          onChange={event => setEditor({ ...editor, name: event.target.value })} />
      </label>
      <label className="field">{uiText("SSH 地址")}<input value={editor.destination} required placeholder={uiText("render-host 或 ssh://user@host:22")} maxLength={512} disabled={saving}
          readOnly={Boolean(editor.entry && (studio || editor.entry.projectCount))}
          spellCheck={false} autoComplete="off" autoCapitalize="none" onChange={event => setEditor({ ...editor, destination: event.target.value })} />
      </label>
      {studio && <>
        <label className="field">{uiText('SSH 主机指纹或公钥')}<input value={editor.hostKey ?? ''} required={!editor.entry} maxLength={4500}
          placeholder={editor.entry ? uiText('留空保留已保存的指纹') : 'SHA256:…'} spellCheck={false} disabled={saving}
          onChange={event => setEditor({ ...editor, hostKey: event.target.value })} /></label>
        <label className="field">{uiText('网页工作区 SSH 公钥')}
          <textarea rows={2} readOnly value={publicKey} onFocus={event => event.currentTarget.select()} />
          <small>{uiText('将此公钥添加到远程账户的 authorized_keys，并在远程主机安装 Python 3。')}</small>
        </label>
      </>}
      {!studio && desktop?.sshWorkspaces?.connect && <label className="field">{uiText("工作区服务密码")}
        <span className="host-password-field"><input type={editor.reveal ? "text" : "password"} autoComplete="new-password"
          placeholder={uiText(editor.entry ? "留空保留已保存的密码" : "可选")} value={editor.password ?? ""} maxLength={1024} disabled={saving}
          onChange={e => setEditor({ ...editor, password: e.target.value || undefined })} />
          <button type="button" aria-pressed={!!editor.reveal} aria-label={uiText(editor.reveal ? "隐藏密码" : "显示密码")}
            onClick={() => setEditor({ ...editor, reveal: !editor.reveal })}><Icon name="eye" /></button>
        </span>
      </label>}
      {editor.entry?.projectCount ? <p className="settings-note">{uiText("已有") + " "}{editor.entry.projectCount}{" " + uiText("个工程绑定到此地址。")}</p>
        : null}
      {error && <p className="error host-check-detail" role="alert">{uiText(error)}</p>}
      <footer className="host-manager-actions">
        {editor.entry?.saved && <button type="button" className="host-forget" disabled={saving} onClick={() => void forget(editor.entry!.id)}>{uiText("移出已保存")}</button>}
        <button type="button" disabled={saving} onClick={() => setEditor(undefined)}>{uiText("取消")}</button>
        <button className="primary" disabled={saving || !editor.destination.trim()}>
          {saving ? uiText("正在保存…") : editor.entry ? uiText("保存设置") : uiText("连接并保存")}
        </button>
      </footer>
    </form> : section !== 'hosts' && selected && page ? <section className="host-configuration-page">
        {page.section === 'overview' ? <>
          <h3 className="settings-section-title">{uiText("连接信息")}</h3>
          <HostLogoEditor key={selected.id} host={selected} label={uiText("更换主机图标")}
            save={canManage ? value => saveAppearance(selected.id, value) : undefined} />
          <dl className="host-facts">
            <div><dt>{uiText("连接方式")}</dt><dd>{selected.host?.kind === 'ssh' ? 'SSH' : selected.host ? uiText("本机目录") : uiText("工作区连接")}</dd></div>
            <div><dt>{selected.host?.kind === 'local' ? uiText("文件位置") : uiText("地址")}</dt><dd>{selected.host?.kind === 'local' ? uiText(address) : address}</dd></div>
            <div><dt>{uiText("Agent 执行主机")}</dt><dd>{runtime}</dd></div>
            <div><dt>{uiText("工程")}</dt><dd>{checks[selected.id]?.workspaceError && !selected.projectCount ? '—' : selected.projectCount}</dd></div>
          </dl>
          {selected.host?.kind === 'ssh' && <><CheckFeedback result={checks[selected.id]} destination={selected.host.destination} /><div className="host-manager-actions">
            <button disabled={checks[selected.id]?.state === 'checking'} onClick={() => selected.host && void check(selected.host)}>
              {checks[selected.id]?.state === 'checking' ? uiText("正在检测…") : checks[selected.id]?.state === 'unreachable' ? uiText("重新检测") : uiText("检测连接")}</button>
            {(studio || desktop?.sshWorkspaces && checks[selected.id]?.projects) && <button onClick={() => {
              if (selected.host?.kind === 'ssh') browseHost(selected.host.destination);
            }}>{uiText('查看主机工程')}</button>}
            {error && <small role="alert">{error}</small>}
            <button type="button" onClick={() => edit(selected)}><Icon name="edit" />{uiText("编辑主机")}</button>
          </div></>}
        </> : page.section === 'plugins' ? <PluginManagement key={selected.id} host={selected} project={project} hosted={studio}
          updateProject={updateProject} onHostChanged={onChanged} onSaving={setSaving} />
          : page.section === 'skills' ? <HostSkillsSettings key={runtimeId} hostId={runtimeId} onChanged={onChanged} />
          : page.section === 'mcp' ? <HostMcpSettings key={runtimeId} hostId={runtimeId} onChanged={onChanged} />
          : <HostModelSettings key={runtimeId + ':' + page.section} hostId={runtimeId} section={page.section} onChanged={onChanged} />}
      </section>
     : <div className="host-manager-content">
      <div className="host-manager-tools">
        <label className="host-manager-search"><Icon name="search" />
          <input type="search" aria-label={uiText("搜索主机")} placeholder={uiText("搜索主机…")} value={query} onChange={event => setQuery(event.target.value)} />
        </label>
        <button type="button" disabled={!canManage} onClick={() => edit()}><Icon name="plus" />{uiText("添加主机")}</button>
      </div>
      <div className="host-manager-list">
        <div className="host-manager-columns" aria-hidden="true"><span>{uiText("图标")}</span><span>{uiText("主机")}</span><span>{uiText("状态")}</span><span>{uiText("工程")}</span></div>
        {rows.map(entry => {
          const host = entry.host;
          const status = checks[entry.id];
          const connectedBackend = !host || entry.aliasIds?.includes('service');
          const label = host?.kind === 'local' ? (localAvailable ? '本机可用' : '需 Windows 客户端')
            : status ? checkLabels[status.state] : connectedBackend ? '已连接' : '未检测';
          const state = host?.kind === 'local' ? (localAvailable ? 'available' : undefined)
            : status?.state ?? (connectedBackend ? 'available' : undefined);
          const name = machineName(entry) || projectHostName(entry);
          return <section className="host-manager-row" key={entry.id} aria-label={name}>
            <HostLogoEditor host={entry} save={canManage ? value => saveAppearance(entry.id, value) : undefined} />
            <div className="host-manager-identity">
              <div className="host-manager-info">
                <strong className="truncate" title={name}>{name}</strong>
                {host?.kind === 'ssh' && host.destination !== name && <code className="truncate" title={host.destination}>{host.destination}</code>}
              </div>
            </div>
            <small className="host-manager-status" data-state={state} role="status" aria-atomic="true" title={status?.detail ? uiText(status.detail) : undefined}>
              <i aria-hidden="true" />
              <span>{uiText(label)}{status?.durationMs !== undefined && <> · <span className="host-check-latency">{status.durationMs} ms</span></>}</span>
            </small>
            <small className="host-manager-count">{status?.workspaceError && !entry.projectCount ? uiText("工作区不可用") : entry.projectCount + " " + uiText("个工程")}</small>
            <div className="host-row-actions">
              {host?.kind === 'ssh' && <button type="button" className="plain-icon" title={uiText("检测连接")} aria-label={uiText("检测 ") + entry.name + uiText(" 的连接")}
                disabled={status?.state === 'checking'} onClick={() => void check(host)}><Icon name="refresh" /></button>}
              <button type="button" className="plain-icon" title={uiText("主机设置")} aria-label={name + uiText(" 的主机设置")}
                onClick={() => go({ hostId: entry.id, section: 'overview' })}><Icon name="settings" /></button>
            </div>
          </section>;
        })}
        {!rows.length && <p className="host-manager-empty" role="status">{uiText("没有匹配的主机。")}</p>}
      </div>
    </div>}</div></section>
  </>;

  return embedded
    ? <section ref={settingsPage} tabIndex={-1} className="host-management-dialog settings-screen settings-page" aria-labelledby={titleId}
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing || document.querySelector('dialog[open], :popover-open')) return;
        event.preventDefault();
        dismiss();
      }}>{content}</section>
    : <dialog ref={dialog} className="agent-settings-dialog host-management-dialog settings-screen" aria-labelledby={titleId}
      onCancel={event => { event.preventDefault(); dismiss(); }}>{content}</dialog>;
}
