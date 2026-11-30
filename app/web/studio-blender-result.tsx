import { useState } from 'react';
import { blenderFileFormats, outputQuery, type BlenderFileFormat, type BlenderModel, type Gallery } from '../shared/contracts.ts';
import { api, json } from './api.ts';
import { AgentResourcePreview } from './agent-resource-preview.tsx';
import { BlenderSaveDialog } from './blender-save-dialog.tsx';
import type { Theme } from './desktop.ts';
import { uiText } from './language.ts';
import { Icon } from './workspace-chrome.tsx';

export function StudioBlenderResult({ projectId, runId, outputId, model, gallery, theme, writable, refresh }: {
  projectId: string; runId: string; outputId: string; model: BlenderModel; gallery: Gallery; theme: Theme; writable: boolean; refresh(): void;
}) {
  const [view, setView] = useState<'preview' | 'save'>();
  const [saved, setSaved] = useState<BlenderFileFormat[]>([]);
  const project = '/projects/' + projectId;
  const path = `${project}/runs/${runId}/blender-model/`;
  const query = outputQuery(outputId);
  const filename = model.filename.replace(/\.glb$/i, '');
  const formats = blenderFileFormats.filter(format => !model.saved?.[format] && !saved.includes(format));
  return <section className="agent-game-card" aria-label={model.filename}>
    <header className="agent-candidate-heading"><strong><Icon name="box" />{model.filename}</strong></header>
    <div className="agent-image-footer"><div className="row">
      <button type="button" onClick={() => setView('preview')}>{uiText('预览模型')}</button>
      {writable && formats.length > 0 && <button type="button" onClick={() => setView('save')}>{uiText('保存模型文件')}</button>}
      <a href={'/api' + path + 'blend' + query} download={filename + '.blend'}>{uiText('下载 Blender 原工程')}</a>
    </div></div>
    {view === 'preview' && <AgentResourcePreview file={{ filename: model.filename, bytes: model.bytes, sha256: model.sha256,
      mime: 'model/gltf-binary', width: 0, height: 0, alpha: false, fileUrl: '/api' + path + 'glb' + query }}
      outputId={outputId} projectId={projectId} assets={gallery.assets} theme={theme} close={() => setView(undefined)} />}
    {view === 'save' && <BlenderSaveDialog filename={model.filename} initialFolder="" initialFormat={formats.find(format => format !== 'blend') ?? 'blend'} formats={formats}
      gallery={gallery} readGallery={() => api<Gallery>(project + '/gallery')} close={() => setView(undefined)} save={async destination => {
        await api(path + 'save' + query, json('POST', destination));
        setSaved(current => [...current, destination.format]);
        setView(undefined);
        refresh();
      }} />}
  </section>;
}
