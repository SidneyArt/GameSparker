import { blenderFileFormats } from '../shared/contracts.ts';
import type { AgentOutput, AgentRun, Asset, BlenderFileFormat, BlenderModel, Candidate, HtmlGame, ImageGeneration, Reference } from '../shared/contracts.ts';
import { formatForFilename } from '../shared/media.ts';
import { groupAgentOutputs } from './agent-output-cards.ts';

interface ResourceMatch { filename: string; sha256: string; saved?: Reference }
interface SavedResource { ref: Reference; filename: string; folder?: string; mime: string }
export type PendingResultFile = { key: string; outputId?: string; filename: string } & (
  { kind: 'file'; output: Extract<AgentOutput, { kind: 'file' }> } |
  { kind: 'image'; image: Candidate; generation?: ImageGeneration } |
  { kind: 'game'; game: HtmlGame } |
  { kind: 'model'; model: BlenderModel; format: BlenderFileFormat }
);

export function savedResultFile(run: AgentRun, file: PendingResultFile) {
  const output = file.outputId && run.outputs?.find(item => item.id === file.outputId);
  if (output) {
    if (output.kind === 'model') return file.kind === 'model' ? output.model.saved?.[file.format] : undefined;
    if (output.kind === 'game') return output.game.saved;
    if (output.kind === 'image') return output.image.saved;
    return output.file.saved;
  }
  if (file.outputId) return undefined;
  if (file.kind === 'model') return run.blenderModel?.saved?.[file.format];
  if (file.kind === 'game') return run.htmlGame?.saved;
  if (file.kind === 'image') return run.candidate?.saved;
}
interface AgentLibraryIndex {
  byId: ReadonlyMap<string, Asset>;
  byContent: ReadonlyMap<string, readonly Asset[]>;
}
const libraryIndexes = new WeakMap<readonly Asset[], AgentLibraryIndex>();
const resourceKey = (filename: string, sha256: string) => JSON.stringify([filename.normalize('NFC'), sha256]);

export function indexAgentLibrary(assets: readonly Asset[]): AgentLibraryIndex {
  const cached = libraryIndexes.get(assets);
  if (cached) return cached;
  const byId = new Map<string, Asset>();
  const byContent = new Map<string, Asset[]>();
  for (const asset of assets) {
    byId.set(asset.id, asset);
    const key = resourceKey(asset.latest.filename, asset.latest.sha256);
    const matches = byContent.get(key);
    if (matches) matches.push(asset);
    else byContent.set(key, [asset]);
  }
  const index = { byId, byContent };
  libraryIndexes.set(assets, index);
  return index;
}

function lookup(index: AgentLibraryIndex, file: ResourceMatch, folder?: string): SavedResource | undefined {
  if (file.saved) {
    const asset = index.byId.get(file.saved.assetId);
    const savedVersion = asset?.latest.id === file.saved.versionId ? asset.latest : undefined;
    return { ref: file.saved, folder: asset?.folder ?? folder, filename: savedVersion?.filename ?? file.filename,
      mime: savedVersion?.mime ?? formatForFilename(file.filename)?.[1] ?? '' };
  }
  const matches = index.byContent.get(resourceKey(file.filename, file.sha256)) ?? [];
  const known = folder === undefined ? matches : matches.filter(asset => asset.folder === folder);
  if (known.length !== 1) return undefined;
  const asset = known[0];
  return { ref: { assetId: asset.id, versionId: asset.latest.id }, folder: asset.folder, filename: asset.latest.filename, mime: asset.latest.mime };
}

