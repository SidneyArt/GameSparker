import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { BoardAnimation, BoardGenerationCatalog, BoardGenerationProvider } from '../shared/whiteboard-generation.ts';
import { whiteboardImageRatios, whiteboardPixelLevels } from '../shared/whiteboard.ts';
import type { WhiteboardGenerationNode, WhiteboardGenerator } from '../shared/whiteboard.ts';
import { api, describeError } from './api.ts';
import { uiText, useLanguage } from './language.ts';
import { BoardDialog, useBoardMediaUrls } from './whiteboard-media-controls.tsx';
import type { BoardMedia } from './whiteboard-media.ts';
import { pixelLevelNames } from './whiteboard-template-catalog.ts';
import { Icon, type IconName } from './workspace-chrome.tsx';

export const generatorItems: Record<WhiteboardGenerator, { name: string; icon: IconName; prompt: string }> = {
  text: { name: '生成文字', icon: 'document', prompt: '描述要编写的文案、设定或制作说明…' },
  image: { name: '生成图片', icon: 'image', prompt: '描述要生成的画面，或说明如何修改参考图…' },
  video: { name: '生成视频', icon: 'play', prompt: '描述镜头、主体动作和想要的节奏…' },
  model3d: { name: '生成 3D 模型', icon: 'box', prompt: '描述模型的轮廓、材质和细节…' },
  animate3d: { name: '生成 3D 动画', icon: 'play', prompt: '' },
  speech: { name: '生成配音', icon: 'music', prompt: '输入要朗读的台词…' },
  sound: { name: '生成音效', icon: 'music', prompt: '描述音效的来源、长短和层次…' },
  music: { name: '生成音乐', icon: 'music', prompt: '描述音乐的情绪、节奏和配器…' },
  transcribe: { name: '转为文字', icon: 'document', prompt: '' },
};

export type GenerationStatus = { state: 'submitting' | 'running' | 'saving' | 'retry' | 'failed'; message?: string };

export function useBoardGenerationCatalog(path: string | undefined, revision: number) {
  const [attempt, setAttempt] = useState(0);
  const request = useMemo(() => path ? { path } : undefined, [path, revision, attempt]);
  const [result, setResult] = useState<{ request: { path: string }; catalog?: BoardGenerationCatalog; error?: string }>();
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    void api<BoardGenerationCatalog>(request.path + '/catalog', { signal: controller.signal, cache: 'no-store' }).then(catalog => {
      if (!controller.signal.aborted) setResult({ request, catalog });
    }).catch(cause => {
      if (!controller.signal.aborted) setResult({ request, error: describeError(cause) });
    });
    return () => controller.abort();
  }, [request]);
  const current = result?.request === request ? result : undefined;
  return { catalog: current?.catalog, error: current?.error, reload: () => setAttempt(value => value + 1) };
}

type GenerationCatalogState = ReturnType<typeof useBoardGenerationCatalog>;

function generationModels(catalog: BoardGenerationCatalog | undefined, tool: WhiteboardGenerator, provider: string | undefined) {
  const options = catalog?.providers[tool] ?? [];
  const defaultModel = options.find(model => model.id === catalog?.defaults[tool]) ?? options[0];
  const selectedModel = provider ? options.find(model => model.id === provider) : defaultModel;
  return { options, defaultModel, selectedModel };
}

function modelName(model: BoardGenerationProvider) {
  const providerName = uiText(model.name);
  return model.model && model.model !== providerName ? `${model.model} · ${providerName}` : providerName;
}

function GenerationModelSelect({ models, state, provider, change, disabled }: {
  models: ReturnType<typeof generationModels>; state: GenerationCatalogState; provider?: string;
  change(provider: string | undefined): void; disabled?: boolean;
}) {
  const { options, defaultModel, selectedModel } = models;
  const defaultLabel = defaultModel ? uiText('跟随主机默认 · {0}', modelName(defaultModel))
    : uiText(state.catalog ? '暂无可用模型' : state.error ? '读取失败' : '正在读取主机配置…');
  const missingModel = Boolean(provider && options.length && !selectedModel);
  const missingLabel = uiText('已选模型不可用');
  const title = missingModel ? missingLabel : provider && selectedModel ? modelName(selectedModel) : defaultLabel;
  return <select className="wb-generation-model" aria-label={uiText('生成模型')} title={title}
    value={options.length ? provider ?? '' : ''} disabled={disabled || !options.length}
    onChange={event => change(event.target.value || undefined)}>
    <option value="">{defaultLabel}</option>
    {missingModel && <option value={provider} disabled>{missingLabel}</option>}
    {options.map(model => <option key={model.id} value={model.id}>{modelName(model)}</option>)}
  </select>;
}

