import { extname, posix } from 'node:path';
import type pg from 'pg';
import sharp from 'sharp';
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
export interface LibrarySaveTarget { folder: string; filename: string; base?: Reference; numberOnConflict?: boolean }

const writeVerb = /保存|另存|存入|存到|写入|写到|放进|放到|放在|导出|归档|\bsave\b|\bexport\b|\bput\b/i;
const library = /(?:资源库|资产库|(?:工程|项目)(?:的)?目录|(?:asset|project) library|project directory)/i;
const previewOnly = /(?:不要|不用|无需|不需要|别|暂不|禁止)[^，。！？!?；;\n]{0,32}(?:保存|另存|存到|存入|入库|写入|写到|放进|放到|放在|导出)|(?:只|仅)\s*(?:给我|要)?\s*预览|(?:等|经|由)我确认|\b(?:don't|do not|never)\s+(?:(?:auto[ -]?|automatically )?(?:save|export|put))\b|\bpreview only\b|\bafter (?:my|I) confirm/i;

const overwriteVerb = /覆[盖写]|替[换掉]|换(?:掉|成)|写回|更新|改写|改成|取代|\b(?:overwrite|replace|update|supersede|substitute)\b|\bwrite\b.+\bback\b|\bmake\b.+\bthe new\b/i;
const noReplace = /(?:不要|不用|不许|禁止|(?<!能)不能|别|避免|无需)[^，。！？!?；;\n]{0,12}(?:覆[盖写]|替[换掉]|写回|更新)|\b(?:do not|don't|never|without)\s+(?:overwrit|replac|updat)/i;
const newFile = /(?:另存|保存|存)为?新文件|新建文件|另存(?:一份|为)|\bas (?:a )?new files?\b/i;
const fileClauses = (prompt: string) => prompt.split(/[，,。！？!?；;\n]|但(?:是)?|\bbut\b/iu);
function readOnly(clause: string) {
  if (previewOnly.test(clause) || /(?:只|仅)(?:要|需)?(?:看|预览)|先(?:给我)?看(?:看)?|\b(?:just show|only preview)\b/i.test(clause)) return true;
  if (/怎么|如何|请[问教]|想(?:知道|了解)|是否支持|支持.{0,80}[吗么]|能(?:否|不能)做到|解释|告诉我|\b(?:how (?:can|do)|is it possible|whether)\b/i.test(clause)) return true;
  const delegated = /帮我|替我|帮忙|请|麻烦|劳烦/.test(clause);
  return !delegated && /是否|能否|能不能|可不可以|[吗么]\s*$/.test(clause);
}
const withoutQuestionParticle = (text: string) => text.replace(/[吗么呢吧]\s*$/u, '').trim();
const replacementClause = (clause: string) => overwriteVerb.test(clause) && !noReplace.test(clause) && !newFile.test(clause) && !readOnly(clause);

export function allowsOutputWrite(prompt: string, replace: boolean) {
  const clauses = fileClauses(prompt);
  if (replace) return clauses.some(replacementClause);
  const write = /保存|另存|入库|归档|存[到入为]|写[到入]|放[进到在入]|加[入进到]|导出|落盘|新建文件|暂存|提交|\b(?:save|export|store|write|put|stage|commit)\b|\badd\b.*\b(?:library|project)\b/i;
  return clauses.some(clause => !readOnly(clause) && write.test(clause));
}

function literalFileTarget(text: string): LibrarySaveRequest | undefined {
  const quoted = /^(?:`([^`]+)`|“([^”]+)”|「([^」]+)」|"([^"]+)")/.exec(text);
  const path = (quoted ? quoted.slice(1).find(Boolean) : /^[^\s，、。；;,]+/.exec(withoutQuestionParticle(text))?.[0]?.replace(/\.$/, ''))?.replaceAll('\\', '/');
  if (!path || !formatForFilename(path)) return;
  const parts = path.split('/');
  return { filename: parts.pop()!, ...(parts.length && { folder: parts.join('/') }) };
}

export function directedOutputTargets(prompt: string, replace: boolean): LibrarySaveRequest[] {
  const clauses = fileClauses(prompt);
  if (!replace) return clauses.filter(clause => !replacementClause(clause)).flatMap(clause => {
    const requests = requestedLibrarySaves(clause);
    if (requests.length) return requests;
    const name = /(?:保存为|另存为|存为|save as|save (?:to|into))\s*(.+)/i.exec(clause)?.[1];
    const target = name && literalFileTarget(name);
    return target ? [target] : [];
  });
  return clauses.filter(replacementClause).flatMap(clause => {
    const verb = overwriteVerb.exec(clause)!;
    const before = clause.slice(0, verb.index).trim();
    const after = clause.slice(verb.index + verb[0].length).trim()
      .replace(/^(?:(?:到|至|成|掉|现有的?|已有的?|原来的?|原有的?|资源库[里的中]*|目标文件|目标|文件|the\b|existing\b|asset library\b|file\b)\s*)+/i, '');
    // For “把 path 换成 …” the target precedes the verb. Otherwise use literal targets
    // following the verb, stopping before “with …” (the source, in an English request).
    const targets = /换成|改成/.test(verb[0]) ? [before.replace(/^.*(?:把|将)\s*/, '')] :
      after.split(/\s+with\s+/i)[0].split(/、|\s+(?:and|和|与)\s+/i);
    return targets.flatMap(text => {
      const explicit = text.match(/[`“「"][^`”」"]+[`”」"]|[^\s，、。；;,`“「"]+[\\/][^\s，、。；;,`”」"]+/)?.[0];
      const target = literalFileTarget(text.trim()) ?? (explicit && literalFileTarget(explicit));
      return target ? [target] : [];
    });
  });
}

