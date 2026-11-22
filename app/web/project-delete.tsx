import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { Project } from '../shared/contracts.ts';
import { api, describeError, json } from './api.ts';
import { Icon } from './workspace-chrome.tsx';
import './project-create.css';

type Challenge = { id: string; code: string };

export function ProjectDeleteDialog({ project, close, removed }: {
  project: Project;
  close(): void;
  removed(id: string): void;
}) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const deleting = useRef(false);
  const [revision, setRevision] = useState(0);
  const [challenge, setChallenge] = useState<Challenge>();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const prefix = '/projects/' + project.id;

  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    const request = new AbortController();
    void api<Challenge>(prefix + '/delete-challenge', { method: 'POST', signal: request.signal }).then(result => {
      if (!request.signal.aborted) setChallenge(result);
    }).catch(cause => {
      if (!request.signal.aborted) setError(describeError(cause));
    });
    return () => request.abort();
  }, [prefix, revision]);
  useLayoutEffect(() => { if (challenge) field.current?.focus(); }, [challenge]);

  function nextCode() {
    setChallenge(undefined);
    setCode('');
    setError('');
    setRevision(value => value + 1);
  }

  async function submit() {
    if (!challenge || code !== challenge.code || deleting.current) return;
    deleting.current = true;
    setBusy(true);
    setError('');
    try {
      await api(prefix, json('DELETE', { id: challenge.id, code }));
      removed(project.id);
    } catch (cause) {
      if (cause instanceof Error && cause.cause === 404) removed(project.id);
      else setError(describeError(cause));
    } finally {
      deleting.current = false;
      setBusy(false);
    }
  }

  return <dialog className="agent-settings-dialog project-create-dialog project-delete-dialog" ref={dialog}
    aria-labelledby={title} onCancel={event => { event.preventDefault(); if (!deleting.current) close(); }}>
    <header className="agent-settings-title">
      <h2 id={title}><Icon name="trash" />删除工程</h2>
      <button type="button" className="plain-icon" aria-label="关闭删除确认" disabled={busy} onClick={close}><Icon name="close" /></button>
    </header>
    <form className="project-create-content" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <p>将从工作区删除工程「<strong>{project.name}</strong>」及其资源记录、白板和会话。删除后无法恢复。</p>
      <div className="project-delete-code">
        {challenge ? <><output aria-label="删除验证码">{challenge.code}</output>
          <button type="button" disabled={busy} onClick={nextCode}>换一个</button></>
          : error ? <button type="button" onClick={nextCode}>重新获取验证码</button>
            : <span role="status">正在生成验证码…</span>}
      </div>
      <label className="field">输入上方验证码
        <input ref={field} autoComplete="off" spellCheck={false} autoCapitalize="characters" disabled={busy || !challenge}
          maxLength={6} value={code} onChange={event => {
            setCode(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''));
            if (error) setError('');
          }} />
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      <footer className="project-create-actions">
        <button type="button" disabled={busy} onClick={close}>取消</button>
        <button type="submit" className="project-delete-submit" disabled={busy || !challenge || code !== challenge.code}>
          {busy ? '正在删除…' : '删除工程'}
        </button>
      </footer>
    </form>
  </dialog>;
}
