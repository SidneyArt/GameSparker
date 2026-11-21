import { useEffect, useRef, useState } from 'react';
import type { Asset, Gallery, ProjectLocation, Reference } from '../shared/contracts.ts';
import { api, describeError, operationId } from './api.ts';
import type { LocalVersionFile, ProjectDirectoryBridge, SvnAction, VersionFolderBridge, VersionFolderLink } from './desktop.ts';
import { Icon } from './workspace-chrome.tsx';
import './version-folders.css';

const pathKey = (path: string) => path.normalize('NFC').toLowerCase();
const windowsDirectoryKey = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
type Problem = { path: string; message: string; kind: 'conflict' | 'error' };
type Result = { uploaded: number; received: number; unchanged: number; problems: Problem[]; cancelled: boolean };
type Progress = { completed: number; total: number };

function remoteFiles(assets: Asset[], remote: string, keyFor: (path: string) => string) {
  const result = new Map<string, { relative: string; asset: Asset | null }>();
  for (const asset of assets) {
    if (remote && asset.folder !== remote && !asset.folder.startsWith(remote + '/')) continue;
    const subfolder = remote ? asset.folder.slice(remote.length).replace(/^\//, '') : asset.folder;
    const relative = [subfolder, asset.latest.filename].filter(Boolean).join('/');
    const key = keyFor(relative);
    result.set(key, { relative, asset: result.has(key) ? null : asset });
  }
  return result;
}

async function sync(bridge: VersionFolderBridge, link: VersionFolderLink, location: ProjectLocation | undefined,
  progress: (progress: Progress) => void, keep: () => boolean) {
  const { scanId, entries, baseline } = await bridge.scan(link.id);
  const prefix = '/projects/' + link.projectId;
  const source = location ? '工程目录' : '本机';
  const keyFor = location?.host.kind === 'ssh' ? (path: string) => path.normalize('NFC') : pathKey;
  const updated = { ...baseline };
  const result: Result = { uploaded: 0, received: 0, unchanged: 0, problems: [], cancelled: false };
  try {
    const current = remoteFiles((await api<Gallery>(prefix + '/gallery')).assets, link.remote, keyFor);
    const local = new Map<string, LocalVersionFile>();
    for (const item of entries) {
      const key = keyFor(item.relative);
      local.set(key, local.has(key) ? { relative: item.relative, error: `${source}文件名重复。` } : item);
    }
    const old = new Map(Object.entries(baseline).map(([relative, hash]) => [keyFor(relative), { relative, hash }]));
    const paths = [...new Set([...local.keys(), ...current.keys()])];
    if (paths.length > 5000) throw new Error('这个连接涉及超过 5000 项素材，请选用范围更小的目录。');
    for (const [key, entry] of old) {
      if (!local.has(key) && !current.has(key)) delete updated[entry.relative];
    }
    progress({ completed: 0, total: paths.length });
    for (const [index, key] of paths.entries()) {
      if (!keep()) { result.cancelled = true; break; }
      const file = local.get(key);
      const stored = current.get(key);
      const relative = file?.relative ?? stored!.relative;
      const previous = old.get(key);
      try {
        if (file?.error) throw new Error(file.error);
        if (stored && !stored.asset) throw new Error('工作区中有重复路径。');
        const asset = stored?.asset ?? undefined;
        const localHash = file?.sha256, remoteHash = asset?.latest.sha256;
        if (location && !localHash && previous && asset) {
          result.problems.push({ path: relative, kind: 'conflict', message: '此文件已从工程目录删除，已保留工作区中的副本。' });
          continue;
        }
        if (localHash !== remoteHash) {
          if (localHash && (!remoteHash && !previous || remoteHash && remoteHash === previous?.hash)) {
            const basename = relative.split('/').at(-1)!;
            const folder = [link.remote, relative.split('/').slice(0, -1).join('/')].filter(Boolean).join('/');
            const params = new URLSearchParams({ operationId: operationId(), filename: basename, folder, preservePath: '1',
              note: location ? '从工程目录同步' : '从本机版本目录同步' });
            if (asset) params.set('baseVersionId', asset.latest.id);
            const bytes = await bridge.read(scanId, relative);
            await api<Reference>(prefix + (asset ? '/assets/' + asset.id + '/versions' : '/assets') + '?' + params, {
              method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes,
            });
            result.uploaded++;
          } else if (asset && (!localHash || localHash === previous?.hash)) {
            await bridge.download(scanId, { relative, fileUrl: asset.latest.fileUrl, sha256: asset.latest.sha256 });
            result.received++;
            if (previous && previous.relative !== relative) delete updated[previous.relative];
            updated[relative] = asset.latest.sha256;
            continue;
          } else {
            result.problems.push({ path: relative, kind: 'conflict', message: `${source}和工作区存在不同的修改，已保留两侧内容。` });
            continue;
          }
        } else result.unchanged++;
        if (previous && previous.relative !== relative) delete updated[previous.relative];
        const hash = localHash ?? remoteHash;
        if (hash) updated[relative] = hash;
      } catch (cause) {
        result.problems.push({ path: relative, kind: 'error', message: describeError(cause) });
      } finally {
        progress({ completed: index + 1, total: paths.length });
      }
    }
    return result;
  } finally { await bridge.finish(scanId, updated); }
}

export function VersionFoldersDialog({ bridge, projectDirectories, projectLocation, projectId, folders, current, startAdding = false, close, changed }: {
  bridge?: VersionFolderBridge; projectDirectories?: ProjectDirectoryBridge; projectLocation?: ProjectLocation;
  projectId: string; folders: string[]; current: string | null; startAdding?: boolean; close(): void; changed(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const running = useRef(true);
  const cancel = useRef(false);
  const locked = useRef(false);
  const [links, setLinks] = useState<VersionFolderLink[]>([]);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(startAdding);
  const [name, setName] = useState('');
  const [remote, setRemote] = useState(current ?? '');
  const [choice, setChoice] = useState<{ id: string; directory: string }>();
  const [busy, setBusy] = useState(false);
  const [activity, setActivity] = useState<{ id: string; progress?: Progress; stopping?: boolean }>();
  const [results, setResults] = useState<Record<string, Result>>({});
  const [svnForm, setSvnForm] = useState<'add' | 'commit'>();
  const [svnValue, setSvnValue] = useState('');
  const [svnOutput, setSvnOutput] = useState('');
  const [svnPending, setSvnPending] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [error, setError] = useState('');
  const title = projectLocation ? '项目目录' : '本机版本目录';
  useEffect(() => {
    dialog.current?.showModal();
    running.current = true;
    let currentRequest = true;
    setLoading(true);
    async function connections() {
      if (projectLocation) {
        if (!bridge || !projectDirectories) return [];
        const link = await projectDirectories.link(projectId);
        return link && link.svnUrl === projectLocation.svnUrl ? [link] : [];
      }
      return bridge ? bridge.list(projectId) : [];
    }
    void connections().then(items => {
      if (currentRequest) setLinks(items);
    }).catch(cause => {
      if (currentRequest) setError(describeError(cause));
    }).finally(() => {
      if (currentRequest) setLoading(false);
    });
    return () => { currentRequest = false; running.current = false; };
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
  function reconnectProject() {
    if (!projectDirectories || !projectLocation) return;
    void action(async () => {
      setReconnecting(true);
      try {
        let choiceId: string | undefined;
        let directory = projectLocation.directory;
        if (projectLocation.host.kind === 'local') {
          const picked = await projectDirectories.choose();
          if (!picked) return;
          if (windowsDirectoryKey(picked.directory) !== windowsDirectoryKey(directory)) throw new Error('请选择工程原有的本机目录。');
          choiceId = picked.id;
          directory = picked.directory;
        }
        const prepared = await projectDirectories.prepare({ ...projectLocation, directory, choiceId });
        await projectDirectories.bind(projectId, prepared.id);
        const link = await projectDirectories.link(projectId);
        if (!link) throw new Error('目录连接尚未保存，请重试。');
        setLinks([link]);
      } finally { setReconnecting(false); }
    });
  }
  function synchronize(link: VersionFolderLink) {
    if (!bridge) return;
    void action(async () => {
      cancel.current = false;
      setActivity({ id: link.id });
      try {
        const result = await sync(bridge, link, projectLocation, progress => {
          if (running.current) setActivity({ id: link.id, progress, stopping: cancel.current });
        }, () => running.current && !cancel.current);
        setResults(items => ({ ...items, [link.id]: result }));
      } finally {
        setActivity(undefined);
        changed();
      }
    });
  }
  function runSvn(operation: SvnAction, value?: string) {
    if (!projectDirectories) return;
    void action(async () => {
      setSvnPending(true);
      setSvnOutput('');
      try {
        const { output } = await projectDirectories.svn(projectId, operation, value);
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
        {!loading && !links.length && (projectDirectories && bridge
          ? <div className="row">
            <p className="muted">此客户端未连接该工程目录。</p>
            <button className="primary" disabled={busy} onClick={reconnectProject}>{reconnecting ? '正在连接…' : '连接工程目录'}</button>
          </div>
          : <p className="muted">请使用支持工程目录的 GameSparker Windows 客户端。</p>)}
      </>}
      {!projectLocation && !loading && !error && !adding && !links.length && !busy && <div className="version-folder-empty">
        <Icon name="folder" /><strong>还没有连接目录</strong><small>连接后可以手动同步本机文件与项目素材版本。</small>
      </div>}
      {links.map(link => {
        const active = activity?.id === link.id ? activity : undefined;
        const result = results[link.id];
        const conflicts = result?.problems.filter(problem => problem.kind === 'conflict').length ?? 0;
        const errors = (result?.problems.length ?? 0) - conflicts;
        return <section className="version-folder-card" key={link.id} aria-label={link.name}>
          <header className="version-folder-card-header">
            <span className="version-folder-icon"><Icon name="folder" /></span>
            <strong className="truncate" title={link.name}>{link.name}</strong>
            <div className="version-folder-actions">
              {!projectLocation && bridge && <button type="button" className="plain" disabled={busy} onClick={() => void action(async () => {
                await bridge.remove(link.id); setLinks(items => items.filter(item => item.id !== link.id));
              })}>断开</button>}
              <button type="button" className="primary" disabled={busy} onClick={() => synchronize(link)}>
                <Icon name="refresh" />{projectLocation ? '同步素材' : '同步'}
              </button>
            </div>
          </header>
          {!projectLocation && <dl className="version-folder-paths">
            <div><dt>本机目录</dt><dd title={link.directory}>{link.directory}</dd></div>
            <div><dt>工作区目录</dt><dd title={link.remote || '根目录'}>{link.remote || '根目录'}</dd></div>
          </dl>}
          {active ? <div className="version-folder-progress">
            <span role="status">{active.stopping ? '正在停止…' : active.progress
              ? `正在同步 ${active.progress.completed} / ${active.progress.total} 项…`
              : projectLocation ? '正在读取工程目录…' : '正在读取本机目录…'}</span>
            <button type="button" className="plain" disabled={active.stopping} onClick={() => {
              cancel.current = true;
              setActivity({ ...active, stopping: true });
            }}>停止同步</button>
            <progress aria-label="同步进度" max={Math.max(1, active.progress?.total ?? 0)} value={active.progress?.completed} />
          </div> : result && <div className="version-folder-result">
            <p role="status"><Icon name={result.cancelled ? 'pause' : 'check'} />
              <span>{result.cancelled ? '已停止。' : ''}已上传 {result.uploaded} 项，已下载 {result.received} 项，{result.unchanged} 项相同。</span>
            </p>
            {result.problems.length > 0 && <details open className="version-folder-issues">
              <summary>{[conflicts ? `${conflicts} 项冲突` : '', errors ? `${errors} 项同步失败` : ''].filter(Boolean).join('，')}</summary>
              <ul className="version-folder-problems">{result.problems.map(problem => <li key={problem.path}>
                <strong>{problem.path}</strong><small>{problem.message}</small>
              </li>)}</ul>
            </details>}
          </div>}
        </section>;
      })}
      {links.length > 0 && projectLocation?.svnUrl && projectDirectories && <section className="version-folder-card project-svn">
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
        <label className="field">工作区目录<select value={remote} disabled={busy} onChange={event => setRemote(event.target.value)}>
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
