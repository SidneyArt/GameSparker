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
const svnFlags:Record<string,string> = { normal:'=', unversioned:'?', ignored:'I', added:'A', modified:'M', deleted:'D', missing:'!', conflicted:'C', replaced:'R', obstructed:'T' };

type StatusSnapshot = { repository?: 'git'|'svn'|'none'|'unbound-svn'; branch?:string; rows?:Change[]; marks?:Map<string,string>; error?:string };
export function readRepositoryStatus(provider:Provider, output:string, assets:Asset[], changesOnly = false): StatusSnapshot {
  let branch: string | undefined;
  const marks=new Map<string,string>();
  const rows:Change[]=[];
  const blockedSvnPaths=new Set<string>();
  const inferClean=provider==='svn' && changesOnly;
  if (provider==='git') {
    const data=JSON.parse(output);
    if (data.repository==='none' || data.repository==='unbound-svn') return { repository:data.repository };
    const {changes,tracked}=data as {changes:string;tracked:string};
    branch=data.branch;
    for (const path of tracked.split('\0')) if (path) marks.set(path,'=');
    for (const record of changes.split('\0')) {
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
    const statusDocument=xml(output);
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

export function useRepositoryStatus(project:Project, assets:Asset[], visible:boolean) {
  const local=project.location?.host.kind==='local';
  const backend:Provider=project.location?.svnUrl?'svn':'git';
  const sparseSvn=backend==='svn' && (!local || Boolean(desktop?.projectDirectories?.supportsSvnFileChanges));
  const run=useCallback<Command>((action,value)=>local?desktop!.projectDirectories!.vcs(project.id,backend,action,value)
    :api('/projects/'+project.id+'/directory/vcs',json('POST',{provider:backend,action,value})),[project.id,local,backend]);
  const [raw,setRaw]=useState<{projectId:string;backend:Provider;output:string;changesOnly:boolean}>();
  const [error,setError]=useState('');
  const refreshRef=useRef<()=>void>(()=>{});
  const refresh=useCallback(()=>refreshRef.current(),[]);
  const canRead=visible && !!project.location && (!local||!!desktop?.projectDirectories);
  useEffect(()=>{
    if(!canRead) {setRaw(undefined);setError('');return;}
    let live=true, busy=false, pending=false;
    let changesOnly=sparseSvn;
    let timer:ReturnType<typeof setTimeout>;
    async function readStatus() {
      if (changesOnly) {
        try {
          return await run('fileStatusChanges');
        } catch (cause) {
          if (!(cause instanceof Error) || cause.cause!==400 || cause.message!=='SVN 操作无效。') throw cause;
          changesOnly=false;
        }
      }
      return run('fileStatus');
    }
    async function update() {
      clearTimeout(timer);
      if (busy) {pending=true;return;}
      if (!live || document.hidden) return;
      busy=true;
      let delay=local?2200:4000;
      try {
        const {output}=await readStatus();
        if(live) {
          setRaw(old=>old?.projectId===project.id && old.backend===backend && old.changesOnly===changesOnly && old.output===output
            ? old : {projectId:project.id,backend,output,changesOnly});
          setError('');
        }
      } catch(cause) {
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
    if (!canRead || raw?.projectId!==project.id || raw.backend!==backend) return;
    try {return readRepositoryStatus(backend,raw.output,assets,raw.changesOnly);}
    catch(cause) {return {error:describeError(cause)};}
  },[raw,backend,assets,canRead,project.id]);
  return { ...state, error:state?.error || error, refresh, run, provider:backend };
}
export type RepositoryStatus=ReturnType<typeof useRepositoryStatus>;
