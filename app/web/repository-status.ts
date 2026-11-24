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

export function readRepositoryStatus(provider:Provider, output:string, assets:Asset[]) {
  const marks=new Map<string,string>();
  const rows:Change[]=[];
  if (provider==='git') {
    const {changes,tracked}=JSON.parse(output) as {changes:string;tracked:string};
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
    for(const entry of xml(output).querySelectorAll('entry')) {
      const status=entry.querySelector('wc-status');
      const path=entry.getAttribute('path')?.replaceAll('\\','/');
      if(!path || path==='.' || !status)continue;
      const props=status.getAttribute('props');
      const flag=status.getAttribute('tree-conflicted')==='true' || props==='conflicted' ? 'C'
        : props==='modified' && status.getAttribute('item')==='normal' ? 'M' : svnFlags[status.getAttribute('item') || ''];
      if (!flag) continue;
      marks.set(path,flag);
      if (flag!=='=' && flag!=='I') rows.push({path,flag});
    }
  }
  // SVN reports a new directory as one entry. Its imported assets can be selected independently.
  const nested=new Map<string,Change[]>();
  for (const asset of assets) {
    const path=[asset.folder,asset.latest.filename].filter(Boolean).join('/');
    if (marks.has(path)) continue;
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
      folder=folder.split('/').slice(0,-1).join('/');
    }
  }
  return { marks,rows:rows.filter(row=>!row.path.split('/').includes('.gamesparker-trash')).flatMap(row=>nested.get(row.path) ?? [row]) };
}

export function useRepositoryStatus(project:Project, assets:Asset[], visible:boolean) {
  const key='gamesparker-vcs-'+project.id;
  const [choice,setChoice]=useState<Provider|undefined>(()=>{const value=localStorage.getItem(key);return value==='git'||value==='svn'?value:undefined;});
  const local=project.location?.host.kind==='local';
  const backend:Provider=project.location?.svnUrl?'svn':'git';
  const run=useCallback<Command>((action,value)=>local?desktop!.projectDirectories!.vcs(project.id,backend,action,value)
    :api('/projects/'+project.id+'/directory/vcs',json('POST',{provider:backend,action,value})),[project.id,local,backend]);
  const [raw,setRaw]=useState<{backend:Provider;output:string}>();
  const [error,setError]=useState('');
  const refreshRef=useRef<()=>void>(()=>{});
  const refresh=useCallback(()=>refreshRef.current(),[]);
  const canRead=visible && !!project.location && (!local||!!desktop?.projectDirectories) && (backend==='svn'||choice!=='svn');
  useEffect(()=>{
    if(!canRead) {setRaw(undefined);setError('');return;}
    let live=true, busy=false, pending=false;
    let timer:ReturnType<typeof setTimeout>;
    async function update() {
      clearTimeout(timer);
      if (busy) {pending=true;return;}
      if (!live || document.hidden) return;
      busy=true;
      let delay=local?2200:4000;
      try {
        const {output}=await run('fileStatus');
        if(live) {
          setRaw(old=>old?.backend===backend && old.output===output?old:{backend,output});
          if (!choice && backend==='git') setChoice('git');
          setError('');
        }
      } catch(cause) {
        if(live){setRaw(undefined);setError(describeError(cause));}
        delay=choice||backend==='svn'?6500:30000;
      } finally {
        busy=false;
        if(live){timer=setTimeout(update,pending?0:delay);pending=false;}
      }
    }
    refreshRef.current=update;void update();
    window.addEventListener('focus',update);document.addEventListener('visibilitychange',update);
    return ()=>{live=false;clearTimeout(timer);refreshRef.current=()=>{};window.removeEventListener('focus',update);document.removeEventListener('visibilitychange',update);};
  },[backend,run,canRead,choice,local]);
  const revision=useMemo(()=>assets.map(a=>a.id+a.latest.id+a.folder+a.latest.filename).join('\n'),[assets]);
  useEffect(()=>{refresh();},[revision,refresh]);
  const state=useMemo<{rows?:Change[];marks?:Map<string,string>;error?:string}|undefined>(()=>{
    if (!canRead || raw?.backend!==backend) return;
    try {return readRepositoryStatus(backend,raw.output,assets);}
    catch(cause) {return {error:describeError(cause)};}
  },[raw,backend,assets,canRead]);
  return {rows:state?.rows, marks:state?.marks, error:state?.error||error, refresh, run,
    provider:(backend==='svn'?'svn':choice ?? (raw?'git':'svn')) as Provider,
    choose:(value:Provider)=>{localStorage.setItem(key,value);setChoice(value);},
  };
}
export type RepositoryStatus=ReturnType<typeof useRepositoryStatus>;
