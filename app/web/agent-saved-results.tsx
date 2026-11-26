import { useId, useState } from 'react';
import type { Reference } from '../shared/contracts.ts';
import { asepriteMime, mediaKind } from '../shared/media.ts';
import type { AgentSavedResult } from './agent-library-results.ts';
import { uiText } from './language.ts';
import { MediaThumbnail, mediaIcon } from './media-thumbnail.tsx';
import { Icon } from './workspace-chrome.tsx';

export type SavedResultsView = 'list' | 'grid';

export function AgentSavedResults({ files, failures, projectId, latest, view, onView, onPreview, onLocate }: {
  files: AgentSavedResult[]; failures: { filename: string; error: string }[]; projectId: string; latest: boolean;
  view: SavedResultsView; onView(view: SavedResultsView): void;
  onPreview(ref: Reference): void; onLocate(ref: Reference): void;
}) {
  const id = useId();
  const [expanded, setExpanded] = useState(latest);
  return <>
    {files.length > 0 && <section className="agent-saved-results" aria-label={uiText('已保存到资源库')}>
      <header>
        <button className="plain agent-saved-toggle" type="button" aria-expanded={expanded} aria-controls={id}
          onClick={() => setExpanded(value => !value)}>
          <Icon name="down" className="agent-saved-chevron" /><Icon name="check" className="agent-saved-check" />
          <strong>{uiText('已保存到资源库')}</strong><small>{files.length}</small>
        </button>
        {expanded && <div className="row view-mode agent-saved-view" role="group" aria-label={uiText('视图')}>
          {(['list', 'grid'] as const).map(mode => <button type="button" key={mode} className="plain-icon"
            aria-pressed={view === mode} aria-label={uiText(mode === 'list' ? '列表' : '网格')}
            title={uiText(mode === 'list' ? '列表' : '网格')} onClick={() => onView(mode)}>
            <Icon name={mode === 'list' ? 'list' : 'grid'} />
          </button>)}
        </div>}
      </header>
      <div id={id} hidden={!expanded}>
        {expanded && <ul className="agent-saved-files" data-view={view}>
          {files.map(file => <li key={file.ref.assetId}>
            <button type="button" className="plain agent-saved-file" title={uiText('预览资源') + ' · ' + file.filename}
              onClick={() => onPreview(file.ref)}>
              <span className="agent-saved-thumb">
                {file.version ? <MediaThumbnail version={file.version} /> : mediaKind(file.mime) === 'image'
                  ? <img alt="" loading="lazy" decoding="async" draggable={false}
                    src={`/api/projects/${projectId}/assets/${file.ref.assetId}/versions/${file.ref.versionId}/${file.mime === asepriteMime ? 'sprite-frames/0' : 'file'}`} />
                  : <Icon name={mediaIcon(file.mime)} />}
              </span>
              <span className="agent-saved-meta">
                <strong className="truncate" title={file.filename}>{file.filename}</strong>
                {file.folder !== undefined && <small className="truncate" title={file.folder || uiText('根目录')}>{file.folder || uiText('根目录')}</small>}
              </span>
            </button>
            <button type="button" className="plain-icon agent-saved-locate"
              aria-label={uiText('在资源库中查看') + ' · ' + file.filename} title={uiText('在资源库中查看')} onClick={() => onLocate(file.ref)}>
              <Icon name="folderLocate" />
            </button>
          </li>)}
        </ul>}
      </div>
    </section>}
    {failures.length > 0 && <details className="agent-save-failures" open={files.length === 0}>
      <summary className="error">{uiText('未能保存（{0}）', failures.length)}</summary>
      <ul>{failures.map(({ filename, error }, index) => <li key={index}>
        <strong>{filename}</strong><small>{uiText(error)}</small>
      </li>)}</ul>
    </details>}
  </>;
}
