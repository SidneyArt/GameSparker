import { useLayoutEffect, useRef, useState } from 'react';
import type { WhiteboardDocument, WhiteboardFileNode, WhiteboardGenerationNode, WhiteboardGroupNode, WhiteboardNode, WhiteboardPixelLevel } from '../shared/whiteboard.ts';
import { whiteboardPixelLevels } from '../shared/whiteboard.ts';
import { describeError, operationId } from './api.ts';
import { readAttachmentData } from './agent-attachment.tsx';
import { uiText, useLanguage } from './language.ts';
import { BoardDialog } from './whiteboard-media-controls.tsx';
import { generatorItems } from './whiteboard-generation-controls.tsx';
import { Icon } from './workspace-chrome.tsx';
import { templateCover, templateExample } from './whiteboard-template-art.ts';
import { boardTemplateCatalog, pixelLevelNames, templateInstructions, type BoardTemplate } from './whiteboard-template-catalog.ts';
import type { Point } from './whiteboard-geometry.ts';

export const generationSize = { width: 362, height: 212 };

export async function createWhiteboardTemplate(template: BoardTemplate, level: WhiteboardPixelLevel, selected: Set<string>, origin: Point): Promise<WhiteboardDocument> {
  const presets = template.presets.filter(preset => selected.has(preset.id));
  if (!presets.length) return { nodes: [], edges: [] };
  const title = uiText(template.name);
  const tool = template.tool ?? 'image';
  const pixelArt = tool === 'image';
  const visualInput = pixelArt || tool === 'model3d' || tool === 'video';
  const { x, y } = origin;
  const inset = 24, spacing = 32, notes = 196, left = 288, imageHeight = 200;
  const assetX = x + inset, generatorX = assetX + left + spacing;
  const contentY = y + notes + spacing;
  const exampleIds = [...new Set(presets.map(item => item.example ?? template.id))];
  const rows = Math.ceil(presets.length / 2);
  const group: WhiteboardGroupNode = {
    type: 'group', id: operationId(), label: pixelArt ? `${title} · ${uiText(pixelLevelNames[level])}` : title, color: template.color,
    x, y, width: left + inset * 2 + spacing + Math.min(2, presets.length) * (generationSize.width + spacing) - spacing,
    height: notes + spacing + Math.max(exampleIds.length * (imageHeight + spacing) - spacing, rows * (generationSize.height + spacing) - spacing) + inset,
  };
  const guideLines = [uiText(template.description), uiText(visualInput
    ? '替换或添加参考图，填写生成节点的描述，然后选择主机模型开始生成。'
    : '打开生成节点，编辑示例内容并选择模型。生成后可预览结果并保存到工程。')];
  if (template.id === 'effects' || template.id === 'animation') {
    guideLines.push(uiText('选中生成的序列图，按预设行列切分，再选中输出帧合并为 GIF 或视频。'));
  }
  const guide: WhiteboardNode = { type: 'text', id: operationId(), x: assetX, y: y + inset,
    width: group.width - 2 * inset, height: notes - inset, text: `## ${title}

${guideLines.join('\n\n')}` };
  const examples = await Promise.all(exampleIds.map(async (id, index) => {
    const blob = await templateExample(id);
    const label = uiText(visualInput ? '参考图示例' : '工作流示意图');
    const file = new File([blob], `${label} · ${title}${index ? ' ' + (index + 1) : ''}.webp`, { type: 'image/webp' });
    return { id: operationId(), type: 'file', x: assetX, y: contentY + index * (imageHeight + spacing), width: left,
      height: imageHeight, file: file.name, mime: file.type, data: await readAttachmentData(file) } satisfies WhiteboardFileNode;
  }));
  const generators = presets.map((preset, index): WhiteboardGenerationNode => ({
    id: operationId(), type: 'generation', tool, title: uiText(preset.name),
    prompt: pixelArt ? '' : uiText(preset.brief),
    ...(pixelArt && { instructions: templateInstructions(preset), pixelLevel: level, ratio: preset.ratio,
      style: preset.grid ? 'sprite-sheet' : ['character-sheet', 'scene', 'terrain'].includes(preset.id) ? 'image' : 'transparent' }),
    ...(tool === 'video' && { ratio: preset.ratio, seconds: preset.seconds }),
    x: generatorX + (index % 2) * (generationSize.width + spacing),
    y: contentY + Math.floor(index / 2) * (generationSize.height + spacing), ...generationSize,
  }));
  return { nodes: [group, guide, ...examples, ...generators], edges: visualInput ? generators.map((node, index) => ({
    id: operationId(), fromNode: examples[exampleIds.indexOf(presets[index].example ?? template.id)].id,
    toNode: node.id, fromSide: 'right', toSide: 'left',
  })) : [] };
}

const densityDescriptions: Record<WhiteboardPixelLevel, string> = { coarse: '最多 8 色', classic: '最多 16 色', detailed: '最多 48 色' };

