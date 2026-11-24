import { uiText } from './language.ts';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Project } from '../shared/contracts.ts';
import { api, describeError, json } from './api.ts';
import { desktop } from './desktop.ts';
import type { SvnAction } from './desktop.ts';
import { Icon } from './workspace-chrome.tsx';
import './version-folders.css';

const states: Record<string, string> = {
  '?': '未跟踪', A: '已添加', M: '已修改', D: '已删除', '!': '缺失', C: '冲突', R: '已替换', '~': '类型变化', I: '已忽略', X: '外部目录',
};

const gitActions = [
  ['status','文件状态',''], ['init','初始化仓库',''], ['stage','暂存文件','每行一个相对路径'], ['unstage','取消暂存','每行一个相对路径'],
  ['commit','提交暂存区','提交说明'], ['history','提交历史',''], ['undoRevision','回退提交','提交哈希'],
  ['branches','分支列表',''], ['branch','创建并切换分支','新分支名称'], ['switch','切换分支','已有分支名称'],
  ['discard','放弃未暂存修改','每行一个相对路径'], ['origin','添加远端 origin','HTTPS 或 SSH 仓库 URL'], ['publish','首次推送当前分支',''],
  ['update','拉取更新',''], ['push','推送提交',''],
];
const svnActions = [
  ['history','提交历史',''], ['commitFiles','提交选定文件','首行填写提交说明，后续每行一个相对路径'],
  ['discard','撤销未提交修改','每行一个相对路径'], ['branch','从工作副本创建分支','新分支名称'], ['undoRevision','反向合并修订','修订号'],
];

function RepositoryActions({ project, provider, changed }: { project:Project; provider:'git'|'svn'; changed():Promise<unknown> }) {
  const options = provider === 'git' ? gitActions : svnActions;
  const [action,select] = useState(options[0][0]);
  const [value,setValue] = useState('');
  const [result,setResult] = useState('');
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const lock = useRef(false);
  const hint = options.find(row => row[0] === action)?.[2];
  const run = useCallback((op:string, arg?:string) => project.location?.host.kind === 'local'
        ? desktop!.projectDirectories!.vcs(project.id,provider,op,arg)
        : api<{output:string}>(`/projects/${project.id}/directory/vcs`, json('POST',{provider,action:op,value:arg})), [project.id, project.location?.host.kind, provider]);
  const [files,setFiles] = useState<string[]>([]);
  const [generation,refresh] = useState(0);
  useEffect(() => {
    if (provider !== 'git') return;
    let live = true;
    void run('files').then(r => {if(live) setFiles(r.output.split('\0').filter(Boolean));})
      .catch(() => {if(live) setFiles([]);});
    return () => {live = false;};
  },[provider,run,generation]);
  async function execute() {
    if (lock.current || action === 'discard' && !window.confirm(uiText('放弃这些路径上的未提交修改？') + '\n' + value)) return;
    lock.current = true; setBusy(true); setError(''); setResult('');
    try {
      const response = await run(action,value);
      setResult(response.output.trim() || uiText('操作已完成。')); setValue(''); refresh(n=>n+1);
      if (provider === 'svn' || ['discard','update','branch','switch','undoRevision'].includes(action)) await changed();
    } catch (cause) { setError(describeError(cause)); }
    finally { lock.current = false; setBusy(false); }
  }
  return <form className="svn-form" onSubmit={e=>{e.preventDefault();void execute();}}>
    <label className="field">{provider === 'git' ? 'Git' : 'SVN'}<select disabled={busy} value={action} onChange={e=>{select(e.target.value);setValue('');setError('');setResult('');}}>
      {options.map(([key,label])=><option key={key} value={key}>{uiText(label)}</option>)}</select></label>
    {files.length > 0 && <div className="svn-changes">{files.map(row => {
      const filename = row.slice(3);
      const selectable = action === 'stage' || action === 'unstage';
      const selected = value.split('\n').includes(filename);
      return <label key={filename} className="row">{selectable && <input disabled={busy || filename.includes('\n')} type="checkbox" checked={selected} onChange={() => setValue(current =>
        (selected ? current.split('\n').filter(p=>p!==filename) : [...current.split('\n').filter(Boolean),filename]).join('\n'))} />}
        <code title="暂存区 / 工作区">{row.slice(0,2)}</code><span>{filename}</span></label>;
    })}</div>}
    {hint && <label className="field">{uiText(hint)}<textarea required disabled={busy} value={value} onChange={e=>setValue(e.target.value)} /></label>}
    <button disabled={busy || Boolean(hint && !value.trim())}>{uiText(options.find(row=>row[0]===action)![1])}</button>
    {error && <p role="alert" className="error">{error}</p>}
    {result && <pre className="project-svn-output" role="status">{result}</pre>}
  </form>;
}

