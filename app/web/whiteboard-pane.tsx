import { unlimitedDesktopAssets } from './desktop.ts';
import { uiText } from './language.ts';
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Ref } from 'react';
import type { Asset, Reference } from '../shared/contracts.ts';
import { formatForFilename, imageMimes } from '../shared/media.ts';
import { boardReferenceLimit } from '../shared/whiteboard-generation.ts';
import { maxWhiteboardBytes, type WhiteboardFileNode, type WhiteboardGenerationNode, type WhiteboardGenerator, type WhiteboardNode } from '../shared/whiteboard.ts';
import { encodeAttachment, type DraftAttachment } from './agent-attachment.tsx';
import { api, describeError, json, operationId } from './api.ts';
import { assetDropReferences } from './asset-drop.ts';
import { WhiteboardEditor, connectInsertion, insertionOrigin, type BoardFocus, type Insertion } from './whiteboard-editor.tsx';
import { boardFilePath, resolveBoardMedia, WhiteboardFileCard, WhiteboardFilePicker, type BoardFile } from './whiteboard-files.tsx';
import { whiteboardSession, type SaveWhiteboard } from './whiteboard-session.ts';
import { boardImage, boardMediaBlob, boardReference, pixelsBlob, type BoardMedia, type BoardMediaTool, type BoardOutput } from './whiteboard-media.ts';
import { BoardMediaDialog, BoardSelectionTools, BoardToolMenu } from './whiteboard-media-controls.tsx';
import { BoardGenerationCard, BoardGenerationDialog, generatorItems, useBoardGenerationCatalog, type GenerationStatus } from './whiteboard-generation-controls.tsx';
import { boardGenerationRequest, pollBoardGeneration, readBoardGeneration } from './whiteboard-generation-client.ts';
import { WhiteboardTemplatePicker, createWhiteboardTemplate, generationSize } from './whiteboard-templates.tsx';
import { boardNeighbors, boardSpace, workflowOutputSizes } from './whiteboard-workflow-layout.ts';
import { groupContains } from './whiteboard-geometry.ts';
import { Icon } from './workspace-chrome.tsx';
import './whiteboard-pane.css';
import './whiteboard-workflows.css';

const generationActions = (['text', 'image', 'video', 'model3d', 'animate3d', 'speech', 'sound', 'music'] as const)
  .map(tool => ({ tool, ...generatorItems[tool] }));

type Point = Insertion;
type FileContent = Pick<BoardFile, 'file' | 'mime' | 'data' | 'assetId' | 'versionId' | 'pixel'>;
type FileInsertion = Point & { generator?: { id: string; type: string } };
type MediaIntent = { tool: Exclude<BoardMediaTool, 'ai-cutout'>; sources: BoardMedia[]; readOnly?: boolean };
export type SaveWhiteboardMedia = (items: { file: File; operation: string }[], folder: string) => Promise<(Reference & { filename: string })[]>;
export type WhiteboardAgentSelection = { references: Reference[]; attachments: DraftAttachment[] };
type Props = {
  asset: Asset; assets: Asset[]; editable: boolean; locateAsset?(asset: Asset): void;
  desktopPresentation?: boolean;
  openAsset?(ref: Reference): void;
  save?: SaveWhiteboard; readOnlyMessage?: string;
  saveMedia?: SaveWhiteboardMedia; generationPath?: string; textGenerationPath?: string; generationRevision?: number;
  settings?(): void; sendToAgent?(selection: WhiteboardAgentSelection): Promise<void>;
  onAgentSelection?(board: string, selection: Promise<WhiteboardAgentSelection> | undefined, signal: AbortSignal): void;
  startWithTemplates?: boolean;
  ref?: Ref<{ flush(): Promise<void> }>;
};

