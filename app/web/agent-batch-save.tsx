import { useRef, useState } from 'react';
import type { AgentRun, Gallery } from '../shared/contracts.ts';
import { savedResultFile, type PendingResultFile } from './agent-library-results.ts';
import { unconfirmedSave } from './agent-save-request.ts';
import { describeError } from './api.ts';
import { uiText } from './language.ts';
import { Icon } from './workspace-chrome.tsx';

interface Props {
  files: PendingResultFile[];
  gallery: Gallery;
  initialFolder: string;
  disabled: boolean;
  finalized: boolean;
  setBusy(busy: boolean): void;
  readGallery(): Promise<Gallery>;
  readRun(): Promise<AgentRun>;
  save(file: PendingResultFile, folder: string, filename: string): Promise<void>;
  onSaved(): void;
}

interface SaveFailure { folder: string; filename: string; message: string; unconfirmed: boolean }

export function AgentBatchSave({ files: pending, gallery, initialFolder, disabled, finalized, setBusy, readGallery, readRun, save, onSaved }: Props) {
  const [chosenFolder, setFolder] = useState<string>();
  const [excluded, setExcluded] = useState<string[]>([]);
  const [progress, setProgress] = useState<{ done: number; total: number }>();
  const [failures, setFailures] = useState<Record<string, SaveFailure>>({});
  const [error, setError] = useState('');
  const saving = useRef(false);
  const [started, setStarted] = useState(false);
  const folder = chosenFolder ?? initialFolder;
  const files = finalized && !progress ? pending.filter(file => failures[file.key]) : pending;
  const selected = files.filter(file => !excluded.includes(file.key));
  const failed = files.filter(file => failures[file.key]);
  if (!progress && (!files.length || files.length < 2 && !started)) return null;

  async function saveSelected() {
    if (saving.current || disabled || !selected.length) return;
    saving.current = true;
    setStarted(true);
    setBusy(true);
    setProgress({ done: 0, total: selected.length });
    setError('');
    let savedCount = 0;
    try {
      const current = await readGallery();
      if (folder && !current.folders.includes(folder)) throw new Error(uiText('此目录已不存在，请选择其他目录。'));
      const verifyDestination = selected.some(file => failures[file.key]?.unconfirmed && failures[file.key].folder !== folder);
      const receipts = verifyDestination ? await readRun() : undefined;
      const retry = new Map<string, SaveFailure>();
      for (const file of selected) {
        const failure = failures[file.key];
        if (failure?.unconfirmed && (failure.folder === folder || receipts && savedResultFile(receipts, file))) retry.set(file.key, failure);
      }
      const names = new Set(current.assets.filter(asset => asset.folder === folder).map(asset => asset.latest.filename.toLowerCase()));
      for (const item of retry.values()) if (item.folder === folder) names.add(item.filename.toLowerCase());
      for (const path of current.folders) {
        const split = path.lastIndexOf('/');
        if (path.slice(0, Math.max(0, split)) === folder) names.add(path.slice(split + 1).toLowerCase());
      }
      for (const [index, file] of selected.entries()) {
        const previous = retry.get(file.key);
        const destination = previous?.folder ?? folder;
        let filename = previous?.filename ?? file.filename;
        const dot = filename.lastIndexOf('.');
        const stem = filename.slice(0, dot);
        const extension = filename.slice(dot);
        for (let suffix = 2; !previous && names.has(filename.toLowerCase()); suffix++) {
          const extra = ' (' + suffix + ')';
          const maxStem = file.kind === 'model' ? 120 : 230 - extension.length;
          filename = stem.slice(0, maxStem - extra.length).trimEnd() + extra + extension;
        }
        if (destination === folder) names.add(filename.toLowerCase());
        try {
          await save(file, destination, filename);
          savedCount++;
        } catch (cause) {
          const failure = { folder: destination, filename, message: describeError(cause), unconfirmed: unconfirmedSave(cause) };
          setFailures(previous => ({ ...previous, [file.key]: failure }));
        }
        setProgress({ done: index + 1, total: selected.length });
      }
    } catch (cause) { setError(describeError(cause)); }
    finally {
      saving.current = false;
      setBusy(false);
      setProgress(undefined);
      if (savedCount) onSaved();
    }
  }

  return <section className="agent-batch-save" aria-label={uiText('批量保存')}>
    <div className="agent-batch-toolbar">
      <label className="agent-batch-folder">
        <Icon name="folder" />
        <select aria-label={uiText('保存到目录')} title={folder || uiText('根目录')} disabled={disabled}
          value={folder} onChange={event => { setFolder(event.target.value); setError(''); }}>
          <option value="">{uiText('根目录')}</option>
          {gallery.folders.filter(Boolean).map(path => <option key={path} value={path}>{path}</option>)}
        </select>
      </label>
      <button type="button" className="primary" disabled={disabled || !selected.length} onClick={() => void saveSelected()}>
        {progress ? uiText('正在保存 {0}/{1}', progress.done, progress.total)
          : uiText('存为新文件（{0}）', selected.length)}
      </button>
    </div>
    <details className="agent-batch-files">
      <summary>{uiText('选择文件（{0}/{1}）', selected.length, files.length)}</summary>
      <div>
        <label><input type="checkbox" checked={selected.length === files.length} disabled={disabled}
          ref={box => { if (box) box.indeterminate = selected.length > 0 && selected.length < files.length; }}
          onChange={event => setExcluded(event.target.checked ? [] : files.map(file => file.key))} />{uiText('全选')}</label>
        {files.map(file => <label key={file.key} title={file.filename}>
          <input type="checkbox" checked={!excluded.includes(file.key)} disabled={disabled}
            onChange={event => setExcluded(event.target.checked ? excluded.filter(id => id !== file.key) : [...excluded, file.key])} />
          <span className="truncate">{file.filename}</span>
        </label>)}
      </div>
    </details>
    {progress && <progress aria-label={uiText('批量保存')} max={progress.total} value={progress.done} />}
    {error && <small className="error" role="alert">{error}</small>}
    {failed.length > 0 && <div className="agent-batch-errors error" role="status">
      <strong>{uiText('{0} 个文件保存失败，可重新保存', failed.length)}</strong>
      {failed.map(({ key }) => <small key={key}>
        {[failures[key].folder, failures[key].filename].filter(Boolean).join('/')} · {uiText(failures[key].message)}
      </small>)}
    </div>}
  </section>;
}
