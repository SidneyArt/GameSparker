import { uiText } from './language.ts';
import { useEffect, useRef, useState } from 'react';
import type { Project } from '../shared/contracts.ts';
import { api, describeError } from './api.ts';
import { desktop } from './desktop.ts';
import { Icon } from './workspace-chrome.tsx';

export interface BlenderInputListing { entries: { name: string; directory: boolean }[]; nextOffset?: number }

export function BlenderInputPicker({ project, choose, close }: { project: Project; choose(path: string): void; close(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [path,setPath] = useState('');
  const [offset,setOffset] = useState(0);
  const [listing,setListing] = useState<BlenderInputListing>();
  const [error,setError] = useState('');
  const [revision,retry] = useState(0);
  const local = project.location?.host.kind === 'local';
  useEffect(() => { dialog.current?.showModal(); },[]);
  useEffect(() => {
    const request = new AbortController();
    setError(''); setListing(undefined);
    const read = async () => {
      if (!local) return api<BlenderInputListing>(`/projects/${project.id}/blender-inputs?` + new URLSearchParams({ path,offset: String(offset) }),
        { signal: request.signal });
      if (!desktop?.agent?.blenderInputs) throw new Error('请在绑定工程的新版桌面客户端中选择文件。');
      return desktop.agent.blenderInputs(project.id,path,offset);
    };
    void read().then(value => { if (!request.signal.aborted) setListing(value); })
      .catch(cause => { if (!request.signal.aborted) setError(describeError(cause)); });
    return () => request.abort();
  },[project.id,local,path,offset,revision]);
  function navigate(directory: string) { setPath(directory); setOffset(0); }
  return <dialog ref={dialog} className="blender-file-picker" onClose={close} aria-label={uiText("选择 Blender 工程文件")}>
    <header><strong>{uiText("选择 Blender 工程文件")}</strong><button type="button" className="plain-icon" aria-label={uiText("关闭文件选择")} onClick={close}><Icon name="close" /></button></header>
    <div className="row"><button type="button" disabled={!path} onClick={() => navigate(path.split('/').slice(0,-1).join('/'))}>{uiText("上一级")}</button>
      <span className="truncate" title={path}>{path || project.name}</span></div>
    {error ? <p role="alert" className="error">{uiText(error)} <button onClick={() => retry(n => n+1)}>{uiText("重试")}</button></p>
      : !listing ? <small role="status">{uiText("正在读取工程目录…")}</small> : <>
      <div className="blender-file-list">{listing.entries.map(entry => {
        const relative = [path,entry.name].filter(Boolean).join('/');
        return <button type="button" key={entry.name} title={relative}
          onClick={() => entry.directory ? navigate(relative) : choose(relative)}>
          <Icon name={entry.directory ? 'folder' : 'document'} /><span>{entry.name}</span></button>;
      })}{!listing.entries.length && <small>{uiText("目录为空")}</small>}</div>
      {(offset > 0 || listing.nextOffset !== undefined) && <div className="row"><button type="button" disabled={!offset}
        onClick={() => setOffset(Math.max(0,offset-160))}>{uiText("上一页")}</button><button type="button" disabled={listing.nextOffset === undefined}
        onClick={() => setOffset(listing.nextOffset!)}>{uiText("下一页")}</button></div>}
    </>}
  </dialog>;
}
