import { unlimitedDesktopAssets } from './desktop.ts';
import { uiText } from './language.ts';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { Project } from '../shared/contracts.ts';
import { api, describeError } from './api.ts';
import { Icon } from './workspace-chrome.tsx';

const colors = ['#36587f', '#3b6857', '#734d65', '#67568a', '#8a5341', '#3b6571', '#735e3c', '#4a5b79'];
const initials = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' });

export function ProjectIcon({ project, rail = false }: { project: Project; rail?: boolean }) {
  const initial = initials.segment(project.name.trim())[Symbol.iterator]().next().value?.segment ?? '·';
  // A random project ID gives the same color in the rail and picker after reloading.
  const color = (parseInt(project.id.slice(-4), 16) || 0) % colors.length;
  return <span className="project-icon" aria-hidden="true" style={{ backgroundColor: colors[color] }}>
    <span>{initial}</span>
    {project.iconRevision && <img key={project.iconRevision} alt="" draggable={false} decoding="async"
      src={`/api/projects/${project.id}/preview?v=${project.iconRevision}${rail ? '&rail=1' : ''}`}
      onError={event => { event.currentTarget.hidden = true; }} />}
  </span>;
}

export function ProjectIconDialog({ project, close, saved }: { project: Project; close(): void; saved(project: Project): void }) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);

  async function change(file?: File) {
    if (busy) return;
    if (!unlimitedDesktopAssets && file && file.size > 4 * 1024 * 1024) { setError('请选择 4 MiB 以内的图片。'); return; }
    setBusy(true); setError('');
    try {
      const updated = await api<Project>(`/projects/${project.id}/preview`, file
        ? { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: file } : { method: 'DELETE' });
      saved(updated);
      close();
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }

  return <dialog className="agent-settings-dialog project-create-dialog project-icon-dialog" ref={dialog} aria-labelledby={id}
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <header className="agent-settings-title"><h2 id={id}>{uiText("更换图标")}</h2>
      <button type="button" className="plain-icon" aria-label={uiText("关闭")} disabled={busy} onClick={close}><Icon name="close" /></button>
    </header>
    <div className="project-create-content">
      <div className="project-icon-identity"><ProjectIcon project={project} /><strong className="truncate">{project.name}</strong></div>
      <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (file) void change(file);
      }} />
      {error && <p role="alert" className="error">{uiText(error)}</p>}
      <div className="project-create-actions">
        {project.iconRevision && <button type="button" disabled={busy} onClick={() => void change()}>{uiText("恢复默认")}</button>}
        <button type="button" className="primary" disabled={busy} onClick={() => input.current?.click()}>{uiText("选择图片")}</button>
      </div>
    </div>
  </dialog>;
}