export function agentLibraryResults(run: Pick<AgentRun, 'id' | 'status' | 'outputs' | 'candidate' | 'htmlGame' | 'blenderModel' | 'imageGeneration'>,
  index: AgentLibraryIndex) {
  const saved = new Map<string, { file: SavedResource; position: number }>();
  const positions = new Map(run.outputs?.map((output, position) => [output.id, position]));
  const pending: PendingResultFile[] = [];
  const modelExports: { model: BlenderModel; outputId?: string; saveError?: string }[] = [];
  const remember = (file: ResourceMatch, folder?: string, outputId?: string) => {
    const match = lookup(index, file, folder);
    if (!match) return undefined;
    const { assetId, versionId } = match.ref;
    const previous = saved.get(assetId);
    const position = outputId ? positions.get(outputId) ?? -1 : -1;
    const latest = index.byId.get(assetId)?.latest.id;
    // Grouped game cards can visit older submissions out of order.
    if (!previous || versionId === latest || (previous.file.ref.versionId !== latest && position >= previous.position)) {
      saved.set(assetId, { file: match, position });
    }
    return match.ref;
  };

  function candidateImage(image: Candidate, generation?: ImageGeneration, outputId?: string, folder?: string) {
    const filename = image.filename ?? `candidate_${run.id.slice(0, 8)}.png`;
    if (remember({ ...image, filename }, folder, outputId)) return false;
    pending.push({ kind: 'image', key: outputId ?? 'image', outputId, filename, image, generation });
    return true;
  }

  function candidateGame(game: HtmlGame, outputId?: string, folder?: string) {
    if (remember(game, folder, outputId)) return false;
    pending.push({ kind: 'game', key: outputId ?? 'game', outputId, filename: game.filename, game });
    return true;
  }

  function candidateModel(model: BlenderModel, outputId?: string, save?: AgentOutput['librarySave']) {
    const stem = model.filename.replace(/\.glb$/i, '');
    const refs = Object.fromEntries(blenderFileFormats.flatMap(format => {
      const sha256 = format === 'glb' ? model.sha256 : format === 'blend' ? model.blendSha256 : model.fbx?.sha256;
      const known = model.saved?.[format];
      if (!sha256 && !known) return [];
      const filename = stem + '.' + format;
      const ref = remember({ filename, sha256: sha256 ?? '', saved: known }, save?.folder, outputId);
      if (!ref && (!save || save.error)) pending.push({ kind: 'model', key: (outputId ?? 'model') + ':' + format,
        outputId, filename, format, model });
      return ref ? [[format, ref]] : [];
    })) as BlenderModel['saved'];
    if (!Object.keys(refs ?? {}).length) return true;
    if (blenderFileFormats.some(format => !refs?.[format])) {
      modelExports.push({ model: { ...model, saved: refs }, outputId, saveError: save?.error });
    }
    return false;
  }

  const candidates = groupAgentOutputs(run.outputs).filter(card => {
    const { output } = card;
    const folder = output.librarySave?.folder;
    switch (output.kind) {
      case 'file':
        if (remember(output.file, folder, output.id)) return false;
        pending.push({ kind: 'file', key: output.id, outputId: output.id, filename: output.file.filename, output });
        return true;
      case 'image': return candidateImage(output.image, output.generation, output.id, folder);
      case 'game': {
        card.earlierGames = card.earlierGames?.filter(game => !remember(game.game, game.librarySave?.folder, game.id));
        return candidateGame(output.game, output.id, folder);
      }
      case 'model': return candidateModel(output.model, output.id, output.librarySave);
    }
  });

  const image = run.candidate && candidateImage(run.candidate, run.imageGeneration ?? undefined, undefined, run.candidate.librarySave?.folder) ? run.candidate : undefined;
  const game = run.htmlGame && candidateGame(run.htmlGame) ? run.htmlGame : undefined;
  const model = run.blenderModel && candidateModel(run.blenderModel) ? run.blenderModel : undefined;
  const finalized = run.status === 'succeeded' && saved.size > 0;
  const exportsByAsset = new Map<string, typeof modelExports[number]>();
  for (const entry of modelExports) {
    const ref = entry.model.saved?.glb ?? entry.model.saved?.blend ?? entry.model.saved?.fbx;
    if (ref && saved.get(ref.assetId)?.file.ref.versionId === ref.versionId) exportsByAsset.set(ref.assetId, entry);
  }
  return { saved: [...saved.values()].map(({ file }) => file), modelExports: [...exportsByAsset.values()],
    candidates, image, game, model, pending, finalized };
}
