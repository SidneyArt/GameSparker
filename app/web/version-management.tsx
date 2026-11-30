import { useEffect, useMemo, useRef, useState } from 'react';
import type { Project } from '../shared/contracts.ts';
import { describeError } from './api.ts';
import { desktop } from './desktop.ts';
import { uiText } from './language.ts';
import { ContextMenu } from './asset-context-menu.tsx';
import type { MenuPosition } from './asset-context-menu.tsx';
import { Icon, ToolPopover } from './workspace-chrome.tsx';
import './version-folders.css';

import { readSvnRevisionFiles, statusLabels, xml } from './repository-status.ts';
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
    return readSvnRevisionFiles(output, (await run('repositoryPath')).output);
  }
  const fields = output.split('\0');
  const files = new Map<string,Change>();
  for (let i=0; i+1<fields.length; i+=2) if (fields[i+1]) files.set(fields[i+1],{flag:fields[i],path:fields[i+1]});
  return [...files.values()];
}

const gitOps = [['update','拉取更新'],['push','推送提交'],['publish','首次推送当前分支'],
  ['origin','添加远端 origin','仓库 URL'],['branch','创建并切换分支','新分支名称'],['undoRevision','回退提交','提交哈希']];
const svnOps = [['update','更新工作副本'],['branch','从工作副本创建分支','新分支名称'],['undoRevision','反向合并修订','修订号']];

type Props = { project:Project; editable:boolean; desktopPresentation?:boolean; hosted?:boolean; configure?():void; create?():void; changed():Promise<unknown>; visible:boolean; status:RepositoryStatus; locate(path:string):void };

function BranchChoices({ run, current, select, create }: {
  run:Command; current?:string; select(name:string):void; create():void;
}) {
  const [names,setNames]=useState<string[]>();
  const [error,setError]=useState('');
  useEffect(()=>{
    let live=true;
    run('branches').then(({output})=>{
      if (live) setNames(output.split('\n').filter(line=>line.trim()).map(line=>line.slice(2).trim()));
    }).catch(cause=>{if(live)setError(describeError(cause));});
    return ()=>{live=false;};
  },[run]);
  return <div className="sc-branch-choices">
    <button type="button" onClick={create}><Icon name="plus"/>{uiText('创建并切换分支')}…</button>
    {error ? <p role="alert">{error}</p> : names === undefined ? <p>{uiText('正在读取…')}</p> :
      names.map(name=><button key={name} type="button" disabled={name===current} onClick={()=>select(name)}>
        <Icon name={name===current?'check':'branch'}/><span>{name}</span></button>)}
  </div>;
}

