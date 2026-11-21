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
  const localBrowser = local && !bridge;
  return <div className="svn-page">
    <header><div><small>{project.name}</small><h2>版本管理</h2></div>
      {svnUrl && configure && <button disabled={busy} onClick={configure}><Icon name="settings" />连接设置</button>}</header>
    {!svnUrl ? <section className="svn-empty">
      <Icon name="branch" /><h3>未连接版本管理</h3>
      <p>{localBrowser ? '请在绑定工程目录的桌面客户端中连接 SVN。' : configure ? '连接 SVN 仓库后，可在这里查看、更新和提交工作副本的改动。'
        : create ? '新建目录工程时可以连接 SVN 仓库。' : '当前工程没有关联 SVN 仓库。'}</p>
      {!localBrowser && (configure ? <button className="primary" onClick={configure}>连接 SVN</button>
        : create && <button onClick={create}>新建目录工程</button>)}
    </section> : <>
      <dl className="svn-repository"><div><dt>SVN 仓库</dt><dd>{svnUrl}</dd></div>
        <div><dt>工作副本</dt><dd>{local ? '本机' : location?.host.kind === 'ssh' ? location.host.destination : ''} · {location?.directory}</dd></div></dl>
      {available ? <>
        <header className="svn-changes-heading"><h3>工作副本变更</h3><button disabled={busy} onClick={() => void run('status')}><Icon name="refresh" />刷新状态</button></header>
        <div className="svn-changes" aria-busy={busy}>
          {status?.trim() ? status.split(/\r?\n/).filter(Boolean).map((line, index) => {
            const entry = /^([ A-Z?!~+]{7}) (.+)$/.exec(line);
            if (!entry) return <code key={index}>{line}</code>;
            const [, flags, filename] = entry;
            return <div key={index}><small>{states[flags.trim()[0]] ?? flags.trim()}</small><code>{filename}</code>
              {flags[0] === '?' && <button disabled={busy} onClick={() => void run('add', local ? filename.replaceAll('\\', '/') : filename)}>添加到 SVN</button>}</div>;
          }) : <p role="status">{busy && status === undefined ? '正在读取工作副本…' : status !== undefined ? '工作副本没有改动。' : '工作副本状态尚未读取。'}</p>}
        </div>
        <div className="row svn-actions">
          <button disabled={busy} onClick={() => void run('update')}><Icon name="download" />更新工作副本</button>
          <button disabled={busy} onClick={() => { setForm('add'); setValue(''); }}><Icon name="plus" />添加路径</button>
          <button className="primary" disabled={busy} onClick={() => { setForm('commit'); setValue(''); }}><Icon name="upload" />提交改动</button>
        </div>
        {form && <form className="svn-form" onSubmit={event => { event.preventDefault(); if (value.trim()) void run(form, value.trim()); }}>
          <label className="field">{form === 'add' ? '相对于工程目录的路径' : '提交说明'}
            {form === 'add' ? <input autoFocus required maxLength={420} disabled={busy} value={value} onChange={event => setValue(event.target.value)} />
              : <textarea autoFocus required maxLength={1024} disabled={busy} value={value} onChange={event => setValue(event.target.value)} />}</label>
          <div className="row"><button type="button" disabled={busy} onClick={() => setForm(undefined)}>取消</button>
            <button className="primary" disabled={busy || !value.trim()}>{form === 'commit' ? '提交到 SVN' : '添加到 SVN'}</button></div>
        </form>}
        {busy && status !== undefined && <small role="status">正在执行 SVN 操作…</small>}
        {output && <pre role="status" className="project-svn-output">{output}</pre>}
        {error && <p role="alert" className="error">{error}</p>}
      </> : <p role="status" className="muted">{localBrowser ? '请在绑定此目录的桌面客户端中管理工作副本。' : '当前工程处于只读状态。'}</p>}
    </>}
  </div>;
}
