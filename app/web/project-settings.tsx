import { uiText } from './language.ts';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { Project } from '../shared/contracts.ts';
import { api, describeError, json } from './api.ts';
import { desktop } from './desktop.ts';
import { Icon } from './workspace-chrome.tsx';
import './project-create.css';

export function ProjectSettingsDialog({ project, hostName, connectSvn, openAgentSettings, close, saved }: {
  project: Project; hostName: string; connectSvn?: boolean; openAgentSettings?(): void; close(): void; saved(project: Project): void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const urlField = useRef<HTMLInputElement>(null);
  const saving = useRef(false);
  const [name, setName] = useState(project.name);
  const [useSvn, setUseSvn] = useState(Boolean(project.location?.svnUrl || connectSvn));
  const [svnUrl, setSvnUrl] = useState(project.location?.svnUrl ?? '');
  const [pendingBinding, setPendingBinding] = useState<{ id: string; project: Project }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const bridge = desktop?.projectDirectories;
  const directory = project.location;
  const supportsSvn = !!(directory && !project.tutorial && (directory.host.kind === 'ssh' || bridge?.prepareSvn));
  const nextUrl = useSvn ? svnUrl.trim() : null;
  const patchSvn = supportsSvn && nextUrl !== directory?.svnUrl;
  const patchName = name.trim() !== project.name;
  const valid = Boolean(name.trim() && (!useSvn || nextUrl));

  useLayoutEffect(() => {
    dialog.current?.showModal();
    (connectSvn ? urlField.current : nameField.current)?.focus();
  }, [connectSvn]);

  async function submit() {
    if (saving.current || (!pendingBinding && (!valid || !(patchSvn || patchName)))) return;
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
        updated = await api<Project>(`/projects/${project.id}/settings`, json('PATCH', patch));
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
      <h2 id={id}><Icon name="settings" />{uiText("工程设置")}</h2>
      <button type="button" className="plain-icon" aria-label={uiText("关闭工程设置")} disabled={busy} onClick={dismiss}><Icon name="close" /></button>
    </header>
    <form className="project-create-content" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <fieldset disabled={busy || !!pendingBinding}>
        <label className="field">{uiText("工程名称")}<input ref={nameField} value={name} onChange={event => setName(event.target.value)} required maxLength={80} /></label>
        <dl className="project-settings-location">
          <div><dt>{uiText("主机")}</dt><dd>{hostName}</dd></div>
          <div><dt>{uiText("目录")}</dt><dd>{directory?.directory ?? uiText("主机托管的资产库")}</dd></div>
        </dl>
        {directory && !project.tutorial && <>
          <label className="field">{uiText("版本管理")}<select value={useSvn ? 'svn' : 'none'} disabled={!supportsSvn}
              onChange={event => setUseSvn(event.target.value === 'svn')}>
              <option value="none">{uiText("不启用")}</option>
              <option value="svn">SVN</option>
            </select>
          </label>
          {useSvn && <label className="field">{uiText("SVN 仓库地址")}<input ref={urlField} value={svnUrl} onChange={event => setSvnUrl(event.target.value)} readOnly={!supportsSvn}
              spellCheck={false} autoCapitalize="none" autoComplete="off" maxLength={2048} required />
          </label>}
          {!supportsSvn && <small>{uiText("在 GameSparker Windows 客户端 0.1.8 或更高版本中连接 SVN。")}</small>}
        </>}
      </fieldset>
      {pendingBinding && <p className="muted" role="status">{uiText("设置已保存，等待更新此客户端的目录连接。")}</p>}
      {error && <p className="error" role="alert">{uiText(error)}</p>}
      <footer className="project-settings-actions">
        {openAgentSettings && <button type="button" disabled={busy || !!pendingBinding} onClick={openAgentSettings}><Icon name="hosts" />{uiText("主机模型设置")}</button>}
        <button className="primary" type="submit" disabled={busy || (!pendingBinding && (!valid || !(patchName || patchSvn)))}>
          {busy ? uiText("正在保存…") : pendingBinding ? uiText("重试连接") : uiText("保存设置")}
        </button>
      </footer>
    </form>
  </dialog>;
}