export function WhiteboardPane({ asset, assets, editable: canEdit, desktopPresentation = false, locateAsset, openAsset, save, ref, readOnlyMessage, saveMedia,
  generationPath, textGenerationPath, generationRevision = 0, settings, sendToAgent, onAgentSelection, startWithTemplates }: Props) {
  const editable = canEdit && !desktopPresentation;
  const session = useMemo(() => whiteboardSession(asset.projectId + '/' + asset.id + (editable ? '' : '/view/' + asset.latest.id)),
    [asset.projectId, asset.id, editable, editable ? '' : asset.latest.id]);
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const [picker, setPicker] = useState<FileInsertion | null>(null);
  const [templatePoint, setTemplatePoint] = useState<Point | null>(() => startWithTemplates ? { x: 0, y: 0 } : null);
  const [focus, setFocus] = useState<BoardFocus>();
  const [mediaIntent, setMediaIntent] = useState<MediaIntent>();
  const [configuring, setConfiguring] = useState<string>();
  const [generationStatus, setGenerationStatus] = useState<Record<string, GenerationStatus>>({});
  const [agentSelection, setAgentSelection] = useState<WhiteboardNode[]>([]);
  const [lastOutputs, setLastOutputs] = useState<string[]>([]);
  const [retryTick, setRetryTick] = useState(0);
  const [fileError, setFileError] = useState('');
  const [reading, setReading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const insertion = useRef<FileInsertion>({ x: 0, y: 0 });
  const imports = useRef(new Set<Promise<void>>());
  const outputOperations = useRef(new WeakMap<BoardOutput[], string[]>());
  const watchingJobs = useRef(new Map<string, AbortController>());
  const submittingJobs = useRef(new Set<string>());
  const pausedJobs = useRef(new Set<string>());
  const liveSaveMedia = useRef(editable ? saveMedia : undefined);
  liveSaveMedia.current = editable ? saveMedia : undefined;
  const assetsById = useMemo(() => new Map(assets.map(item => [item.id, item])), [assets]);
  const assetsByPath = useMemo(() => new Map(assets.map(item => [boardFilePath(item), item])), [assets]);
  const configuringNode = state.board?.nodes.find((node): node is WhiteboardGenerationNode => node.type === 'generation' && node.id === configuring);
  const generationRoutes = useMemo(() => ({ default: generationPath, text: textGenerationPath ?? generationPath }), [generationPath, textGenerationPath]);
  const separateTextRoute = generationRoutes.text !== generationRoutes.default;
  const generationNodes = editable ? state.board?.nodes : undefined;
  const usesDefaultCatalog = generationNodes?.some(node => node.type === 'generation' && (!separateTextRoute || node.tool !== 'text'));
  const usesTextCatalog = separateTextRoute && generationNodes?.some(node => node.type === 'generation' && node.tool === 'text');
  const defaultCatalog = useBoardGenerationCatalog(usesDefaultCatalog ? generationRoutes.default : undefined, generationRevision);
  const textCatalog = useBoardGenerationCatalog(usesTextCatalog ? generationRoutes.text : undefined, generationRevision);
  const catalogFor = (tool: WhiteboardGenerator) => tool === 'text' && separateTextRoute ? textCatalog : defaultCatalog;
  const currentJobs = state.board?.nodes.flatMap(node => node.type === 'generation' && node.jobId ? [node.id + '/' + node.jobId] : []).join(',') ?? '';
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

  useEffect(() => {
    const active = watchingJobs.current;
    return () => { for (const controller of active.values()) controller.abort(); active.clear(); };
  }, [session]);

  useEffect(() => {
    const pending = editable ? session.getSnapshot().board?.nodes.filter((node): node is WhiteboardGenerationNode => node.type === 'generation' && !!node.jobId) ?? [] : [];
    const ids = new Set(pending.map(node => node.jobId));
    for (const [id, controller] of watchingJobs.current) if (!ids.has(id)) {
      controller.abort(); watchingJobs.current.delete(id);
    }
    for (const id of pausedJobs.current) if (!ids.has(id)) pausedJobs.current.delete(id);
    for (const node of pending) {
      const key = node.jobId!, path = generationRoutes[node.tool === 'text' ? 'text' : 'default'];
      if (!path || watchingJobs.current.has(key) || submittingJobs.current.has(key) || pausedJobs.current.has(key)) continue;
      const controller = new AbortController();
      watchingJobs.current.set(key, controller);
      void finishGeneration(node, path, controller.signal).finally(() => {
        if (watchingJobs.current.get(key) === controller) watchingJobs.current.delete(key);
      });
    }
  }, [currentJobs, editable, generationRoutes, retryTick, session]);

  function trackWrite<T>(work: Promise<T>) {
    const settled = work.then(() => {}, () => {});
    imports.current.add(settled);
    void settled.finally(() => imports.current.delete(settled));
    return work;
  }

  const assetFor = useCallback((node: BoardFile) => node.data !== undefined ? undefined
    : node.assetId ? assetsById.get(node.assetId) : assetsByPath.get(node.file), [assetsById, assetsByPath]);
  const sourceFor = useCallback((node: WhiteboardFileNode) => resolveBoardMedia(node, assetFor(node)), [assetFor]);

  function generatorInputs(node: WhiteboardGenerationNode) {
    const board = session.getSnapshot().board;
    const byId = new Map(board?.nodes.map(item => [item.id, item]));
    const seen = new Set<string>();
    const upstream = board?.edges.flatMap(edge => {
      if (edge.toNode !== node.id || seen.has(edge.fromNode)) return [];
      seen.add(edge.fromNode);
      return byId.get(edge.fromNode) ?? [];
    }) ?? [];
    const media = upstream.flatMap(item => item.type === 'file' ? [sourceFor(item)] : []);
    return { media: media.filter(item => (item.url || item.data !== undefined) && generatorAccepts(node.tool, item.mime)),
      text: upstream.flatMap(item => item.type === 'text' && item.text.trim() ? [{ id: item.id, text: item.text }] : []) };
  }

  function updateGenerator(id: string, draft: Partial<WhiteboardGenerationNode>, group?: string) {
    const board = session.getSnapshot().board;
    if (!board || !board.nodes.some(node => node.id === id && node.type === 'generation')) return false;
    session.change({ ...board, nodes: board.nodes.map(node => node.id === id && node.type === 'generation' ? { ...node, ...draft } : node) }, group);
    return true;
  }

  function addGenerator(tool: WhiteboardGenerator, point: Point, sources: BoardMedia[] = [], cutout = false) {
    const board = session.getSnapshot().board;
    if (!editable || !generationPath || !board) return;
    const ids = sources.map(item => item.id);
    const start = boardNeighbors(board.nodes, ids, insertionOrigin(point, generationSize.width, generationSize.height));
    const node: WhiteboardGenerationNode = { id: operationId(), type: 'generation', tool, ...generationSize,
      ...boardSpace(board.nodes, start, generationSize.width, generationSize.height), prompt: cutout ?
        'Isolate the original subject on a genuine transparent background. Preserve its silhouette, colors, proportions, pose and pixel scale. Remove the original background and do not add a backdrop or glow.' : '',
      ...(cutout && { title: uiText('AI 生图抠图'), style: 'transparent' }), ...(tool === 'video' && { ratio: '16:9' }),
    };
    const attached = ids.length ? ids.filter(id => board.nodes.some(item => item.id === id)).map(id => ({
      id: operationId(), fromNode: id, fromSide: 'right' as const, toNode: node.id, toSide: 'left' as const,
    })) : [];
    session.change({ ...board, nodes: [...board.nodes, node], edges: [...connectInsertion(board, point, [node]), ...attached] });
    setFocus({ ids: [node.id], select: true });
    if (cutout || tool === 'animate3d' || tool === 'transcribe') setConfiguring(node.id);
  }

  async function beginGeneration(node: WhiteboardGenerationNode, provider: string) {
    const path = generationRoutes[node.tool === 'text' ? 'text' : 'default'];
    if (!path || !editable) throw new Error('当前无法写入工程。');
    const current = session.getSnapshot().board?.nodes.find(item => item.id === node.id);
    if (!current || current.type !== 'generation' || current.jobId) return;
    const sources = generatorInputs(node);
    if (sources.media.length > (node.tool === 'animate3d' || node.tool === 'transcribe' ? 1 : 4)) throw new Error('请减少引用素材数量。');
    const signal = AbortSignal.timeout(60_000);
    const references = [];
    for (const source of sources.media) references.push(await boardReference(source, signal));
    if (!unlimitedDesktopAssets && references.reduce((size, item) => size + item.data.length * .75, 0) > boardReferenceLimit + 4) throw new Error('参考素材超过 12 MiB，请缩小文件后重试。');
    const id = operationId();
    submittingJobs.current.add(id);
    setGenerationStatus(previous => ({ ...previous, [node.id]: { state: 'submitting' } }));
    if (!updateGenerator(node.id, node) || !session.setGenerationJob(node.id, id)) { submittingJobs.current.delete(id); return; }
    try {
      await session.flush();
    } catch (cause) {
      submittingJobs.current.delete(id);
      session.setGenerationJob(node.id, undefined, id);
      throw cause;
    }
    try {
      const request = boardGenerationRequest({ ...node, provider }, id, references, sources.text.map(ref => ref.text));
      await api(path, { ...json('POST', request), signal });
    } catch (cause) {
      if (cause instanceof Error && (typeof cause.cause === 'number' && cause.cause < 500 || /^Error invoking remote method/.test(cause.message))) {
        session.setGenerationJob(node.id, undefined, id);
        setGenerationStatus(previous => ({ ...previous, [node.id]: { state: 'failed', message: describeError(cause) } }));
        throw cause;
      }
      // A timed-out submission can still be accepted by the provider. Resolve its job ID first.
    } finally {
      submittingJobs.current.delete(id); setRetryTick(value => value + 1);
    }
  }

  async function finishGeneration(node: WhiteboardGenerationNode, path: string, signal: AbortSignal) {
    const id = node.jobId!;
    const status = (state: GenerationStatus['state'], message?: string) => setGenerationStatus(previous => ({ ...previous, [node.id]: { state, message } }));
    try {
      status('running');
      const job = await pollBoardGeneration(path, id, signal);
      if (job.state === 'failed') {
        session.setGenerationJob(node.id, undefined, id);
        status('failed', job.message ?? '生成请求未完成，请检查主机网络和供应商任务记录。');
        return;
      }
      status('saving');
      const output = await readBoardGeneration(path, job, node.title || uiText(generatorItems[node.tool].name), Boolean(node.pixelLevel), signal);
      if (output.file.type === 'text/markdown') {
        const text = await output.file.text();
        const board = session.getSnapshot().board;
        if (!board?.nodes.some(item => item.id === node.id && item.type === 'generation' && item.jobId === id)) return;
        const width = 408, height = 280;
        const result: WhiteboardNode = { type: 'text', text, id: operationId(), width, height,
          ...boardSpace(board.nodes, boardNeighbors(board.nodes, [node.id], node), width, height) };
        session.setGenerationJob(node.id, undefined, id);
        session.change({ ...board, nodes: [...session.getSnapshot().board!.nodes, result],
          edges: [...board.edges, { id: operationId(), fromNode: node.id, fromSide: 'right', toNode: result.id, toSide: 'left' }] });
        setLastOutputs([result.id]);
      } else await trackWrite(storeOutputs([output], [node.id], signal, undefined, id));
      setGenerationStatus(previous => { const next = { ...previous }; delete next[node.id]; return next; });
    } catch (cause) {
      if (signal.aborted) return;
      const message = describeError(cause);
      if (cause instanceof Error && cause.cause === 404 || message.includes('生成任务已过期')) {
        session.setGenerationJob(node.id, undefined, id); status('failed', message);
      } else { pausedJobs.current.add(id); status('retry', message); }
    }
  }

  async function stopGeneration(node: WhiteboardGenerationNode) {
    const path = generationRoutes[node.tool === 'text' ? 'text' : 'default'];
    const id = node.jobId;
    if (!editable || !id || !path) return;
    try {
      const job = await api<{ state: string }>(path + '/' + id, { method: 'DELETE' });
      if (job.state === 'done') { retryGeneration(node); return; }
      watchingJobs.current.get(id)?.abort();
      pausedJobs.current.delete(id);
      session.setGenerationJob(node.id, undefined, id);
      setGenerationStatus(previous => ({ ...previous, [node.id]: { state: 'failed', message: '已停止等待生成。' } }));
    } catch (cause) { setFileError(describeError(cause)); }
  }

  function retryGeneration(node: WhiteboardGenerationNode) {
    if (!node.jobId) return;
    pausedJobs.current.delete(node.jobId); setRetryTick(value => value + 1);
  }

  async function storeOutputs(outputs: BoardOutput[], sourceIds: string[], signal: AbortSignal, columns?: number, jobId?: string) {
    const writer = liveSaveMedia.current;
    const source = session.getSnapshot().board;
    if (!writer || !source || !outputs.length) throw new Error('当前无法写入工程。');
    if (!unlimitedDesktopAssets && outputs.some(item => item.file.size > 24 * 1024 ** 2)) throw new Error('生成素材超过项目文件的 24 MiB 上限。');
    const operations = jobId ? [jobId] : outputOperations.current.get(outputs) ?? outputs.map(() => operationId());
    outputOperations.current.set(outputs, operations);
    const saved = await writer(outputs.map((item, index) => ({ file: item.file, operation: operations[index] })), asset.folder);
    signal.throwIfAborted();
    const board = session.getSnapshot().board;
    if (!board || jobId && !board.nodes.some(node => node.type === 'generation' && node.id === sourceIds[0] && node.jobId === jobId)) return;
    const layout = workflowOutputSizes(outputs, columns);
    const origin = boardSpace(board.nodes, boardNeighbors(board.nodes, sourceIds, { x: 0, y: 0 }), layout.width, layout.height);
    const nodes: WhiteboardFileNode[] = saved.map((item, index) => ({
      id: operationId(), type: 'file', assetId: item.assetId, versionId: item.versionId,
      file: [asset.folder, item.filename].filter(Boolean).join('/'), mime: outputs[index].file.type, pixel: outputs[index].pixel,
      ...layout.boxes[index], x: origin.x + layout.boxes[index].x, y: origin.y + layout.boxes[index].y,
    }));
    const known = new Set(board.nodes.map(node => node.id));
    const links = sourceIds.filter(id => known.has(id));
    const edges = links.flatMap(fromNode => (links.length === 1 ? nodes : nodes.slice(0, 1)).map(node => ({
      id: operationId(), fromNode, fromSide: 'right' as const, toNode: node.id, toSide: 'left' as const,
    })));
    if (jobId) session.setGenerationJob(sourceIds[0], undefined, jobId);
    session.change({ ...board, nodes: [...session.getSnapshot().board!.nodes, ...nodes], edges: [...board.edges, ...edges] });
    setLastOutputs(nodes.map(node => node.id));
    if (!jobId) setFocus({ ids: nodes.map(node => node.id), select: true });
  }

  function addNodes(files: FileContent[], point: FileInsertion) {
    const board = session.getSnapshot().board;
    if (!editable || !board || !files.length) return;
    const nodes = [...board.nodes];
    const target = point.generator && board.nodes.find(node => node.id === point.generator?.id && node.type === 'generation');
    if (point.generator && !target) return;
    const anchor = target ? { x: target.x - 310, y: target.y } : insertionOrigin(point, 250, 185);
    let { x, y } = target ? boardSpace(nodes, anchor, 250, 185) : anchor;
    for (const file of files) {
      while (nodes.some(node => Math.abs(node.x - x) < 20 && Math.abs(node.y - y) < 20)) { x += 32; y += 32; }
      nodes.push({ ...file, id: operationId(), type: 'file', x, y, width: 250, height: 185 });
    }
    const inserted = nodes.slice(board.nodes.length);
    const edges = target ? [...board.edges, ...inserted.map(node => ({ id: operationId(), fromNode: node.id, fromSide: 'right' as const,
      toNode: target.id, toSide: 'left' as const }))] : connectInsertion(board, point, inserted);
    const next = { ...board, nodes, edges };
    if (!unlimitedDesktopAssets && new Blob([JSON.stringify(next)]).size > maxWhiteboardBytes) throw new Error('这些附件会使白板超过 24 MiB。项目文件可从列表引用，无需内嵌。');
    session.change(next);
  }

  function projectFile(item: Asset, versionId = item.latest.id): FileContent {
    return { file: boardFilePath(item), mime: item.latest.mime, assetId: item.id, versionId };
  }

  async function readFiles(files: File[], point: FileInsertion) {
    const board = session.getSnapshot().board;
    if (!board || !files.length) return;
    const bytes = files.reduce((total, file) => total + 4 * Math.ceil(file.size / 3), 0);
    if (!unlimitedDesktopAssets && new Blob([JSON.stringify(board)]).size + bytes > maxWhiteboardBytes) throw new Error('这些附件会使白板超过 24 MiB。项目文件可从列表引用，无需内嵌。');
    const contents = await Promise.all(files.map(async file => {
      const mime = formatForFilename(file.name)?.[1] || file.type || 'application/octet-stream';
      if (point.generator?.type && !generatorAccepts(point.generator.type, mime)) throw new Error('当前生成服务不支持该参考文件格式。');
      const { data } = await encodeAttachment({ id: '', file });
      return { file: file.name, mime, data };
    }));
    addNodes(contents, point);
  }

  function attachFiles(files: File[], point: FileInsertion) {
    if (!editable || !files.length) return;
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

  function openImage(node: BoardFile, readOnly: boolean) {
    const source = sourceFor(node);
    if (!source.mime.startsWith('image/') || !source.url && source.data === undefined) return false;
    setMediaIntent({ tool: 'preview', sources: [source], readOnly });
    return true;
  }

  function handleTool(tool: BoardMediaTool, media: BoardMedia[]) {
    if (tool === 'ai-cutout') { addGenerator('image', { x: 0, y: 0 }, media, true); setMediaIntent(undefined); }
    else setMediaIntent({ tool, sources: media, readOnly: !editable || !saveMedia });
  }

  function addReference(node: WhiteboardGenerationNode) {
    setPicker({ x: node.x - 300, y: node.y, generator: { id: node.id, type: node.tool } });
  }

  function removeReferences(ids: string[], target: string) {
    const board = session.getSnapshot().board;
    if (!editable || !board) return;
    const sources = new Set(ids);
    session.change({ ...board, edges: board.edges.filter(edge => edge.toNode !== target || !sources.has(edge.fromNode)) });
  }

  function expandSelection(nodes: WhiteboardNode[]) {
    const included = new Map(nodes.map(node => [node.id, node]));
    for (const node of nodes) if (node.type === 'group') {
      for (const child of session.getSnapshot().board?.nodes ?? []) if (groupContains(node, child)) included.set(child.id, child);
    }
    return [...included.values()];
  }

  const readAgentSelection = useCallback(async (selections: WhiteboardNode[], signal?: AbortSignal): Promise<WhiteboardAgentSelection> => {
    const references: Reference[] = [], attachments: DraftAttachment[] = [];
    for (const node of selections) if (node.type === 'file') {
      signal?.throwIfAborted();
      const item = assetFor(node);
      const source = sourceFor(node);
      if (item) references.push({ assetId: item.id, versionId: node.versionId ?? item.latest.id });
      else if (source.data !== undefined) {
        const rasterize = source.mime.startsWith('image/') && !imageMimes.includes(source.mime);
        const blob = rasterize ? await pixelsBlob(await boardImage(source, signal)) : await boardMediaBlob(source, signal);
        const file = new File([blob], rasterize ? source.name.replace(/\.[^.]+$/, '.png') : source.name, { type: blob.type });
        attachments.push({ id: operationId(), file, whiteboardSource: JSON.stringify([asset.id, node.id]) });
      }
    }
    const texts = selections.flatMap(node => node.type === 'text' && node.text.trim() ? [node] : []);
    const text = texts.map(node => node.text).join('\n\n').slice(0, 20_000);
    if (text) attachments.push({ id: operationId(), file: new File([text], uiText('白板选区') + '.md', { type: 'text/markdown' }),
      whiteboardSource: JSON.stringify([asset.id, texts.map(node => node.id), text]) });
    return { references, attachments };
  }, [asset.id, assetFor, sourceFor]);

  useLayoutEffect(() => {
    if (!editable || !onAgentSelection) return;
    const controller = new AbortController();
    const hasContext = agentSelection.some(node => node.type === 'file' || node.type === 'text' && node.text.trim());
    onAgentSelection(asset.id, hasContext ? readAgentSelection(agentSelection, controller.signal) : undefined, controller.signal);
    return () => {
      controller.abort();
      onAgentSelection(asset.id, undefined, controller.signal);
    };
  }, [agentSelection, asset.id, editable, onAgentSelection, readAgentSelection]);

  async function attachSelection(selections: WhiteboardNode[]) {
    try {
      const selection = await readAgentSelection(selections);
      if (selection.references.length || selection.attachments.length) await sendToAgent?.(selection);
      setFileError('');
    } catch (cause) { setFileError(describeError(cause)); }
  }

  const supportedReferenceAssets = picker?.generator ? assets.filter(item => generatorAccepts(picker.generator!.type, item.latest.mime))
    : picker?.notes ? assets.filter(item => item.latest.mime === 'text/markdown') : assets;
  return <section className="wb-pane" aria-label={asset.latest.filename} onKeyDownCapture={e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault(); e.stopPropagation();
      if (editable) void flush().catch(() => {});
    }
  }}>
    {state.board ? <WhiteboardEditor board={state.board} onChange={session.change} readOnly={!editable} desktopPresentation={desktopPresentation}
      undo={session.canUndo ? session.undo : undefined} redo={session.canRedo ? session.redo : undefined}
      onSelectionChange={editable && sendToAgent ? nodes => setAgentSelection(expandSelection(nodes)) : undefined}
      onAddFiles={setPicker} onDropFiles={dropFiles} openFile={openImage} focus={focus}
      onTemplates={editable || desktopPresentation ? setTemplatePoint : undefined}
      generationActions={generationActions} onCreateGeneration={generationPath ? addGenerator : undefined}
      renderCreation={generationPath || desktopPresentation ? point => <BoardToolMenu label="生成素材" icon="spark" items={
        generationActions.map(({ tool, name, icon }) => ({ label: name, icon, choose: () => addGenerator(tool, point) }))} /> : undefined}
      renderSelection={nodes => {
        const media = nodes.flatMap(node => node.type === 'file' ? [sourceFor(node)] : [])
          .filter(source => (source.url || source.data !== undefined) && /^(image\/(?:png|jpeg|gif|webp|avif|bmp)$|video\/|audio\/|model\/gltf-binary$)/.test(source.mime));
        const canAttach = !!sendToAgent && nodes.some(node => node.type === 'file' || node.type === 'text' || node.type === 'group');
        if (!media.length && !canAttach) return;
        return <div className="wb-selection-extended">
          {media.length > 0 && saveMedia && <BoardSelectionTools media={media} onTool={handleTool} canGenerate={Boolean(generationPath)}
            onGenerate={(tool, sources) => addGenerator(tool, { x: 0, y: 0 }, sources)} />}
          {canAttach && <button type="button" className="tool-trigger" onClick={() => void attachSelection(expandSelection(nodes))}><Icon name="chat" /><span>{uiText('添加到 Agent')}</span></button>}
        </div>;
      }}
      renderGeneration={(node, selected, readOnly) => {
        const inputs = generatorInputs(node);
        return <BoardGenerationCard node={node} references={inputs.media} textReferences={inputs.text} selected={selected}
          readOnly={readOnly || !generationPath} status={generationStatus[node.id]} change={prompt => updateGenerator(node.id, { prompt }, 'prompt:' + node.id)}
          modelCatalog={catalogFor(node.tool)} selectModel={provider => updateGenerator(node.id, { provider })}
          add={() => addReference(node)} remove={ids => removeReferences(ids, node.id)} configure={() => setConfiguring(node.id)}
          retry={() => retryGeneration(node)} stop={() => void stopGeneration(node)} />;
      }}
      renderFile={(node, readOnly, selected) => <WhiteboardFileCard node={node} selected={selected} locateAsset={locateAsset} openAsset={openAsset}
        asset={assetFor(node)} onPreview={() => openImage(node, readOnly || !saveMedia)} />} />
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
        : reading ? uiText("正在读取附件…") : state.phase === 'loading' ? null : !editable && !desktopPresentation ? uiText(readOnlyMessage || '只读')
        : state.phase === 'saved' ? <><Icon name="check" />{uiText("已保存")}</> : state.phase === 'saving' ? uiText("正在保存…") : uiText("待保存")}
      {!fileError && lastOutputs.length > 0 && <button type="button" className="wb-locate-output" onClick={() => {
        setFocus({ ids: lastOutputs, select: true }); setLastOutputs([]);
      }}><Icon name="folderLocate" />{uiText('定位结果')}</button>}
    </div>
    {editable && picker && <WhiteboardFilePicker assets={supportedReferenceAssets} onClose={() => setPicker(null)}
      onAsset={item => {
        try { addNodes([projectFile(item)], picker); setFileError(''); } catch (cause) { setFileError(describeError(cause)); }
        setPicker(null);
      }} onLocal={() => { insertion.current = picker; setPicker(null); fileInput.current?.click(); }} />}
    {(editable || desktopPresentation) && templatePoint && state.board && <WhiteboardTemplatePicker close={() => setTemplatePoint(null)} apply={editable ? async (template, density, presets) => {
      const result = await createWhiteboardTemplate(template, density, presets, { x: 0, y: 0 });
      const board = session.getSnapshot().board;
      const group = result.nodes[0];
      if (!board || !group) return;
      const placement = boardSpace(board.nodes, { x: templatePoint.x - group.width / 2, y: templatePoint.y - 172 }, group.width, group.height);
      const nodes = result.nodes.map(node => ({ ...node, x: node.x + placement.x, y: node.y + placement.y }));
      const next = { ...board, nodes: [...board.nodes, ...nodes], edges: [...board.edges, ...result.edges] };
      if (!unlimitedDesktopAssets && new Blob([JSON.stringify(next)]).size > maxWhiteboardBytes) throw new Error('这些附件会使白板超过 24 MiB。项目文件可从列表引用，无需内嵌。');
      session.change(next);
      setFocus({ ids: nodes.slice(1, Math.min(nodes.length, template.id === 'effects' || template.id === 'animation' ? 5 : 4)).map(node => node.id), select: false });
    } : undefined} />}
    {mediaIntent && <BoardMediaDialog key={mediaIntent.tool} {...mediaIntent} close={() => setMediaIntent(undefined)}
      changeTool={tool => handleTool(tool, mediaIntent.sources)}
      save={(outputs, sources, signal, columns, operation) => {
        if (operation) outputOperations.current.set(outputs, [operation]);
        return trackWrite(storeOutputs(outputs, sources.map(source => source.id), signal, columns));
      }} />}
    {editable && generationPath && configuringNode && <BoardGenerationDialog key={configuringNode.id} node={configuringNode}
      path={generationRoutes[configuringNode.tool === 'text' ? 'text' : 'default'] ?? generationPath} modelCatalog={catalogFor(configuringNode.tool)}
      references={generatorInputs(configuringNode).media} hasText={generatorInputs(configuringNode).text.length > 0}
      close={() => setConfiguring(undefined)} submit={beginGeneration} settings={settings} />}
    <input ref={fileInput} type="file" multiple hidden aria-label={uiText("添加本机文件到白板")}
      onChange={e => { attachFiles(Array.from(e.target.files ?? []), insertion.current); e.target.value = ''; }} />
  </section>;
}

function generatorAccepts(tool: string, mime: string) {
  if (tool === 'animate3d') return mime === 'model/gltf-binary';
  if (tool === 'transcribe') return mime.startsWith('audio/');
  return ['image', 'video', 'model3d'].includes(tool) && /^image\/(png|jpeg|webp|gif|avif|bmp)$/.test(mime);
}
