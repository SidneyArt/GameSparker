import { useId, useLayoutEffect, useRef, useState } from 'react';
import { ungroupedTagGroup, type Tag } from '../shared/contracts.ts';
import { api, describeError, json } from './api.ts';
import { uiText } from './language.ts';
import { groupProjectTags, tagGroupTitle } from './project-tags.ts';
import { Icon } from './workspace-chrome.tsx';
import './project-tags.css';

type Editor = { kind: 'tag'; tag?: Tag } | { kind: 'group'; previous?: string };
type Deletion = { kind: 'tag'; tag: Tag } | { kind: 'group'; name: string };

export function ProjectTagsDialog({ tags, groupNames, projectPath, createTag, refresh, close }: {
  tags: Tag[]; groupNames?: string[]; projectPath: string; createTag?: boolean;
  refresh(): Promise<void>; close(): void;
}) {
  const heading = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const [view, setView] = useState<'tag' | 'group'>('tag');
  const [editor, edit] = useState<Editor | undefined>(createTag ? { kind: 'tag' } : undefined);
  const [deletion, confirmDeletion] = useState<Deletion>();
  const [name, setName] = useState('');
  const [group, setGroup] = useState(ungroupedTagGroup);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const groups = groupProjectTags(tags, groupNames);
  const namedGroups = groups.filter(group => group.name !== ungroupedTagGroup);
  const groupPath = projectPath + '/tag-groups';
  const tagsPath = projectPath + '/tags';

  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  useLayoutEffect(() => { if (editor) nameField.current?.focus(); }, [editor]);

  function begin(next: Editor) {
    confirmDeletion(undefined);
    setError('');
    setName(next.kind === 'tag' ? next.tag?.name ?? '' : next.previous ?? '');
    setGroup(next.kind === 'tag' ? next.tag?.group || ungroupedTagGroup : ungroupedTagGroup);
    edit(next);
  }

  function reset() {
    edit(undefined);
    confirmDeletion(undefined);
    setError('');
  }

  async function write(work: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await work();
      reset();
      await refresh();
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }

  function save() {
    if (!editor || !name.trim()) return;
    if (editor.kind === 'tag') {
      const path = editor.tag ? tagsPath + '/' + editor.tag.id : tagsPath;
      void write(() => api(path, json(editor.tag ? 'PATCH' : 'POST', { name, group })));
    } else {
      const previous = editor.previous;
      void write(() => api(groupPath, json(previous ? 'PATCH' : 'POST', { name, previous })));
    }
  }

  function remove() {
    if (!deletion) return;
    void write(() => deletion.kind === 'tag'
      ? api(tagsPath + '/' + deletion.tag.id, { method: 'DELETE' })
      : api(groupPath, json('DELETE', { name: deletion.name })));
  }

  function requestDeletion(next: Deletion) {
    edit(undefined);
    setError('');
    confirmDeletion(next);
  }

  function actions(label: string, change: () => void, discard: () => void) {
    return <div className="project-tag-row-actions">
      <button type="button" className="plain-icon" title={uiText('编辑')} aria-label={uiText('编辑 {0}', label)} disabled={busy} onClick={change}>
        <Icon name="edit" />
      </button>
      <button type="button" className="plain-icon" title={uiText('删除')} aria-label={uiText('删除 {0}', label)} disabled={busy} onClick={discard}>
        <Icon name="trash" />
      </button>
    </div>;
  }

  return <dialog ref={dialog} className="modal project-tags-dialog" aria-labelledby={heading} onClose={close}
    onCancel={event => { if (busy) event.preventDefault(); }}>
    <header className="section-heading">
      <h3 id={heading}>{uiText('管理项目标签')}</h3>
      <button type="button" className="plain-icon" aria-label={uiText('关闭')} disabled={busy} onClick={() => dialog.current?.close()}>
        <Icon name="close" />
      </button>
    </header>
    <div className="project-tags-toolbar">
      <div className="project-tags-views" role="group" aria-label={uiText('管理项目标签')}>
        {(['tag', 'group'] as const).map(kind => <button type="button" key={kind} aria-pressed={view === kind}
          disabled={busy} onClick={() => { if (view !== kind) { setView(kind); reset(); } }}>
          {uiText(kind === 'tag' ? '标签' : '分组')}
        </button>)}
      </div>
      <button type="button" disabled={busy} onClick={() => begin(view === 'tag' ? { kind: 'tag' } : { kind: 'group' })}>
        <Icon name="plus" />{uiText(view === 'tag' ? '新建标签' : '新建分组')}
      </button>
    </div>
    {editor && <form className="project-tags-form" onSubmit={event => { event.preventDefault(); save(); }}>
      <label className="field">{uiText(editor.kind === 'tag' ? '标签名称' : '分组名称')}
        <input ref={nameField} value={name} required maxLength={editor.kind === 'tag' ? 36 : 30}
          disabled={busy} onChange={event => setName(event.target.value)} />
      </label>
      {editor.kind === 'tag' && <label className="field">{uiText('分组')}
        <select value={group} disabled={busy} onChange={event => setGroup(event.target.value)}>
          <option value={ungroupedTagGroup}>{uiText(ungroupedTagGroup)}</option>
          {namedGroups.map(({ name }) => <option key={name} value={name}>{name}</option>)}
        </select>
      </label>}
      <div className="project-tag-row-actions">
        <button type="button" disabled={busy} onClick={reset}>{uiText('取消')}</button>
        <button type="submit" className="primary" disabled={busy || !name.trim()}>{uiText('保存')}</button>
      </div>
    </form>}
    {deletion && <div className="project-tags-delete">
      <p>{deletion.kind === 'tag' ? uiText('删除「{0}」也会从已使用它的素材移除这个标签。', deletion.tag.name)
        : uiText('删除「{0}」后，组内标签会移到「未分组」。', deletion.name)}</p>
      <div className="project-tag-row-actions">
        <button type="button" disabled={busy} onClick={reset}>{uiText('取消')}</button>
        <button type="button" className="danger" disabled={busy} onClick={remove}>{uiText('确认删除')}</button>
      </div>
    </div>}
    {error && <p className="error" role="alert">{uiText(error)}</p>}
    <div className="project-tags-list">
      {view === 'tag' ? <>
        {groups.map(group => <section key={group.name} className="project-tags-section" aria-label={tagGroupTitle(group.name)}>
          <h4>{tagGroupTitle(group.name)}</h4>
          {group.tags.map(tag => <div key={tag.id} className="project-tag-row">
            <span className="truncate" title={tag.name}>{tag.name}</span>
            {actions(tag.name, () => begin({ kind: 'tag', tag }), () => requestDeletion({ kind: 'tag', tag }))}
          </div>)}
          {!group.tags.length && <p className="muted">{uiText('组内暂无标签。')}</p>}
        </section>)}
        {!groups.length && <p className="muted">{uiText('此项目还没有标签。')}</p>}
      </> : <>
        {namedGroups.map(group => <div key={group.name} className="project-tag-row">
          <span className="truncate" title={group.name}>{group.name}</span>
          <small>{uiText('{0} 个标签', group.tags.length)}</small>
          {actions(group.name, () => begin({ kind: 'group', previous: group.name }), () => requestDeletion({ kind: 'group', name: group.name }))}
        </div>)}
        {!namedGroups.length && <p className="muted">{uiText('此项目还没有标签分组。')}</p>}
      </>}
    </div>
  </dialog>;
}
