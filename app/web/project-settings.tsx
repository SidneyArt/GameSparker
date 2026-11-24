import { uiText } from './language.ts';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { Asset, Project } from '../shared/contracts.ts';
import { api, describeError, json } from './api.ts';
import { useRepositoryStatus } from './repository-status.ts';
import { desktop } from './desktop.ts';
import { Icon } from './workspace-chrome.tsx';
import './project-create.css';

const emptyAssets: Asset[] = [];

export function ProjectSettingsDialog({ project, hostName, connectSvn, openAgentSettings, close, saved }: {
  project: Project; hostName: string; connectSvn?: boolean; openAgentSettings?(): void; close(): void; saved(project: Project): void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const urlField = useRef<HTMLInputElement>(null);
  const saving = useRef(false);
  const [name, setName] = useState(project.name);
  const [selection, setSelection] = useState<'none'|'git'|'svn'>();
  const [svnUrl, setSvnUrl] = useState(project.location?.svnUrl ?? '');
  const [pendingBinding, setPendingBinding] = useState<{ id: string; project: Project }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const bridge = desktop?.projectDirectories;
  const directory = project.location;
  const supportsSvn = !!(directory && !project.tutorial && (directory.host.kind === 'ssh' || bridge?.prepareSvn));
  const status = useRepositoryStatus(project, emptyAssets, supportsSvn && !directory?.svnUrl && !connectSvn);
  const configured = directory?.svnUrl ? 'svn' : status.repository;
  const useSvn = connectSvn || (selection ?? configured) === 'svn';
  const initGit = selection === 'git' && configured === 'none';
  const nextUrl = useSvn ? svnUrl.trim() : null;
  const patchSvn = supportsSvn && nextUrl !== directory?.svnUrl;
  const patchName = name.trim() !== project.name;
  const valid = Boolean(name.trim() && (!useSvn || nextUrl));

  useLayoutEffect(() => {
    dialog.current?.showModal();
    (connectSvn ? urlField.current : nameField.current)?.focus();
  }, [connectSvn]);

  async function submit() {
    if (saving.current || (!pendingBinding && (!valid || !(patchSvn || patchName || initGit)))) return;
    saving.current = true;
    setBusy(true); setError('');
    try {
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
      <fieldset disabled={busy || !!pendingBinding}>
        {!connectSvn && <label className="field">{uiText("工程名称")}<input ref={nameField} value={name} onChange={event => setName(event.target.value)} required maxLength={80} /></label>}
        <dl className="project-settings-location">
          <div><dt>{uiText("主机")}</dt><dd>{hostName}</dd></div>
          <div><dt>{uiText("目录")}</dt><dd>{directory?.directory ?? uiText("主机托管的资产库")}</dd></div>
        </dl>
        {directory && !project.tutorial && <>
          {!connectSvn && (configured === 'none' ?
            <label className="field">{uiText("版本管理")}<select value={selection ?? 'none'} onChange={e=>setSelection(e.target.value as 'none'|'git'|'svn')}>
              <option value="none">{uiText("不启用")}</option><option value="git">Git</option><option value="svn">SVN</option>
            </select></label> :
            <div className="field"><span>{uiText("版本管理")}</span><div className="sc-settings-provider">
              {configured==='git' ? <strong>Git{status.branch && ' · '+status.branch}</strong>
                : configured==='svn' ? <><strong>SVN</strong>{supportsSvn && <button type="button" onClick={()=>setSelection(useSvn?'none':'svn')}>{uiText(useSvn?'解除 SVN 关联':'取消解除关联')}</button>}</>
                : configured==='unbound-svn' ? <><strong>{uiText('SVN 工作副本')}</strong>{!useSvn && <button type="button" onClick={()=>setSelection('svn')}>{uiText('连接 SVN')}</button>}</>
                : <small>{status.error || uiText(supportsSvn?'正在读取工作副本…':'在绑定目录的桌面客户端查看。')}</small>}
            </div></div>)}
          {useSvn && <label className="field">{uiText("SVN 仓库地址")}<input ref={urlField} value={svnUrl} onChange={event => setSvnUrl(event.target.value)} readOnly={!supportsSvn}
              spellCheck={false} autoCapitalize="none" autoComplete="off" maxLength={2048} required />
          </label>}

        </>}
      </fieldset>
      {pendingBinding && <p className="muted" role="status">{uiText("设置已保存，等待更新此客户端的目录连接。")}</p>}
      {error && <p className="error" role="alert">{uiText(error)}</p>}
      <footer className="project-settings-actions">
        {!connectSvn && openAgentSettings && <button type="button" disabled={busy || !!pendingBinding} onClick={openAgentSettings}><Icon name="hosts" />{uiText("主机模型设置")}</button>}
        <button className="primary" type="submit" disabled={busy || (!pendingBinding && (!valid || !(patchName || patchSvn || initGit)))}>
          {busy ? uiText("正在保存…") : pendingBinding ? uiText("重试连接") : uiText(connectSvn ? "连接 SVN" : "保存设置")}
        </button>
      </footer>
    </form>
  </dialog>;
}