export function maySaveAllOutputs(prompt: string) {
  const restricted = /(?:只|仅)(?:保存|将|把|要|存)|(?:除开|除了|除外|其余|其他|剩下)|(?:前|后|第)[一二三四五六七八九十0-9]+(?:张|份|项|个|件)|\b(?:except|only|remaining|rest|first|last)\b/i;
  return !restricted.test(prompt) && fileClauses(prompt).some(clause => writeVerb.test(clause)
    && /(?:全部|全都|都(?:要|给我)?(?:保存|存|入库|放|写)|每(?:个|张|份|项|件)都|整批|整组|\b(?:all|every|entire batch)\b)/i.test(clause));
}

// Ordinary creation runs publish their final files. Explicit review and selective
// saves still use the per-output tool so the model can identify the requested items.
export function mayPublishFinalOutputs(prompt: string) {
  return !previewOnly.test(prompt)
    && !/(?:只|仅)(?:保存|另存|存入)|(?:除开|除外)|(?:保存|另存)[^，。！？!?；;\n]{0,12}(?:前|后|第)[一二三四五六七八九十0-9]+(?:张|份|项|个|件)|\b(?:except|only (?:save|export))\b/i.test(prompt);
}

export function mayUpdateOutput(prompt: string, imageEdit = false) {
  if (noReplace.test(prompt) || newFile.test(prompt) || previewOnly.test(prompt)) return false;
  return imageEdit || fileClauses(prompt).some(clause => !readOnly(clause) &&
    (replacementClause(clause) || /迭代|修[改复]|调[整色]|优[化]|改进|完善|重[绘做]|重新[绘画]|润色|\b(?:edit|revise|refine|iterate|improve|adjust|fix|redraw)\b/i.test(clause)));
}