function Repository({project,provider,visible,status,changed,locate,hosted}:Props & {provider:Provider}) {
  const local = project.location?.host.kind === 'local';
  const {run,rows:files,error:statusError}=status;
  const rows=files ?? [];
  const loaded=!!files;
  const [tab,setTab] = useState<'files'|'history'>('files');
  const [selected,check] = useState<string[]>([]);
  const selectedPaths = useMemo(() => new Set(selected), [selected]);
  const [message,setMessage] = useState('');
  const [result,setResult] = useState('');
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const lock = useRef(false);
  const [generation,refresh] = useState(0);
  const [history,setHistory] = useState<Revision[]>();
  const [revision,setRevision] = useState('');
  const [batch,setBatch] = useState<Change[]>();
  const [preview,setPreview] = useState<{path:string;text:string}>();
  const sequence = useRef(0);
  const [menu,setMenu] = useState<{position:MenuPosition;file:Change}>();
  const ops = provider === 'git' ? gitOps : svnOps;
  const [op,setOp] = useState('');
  const [param,setParam] = useState('');
  const [remoteCredentials,setRemoteCredentials] = useState({ username: '', token: '', hasToken: false, clearToken: false });
  const operation = ops.find(row=>row[0]===op);
  const hint = operation?.[2];

  useEffect(()=>{
    if (!files) return;
    const paths=new Set(files.map(file=>file.path));
    check(current=>{
      const available=current.filter(path=>paths.has(path));
      return available.length===current.length ? current : available;
    });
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

  async function execute(action:string,value?:string | string[]) {
    if (lock.current) return;
    lock.current=true; setBusy(true); setError(''); setResult('');
    try {
      if (Array.isArray(value)) {
        if (value.some(path => path.includes('\n'))) throw Error(uiText('无法批量处理文件名含换行的更改。'));
        // Keep the selected paths within the existing argument limit on local and SSH hosts.
        let paths = '';
        for (const path of value) {
          if (paths && paths.length + path.length + 1 > 8192) {
            await run(action, paths);
            paths = '';
          }
          paths = paths ? paths + '\n' + path : path;
        }
        if (paths) await run(action, paths);
        setResult(uiText('操作已完成。'));
      } else {
        const response = await run(action,value);
        setResult(response.output.trim() || uiText('操作已完成。'));
      }
      setOp(''); setParam('');
      if (action === 'origin') setRemoteCredentials({ username: '', token: '', hasToken: false, clearToken: false });
      if (action==='commit' || action==='commitSelected') {setMessage(''); check([]);}
      sequence.current++; setPreview(undefined);
      if (['discard','update','branch','switch','undoRevision'].includes(action)) await changed();
    } catch (cause) { setError(describeError(cause)); }
    finally {lock.current=false; setBusy(false); status.refresh(); refresh(n=>n+1);}
  }
  async function openOperation(key: string, parameter?: string) {
    if (key === 'origin' && hosted) {
      try {
        const { output } = await run('originInfo');
        const { url, username, hasToken } = JSON.parse(output);
        setParam(url);
        setRemoteCredentials({ username, hasToken, token: '', clearToken: false });
        setOp(key);
      } catch (cause) { setError(describeError(cause)); }
      return;
    }
    setParam(key === 'undoRevision' ? revision : '');
    setOp(parameter ? key : '');
    if (!parameter) void execute(key);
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
    return <div className="sc-file" data-selectable={provider==='svn' && !id || undefined} data-history={id ? true : undefined} key={file.path} onContextMenu={e=>{e.preventDefault();setMenu({position:{anchor:e.currentTarget,x:e.clientX,y:e.clientY},file});}}>
      {provider==='svn' && !id && <input type="checkbox" aria-label={uiText('选择')+' '+file.path} checked={selectedPaths.has(file.path)} disabled={busy} onChange={e=>check(e.target.checked?[...selected,file.path]:selected.filter(p=>p!==file.path))}/>}
      <button className="sc-name" title={file.path} onClick={()=>void show(file,id)}><Icon name="document"/><span>{name}</span><small>{file.path.slice(0,-(name?.length || 0))}</small></button>
      <code data-flag={file.flag} title={uiText(statusLabels[file.flag] || file.flag)}>{file.flag}</code>
      {!id && provider==='git' && <button disabled={busy} aria-label={uiText(file.staged?'取消暂存':'暂存文件')+' '+file.path} title={uiText(file.staged?'取消暂存':'暂存文件')} onClick={()=>void execute(file.staged?'unstage':'stage',file.path)}>{file.staged?'−':'+'}</button>}
      {!id && provider==='svn' && file.flag==='?' && <button disabled={busy} aria-label={uiText('添加到 SVN')+' '+file.path} title={uiText('添加到 SVN')} onClick={()=>void execute('addFiles',file.path)}>+</button>}
    </div>;
  }
  const staged=rows.filter(row=>row.staged), working=rows.filter(row=>!row.staged);
  function batchButton(action: 'stage' | 'unstage', files: Change[]) {
    const label = uiText(action === 'stage' ? '暂存全部更改' : '取消暂存全部更改');
    return <button type="button" className="sc-batch" title={label} aria-label={label}
      disabled={busy || !files.length} onClick={()=>void execute(action, files.map(file=>file.path))}>
      {action === 'stage' ? '+' : '−'}
    </button>;
  }
  const commitCount = provider==='git'?staged.length:selected.length;
  return <>
    {provider==='git' && <div className="sc-repo-bar">
      <ToolPopover label={status.branch || uiText(status.branch===''?'分离的 HEAD':'分支')} icon="branch" title={uiText('切换分支')} menuWidth={220}>
        {(close,open)=>open && <BranchChoices run={run} current={status.branch}
          select={name=>{close();void execute('switch',name);}} create={()=>{close();setParam('');setOp('branch');}}/>}
      </ToolPopover>
      <button type="button" className="plain-icon" aria-label={uiText('刷新状态')} title={uiText('刷新状态')} onClick={()=>{status.refresh();refresh(n=>n+1);}}><Icon name="refresh"/></button>
      <ToolPopover label="" title={uiText('更多 Git 操作')} tooltip={uiText('更多 Git 操作')} icon="dots" menuWidth={200}>{close=><>
        {gitOps.filter(([key])=>key!=='branch').map(([key,label,parameter])=><button type="button" key={key} disabled={busy}
          onClick={()=>{close();void openOperation(key,parameter);}}>
          <Icon name={key==='update'?'download':key==='origin'?'link':key==='undoRevision'?'undo':'upload'}/>{uiText(hosted && key === 'origin' ? '配置远端 origin' : label)}{parameter && '…'}
        </button>)}
      </>}</ToolPopover>
    </div>}
    {provider==='git' && hint && <form className="sc-command" onSubmit={e=>{
      e.preventDefault();
      if (!param.trim()) return;
      const { username, token, clearToken } = remoteCredentials;
      void execute(op, hosted && op === 'origin' ? JSON.stringify({ url: param.trim(), username, token, clearToken }) : param.trim());
    }}>
      <label>{uiText(hosted && op === 'origin' ? '配置远端 origin' : operation![1])}<input key={op} autoFocus required placeholder={uiText(hint)} value={param} disabled={busy} onChange={e=>setParam(e.target.value)} /></label>
      {hosted && op === 'origin' && !param.startsWith('ssh:') && <>
        <label>{uiText('远端用户名（可选）')}<input autoComplete="off" value={remoteCredentials.username} disabled={busy} maxLength={128}
          onChange={e => setRemoteCredentials(value => ({ ...value, username: e.target.value }))} /></label>
        <label>{uiText('访问令牌（可选）')}<input type="password" autoComplete="new-password" value={remoteCredentials.token} maxLength={4096}
          placeholder={remoteCredentials.hasToken ? uiText('留空保留已保存的令牌') : undefined} disabled={busy || remoteCredentials.clearToken}
          onChange={e => setRemoteCredentials(value => ({ ...value, token: e.target.value }))} /></label>
        {remoteCredentials.hasToken && <label className="sc-clear-credential"><input type="checkbox" checked={remoteCredentials.clearToken} disabled={busy}
          onChange={e => setRemoteCredentials(value => ({ ...value, clearToken: e.target.checked }))} />{uiText('清除已保存的令牌')}</label>}
      </>}
      <button disabled={busy || !param.trim()}>{uiText('执行')}</button>
      <button type="button" disabled={busy} onClick={()=>setOp('')}>{uiText('取消')}</button>
    </form>}
    <div className="row sc-tabs">{(['files','history'] as const).map(t=><button aria-pressed={t===tab} key={t} onClick={()=>{setTab(t);sequence.current++;setPreview(undefined);setError('');}}><Icon name={t==='files'?'branch':'history'}/>{uiText(t==='files'?'更改':'提交历史')}</button>)}</div>
    {tab==='files' ? <>
      <form className="sc-commit" onSubmit={e=>{e.preventDefault();if(commitCount && message.trim())void execute(provider==='git'?'commit':'commitSelected',provider==='git'?message:JSON.stringify({message,files:selected}));}}>
        <textarea aria-label={uiText('提交说明')} placeholder={uiText('提交说明')} maxLength={1024} value={message} onChange={e=>setMessage(e.target.value)} onKeyDown={e=>{if((e.ctrlKey||e.metaKey)&&e.key==='Enter')e.currentTarget.form?.requestSubmit();}}/>
        <button className="primary" disabled={busy||!commitCount||!message.trim()}><Icon name="check"/>{uiText('提交')}<span className="sc-count">{commitCount}</span></button>
      </form>
      {statusError && <p role="alert" className="error">{statusError}</p>}
      {provider==='git' && staged.length>0 && <section className="sc-list">
        <h3>{uiText('暂存的更改')} <span className="sc-count">{staged.length}</span>{batchButton('unstage', staged)}</h3>
        {staged.map(file=>fileRow(file))}
      </section>}
      <section className="sc-list"><h3>{provider==='svn' && working.length>0 && <input type="checkbox" aria-label={uiText('全选')} disabled={busy} checked={working.length===selected.length} onChange={e=>check(e.target.checked?working.map(f=>f.path):[])}/>} {uiText('工作副本变更')} <span className="sc-count">{working.length}</span>{provider==='git' && batchButton('stage', working)}</h3>
        {working.map(file=>fileRow(file))}
        {!working.length && !statusError && <p>{uiText(loaded?'工作副本没有改动。':'正在读取工作副本…')}</p>}
      </section>
    </> : <section className="sc-list sc-timeline">{!error && !history?.length && <p>{uiText(history?'尚无提交。':'正在读取…')}</p>}{history?.map(item=><div key={item.id}>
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
    {provider==='svn' && <details className="sc-operations"><summary>{uiText('仓库操作')}</summary>
      <div className="sc-action-list">{ops.map(([key,label,parameter])=><button type="button" disabled={busy} key={key}
        aria-pressed={op===key} onClick={()=>{setParam('');setOp(parameter?key:'');if(!parameter)void execute(key);}}>{uiText(label)}{parameter && '…'}</button>)}</div>
      {hint && <form onSubmit={e=>{e.preventDefault();if(param.trim())void execute(op,param);}}>
        <label>{uiText(operation![1])}<input autoFocus required aria-label={uiText(hint)} placeholder={uiText(hint)} value={param} onChange={e=>setParam(e.target.value)}/></label>
        <button disabled={busy || !param.trim()}>{uiText('执行')}</button>
      </form>}
    </details>}
    {error && <p role="alert" className="error sc-error">{error}</p>}{result && <details className="sc-output"><summary>{uiText('命令输出')}</summary><pre className="project-svn-output">{result}</pre></details>}
  </>;
}
export function VersionManagement(props:Props) {
  const {project,editable,desktopPresentation,hosted,configure,create}=props;
  const location=project.location, svnUrl=location?.svnUrl;
  const {provider,repository,error,run,refresh}=props.status;
  const [initializing,setInitializing]=useState(false);
  const [initError,setInitError]=useState('');
  const localBrowser=location?.host.kind==='local' && !desktop?.projectDirectories;
  const readOnlySetup=desktopPresentation && !editable;
  const canSetUpRepository=(location || hosted) && !localBrowser && editable && (repository==='none' || repository==='unbound-svn');
  async function initialize() {
    if (initializing) return;
    setInitializing(true); setInitError('');
    try { await run('init'); refresh(); }
    catch(cause) {setInitError(describeError(cause));}
    finally {setInitializing(false);}
  }
  let content;
  if (readOnlySetup || canSetUpRepository) content=<section className="svn-empty">
    <Icon name="branch"/><p>{uiText(repository==='unbound-svn'
      ? '此目录是 SVN 工作副本，请连接对应仓库。' : '此工程尚未启用版本管理。')}</p>
    <div className="sc-setup-actions">
      {(readOnlySetup || repository==='none') && <button type="button" disabled={readOnlySetup || initializing}
        onClick={editable ? () => void initialize() : undefined}>{uiText('初始化 Git 仓库')}</button>}
      {(readOnlySetup || configure) && <button type="button" disabled={readOnlySetup || initializing}
        onClick={editable ? configure : undefined}>{uiText('连接 SVN')}</button>}
    </div>
    {initError && <p role="alert" className="error">{initError}</p>}
  </section>;
  else if (localBrowser) content=<p>{uiText('请在绑定此目录的桌面客户端中管理工作副本。')}</p>;
  else if (!location && !hosted) content=<section className="svn-empty"><Icon name="folder"/><p>{uiText('新建目录工程时可以连接版本管理。')}</p>
    {create && <button onClick={create}>{uiText('新建目录工程')}</button>}</section>;
  else if (!editable) content=<p>{uiText('当前工程处于只读状态。')}</p>;
  else if (!repository && !svnUrl) content=error ? <section className="svn-empty"><p role="alert">{error}</p>
    <button onClick={refresh}>{uiText('重试')}</button></section> : <p>{uiText('正在读取工作副本…')}</p>;
  else content=<Repository key={project.id+provider} {...props} hosted={hosted && !location} provider={provider}/>;
  return <div className="svn-page"><header><div><small>{project.name}</small><h2>{uiText('版本管理')}</h2></div>
    {(svnUrl || repository==='git') && <div className="sc-provider"><span>{svnUrl?'SVN':'Git'}</span>
      {svnUrl && configure && <button className="plain-icon" aria-label={uiText('连接设置')} title={uiText('连接设置')} onClick={configure}><Icon name="settings"/></button>}</div>}
  </header>{content}</div>;
}
