import { useEffect, useRef, useState } from 'react';
import type { Asset, Gallery, Reference } from '../shared/contracts.ts';
import { api, describeError, operationId } from './api.ts';
import type { LocalVersionFile, VersionFolderBridge, VersionFolderLink } from './desktop.ts';
import { Icon } from './workspace-chrome.tsx';
import './version-folders.css';

const pathKey = (path: string) => path.normalize('NFC').toLowerCase();
type Problem = { path: string; message: string; kind: 'conflict' | 'error' };
type Result = { uploaded: number; received: number; unchanged: number; problems: Problem[]; cancelled: boolean };
type Progress = { completed: number; total: number };

function remoteFiles(assets: Asset[], remote: string) {
  const result = new Map<string, { relative: string; asset: Asset | null }>();
  for (const asset of assets) {
    if (remote && asset.folder !== remote && !asset.folder.startsWith(remote + '/')) continue;
    const subfolder = remote ? asset.folder.slice(remote.length).replace(/^\//, '') : asset.folder;
    const relative = [subfolder, asset.latest.filename].filter(Boolean).join('/');
    const key = pathKey(relative);
    result.set(key, { relative, asset: result.has(key) ? null : asset });
  }
  return result;
}

async function sync(bridge: VersionFolderBridge, link: VersionFolderLink, progress: (progress: Progress) => void, keep: () => boolean) {
  const { scanId, entries, baseline } = await bridge.scan(link.id);
  const prefix = '/projects/' + link.projectId;
  const updated = { ...baseline };
  const result: Result = { uploaded: 0, received: 0, unchanged: 0, problems: [], cancelled: false };
  try {
    const current = remoteFiles((await api<Gallery>(prefix + '/gallery')).assets, link.remote);
    const local = new Map<string, LocalVersionFile>();
    for (const item of entries) {
      const key = pathKey(item.relative);
      local.set(key, local.has(key) ? { relative: item.relative, error: '本机文件名重复。' } : item);
    }
    const old = new Map(Object.entries(baseline).map(([relative, hash]) => [pathKey(relative), { relative, hash }]));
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
        if (localHash !== remoteHash) {
          if (localHash && (!remoteHash && !previous || remoteHash && remoteHash === previous?.hash)) {
            const basename = relative.split('/').at(-1)!;
            const folder = [link.remote, relative.split('/').slice(0, -1).join('/')].filter(Boolean).join('/');
            const params = new URLSearchParams({ operationId: operationId(), filename: basename, folder, preservePath: '1', note: '从本机版本目录同步' });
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
            result.problems.push({ path: relative, kind: 'conflict', message: '本机和工作区存在不同的修改，已保留两侧内容。' });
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

export function VersionFoldersDialog({ bridge, projectId, folders, current, startAdding = false, close, changed }: {
  bridge: VersionFolderBridge; projectId: string; folders: string[]; current: string | null; startAdding?: boolean; close(): void; changed(): void;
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
  const [error, setError] = useState('');
  useEffect(() => {
    dialog.current?.showModal();
    running.current = true;
    let currentRequest = true;
    setLoading(true);
    void bridge.list(projectId).then(items => {
      if (currentRequest) setLinks(items);
    }).catch(cause => {
      if (currentRequest) setError(describeError(cause));
    }).finally(() => {
      if (currentRequest) setLoading(false);
    });
    return () => { currentRequest = false; running.current = false; };
  }, [bridge, projectId]);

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
    void action(async () => {
      const picked = await bridge.choose();
      if (picked) { setChoice(picked); if (!name) setName(picked.directory.split(/[\\/]/).filter(Boolean).at(-1) ?? ''); }
    });
  }
  function connect() {
    if (!choice || !name.trim()) return;
    void action(async () => {
      const link = await bridge.create({ choiceId: choice.id, name: name.trim(), remote, projectId });
      setLinks(items => [...items, link]); resetForm();
    });
  }
  function synchronize(link: VersionFolderLink) {
    void action(async () => {
      cancel.current = false;
      setActivity({ id: link.id });
      try {
        const result = await sync(bridge, link, progress => {
          if (running.current) setActivity({ id: link.id, progress, stopping: cancel.current });
        }, () => running.current && !cancel.current);
        setResults(items => ({ ...items, [link.id]: result }));
      } finally {
        setActivity(undefined);
        changed();
      }
    });
  }
  return <dialog className="agent-settings-dialog version-folders-dialog" ref={dialog} aria-labelledby="version-folders-title"
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <header className="agent-settings-title"><h2 id="version-folders-title"><Icon name="link" />本机版本目录</h2>
      <button className="plain-icon" aria-label="关闭本机版本目录" disabled={busy} onClick={close}><Icon name="close" /></button>
    </header>
    <div className="version-folders-content">
      {loading && <p role="status">正在读取连接…</p>}
      {!loading && !error && !adding && !links.length && !busy && <div className="version-folder-empty">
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
              <button type="button" className="plain" disabled={busy} onClick={() => void action(async () => {
                await bridge.remove(link.id); setLinks(items => items.filter(item => item.id !== link.id));
              })}>断开</button>
              <button type="button" className="primary" disabled={busy} onClick={() => synchronize(link)}><Icon name="refresh" />同步</button>
            </div>
          </header>
          <dl className="version-folder-paths">
            <div><dt>本机目录</dt><dd title={link.directory}>{link.directory}</dd></div>
            <div><dt>工作区目录</dt><dd title={link.remote || '项目根目录'}>{link.remote || '项目根目录'}</dd></div>
          </dl>
          {active ? <div className="version-folder-progress">
            <span role="status">{active.stopping ? '正在停止…' : active.progress
              ? `正在同步 ${active.progress.completed} / ${active.progress.total} 项…` : '正在读取本机目录…'}</span>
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
      {adding ? <form className="connection-form version-folder-connect" onSubmit={event => { event.preventDefault(); connect(); }}>
        <h3>连接本机目录</h3>
        <label className="field">本机目录<span className="version-folder-picker"><input readOnly value={choice?.directory ?? ''} placeholder="选择一个本机目录" />
          <button type="button" disabled={busy} onClick={choose}>选择目录</button></span></label>
        <label className="field">名称<input value={name} required maxLength={80} disabled={busy} onChange={event => setName(event.target.value)} /></label>
        <label className="field">工作区目录<select value={remote} disabled={busy} onChange={event => setRemote(event.target.value)}>
          <option value="">项目根目录</option>
          {folders.filter(Boolean).map(folder => <option key={folder} value={folder}>{folder}</option>)}
        </select></label>
        <div className="row"><button type="button" disabled={busy} onClick={resetForm}>取消</button>
          <button className="primary" disabled={busy || !choice || !name.trim()}>连接目录</button></div>
      </form> : <button className={links.length ? 'outline-control' : 'primary'} disabled={busy || loading} onClick={() => {
        setRemote(current ?? ''); setAdding(true);
      }}><Icon name="plus" />连接本机目录</button>}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  </dialog>;
}