export function BoardGenerationCard({ node, references, textReferences, selected, readOnly, status, modelCatalog, selectModel,
  change, add, remove, configure, stop, retry }: {
  node: WhiteboardGenerationNode; references: BoardMedia[]; textReferences: { id: string; text: string }[];
  selected: boolean; readOnly: boolean; status?: GenerationStatus; modelCatalog: GenerationCatalogState;
  selectModel(provider: string | undefined): void;
  change(prompt: string): void; add(): void; remove(ids: string[]): void; configure(): void; stop(): void; retry(): void;
}) {
  useLanguage();
  const urls = useBoardMediaUrls(references);
  const textPreview = useRef<HTMLDivElement>(null);
  const textTrigger = useRef<HTMLButtonElement>(null);
  const previewId = useId();
  function showTextPreview() {
    const trigger = textTrigger.current, preview = textPreview.current;
    if (!trigger || !preview) return;
    const rect = trigger.getBoundingClientRect();
    preview.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - 328)) + 'px';
    preview.style.top = Math.min(rect.bottom + 5, window.innerHeight - 8) + 'px';
    preview.showPopover();
    if (preview.getBoundingClientRect().bottom > window.innerHeight - 8) {
      preview.style.top = Math.max(8, rect.top - preview.offsetHeight - 5) + 'px';
    }
  }
  function hideTextPreview() { textPreview.current?.hidePopover(); }
  const item = generatorItems[node.tool];
  const running = Boolean(node.jobId);
  const label = status?.state === 'saving' ? '正在保存生成结果…' : status?.state === 'retry' || status?.state === 'failed' ? '生成任务需要处理'
    : status?.state === 'submitting' ? '正在提交生成…' : running ? '正在生成…' : undefined;
  const title = node.title || uiText(item.name);
  return <section className="wb-generator" data-selected={selected || undefined}>
    <header><Icon name={item.icon} /><strong title={title}>{title}</strong>
      {node.pixelLevel && <small>{uiText(pixelLevelNames[node.pixelLevel])}</small>}
    </header>
    <div className="wb-generator-content" data-wb-control>
      {(references.length > 0 || textReferences.length > 0 || !readOnly && ['image', 'video', 'model3d', 'animate3d', 'transcribe'].includes(node.tool)) && <div className="wb-generator-refs">
        {references.map(ref => <span key={ref.id} className="wb-generator-ref" title={ref.name}>
          {ref.mime.startsWith('image/') && urls[ref.id] ? <img src={urls[ref.id]} alt={ref.name} /> : <Icon name={ref.mime.startsWith('audio/') ? 'music' : 'box'} />}
          {!readOnly && !running && <button type="button" className="wb-remove-ref" aria-label={uiText('移除参考 {0}', ref.name)}
            onClick={() => remove([ref.id])}><Icon name="close" /></button>}
        </span>)}
        {textReferences.length > 0 && <span className="wb-text-ref-chip">
          <button type="button" className="wb-text-ref" ref={textTrigger} aria-describedby={previewId}
            onPointerEnter={showTextPreview} onPointerLeave={hideTextPreview} onFocus={showTextPreview}
            onBlur={hideTextPreview} onClick={showTextPreview}>
            <Icon name="document" /><span>{uiText('{0} 个文字引用', textReferences.length)}</span>
          </button>
          {!readOnly && !running && <button type="button" className="wb-remove-ref" aria-label={uiText('移除文字引用')}
            title={uiText('移除文字引用')} onClick={() => { hideTextPreview(); remove(textReferences.map(ref => ref.id)); }}>
            <Icon name="close" />
          </button>}
          <div ref={textPreview} id={previewId} role="tooltip" popover="manual" className="wb-text-ref-preview">
            {textReferences.map(ref => <p key={ref.id}>{ref.text}</p>)}
          </div>
        </span>}
        {!readOnly && !running && ['image', 'video', 'model3d', 'animate3d', 'transcribe'].includes(node.tool) && <button type="button" className="wb-add-ref"
          onClick={add} aria-label={uiText('添加参考素材')} title={uiText('添加参考素材')}><Icon name="plus" /></button>}
      </div>}
      {item.prompt && <textarea disabled={readOnly || running} aria-label={uiText('生成描述')} value={node.prompt} maxLength={6000}
        onChange={event => change(event.target.value)} placeholder={uiText(item.prompt)} />}
      {!item.prompt && !references.length && <small>{uiText(node.tool === 'animate3d' ? '请选择一个 GLB 模型。' : '请选择一个音频素材。')}</small>}
      {status?.message && <small className="wb-generator-error" role="status" title={uiText(status.message)}>{uiText(status.message)}</small>}
    </div>
    {!readOnly && <footer data-wb-control>
      {!running && <GenerationModelSelect models={generationModels(modelCatalog.catalog, node.tool, node.provider)}
        state={modelCatalog} provider={node.provider} change={selectModel} />}
      {(running || label || node.ratio) && <small role="status">{label ? uiText(label) : node.ratio || ''}</small>}
      {running ? <>
        {status?.state === 'retry' && <button type="button" onClick={retry}>{uiText('重试')}</button>}
        {status?.state !== 'saving' && <button type="button" onClick={stop}>{uiText('停止')}</button>}
      </> : <button type="button" className="primary" onClick={configure}><Icon name="spark" />{uiText('生成')}</button>}
    </footer>}
  </section>;
}

