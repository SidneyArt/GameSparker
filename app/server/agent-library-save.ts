import { extname, posix } from 'node:path';
import type pg from 'pg';
import type { AgentLibrarySave, AgentOutput, BlenderSavedFiles, Reference } from '../shared/contracts.ts';
import { formatForFilename, mediaKind } from '../shared/media.ts';
import { maxProjectPath, validProjectNamePart } from '../shared/project-paths.ts';
import { outputDirectory, readOutputFile } from './agent-outputs.ts';
import { AppError } from './config.ts';
import { transaction } from './database.ts';
import { sha256, type FileObjects } from './files.ts';
import { folderPath, saveAsset, type Upload } from './library.ts';
import { copyCandidateNotes } from './visual-annotations.ts';

export interface LibrarySaveRequest { folder?: string; filename?: string }
export interface LibrarySaveTarget { folder: string; filename: string }

const writeVerb = /保存|另存|存入|存到|写入|写到|放进|放到|放在|导出|归档|\bsave\b|\bexport\b|\bput\b/i;
const library = /(?:资源库|资产库|(?:工程|项目)(?:的)?目录|(?:asset|project) library|project directory)/i;
const previewOnly = /(?:不要|不用|无需|不需要|别|暂不|禁止)[^，。！？!?；;\n]{0,32}(?:保存|另存|存到|存入|入库|写入|写到|放进|放到|放在|导出)|(?:只|仅)\s*(?:给我|要)?\s*预览|(?:等|经|由)我确认|\b(?:don't|do not|never)\s+(?:(?:auto[ -]?|automatically )?(?:save|export|put))\b|\bpreview only\b|\bafter (?:my|I) confirm/i;

export function requestedLibrarySaves(prompt: string): LibrarySaveRequest[] {
  if (previewOnly.test(prompt)) return [];
  const result: LibrarySaveRequest[] = [];
  for (const clause of prompt.normalize('NFC').split(/[，。！？!?；;\n]/u)) {
    const verb = writeVerb.exec(clause);
    if (!verb || /(?:怎么|如何|是否|能否|能不能|可不可以|能保存|例如|示例|如果|假如|已经|刚才已|\bhow\b|\bwhether\b)/i.test(clause.slice(0, verb.index))) continue;
    const tail = clause.slice(verb.index + verb[0].length);
    const target = library.exec(tail);
    const after = target
      ? tail.slice(target.index + target[0].length).trim().replace(/^(?:里的?|中的?|下面的?|下的?|内的?|的|under\b|in\b)\s*/i, '')
      : tail.trim().replace(/^(?:入|到|进|在|至|to\b|into\b|in\b)\s*/i, '');
    if (!target && (!/^(?:入|到|进|在|至|to\b|into\b|in\b)/i.test(tail.trim()) && !/(?:入|到|进|在)$/.test(verb[0])
      || !/[\\/]|(?:目录|文件夹)\s*(?:下面|下|里面|里|中)?\s*$/.test(after))) continue;
    if (/^(?:根目录|root(?: directory)?\b)/i.test(after)) {
      result.push({ folder: '' });
      continue;
    }
    if (target && (!after || /^(?:合理|合适|适合|适当|对应|对应的|你选|你定|后|即可|就行|suitable\b|appropriate\b)/i.test(after))) {
      result.push({});
      continue;
    }
    const quoted = /^(?:`([^`]+)`|“([^”]+)”|「([^」]+)」|"([^"]+)")/.exec(after);
    const path = (quoted ? quoted.slice(1).find(Boolean) : /^[^\s，。；;]+/.exec(after)?.[0])
      ?.replaceAll('\\', '/').replace(/(?:目录|文件夹)(?:下面|下|里面|里|中)?$/, '').replace(/\/+$/, '');
    if (!path) continue;
    const parts = path.split('/');
    const name = parts.at(-1)!;
    if (!folderPath.safeParse(path).success) continue;
    result.push(extname(name) && formatForFilename(name) ? { folder: parts.slice(0, -1).join('/'), filename: name } : { folder: path });
  }
  return result;
}

export function outputFilename(output: AgentOutput) {
  if (output.kind === 'file') return output.file.filename;
  if (output.kind === 'game') return output.game.filename;
  if (output.kind === 'model') return output.model.filename;
  return output.image.filename ?? '候选图.png';
}

function fitsFormat(filename: string, source: string, model: boolean) {
  const mime = formatForFilename(filename)?.[1];
  return Boolean(mime && mime === formatForFilename(source)?.[1] || model && /\.blend$/i.test(filename));
}

export function resolveLibrarySave(requests: LibrarySaveRequest[], source: string, model = false,
  chosen?: { folder: string; filename?: string }, onlyResult = false): LibrarySaveTarget | undefined {
  const fallbackFolder = ({
    image: 'images', model: 'models', markdown: 'docs', html: 'games', audio: 'audio', video: 'video', whiteboard: 'docs',
  } as Record<string, string>)[mediaKind(formatForFilename(source)?.[1] ?? '') ?? ''] ?? '';
  const choices = requests.flatMap(request => {
    const folder = chosen?.folder ?? request.folder ?? fallbackFolder;
    const filename = chosen?.filename ?? request.filename ?? source;
    if (request.folder !== undefined && request.folder !== folder || request.filename && request.filename !== filename) return [];
    if (!chosen && request.filename && !onlyResult && request.filename !== source) return [];
    if (!folderPath.safeParse(folder).success || !validProjectNamePart(filename) || filename.length > 230
      || [folder, filename].filter(Boolean).join('/').length > maxProjectPath || !fitsFormat(filename, source, model)) return [];
    return [{ folder, filename }];
  });
  const first = choices[0];
  if (first && choices.every(choice => choice.folder === first.folder && choice.filename === first.filename)) return first;
}

export interface LibraryPublishScope {
  projectId: string;
  actor: string;
  runId: string;
  writeDesktop?: Upload['writeDesktop'];
}

function operationId(scope: LibraryPublishScope, outputId: string | undefined, format: string) {
  // Stable across retries, including when a Blender preview and source are saved separately.
  return sha256(JSON.stringify(['agent-library-save', scope.runId, outputId, format])).slice(0, 32);
}

async function writeLibraryFile(pool: pg.Pool, files: FileObjects, scope: LibraryPublishScope, target: LibrarySaveTarget,
  bytes: Buffer, format: string, kind: AgentOutput['kind'], outputId?: string) {
  const ref = await saveAsset(pool, files, { projectId: scope.projectId, actor: scope.actor,
    ...target, bytes, operationId: operationId(scope, outputId, format), reuseExactPath: true,
    provenance: { runId: scope.runId, ...(outputId && { outputId }) }, writeDesktop: scope.writeDesktop });
  await transaction(pool, db => copyCandidateNotes(db, scope.runId, ref.versionId, kind, outputId));
  return ref;
}

function errorText(cause: unknown) {
  return cause instanceof AppError ? cause.message : '无法完成自动保存，请重试或从候选卡片保存。';
}

export async function publishLibraryOutput(pool: pg.Pool, files: FileObjects, scope: LibraryPublishScope,
  directory: string, output: AgentOutput, target: LibrarySaveTarget, signal: AbortSignal,
  onlyModelFormat = false): Promise<AgentOutput> {
  const stage = outputDirectory(directory, output.id);
  const librarySave: AgentLibrarySave = { folder: target.folder };
  try {
    signal.throwIfAborted();
    if (output.kind === 'model') {
      const stem = posix.basename(target.filename, extname(target.filename));
      const formats = /\.blend$/i.test(target.filename) ? ['blend'] as const : onlyModelFormat ? ['glb'] as const : ['glb', 'blend'] as const;
      const saved: BlenderSavedFiles = { ...output.model.saved };
      const failures: string[] = [];
      for (const format of formats) {
        if (saved[format]) continue;
        signal.throwIfAborted();
        const filename = format === 'glb' ? target.filename : stem + '.blend';
        const digest = format === 'glb' ? output.model.sha256 : output.model.blendSha256;
        try {
          const bytes = await readOutputFile(stage, 'model.' + format, digest);
          saved[format] = await writeLibraryFile(pool, files, scope, { ...target, filename }, bytes, format, 'model', output.id);
        } catch (cause) {
          failures.push(filename + ' · ' + errorText(cause));
        }
      }
      if (failures.length) librarySave.error = failures.join(' ');
      const filename = Object.keys(saved).length ? stem + '.glb' : output.model.filename;
      return { ...output, librarySave, model: { ...output.model, filename, saved } };
    }
    const [data, stagedName] = output.kind === 'file' ? [output.file, 'file']
      : output.kind === 'game' ? [output.game, 'game.html'] : [output.image, 'candidate.png'];
    if (data.saved) return output;
    const bytes = await readOutputFile(stage, stagedName, data.sha256);
    const saved = await writeLibraryFile(pool, files, scope, target, bytes, output.kind, output.kind, output.id);
    if (output.kind === 'file') return { ...output, librarySave, file: { ...output.file, saved, filename: target.filename } };
    if (output.kind === 'game') return { ...output, librarySave, game: { ...output.game, saved, filename: target.filename } };
    return { ...output, librarySave, image: { ...output.image, saved, filename: target.filename } };
  } catch (cause) {
    signal.throwIfAborted();
    return { ...output, librarySave: { ...librarySave, error: errorText(cause) } };
  }
}

export async function publishLegacyImage(pool: pg.Pool, files: FileObjects, scope: LibraryPublishScope,
  directory: string, digest: string, target: LibrarySaveTarget): Promise<{ saved?: Reference; librarySave: AgentLibrarySave }> {
  const librarySave: AgentLibrarySave = { folder: target.folder };
  try {
    const bytes = await readOutputFile(directory, 'candidate.png', digest);
    return { saved: await writeLibraryFile(pool, files, scope, target, bytes, 'image', 'image'), librarySave };
  } catch (cause) {
    return { librarySave: { ...librarySave, error: errorText(cause) } };
  }
}
