import { blenderListSchema, blenderToolSchema, type BlenderToolInput } from './blender-schema.ts';
import { hostedBlenderSource } from './blender.ts';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type pg from 'pg';
import { Type, type Static, type TSchema } from 'typebox';
import { Value } from 'typebox/value';
import { z } from 'zod';
import { requireProject } from './access.ts';
import { attachmentExcerpt } from './agent-attachments.ts';
import { changeAgentAsset } from './agent-library-operations.ts';
import type { AgentRepositoryQuery } from './host-directory.ts';
import type { LibraryEntryChange } from '../shared/contracts.ts';
import type { AgentStage, ImageRequest } from './agent-stage.ts';
import type { generatedAssets } from './agent-generated-assets.ts';
import { AppError } from './config.ts';
import { maxImageBytes, sha256, type FileObjects } from './files.ts';
import { commentsFor, findProjectFile, folderPath, gallery, refreshHostCatalog, listTags, loadVersion, replaceTags, saveAsset, updateAsset, versionsFor, type Upload } from './library.ts';
import { maxAgentReferenceBytes, outputQuery } from '../shared/contracts.ts';
import { maxProjectPath } from '../shared/project-paths.ts';
import type { AgentApprovalIntent, AgentInputAnswers, AgentSubagent, Reference, ReferenceSnapshot, ToolEvent, WorkspaceAction } from '../shared/contracts.ts';
import type { BrowserCommand, BrowserDocument, BrowserToolImage } from '../shared/browser-control.ts';
import { imageMimes, mediaKind } from '../shared/media.ts';

export type SteerTurn = (id: string, prompt: string) => Promise<void>;

export interface TurnSink {
  text(delta: string, settlesStream?: boolean): void;
  commentary?(delta: string, settlesStream?: boolean): void;
  streamText?(delta: string): void;
  thinking?(): void;
  tool(event: ToolEvent): void;
  activity?(): void;
  approve?(intent: AgentApprovalIntent): Promise<boolean>;
  requestInput?(value: unknown): Promise<AgentInputAnswers>;
  cancelInput?(key: string): void;
  subagent?(agent: AgentSubagent): void;
  setSteering?(steer?: SteerTurn): void;
}

interface ToolResult {
  value: unknown;
  image?: BrowserToolImage;
  terminate?: boolean;
  action?: WorkspaceAction;
}

interface Tool {
  name: string;
  label: string;
  description: string;
  schema: TSchema;
  execute(input: unknown): Promise<ToolResult>;
}