export function BoardGenerationDialog({ node, path, modelCatalog, references, hasText, close, submit, settings }: {
  node: WhiteboardGenerationNode; path: string; modelCatalog: GenerationCatalogState; references: BoardMedia[]; hasText: boolean;
  close(): void; submit(node: WhiteboardGenerationNode, provider: string): Promise<void>; settings?(): void;
}) {
  useLanguage();
  const [draft, setDraft] = useState(node);
  const [animations, setAnimations] = useState<BoardAnimation[]>([]);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [loadingActions, setLoadingActions] = useState(false);
  const item = generatorItems[node.tool];
  const { catalog, error: catalogError, reload } = modelCatalog;
  const models = generationModels(catalog, node.tool, draft.provider);
  const provider = models.selectedModel?.id;
  useEffect(() => {
    if (node.tool !== 'animate3d' || !provider) return;
    const controller = new AbortController();
    setLoadingActions(true);
    void api<BoardAnimation[]>(path + '/animations', { signal: controller.signal }).then(setAnimations)
      .catch(cause => { if (!controller.signal.aborted) setError(describeError(cause)); })
      .finally(() => { if (!controller.signal.aborted) setLoadingActions(false); });
    return () => controller.abort();
  }, [path, node.tool, provider]);
  const matching = useMemo(() => animations.filter(action => action.rig === (draft.rig ?? 'biped')
    && (!query.trim() || `${action.name} ${action.category}`.toLowerCase().includes(query.trim().toLowerCase()))), [animations, draft.rig, query]);
  function update<K extends keyof WhiteboardGenerationNode>(key: K, value: WhiteboardGenerationNode[K]) {
    setDraft(current => ({ ...current, [key]: value }));
  }
  const promptEmpty = item.prompt && !draft.prompt.trim() && !draft.instructions && !hasText && !(node.tool === 'model3d' && references.length);
  const blocked = busy || !provider || promptEmpty || (node.tool === 'transcribe' && references.length !== 1)
    || (node.tool === 'animate3d' && (!draft.actions?.length || references.length !== 1 || loadingActions))
    || (node.tool === 'video' && draft.videoMode !== 'references' && references.length > 2);
  async function send() {
    if (blocked || !provider) return;
    setBusy(true); setError('');
    try { await submit(draft, provider); close(); }
    catch (cause) { setError(describeError(cause)); setBusy(false); }
  }
  return <BoardDialog title={node.title || uiText(item.name)} className="wb-generation-dialog" close={() => { if (!busy) close(); }}>
    <form onSubmit={event => { event.preventDefault(); void send(); }}>
      <div className="wb-workflow-body">
        {item.prompt && <label className="field">{uiText('生成描述')}<textarea value={draft.prompt} maxLength={6000} placeholder={uiText(item.prompt)}
          onChange={event => update('prompt', event.target.value)} disabled={busy} autoFocus /></label>}
        {node.instructions && <details className="wb-prompt-instructions"><summary>{uiText('模板指令')}</summary>
          <textarea value={draft.instructions ?? ''} maxLength={8000} aria-label={uiText('模板指令')} onChange={event => update('instructions', event.target.value)} disabled={busy} />
        </details>}
        {!!references.length && <p className="wb-generation-ref-summary"><Icon name="layers" />{uiText('引用 {0} 个素材', references.length)}</p>}
        <div className="wb-media-fields">
          <label className="field">{uiText('生成模型')}<GenerationModelSelect models={models} state={modelCatalog}
            provider={draft.provider} disabled={busy} change={provider => update('provider', provider)} /></label>
          {(node.tool === 'image' || node.tool === 'video') && <label className="field">{uiText('宽高比')}<select value={draft.ratio ?? ''} disabled={busy}
            onChange={event => update('ratio', event.target.value as WhiteboardGenerationNode['ratio'] || undefined)}>
            <option value="">{uiText('默认比例')}</option>{whiteboardImageRatios.map(ratio => <option key={ratio}>{ratio}</option>)}
          </select></label>}
          {node.tool === 'image' && <>
            <label className="field">{uiText('输出类型')}<select value={draft.style ?? 'image'} disabled={busy} onChange={event => update('style', event.target.value as WhiteboardGenerationNode['style'])}>
              <option value="image">{uiText('普通图片')}</option><option value="transparent">{uiText('透明素材')}</option><option value="sprite-sheet">{uiText('精灵序列图')}</option>
            </select></label>
            <label className="field">{uiText('像素密度')}<select value={draft.pixelLevel ?? ''} disabled={busy}
              onChange={event => update('pixelLevel', event.target.value as WhiteboardGenerationNode['pixelLevel'] || undefined)}>
              <option value="">{uiText('通用画风')}</option>{whiteboardPixelLevels.map(level => <option key={level} value={level}>{uiText(pixelLevelNames[level])}</option>)}
            </select></label>
          </>}
          {node.tool === 'video' && <>
            <label className="field">{uiText('持续时间（秒）')}<input type="number" min="3" max="15" value={draft.seconds ?? 5} disabled={busy}
              onChange={event => update('seconds', event.target.value === '' ? undefined : Number(event.target.value))} /></label>
            {!!references.length && <label className="field">{uiText('参考图模式')}<select value={draft.videoMode ?? 'frames'} disabled={busy}
              onChange={event => update('videoMode', event.target.value as WhiteboardGenerationNode['videoMode'])}>
              <option value="frames">{uiText('首尾帧')}</option><option value="references">{uiText('画面参考')}</option>
            </select></label>}
          </>}
          {node.tool === 'transcribe' && <label className="field">{uiText('音频语言')}<select value={draft.language ?? ''} disabled={busy}
            onChange={event => update('language', event.target.value || undefined)}>
            <option value="">{uiText('自动识别')}</option><option value="zh">{uiText('简体中文')}</option><option value="en">English</option><option value="ja">日本語</option>
          </select></label>}
          {node.tool === 'animate3d' && <label className="field">{uiText('骨骼类型')}<select value={draft.rig ?? 'biped'} disabled={busy}
            onChange={event => setDraft(previous => ({ ...previous, rig: event.target.value as WhiteboardGenerationNode['rig'], actions: [] }))}>
            <option value="biped">{uiText('双足')}</option><option value="quadruped">{uiText('四足')}</option>
          </select></label>}
        </div>
        {node.tool === 'animate3d' && models.options.length > 0 && <div className="wb-actions-choice">
          <label className="field">{uiText('选择动作')}<input type="search" value={query} onChange={event => setQuery(event.target.value)} disabled={busy} /></label>
          {!loadingActions && <div className="wb-template-presets">{matching.map(action => {
            const checked = draft.actions?.includes(action.id) ?? false;
            return <label key={action.id}><input type="checkbox" checked={checked} disabled={busy || !checked && (draft.actions?.length ?? 0) >= 10}
              onChange={event => update('actions', event.target.checked ? [...draft.actions ?? [], action.id] : draft.actions?.filter(id => id !== action.id))} />
              <span>{action.name}</span><small>{action.category}</small></label>;
          })}</div>}
          {loadingActions && <small role="status">{uiText('正在读取动作库…')}</small>}
        </div>}
        {catalog && !models.options.length && <p className="wb-generation-warning">{uiText('请先在主机配置中连接生成服务。')}
          {settings && <button type="button" onClick={settings}>{uiText('主机配置')}</button>}<button type="button" onClick={reload}>{uiText('重新查询')}</button></p>}
        {catalogError && <div className="wb-generation-warning error" role="alert">{uiText(catalogError)}
          <button type="button" onClick={reload}>{uiText('重试')}</button></div>}
        {error && <p className="error wb-workflow-error" role="alert">{uiText(error)}</p>}
        {node.tool === 'video' && draft.videoMode !== 'references' && references.length > 2 && <p className="error" role="alert">{uiText('首尾帧模式最多可引用两张图片。')}</p>}
      </div>
      <footer className="wb-workflow-footer"><button type="button" onClick={close} disabled={busy}>{uiText('取消')}</button>
        <button className="primary" type="submit" disabled={Boolean(blocked)}><Icon name="spark" />{uiText(busy ? '正在提交生成…' : '开始生成')}</button></footer>
    </form>
  </BoardDialog>;
}
