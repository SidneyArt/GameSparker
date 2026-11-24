import { useEffect, useRef, useState } from 'react';
import type { Project } from '../shared/contracts.ts';
import { describeError } from './api.ts';
import { desktop } from './desktop.ts';
import { uiText } from './language.ts';
import { ContextMenu } from './asset-context-menu.tsx';
import type { MenuPosition } from './asset-context-menu.tsx';
import { Icon } from './workspace-chrome.tsx';
import './version-folders.css';

import { statusLabels, xml } from './repository-status.ts';
import type { Change, Command, Provider, RepositoryStatus } from './repository-status.ts';
type Revision = { id:string; title:string; author:string; date:string };
function revisions(provider: Provider, output: string): Revision[] {
  if (provider === 'svn') return Array.from(xml(output).querySelectorAll('logentry')).map(entry => ({
    id:entry.getAttribute('revision')!, title:entry.querySelector('msg')?.textContent || '',
    author:entry.querySelector('author')?.textContent || '', date:entry.querySelector('date')?.textContent?.slice(0,10) || '',
  }));
  return output.split('\0').filter(Boolean).map(line => {
    const [id,date,author,...title] = line.split('\x1f');
    return {id,date,author,title:title.join(' ')};
  });
}
async function revisionFiles(provider: Provider, run: Command, id: string): Promise<Change[]> {
  const {output} = await run('revisionFiles',id);
  if (provider === 'svn') {
    const root = decodeURI((await run('repositoryPath')).output.trim().slice(1)).replace(/\/$/, '') + '/';
    return Array.from(xml(output).querySelectorAll('path')).flatMap(entry => {
      const full = entry.textContent || '';
      return full.startsWith(root) && full !== root ? [{path:full.slice(root.length), repoPath:full.slice(1), flag:entry.getAttribute('action') || 'M'}] : [];
    });
  }
  const fields = output.split('\0');
  const files = new Map<string,Change>();
  for (let i=0; i+1<fields.length; i+=2) if (fields[i+1]) files.set(fields[i+1],{flag:fields[i],path:fields[i+1]});
  return [...files.values()];
}

const gitOps = [['init','初始化仓库'],['branches','分支列表'],['branch','创建并切换分支','新分支名称'],['switch','切换分支','已有分支名称'],
  ['undoRevision','回退提交','提交哈希'],['origin','添加远端 origin','仓库 URL'],['publish','首次推送当前分支'],['push','推送提交'],['update','拉取更新']];
const svnOps = [['update','更新工作副本'],['branch','从工作副本创建分支','新分支名称'],['undoRevision','反向合并修订','修订号']];

type Props = { project:Project; editable:boolean; configure?():void; create?():void; changed():Promise<unknown>; visible:boolean; status:RepositoryStatus; locate(path:string):void };