export function requestedLibrarySaves(prompt: string): LibrarySaveRequest[] {
  if (previewOnly.test(prompt)) return [];
  const result: LibrarySaveRequest[] = [];
  for (const part of fileClauses(prompt.normalize('NFC'))) {
    if (readOnly(part)) continue;
    const clause = withoutQuestionParticle(part);
    const verb = writeVerb.exec(clause);
    if (!verb || /(?:例如|示例|如果|假如|已经|刚才已)/i.test(clause.slice(0, verb.index))) continue;
    const tail = clause.slice(verb.index + verb[0].length);
    const target = library.exec(tail);
    const after = target
      ? tail.slice(target.index + target[0].length).trim().replace(/^(?:里的?|中的?|下面的?|下的?|内的?|的|under\b|at\b|in\b)\s*/i, '')
      : tail.trim().replace(/^(?:入|到|进|在|至|to\b|into\b|in\b)\s*/i, '');
    if (!target && (!/^(?:入|到|进|在|至|to\b|into\b|in\b)/i.test(tail.trim()) && !/(?:入|到|进|在)$/.test(verb[0])
      || !/[\\/]|(?:目录|文件夹)\s*(?:下面|下|里面|里|中)?\s*$/.test(after))) continue;
    if (/^(?:根目录|root(?: directory)?\b)/i.test(after)) {
      result.push({ folder: '' });
      continue;
    }
    if (target && (!after || /^(?:合理|合适|适合|适当|对应|对应的|你选|你定|后|并|然后|即可|就行|suitable\b|appropriate\b|and\b|then\b)/i.test(after))) {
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
  sourceRunId?: string;
  checkDesktopDirectory?: boolean;
  unlimitedAssets?: boolean;
  writeDesktop?: Upload['writeDesktop'];
}

function operationId(scope: LibraryPublishScope, outputId: string | undefined, format: string, target: LibrarySaveTarget) {
  // Stable across retries, including when a Blender preview and source are saved separately.
  return sha256(JSON.stringify(['agent-library-save', scope.runId, scope.sourceRunId, outputId, format, target.folder, target.filename,
    target.base?.assetId, target.base?.versionId, target.numberOnConflict])).slice(0, 32);
}

async function writeLibraryFile(pool: pg.Pool, files: FileObjects, scope: LibraryPublishScope, target: LibrarySaveTarget,
  bytes: Buffer, format: string, kind: AgentOutput['kind'], outputId?: string) {
  const numbered = target.numberOnConflict && !target.base;
  const saved = await saveAsset(pool, files, { projectId: scope.projectId, actor: scope.actor,
    ...target, bytes, operationId: operationId(scope, outputId, format, target), reuseExactPath: true,
    createOnly: numbered, numberOnConflict: numbered, checkDesktopDirectory: scope.checkDesktopDirectory, unlimitedAssets: scope.unlimitedAssets,
    preserveFormat: true, expectedPath: numbered ? undefined : [target.folder, target.filename].filter(Boolean).join('/'),
    provenance: { runId: scope.runId, ...(scope.sourceRunId && { sourceRunId: scope.sourceRunId }), ...(outputId && { outputId }) },
    writeDesktop: scope.writeDesktop });
  await transaction(pool, db => copyCandidateNotes(db, scope.sourceRunId ?? scope.runId, saved.versionId, kind, outputId));
  return { ref: { assetId: saved.assetId, versionId: saved.versionId }, filename: saved.filename ?? target.filename };
}

function errorText(cause: unknown) {
  return cause instanceof AppError ? cause.message : '素材未能写入资源库，请让 Agent 重试。';
}

async function imageBytes(bytes: Buffer, filename: string) {
  const mime = formatForFilename(filename)?.[1];
  if (mime === 'image/jpeg') return sharp(bytes).flatten({ background: '#fff' }).jpeg({ quality: 95 }).toBuffer();
  if (mime === 'image/webp') return sharp(bytes).webp({ lossless: true }).toBuffer();
  return bytes;
}

export async function publishLibraryOutput(pool: pg.Pool, files: FileObjects, scope: LibraryPublishScope,
  directory: string, output: AgentOutput, target: LibrarySaveTarget, signal: AbortSignal,
  onlyModelFormat = false, legacy = false): Promise<AgentOutput> {
  const outputId = legacy ? undefined : output.id;
  const stage = legacy ? directory : outputDirectory(directory, output.id);
  const librarySave: AgentLibrarySave = { folder: target.folder, filename: target.filename };
  try {
    signal.throwIfAborted();
    if (output.kind === 'model') {
      const stem = posix.basename(target.filename, extname(target.filename));
      const formats = /\.blend$/i.test(target.filename) ? ['blend'] as const : onlyModelFormat ? ['glb'] as const : ['glb', 'blend'] as const;
      const saved: BlenderSavedFiles = { ...output.model.saved };
      const failures: string[] = [];
      for (const format of formats) {
        signal.throwIfAborted();
        const filename = format === 'glb' ? target.filename : stem + '.blend';
        const digest = format === 'glb' ? output.model.sha256 : output.model.blendSha256;
        try {
          const bytes = await readOutputFile(stage, 'model.' + format, digest);
          const result = await writeLibraryFile(pool, files, scope, { ...target, filename }, bytes, format, 'model', outputId);
          saved[format] = result.ref;
          if (format === 'glb' || formats.length === 1) librarySave.filename = result.filename;
        } catch (cause) {
          failures.push(filename + ' · ' + errorText(cause));
        }
      }
      if (failures.length) librarySave.error = failures.join(' ');
      const filename = saved.glb && !/\.blend$/i.test(target.filename) ? librarySave.filename! : output.model.filename;
      return { ...output, librarySave, model: { ...output.model, filename, saved } };
    }
    const [data, stagedName] = output.kind === 'file' ? [output.file, 'file']
      : output.kind === 'game' ? [output.game, 'game.html'] : [output.image, 'candidate.png'];
    const bytes = await readOutputFile(stage, stagedName, data.sha256);
    const { ref: saved, filename } = await writeLibraryFile(pool, files, scope, target,
      output.kind === 'image' ? await imageBytes(bytes, target.filename) : bytes, output.kind, output.kind, outputId);
    librarySave.filename = filename;
    if (output.kind === 'file') return { ...output, librarySave, file: { ...output.file, saved, filename } };
    if (output.kind === 'game') return { ...output, librarySave, game: { ...output.game, saved, filename } };
    return { ...output, librarySave, image: { ...output.image, saved } };
  } catch (cause) {
    signal.throwIfAborted();
    return { ...output, librarySave: { ...librarySave, error: errorText(cause) } };
  }
}

export async function publishLegacyImage(pool: pg.Pool, files: FileObjects, scope: LibraryPublishScope,
  directory: string, digest: string, target: LibrarySaveTarget): Promise<{ saved?: Reference; librarySave: AgentLibrarySave }> {
  const librarySave: AgentLibrarySave = { folder: target.folder, filename: target.filename };
  try {
    const bytes = await readOutputFile(directory, 'candidate.png', digest);
    const result = await writeLibraryFile(pool, files, scope, target, await imageBytes(bytes, target.filename), 'image', 'image');
    return { saved: result.ref, librarySave: { ...librarySave, filename: result.filename } };
  } catch (cause) {
    return { librarySave: { ...librarySave, error: errorText(cause) } };
  }
}
