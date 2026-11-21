import { useEffect, useRef, useState } from 'react';
import type { ProjectLocation } from '../shared/contracts.ts';
import { api, describeError, json } from './api.ts';
import type { ProjectDirectoryBridge, SvnAction, VersionFolderBridge, VersionFolderLink } from './desktop.ts';
import { Icon } from './workspace-chrome.tsx';
import './version-folders.css';

export function VersionFoldersDialog({ bridge, projectDirectories, projectLocation, projectId, folders, current, startAdding = false, close, changed }: {
  bridge?: VersionFolderBridge; projectDirectories?: ProjectDirectoryBridge; projectLocation?: ProjectLocation;
  projectId: string; folders: string[]; current: string | null; startAdding?: boolean; close(): void; changed(): void;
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
  const [svnForm, setSvnForm] = useState<'add' | 'commit'>();
  const [svnValue, setSvnValue] = useState('');
  const [svnOutput, setSvnOutput] = useState('');
  const [svnPending, setSvnPending] = useState(false);
  const [error, setError] = useState('');
  const title = projectLocation ? '项目目录' : '资源管理器目录';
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
  }, [bridge, projectDirectories, projectLocation, projectId]);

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
  function runSvn(operation: SvnAction, value?: string) {
    if (!projectDirectories && projectLocation?.host.kind !== 'ssh') return;
    void action(async () => {
      setSvnPending(true);
      setSvnOutput('');
      try {
        const { output } = projectLocation?.host.kind === 'ssh'
          ? await api<{ output: string }>(`/projects/${projectId}/directory/svn`, json('POST', { action: operation, message: value }))
          : await projectDirectories!.svn(projectId, operation, value);
        if (operation === 'update') changed();
        setSvnOutput(output.trim() || (operation === 'status' ? '工作副本没有改动。' : '操作已完成。'));
        setSvnForm(undefined);
        setSvnValue('');
      } finally { setSvnPending(false); }
    });
  }
  function openSvnForm(operation: 'add' | 'commit') {
    setSvnForm(operation);
    setSvnValue('');
    setError('');
  }
  return <dialog className="agent-settings-dialog version-folders-dialog" ref={dialog} aria-labelledby="version-folders-title"
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <header className="agent-settings-title"><h2 id="version-folders-title"><Icon name="link" />{title}</h2>
      <button className="plain-icon" aria-label={`关闭${title}`} disabled={busy} onClick={close}><Icon name="close" /></button>
    </header>
    <div className="version-folders-content">
      {loading && <p role="status">正在读取连接…</p>}
      {projectLocation && <>
        <dl className="version-folder-paths project-directory-paths">
          <div><dt>工程主机</dt><dd>{projectLocation.host.kind === 'local' ? '本机' : projectLocation.host.destination}</dd></div>
          <div><dt>工程目录</dt><dd title={projectLocation.directory}>{projectLocation.directory}</dd></div>
          <div><dt>版本管理</dt><dd title={projectLocation.svnUrl ?? undefined}>{projectLocation.svnUrl ?? '不启用'}</dd></div>
        </dl>
      </>}
      {!projectLocation && !loading && !error && !adding && !links.length && !busy && <div className="version-folder-empty">
        <Icon name="folder" /><strong>还没有连接目录</strong><small>选择在资源管理器中定位素材时使用的本机目录。</small>
      </div>}
      {links.map(link => {
        return <section className="version-folder-card" key={link.id} aria-label={link.name}>
          <header className="version-folder-card-header">
            <span className="version-folder-icon"><Icon name="folder" /></span>
            <strong className="truncate" title={link.name}>{link.name}</strong>
            <div className="version-folder-actions">
              {!projectLocation && bridge && <button type="button" className="plain" disabled={busy} onClick={() => void action(async () => {
                await bridge.remove(link.id); setLinks(items => items.filter(item => item.id !== link.id));
              })}>断开</button>}
            </div>
          </header>
          {!projectLocation && <dl className="version-folder-paths">
            <div><dt>本机目录</dt><dd title={link.directory}>{link.directory}</dd></div>
            <div><dt>资产库目录</dt><dd title={link.remote || '根目录'}>{link.remote || '根目录'}</dd></div>
          </dl>}
        </section>;
      })}
      {projectLocation?.svnUrl && (projectDirectories || projectLocation.host.kind === 'ssh') && <section className="version-folder-card project-svn">
        <h3>SVN 工作副本</h3>
        <div className="row">
          <button type="button" disabled={busy} onClick={() => runSvn('status')}>查看状态</button>
          <button type="button" disabled={busy} onClick={() => runSvn('update')}>更新工作副本</button>
          <button type="button" disabled={busy} onClick={() => openSvnForm('add')}>添加路径</button>
          <button type="button" disabled={busy} onClick={() => openSvnForm('commit')}>提交改动</button>
        </div>
        {svnForm && <form onSubmit={event => {
          event.preventDefault();
          if (svnValue.trim()) runSvn(svnForm, svnValue.trim());
        }}>
          <label className="field">{svnForm === 'add' ? '相对于工程目录的路径' : '提交说明'}
            {svnForm === 'add' ? <input placeholder="assets/sprite.png" value={svnValue} onChange={event => setSvnValue(event.target.value)}
              required maxLength={420} disabled={busy} autoFocus /> : <textarea value={svnValue} onChange={event => setSvnValue(event.target.value)}
              required maxLength={1024} disabled={busy} autoFocus />}
          </label>
          <div className="row">
            <button type="button" disabled={busy} onClick={() => setSvnForm(undefined)}>取消</button>
            <button className="primary" disabled={busy || !svnValue.trim()}>{svnForm === 'add' ? '添加到 SVN' : '提交到 SVN'}</button>
          </div>
        </form>}
        {svnPending && <p role="status" className="muted">正在执行 SVN 操作…</p>}
        {svnOutput && <pre className="project-svn-output" role="status">{svnOutput}</pre>}
      </section>}
      {!projectLocation && (adding ? <form className="connection-form version-folder-connect" onSubmit={event => { event.preventDefault(); connect(); }}>
        <h3>连接本机目录</h3>
        <label className="field">本机目录<span className="version-folder-picker"><input readOnly value={choice?.directory ?? ''} placeholder="选择一个本机目录" />
          <button type="button" disabled={busy} onClick={choose}>选择目录</button></span></label>
        <label className="field">名称<input value={name} required maxLength={80} disabled={busy} onChange={event => setName(event.target.value)} /></label>
        <label className="field">资产库目录<select value={remote} disabled={busy} onChange={event => setRemote(event.target.value)}>
          <option value="">根目录</option>
          {folders.filter(Boolean).map(folder => <option key={folder} value={folder}>{folder}</option>)}
        </select></label>
        <div className="row"><button type="button" disabled={busy} onClick={resetForm}>取消</button>
          <button className="primary" disabled={busy || !choice || !name.trim()}>连接目录</button></div>
      </form> : <button className={links.length ? 'outline-control' : 'primary'} disabled={busy || loading} onClick={() => {
        setRemote(current ?? ''); setAdding(true);
      }}><Icon name="plus" />连接本机目录</button>)}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  </dialog>;
}
