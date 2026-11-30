import { uiText } from './language.ts';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { Project, ProjectHost, ProjectLocation } from '../shared/contracts.ts';
import { validProjectNamePart } from '../shared/project-paths.ts';
import { api, describeError, json, operationId } from './api.ts';
import { desktop } from './desktop.ts';
import type { ProjectDirectoryChoice, ProjectDirectoryListing } from './desktop.ts';
import { projectHostId } from './project-hosts.ts';
import type { ProjectHostEntry } from './project-hosts.ts';
import { Icon } from './workspace-chrome.tsx';
import './project-create.css';

export interface ProjectTemplate { id: string; title: string; cover: string; description: string }

interface CreationAttempt {
  request: { id: string; name: string; location?: ProjectLocation; initializeGit: boolean; templateId?: string };
  preparationId?: string;
  project?: Project;
  bound?: boolean;
}

export function ProjectCreateDialog({ openRemote, hosts, startingHost, template, hostVerified, close, created, hosted = false }: {
  openRemote(destination: string, id: string, templateId?: string): Promise<void>;
  hosts: readonly ProjectHostEntry[]; startingHost?: ProjectHost; hostVerified(host: ProjectHost): void;
  template?: ProjectTemplate;
  hosted?: boolean;
  close(): void; created(project: Project): void | Promise<void>;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const bridge = hosted ? undefined : desktop?.projectDirectories;
  const canUseLocal = hosted || Boolean(bridge && (!template || bridge.supportsTemplates));
  const [name, setName] = useState(() => template ? uiText(template.title) : '');
  const [kind, setKind] = useState<ProjectHost['kind']>(canUseLocal && startingHost?.kind !== 'ssh' ? 'local' : 'ssh');
  const [destination, setDestination] = useState(startingHost?.kind === 'ssh' ? startingHost.destination : '');
  const [hostId, setHostId] = useState(startingHost?.kind === 'ssh' ? projectHostId(startingHost) : '');
  const [choice, setChoice] = useState<ProjectDirectoryChoice>();
  const [remoteDirectory, setRemoteDirectory] = useState('');
  const [listing, setListing] = useState<ProjectDirectoryListing>();
  const [provider, setProvider] = useState('auto');
  const useSvn = provider === 'svn';
  const [svnUrl, setSvnUrl] = useState('');
  const [activity, setActivity] = useState<'pick' | 'browse' | 'create'>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState<CreationAttempt>();
  const submitting = useRef(false);
  const busy = Boolean(activity);
  const sshHosts = hosts.filter(item => item.host?.kind === 'ssh');
  const selectedHost = sshHosts.find(item => item.id === hostId)?.host;
  const host: ProjectHost = kind === 'local' ? { kind } : selectedHost ?? { kind, destination: destination.trim() };
  const directory = kind === 'local' ? choice?.directory ?? '' : remoteDirectory;
  const managed = hosted && kind === 'local';
  const needsFolderName = !managed && (kind === 'ssh' || Boolean(template));
  const projectName = needsFolderName ? name : name.trim();
  const nameError = needsFolderName && name && (name !== name.trim() || !validProjectNamePart(name))
    ? '请输入有效的文件夹名称。请检查特殊字符、系统保留名称，以及名称首尾的空白或圆点。' : '';
  const parentDirectory = remoteDirectory.trim();
  const remoteRoot = parentDirectory.startsWith('/') && projectName && !nameError
    ? `${parentDirectory.replace(/\/+$/, '')}/${projectName}` : '';
  const ready = Boolean(projectName && (managed || !nameError && directory.trim()
    && (host.kind === 'local' || (hosted ? selectedHost : host.destination)) && (!useSvn || svnUrl.trim())));

  useLayoutEffect(() => {
    dialog.current?.showModal();
    nameInput.current?.focus();
  }, []);

  async function chooseDirectory() {
    if (!bridge || busy) return;
    setActivity('pick');
    setError('');
    try {
      const selected = await bridge.choose();
      if (selected) setChoice(selected);
    } catch (cause) { setError(describeError(cause)); }
    finally { setActivity(undefined); }
  }

  async function browse(path?: string) {
    if (busy || host.kind !== 'ssh' || !host.destination) return;
    setActivity('browse');
    setError('');
    try {
      setListing(await api<ProjectDirectoryListing>('/host-directories/browse', json('POST', { host, directory: path })));
      hostVerified(host);
    }
    catch (cause) { setError(describeError(cause)); }
    finally { setActivity(undefined); }
  }

  async function dismiss() {
    if (busy) return;
    if (!attempt?.project || attempt.bound) { close(); return; }
    setActivity('create');
    setError('');
    try { await created(attempt.project); }
    catch (cause) { setError(describeError(cause)); }
    finally { setActivity(undefined); }
  }

  async function submit() {
    if ((!hosted && host.kind === 'local' && !canUseLocal) || submitting.current || busy || (!attempt && !ready)) return;
    submitting.current = true;
    setActivity('create');
    setError('');
    let pending = attempt;
    try {
      if (!pending) {
        const id = operationId();
        if (managed) {
          pending = { request: { id, name: projectName, templateId: template?.id, initializeGit: provider === 'git' }, bound: true };
        } else {
          const location = { host, directory: directory.trim(), svnUrl: useSvn ? svnUrl.trim() : null };
          const initializeGit = provider === 'git';
          if (kind === 'local') {
            const prepared = await bridge!.prepare({ ...location, initializeGit, choiceId: choice?.id,
              ...(template && { templateId: template.id, projectName }) });
            pending = { request: { id, name: projectName, initializeGit, location: prepared.location }, preparationId: prepared.id };
          } else {
            pending = { request: { id, name: projectName, initializeGit, location, templateId: template?.id }, bound: true };
          }
        }
        setAttempt(pending);
      }
      let project = pending.project;
      if (!project) {
        const location = pending.request.location;
        if (!hosted && desktop?.sshWorkspaces && location?.host.kind === 'ssh') {
          const remoteId = await desktop.sshWorkspaces.create(location.host.destination, { ...pending.request, location });
          window.dispatchEvent(new CustomEvent('ssh-workspace-changed', { detail: location.host.destination }));
          await openRemote(location.host.destination, remoteId, template?.id);
          close();
          return;
        }
        project = await api<Project>('/projects', json('POST', pending.request));
        pending = { ...pending, project };
        setAttempt(pending);
      }
      if (!pending.bound) {
        await bridge!.bind(project.id, pending.preparationId!);
        pending = { ...pending, bound: true };
        setAttempt(pending);
      }
      if (project.location) hostVerified(project.location.host);
      await created(project);
    } catch (cause) {
      const status = cause instanceof Error ? cause.cause : undefined;
      if (!pending?.project && typeof status === 'number' && [400, 401, 403, 409, 422].includes(status)) setAttempt(undefined);
      setError(describeError(cause));
    } finally { submitting.current = false; setActivity(undefined); }
  }

  return <dialog className="agent-settings-dialog project-create-dialog" ref={dialog} aria-labelledby={id + '-title'}
    onCancel={event => { event.preventDefault(); void dismiss(); }}>
    <header className="agent-settings-title">
      <h2 id={id + '-title'}>{uiText(template ? '创建模板工程' : '新建工程')}</h2>
      <button type="button" className="plain-icon" aria-label={uiText("关闭")} disabled={busy} onClick={() => void dismiss()}><Icon name="close" /></button>
    </header>
    <form className="project-create-content" onSubmit={event => { event.preventDefault(); void submit(); }}>
      {template && <div className="project-template-summary">
        <img src={template.cover} alt="" />
        <div><strong>{uiText(template.title)}</strong><p>{uiText(template.description)}</p></div>
      </div>}
      <fieldset disabled={busy || Boolean(attempt)}>
        <div className="field">
          <label htmlFor={id + '-name'}>{uiText("项目名称")}</label>
          <input id={id + '-name'} ref={nameInput} value={name} required maxLength={80}
            aria-invalid={nameError ? true : undefined} aria-describedby={nameError ? id + '-name-error' : undefined}
            onChange={event => { setName(event.target.value); setError(''); }} />
          {nameError && <small id={id + '-name-error'} className="error">{nameError}</small>}
        </div>
        <div className="field">
          <span id={id + '-host'}>{uiText("工程位置")}</span>
          <div className="project-host-options" role="group" aria-labelledby={id + '-host'}>
            <button type="button" disabled={!canUseLocal} title={canUseLocal ? undefined : uiText(template ? '本机模板需要新版桌面客户端' : '本机目录需使用桌面客户端')}
              aria-pressed={kind === 'local'} onClick={() => { setKind('local'); if (hosted && useSvn) setProvider('auto'); setError(''); }}>
              <Icon name={hosted ? 'hosts' : 'monitor'} />{uiText(hosted ? '托管工作区' : '本机')}</button>
            <button type="button" aria-pressed={kind === 'ssh'} onClick={() => { setKind('ssh'); setError(''); }}><Icon name="link" />{uiText("SSH 远程主机")}</button>
          </div>
        </div>
        {!managed && (kind === 'local' ? <div className="field">
          <label htmlFor={id + '-directory'}>{uiText(template ? '本机父目录' : '本机目录')}</label>
          <div className="project-directory-picker">
            <input id={id + '-directory'} readOnly value={directory} placeholder={uiText("选择一个本机目录")} />
            <button type="button" onClick={() => void chooseDirectory()}><Icon name="folder" />{uiText("选择目录")}</button>
          </div>
          {template && <small className="project-root-preview">{uiText('将在所选目录下创建与项目同名的文件夹。')}</small>}
        </div> : <>
          {sshHosts.length > 0 && <label className="field">{uiText("SSH 主机")}<select value={selectedHost ? hostId : ''} onChange={event => {
              setHostId(event.target.value); setRemoteDirectory(''); setListing(undefined); setError('');
            }}>
              <option value="">{uiText(hosted ? '选择已连接的 SSH 主机' : '输入其他主机…')}</option>
              {sshHosts.map(item => item.host?.kind === 'ssh' && <option key={item.id} value={item.id}>
                {item.name === item.host.destination ? item.name : `${item.name} · ${item.host.destination}`}
              </option>)}
            </select>
          </label>}
          {!hosted && !selectedHost && <label className="field">{sshHosts.length ? uiText("SSH 地址") : uiText("SSH 主机")}
            <input value={destination} required placeholder={uiText("render-host 或 ssh://user@host:22")}
              spellCheck={false} autoComplete="off" autoCapitalize="none" maxLength={512}
              onChange={event => { setDestination(event.target.value); setRemoteDirectory(''); setListing(undefined); setError(''); }} />
          </label>}
          {hosted && !selectedHost && <small>{uiText('请先在主机管理中连接 SSH 主机，然后选择它。')}</small>}
          {!hosted && <small>{uiText("使用项目服务所在主机的 SSH 配置和密钥。")}</small>}
          {(!hosted || selectedHost) && <div className="field">
            <label htmlFor={id + '-directory'}>{uiText("远程父目录")}</label>
            <div className="project-directory-picker">
              <input id={id + '-directory'} value={remoteDirectory} placeholder="/home/user/projects" required
                spellCheck={false} autoCapitalize="none" maxLength={2048}
                onChange={event => { setRemoteDirectory(event.target.value); setListing(undefined); }} />
              <button type="button" disabled={host.kind !== 'ssh' || !host.destination} onClick={() => void browse(directory || undefined)}>
                <Icon name="folder" />{activity === 'browse' ? uiText("正在读取…") : uiText("浏览目录")}
              </button>
            </div>
            <small className="project-root-preview">
              {remoteRoot ? <>{uiText("工程根目录") + " "}<code>{remoteRoot}</code></> : uiText("将在所选目录下创建与项目同名的文件夹。")}
            </small>
          </div>}
          {listing && <ProjectDirectoryBrowser listing={listing} browse={browse} select={directory => { setRemoteDirectory(directory); setListing(undefined); }} />}
        </>)}
        <label className="field">{uiText("版本管理")}<select value={provider} onChange={event => setProvider(event.target.value)}>
            <option value="auto">{uiText(hosted || template ? '不启用' : '保留目录现状')}</option>
            <option value="git">Git</option>
            {!managed && !template && <option value="svn">SVN</option>}
          </select>
        </label>
        {!managed && useSvn && <>
          <label className="field">{uiText("SVN 仓库地址")}<input value={svnUrl} required placeholder="https://svn.example.com/project" spellCheck={false} maxLength={2048}
              onChange={event => setSvnUrl(event.target.value)} />
          </label>
          <small>{kind === 'ssh' ? uiText("将在新建的工程根目录检出此仓库。") : uiText("选择空目录检出，或选择该仓库已有的工作副本。")}</small>
        </>}
      </fieldset>
      {error && <p className="error" role="alert">{uiText(error)}</p>}
      <footer className="project-create-actions">
        <button type="button" disabled={busy} onClick={() => void dismiss()}>
          {attempt?.project && !attempt.bound ? uiText("稍后连接") : uiText("取消")}
        </button>
        <button className="primary" disabled={busy || (!attempt && !ready)}>
          {activity === 'create' ? uiText("正在创建…") : attempt ? uiText("重试") : uiText(template ? '创建模板工程' : '创建工程')}
        </button>
      </footer>
    </form>
  </dialog>;
}

export function ProjectDirectoryBrowser({ listing, browse, select }: {
  listing: ProjectDirectoryListing; browse(path: string): Promise<void>; select(path: string): void;
}) {
  return <div className="project-directory-listing" aria-label={uiText('远程目录浏览')}>
    <div className="project-directory-picker">
      <code className="truncate" title={listing.directory}>{listing.directory}</code>
      <button type="button" onClick={() => select(listing.directory)}>{uiText('使用此目录')}</button>
    </div>
    <div className="project-directory-entries">
      {listing.parent && <button type="button" onClick={() => void browse(listing.parent!)}><Icon name="up" />{uiText('上一级')}</button>}
      {listing.directories.map(entry => <button key={entry.path} type="button" title={entry.path} onClick={() => void browse(entry.path)}>
        <Icon name="folder" /><span className="truncate">{entry.name}</span>
      </button>)}
      {!listing.directories.length && <small>{uiText('没有子目录')}</small>}
    </div>
  </div>;
}
