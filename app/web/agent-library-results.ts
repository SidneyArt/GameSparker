import { blenderFileFormats } from '../shared/contracts.ts';
import type { AgentOutput, AgentRun, Asset, BlenderModel, Candidate, HtmlGame, Reference } from '../shared/contracts.ts';
import { formatForFilename } from '../shared/media.ts';
import { groupAgentOutputs } from './agent-output-cards.ts';

interface ResourceMatch { filename: string; sha256: string; saved?: Reference }
interface SavedResource { ref: Reference; filename: string; folder?: string; mime: string }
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

export function agentLibraryResults(run: Pick<AgentRun, 'id' | 'outputs' | 'candidate' | 'htmlGame' | 'blenderModel'>,
  index: AgentLibraryIndex) {
  const saved = new Map<string, SavedResource>();
  const modelExports: { model: BlenderModel; outputId?: string; saveError?: string }[] = [];
  const remember = (file: ResourceMatch, folder?: string) => {
    const match = lookup(index, file, folder);
    if (match) saved.set(match.ref.versionId, match);
    return match?.ref;
  };

  function candidateImage(image: Candidate, folder?: string) {
    return !remember({ ...image, filename: image.filename ?? `candidate_${run.id.slice(0, 8)}.png` }, folder);
  }

  function candidateGame(game: HtmlGame, folder?: string) {
    return !remember(game, folder);
  }

  function candidateModel(model: BlenderModel, outputId?: string, save?: AgentOutput['librarySave']) {
    const stem = model.filename.replace(/\.glb$/i, '');
    const refs = Object.fromEntries(blenderFileFormats.flatMap(format => {
      const sha256 = format === 'glb' ? model.sha256 : format === 'blend' ? model.blendSha256 : model.fbx?.sha256;
      const known = model.saved?.[format];
      if (!sha256 && !known) return [];
      const ref = remember({ filename: stem + '.' + format, sha256: sha256 ?? '', saved: known }, save?.folder);
      return ref ? [[format, ref]] : [];
    })) as BlenderModel['saved'];
    if (!Object.keys(refs ?? {}).length) return true;
    if ((!save || save.error) && blenderFileFormats.some(format => !refs?.[format])) {
      modelExports.push({ model: { ...model, saved: refs }, outputId, saveError: save?.error });
    }
    return false;
  }

  const candidates = groupAgentOutputs(run.outputs).filter(card => {
    const { output } = card;
    const folder = output.librarySave?.folder;
    switch (output.kind) {
      case 'file': return !remember(output.file, folder);
      case 'image': return candidateImage(output.image, folder);
      case 'game': {
        card.earlierGames = card.earlierGames?.filter(game => candidateGame(game.game, game.librarySave?.folder));
        return candidateGame(output.game, folder);
      }
      case 'model': return candidateModel(output.model, output.id, output.librarySave);
    }
  });

  const image = run.candidate && candidateImage(run.candidate, run.candidate.librarySave?.folder) ? run.candidate : undefined;
  const game = run.htmlGame && candidateGame(run.htmlGame) ? run.htmlGame : undefined;
  const model = run.blenderModel && candidateModel(run.blenderModel) ? run.blenderModel : undefined;
  return { saved: [...saved.values()], modelExports, candidates, image, game, model };
}
