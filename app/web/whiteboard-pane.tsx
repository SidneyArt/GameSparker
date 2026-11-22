import { uiText } from './language.ts';
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Ref } from 'react';
import type { Asset, Reference } from '../shared/contracts.ts';
import { formatForFilename } from '../shared/media.ts';
import { maxWhiteboardBytes } from '../shared/whiteboard.ts';
import { encodeAttachment } from './agent-attachment.tsx';
import { describeError, operationId } from './api.ts';
import { assetDropReferences } from './asset-drop.ts';
import { WhiteboardEditor, connectInsertion, insertionOrigin, type Insertion } from './whiteboard-editor.tsx';
import { boardFilePath, WhiteboardFileCard, WhiteboardFilePicker, type BoardFile } from './whiteboard-files.tsx';
import { whiteboardSession, type SaveWhiteboard } from './whiteboard-session.ts';
import { Icon } from './workspace-chrome.tsx';
import './whiteboard-pane.css';

type Point = Insertion;
type FileContent = Pick<BoardFile, 'file' | 'mime' | 'data' | 'assetId' | 'versionId'>;
type Props = {
  asset: Asset; assets: Asset[]; editable: boolean; locateAsset?(asset: Asset): void;
  openAsset?(ref: Reference): void;
  save?: SaveWhiteboard; readOnlyMessage?: string;
  ref?: Ref<{ flush(): Promise<void> }>;
};

