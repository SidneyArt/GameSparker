import type { AgentRun, Asset, Reference, Version } from '../shared/contracts.ts';
import { blenderFileFormats } from '../shared/contracts.ts';
import { formatForFilename } from '../shared/media.ts';

export interface AgentSavedResult {
  ref: Reference;
  filename: string;
  folder?: string;
  mime: string;
  version?: Version;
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

export function agentLibraryResults(run: Pick<AgentRun, 'id' | 'outputs' | 'savedAssets' | 'candidate' | 'htmlGame' | 'blenderModel'>,
  index: AgentLibraryIndex) {
  const saved = new Map<string, AgentSavedResult>();
  const failures = new Map<string, { filename: string; error: string }>();

  function remember(filename: string, digest?: string, ref?: Reference, folder?: string, mime = formatForFilename(filename)?.[1] ?? '') {
    if (!ref && digest) {
      const matches = index.byContent.get(resourceKey(filename, digest)) ?? [];
      const known = folder === undefined ? matches : matches.filter(asset => asset.folder === folder);
      if (known.length === 1) ref = { assetId: known[0].id, versionId: known[0].latest.id };
    }
    if (!ref) return;
    const asset = index.byId.get(ref.assetId);
    const version = asset?.latest.id === ref.versionId ? asset.latest : undefined;
    const previous = saved.get(ref.assetId);
    if (previous?.version && !version) return;
    saved.set(ref.assetId, { ref, filename: version?.filename ?? filename, folder: asset?.folder ?? folder, mime: version?.mime ?? mime, version });
  }

  function rememberModel(model: NonNullable<AgentRun['blenderModel']>, folder?: string, filename?: string) {
    const stem = (filename ?? model.filename).replace(/\.(?:glb|blend)$/i, '');
    for (const format of blenderFileFormats) {
      const hash = format === 'glb' ? model.sha256 : format === 'blend' ? model.blendSha256 : model.fbx?.sha256;
      if (hash || model.saved?.[format]) remember(stem + '.' + format, hash, model.saved?.[format], folder);
    }
  }

  const fail = (filename: string, error?: string, folder?: string) => {
    const key = JSON.stringify([folder, filename]);
    if (error) failures.set(key, { filename, error });
    else failures.delete(key);
  };

  for (const output of run.outputs ?? []) {
    const { folder, filename, error } = output.librarySave ?? {};
    if (output.kind === 'model') {
      if (!output.temporary || output.model.saved) rememberModel(output.model, folder, filename);
      fail(filename ?? output.model.filename, error, folder);
      continue;
    }
    const file = output.kind === 'file' ? output.file : output.kind === 'game' ? output.game : output.image;
    const name = filename ?? file.filename ?? '图像-' + run.id.slice(0, 8) + '.png';
    if (!output.temporary || file.saved) remember(name, file.sha256, file.saved, folder);
    fail(name, error, folder);
  }

  if (run.candidate) {
    const { sha256, saved, librarySave } = run.candidate;
    const name = librarySave?.filename ?? run.candidate.filename ?? 'candidate_' + run.id.slice(0, 8) + '.png';
    remember(name, sha256, saved, librarySave?.folder);
    fail(name, librarySave?.error, librarySave?.folder);
  }
  if (run.htmlGame) remember(run.htmlGame.filename, run.htmlGame.sha256, run.htmlGame.saved);
  if (run.blenderModel) rememberModel(run.blenderModel);
  for (const { assetId, versionId, filename, folder, mime } of run.savedAssets ?? []) {
    remember(filename, undefined, { assetId, versionId }, folder, mime);
  }
  return { saved: [...saved.values()], failures: [...failures.values()] };
}
