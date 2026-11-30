import { uiText } from './language.ts';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { Asset, Project } from '../shared/contracts.ts';
import { api, describeError, json } from './api.ts';
import { useRepositoryStatus } from './repository-status.ts';
import { desktop, type ProjectDirectoryListing } from './desktop.ts';
import { ProjectDirectoryBrowser } from './project-create.tsx';
import type { ProjectHostEntry } from './project-hosts.ts';
import { Icon } from './workspace-chrome.tsx';
import './project-create.css';

const emptyAssets: Asset[] = [];

export function ProjectSettingsDialog({ project, hostName, connectSvn, hosted = false, sshHosts, manageHosts, openAgentSettings, close, saved }: {
  project: Project; hostName: string; connectSvn?: boolean; openAgentSettings?(): void; close(): void; saved(project: Project): void;
  hosted?: boolean; sshHosts?: readonly ProjectHostEntry[]; manageHosts?(): void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const urlField = useRef<HTMLInputElement>(null);
  const saving = useRef(false);
  const [name, setName] = useState(project.name);
  const [selection, setSelection] = useState<'none'|'git'|'svn'>();
  const [svnUrl, setSvnUrl] = useState(project.location?.svnUrl ?? '');
  const [sshId, setSshId] = useState(sshHosts?.[0]?.id ?? '');
  const [sshDirectory, setSshDirectory] = useState('');
  const [directories, setDirectories] = useState<ProjectDirectoryListing>();
  const [browsing, setBrowsing] = useState(false);
  const [pendingBinding, setPendingBinding] = useState<{ id: string; project: Project }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const bridge = desktop?.projectDirectories;
  const directory = project.location;
  const selectedHost = sshHosts?.find(host => host.id === sshId)?.host;
  const sshHost = selectedHost?.kind === 'ssh' ? selectedHost : undefined;
  const connectHosted = hosted && !directory && (connectSvn || selection === 'svn');
  const supportsSvn = Boolean(directory && !project.tutorial && (directory.host.kind === 'ssh' || bridge?.prepareSvn));
  const versionSettings = Boolean(!project.tutorial && (directory || hosted));
  const status = useRepositoryStatus(project, emptyAssets, versionSettings && !directory?.svnUrl && !connectSvn, hosted);
  const configured = directory?.svnUrl ? 'svn' : status.repository;
  const useSvn = connectSvn || (selection ?? configured) === 'svn';
  const initGit = selection === 'git' && configured === 'none';
  const nextUrl = useSvn ? svnUrl.trim() : null;
  const patchSvn = supportsSvn && nextUrl !== directory?.svnUrl;
  const patchName = name.trim() !== project.name;
  const valid = Boolean(name.trim() && (!useSvn || nextUrl) && (!connectHosted || sshHost && sshDirectory.trim().startsWith('/')));
  const dirty = connectHosted || patchSvn || patchName || initGit;

  useLayoutEffect(() => {
    dialog.current?.showModal();
    (connectSvn ? urlField.current : nameField.current)?.focus();
  }, [connectSvn]);

  async function browse(path?: string) {
    if (browsing || !sshHost) return;
    setBrowsing(true); setError('');
    try { setDirectories(await api<ProjectDirectoryListing>('/host-directories/browse', json('POST', { host: sshHost, directory: path }))); }
    catch (cause) { setError(describeError(cause)); }
    finally { setBrowsing(false); }
  }

  async function submit() {
    if (saving.current || browsing || (!pendingBinding && (!valid || !dirty))) return;
    saving.current = true;
    setBusy(true); setError('');
    try {
      if (connectHosted && sshHost) {
        const updated = await api<Project>(`/projects/${project.id}/directory/ssh`, json('PUT', {
          host: sshHost, directory: sshDirectory.trim(), svnUrl: nextUrl, name: patchName ? name.trim() : undefined,
        }));
        saved(updated); close();
        return;
      }
      let pending = pendingBinding;
      let updated = pending?.project;
      if (!updated) {
        let prepared: string | undefined;
        const patch: { name?: string; svnUrl?: string | null; expectedSvnUrl?: string | null } = {};
        if (patchName) patch.name = name.trim();
        if (patchSvn && directory?.host.kind === 'ssh') {
          patch.svnUrl = nextUrl;
          patch.expectedSvnUrl = directory.svnUrl;
        } else if (patchSvn && bridge?.prepareSvn && directory) {
          let choiceId: string | undefined;
          if (directory.host.kind === 'local' && (await bridge.link(project.id))?.directory !== directory.directory) {
            const choice = await bridge.choose();
            if (!choice) return;
            choiceId = choice.id;
          }
          const result = await bridge.prepareSvn(project.id, nextUrl, choiceId);
          prepared = result.id;
          patch.svnUrl = result.location.svnUrl;
          patch.expectedSvnUrl = directory.svnUrl;
        }
        if (initGit) { await status.run('init'); status.refresh(); }
        updated = patchName || patchSvn ? await api<Project>(`/projects/${project.id}/settings`, json('PATCH', patch)) : project;
        if (prepared) {
          pending = { id: prepared, project: updated };
          setPendingBinding(pending);
        }
      }
      if (pending) await bridge!.bind(project.id, pending.id);
      saved(updated);
      close();
    } catch (cause) { setError(describeError(cause)); }
    finally { saving.current = false; setBusy(false); }
  }

  function dismiss() {
    if (pendingBinding) saved(pendingBinding.project);
    close();
  }
  return <dialog className="agent-settings-dialog project-create-dialog project-settings-dialog" ref={dialog} aria-labelledby={id}
    onCancel={event => { event.preventDefault(); if (!busy) dismiss(); }}>
    <header className="agent-settings-title">
      <h2 id={id}><Icon name="settings" />{uiText(connectSvn ? "连接 SVN" : "工程设置")}</h2>
      <button type="button" className="plain-icon" aria-label={uiText("关闭工程设置")} disabled={busy} onClick={dismiss}><Icon name="close" /></button>
    </header>
    <form className="project-create-content" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <fieldset disabled={busy || browsing || !!pendingBinding}>
        {!connectSvn && <label className="field">{uiText("工程名称")}<input ref={nameField} value={name} onChange={event => setName(event.target.value)} required maxLength={80} /></label>}
        {(!connectSvn || directory) && <dl className="project-settings-location">
          <div><dt>{uiText("主机")}</dt><dd>{hostName}</dd></div>
          <div><dt>{uiText("目录")}</dt><dd>{directory?.directory ?? uiText("主机托管的资产库")}</dd></div>
        </dl>}
        {versionSettings && !connectSvn && (configured === 'none' ?
          <label className="field">{uiText("版本管理")}<select value={selection ?? 'none'} onChange={e=>setSelection(e.target.value as 'none'|'git'|'svn')}>
            <option value="none">{uiText("不启用")}</option><option value="git">Git</option><option value="svn">SVN</option>
          </select></label> :
          <div className="field"><span>{uiText("版本管理")}</span><div className="sc-settings-provider">
            {configured==='git' ? <strong>Git{status.branch && ' · '+status.branch}</strong>
              : configured==='svn' ? <><strong>SVN</strong>{supportsSvn && <button type="button" onClick={()=>setSelection(useSvn?'none':'svn')}>{uiText(useSvn?'解除 SVN 关联':'取消解除关联')}</button>}</>
              : configured==='unbound-svn' ? <><strong>{uiText('SVN 工作副本')}</strong>{!useSvn && <button type="button" onClick={()=>setSelection('svn')}>{uiText('连接 SVN')}</button>}</>
              : <small>{status.error || uiText(directory?.host.kind === 'local' && !bridge ? '在绑定目录的桌面客户端查看。' : '正在读取工作副本…')}</small>}
          </div></div>)}
        {connectHosted ? <>
          {sshHosts?.length ? <>
            <label className="field">{uiText('SSH 主机')}<select value={sshId} onChange={event => {
              setSshId(event.target.value); setSshDirectory(''); setDirectories(undefined); setError('');
            }}>{sshHosts.map(host => <option key={host.id} value={host.id}>{host.name}</option>)}</select></label>
            <div className="field"><label htmlFor={id + '-ssh-directory'}>{uiText('远程目录')}</label><div className="project-directory-picker">
              <input id={id + '-ssh-directory'} value={sshDirectory} required maxLength={2048} spellCheck={false}
                onChange={event => { setSshDirectory(event.target.value); setDirectories(undefined); }} />
              <button type="button" onClick={() => void browse(sshDirectory || undefined)}><Icon name="folder" />{uiText('浏览目录')}</button>
            </div></div>
            {directories && <ProjectDirectoryBrowser listing={directories} browse={browse} select={directory => { setSshDirectory(directory); setDirectories(undefined); }} />}
            <label className="field">{uiText('SVN 仓库地址')}<input ref={urlField} value={svnUrl} onChange={event => setSvnUrl(event.target.value)}
              spellCheck={false} autoComplete="off" maxLength={2048} required /></label>
            <small>{uiText('选择空目录检出，或选择该仓库已有的工作副本。')}</small>
          </> : <div className="field"><p>{uiText('请先在主机管理中连接 SSH 主机，然后选择它。')}</p>
            <button type="button" onClick={manageHosts}><Icon name="hosts" />{uiText('主机管理')}</button></div>}
        </> : directory && versionSettings && useSvn && <label className="field">{uiText("SVN 仓库地址")}<input ref={urlField} value={svnUrl} onChange={event => setSvnUrl(event.target.value)} readOnly={!supportsSvn}
          spellCheck={false} autoCapitalize="none" autoComplete="off" maxLength={2048} required />
        </label>}
      </fieldset>
      {pendingBinding && <p className="muted" role="status">{uiText("设置已保存，等待更新此客户端的目录连接。")}</p>}
      {error && <p className="error" role="alert">{uiText(error)}</p>}
      <footer className="project-settings-actions">
        {!connectSvn && openAgentSettings && <button type="button" disabled={busy || !!pendingBinding} onClick={openAgentSettings}><Icon name="hosts" />{uiText("主机模型设置")}</button>}
        <button className="primary" type="submit" disabled={busy || browsing || (!pendingBinding && (!valid || !dirty))}>
          {busy ? uiText("正在保存…") : pendingBinding ? uiText("重试连接") : uiText(connectSvn ? "连接 SVN" : "保存设置")}
        </button>
      </footer>
    </form>
  </dialog>;
}
