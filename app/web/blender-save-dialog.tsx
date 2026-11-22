import { uiText } from './language.ts';
import { useEffect, useId, useRef, useState } from 'react';
import type { BlenderFileFormat, BlenderSaveIntent, Gallery } from '../shared/contracts.ts';
import { maxProjectPath, validProjectNamePart } from '../shared/project-paths.ts';
import { describeError } from './api.ts';
import { Icon } from './workspace-chrome.tsx';

export type BlenderSaveDestination = Pick<BlenderSaveIntent, 'folder' | 'basename' | 'overwrite'> & { format: BlenderFileFormat };

interface Props {
  filename: string;
  initialFolder: string;
  initialFormat: BlenderFileFormat;
  formats: BlenderFileFormat[];
  gallery: Gallery;
  readGallery(): Promise<Gallery>;
  save(destination: BlenderSaveDestination): Promise<void>;
  close(): void;
}

const collator = new Intl.Collator(undefined, { numeric: true });
const directoryName = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const parentFolder = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));

export function BlenderSaveDialog({ filename, initialFolder, initialFormat, formats, gallery, readGallery, save, close }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const confirmDialog = useRef<HTMLDialogElement>(null);
  const saving = useRef(false);
  const titleId = useId();
  const confirmId = useId();
  const descriptionId = useId();
  const [folder, setFolder] = useState(initialFolder);
  const [name, setName] = useState(filename.replace(/\.glb$/i, ''));
  const [format, setFormat] = useState(initialFormat);
  const [selectedFile, setSelectedFile] = useState<string>();
  const [snapshot, setSnapshot] = useState<Gallery>();
  const [confirmation, setConfirmation] = useState<BlenderSaveDestination>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => { if (confirmation) confirmDialog.current?.showModal(); }, [confirmation]);

  const title = uiText(initialFormat === 'blend' ? '保存 Blender 原工程' : '保存模型文件');
  const listing = snapshot ?? gallery;
  const directories = listing.folders.filter(path => path && parentFolder(path) === folder).sort(collator.compare);
  const files = listing.assets.filter(asset => asset.folder === folder && formats.some(ext => asset.latest.filename.toLowerCase().endsWith('.' + ext)))
    .sort((a, b) => collator.compare(a.latest.filename, b.latest.filename));
  const chosen = files.find(asset => asset.id === selectedFile);
  const trimmed = name.trim();
  const basename = !chosen && trimmed.toLowerCase().endsWith('.' + format) ? trimmed.slice(0, -format.length - 1).trim() : trimmed;
  const targetFilename = basename + '.' + format;
  const displayedFilename = chosen?.latest.filename ?? targetFilename;
  const targetPath = [folder, displayedFilename].filter(Boolean).join('/');
  const valid = (chosen ? displayedFilename.length <= 230 : basename.length <= 120) && validProjectNamePart(basename) && targetPath.length <= maxProjectPath;

  function navigate(path: string) {
    setFolder(path);
    setSelectedFile(undefined);
    setError('');
  }

  function cancel() {
    if (saving.current) return;
    dialog.current?.close();
    close();
  }

  function closeConfirmation() {
    confirmDialog.current?.close();
    setConfirmation(undefined);
  }

  async function perform(work: () => Promise<void>) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try { await work(); }
    catch (cause) {
      setError(describeError(cause));
      if (cause instanceof Error && cause.cause === 409) {
        try { setSnapshot(await readGallery()); } catch { /* Keep the save error visible. */ }
      }
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  function submit() {
    if (!valid) return;
    void perform(async () => {
      const current = await readGallery();
      setSnapshot(current);
      if (folder && !current.folders.includes(folder)) throw new Error('此目录已不存在，请选择其他目录。');
      if (current.folders.some(path => path.toLowerCase() === targetPath.toLowerCase())) {
        throw new Error('目标位置已有同名文件夹，请更换文件名。');
      }
      const matches = current.assets.filter(asset => asset.folder === folder && asset.latest.filename.toLowerCase() === targetFilename.toLowerCase());
      const exact = matches.filter(asset => asset.latest.filename === targetFilename);
      const existing = selectedFile ? matches.find(asset => asset.id === selectedFile)
        : exact.length === 1 ? exact[0] : matches.length === 1 ? matches[0] : undefined;
      if (selectedFile && !existing) {
        setSelectedFile(undefined);
        throw new Error('所选文件已移动、改名或移除，请重新选择。');
      }
      const destination = { folder, basename, format };
      if (existing) {
        const { id: versionId, filename, sha256 } = existing.latest;
        setConfirmation({ ...destination, overwrite: { assetId: existing.id, versionId, filename, sha256 } });
        return;
      }
      if (matches.length) throw new Error('目录中有多个仅大小写不同的文件，请选择要覆盖的文件。');
      await save(destination);
    });
  }

  return <>
    <dialog ref={dialog} className="modal blender-save-dialog" aria-labelledby={titleId}
      onCancel={event => { event.preventDefault(); cancel(); }}>
      <header><h2 id={titleId}>{title}</h2>
        <button type="button" className="plain-icon" aria-label={uiText("关闭保存对话框")} disabled={busy} onClick={cancel}><Icon name="close" /></button>
      </header>
      <div className="row blender-save-location">
        <button type="button" disabled={busy || !folder} onClick={() => navigate(parentFolder(folder))}><Icon name="up" />{uiText("上一级")}</button>
        <span className="truncate" title={folder || uiText("工程根目录")}><Icon name="folder" />{folder || uiText("工程根目录")}</span>
      </div>
      <section className="blender-save-entries" aria-label={uiText("工程目录与文件")}>
        {directories.map(path => <button type="button" key={path} disabled={busy} title={path} onClick={() => navigate(path)}>
          <Icon name="folder" /><span className="truncate">{directoryName(path)}</span><Icon name="down" className="blender-save-dir-arrow" />
        </button>)}
        {files.map(({ id, latest }) => <button type="button" key={id} disabled={busy} title={latest.filename} aria-pressed={selectedFile === id}
          onClick={() => {
            const dot = latest.filename.lastIndexOf('.');
            setName(latest.filename.slice(0, dot));
            setFormat(latest.filename.slice(dot + 1).toLowerCase() as BlenderFileFormat);
            setSelectedFile(id);
            setError('');
          }}>
          <Icon name={initialFormat === 'blend' ? 'document' : 'box'} /><span className="truncate">{latest.filename}</span>
        </button>)}
        {!directories.length && !files.length && <small>{uiText("此目录没有可选文件")}</small>}
      </section>
      <form className="agent-model-save" onSubmit={event => { event.preventDefault(); submit(); }}>
        <div className="blender-save-fields">
          <label className="field">{uiText("文件名")}<input autoFocus maxLength={120} value={name} disabled={busy}
            onChange={event => { setName(event.target.value); setSelectedFile(undefined); setError(''); }} /></label>
          {initialFormat !== 'blend' && <label className="field">{uiText("模型格式")}<select aria-label={uiText("模型格式")} value={format} disabled={busy}
            onChange={event => { setFormat(event.target.value as BlenderFileFormat); setSelectedFile(undefined); setError(''); }}>
            {formats.map(item => <option value={item} key={item}>{item.toUpperCase()}</option>)}
          </select></label>}
        </div>
        <small className="blender-save-path">{basename && targetPath}</small>
        {(error || basename && !valid) && <p className="error" role="alert">{uiText(error || '请输入有效的文件名。')}</p>}
        <footer className="row">
          <button type="button" disabled={busy} onClick={cancel}>{uiText("取消")}</button>
          <button type="submit" className="primary" disabled={busy || !valid}>{busy ? uiText("正在处理…") : uiText("保存")}</button>
        </footer>
      </form>
    </dialog>
    {confirmation && <dialog ref={confirmDialog} className="modal blender-overwrite-dialog" aria-labelledby={confirmId} aria-describedby={descriptionId}
      onCancel={event => { event.preventDefault(); closeConfirmation(); }}>
      <h2 id={confirmId}>{uiText("确认覆盖文件")}</h2>
      <p id={descriptionId}>「{[confirmation.folder, confirmation.overwrite?.filename].filter(Boolean).join('/')}{uiText("」已存在。要用这次生成的文件覆盖它吗？")}</p>
      <footer className="row">
        <button type="button" autoFocus onClick={closeConfirmation}>{uiText("取消")}</button>
        <button type="button" className="primary" onClick={() => {
          closeConfirmation();
          void perform(() => save(confirmation));
        }}>{uiText("确认覆盖")}</button>
      </footer>
    </dialog>}
  </>;
}
