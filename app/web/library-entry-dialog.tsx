import { uiText } from './language.ts';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { Asset } from '../shared/contracts.ts';
import { describeError } from './api.ts';
import { Icon } from './workspace-chrome.tsx';

export type LibraryEntryTarget = { asset: Asset } | { folder: string };
export type LibraryEntryAction = 'copy' | 'rename' | 'delete';
export const libraryEntryLabel = { copy: '创建副本', rename: '重命名', delete: '删除' } as const;
export const assetLibraryPath = (asset: Asset) => [asset.folder, asset.latest.filename].filter(Boolean).join('/');

export function LibraryEntryDialog({ target, action, assets, disk, submit, onClose }: {
  target: LibraryEntryTarget; action: LibraryEntryAction; assets: Asset[]; disk: boolean;
  submit(name: string): Promise<void>; onClose(): void;
}) {
  const asset = 'asset' in target ? target.asset : undefined;
  const filename = 'asset' in target ? target.asset.latest.filename : target.folder.split('/').at(-1)!;
  const dot = filename.lastIndexOf('.');
  const extension = asset && dot > 0 ? filename.slice(dot) : '';
  const stem = extension ? filename.slice(0, -extension.length) : filename;
  const deleting = action === 'delete';
  const [name, setName] = useState(() => {
    if (action !== 'copy' || !asset) return stem;
    const names = new Set(assets.filter(item => item.folder === asset.folder).map(item => item.latest.filename.toLowerCase()));
    const base = stem.slice(0, 200) + uiText(' - 副本');
    let candidate = base;
    for (let index = 2; names.has((candidate + extension).toLowerCase()); index++) candidate = base + ' ' + index;
    return candidate;
  });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const lock = useRef(false);
  const title = useId();
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    element.querySelector('input')?.select();
    return () => { element.close(); };
  }, []);

  async function confirm() {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    setError('');
    try {
      await submit(name.trim().normalize('NFC') + extension);
      onClose();
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      lock.current = false;
      setPending(false);
    }
  }

  return <dialog className="modal library-entry-dialog" ref={dialog} aria-labelledby={title} onCancel={event => {
    event.preventDefault();
    if (!pending) onClose();
  }}>
    <header className="section-heading">
      <h3 id={title}>{deleting ? uiText(asset ? '删除素材' : '删除文件夹') : uiText(libraryEntryLabel[action])}</h3>
      <button type="button" className="plain-icon" title={uiText("关闭")} aria-label={uiText("关闭")} disabled={pending} onClick={onClose}><Icon name="close" /></button>
    </header>
    <form onSubmit={event => { event.preventDefault(); void confirm(); }}>
      {deleting
        ? <p>{uiText(asset ? '删除「{0}」？' : '删除「{0}」及其中的全部内容？', filename)}{disk && uiText("文件会移入工程的 .gamesparker-trash 文件夹。")}</p>
        : <label className="field">{uiText("名称")}<span className="row"><input aria-label={uiText("名称")} autoFocus value={name} maxLength={230 - extension.length}
            required disabled={pending} onChange={event => setName(event.target.value)} />{extension && <span>{extension}</span>}</span>
        </label>}
      {error && <p className="error" role="alert">{uiText(error)}</p>}
      <footer className="row">
        <button type="button" autoFocus={deleting} disabled={pending} onClick={onClose}><Icon name="close" />{uiText("取消")}</button>
        <button type="submit" className={deleting ? 'library-delete' : 'primary'} disabled={pending || (!deleting && (!name.trim() || (action === 'rename' && name.trim() === stem)))}>
          <Icon name={deleting ? 'trash' : action === 'copy' ? 'copy' : 'check'} />{uiText(pending ? '处理中…' : libraryEntryLabel[action])}
        </button>
      </footer>
    </form>
  </dialog>;
}