export function VersionManagement({ project, editable, configure, create, changed }: {
  project: Project; editable: boolean; configure?(): void; create?(): void; changed(): Promise<unknown>;
}) {
  const location = project.location;
  const svnUrl = location?.svnUrl;
  const local = location?.host.kind === 'local';
  const bridge = desktop?.projectDirectories;
  const available = Boolean(svnUrl && editable && (!local || bridge));
  const [status, setStatus] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<'add' | 'commit'>();
  const [value, setValue] = useState('');
  const [output, setOutput] = useState('');
  const [error, setError] = useState('');
  const locked = useRef(false);
  const execute = useCallback((action: SvnAction, message?: string, signal?: AbortSignal) => local
    ? bridge!.svn(project.id, action, message)
    : api<{ output: string }>(`/projects/${project.id}/directory/svn`, { ...json('POST', { action, message }), signal }),
  [local, bridge, project.id]);
  useEffect(() => {
    setStatus(undefined); setOutput(''); setError(''); setForm(undefined);
    if (!available) return;
    const request = new AbortController();
    setBusy(true);
    void execute('status', undefined, request.signal).then(result => { if (!request.signal.aborted) setStatus(result.output); })
      .catch(cause => { if (!request.signal.aborted) setError(describeError(cause)); })
      .finally(() => { if (!request.signal.aborted) setBusy(false); });
    return () => request.abort();
  }, [execute, available, svnUrl]);
  async function run(action: SvnAction, message?: string) {
    if (!available || busy || locked.current) return;
    locked.current = true; setBusy(true); setError(''); setOutput('');
    try {
      const result = await execute(action, message);
      if (action === 'status') setStatus(result.output);
      else {
        setForm(undefined); setValue('');
        setOutput(result.output.trim() || '操作已完成。');
        setStatus((await execute('status')).output);
        if (action === 'update') await changed();
      }
    } catch (cause) { setError(describeError(cause)); }
    finally { locked.current = false; setBusy(false); }
  }
  const [provider, setProvider] = useState(() => localStorage.getItem('gamesparker-vcs-' + project.id) === 'git' ? 'git' : 'svn');
  const localBrowser = local && !bridge;
  return <div className="svn-page">
    <header><div><small>{project.name}</small><h2>{uiText("版本管理")}</h2></div>
      {svnUrl && configure && <button disabled={busy} onClick={configure}><Icon name="settings" />{uiText("连接设置")}</button>}</header>
    {!svnUrl ? <section className="svn-empty">
      <Icon name="branch" /><h3>{uiText("选择版本管理")}</h3>
      {location && <label className="field">{uiText('版本管理')}<select value={provider} onChange={e=>{setProvider(e.target.value);localStorage.setItem('gamesparker-vcs-'+project.id,e.target.value);}}>
        <option value="git">Git</option><option value="svn">SVN</option></select></label>}
      {provider === 'svn' && <><p>{localBrowser ? uiText("请在绑定工程目录的桌面客户端中连接 SVN。") : configure ? uiText("连接 SVN 仓库后，可在这里查看、更新和提交工作副本的改动。")
        : create ? uiText("新建目录工程时可以连接 SVN 仓库。") : uiText("当前工程没有关联 SVN 仓库。")}</p>
      {!localBrowser && (configure ? <button className="primary" onClick={configure}>{uiText("连接 SVN")}</button>
        : create && <button onClick={create}>{uiText("新建目录工程")}</button>)}
      </>}
      {provider === 'git' && localBrowser && <p>{uiText('请在绑定工程目录的桌面客户端中操作。')}</p>}
      {provider === 'git' && location && editable && !localBrowser && <RepositoryActions key={project.id} project={project} provider="git" changed={changed} />}
    </section> : <>
      <dl className="svn-repository"><div><dt>{uiText("SVN 仓库")}</dt><dd>{svnUrl}</dd></div>
        <div><dt>{uiText("工作副本")}</dt><dd>{local ? uiText("本机") : location?.host.kind === 'ssh' ? location.host.destination : ''} · {location?.directory}</dd></div></dl>
      {available ? <>
        <header className="svn-changes-heading"><h3>{uiText("工作副本变更")}</h3><button disabled={busy} onClick={() => void run('status')}><Icon name="refresh" />{uiText("刷新状态")}</button></header>
        <div className="svn-changes" aria-busy={busy}>
          {status?.trim() ? status.split(/\r?\n/).filter(Boolean).map((line, index) => {
            const entry = /^([ A-Z?!~+]{7}) (.+)$/.exec(line);
            if (!entry) return <code key={index}>{line}</code>;
            const [, flags, filename] = entry;
            return <div key={index}><small>{uiText(states[flags.trim()[0]] ?? flags.trim())}</small><code>{filename}</code>
              {flags[0] === '?' && <button disabled={busy} onClick={() => void run('add', local ? filename.replaceAll('\\', '/') : filename)}>{uiText("添加到 SVN")}</button>}</div>;
          }) : <p role="status">{busy && status === undefined ? uiText("正在读取工作副本…") : status !== undefined ? uiText("工作副本没有改动。") : uiText("工作副本状态尚未读取。")}</p>}
        </div>
        <div className="row svn-actions">
          <button disabled={busy} onClick={() => void run('update')}><Icon name="download" />{uiText("更新工作副本")}</button>
          <button disabled={busy} onClick={() => { setForm('add'); setValue(''); }}><Icon name="plus" />{uiText("添加路径")}</button>
          <button className="primary" disabled={busy} onClick={() => { setForm('commit'); setValue(''); }}><Icon name="upload" />{uiText("提交改动")}</button>
        </div>
        {form && <form className="svn-form" onSubmit={event => { event.preventDefault(); if (value.trim()) void run(form, value.trim()); }}>
          <label className="field">{form === 'add' ? uiText("相对于工程目录的路径") : uiText("提交说明")}
            {form === 'add' ? <input autoFocus required maxLength={420} disabled={busy} value={value} onChange={event => setValue(event.target.value)} />
              : <textarea autoFocus required maxLength={1024} disabled={busy} value={value} onChange={event => setValue(event.target.value)} />}</label>
          <div className="row"><button type="button" disabled={busy} onClick={() => setForm(undefined)}>{uiText("取消")}</button>
            <button className="primary" disabled={busy || !value.trim()}>{form === 'commit' ? uiText("提交到 SVN") : uiText("添加到 SVN")}</button></div>
        </form>}
        <RepositoryActions key={project.id} project={project} provider="svn" changed={async () => { setStatus((await execute('status')).output); await changed(); }} />
        {busy && status !== undefined && <small role="status">{uiText("正在执行 SVN 操作…")}</small>}
        {output && <pre role="status" className="project-svn-output">{uiText(output)}</pre>}
        {error && <p role="alert" className="error">{uiText(error)}</p>}
      </> : <p role="status" className="muted">{localBrowser ? uiText("请在绑定此目录的桌面客户端中管理工作副本。") : uiText("当前工程处于只读状态。")}</p>}
    </>}
  </div>;
}
