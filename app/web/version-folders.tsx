import { useEffect, useRef, useState } from 'react';
import type { Asset, Gallery, Reference } from '../shared/contracts.ts';
import { api, describeError, operationId } from './api.ts';
import type { LocalVersionFile, VersionFolderBridge, VersionFolderLink } from './desktop.ts';
import { Icon } from './workspace-chrome.tsx';

const pathKey = (path: string) => path.normalize('NFC').toLowerCase();
type Result = { uploaded: number; received: number; problems: string[] };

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

async function sync(bridge: VersionFolderBridge, link: VersionFolderLink, progress: (message: string) => void, keep: () => boolean) {
  const { scanId, entries, baseline } = await bridge.scan(link.id);
  const prefix = '/projects/' + link.projectId;
  const updated = { ...baseline };
  const result: Result = { uploaded: 0, received: 0, problems: [] };
  try {
    const current = remoteFiles((await api<Gallery>(prefix + '/gallery')).assets, link.remote);
    const local = new Map<string, LocalVersionFile>();
    for (const item of entries) {
      const key = pathKey(item.relative);
      local.set(key, local.has(key) ? { relative: item.relative, error: '本机文件名重复。' } : item);
    }
    const old = new Map(Object.entries(baseline).map(([relative, hash]) => [pathKey(relative), { relative, hash }]));
    const paths = [...new Set([...local.keys(), ...current.keys()])];
    for (const [index, key] of paths.entries()) {
      if (!keep()) break;
      if (index % 10 === 0) progress(`正在同步 ${index + 1} / ${paths.length} 项…`);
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
          } else throw new Error('本机和工作区存在不同的修改，已保留两侧内容。');
        }
        if (previous && previous.relative !== relative) delete updated[previous.relative];
        const hash = localHash ?? remoteHash;
        if (hash) updated[relative] = hash;
      } catch (cause) { result.problems.push(relative + ' · ' + describeError(cause)); }
    }
    return result;
  } finally { await bridge.finish(scanId, updated); }
}

export function VersionFoldersDialog({ bridge, projectId, folders, current, close, changed }: {
  bridge: VersionFolderBridge; projectId: string; folders: string[]; current: string | null; close(): void; changed(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const running = useRef(true);
  const [links, setLinks] = useState<VersionFolderLink[]>([]);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [remote, setRemote] = useState(current ?? '');
  const [choice, setChoice] = useState<{ id: string; directory: string }>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [problems, setProblems] = useState<string[]>([]);
  useEffect(() => {
    dialog.current?.showModal();
    running.current = true;
    void bridge.list(projectId).then(setLinks).catch(cause => setError(describeError(cause)));
    return () => { running.current = false; };
  }, [bridge, projectId]);

  async function action(work: () => Promise<void>) {
    setBusy(true); setError(''); setNotice(''); setProblems([]);
    try { await work(); }
    catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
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
      setLinks(items => [...items, link]); setAdding(false); setName(''); setChoice(undefined);
    });
  }
  function synchronize(link: VersionFolderLink) {
    void action(async () => {
      setNotice('正在读取本机目录…');
      const result = await sync(bridge, link, setNotice, () => running.current);
      setProblems(result.problems);
      setNotice(`已上传 ${result.uploaded} 项，已下载 ${result.received} 项${result.problems.length ? `，${result.problems.length} 项需要查看` : ''}。`);
      changed();
    });
  }
  return <dialog className="agent-settings-dialog version-folders-dialog" ref={dialog} aria-labelledby="version-folders-title"
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <header className="agent-settings-title"><h2 id="version-folders-title">本机版本目录</h2>
      <button className="plain-icon" aria-label="关闭本机版本目录" disabled={busy} onClick={close}><Icon name="close" /></button>
    </header>
    <div className="version-folders-content">
      <div className="version-folder-links">
        {links.map(link => <div className="version-folder-link" key={link.id}>
          <div><strong>{link.name}</strong><small>{link.directory}</small><small>{link.remote || '项目根目录'}</small></div>
          <button type="button" disabled={busy} onClick={() => synchronize(link)}><Icon name="refresh" />同步</button>
          <button type="button" disabled={busy} onClick={() => void action(async () => {
            await bridge.remove(link.id); setLinks(items => items.filter(item => item.id !== link.id));
          })}>断开</button>
        </div>)}
      </div>
      {adding ? <form className="connection-form" onSubmit={event => { event.preventDefault(); connect(); }}>
        <label className="field">本机目录<span className="version-folder-picker"><input readOnly value={choice?.directory ?? ''} />
          <button type="button" disabled={busy} onClick={choose}>选择目录</button></span></label>
        <label className="field">名称<input value={name} required maxLength={80} disabled={busy} onChange={event => setName(event.target.value)} /></label>
        <label className="field">工作区目录<select value={remote} onChange={event => setRemote(event.target.value)}>
          <option value="">项目根目录</option>
          {folders.filter(Boolean).map(folder => <option key={folder} value={folder}>{folder}</option>)}
        </select></label>
        <div className="row"><button className="primary" disabled={busy || !choice || !name.trim()}>连接目录</button>
          <button type="button" disabled={busy} onClick={() => setAdding(false)}>取消</button></div>
      </form> : <button className="primary" disabled={busy} onClick={() => setAdding(true)}><Icon name="plus" />连接本机目录</button>}
      {notice && <p role="status">{notice}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {problems.length > 0 && <ul className="version-folder-problems">{problems.map((problem, index) => <li key={index}>{problem}</li>)}</ul>}
    </div>
  </dialog>;
}