function Repository({project,provider,visible,status,changed,locate}:Props & {provider:Provider}) {
  const local = project.location?.host.kind === 'local';
  const {run,rows:files,error:statusError}=status;
  const rows=files ?? [];
  const loaded=!!files;
  const [tab,setTab] = useState<'files'|'history'>('files');
  const [selected,check] = useState<string[]>([]);
  const [message,setMessage] = useState('');
  const [result,setResult] = useState('');
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const lock = useRef(false);
  const [generation,refresh] = useState(0);
  const [history,setHistory] = useState<Revision[]>([]);
  const [revision,setRevision] = useState('');
  const [batch,setBatch] = useState<Change[]>();
  const [preview,setPreview] = useState<{path:string;text:string}>();
  const sequence = useRef(0);
  const [menu,setMenu] = useState<{position:MenuPosition;file:Change}>();
  const ops = provider === 'git' ? gitOps : svnOps;
  const [op,setOp] = useState('');
  const [param,setParam] = useState('');
  const operation = ops.find(row=>row[0]===op);
  const hint = operation?.[2];

  useEffect(()=>{
    if (!files) return;
    const paths=new Set(files.map(file=>file.path));
    check(current=>current.filter(path=>paths.has(path)));
  },[files]);
  useEffect(() => {
    if (!visible || tab !== 'history') return;
    let alive = true;
    void run('revisions').then(({output})=>revisions(provider,output)).then(list=>{if(alive)setHistory(list);})
      .catch(cause=>{if(alive)setError(describeError(cause));});
    return ()=>{alive=false;};
  },[visible,tab,run,provider,generation]);
  useEffect(() => {
    setBatch(undefined);
    if (!revision) return;
    let alive=true;
    void revisionFiles(provider,run,revision).then(files=>{if(alive)setBatch(files);}).catch(cause=>{if(alive)setError(describeError(cause));});
    return ()=>{alive=false;};
  },[revision,run,provider,generation]);

  async function execute(action:string,value?:string) {
    if (lock.current) return;
    lock.current=true; setBusy(true); setError(''); setResult('');
    try {
      const response = await run(action,value);
      setResult(response.output.trim() || uiText('操作已完成。'));
      if (action==='commit' || action==='commitSelected') {setMessage(''); check([]);}
      sequence.current++; setPreview(undefined);
      if (['discard','update','branch','switch','undoRevision'].includes(action)) await changed();
    } catch (cause) { setError(describeError(cause)); }
    finally {lock.current=false; setBusy(false); status.refresh(); refresh(n=>n+1);}
  }
  async function show(file:Change, id?:string) {
    const seq=++sequence.current;
    setPreview({path:file.path,text:uiText('正在读取…')});
    try {
      const response = id ? await run('revisionDiff',JSON.stringify({revision:id,path:file.repoPath ?? file.path,deleted:file.flag==='D'}))
        : await run(file.flag==='?' ? 'previewFile' : file.staged ? 'stagedDiff' : 'diff',file.path);
      if(seq===sequence.current)setPreview({path:file.path,text:response.output || uiText('没有文本差异。')});
    } catch(cause) {if(seq===sequence.current)setPreview({path:file.path,text:describeError(cause)});}
  }
  function fileRow(file:Change, id?:string) {
    const name = file.path.split('/').at(-1);
    return <div className="sc-file" key={file.path} onContextMenu={e=>{e.preventDefault();setMenu({position:{anchor:e.currentTarget,x:e.clientX,y:e.clientY},file});}}>
      {provider==='svn' && !id && <input type="checkbox" aria-label={uiText('选择')+' '+file.path} checked={selected.includes(file.path)} disabled={busy} onChange={e=>check(e.target.checked?[...selected,file.path]:selected.filter(p=>p!==file.path))}/>}
      <button className="sc-name" title={file.path} onClick={()=>void show(file,id)}><Icon name="document"/><span>{name}</span><small>{file.path.slice(0,-(name?.length || 0))}</small></button>
      <code data-flag={file.flag} title={uiText(statusLabels[file.flag] || file.flag)}>{file.flag}</code>
      {!id && provider==='git' && <button disabled={busy} aria-label={uiText(file.staged?'取消暂存':'暂存文件')+' '+file.path} title={uiText(file.staged?'取消暂存':'暂存文件')} onClick={()=>void execute(file.staged?'unstage':'stage',file.path)}>{file.staged?'−':'+'}</button>}
      {!id && provider==='svn' && file.flag==='?' && <button disabled={busy} title={uiText('添加到 SVN')} onClick={()=>void execute('addFiles',file.path)}>+</button>}
    </div>;
  }
  const staged=rows.filter(row=>row.staged), working=rows.filter(row=>!row.staged);
  const commitCount = provider==='git'?staged.length:selected.length;
  return <>
    <div className="row sc-tabs">{(['files','history'] as const).map(t=><button aria-pressed={t===tab} key={t} onClick={()=>{setTab(t);sequence.current++;setPreview(undefined);setError('');}}><Icon name={t==='files'?'branch':'history'}/>{uiText(t==='files'?'更改':'提交历史')}</button>)}</div>
    {tab==='files' ? <>
      <form className="sc-commit" onSubmit={e=>{e.preventDefault();if(commitCount && message.trim())void execute(provider==='git'?'commit':'commitSelected',provider==='git'?message:JSON.stringify({message,files:selected}));}}>
        <textarea aria-label={uiText('提交说明')} placeholder={uiText('提交说明')} maxLength={1024} value={message} onChange={e=>setMessage(e.target.value)} onKeyDown={e=>{if((e.ctrlKey||e.metaKey)&&e.key==='Enter')e.currentTarget.form?.requestSubmit();}}/>
        <button className="primary" disabled={busy||!commitCount||!message.trim()}><Icon name="check"/>{uiText('提交')}<span className="sc-count">{commitCount}</span></button>
      </form>
      {statusError && <p role="alert" className="error">{statusError}</p>}
      {provider==='git' && staged.length>0 && <section className="sc-list"><h3>{uiText('暂存的更改')} <span className="sc-count">{staged.length}</span></h3>{staged.map(file=>fileRow(file))}</section>}
      <section className="sc-list"><h3>{provider==='svn' && working.length>0 && <input type="checkbox" aria-label={uiText('全选')} disabled={busy} checked={working.length===selected.length} onChange={e=>check(e.target.checked?working.map(f=>f.path):[])}/>} {uiText('工作副本变更')} <span className="sc-count">{working.length}</span></h3>
        {working.map(file=>fileRow(file))}
        {!working.length && !statusError && <p>{uiText(loaded?'工作副本没有改动。':'正在读取工作副本…')}</p>}
      </section>
    </> : <section className="sc-list sc-timeline">{history.map(item=><div key={item.id}>
      <button className="sc-revision" aria-expanded={item.id===revision} onClick={()=>{setRevision(item.id===revision?'':item.id);sequence.current++;setPreview(undefined);}}>
        <span className="sc-subject" title={item.title}>{item.title||item.id}</span>
        <small><span>{item.author} · {item.date}</span><code title={item.id}>{provider==='svn'?'r':''}{item.id.slice(0,9)}</code></small></button>
      {item.id===revision && (batch ? batch.map(file=>fileRow(file,item.id)) : <p>{uiText('正在读取…')}</p>)}
    </div>)}</section>}
    {preview && <section className="sc-list"><header><strong>{preview.path}</strong><button aria-label={uiText('关闭')} onClick={()=>{sequence.current++;setPreview(undefined);}}>×</button></header><pre className="sc-diff">{preview.text.split('\n').map((line,i)=><span key={i} data-line={line[0]}>{line}{'\n'}</span>)}</pre></section>}
    {menu && <ContextMenu name={menu.file.path} request={menu.position} className="asset-context-menu" onClose={()=>setMenu(undefined)} items={[
      {label:uiText('在项目目录中定位'),icon:'folderLocate',run:()=>locate(menu.file.path)},
      ...(local && desktop?.projectDirectories?.locateFile ? [{label:uiText('在资源管理器中打开'),icon:'folder' as const,run:()=>void desktop!.projectDirectories!.locateFile!(project.id,menu.file.path).catch(cause=>setError(describeError(cause)))}] : []),
      ...(tab==='files' && !menu.file.staged && menu.file.flag!=='?' ? [{label:uiText('撤销未提交修改'),icon:'trash' as const,disabled:busy,run:()=>{if(window.confirm(uiText('撤销未提交修改')+' '+menu.file.path+'？'))void execute('discard',menu.file.path);}}] : [])
    ]}/>}
    <details className="sc-operations"><summary>{uiText('仓库操作')}</summary>
      <div className="sc-action-list">{ops.map(([key,label,parameter])=><button type="button" disabled={busy} key={key}
        aria-pressed={op===key} onClick={()=>{setParam('');setOp(parameter?key:'');if(!parameter)void execute(key);}}>{uiText(label)}{parameter && '…'}</button>)}</div>
      {hint && <form onSubmit={e=>{e.preventDefault();if(param.trim())void execute(op,param);}}>
        <label>{uiText(operation![1])}<input autoFocus required aria-label={uiText(hint)} placeholder={uiText(hint)} value={param} onChange={e=>setParam(e.target.value)}/></label>
        <button disabled={busy || !param.trim()}>{uiText('执行')}</button>
      </form>}
    </details>
    {error && <p role="alert" className="error sc-error">{error}</p>}{result && <details className="sc-output"><summary>{uiText('命令输出')}</summary><pre className="project-svn-output">{result}</pre></details>}
  </>;
}
export function VersionManagement(props:Props) {
  const {project,editable,configure,create}=props;
  const location=project.location, svnUrl=location?.svnUrl;
  const {provider,choose}=props.status;
  const localBrowser=location?.host.kind==='local' && !desktop?.projectDirectories;
  return <div className="svn-page"><header><div><small>{project.name}</small><h2>{uiText('版本管理')}</h2></div>
    {svnUrl ? configure && <button onClick={configure}><Icon name="settings"/>{uiText('连接设置')}</button> : location &&
      <select aria-label={uiText('版本管理')} value={provider} onChange={e=>choose(e.target.value as Provider)}><option value="git">Git</option><option value="svn">SVN</option></select>}</header>
    {localBrowser ? <p>{uiText('请在绑定此目录的桌面客户端中管理工作副本。')}</p> : !location || provider==='svn' && !svnUrl ?
      <section className="svn-empty"><Icon name="branch"/><p>{uiText(location?'当前工程没有关联 SVN 仓库。':'新建目录工程时可以连接 SVN 仓库。')}</p>{(configure||create) && <button onClick={configure || create}>{uiText(configure?'连接 SVN':'新建目录工程')}</button>}</section>
      : !editable ? <p>{uiText('当前工程处于只读状态。')}</p> : <Repository key={provider} {...props} provider={provider}/>}
  </div>;
}
