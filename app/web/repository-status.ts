import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Asset, Project } from '../shared/contracts.ts';
import { api, describeError, json } from './api.ts';
import { desktop } from './desktop.ts';
import { uiText } from './language.ts';

export type Provider = 'git' | 'svn';
export type Change = { path: string; flag: string; staged?: boolean; repoPath?: string };
export type Command = (action:string,value?:string)=>Promise<{output:string}>;
export const statusLabels:Record<string,string> = {
  '=':'无改动', '?':'未跟踪', A:'已添加', M:'已修改', D:'已删除', '!':'缺失', C:'冲突', U:'冲突',
  R:'已替换', T:'类型变化', I:'已忽略', S:'已暂存', P:'部分暂存', draft:'草稿', published:'已入库',
};
export function xml(text:string) {
  const doc=new DOMParser().parseFromString(text,'application/xml');
  if (doc.querySelector('parsererror')) throw Error(uiText('无法解析 SVN 返回的数据。'));
  return doc;
}

export function readSvnRevisionFiles(output: string, relativeUrl: string): Change[] {
  const root = relativeUrl.trim().slice(1).split('/').map(decodeURIComponent).join('/').replace(/\/$/, '') + '/';
  return Array.from(xml(output).querySelectorAll('path')).flatMap(entry => {
    const full = entry.textContent || '';
    return full.startsWith(root) && full !== root
      ? [{ path: full.slice(root.length), repoPath: full.slice(1), flag: entry.getAttribute('action') || 'M' }]
      : [];
  });
}
const svnFlags:Record<string,string> = { normal:'=', unversioned:'?', ignored:'I', added:'A', modified:'M', deleted:'D', missing:'!', conflicted:'C', replaced:'R', obstructed:'T' };

type GitTracking = { hash?: string; paths: ReadonlySet<string>; legacyText?: string };
type GitStatus =
  | { provider: 'git'; repository: 'none' | 'unbound-svn' }
  | { provider: 'git'; repository: 'git'; branch: string; changes: string; tracked: GitTracking };
type SvnStatus = { provider: 'svn'; output: string; changesOnly: boolean };
type StatusReply = GitStatus | SvnStatus;

async function decompressGitPaths(compressed: string) {
  const bytes = Uint8Array.from(atob(compressed), char => char.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  let size = 0;
  const bounded = stream.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.length;
      if (size > 32 * 1024 * 1024) throw Error(uiText('版本状态过大。'));
      controller.enqueue(chunk);
    },
  }));
  const data = await new Response(bounded).arrayBuffer();
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
}

export async function readGitStatus(output: string, previous?: GitStatus): Promise<GitStatus> {
  const data = JSON.parse(output) as { repository?: unknown; changes?: unknown; branch?: unknown;
    tracked?: unknown; trackedHash?: unknown; trackedGzip?: unknown } | null;
  if (data?.repository === 'none' || data?.repository === 'unbound-svn') {
    if (previous && previous.repository === data.repository) return previous;
    return { provider: 'git', repository: data.repository };
  }
  if (typeof data?.changes !== 'string' || typeof data?.branch !== 'string') {
    throw Error(uiText('无法解析 Git 返回的数据。'));
  }
  const { changes, branch } = data;
  const existing = previous?.repository === 'git' ? previous.tracked : undefined;
  const hash = typeof data.trackedHash === 'string' && /^[a-f0-9]{64}$/.test(data.trackedHash) ? data.trackedHash : undefined;
  let tracked: GitTracking;
  if (existing && (hash ? hash === existing.hash : typeof data.tracked === 'string' && data.tracked === existing.legacyText)) {
    tracked = existing;
  } else {
    const contents = typeof data.tracked === 'string' ? data.tracked
      : hash && typeof data.trackedGzip === 'string' ? await decompressGitPaths(data.trackedGzip) : undefined;
    if (contents === undefined) throw Error(uiText('无法解析 Git 返回的数据。'));
    const paths = new Set(contents.split('\0'));
    paths.delete('');
    tracked = { hash, paths, legacyText: hash ? undefined : contents };
  }
  if (previous?.repository === 'git' && previous.tracked === tracked && previous.changes === changes && previous.branch === branch) {
    return previous;
  }
  return { provider: 'git', repository: 'git', branch, changes, tracked };
}