export function WhiteboardTemplatePicker({ close, apply }: { close(): void; apply?(template: BoardTemplate, level: WhiteboardPixelLevel, selected: Set<string>): Promise<void> }) {
  useLanguage();
  const [mediaFilter, setMediaFilter] = useState<'all' | 'image' | 'model3d' | 'video' | 'audio' | 'text'>('all');
  const [category, setCategory] = useState<BoardTemplate>();
  const [level, setLevel] = useState<WhiteboardPixelLevel>('classic');
  const [selected, setSelected] = useState(new Set<string>());
  const [query, setQuery] = useState('');
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const applying = useRef(false);
  const content = useRef<HTMLDivElement>(null);
  const galleryScroll = useRef(0);
  const selectedCategory = useRef<BoardTemplate['id'] | undefined>(undefined);
  const selectedCard = useRef<HTMLButtonElement>(null);
  const presets = category?.presets.filter(item => !query.trim() || `${uiText(item.name)} ${item.id}`.toLowerCase().includes(query.trim().toLowerCase()));
  useLayoutEffect(() => {
    const body = content.current;
    if (!body) return;
    body.scrollTop = category ? 0 : galleryScroll.current;
    (category ? body : selectedCard.current)?.focus({ preventScroll: true });
  }, [category]);
  function choose(template: BoardTemplate) {
    galleryScroll.current = content.current?.scrollTop ?? 0;
    selectedCategory.current = template.id;
    setCategory(template); setQuery(''); setError(''); setSelected(new Set(template.presets.map(preset => preset.id)));
  }
  async function insert() {
    if (!apply || !category || !selected.size || applying.current) return;
    applying.current = true; setBusy(true); setError('');
    try { await apply(category, level, selected); close(); }
    catch (cause) { setError(describeError(cause)); }
    finally { applying.current = false; setBusy(false); }
  }
  return <BoardDialog title={uiText(category?.name ?? '素材模板')} className="wb-template-dialog" close={() => { if (!busy) close(); }}>
    <div ref={content} className="wb-workflow-body" tabIndex={-1}>
      {!category ? <>
        <div className="wb-template-media-filters" role="group" aria-label={uiText('素材类型')}>
          {([['all', '全部'], ['image', '2D'], ['model3d', '3D'], ['video', '视频'], ['audio', '音频'], ['text', '文字']] as const)
            .map(([id, name]) => <button key={id} type="button" aria-pressed={mediaFilter === id} onClick={() => setMediaFilter(id)}>{uiText(name)}</button>)}
        </div>
        <div className="wb-template-gallery">{boardTemplateCatalog.filter((template: BoardTemplate) => {
          const tool = template.tool ?? 'image';
          return mediaFilter === 'all' || (mediaFilter === 'audio' ? ['music', 'sound', 'speech'].includes(tool) : tool === mediaFilter);
        }).map(template => <button type="button" key={template.id}
          ref={selectedCategory.current === template.id ? selectedCard : undefined} onClick={() => choose(template)}>
        <img src={templateCover(template.id)} alt="" draggable={false} />
        <span><strong>{uiText(template.name)}</strong><small>{uiText(template.description)}</small></span>
      </button>)}</div></> : <>
        <div className="wb-template-intro"><img src={templateCover(category.id)} alt="" /><div><p>{uiText(category.description)}</p>
          {!category.tool && <fieldset className="wb-template-density"><legend>{uiText('像素密度')}</legend>
            {whiteboardPixelLevels.map(option => <label key={option} data-selected={option === level || undefined}>
              <input type="radio" name="density" checked={option === level} value={option} onChange={() => setLevel(option)} disabled={busy} />
              <span>{uiText(pixelLevelNames[option])}<small>{uiText(densityDescriptions[option])}</small></span>
            </label>)}
          </fieldset>}</div></div>
        <div className="wb-template-filter"><input type="search" value={query} aria-label={uiText('搜索当前分类')} placeholder={uiText('搜索当前分类')}
          onChange={event => setQuery(event.target.value)} disabled={busy} />
          <button type="button" onClick={() => setSelected(selected.size === category.presets.length ? new Set() : new Set(category.presets.map(item => item.id)))}
            disabled={busy}>{uiText(selected.size === category.presets.length ? '清空选择' : '全选')}</button></div>
        <div className="wb-template-presets" aria-label={uiText('选择生成预设')}>
          {presets?.map(preset => <label key={preset.id}><input type="checkbox" checked={selected.has(preset.id)} disabled={busy}
            onChange={event => { const next = new Set(selected); if (event.target.checked) next.add(preset.id); else next.delete(preset.id); setSelected(next); }} />
            <span>{uiText(preset.name)}</span><small>{category.tool && category.tool !== 'video' ? uiText(generatorItems[category.tool].name) : preset.grid ? `${preset.grid[0]} × ${preset.grid[1]}` : preset.ratio}</small>
          </label>)}
          {!presets?.length && <p>{uiText('没有符合搜索条件的预设。')}</p>}
        </div>
      </>}
      {error && <p className="error wb-workflow-error" role="alert">{uiText(error)}</p>}
    </div>
    {category && <footer className="wb-workflow-footer">
      <button type="button" disabled={busy} onClick={() => setCategory(undefined)}><Icon name="arrow" className="wb-back-icon" />{uiText('返回模板')}</button>
      <button type="button" className="primary" disabled={!apply || busy || !selected.size}
        title={!apply ? uiText('当前工程处于只读状态。') : undefined} onClick={apply ? () => void insert() : undefined}>
        <Icon name="plus" />{busy ? uiText('正在添加模板…') : uiText('添加 {0} 个预设到白板', selected.size)}</button>
    </footer>}
  </BoardDialog>;
}
