import { useEffect, useRef, useState } from 'react';
import { maxHostSkillBytes, maxHostSkillFiles, type HostAgentSkill } from '../shared/contracts.ts';
import { api, describeError, json } from './api.ts';
import { readAttachmentData } from './agent-attachment.tsx';
import { uiText } from './language.ts';
import { Icon } from './workspace-chrome.tsx';

const scopes = { user: '用户', repo: '工程', system: '系统', admin: '管理员' } as const;

export function HostSkillsSettings({ hostId, onChanged }: { hostId: string; onChanged(): void }) {
  const endpoint = `/hosts/${encodeURIComponent(hostId)}/agent-settings/skills`;
  const [items, setItems] = useState<HostAgentSkill[]>([]);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [confirm, setConfirm] = useState<string>();
  const [picked, setPicked] = useState<{ name: string; files: { path: string; data: string }[] }>();
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const locked = busy || loading;

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    void api<HostAgentSkill[]>(endpoint, { signal: controller.signal }).then(setItems)
      .catch(cause => { if (!controller.signal.aborted) setError(describeError(cause)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [endpoint, refresh]);

  async function pick(files: FileList | null) {
    if (!files?.length) return;
    setPicked(undefined);
    setError('');
    setBusy(true);
    try {
      const selected = Array.from(files);
      if (selected.length > maxHostSkillFiles || selected.reduce((sum, file) => sum + file.size, 0) > maxHostSkillBytes) {
        throw new Error(uiText('技能最多包含 {0} 个文件，合计不超过 4 MiB。', maxHostSkillFiles));
      }
      const entries = selected.map(file => ({ file, path: file.webkitRelativePath.split('/').slice(1).join('/') || file.name }));
      if (!entries.some(item => item.path === 'SKILL.md')) throw new Error(uiText('请选择包含一个根目录 SKILL.md 的技能。'));
      setPicked({ name: selected[0].webkitRelativePath.split('/')[0] || selected[0].name,
        files: await Promise.all(entries.map(async ({ file, path }) => ({ path, data: await readAttachmentData(file) }))) });
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }

  async function change(method: 'POST' | 'PUT' | 'DELETE', value: unknown) {
    if (locked) return;
    setBusy(true);
    setError('');
    try {
      setItems(await api<HostAgentSkill[]>(endpoint, json(method, value)));
      if (method === 'POST') setPicked(undefined);
      setConfirm(undefined);
      onChanged();
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }

  return <div className="host-skill-settings" aria-busy={loading}>
    <div className="host-skill-toolbar">
      <div className="host-skill-actions">
        <button type="button" disabled={locked} onClick={() => fileInput.current?.click()}><Icon name="plus" />{uiText('选择 SKILL.md')}</button>
        <button type="button" disabled={locked} onClick={() => folderInput.current?.click()}>{uiText('选择技能文件夹')}</button>
      </div>
      <button type="button" className="plain-icon" disabled={locked} aria-label={uiText('刷新技能')} title={uiText('刷新技能')}
        onClick={() => setRefresh(value => value + 1)}><Icon name="refresh" /></button>
      <input ref={fileInput} hidden type="file" accept=".md" onChange={event => { void pick(event.target.files); event.target.value = ''; }} />
      <input ref={element => { folderInput.current = element; element?.setAttribute('webkitdirectory', ''); }} hidden type="file" multiple
        onChange={event => { void pick(event.target.files); event.target.value = ''; }} />
    </div>
    {picked && <div className="host-skill-row host-skill-install">
      <strong className="truncate" title={picked.name}>{picked.name}</strong>
      <div className="host-skill-actions">
        <button type="button" disabled={locked} onClick={() => void change('POST', { files: picked.files })}>{uiText('安装到此主机')}</button>
        <button type="button" disabled={locked} onClick={() => setPicked(undefined)}>{uiText('取消')}</button>
      </div>
    </div>}
    {error && <p className="error" role="alert">{uiText(error)}</p>}
    {loading ? <p className="muted" role="status">{uiText('正在读取主机技能…')}</p> : !items.length && !error ?
      <p className="muted" role="status">{uiText('这台主机还没有技能。')}</p> : null}
    {items.length > 0 && <ul className="host-skill-list">
      {items.map(skill => <li className="host-skill-row" key={skill.id}>
        <Icon name="spark" />
        <div className="host-skill-detail">
          <div><strong>{skill.name}</strong><small>{uiText(scopes[skill.scope] ?? '主机')}</small></div>
          {skill.description && <p>{skill.description}</p>}
        </div>
        <div className="host-skill-actions">
          {confirm === skill.id ? <>
            <button type="button" disabled={locked} className="danger" onClick={() => void change('DELETE', { id: skill.id })}>{uiText('确认卸载')}</button>
            <button type="button" disabled={locked} onClick={() => setConfirm(undefined)}>{uiText('取消')}</button>
          </> : <>
            <button type="button" disabled={locked} onClick={() => void change('PUT', { id: skill.id, enabled: !skill.enabled })}>
              {uiText(skill.enabled ? '停用' : '启用')}
            </button>
            {skill.removable && <button type="button" disabled={locked} onClick={() => setConfirm(skill.id)}>{uiText('卸载')}</button>}
          </>}
        </div>
      </li>)}
    </ul>}
  </div>;
}