type StatusSnapshot = { repository?: 'git'|'svn'|'none'|'unbound-svn'; branch?:string; rows?:Change[]; marks?:Map<string,string>; error?:string };
export function readRepositoryStatus(reply: StatusReply, assets: Asset[]): StatusSnapshot {
  const { provider } = reply;
  let branch: string | undefined;
  let tracked: ReadonlySet<string> | undefined;
  const marks=new Map<string,string>();
  const rows:Change[]=[];
  const blockedSvnPaths=new Set<string>();
  const inferClean = provider === 'svn' && reply.changesOnly;
  if (provider === 'git') {
    if (reply.repository !== 'git') return { repository: reply.repository };
    branch = reply.branch;
    tracked = reply.tracked.paths;
    for (const record of reply.changes.split('\0')) {
      if (!record) continue;
      const xy=record.slice(0,2), path=record.slice(3).replace(/\/$/,'');
      if (xy==='!!') {marks.set(path,'I');continue;}
      const conflict=['DD','AU','UD','UA','DU','AA','UU'].includes(xy);
      if (conflict) {rows.push({path,flag:'C'});marks.set(path,'C');continue;}
      const staged=xy[0]!=='?' && xy[0]!==' ';
      if(staged) rows.push({path,flag:xy[0],staged});
      if(xy[1]!==' ') rows.push({path,flag:xy[1]});
      marks.set(path,staged ? xy[1]===' '?'S':'P' : xy[1]);
    }
  } else {
    const statusDocument=xml(reply.output);
    if (inferClean && !statusDocument.querySelector('status > target')) throw Error(uiText('无法解析 SVN 返回的数据。'));
    for(const entry of statusDocument.querySelectorAll('entry')) {
      const status=entry.querySelector('wc-status');
      const path=entry.getAttribute('path')?.replaceAll('\\','/');
      if(!path || path==='.' || !status)continue;
      const props=status.getAttribute('props');
      const flag=status.getAttribute('tree-conflicted')==='true' || props==='conflicted' ? 'C'
        : props==='modified' && status.getAttribute('item')==='normal' ? 'M' : svnFlags[status.getAttribute('item') || ''];
      if (!flag) {
        if (inferClean) blockedSvnPaths.add(path);
        continue;
      }
      marks.set(path,flag);
      if (flag!=='=' && flag!=='I') rows.push({path,flag});
    }
  }
  // SVN reports a new directory as one entry. Its imported assets can be selected independently.
  const nested=new Map<string,Change[]>();
  for (const asset of assets) {
    const path=[asset.folder,asset.latest.filename].filter(Boolean).join('/');
    if (marks.has(path) || blockedSvnPaths.has(path)) continue;
    if (tracked?.has(path)) {
      marks.set(path, '=');
      continue;
    }
    let folder=asset.folder;
    while(folder) {
      const flag=marks.get(folder);
      if(flag==='?' || flag==='I') {
        marks.set(path,flag);
        if(provider==='svn' && flag==='?') {
          const entries=nested.get(folder) ?? [];
          entries.push({path,flag});nested.set(folder,entries);
        }
        break;
      }
      // The sparse report omits files in external or otherwise unreported subtrees.
      if (inferClean && (blockedSvnPaths.has(folder) || (flag && flag!=='=' && flag!=='M'))) break;
      folder=folder.substring(0,folder.lastIndexOf('/'));
    }
    if (inferClean && !folder) marks.set(path,'=');
  }
  return { repository:provider,branch,marks,rows:rows.filter(row=>!row.path.split('/').includes('.gamesparker-trash')).flatMap(row=>nested.get(row.path) ?? [row]) };
}