const id = Type.String({ pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' });
const object = { additionalProperties: false };
const writableText = new Set(['text/html', 'text/markdown', 'model/gltf+json', 'model/obj']);
const base64File = z.base64().max(Math.ceil(maxAgentReferenceBytes / 3) * 4);
const assetToken = /\{\{asset:([^{}\s]+)\}\}/g;
const canEmbed = (mime: string) => imageMimes.includes(mime) || mediaKind(mime) === 'audio' || mediaKind(mime) === 'video';

export function workspaceTools(pool: pg.Pool, files: FileObjects, projectId: string, login: string, stage: AgentStage,
  signal: AbortSignal, canGenerate: boolean, versioned: boolean, readPreviousGame: (offset: number, outputId?: string) => Promise<unknown>, options: {
    browser?: { documentsOnly?: boolean; run(command: BrowserCommand): Promise<ToolResult>; game(outputId?: string): Promise<BrowserDocument> };
    gameSource?(): Reference | undefined;
    manageAssets?: { runId: string; changeDesktop?(change: LibraryEntryChange): Promise<void> };
    repository?(query: AgentRepositoryQuery, offset?: number): Promise<unknown>;
    blender?: {
      libraryInputs?: boolean;
      list?(input: Static<typeof blenderListSchema>): Promise<unknown>;
      build(input: BlenderToolInput, source?: { filename: string; data: string }): Promise<unknown>;
    };
    runId?: string;
    writeDesktop?: Upload['writeDesktop'];
    generated?: ReturnType<typeof generatedAssets>;
    generateImage?(request: ImageRequest): Promise<unknown>;
    readSkillFile?(path: string, offset?: number): Promise<unknown>;
  } = {}): Tool[] {
  const { browser, runId, writeDesktop } = options;
  function tool<T extends TSchema>(name: string, label: string, description: string, schema: T,
    run: (input: Static<T>) => ToolResult | Promise<ToolResult>): Tool {
    return { name, label, description, schema, async execute(input) {
      signal.throwIfAborted();
      if (!Value.Check(schema, input)) throw new AppError(400, '工具参数无效。');
      await requireProject(pool, projectId, login, 'owner');
      signal.throwIfAborted();
      return run(input);
    } };
  }
  async function libraryAsset(versionId: string, assetId?: string): Promise<ReferenceSnapshot> {
    const loaded = await loadVersion(pool, projectId, { versionId, assetId });
    return { ...loaded, versionId: loaded.version.id, comments: await commentsFor(pool, loaded.version.id) };
  }
  async function pinAsset(versionId: string, assetId?: string) {
    const pinned = stage.findReference(versionId);
    if (pinned && (!assetId || (!pinned.external && !pinned.candidateRunId && pinned.assetId === assetId.toLowerCase()))) return pinned;
    return stage.pinLibraryAsset(await libraryAsset(versionId, assetId), files, signal);
  }
  async function inspectAsset(versionId: string, assetId?: string): Promise<ToolResult> {
    const ref = await pinAsset(versionId, assetId);
    const { version, name, comments } = ref;
    return {
      value: {
        assetId: ref.external || ref.candidateRunId ? undefined : ref.assetId, versionId: ref.versionId,
        name, filename: version.filename, mime: version.mime, kind: mediaKind(version.mime), bytes: version.bytes,
        width: version.width || undefined, height: version.height || undefined, sha256: version.sha256,
        ordinal: versioned ? version.ordinal : undefined, comments,
        ...(canEmbed(version.mime) && { htmlMediaUrl: '{{asset:' + ref.versionId + '}}' }),
        ...await stage.formatDetails(ref.versionId, signal), ...await stage.readAttachmentText(ref.versionId),
      },
      image: await stage.previewImage(ref.versionId),
    };
  }
  const htmlLimit = stage.unlimitedAssets ? {} : { maxLength: maxImageBytes };
  const textLimit = stage.unlimitedAssets ? {} : { maxLength: maxAgentReferenceBytes };
  const encodedLimit = stage.unlimitedAssets ? {} : { maxLength: Math.ceil(maxAgentReferenceBytes / 3) * 4 };
  const base64Validator = stage.unlimitedAssets ? z.base64() : base64File;
  async function embedHtmlMedia(html: string) {
    const urls = new Map<string, string>();
    let bytes = Buffer.byteLength(html);
    for (const [token, versionId] of html.matchAll(assetToken)) {
      if (!Value.Check(id, versionId)) throw new AppError(400, 'HTML 中的素材标识无效。');
      const ref = stage.findReference(versionId) ?? await libraryAsset(versionId);
      const { mime, bytes: fileBytes } = ref.version;
      if (!canEmbed(mime)) throw new AppError(415, 'HTML 可嵌入图片、音频和视频原件。');
      const prefix = 'data:' + mime + ';base64,';
      bytes += prefix.length + Math.ceil(fileBytes / 3) * 4 - token.length;
      if (!stage.unlimitedAssets && bytes > maxImageBytes) throw new AppError(413, `嵌入素材后 HTML 文件超过 ${maxImageBytes / 1024 ** 2} MiB。请缩减素材体积。`);
      if (!urls.has(versionId)) {
        if (!stage.findReference(versionId)) await stage.pinLibraryAsset(ref, files, signal);
        urls.set(versionId, prefix + (await stage.source(versionId)).toString('base64'));
      }
    }
    return urls.size ? html.replace(assetToken, (_, versionId: string) => urls.get(versionId)!) : html;
  }
  const size = Type.Integer({ minimum: 1, maximum: stage.byteLimit === undefined ? 2048 : 1024 });
  const padding = Type.Integer({ minimum: 0, maximum: 256 });
  const check = Type.Object({ width: size, height: size, requireTransparent: Type.Boolean(), padding: Type.Optional(padding) }, object);
  const outputKey = Type.String({ pattern: '^(?:legacy:(?:image|game|model):)?[a-f0-9A-F]{8}(?:-[a-f0-9A-F]{4}){3}-[a-f0-9A-F]{12}$' });
  const destination = Type.Object({ outputId: outputKey, folder: Type.String({ maxLength: 420 }),
    filename: Type.Optional(Type.String({ minLength: 1, maxLength: 230 })),
    base: Type.Optional(Type.Object({ assetId: id, versionId: id }, object)) }, object);
  const tools = [
    tool('create_html_game', '制作 HTML 游戏', 'Submit a complete playable single-file HTML game. Final games are written to the asset library by default. Mark temporary for browser testing without saving. Inline CSS and JavaScript. Use {{asset:VERSION_ID}} to embed media. Use a distinct filename for each independent game.',
      Type.Object({ filename: Type.String({ minLength: 1, maxLength: 120 }), html: Type.String({ minLength: 1, ...htmlLimit }), temporary: Type.Optional(Type.Boolean()) }, object),
      async ({ filename, html, temporary }) => {
        const { id, game } = await stage.writeHtmlGame(filename, await embedHtmlMedia(html), options.gameSource?.(), temporary);
        return { value: { ...game, outputId: id } };
      }),
    tool('create_candidate_file', '提交资源', 'Submit an image, model, audio, video, Markdown or whiteboard file. Final files are written to the project library by default. Mark temporary for internal work. Pass exactly one of text (complete UTF-8), base64 (complete binary), versionId (copy a file from the project or turn), or fromCandidate (current checked PNG). Use create_html_game for HTML.',
      Type.Object({ filename: Type.String({ minLength: 1, maxLength: 120 }),
        text: Type.Optional(Type.String(textLimit)),
        base64: Type.Optional(Type.String({ minLength: 4, ...encodedLimit })),
        versionId: Type.Optional(id), fromCandidate: Type.Optional(Type.Literal(true)), temporary: Type.Optional(Type.Boolean()) }, object),
      async ({ filename, text, base64, versionId, fromCandidate, temporary }) => {
        if ([text, base64, versionId, fromCandidate].filter(value => value !== undefined).length !== 1) {
          throw new AppError(400, '请选择一种候选内容来源。');
        }
        if (/\.html?$/i.test(filename)) throw new AppError(400, '请用 create_html_game 提交 HTML。');
        let bytes: Buffer;
        if (text !== undefined) bytes = Buffer.from(text);
        else if (base64 !== undefined) {
          if (!base64Validator.safeParse(base64).success) throw new AppError(400, '素材内容必须是有效的 Base64。');
          bytes = Buffer.from(base64, 'base64');
        } else if (versionId) {
          await pinAsset(versionId);
          bytes = await stage.source(versionId);
        } else {
          const checked = await stage.candidate();
          if (!checked) throw new AppError(422, 'PNG 候选尚未通过规格检查。');
          bytes = await readFile(stage.candidatePath());
          if (sha256(bytes) !== checked.sha256) throw new AppError(409, 'PNG 候选已变更，请重新检查。');
        }
        signal.throwIfAborted();
        const result = await stage.writeResource(filename, bytes, outputId => `/api/projects/${projectId}/runs/${runId}/output-file${outputQuery(outputId)}`, temporary);
        return { value: { ...result.file, outputId: result.id } };
      }),
    ...(options.generated ? [
      tool('list_generated_outputs', '查看会话生成结果',
        'List generated and saved outputs in this conversation. Use find_assets to read and edit the latest saved project files. Use nextOffset for more results.',
        Type.Object({ offset: Type.Optional(Type.Integer({ minimum: 0 })), runId: Type.Optional(id) }, object),
        async ({ offset, runId }) => ({ value: await options.generated!.list(offset ?? 0, runId) })),
      tool('read_generated_output', '读取生成结果',
        'Inspect an exact generated output listed in this conversation. Returns a versionId for subsequent editing, generation or reads, and a visual preview or a text/binary excerpt. Continue with nextOffset.',
        Type.Object({ outputId: outputKey, offset: Type.Optional(Type.Integer({ minimum: 0 })) }, object),
        async ({ outputId, offset = 0 }) => {
          const versionId = await options.generated!.pin(outputId.toLowerCase());
          const ref = stage.lookup(versionId);
          const part = await stage.readAttachmentText(versionId, offset) ?? await stage.readAttachmentChunk(versionId, offset);
          return { value: { outputId, versionId, filename: ref.version.filename, mime: ref.version.mime, ...part },
            image: offset ? undefined : await stage.previewImage(versionId) };
        }),
      tool('save_output_to_library', '保存生成资源到资源库',
        'Write one generated result immediately to the specified project folder, or update the exact asset in base. Use find_assets for its latest base. Use this tool for custom destinations, previously generated outputs or when the file must exist before your next action. An empty folder means root.',
        destination, async input => {
          const value = await options.generated!.save(input);
          return { value, action: value.saved ? { type: 'refreshAssets' } : undefined };
        }),
      tool('save_generated_outputs', '批量保存生成资源',
        'Save the user-selected outputs now, with a separate destination and optional exact overwrite base for each. Check each result before reporting success or staging files.',
        Type.Object({ files: Type.Array(destination, { minItems: 1, maxItems: 64 }) }, object), async ({ files }) => {
          const results = [];
          for (const input of files) {
            signal.throwIfAborted();
            try { results.push(await options.generated!.save(input)); }
            catch (cause) {
              signal.throwIfAborted();
              if (!(cause instanceof AppError)) throw cause;
              results.push({ outputId: input.outputId, error: cause.message });
            }
          }
          return { value: { results }, action: results.some(item => 'saved' in item && item.saved) ? { type: 'refreshAssets' } : undefined };
        }),
    ] : []),
    tool('read_previous_game', '读取上次游戏', 'Read a playable HTML game in this conversation. Pass outputId to select an exact candidate, or omit it for the latest. Use nextOffset to continue.',
      Type.Object({ offset: Type.Optional(Type.Integer({ minimum: 0, ...(!stage.unlimitedAssets && { maximum: maxImageBytes }) })), outputId: Type.Optional(id) }, object),
      async ({ offset = 0, outputId }) => ({ value: await readPreviousGame(offset, outputId) })),
    tool('find_assets', '搜索项目资源', 'Search the current project by name, filename, path, description or tag. An empty query matches all assets. Follow nextOffset to collect stable pages of file IDs and versions before modifying a batch.',
      Type.Object({ query: Type.String({ maxLength: 160 }), offset: Type.Optional(Type.Integer({ minimum: 0 })) }, object), async ({ query, offset = 0 }) => {
        await refreshHostCatalog(pool, projectId);
        const data = await gallery(pool, projectId);
        const term = query.trim().toLocaleLowerCase();
        const matches = data.assets.filter(item => [item.name, item.folder, item.latest.filename, [item.folder, item.latest.filename].filter(Boolean).join('/'),
          item.description, ...item.tags.map(tag => tag.name)]
          .some(text => text.toLocaleLowerCase().includes(term)));
        const assets = matches.slice(offset, offset + 32).map(item => ({
          assetId: item.id, versionId: item.latest.id, name: item.name, folder: item.folder, tags: item.tags.map(tag => tag.name),
          filename: item.latest.filename, mime: item.latest.mime, bytes: item.latest.bytes,
          ...(versioned ? { version: item.latest.ordinal, state: item.latest.state } : {}), width: item.latest.width, height: item.latest.height,
        }));
        return { value: { projectTotal: data.assets.length, totalMatches: matches.length, assets, nextOffset: offset + 32 < matches.length ? offset + 32 : undefined } };
      }),
    tool('open_asset', '读取素材预览', 'Inspect a current-project asset privately. Returns metadata, comments, a text excerpt or an image preview where available. Leaves the user’s asset panel alone.',
      Type.Object({ assetId: id, versionId: id, tab: Type.Optional(versioned ? Type.Union([Type.Literal('info'), Type.Literal('comments'), Type.Literal('versions')])
        : Type.Union([Type.Literal('info'), Type.Literal('comments')])) }, object),
      ({ assetId, versionId }) => inspectAsset(versionId, assetId)),
    tool('set_asset_description', '修改素材描述', 'Update the description of a current-project asset when the user asks to change it.',
      Type.Object({ assetId: id, description: Type.String({ maxLength: 4000 }) }, object), async ({ assetId, description }) => {
        await updateAsset(pool, projectId, assetId, { description });
        return { value: { saved: true }, action: { type: 'refreshAssets' } };
      }),
    tool('list_project_tags', '查看项目标签', 'List tags defined in the current project.',
      Type.Object({}, object), async () => ({ value: await listTags(pool, projectId) })),
    tool('set_asset_tags', '修改素材标签', 'Set the complete tag list for an asset when requested. Use existing project tag IDs. Preserve other tags unless asked to remove them.',
      Type.Object({ assetId: id, tagIds: Type.Array(id, { maxItems: 100 }) }, object), async ({ assetId, tagIds }) => {
        await replaceTags(pool, projectId, assetId, tagIds);
        return { value: { saved: true }, action: { type: 'refreshAssets' } };
      }),
    tool('get_asset_version', '读取素材详情', 'Read metadata, comments and previews of a current-project asset or a file attached to this turn. Accepts versionId from find_assets.',
      Type.Object({ versionId: id }, object), ({ versionId }) => inspectAsset(versionId)),
    tool('read_attachment', '读取原文件', 'Read original content by versionId from this project or this turn’s attachments. UTF-8 text uses character offsets; binary files return Base64 chunks with byte offsets. Continue with nextOffset.',
      Type.Object({ versionId: id, offset: Type.Optional(Type.Integer({ minimum: 0, ...(!stage.unlimitedAssets && { maximum: maxAgentReferenceBytes }) })) }, object), async ({ versionId, offset }) => {
        await pinAsset(versionId);
        const part = await stage.readAttachmentText(versionId, offset);
        return { value: part ?? await stage.readAttachmentChunk(versionId, offset) };
      }),
    tool('save_asset_edit', '保存素材修改', 'Update an existing current-project file when requested. Pass its latest versionId and exactly one of text (complete UTF-8 content), replace (one exact text match), base64 (complete binary content), or fromCandidate (save a PNG made by run_action after checking the final dimensions and padding). Original filename and file type are preserved. HTML can embed media using {{asset:VERSION_ID}}.',
      Type.Object({ versionId: id, text: Type.Optional(Type.String(textLimit)),
        replace: Type.Optional(Type.Object({ search: Type.String({ minLength: 1, ...htmlLimit }), text: Type.String(htmlLimit) }, object)),
        base64: Type.Optional(Type.String({ minLength: 4, ...encodedLimit })),
        fromCandidate: Type.Optional(check) }, object),
      async ({ versionId, text, replace, base64, fromCandidate }) => {
        if ([text, replace, base64, fromCandidate].filter(value => value !== undefined).length !== 1) {
          throw new AppError(400, '请选择一种素材修改方式。');
        }
        const ref = await libraryAsset(versionId);
        let bytes: Buffer;
        if (fromCandidate) {
          if (ref.version.mime !== 'image/png') throw new AppError(415, 'PNG 候选只能写回 PNG 文件。');
          const report = await stage.validate(fromCandidate.width, fromCandidate.height, fromCandidate.requireTransparent, fromCandidate.padding);
          if (!report.matched) throw new AppError(422, 'PNG 候选未通过规格检查。');
          bytes = await readFile(stage.candidatePath());
          if (sha256(bytes) !== report.sha256) throw new AppError(409, 'PNG 候选已变更，请重新检查。');
        } else if (base64 !== undefined) {
          if (!base64Validator.safeParse(base64).success) throw new AppError(400, '素材内容必须是有效的 Base64。');
          bytes = Buffer.from(base64, 'base64');
        } else {
          if (!writableText.has(ref.version.mime)) throw new AppError(415, '此素材请使用原格式的文件内容。');
          if (replace) {
            await pinAsset(ref.versionId, ref.assetId);
            const source = attachmentExcerpt(await stage.source(versionId), 0, stage.unlimitedAssets ? Number.MAX_SAFE_INTEGER : maxAgentReferenceBytes)?.text;
            const start = source?.indexOf(replace.search) ?? -1;
            if (source === undefined || start < 0 || start !== source.lastIndexOf(replace.search)) {
              throw new AppError(409, '找不到唯一匹配的原文，请重新读取素材。');
            }
            text = source.slice(0, start) + replace.text + source.slice(start + replace.search.length);
          }
          bytes = Buffer.from(ref.version.mime === 'text/html' ? await embedHtmlMedia(text!) : text!);
        }
        signal.throwIfAborted();
        const saved = await saveAsset(pool, files, { projectId, actor: login, operationId: randomUUID(),
          filename: ref.version.filename, folder: '', bytes, preserveFormat: true, base: { assetId: ref.assetId, versionId: ref.versionId },
          note: 'Agent 修改', provenance: runId ? { runId } : undefined, writeDesktop, unlimitedAssets: stage.unlimitedAssets });
        if (fromCandidate) stage.savedCandidateDigest = sha256(bytes);
        return { value: { saved: true, filename: ref.version.filename, assetId: saved.assetId, versionId: saved.versionId,
          sha256: sha256(bytes), bytes: bytes.length }, action: { type: 'refreshAssets' } };
      }),
    tool('run_action', '处理图片', 'Resize a current-project or attached image to a PNG canvas using nearest-neighbour sampling. Width and height include padding.',
      Type.Object({ versionId: id, width: size, height: size, padding }, object),
      async ({ versionId, width, height, padding }) => {
        await pinAsset(versionId);
        return { value: await stage.resize(versionId, width, height, padding) };
      }),
    tool('validate_candidate', '检查 PNG', 'Check the PNG against the final specification. The first check fixes the target for this turn.',
      check,
      async ({ width, height, requireTransparent, padding }) => {
        const value = await stage.validate(width, height, requireTransparent, padding);
        return { value, terminate: value.matched };
      }),
  ];
  const path = Type.String({ minLength: 1, maxLength: 420 });
  const manage = options.manageAssets;
  if (manage) {
    const change = async (versionId: string, source: string, filename?: string) => ({
      value: await changeAgentAsset(pool, projectId, login, manage.runId, versionId, source, filename, manage.changeDesktop),
      action: { type: 'refreshAssets' as const },
    });
    tools.push(tool('rename_asset', '重命名素材', 'Rename an exact, current library file when the user asks. Use its latest versionId, existing project-relative path, and a new filename in the same folder with the same extension.',
      Type.Object({ versionId: id, path, filename: Type.String({ minLength: 1, maxLength: 230 }) }, object),
      input => change(input.versionId, input.path, input.filename)),
    tool('delete_asset', '删除素材', 'Remove an exact, current library file when requested by the user. Requires the latest versionId and existing project-relative path. Directory projects move the file to project trash.',
      Type.Object({ versionId: id, path }, object), input => change(input.versionId, input.path)));
  }
  const repository = options.repository;
  if (repository) {
    tools.push(tool('inspect_repository', '查看版本管理', 'Read the current project repository status, recent history, or a single file diff. stagedDiff is available for Git. Use nextOffset for more results. Git status includes index and workingTree columns.',
      Type.Object({ operation: Type.Union([Type.Literal('status'), Type.Literal('diff'), Type.Literal('stagedDiff'), Type.Literal('history')]),
        path: Type.Optional(path), offset: Type.Optional(Type.Integer({ minimum: 0 })) }, object),
      async ({ operation, path, offset }) => ({ value: await repository({ operation, paths: path ? [path] : [] }, offset) })),
    tool('update_repository', '修改版本管理', 'When the user requests a VCS action, inspect status and act on exact project-relative file paths. stage batches Git staging or SVN additions. unstage is Git-only. commit takes a message and paths; it commits precisely those working tree files and preserves unrelated Git staging. Stage new Git files first. commitStaged with a message and no paths commits the entire Git index only when explicitly requested. SVN commit publishes the selected changes to the connected repository.',
      Type.Object({ operation: Type.Union([Type.Literal('stage'), Type.Literal('unstage'), Type.Literal('commit'), Type.Literal('commitStaged')]),
        paths: Type.Optional(Type.Array(path, { minItems: 1, maxItems: 100 })), message: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })) }, object),
      async input => ({ value: await repository(input), action: { type: 'refreshAssets' } })));
  }
  const blender = options.blender;
  if (blender) {
    if (blender.list) tools.push(tool('list_model_files', '查看工程建模文件', 'List ordinary files and directories on the project host for Blender import, including unindexed inputs. Use offset for more entries.',
      blenderListSchema, async input => ({ value: await blender.list!(input) })));
    if (blender.libraryInputs) tools.push(tool('list_model_files', '查看工程建模文件', 'List folders and self-contained GLB or glTF files in the current project library. Use offset for more entries.',
      blenderListSchema, async ({ path = '', offset = 0 }) => {
        const folder = folderPath.parse(path.replaceAll('\\', '/'));
        const { assets, folders } = await gallery(pool, projectId);
        if (folder && !folders.includes(folder)) throw new AppError(404, '工程文件或目录不存在。');
        const prefix = folder ? folder + '/' : '';
        const entries = [
          ...folders.filter(item => item.startsWith(prefix) && item !== folder && !item.slice(prefix.length).includes('/'))
            .map(item => ({ name: item.slice(prefix.length), directory: true })),
          ...assets.filter(asset => asset.folder === folder && hostedBlenderSource(asset.latest.mime))
            .map(asset => ({ name: asset.latest.filename, directory: false, versionId: asset.latest.id })),
        ].sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name));
        return { value: { entries: entries.slice(offset, offset + 160), nextOffset: entries.length > offset + 160 ? offset + 160 : undefined } };
      }));
    const sources = 'Start empty or choose one source: projectPath, versionId, previous:true (latest draft), previousRunId (latest model of a conversation turn), or previousOutputId (one exact model candidate).'
      + (blender.libraryInputs ? ' For imported project inputs, use a GLB or glTF file with embedded textures and buffers.' : '');
    tools.push(tool('blender_model', '用 Blender 建模', 'Create or revise a 3D scene in Blender; produces a GLB preview and editable .blend candidate. Submit independent models with distinct .glb filenames. ' + sources + ' Use named primitives or mesh vertices/faces, or modify/duplicate/delete by target name. Transforms are absolute, XYZ Euler rotation in degrees, color is linear RGB 0..1.',
      blenderToolSchema, async input => {
        if ([input.projectPath, input.versionId, input.previous, input.previousRunId, input.previousOutputId].filter(Boolean).length > 1) {
          throw new AppError(400, '请选择一个建模来源。');
        }
        let source: { filename: string; data: string } | undefined;
        let versionId = input.versionId;
        if (blender.libraryInputs && input.projectPath) {
          const path = folderPath.parse(input.projectPath.replaceAll('\\', '/'));
          versionId = (await findProjectFile(pool, projectId, path))?.versionId;
          if (!versionId) throw new AppError(404, '工程文件或目录不存在。');
        }
        if (versionId) {
          const ref = await pinAsset(versionId);
          if (blender.libraryInputs && !hostedBlenderSource(ref.version.mime)) {
            throw new AppError(415, '请选择内嵌纹理和缓冲区的 GLB 或 glTF 模型。');
          }
          source = { filename: ref.version.filename, data: (await stage.source(versionId)).toString('base64') };
        }
        return { value: await blender.build(blender.libraryInputs ? { ...input, projectPath: undefined } : input, source) };
      }));
  }
  const readSkillFile = options.readSkillFile;
  if (readSkillFile) tools.push(tool('read_skill_file', '读取技能文件',
    'Read an excerpt from a UTF-8 file in the skill selected by the user for this turn. Use nextOffset to continue reading.',
    Type.Object({ path, offset: Type.Optional(Type.Integer({ minimum: 0 })) }, object),
    async ({ path, offset }) => ({ value: await readSkillFile(path, offset) })));
  if (browser) {
    const ref = Type.String({ pattern: '^e[1-9][0-9]{0,2}$' });
    const coordinate = Type.Integer({ minimum: 0, maximum: 8192 });
    const device = Type.Union([Type.String({ minLength: 1, maxLength: 120 }), Type.Null()]);
    const orientation = Type.Optional(Type.Union([Type.Literal('portrait'), Type.Literal('landscape')]));
    if (!browser.documentsOnly) tools.push(
      tool('browser_open', '打开网页', 'Open an HTTP(S) URL in the visible shared Agent browser tab for this conversation. Calls that interact with a page must run in order.',
        Type.Object({ url: Type.String({ minLength: 1, maxLength: 8192 }) }, object), ({ url }) => {
          const parsed = URL.parse(url);
          if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new AppError(400, '请输入有效的 HTTP 或 HTTPS 网址。');
          return browser.run({ action: 'open', target: { kind: 'url', url: parsed.href } });
        }));
    tools.push(
      tool('browser_open_game', '打开游戏试玩',
        'Open an HTML document in the visible shared Agent tab. Select one of path (exact project-relative path), versionId (exact asset version), or outputId (game candidate). '
        + (browser.documentsOnly ? 'With no selector, open the single referenced HTML, latest candidate, or project entry page.' : 'With no selector, open the single referenced HTML or latest candidate.')
        + ' Opening resets game state.',
        Type.Object({ outputId: Type.Optional(id), versionId: Type.Optional(id), path: Type.Optional(Type.String({ minLength: 1, maxLength: maxProjectPath + 2 })) }, object),
        async ({ outputId, versionId, path }) => {
          if ([outputId, versionId, path].filter(Boolean).length > 1) throw new AppError(400, '请选择一个 HTML 试玩来源。');
          if (path) {
            const relative = folderPath.min(1).parse(path.replaceAll('\\', '/').replace(/^(?:\/|\.\/)/, ''));
            const match = await findProjectFile(pool, projectId, relative);
            if (!match) throw new AppError(404, '工程中找不到该 HTML 文件。');
            versionId = match.versionId;
          }
          if (!outputId && !versionId) {
            const references = stage.references.filter(ref => !ref.external && !ref.candidateRunId && ref.version.mime === 'text/html');
            if (references.length > 1) throw new AppError(400, '本轮引用了多个 HTML 文件，请指定要试玩的文件。');
            versionId = references[0]?.versionId;
          }
          let document: BrowserDocument;
          if (versionId) {
            const { assetId, version } = await loadVersion(pool, projectId, { versionId });
            if (version.mime !== 'text/html') throw new AppError(415, '浏览器页仅支持 HTML 资源。');
            document = { filename: version.filename, previewUrl: `/api/projects/${projectId}/assets/${assetId}/versions/${version.id}/html-preview` };
          } else document = await browser.game(outputId);
          return browser.run({ action: 'open', target: { kind: 'document', document } });
        }),
      tool('browser_list_devices', '查看设备预设', 'List the shared preview’s phone, tablet and desktop presets, their viewport sizes in CSS pixels, and any simulated screen cutouts. Use the exact device names in the browser tools.',
        Type.Object({}, object), () => browser.run({ action: 'listDevices' })),
      tool('browser_set_device', '切换预览设备', 'Set the open shared preview to a named device, optionally in portrait or landscape. Use device:null for the adaptive viewport. Returns the applied viewport without reloading the page.',
        Type.Object({ device, orientation }, object), input => {
          if (input.orientation && !input.device) throw new AppError(400, '切换横竖屏时请指定设备名称。');
          return browser.run({ action: 'setDevice', selection: { name: input.device, orientation: input.orientation } });
        }),
      tool('browser_check_layout', '检查设备布局', 'Inspect the current page for overlapping controls, occlusion, overflow and simulated cutout intersections. An optional named device and orientation are applied before measuring, without reloading. Omit them to inspect the current viewport, or use device:null for adaptive. Returns DOM findings and a screenshot for visual verification. For Canvas and embedded content, inspect the screenshot. Run one check per requested device.',
        Type.Object({ device: Type.Optional(device), orientation }, object), input => {
          if (input.orientation && !input.device) throw new AppError(400, '切换横竖屏时请指定设备名称。');
          return browser.run({ action: 'checkLayout', selection: input.device === undefined ? undefined : { name: input.device, orientation: input.orientation } });
        }),
      tool('browser_snapshot', '读取网页', 'Read visible text and interactive elements of the shared tab. Element refs are valid until the next snapshot or navigation. Also returns viewport size and canvas bounds.',
        Type.Object({}, object), () => browser.run({ action: 'snapshot' })),
      tool('browser_click', '点击网页', 'Click an element ref from browser_snapshot or an (x,y) point in viewport CSS pixels, with the origin at the top left. Coordinates also work inside Canvas games.',
        Type.Object({ ref: Type.Optional(ref), x: Type.Optional(coordinate), y: Type.Optional(coordinate) }, object), ({ ref, x, y }) => {
          if (ref && x === undefined && y === undefined) return browser.run({ action: 'click', target: { ref } });
          if (!ref && x !== undefined && y !== undefined) return browser.run({ action: 'click', target: { x, y } });
          throw new AppError(400, '请指定网页元素，或同时提供横纵坐标。');
        }),
      tool('browser_type', '在网页输入', 'Insert text into the focused editable field, or click and type into the editable element with the given ref. Use browser_press to submit with Enter.',
        Type.Object({ ref: Type.Optional(ref), text: Type.String({ minLength: 1, maxLength: 2000 }) }, object),
        input => browser.run({ action: 'type', ...input })),
      tool('browser_press', '在网页按键', 'Send a key to the webpage or game. Supports A–Z, 0–9, Space, Enter, Escape, Tab, Backspace, Delete, Home, End, PageUp, PageDown and the four Arrow keys. Hold a movement key for up to 1500 ms.',
        Type.Object({ key: Type.String({ pattern: '^(?:[a-zA-Z0-9]|Space|Enter|Escape|Tab|Backspace|Delete|Home|End|PageUp|PageDown|Arrow(?:Left|Right|Up|Down))$' }),
          holdMs: Type.Optional(Type.Integer({ minimum: 0, maximum: 1500 })) }, object), input => browser.run({ action: 'press', ...input })),
      tool('browser_screenshot', '截取网页', 'Capture the current visible viewport. Returns an image to vision-capable models along with viewport and image dimensions. Use a snapshot for DOM text.',
        Type.Object({}, object), () => browser.run({ action: 'screenshot' })),
    );
  }
  if (versioned) tools.push(tool('list_asset_versions', '查看素材版本', 'List versions of an asset from this project, most recent first.',
    Type.Object({ assetId: id }, object), async ({ assetId }) => ({ value: (await versionsFor(pool, projectId, assetId)).slice(0, 24)
      .map(({ id, ordinal, state, width, height, sha256 }) => ({ versionId: id, ordinal, state, width, height, sha256 })) })));
  if (canGenerate) tools.push(tool('generate_image', '生成或重绘图片',
    'Generate one image per call, with a distinct .png filename for each requested result. Use versionId for a project file, inspected conversation output or attached reference. Pass width, height and transparency separately. For a horizontal sprite strip set frames to its frame count.',
    Type.Object({ brief: Type.String({ minLength: 1, maxLength: 4000 }), filename: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })), versionId: Type.Optional(id),
      width: Type.Optional(size), height: Type.Optional(size), transparent: Type.Optional(Type.Boolean()),
      frames: Type.Optional(Type.Integer({ minimum: 2, maximum: 16 })), temporary: Type.Optional(Type.Boolean()) }, object),
    async input => {
      if (input.versionId) await pinAsset(input.versionId);
      if (options.generateImage) {
        stage.validateImageRequest(input);
        return { value: await options.generateImage(input) };
      }
      await stage.requestImage(input);
      return { value: { status: 'queued', referenceVersion: input.versionId } };
    }));
  return tools;
}
