import { uiText } from './language.ts';
import { useEffect, useRef, useState } from 'react';
import type { ProjectLocation } from '../shared/contracts.ts';
import { describeError } from './api.ts';
import type { VersionFolderBridge, VersionFolderLink } from './desktop.ts';
import { Icon } from './workspace-chrome.tsx';
import './version-folders.css';

export function VersionFoldersDialog({ bridge, browser = false, projectLocation, repository, projectId, folders, current, startAdding = false, close, openVersions }: {
  bridge?: Pick<VersionFolderBridge, 'list' | 'choose' | 'create' | 'remove'>; browser?: boolean;
  projectLocation?: ProjectLocation; repository?: 'git'|'svn'|'unbound-svn'|'none';
  projectId: string; folders: string[]; current: string | null; startAdding?: boolean; close(): void; openVersions(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const locked = useRef(false);
  const [links, setLinks] = useState<VersionFolderLink[]>([]);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(startAdding);
  const [name, setName] = useState('');
  const [remote, setRemote] = useState(current ?? '');
  const [choice, setChoice] = useState<{ id: string; directory: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const title = uiText(projectLocation ? '项目目录' : '资源管理器目录');
  useEffect(() => {
    dialog.current?.showModal();
    let currentRequest = true;
    setLoading(true);
    async function connections() {
      if (projectLocation) return [];
      return bridge ? bridge.list(projectId) : [];
    }
    void connections().then(items => {
      if (currentRequest) setLinks(items);
    }).catch(cause => {
      if (currentRequest) setError(describeError(cause));
    }).finally(() => {
      if (currentRequest) setLoading(false);
    });
    return () => { currentRequest = false; };
  }, [bridge, projectLocation, projectId]);

  async function action(work: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true); setError('');
    try { await work(); }
    catch (cause) { setError(describeError(cause)); }
    finally { locked.current = false; setBusy(false); }
  }
  function resetForm() {
    setAdding(false); setName(''); setRemote(current ?? ''); setChoice(undefined);
  }
  function choose() {
    if (!bridge) return;
    void action(async () => {
      const picked = await bridge.choose();
      if (picked) { setChoice(picked); if (!name) setName(picked.directory.split(/[\\/]/).filter(Boolean).at(-1) ?? ''); }
    });
  }
  function connect() {
    if (!bridge || !choice || !name.trim()) return;
    void action(async () => {
      const link = await bridge.create({ choiceId: choice.id, name: name.trim(), remote, projectId });
      setLinks(items => [...items, link]); resetForm();
    });
  }
  return <dialog className="agent-settings-dialog version-folders-dialog" ref={dialog} aria-labelledby="version-folders-title"
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <header className="agent-settings-title"><h2 id="version-folders-title"><Icon name="link" />{title}</h2>
      <button className="plain-icon" aria-label={uiText("关闭{0}", title)} disabled={busy} onClick={close}><Icon name="close" /></button>
    </header>
    <div className="version-folders-content">
      {loading && <p role="status">{uiText("正在读取连接…")}</p>}
      {projectLocation && <>
        <dl className="version-folder-paths project-directory-paths">
          <div><dt>{uiText("工程主机")}</dt><dd>{projectLocation.host.kind === 'local' ? uiText("本机") : projectLocation.host.destination}</dd></div>
          <div><dt>{uiText("工程目录")}</dt><dd title={projectLocation.directory}>{projectLocation.directory}</dd></div>
          <div><dt>{uiText("版本管理")}</dt><dd title={projectLocation.svnUrl ?? undefined}>{projectLocation.svnUrl ?? (repository==='git'?'Git':uiText(repository==='none'?'不启用':repository==='unbound-svn'?'SVN 工作副本':'尚未检测'))}</dd></div>
        </dl>
      </>}
      {!projectLocation && !loading && !error && !adding && !links.length && !busy && <div className="version-folder-empty">
        <Icon name="folder" /><strong>{uiText("还没有连接目录")}</strong><small>{uiText(browser ? '选择保存素材时默认打开的本机目录。' : '选择在资源管理器中定位素材时使用的本机目录。')}</small>
      </div>}
      {links.map(link => {
        return <section className="version-folder-card" key={link.id} aria-label={link.name}>
          <header className="version-folder-card-header">
            <span className="version-folder-icon"><Icon name="folder" /></span>
            <strong className="truncate" title={link.name}>{link.name}</strong>
            <div className="version-folder-actions">
              {!projectLocation && bridge && <button type="button" className="plain" disabled={busy} onClick={() => void action(async () => {
                await bridge.remove(link.id); setLinks(items => items.filter(item => item.id !== link.id));
              })}>{uiText("断开")}</button>}
            </div>
          </header>
          {!projectLocation && <dl className="version-folder-paths">
            <div><dt>{uiText("本机目录")}</dt><dd title={link.directory}>{link.directory}</dd></div>
            <div><dt>{uiText("资产库目录")}</dt><dd title={link.remote || uiText("根目录")}>{link.remote || uiText("根目录")}</dd></div>
          </dl>}
        </section>;
      })}
      {projectLocation && <button className="outline-control" onClick={openVersions}><Icon name="branch" />{uiText("打开版本管理")}</button>}
      {!projectLocation && (adding ? <form className="connection-form version-folder-connect" onSubmit={event => { event.preventDefault(); connect(); }}>
        <h3>{uiText("连接本机目录")}</h3>
        <label className="field">{uiText("本机目录")}<span className="version-folder-picker"><input readOnly value={choice?.directory ?? ''} placeholder={uiText("选择一个本机目录")} />
          <button type="button" disabled={busy} onClick={choose}>{uiText("选择目录")}</button></span></label>
        <label className="field">{uiText("名称")}<input value={name} required maxLength={80} disabled={busy} onChange={event => setName(event.target.value)} /></label>
        <label className="field">{uiText("资产库目录")}<select value={remote} disabled={busy} onChange={event => setRemote(event.target.value)}>
          <option value="">{uiText("根目录")}</option>
          {folders.filter(Boolean).map(folder => <option key={folder} value={folder}>{folder}</option>)}
        </select></label>
        <div className="row"><button type="button" disabled={busy} onClick={resetForm}>{uiText("取消")}</button>
          <button className="primary" disabled={busy || !choice || !name.trim()}>{uiText("连接目录")}</button></div>
      </form> : <button className={links.length ? 'outline-control' : 'primary'} disabled={busy || loading} onClick={() => {
        setRemote(current ?? ''); setAdding(true);
      }}><Icon name="plus" />{uiText("连接本机目录")}</button>)}
      {error && <p className="error" role="alert">{uiText(error)}</p>}
    </div>
  </dialog>;
}
