import { uiText } from './language.ts';
import { lazy, Suspense, useRef, useState } from 'react';
import type { Asset, CandidateFile, Version } from '../shared/contracts.ts';
import { mediaKind, mimeNames } from '../shared/media.ts';
import { whiteboardMime } from '../shared/whiteboard.ts';
import type { VisualNote } from '../shared/visual-annotations.ts';
import { fileSize } from './api.ts';
import type { Theme } from './desktop.ts';
import { MediaPreview } from './media-preview.tsx';
import { PaneDialog } from './pane-dialog.tsx';
import { AnnotationButton, frozen, viewCanvas, VisualNoteList, type AnnotationActions } from './visual-annotation.tsx';
import { Icon } from './workspace-chrome.tsx';

const WhiteboardPane = lazy(() => import('./whiteboard-pane.tsx').then(module => ({ default: module.WhiteboardPane })));

export function AgentResourcePreview({ file, outputId, projectId, assets, theme, actions, notes, close }: {
  file: CandidateFile; outputId: string; projectId: string; assets: Asset[]; theme: Theme;
  actions?: AnnotationActions; notes?: VisualNote[]; close(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const [drafts] = useState(() => new Map<string, string>());
  const version: Version = { ...file, id: outputId, ordinal: 1, baseId: null, state: 'draft', author: 'Agent', note: '', createdAt: '' };
  const kind = mediaKind(file.mime);
  const board = file.mime === whiteboardMime;
  const usesOwnAnnotation = kind === 'audio' || kind === 'video' || (kind === 'model' && file.mime !== 'application/x-blender');
  const format = mimeNames[file.mime] ?? file.mime;

  function freezeResource() {
    const canvas = viewCanvas(900, 500);
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#25282d';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#e6ebf2';
    ctx.font = '600 25px "Segoe UI", sans-serif';
    ctx.fillText(file.filename, 36, 62, 828);
    ctx.fillStyle = '#bac3cf';
    ctx.font = '17px "Segoe UI", sans-serif';
    ctx.fillText(format + ' · ' + fileSize(file.bytes), 36, 96, 828);
    const excerpt = surface.current?.querySelector<HTMLElement>('.markdown-content')?.innerText;
    for (const [index, line] of (excerpt?.split('\n').filter(Boolean).slice(0, 12) ?? []).entries()) {
      ctx.fillText(line, 36, 140 + index * 26, 828);
    }
    return frozen(canvas, file.filename);
  }

  return <PaneDialog dialogRef={dialog} className="agent-image-dialog agent-resource-dialog" aria-label={file.filename} closedby="any"
    onClose={event => { if (event.currentTarget === event.target) close(); }}>
    <div className="agent-image-content">
      <header>
        <strong className="truncate" title={file.filename}>{file.filename}</strong>
        <div className="row">
          {!usesOwnAnnotation && <AnnotationButton actions={actions} capture={freezeResource} importSource={file.filename} />}
          <button type="button" className="plain-icon" aria-label={uiText("关闭资源预览")} onClick={() => dialog.current?.close()}><Icon name="close" /></button>
        </div>
      </header>
      <div className="agent-resource-stage" ref={surface}>
        {board ? <Suspense fallback={<p className="empty-note" role="status">{uiText("正在打开白板…")}</p>}>
          <div className="whiteboard-host"><WhiteboardPane asset={{ id: outputId, projectId, name: file.filename, folder: '', description: '',
            tags: [], latest: version, publishedId: null, tagStatus: null, tagError: null, createdAt: '', updatedAt: '', commentCount: 0 }}
            assets={assets} editable={false} /></div>
        </Suspense> : <MediaPreview version={version} theme={theme} versioned={false} comparing={null} versions={[]}
          inspector={null} toolsVisible={false} showTools={() => {}} onCompare={() => {}} onExit={() => {}}
          markdownDrafts={drafts} annotationActions={usesOwnAnnotation ? actions : undefined} />}
      </div>
      <VisualNoteList actions={actions} notes={notes} />
    </div>
  </PaneDialog>;
}