export function useRepositoryStatus(project:Project, assets:Asset[], visible:boolean, hosted = false) {
  const local=project.location?.host.kind==='local';
  const backend:Provider=project.location?.svnUrl?'svn':'git';
  const sparseSvn=backend==='svn' && (!local || Boolean(desktop?.projectDirectories?.supportsSvnFileChanges));
  const run=useCallback<Command>((action,value)=>local?desktop!.projectDirectories!.vcs(project.id,backend,action,value)
    :api('/projects/'+project.id+'/directory/vcs',json('POST',{provider:backend,action,value})),[project.id,local,backend]);
  const [raw,setRaw]=useState<{ projectId: string; reply: StatusReply }>();
  const [error,setError]=useState('');
  const refreshRef=useRef<()=>void>(()=>{});
  const refresh=useCallback(()=>refreshRef.current(),[]);
  const canRead=visible && (hosted || !!project.location && (!local||!!desktop?.projectDirectories));
  useEffect(()=>{
    if(!canRead) {setRaw(undefined);setError('');return;}
    let live=true, busy=false, pending=false;
    let changesOnly = sparseSvn;
    let git: GitStatus | undefined;
    let timer:ReturnType<typeof setTimeout>;
    async function readStatus(): Promise<StatusReply> {
      if (backend === 'git') {
        const hash = git?.repository === 'git' ? git.tracked.hash : undefined;
        const token = typeof DecompressionStream === 'function' ? hash ?? 'snapshot' : undefined;
        const { output } = await run('fileStatus', token);
        git = await readGitStatus(output, git);
        return git;
      }
      if (changesOnly) {
        try {
          const { output } = await run('fileStatusChanges');
          return { provider: 'svn', output, changesOnly };
        } catch (cause) {
          if (!(cause instanceof Error) || cause.cause!==400 || cause.message!=='SVN 操作无效。') throw cause;
          changesOnly=false;
        }
      }
      const { output } = await run('fileStatus');
      return { provider: 'svn', output, changesOnly };
    }
    async function update() {
      clearTimeout(timer);
      if (busy) {pending=true;return;}
      if (!live || document.hidden) return;
      busy=true;
      let delay=local?2200:4000;
      try {
        const reply = await readStatus();
        if (live) {
          setRaw(old => {
            if (old?.projectId === project.id) {
              const previous = old.reply;
              if (previous === reply || (previous.provider === 'svn' && reply.provider === 'svn' &&
                previous.changesOnly === reply.changesOnly && previous.output === reply.output)) return old;
            }
            return { projectId: project.id, reply };
          });
          setError('');
        }
      } catch(cause) {
        git = undefined;
        if(live){setRaw(undefined);setError(describeError(cause));}
        delay=6500;
      } finally {
        busy=false;
        if(live){timer=setTimeout(update,pending?0:delay);pending=false;}
      }
    }
    refreshRef.current=update;void update();
    window.addEventListener('focus',update);document.addEventListener('visibilitychange',update);
    return ()=>{live=false;clearTimeout(timer);refreshRef.current=()=>{};window.removeEventListener('focus',update);document.removeEventListener('visibilitychange',update);};
  },[backend,run,canRead,local,project.id,sparseSvn]);
  const revision=useMemo(()=>assets.map(a=>a.id+a.latest.id+a.folder+a.latest.filename).join('\n'),[assets]);
  const lastRevision=useRef(revision);
  useEffect(()=>{
    if (lastRevision.current===revision) return;
    lastRevision.current=revision;
    refresh();
  },[revision,refresh]);
  const state=useMemo<StatusSnapshot|undefined>(()=>{
    if (!canRead || raw?.projectId!==project.id || raw.reply.provider!==backend) return;
    try {return readRepositoryStatus(raw.reply, assets);}
    catch(cause) {return {error:describeError(cause)};}
  },[raw,backend,assets,canRead,project.id]);
  return { ...state, error:state?.error || error, refresh, run, provider:backend };
}
export type RepositoryStatus=ReturnType<typeof useRepositoryStatus>;
