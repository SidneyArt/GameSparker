import type pg from 'pg';
import { Type, type Static, type TSchema } from 'typebox';
import { Value } from 'typebox/value';
import { requireProject } from './access.ts';
import type { AgentStage } from './agent-stage.ts';
import { AppError } from './config.ts';
import { commentsFor, gallery, refreshHostCatalog, listTags, loadVersion, replaceTags, updateAsset, versionsFor } from './library.ts';
import { maxAgentReferenceBytes } from '../shared/contracts.ts';
import type { AgentApprovalIntent, ToolEvent, WorkspaceAction } from '../shared/contracts.ts';
import type { BrowserCommand, BrowserDocument, BrowserToolImage } from '../shared/browser-control.ts';
import { imageMimes, maxHtmlBytes, mediaKind } from '../shared/media.ts';

export interface TurnSink {
  text(delta: string): void;
  tool(event: ToolEvent): void;
  approve?(intent: AgentApprovalIntent): Promise<boolean>;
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

export function workspaceTools(pool: pg.Pool, projectId: string, login: string, stage: AgentStage, signal: AbortSignal, canGenerate: boolean, versioned: boolean,
  readPreviousGame: (offset: number) => Promise<unknown>, browser?: {
    run(command: BrowserCommand): Promise<ToolResult>;
    game(): Promise<BrowserDocument>;
  }): Tool[] {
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
  const inspect = ({ version, name, comments }: ReturnType<AgentStage['lookup']>) => ({
    name, filename: version.filename, mime: version.mime, kind: mediaKind(version.mime), bytes: version.bytes,
    width: version.width || undefined, height: version.height || undefined, sha256: version.sha256, ordinal: versioned ? version.ordinal : undefined, comments,
  });
  const size = Type.Integer({ minimum: 1, maximum: stage.byteLimit === undefined ? 2048 : 1024 });
  const padding = Type.Integer({ minimum: 0, maximum: 256 });
  const tools = [
    tool('create_html_game', '制作 HTML 游戏', 'Submit a complete playable single-file HTML game for the user to play and save. Inline the CSS, JavaScript and any media. Later calls in this turn replace the current game.',
      Type.Object({ filename: Type.String({ minLength: 1, maxLength: 120 }), html: Type.String({ minLength: 1, maxLength: maxHtmlBytes }) }, object),
      async ({ filename, html }) => ({ value: await stage.writeHtmlGame(filename, html) })),
    tool('read_previous_game', '读取上次游戏', 'Read the latest playable HTML game in this conversation for a requested revision. Use nextOffset to continue.',
      Type.Object({ offset: Type.Optional(Type.Integer({ minimum: 0, maximum: maxHtmlBytes })) }, object),
      async ({ offset = 0 }) => ({ value: await readPreviousGame(offset) })),
    tool('find_assets', '搜索项目资源', 'Search by name, description, folder or tag. Returns the exact project total, exact match count and up to 16 matching assets. An empty query matches all assets.',
      Type.Object({ query: Type.String({ maxLength: 160 }) }, object), async ({ query }) => {
        await refreshHostCatalog(pool, projectId);
        const data = await gallery(pool, projectId);
        const term = query.trim().toLocaleLowerCase();
        const matches = data.assets.filter(item => [item.name, item.folder, item.description, ...item.tags.map(tag => tag.name)]
          .some(text => text.toLocaleLowerCase().includes(term)));
        const assets = matches.slice(0, 16).map(item => ({
          assetId: item.id, versionId: item.latest.id, name: item.name, folder: item.folder, tags: item.tags.map(tag => tag.name),
          ...(versioned ? { version: item.latest.ordinal, state: item.latest.state } : {}), width: item.latest.width, height: item.latest.height,
        }));
        return { value: { projectTotal: data.assets.length, totalMatches: matches.length, assets } };
      }),
    tool('open_asset', '在界面打开素材', 'Open a selected asset in the current workspace and return its metadata and comments.',
      Type.Object({ assetId: id, versionId: id, tab: Type.Optional(versioned ? Type.Union([Type.Literal('info'), Type.Literal('comments'), Type.Literal('versions')])
        : Type.Union([Type.Literal('info'), Type.Literal('comments')])) }, object),
      async ({ assetId, versionId, tab = 'info' }) => {
        const reference = { assetId, versionId };
        const { name, version } = await loadVersion(pool, projectId, reference);
        const comments = await commentsFor(pool, versionId);
        return { value: inspect({ ...reference, name, version, comments }), action: { type: 'openAsset', reference, tab } };
      }),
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
    tool('get_asset_version', '读取引用素材', 'Read file type, metadata, available format details and comments from a file attached to this message.',
      Type.Object({ versionId: id }, object), async ({ versionId }) => {
        const ref = stage.lookup(versionId);
        const excerpt = ref.version.mime === 'text/markdown' || (ref.external && !imageMimes.includes(ref.version.mime))
          ? await stage.readAttachmentText(versionId) : undefined;
        return { value: { ...inspect(ref), ...await stage.formatDetails(versionId, signal), ...excerpt } };
      }),
    tool('read_attachment', '读取引用文件', 'Read a pinned file from this message. UTF-8 text uses character offsets; binary files return base64 chunks with byte offsets. Continue with nextOffset.',
      Type.Object({ versionId: id, offset: Type.Optional(Type.Integer({ minimum: 0, maximum: maxAgentReferenceBytes })) }, object), async ({ versionId, offset }) => {
        const part = await stage.readAttachmentText(versionId, offset);
        return { value: part ?? await stage.readAttachmentChunk(versionId, offset) };
      }),
    tool('run_action', '处理图片', 'Resize an attached image to a PNG canvas using nearest-neighbour sampling. Width and height include padding.',
      Type.Object({ versionId: id, width: size, height: size, padding }, object),
      async ({ versionId, width, height, padding }) => ({ value: await stage.resize(versionId, width, height, padding) })),
    tool('validate_candidate', '检查 PNG', 'Check the PNG against the final specification. The first check fixes the target for this turn.',
      Type.Object({ width: size, height: size, requireTransparent: Type.Boolean(), padding: Type.Optional(padding) }, object),
      async ({ width, height, requireTransparent, padding }) => {
        const value = await stage.validate(width, height, requireTransparent, padding);
        return { value, terminate: value.matched };
      }),
  ];
  if (browser) {
    const ref = Type.String({ pattern: '^e[1-9][0-9]{0,2}$' });
    const coordinate = Type.Integer({ minimum: 0, maximum: 8192 });
    tools.push(
      tool('browser_open', '打开网页', 'Open an HTTP(S) URL in the visible shared Agent browser tab for this conversation. Calls that interact with a page must run in order.',
        Type.Object({ url: Type.String({ minLength: 1, maxLength: 8192 }) }, object), ({ url }) => {
          const parsed = URL.parse(url);
          if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new AppError(400, '请输入有效的 HTTP 或 HTTPS 网址。');
          return browser.run({ action: 'open', target: { kind: 'url', url: parsed.href } });
        }),
      tool('browser_open_game', '打开游戏试玩', 'Open the latest HTML game in the visible shared Agent tab. Call this after create_html_game to immediately play the current draft. If no draft exists, opens the last game in this conversation. Opening resets game state.',
        Type.Object({}, object), async () => browser.run({ action: 'open', target: { kind: 'document', document: await browser.game() } })),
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
    'Submit one game image request. Use versionId for an attached reference. Keep the brief short and describe the visuals. Pass the requested width, height and transparency as separate fields. For a horizontal sprite strip, set frames to its frame count, using the reference dimensions when they show square frames. The workspace generates the candidate after this turn.',
    Type.Object({ brief: Type.String({ minLength: 1, maxLength: 4000 }), versionId: Type.Optional(id),
      width: Type.Optional(size), height: Type.Optional(size), transparent: Type.Optional(Type.Boolean()),
      frames: Type.Optional(Type.Integer({ minimum: 2, maximum: 16 })) }, object),
    async input => {
      await stage.requestImage(input);
      return { value: { status: 'queued', referenceVersion: input.versionId } };
    }));
  return tools;
}