export function WhiteboardPane({ asset, assets, editable, locateAsset, openAsset, save, ref, readOnlyMessage }: Props) {
  const session = useMemo(() => whiteboardSession(asset.projectId + '/' + asset.id + (editable ? '' : '/view/' + asset.latest.id)),
    [asset.projectId, asset.id, editable, editable ? '' : asset.latest.id]);
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const [picker, setPicker] = useState<Point | null>(null);
  const [fileError, setFileError] = useState('');
  const [reading, setReading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const insertion = useRef<Point>({ x: 0, y: 0 });
  const imports = useRef(new Set<Promise<void>>());
  const assetsById = useMemo(() => new Map(assets.map(item => [item.id, item])), [assets]);
  const assetsByPath = useMemo(() => new Map(assets.map(item => [boardFilePath(item), item])), [assets]);
  useLayoutEffect(() => { session.save = editable ? save : undefined; }, [session, editable, save]);
  useEffect(() => { void session.load(asset.latest); }, [session, asset.latest.id, asset.latest.fileUrl]);
  const flush = useCallback(async () => {
    await Promise.all([...imports.current]);
    await session.flush();
  }, [session]);
  useImperativeHandle(ref, () => ({ flush }), [flush]);
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (session.dirty || imports.current.size) { event.preventDefault(); event.returnValue = ''; }
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      void flush().catch(() => {});
    };
  }, [session, flush]);

  function addNodes(files: FileContent[], point: Point) {
    const board = session.getSnapshot().board;
    if (!editable || !board || !files.length) return;
    const nodes = [...board.nodes];
    let { x, y } = insertionOrigin(point, 250, 185);
    for (const file of files) {
      while (nodes.some(node => Math.abs(node.x - x) < 20 && Math.abs(node.y - y) < 20)) { x += 32; y += 32; }
      nodes.push({ ...file, id: operationId(), type: 'file', x, y, width: 250, height: 185 });
    }
    const next = { ...board, nodes, edges: connectInsertion(board, point, nodes.slice(board.nodes.length)) };
    if (new Blob([JSON.stringify(next)]).size > maxWhiteboardBytes) throw new Error('这些附件会使白板超过 24 MiB。项目文件可从列表引用，无需内嵌。');
    session.change(next);
  }

  function projectFile(item: Asset, versionId = item.latest.id): FileContent {
    return { file: boardFilePath(item), mime: item.latest.mime, assetId: item.id, versionId };
  }

  async function readFiles(files: File[], point: Point) {
    const board = session.getSnapshot().board;
    if (!board || !files.length) return;
    const bytes = files.reduce((total, file) => total + 4 * Math.ceil(file.size / 3), 0);
    if (new Blob([JSON.stringify(board)]).size + bytes > maxWhiteboardBytes) throw new Error('这些附件会使白板超过 24 MiB。项目文件可从列表引用，无需内嵌。');
    const contents = await Promise.all(files.map(async file => {
      const { data } = await encodeAttachment({ id: '', file });
      return { file: file.name, mime: file.type || formatForFilename(file.name)?.[1] || 'application/octet-stream', data };
    }));
    addNodes(contents, point);
  }

  function attachFiles(files: File[], point: Point) {
    if (!files.length) return;
    setFileError('');
    setReading(true);
    const task = readFiles(files, point);
    imports.current.add(task);
    void task.catch(cause => setFileError(describeError(cause))).finally(() => {
      imports.current.delete(task);
      setReading(imports.current.size > 0);
    });
  }

  function dropFiles(transfer: DataTransfer, point: Point) {
    try {
      const refs = assetDropReferences(transfer);
      if (!refs) { attachFiles(Array.from(transfer.files), point); return; }
      const files = refs.map(reference => {
        const item = assetsById.get(reference.assetId);
        if (!item) throw new Error('只能引用当前项目中的素材。');
        return projectFile(item, reference.versionId);
      });
      addNodes(files, point);
      setFileError('');
    } catch (cause) { setFileError(describeError(cause)); }
  }

  function downloadDraft() {
    const url = URL.createObjectURL(new Blob([JSON.stringify(state.board)], { type: 'application/json' }));
    const anchor = document.createElement('a');
    anchor.href = url; anchor.download = asset.latest.filename; anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <section className="wb-pane" aria-label={asset.latest.filename} onKeyDownCapture={e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault(); e.stopPropagation(); void flush().catch(() => {});
    }
  }}>
    {state.board ? <WhiteboardEditor board={state.board} onChange={session.change} readOnly={!editable}
      undo={session.canUndo ? session.undo : undefined} redo={session.canRedo ? session.redo : undefined}
      onAddFiles={setPicker} onDropFiles={dropFiles}
      renderFile={node => <WhiteboardFileCard node={node} locateAsset={locateAsset} openAsset={openAsset}
        asset={node.data !== undefined ? undefined : node.assetId ? assetsById.get(node.assetId) : assetsByPath.get(node.file)} />} />
      : <div className="wb-loading">{state.phase === 'loading' ? uiText("正在打开白板…") : uiText("无法打开白板")}</div>}
    <div className="wb-status" role="status" data-error={Boolean(fileError || state.phase === 'error')}>
      {fileError ? <>{uiText(fileError)}<button className="plain-icon" aria-label={uiText("关闭提示")} onClick={() => setFileError('')}><Icon name="close" /></button></>
        : state.phase === 'error' ? <>{uiText(state.message || '暂时无法完成。')}
          <button type="button" onClick={() => session.dirty ? void flush().catch(() => {}) : void session.load(asset.latest, true)}>
            <Icon name="refresh" />{uiText("重试")}</button>
          {session.dirty && <>
            <button type="button" onClick={downloadDraft}><Icon name="download" />{uiText("下载草稿")}</button>
            <button type="button" onClick={() => {
              if (window.confirm(uiText('舍弃当前未保存的修改并重新读取白板？'))) void session.load(asset.latest, true);
            }}><Icon name="reload" />{uiText("重新载入")}</button>
          </>}</>
        : reading ? uiText("正在读取附件…") : state.phase === 'loading' ? null : !editable ? uiText(readOnlyMessage || '只读')
        : state.phase === 'saved' ? <><Icon name="check" />{uiText("已保存")}</> : state.phase === 'saving' ? uiText("正在保存…") : uiText("待保存")}
    </div>
    {editable && picker && <WhiteboardFilePicker assets={picker.notes ? assets.filter(a=>a.latest.mime === 'text/markdown') : assets} onClose={() => setPicker(null)}
      onAsset={item => {
        try { addNodes([projectFile(item)], picker); setFileError(''); } catch (cause) { setFileError(describeError(cause)); }
        setPicker(null);
      }} onLocal={() => { insertion.current = picker; setPicker(null); fileInput.current?.click(); }} />}
    <input ref={fileInput} type="file" multiple hidden aria-label={uiText("添加本机文件到白板")}
      onChange={e => { attachFiles(Array.from(e.target.files ?? []), insertion.current); e.target.value = ''; }} />
  </section>;
}
