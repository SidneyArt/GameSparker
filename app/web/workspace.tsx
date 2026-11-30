import { getLanguage, uiText } from './language.ts';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode, SetStateAction } from 'react';
import type { AgentFollowupMode, AgentNotificationTarget, Asset, Comment, Gallery, LibraryEntryChange, MarkdownExcerpt, MarkdownQuote, Project, ProjectHost, Reference, Region, Runner, Tag, TrialStatus, Version } from '../shared/contracts.ts';
import { maxAgentReferences, projectUsesVersions } from '../shared/contracts.ts';
import { formatForFilename, imageMimes, matchesSemanticKind, mediaAccept, mediaKind, mimeNames, semanticAssetMetadata } from '../shared/media.ts';
import { whiteboardMime } from '../shared/whiteboard.ts';
import { maxProjectPath, validProjectNamePart } from '../shared/project-paths.ts';
import { projectHtmlPath } from './studio-playtest.ts';
import type { SemanticKind } from '../shared/media.ts';
import { api, apiList, describeError, fileSize, json, operationId, revalidatingApi } from './api.ts';
import { readBrowserPreference, writeBrowserPreference } from './browser-preferences.ts';
import { RenderErrorBoundary } from './render-error-boundary.tsx';
import { AgentPanel, useAgentRuntime } from './agent-panel.tsx';
import { useAgentBrowser } from './agent-browser.ts';
import { AgentHistory, AgentSessionTabs, agentSessionTitle, useAgentSessions } from './agent-sessions.tsx';
import { SubagentPanel, subagentTitle } from './agent-subagents.tsx';
import type { BrowserDocument } from './html-browser.tsx';
import { inferTemplatePreviewViewport, templatePreviewViewport, type BrowserViewport } from './browser-viewport-presets.ts';
import { AnnotatedHtmlBrowser, annotationFile, annotationPrompt } from './annotation-bindings.tsx';
import { VisualNoteViewer, type AnnotationActions } from './visual-annotation.tsx';
import type { VisualNote } from '../shared/visual-annotations.ts';
import { WorkspaceTabs } from './workspace-tabs.tsx';
import { addBrowserTab, addTerminalTab, closeBrowserTab, closeFixedTab, closeTerminalTab, closeWhiteboardTab, fixedTabs, layoutKey, moveTab, openFixedTab, openWhiteboardTab, readLayout, selectTab, sideOf, sides, splitTab, type Side } from './workspace-layout.ts';
import type { ComposerAttachments, ComposerReference, ComposerReferenceLimits, ComposerWhiteboardSelection } from './agent-panel.tsx';
import type { WhiteboardAgentSelection } from './whiteboard-pane.tsx';
import { Preview } from './preview.tsx';
import { InlineMediaPreview, MediaPreview } from './media-preview.tsx';
import type { VideoTool } from './video-tool-source.ts';
import { MediaThumbnail } from './media-thumbnail.tsx';
import { saveModelPictures, useModelThumbnails } from './model-thumbnails.ts';
import { SearchControls, SemanticSearchCriteria, SemanticSearchFeedback, useSemanticSearch } from './semantic-search.tsx';
import type { SearchImage } from './semantic-search.tsx';
import { VersionFoldersDialog } from './version-folders.tsx';
import { localProjectLibrary } from './local-project-library.ts';
import type { LibraryGallery } from './local-project-library.ts';
import { useRepositoryStatus } from './repository-status.ts';
import { VersionManagement } from './version-management.tsx';
import { ProjectPicker, ProjectPickerPopover, ProjectRail, projectHostForCreation } from './project-picker.tsx';
import { findProjectHost, projectHostId } from './project-hosts.ts';
import type { ProjectHostEntry, ProjectListPreferences } from './project-hosts.ts';
import type { HostCheck } from './host-management.tsx';
import { Brand } from './brand.tsx';
import { AssetBrowser, AssetDirectory, assetState, assetStateLabel, blankFilters, hasAssetFilters, matchesAsset, useColorFilter } from './asset-browser.tsx';
import { ProjectTagsDialog } from './project-tags-dialog.tsx';
import type { AssetFilters, AssetLayout, AssetScope, AssetSelectionMode } from './asset-browser.tsx';
import { assetDropReferences, hasAssetDrag, readDroppedAssets, type DroppedAssets } from './asset-drop.ts';
import { AssetContextMenu } from './asset-context-menu.tsx';
import { assetLibraryPath, LibraryEntryDialog } from './library-entry-dialog.tsx';
import type { LibraryEntryAction, LibraryEntryTarget } from './library-entry-dialog.tsx';
import { useDirectoryShortcuts } from './directory-shortcuts.tsx';
import type { AssetMenuItem, AssetMenuRequest, AssetMenuTarget, OpenAssetMenu } from './asset-context-menu.tsx';
import { Icon, PanelResize, ToolPopover, useViewportWidth } from './workspace-chrome.tsx';
import { stepOption } from './wheel-select.ts';
import { TrialFooter } from './trial.tsx';
import type { ConnectionSnapshot } from './project-connection.ts';
import { copyText } from './agent-copy.tsx';
import type { DesktopDragAsset } from './desktop.ts';
import { desktop } from './desktop.ts';
import { AccountMenu } from './account-menu.tsx';
import { UpdateButton } from './update-button.tsx';
import { embeddedTerminals } from './remote-terminal.ts';
import { studioTerminal } from './studio-terminal.ts';
import { copyStudioAssets, readStudioAssets, type ClipboardAsset } from './studio-clipboard.ts';
import { saveStudioLocalFile, studioLocalFolders, supportsStudioLocalFolders } from './studio-local-folders.ts';
import type { BrowserState, BrowserTarget, TerminalLocation, Theme, ThemePreference } from './desktop.ts';

const TerminalPane = lazy(() => import('./terminal-pane.tsx').then(module => ({ default: module.TerminalPane })));
const WhiteboardPane = lazy(() => import('./whiteboard-pane.tsx').then(module => ({ default: module.WhiteboardPane })));

interface Props {
  active?: boolean;
  competition?: boolean;
  layoutRevision?: string;
  templatePreview?: string;
  defaultTemplatePreview?: string;
  templatePreviewOrientation?: 'portrait' | 'landscape';
  templateAssets?: boolean;
  onTemplateOpened?(): void;
  project: Project;
  projects: Project[];
  hosts: ProjectHostEntry[];
  hostChecks?: Readonly<Record<string, HostCheck>>;
  localHostname?: string;
  clientVersion: string;
  projectPreferences: ProjectListPreferences;
  onProjectPreferences(preferences: ProjectListPreferences): void;
  runner: Runner;
  choose(id: string): void;
  create(host?: ProjectHost): void;
  configureProject?(item: Project, connectSvn?: boolean): void;
  changeProjectIcon?(item: Project): void;
  deleteProject?(item: Project): void;
  manageHosts?: () => void;
  openGuide?(): void;
  settings?: () => void;
  openPlugins?: () => void;
  appSettings?(): void;
  home?: ReactNode;
  settingsPanel?: ReactNode;
  showHome(): void;
  capabilitiesRevision: number;
  followupMode: AgentFollowupMode;
  theme: Theme;
  themePreference: ThemePreference;
  onTheme(preference: ThemePreference): void;
  canCreate: boolean;
  connection: ConnectionSnapshot & { retry(): void };
  trial?: TrialStatus;
  agentNotification?: AgentNotificationTarget;
  onAgentNotificationHandled?(target: AgentNotificationTarget, error?: string): void;
}

const empty: Gallery = { assets: [], tags: [], folders: [] };
const recentAssetLimit = 8;
const tagStatus = { queued: '等待匹配标签', running: '正在识别图片', matched: '已匹配项目标签', empty: '没有匹配的标签', failed: '标签匹配失败', superseded: '已保留手动标签' };
const versionLabel = (item: Version) => `V${item.ordinal}`;
const themeOptions = [
  ['light', 'sun', '浅色主题'],
  ['dark', 'moon', '深色主题'],
  ['system', 'monitor', '跟随系统'],
] as const;
const loadWidth = (panel: string) => {
  try { return Number((desktop ? sessionStorage : localStorage).getItem('gamesparker-ui-width:' + panel)) || 0; } catch { return 0; }
};
const storeWidth = (panel: string, width: number) => {
  try { (desktop ? sessionStorage : localStorage).setItem('gamesparker-ui-width:' + panel, String(width)); } catch {}
};
const fitWidth = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const directoryRailWidth = 44;
const deviceFrameKey = 'gamesparker-browser-phone-frame';
const displayCutoutKey = 'gamesparker-browser-display-cutout';
const foldCreaseKey = 'gamesparker-browser-fold-crease';
const detailMinimum = 192;
const semanticAccuracyKey = 'gamesparker-semantic-accuracy';
const defaultSemanticAccuracy = 45;

function loadFavorites(key: string): string[] {
  try {
    const values: unknown = JSON.parse(readBrowserPreference(key) || '[]');
    return Array.isArray(values) ? values.filter((item): item is string => typeof item === 'string') : [];
  } catch { return []; }
}

function AssetPreviewSteps({ assets, index, disabled, open }: {
  assets: readonly Asset[]; index: number; disabled: boolean; open(item: Asset): void;
}) {
  const [pending, setPending] = useState<{ key: 'ArrowLeft' | 'ArrowRight'; targetId: string }>();
  const steps = [
    { key: 'ArrowLeft', label: '上一个资源', arrow: '←', item: assets[index - 1] ?? assets[assets.length - 1], wraps: index === 0,
      hint: '已到第一个资源，再按一次跳到最后一个。' },
    { key: 'ArrowRight', label: '下一个资源', arrow: '→', item: assets[index + 1] ?? assets[0], wraps: index === assets.length - 1,
      hint: '已到最后一个资源，再按一次回到第一个。' },
  ] as const;
  const confirmation = steps.find(step => step.wraps && pending?.key === step.key && pending.targetId === step.item.id);

  return <div className="asset-preview-steps" role="group" aria-label={uiText('切换预览资源')}>
    {steps.map(step => <button key={step.key} type="button" className="asset-preview-step" aria-label={uiText(step.label)}
      aria-keyshortcuts={step.key} title={`${uiText(step.label)} (${step.arrow})`} disabled={disabled}
      data-wrap={step.wraps || undefined} data-confirming={confirmation === step || undefined}
      onKeyDown={event => {
        if (step.wraps && event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
      }} onClick={() => {
        if (step.wraps && confirmation !== step) {
          setPending({ key: step.key, targetId: step.item.id });
          return;
        }
        setPending(undefined);
        open(step.item);
      }}>
      <Icon name="down" />
    </button>)}
    {confirmation && <div className="asset-preview-wrap-hint" role="status" data-direction={confirmation.key}>{uiText(confirmation.hint)}</div>}
  </div>;
}

export const embeddedProject = window.parent !== window && location.hostname.endsWith('.gamesparker-ssh.invalid');

export function WorkspaceRail({ picker, home, showHome, canCreate, create, manageHosts, appSettings, themePreference, onTheme, trial, openPicker, desktopPresentation }:
  Pick<Props, 'showHome' | 'canCreate' | 'create' | 'manageHosts' | 'appSettings' | 'themePreference' | 'onTheme'> & {
    picker: Parameters<typeof ProjectRail>[0]; home?: boolean; trial?: boolean; desktopPresentation?: boolean; openPicker(): void;
  }) {
  return <aside className="utility-rail" aria-label={uiText("快捷栏")}>
      <button type="button" className="logo-button" aria-label={uiText("打开主页")} title={uiText("打开主页")}
        aria-current={home ? 'page' : undefined} onClick={showHome}>
        <Brand />
      </button>
      <ProjectPickerPopover {...picker} create={canCreate ? create : undefined} manageHosts={manageHosts} desktopPresentation={desktopPresentation} />
      <ProjectRail {...picker} desktopPresentation={desktopPresentation} />
      {(canCreate || desktopPresentation) && <button className="plain-icon rail-create-project" title={uiText("新建工程")} aria-label={uiText("新建工程")}
        disabled={!canCreate} onClick={() => create()}><Icon name="plus" /></button>}
      <div className="rail-footer">
        <ToolPopover label="" title={uiText("切换颜色主题")} placement="above" icon={themeOptions.find(([value]) => value === themePreference)?.[1]}
          cycle={direction => {
            const next = stepOption(themeOptions.map(([value]) => value), themePreference, direction);
            if (next) onTheme(next);
          }}>
          {close => <div className="theme-options" role="group" aria-label={uiText("颜色主题")}>
            {themeOptions.map(([value, icon, label]) => <button key={value} type="button" aria-pressed={themePreference === value}
              onClick={() => { onTheme(value); close(); }}>
              <Icon name={icon} /><span>{uiText(label)}</span>{themePreference === value && <Icon name="check" className="theme-check" />}
            </button>)}
          </div>}
        </ToolPopover>
        {(manageHosts || desktopPresentation) && <button className="plain-icon" type="button" aria-label={uiText("主机配置")} title={uiText("主机配置")}
          disabled={!manageHosts} onClick={manageHosts}><Icon name="hosts" /></button>}
        {appSettings && <button className="plain-icon" type="button" aria-label={uiText("应用设置")} title={uiText("应用设置")} onClick={appSettings}><Icon name="settings" /></button>}
      </div>
      {desktop?.update && !trial && <UpdateButton bridge={desktop.update} />}
      {(desktop?.account || desktopPresentation) && !trial ? <AccountMenu bridge={desktop?.account} update={desktop?.update} /> : <button className="account-avatar" type="button" aria-label={uiText("当前工程")} title={uiText("当前工程")} aria-haspopup="dialog"
        onClick={openPicker}>{trial ? uiText("访") : <Icon name="user" />}</button>}
    </aside>;
}

export function Workspace({ active = true, competition = false, layoutRevision, project, projects, hosts, hostChecks, projectPreferences, onProjectPreferences, runner, choose, create,
  configureProject, changeProjectIcon, deleteProject, manageHosts, openGuide, settings, openPlugins, appSettings, canCreate, connection, trial, capabilitiesRevision, followupMode,
  theme, themePreference, onTheme, agentNotification, onAgentNotificationHandled, templatePreview, defaultTemplatePreview, templatePreviewOrientation, templateAssets, onTemplateOpened, home, settingsPanel, showHome, localHostname, clientVersion }: Props) {
  const screen = settingsPanel ? 'settings' : home ? 'home' : undefined;
  const desktopPresentation = Boolean(desktop || competition);
  const terminalBridge = desktop?.terminal ?? embeddedTerminals ?? (competition && project.location?.host.kind === 'ssh' ? studioTerminal : undefined);
  const browserFolders = useMemo(() => competition && !project.location && supportsStudioLocalFolders()
    ? studioLocalFolders(project.id) : undefined, [competition, project.id, project.location]);
  const folderBridge = desktop?.versionFolders ?? browserFolders;
  const versioned = projectUsesVersions(project);
  const projectDirectory = project.location?.directory;
  const rootFolderName = projectDirectory?.split(project.location?.host.kind === 'ssh' ? '/' : /[\\/]/).filter(Boolean).at(-1)
    || projectDirectory || project.name;
  const online = connection.state === 'connected';
  const [loaded, setLoaded] = useState<{ revision: number; gallery: Gallery }>();
  const ready = online && loaded?.revision === connection.revision;
  const gallery = ready ? loaded.gallery : empty;
  const [libraryError, setLibraryError] = useState('');
  const [panes, setPanes] = useState(() => {
    const layout = readLayout(project.id, undefined, layoutRevision);
    if (desktop) layout.width = loadWidth('split:' + project.id);
    return layout;
  });
  const [draggingTab, setDraggingTab] = useState(false);
  useEffect(() => {
    const endDrag = () => setDraggingTab(false);
    document.addEventListener('dragend', endDrag);
    return () => document.removeEventListener('dragend', endDrag);
  }, []);
  const browserTabs = panes.browsers;
  const [showDeviceFrame, setShowDeviceFrame] = useState(() => readBrowserPreference(deviceFrameKey) !== 'off');
  function changeDeviceFrame(show: boolean) {
    setShowDeviceFrame(show);
    writeBrowserPreference(deviceFrameKey, show ? 'on' : 'off');
  }
  const [showDisplayCutout, setShowDisplayCutout] = useState(() => readBrowserPreference(displayCutoutKey) !== 'off');
  function changeDisplayCutout(show: boolean) {
    setShowDisplayCutout(show);
    writeBrowserPreference(displayCutoutKey, show ? 'on' : 'off');
  }
  const [showFoldCrease, setShowFoldCrease] = useState(() => readBrowserPreference(foldCreaseKey) !== 'off');
  function changeFoldCrease(show: boolean) {
    setShowFoldCrease(show);
    writeBrowserPreference(foldCreaseKey, show ? 'on' : 'off');
  }
  const boardEditors = useRef(new Map<string, { flush(): Promise<void> }>());
  const [whiteboardsWithTemplates, setWhiteboardsWithTemplates] = useState<Set<string>>(() => new Set());
  const lastGallery = useRef<LibraryGallery>(empty);
  const terminals = useRef(new Map<string, Promise<TerminalLocation>>());
  useEffect(() => {
    const active = terminals.current;
    return () => {
      for (const id of active.keys()) void terminalBridge?.close(id).catch(() => {});
      active.clear();
    };
  }, [terminalBridge]);
  useEffect(() => {
    const saved = panes.terminals.reduce((layout, tab) => closeTerminalTab(layout, tab.id), panes);
    const closedFixed = fixedTabs.filter(id => !saved.left.ids.includes(id) && !saved.right.ids.includes(id));
    writeBrowserPreference(layoutKey(project.id), JSON.stringify({ ...saved, closedFixed, revision: layoutRevision }));
  }, [layoutRevision, project.id, panes]);
  const activate = useCallback((id: string) => setPanes(current => selectTab(current, id)), []);
  const focusSide = (side: Side) => setPanes(current => current.focus === side ? current : { ...current, focus: side });
  const agent = useAgentSessions(project.id);
  const [notificationRun, setNotificationRun] = useState<AgentNotificationTarget>();
  const activeAgentTab = useRef(agent.active);
  activeAgentTab.current = agent.active;
  const composerAttachments = useRef(new Map<string, ComposerAttachments>());
  const [whiteboardSelection, setWhiteboardSelection] = useState<ComposerWhiteboardSelection & { boardId: string }>();
  const [layout, setLayout] = useState<AssetLayout>('grid');
  const [thumb, setThumb] = useState(168);
  const [scope, setScope] = useState<AssetScope>('all');
  const [folder, setFolder] = useState<string | null>('');
  const [query, setQuery] = useState('');
  const [semantic, setSemantic] = useState(false);
  const [semanticAccuracy, setSemanticAccuracy] = useState(() => {
    const saved = Number(readBrowserPreference(semanticAccuracyKey) ?? defaultSemanticAccuracy);
    return Number.isFinite(saved) ? Math.min(100, Math.max(0, Math.round(saved))) : defaultSemanticAccuracy;
  });
  const [searchImage, setSearchImage] = useState<SearchImage>();
  const [searchRetry, setSearchRetry] = useState(0);
  const [completedSearchPulse, setCompletedSearchPulse] = useState<symbol>();
  const [{ savedFilters, includeSubfolders }, setAssetFilters] = useState({ savedFilters: blankFilters, includeSubfolders: false });
  const setFilters = useCallback((update: SetStateAction<AssetFilters>) => {
    setAssetFilters(current => {
      const next = typeof update === 'function' ? update(current.savedFilters) : update;
      if (next === current.savedFilters) return current;
      const visible = versioned ? next : { ...next, status: '' };
      return { savedFilters: next, includeSubfolders: hasAssetFilters(visible) };
    });
  }, [versioned]);
  const setIncludeSubfolders = (includeSubfolders: boolean) =>
    setAssetFilters(current => ({ ...current, includeSubfolders }));
  const filters = useMemo(() => versioned || !savedFilters.status ? savedFilters : { ...savedFilters, status: '' }, [versioned, savedFilters]);
  const folderFavoritesKey = 'gamesparker-folder-favorites:' + project.id;
  const [favorites, setFavorites] = useState(() => loadFavorites('gamesparker-favorites:' + project.id));
  const favoriteIds = useMemo(() => new Set(favorites), [favorites]);
  const [favoriteFolders, setFavoriteFolders] = useState(() => [...new Set(loadFavorites(folderFavoritesKey).filter(Boolean))]);
  useEffect(() => {
    writeBrowserPreference(folderFavoritesKey, JSON.stringify(favoriteFolders));
  }, [folderFavoritesKey, favoriteFolders]);
  const [selections, setSelections] = useState<Reference[]>([]);
  const picked = selections.length === 1 ? selections[0] : undefined;
  const selectedReferences = useMemo(() => new Map(selections.map(item => [item.assetId, item])), [selections]);
  const [versions, setVersions] = useState<Version[]>([]);
  const [comments, setComments] = useState<Comment[]>([]);
  const [viewNote,setViewNote] = useState<VisualNote>();
  const [palette, setPalette] = useState<string[]>([]);
  const [large, setLarge] = useState(false);
  const [compare, setCompare] = useState<Version | null>(null);
  const [tab, setTab] = useState<'info' | 'comments' | 'versions' | 'preview'>('info');
  const [previewInspector, setPreviewInspector] = useState<HTMLDivElement | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [region, setRegion] = useState<Region | null>(null);
  const [feedback, setFeedback] = useState('');
  const [markdownQuote, setMarkdownQuote] = useState<{ sessionId: string; quote: MarkdownQuote }>();
  const markdownDrafts = useRef(new Map<string, string>());
  const [collapseDetail, toggleDetail] = useState(true);
  const [directoryCollapsed, setDirectoryCollapsed] = useState(false);
  const [directoryReveal, setDirectoryReveal] = useState<{ folder?: string }>();
  const [assetLocation, setAssetLocation] = useState<{ id: string }>();
  const [detailsDrawer, setDetailsDrawer] = useState(false);
  const [directoryWidth, setDirectoryWidth] = useState(() => loadWidth('directory'));
  const [detailWidth, setDetailWidth] = useState(() => loadWidth('details'));
  const [projectPickerOpen, setProjectPickerOpen] = useState(false);
  const workspaceDialog = useRef<HTMLDialogElement>(null);
  const [versionFolderDialog, setVersionFolderDialog] = useState<{ folder: string | null; connect?: boolean }>();
  const [assetMenu, setAssetMenu] = useState<AssetMenuRequest>();
  const [entryDialog, setEntryDialog] = useState<{ target: LibraryEntryTarget; action: LibraryEntryAction }>();
  const [tagManager, setTagManager] = useState<'manage' | 'create'>();
  const [tagPickerAsset, setTagPickerAsset] = useState<string>();
  const [pendingTags, setPendingTags] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const shortcuts = useDirectoryShortcuts(project.id, gallery.assets, setError, competition ? document => addBrowser({ kind: 'document', document }) : undefined);
  const [notice, updateNotice] = useState<{ text:string }>();
  const setNotice = useCallback((text: string) => updateNotice(text ? {text} : undefined), []);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => updateNotice(undefined), 4000);
    return () => clearTimeout(timer);
  }, [notice]);
  const fileDrag = useMemo(() => {
    const bridge = desktop?.fileDrag;
    if (!bridge?.referencesFor) return;
    return {
      async prepare(asset: Asset) {
        const multiple = selectedReferences.size > 1 && selectedReferences.has(asset.id);
        const assets = multiple ? gallery.assets.filter(item => selectedReferences.has(item.id)) : [asset];
        if (multiple && assets.length !== selectedReferences.size) throw new Error('选择中的资源已变化，请重新选择。');
        return bridge.prepare(assets.map(({ projectId, latest }) => ({ projectId,
          fileUrl: latest.fileUrl, filename: latest.filename, sha256: latest.sha256, bytes: latest.bytes })));
      },
      start: bridge.start,
      onError: setError,
      onNotice: setNotice,
    };
  }, [gallery.assets, selectedReferences]);
  const pasteDestination = useRef<{folder:string; expires:number} | undefined>(undefined);
  const uploadInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const versionInput = useRef<HTMLInputElement>(null);
  const commentRow = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const focusSearchOnOpen = useRef(false);
  const directoryToggle = useRef<HTMLButtonElement>(null);
  const assetScroll = useRef<HTMLDivElement>(null);
  const previewScene = useRef<HTMLDivElement>(null);
  const previousScroll = useRef(0);
  const galleryRequests = useRef({ sent: 0, applied: 0 });
  const tagRegion = useRef<HTMLDivElement>(null);
  const tagPickerButton = useRef<HTMLButtonElement>(null);
  const viewportWidth = useViewportWidth();
  const split = panes.left.ids.length > 0 && panes.right.ids.length > 0;
  const compact = split && viewportWidth <= 820;
  const singlePane = compact || !split;
  const visibleTab = (id: string) => {
    const side = sideOf(panes, id);
    return panes[side].active === id && (!compact || panes.focus === side);
  };
  const assetSide = sideOf(panes, 'assets');
  const agentSide = sideOf(panes, 'agent');
  const assetVisible = visibleTab('assets');
  const agentVisible = visibleTab('agent');
  const versionsVisible = visibleTab('versions');
  const [openedVersions, setOpenedVersions] = useState(versionsVisible);
  useEffect(() => { if (versionsVisible) setOpenedVersions(true); }, [versionsVisible]);
  const railWidth = viewportWidth <= 760 ? 44 : 48;
  const maxLeft = Math.max(240, viewportWidth - railWidth - 260);
  const defaultLeftWidth = desktopPresentation ? Math.min(480, Math.round((viewportWidth - railWidth) * 480 / 1392))
    : viewportWidth >= 1750 ? 360 : viewportWidth < 1440 ? 300 : 320;
  const leftWidth = fitWidth(panes.width || defaultLeftWidth, 240, maxLeft);
  const assetWidth = singlePane ? viewportWidth - railWidth : assetSide === 'left' ? leftWidth : viewportWidth - railWidth - leftWidth;
  const detailCompact = assetWidth < 650;
  const wide = viewportWidth >= 1750;
  const isLibrary = online && assetVisible && !large;
  useLayoutEffect(() => {
    if (!isLibrary || !ready || !focusSearchOnOpen.current) return;
    focusSearchOnOpen.current = false;
    searchInput.current?.focus({ preventScroll: true });
  }, [isLibrary, ready]);
  const hasInspector = assetVisible;
  const detailsDocked = online && hasInspector && !detailCompact && !collapseDetail;
  const detailsVisible = online && hasInspector && (detailCompact ? detailsDrawer : detailsDocked);
  const directoryVisible = isLibrary && !directoryCollapsed;
  const panelBudget = assetWidth - (assetWidth <= 720 ? 140 : 270);
  const minLibraryWidth = assetWidth <= 460 ? 220 : 155;
  const directoryBudget = Math.min(panelBudget, assetWidth - minLibraryWidth);
  const preferredDetail = fitWidth(detailWidth || (wide ? 240 : 224), detailMinimum, 520);
  const directoryMinimum = assetWidth <= 550 ? Math.min(140, Math.max(44, directoryBudget)) : 180;
  const maxDirectory = fitWidth(directoryBudget - (detailsDocked ? preferredDetail : 0), directoryMinimum, 360);
  const directorySize = fitWidth(directoryWidth || (desktopPresentation ? 180 : wide ? 200 : viewportWidth < 1440 ? 180 : 188), directoryMinimum, maxDirectory);
  const maxDetail = fitWidth(panelBudget - (directoryVisible ? directorySize : isLibrary ? directoryRailWidth : 0), detailMinimum, 520);
  const detailSize = fitWidth(preferredDetail, detailMinimum, maxDetail);
  const prefix = `/projects/${project.id}`;
  const readOnly = (!online || Boolean(trial && trial.state !== 'active') || (competition && project.role !== 'owner'));
  const agentRuntime = useAgentRuntime(project, readOnly, Boolean(trial), capabilitiesRevision + connection.revision);
  const executionHost = findProjectHost(hosts, project.location?.host.kind === 'ssh' && !trial ? projectHostId(project.location.host) : 'service');
  const executionHostname = agentRuntime.onDesktop ? localHostname
    : executionHost?.hostname || (executionHost && hostChecks?.[executionHost.id]?.hostname);
  const asset = gallery.assets.find(item => item.id === picked?.assetId);
  const pinnedFile = picked && markdownDrafts.current.has(picked.versionId);
  const selection = !versioned && !pinnedFile && asset && picked?.versionId !== asset.latest.id
    ? { assetId: asset.id, versionId: asset.latest.id } : picked;
  const version = asset?.latest.id === selection?.versionId ? asset?.latest : versions.find(item => item.id === selection?.versionId);
  const assetPath = asset && `${prefix}/assets/${asset.id}`;
  const versionPath = version && `${assetPath}/versions/${version.id}`;
  const currentVersionPath = useRef(versionPath);
  currentVersionPath.current = versionPath;
  async function attachNote(note: VisualNote, source?: string) {
    const sessionId = activeAgentTab.current;
    const file = await annotationFile(note);
    if (!sessionId || !composerAttachments.current.get(sessionId)?.add([file], annotationPrompt(note, source, getLanguage()))) {
      throw new Error('当前会话无法添加批注，请检查附件数量及大小。');
    }
    if (activeAgentTab.current === sessionId) showAgent();
  }
  const annotationActions: AnnotationActions | undefined = versionPath && !readOnly ? {
    notes: comments.flatMap(comment => comment.visual ? [comment.visual] : []),
    attach: note => attachNote(note,version?.filename),
    async save(input) {
      const note = await api<VisualNote>(versionPath + '/visual-notes',json('POST',input));
      void apiList<Comment>(versionPath + '/comments').then(rows => {
        if (currentVersionPath.current === versionPath) setComments(rows);
        if (version) updateReferenceCount(version.id, rows.length);
      }).catch(cause => setError(describeError(cause)));
      void refresh().catch(cause => setError(describeError(cause)));
      return note;
    },
  } : undefined;
  const canWriteProject = project.role === 'owner' && (!trial || trial.state === 'active');
  const editable = canWriteProject && online;
  const repositoryStatus=useRepositoryStatus(project,gallery.assets,active && editable && !screen && (versionsVisible || assetVisible || !!versionFolderDialog), competition);
  useLayoutEffect(() => {
    const dialog = workspaceDialog.current;
    if (!projectPickerOpen || !dialog || dialog.open) return;
    dialog.showModal();
    dialog.querySelector('input')?.focus({ preventScroll: true });
  }, [projectPickerOpen]);
  const remoteProject = project.location?.host.kind === 'ssh' || connection.source === 'ssh';
  const localProject = project.location?.host.kind === 'local';
  const boardUpgrade = localProject && !desktop?.projectDirectories?.supportsWhiteboards
    ? '编辑本机白板需要 Game Sparker Windows 客户端 0.1.25 或更高版本。' : undefined;
  const boardForAgent = active && !screen && ready && editable && !boardUpgrade
    ? panes.whiteboards.find(tab => panes[sideOf(panes, tab.id)].active === tab.id)?.id : undefined;
  const localLibrary = useMemo(() => localProject ? localProjectLibrary(project.id, desktop?.projectDirectories) : undefined, [project.id, localProject]);
  function saveFile<T extends Reference>(work: () => Promise<T>) {
    return localLibrary ? localLibrary.save(work, ref => [ref]) : work();
  }
  const previewKind = assetVisible && large && version ? mediaKind(version.mime) : undefined;
  const markdownPreviewVersion = editable && previewKind === 'markdown' ? version?.id : undefined;
  useLayoutEffect(() => { setMarkdownQuote(undefined); }, [markdownPreviewVersion]);
  const canTrim = (previewKind === 'audio' || previewKind === 'video') && editable && version?.id === asset?.latest.id;
  const previewTabTitle = previewKind === 'model' ? '预览' : previewKind === 'markdown' ? '大纲' : undefined;
  const detailTab = (tab === 'versions' && !versioned) || (tab === 'preview' && !previewTabTitle) ? 'info' : tab;
  const previewToolsVisible = detailTab === 'preview' && detailsVisible;
  const tagPickerOpen = editable && Boolean(asset && tagPickerAsset === asset.id);
  const availableTags = tagPickerOpen && asset ? gallery.tags.filter(tag => !asset.tags.some(item => item.id === tag.id)) : [];
  const lastTag = asset?.tags.at(-1);
  const waiting = gallery.assets.some(item => item.tagStatus === 'queued' || item.tagStatus === 'running');

  const readGallery = useMemo(() => localLibrary?.gallery ?? revalidatingApi<LibraryGallery>(prefix + '/gallery'), [localLibrary, prefix]);
  const refresh = useCallback(async () => {
    if (!online) return;
    const requests = galleryRequests.current;
    const request = ++requests.sent;
    try {
      const next = await readGallery();
      if (requests !== galleryRequests.current || request <= requests.applied) return;
      requests.applied = request;
      setLibraryError('');
      if (next.localIndexIssue && next.localIndexIssue !== lastGallery.current.localIndexIssue) setNotice(next.localIndexIssue);
      const tagIds = new Set(next.tags.map(tag => tag.id));
      setFilters(current => current.tags.every(id => tagIds.has(id)) ? current : { ...current, tags: current.tags.filter(id => tagIds.has(id)) });
      lastGallery.current = next;
      setLoaded(current => current?.revision === connection.revision && current.gallery === next
        ? current : { revision: connection.revision, gallery: next });
    } catch (cause) {
      if (requests !== galleryRequests.current || request < requests.applied) return;
      setLibraryError(describeError(cause));
      if (localLibrary) { setLoaded(undefined); connection.retry(); }
      if (remoteProject && (cause instanceof TypeError || (cause instanceof Error && [403, 404, 409, 502, 503, 504].includes(Number(cause.cause))))) {
        requests.applied = request;
        setLoaded(undefined);
        connection.retry();
      }
      throw cause;
    }
  }, [online, readGallery, connection.revision, connection.retry, remoteProject, localLibrary, setFilters, setNotice]);
  useModelThumbnails(gallery.assets, active && editable && !screen, refresh);
  useEffect(() => {
    void refresh().catch(() => {});
    return () => { galleryRequests.current = { sent: 0, applied: 0 }; };
  }, [refresh]);
  useEffect(() => {
    if (!active || screen || !online || (!waiting && !remoteProject && !localLibrary)) return;
    let pending = false, stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const interval = waiting ? 1200 : 10_000;
    const schedule = () => {
      clearTimeout(timer);
      if (!stopped && !document.hidden) timer = setTimeout(update, interval);
    };
    function update() {
      clearTimeout(timer);
      if (stopped || pending || document.hidden) return;
      pending = true;
      void refresh().catch(() => {}).finally(() => { pending = false; schedule(); });
    }
    schedule();
    window.addEventListener('focus', update);
    document.addEventListener('visibilitychange', update);
    return () => {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener('focus', update);
      document.removeEventListener('visibilitychange', update);
    };
  }, [active, screen, refresh, online, waiting, remoteProject, localLibrary]);
  useEffect(() => {
    if (!online) {
      setVersionFolderDialog(undefined); setAssetMenu(undefined); setDetailsDrawer(false);
      setError(''); setNotice('');
    }
  }, [online]);
  useEffect(() => desktop?.onAssetSaved(filename => setNotice(uiText('已保存 {0}', filename))), []);
  useEffect(() => {
    if (!tagPickerOpen || tagManager) return;
    function closeTagPickerOutside(event: MouseEvent) {
      if (tagRegion.current && !event.composedPath().includes(tagRegion.current)) setTagPickerAsset(undefined);
    }
    document.addEventListener('click', closeTagPickerOutside, true);
    return () => document.removeEventListener('click', closeTagPickerOutside, true);
  }, [tagPickerOpen, tagManager]);
  useEffect(() => {
    if (!online || !selection || (!versioned && selection.versionId === asset?.latest.id)) { setVersions([]); return; }
    const controller = new AbortController();
    void apiList<Version>(`${prefix}/assets/${selection.assetId}/versions`, { signal: controller.signal }).then(rows => {
      if (!controller.signal.aborted) setVersions(rows);
    })
      .catch(cause => { if (!controller.signal.aborted) setError(describeError(cause)); });
    return () => controller.abort();
  }, [prefix, online, versioned, selection?.assetId, selection?.versionId, asset?.latest.id]);
  useEffect(() => {
    setComments([]); setPalette([]); setFeedback(''); setRegion(null); setHighlight(null); setCompare(null);
    if (!online || !selection) return;
    const controller = new AbortController();
    const url = `${prefix}/assets/${selection.assetId}/versions/${selection.versionId}`;
    void apiList<Comment>(url + '/comments', { signal: controller.signal }).then(rows => {
      if (controller.signal.aborted) return;
      setComments(rows); updateReferenceCount(selection.versionId, rows.length);
    }).catch(cause => { if (!controller.signal.aborted) setError(describeError(cause)); });
    void apiList<string>(url + '/palette', { signal: controller.signal }).then(colors => {
      if (!controller.signal.aborted) setPalette(colors);
    }).catch(() => {});
    return () => controller.abort();
  }, [prefix, online, selection?.assetId, selection?.versionId]);

  const showAgent = useCallback(() => {
    activate('agent'); setDetailsDrawer(false); agent.setHistory(false);
  }, [activate, agent.setHistory]);
  useEffect(() => {
    if (!agentNotification || agent.loading) return;
    const request = new AbortController();
    void agent.refresh(request.signal).then(conversations => {
      if (request.signal.aborted) return;
      if (conversations?.some(item => item.id === agentNotification.conversationId)) {
        agent.openTab(agentNotification.conversationId);
        setNotificationRun(agentNotification);
        showAgent();
        onAgentNotificationHandled?.(agentNotification);
      } else onAgentNotificationHandled?.(agentNotification, conversations ? '找不到这条通知对应的会话。' : '暂时无法读取通知对应的会话。');
    });
    return () => request.abort();
  }, [agentNotification, agent.loading, agent.refresh, agent.openTab, onAgentNotificationHandled, showAgent]);
  function updateReferenceCount(versionId: string, count: number) {
    agent.updateTabs(tab => tab.references.some(ref => ref.versionId === versionId && ref.count !== count)
      ? { ...tab, references: tab.references.map(ref => ref.versionId === versionId ? { ...ref, count } : ref) } : tab);
  }
  async function closeAgentTabs(ids: string[]) {
    const focused = ids.some(id => document.getElementById('agent-tab-' + id)?.parentElement?.contains(document.activeElement));
    const results = await Promise.allSettled(ids.map(async id => {
      const composer = composerAttachments.current.get(id);
      if (composer?.busy) throw new Error('有会话正在提交，请稍后再关闭。');
      await composer?.saveDraft();
      if (composerAttachments.current.get(id)?.busy) throw new Error('有会话正在提交，请稍后再关闭。');
      return id;
    }));
    agent.closeTabs(results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []));
    const failed = results.find(result => result.status === 'rejected');
    if (failed) setError(describeError(failed.reason));
    if (focused) requestAnimationFrame(() => {
      if (document.activeElement === document.body) document.querySelector<HTMLElement>('#agent-panel [role="tab"][tabindex="0"]')?.focus();
    });
  }
  async function reloadAgentTab(id: string) {
    const composer = composerAttachments.current.get(id);
    if (!composer) return;
    await Promise.all([composer.reloadHistory(), agentRuntime.reload(), agent.refresh().then(rows => {
      if (!rows) throw new Error('无法重新读取会话。');
    })]);
  }
  const showDetails = useCallback(() => {
    toggleDetail(false);
    if (detailCompact) setDetailsDrawer(true);
  }, [detailCompact]);
  const closeDetails = useCallback(() => { toggleDetail(true); setDetailsDrawer(false); }, []);
  function showPreviewTools() { setTab('preview'); showDetails(); }
  function collapseDirectory() {
    setDirectoryWidth(loadWidth('directory'));
    setDirectoryCollapsed(true);
    requestAnimationFrame(() => directoryToggle.current?.focus({ preventScroll: true }));
  }
  function expandDirectory() {
    setDirectoryCollapsed(false);
  }
  function revealDirectory(folder?: string) {
    expandDirectory();
    setDirectoryReveal({ folder });
  }
  const select = useCallback((ref?: Reference) => { setSelections(ref ? [ref] : []); }, []);
  const selectAssets = useCallback((items: Asset[], mode: AssetSelectionMode) => {
    const next = items.map(item => ({ assetId: item.id, versionId: item.latest.id }));
    setTab('info'); setTagPickerAsset(undefined);
    setSelections(current => {
      if (mode === 'replace') return next;
      const byId = new Map(current.map(ref => [ref.assetId, ref]));
      for (const item of next) {
        if (mode === 'toggle' && byId.has(item.assetId)) byId.delete(item.assetId);
        else byId.set(item.assetId, item);
      }
      return [...byId.values()];
    });
  }, []);
  const revealBrowser = useCallback((id: string) => {
    if (assetScroll.current) previousScroll.current = assetScroll.current.scrollTop;
    activate(id); setAssetMenu(undefined); setDetailsDrawer(false);
  }, [activate]);
  const addAgentBrowser = useCallback((id: string) => {
    setPanes(current => addBrowserTab(current, { id, agent: true }, sideOf(current, 'agent') === 'left' ? 'right' : 'left'));
  }, []);
  const agentBrowserEnabled = Boolean(desktop?.browser?.control || competition) && !readOnly;
  const browserAgent = useAgentBrowser(project.id, agentBrowserEnabled, addAgentBrowser, revealBrowser);
  const addBrowser = useCallback((initial?: BrowserTarget, side?: Side, sourceId?: string, initialViewport?: BrowserViewport) => {
    const id = operationId();
    setPanes(current => addBrowserTab(current, { id, initial, initialViewport }, side ?? sideOf(current, sourceId ?? 'assets')));
  }, []);
  const openBrowser = useCallback((document?: BrowserDocument, initialViewport?: BrowserViewport, matchViewport = false) => {
    const existing = document && browserTabs.find(tab => {
      const target = tab.target ?? tab.initial;
      return target?.kind === 'document' && target.document.previewUrl === document.previewUrl && (!matchViewport ||
        (initialViewport?.name === tab.initialViewport?.name && initialViewport?.rotated === tab.initialViewport?.rotated));
    });
    if (existing) revealBrowser(existing.id);
    else addBrowser(document && { kind: 'document', document }, undefined, undefined, initialViewport);
  }, [browserTabs, addBrowser, revealBrowser]);
  const defaultPreviewOpened = useRef(false);
  useEffect(() => {
    const requested = templatePreview ?? (defaultPreviewOpened.current ? undefined : defaultTemplatePreview);
    if (!requested || !ready || !active || screen) return;
    const entry = gallery.assets.find(item => !item.folder && item.latest.filename === 'index.html' && item.latest.mime === 'text/html');
    if (!entry) return;
    defaultPreviewOpened.current = true;
    const viewport = templatePreviewViewport(requested, templatePreviewOrientation);
    openBrowser({ filename: entry.latest.filename,
      previewUrl: `/api${prefix}/assets/${entry.id}/versions/${entry.latest.id}/html-preview` },
      viewport, Boolean(templatePreviewOrientation || (!templatePreview && viewport)));
    if (templatePreview) onTemplateOpened?.();
  }, [templatePreview, defaultTemplatePreview, templatePreviewOrientation, ready, active, screen, gallery.assets, prefix, openBrowser, onTemplateOpened]);
  useEffect(() => {
    if (!templateAssets || !active || screen) return;
    defaultPreviewOpened.current = true;
    activate('assets');
    onTemplateOpened?.();
  }, [templateAssets, active, screen, activate, onTemplateOpened]);
  const latestBrowserDocument = useCallback(async (document: BrowserDocument) => {
    const preview = /^\/api\/projects\/([\da-f-]+)\/assets\/([\da-f-]+)\/versions\/[\da-f-]+\/html-preview$/i.exec(document.previewUrl);
    if (!preview || preview[1] !== project.id) return;
    if (!online) throw new Error('工程主机未连接，无法检查素材的最新版本。');
    const { assets } = await readGallery();
    const asset = assets.find(item => item.id === preview[2]);
    if (!asset) throw new Error('这份素材已不在当前资产库中。');
    const latest = asset.latest;
    if (latest.mime !== 'text/html') throw new Error('这份素材的最新版本不是 HTML 文件。');
    return { ...document, filename: latest.filename, previewUrl: `/api${prefix}/assets/${asset.id}/versions/${latest.id}/html-preview` };
  }, [online, prefix, project.id, readGallery]);
  function findBrowserDocument(input: string, current?: BrowserDocument, fromPage = false): BrowserDocument | undefined {
    const sourceId = current?.previewUrl.match(/\/assets\/([\da-f-]+)\/versions\//i)?.[1];
    const source = sourceId && gallery.assets.find(item => item.id === sourceId);
    function lookup(relative: ReturnType<typeof projectHtmlPath>): BrowserDocument | undefined {
      if (!relative) return;
      const found = gallery.assets.find(({ folder, latest }) => latest.mime === 'text/html'
        && (folder ? folder + '/' + latest.filename : latest.filename) === relative.path);
      if (found) return { filename: found.latest.filename, previewUrl: `/api${prefix}/assets/${found.id}/versions/${found.latest.id}/html-preview`,
        locationSuffix: relative.suffix || undefined };
    }
    return lookup(projectHtmlPath(input, source ? source.folder : '')) ?? (fromPage ? undefined : lookup(projectHtmlPath(input, '')));
  }
  const openBrowserLink = useCallback((url: string, sourceId: string) => addBrowser({ kind: 'url', url }, undefined, sourceId), [addBrowser]);
  const updateBrowser = useCallback((id: string, state: BrowserState) => {
    setPanes(current => ({ ...current, browsers: current.browsers.map(tab => tab.id === id ? { ...tab, target: state.target, title: state.title } : tab) }));
  }, []);
  const updateBrowserViewport = useCallback((id: string, viewport?: BrowserViewport) => {
    setPanes(current => ({ ...current, browsers: current.browsers.map(tab => tab.id === id ? { ...tab, initialViewport: viewport } : tab) }));
  }, []);
  function attachBrowserFiles(files: File[], context?: string) {
    const sessionId = activeAgentTab.current;
    if (!sessionId || !composerAttachments.current.get(sessionId)?.add(files, context)) return false;
    showAgent();
    return true;
  }
  function createTerminal(side: Side) {
    if (!terminalBridge) return;
    const id = operationId();
    const startup = terminalBridge.start(id, project.id);
    void startup.catch(() => {});
    terminals.current.set(id, startup);
    setPanes(current => addTerminalTab(current, { id, title: uiText("终端") }, side));
  }
  async function closeWorkspaceTabs(ids: string[]) {
    const results = await Promise.allSettled(ids.map(async id => {
      await boardEditors.current.get(id)?.flush();
      if (terminals.current.delete(id)) void terminalBridge?.close(id).catch(() => {});
      if (panes.browsers.some(tab => tab.id === id)) browserAgent.close(id);
      return id;
    }));
    const closed = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
    setPanes(current => closed.reduce((layout, id) => {
      if (layout.whiteboards.some(tab => tab.id === id)) return closeWhiteboardTab(layout, id);
      if (layout.terminals.some(tab => tab.id === id)) return closeTerminalTab(layout, id);
      if (layout.browsers.some(tab => tab.id === id)) return closeBrowserTab(layout, id);
      return closeFixedTab(layout, id);
    }, current));
    const failure = results.findIndex(result => result.status === 'rejected');
    if (failure >= 0) {
      const result = results[failure];
      if (result.status === 'rejected') setError(describeError(result.reason));
      activate(ids[failure]);
    }
  }
  const showWhiteboard = useCallback((id: string, filename: string) => {
    if (assetScroll.current) previousScroll.current = assetScroll.current.scrollTop;
    setAssetMenu(undefined); setDetailsDrawer(false);
    setPanes(current => openWhiteboardTab(current, { id, title: filename }));
  }, []);
  const open = useCallback((ref: Reference, preview = true, details: typeof tab = 'info', revealDetails = true, resource?: Asset) => {
    const item = resource ?? gallery.assets.find(entry => entry.id === ref.assetId);
    if (preview && item?.latest.mime === whiteboardMime && ref.versionId === item.latest.id && details === 'info') {
      showWhiteboard(item.id, item.latest.filename);
      return;
    }
    if (preview && item?.latest.mime === 'text/html' && details === 'info') {
      const defaultViewport = !item.folder && item.latest.filename === 'index.html'
        ? inferTemplatePreviewViewport(gallery.assets.map(asset => [asset.folder, asset.latest.filename].filter(Boolean).join('/')))
        : undefined;
      openBrowser({ filename: item.latest.filename, previewUrl: `/api${prefix}/assets/${ref.assetId}/versions/${ref.versionId}/html-preview` }, defaultViewport);
      return;
    }
    if (preview) {
      if (assetScroll.current) previousScroll.current = assetScroll.current.scrollTop;
      setAssetLocation(undefined);
      setAssetMenu(undefined);
    }
    if (ref.assetId !== selection?.assetId) setTagPickerAsset(undefined);
    const kind = mediaKind(item?.latest.mime ?? '');
    activate('assets'); setLarge(preview); select(ref);
    const nextTab = details === 'versions' && !versioned ? 'info' : details;
    setTab(preview && nextTab === 'info' && (kind === 'model' || kind === 'markdown') ? 'preview' : nextTab);
    if (!revealDetails) return;
    if (!detailCompact || !preview || details !== 'info') showDetails();
    else setDetailsDrawer(false);
  }, [activate, versioned, selection?.assetId, gallery.assets, detailCompact, select, showDetails, openBrowser, showWhiteboard, prefix]);
  const pick = useCallback((item: Asset, preview = false) => {
    if (!preview && item.id === selection?.assetId) { select(undefined); return; }
    open({ assetId: item.id, versionId: item.latest.id }, preview, 'info', false);
  }, [selection?.assetId, open, select]);
  function closePreview() {
    setLarge(false); setCompare(null); setHighlight(null);
  }
  useLayoutEffect(() => {
    if (isLibrary && !assetLocation && assetScroll.current) assetScroll.current.scrollTop = previousScroll.current;
  }, [isLibrary, assetLocation]);
  const resolveComposerReferences = useCallback(async (incoming: Reference[], imagesOnly?: boolean, signal?: AbortSignal) => {
    const byAsset = new Map(gallery.assets.map(item => [item.id, item]));
    const unique = new Map(incoming.map(ref => [ref.versionId, ref]));
    const results = await Promise.allSettled([...unique.values()].map(async ref => {
      const item = byAsset.get(ref.assetId);
      if (!item) throw new Error('素材已不在当前项目中。');
      let version = item.latest;
      let count = item.commentCount;
      if (version.id !== ref.versionId) {
        const source = `${prefix}/assets/${ref.assetId}/versions`;
        const [rows, notes] = await Promise.all([apiList<Version>(source, { signal }), apiList<Comment>(`${source}/${ref.versionId}/comments`, { signal })]);
        const pinned = rows.find(entry => entry.id === ref.versionId);
        if (!pinned) throw new Error('引用的素材内容已不可用。');
        version = pinned;
        count = notes.length;
      }
      if (imagesOnly && !imageMimes.includes(version.mime)) throw new Error('参考图编辑需要 PNG、JPEG 或 WebP 图片。');
      return { ...ref, name: version.filename, version, count };
    }));
    const loaded = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
    const failed = results.find(result => result.status === 'rejected');
    return { loaded, error: failed ? uiText('有素材未能引用。{0}', uiText(describeError(failed.reason))) : undefined };
  }, [gallery.assets, prefix]);

  const receiveWhiteboardSelection = useCallback((boardId: string, selection: Promise<WhiteboardAgentSelection> | undefined, signal: AbortSignal) => {
    if (!selection) {
      setWhiteboardSelection(current => current?.boardId === boardId ? undefined : current);
      return;
    }
    setWhiteboardSelection({ boardId, references: [], attachments: [], loading: true });
    void selection.then(async ({ references, attachments }) => {
      signal.throwIfAborted();
      const { loaded, error } = await resolveComposerReferences(references, false, signal);
      if (!signal.aborted) setWhiteboardSelection({ boardId, references: loaded, attachments, error });
    }).catch(cause => {
      if (!signal.aborted) setWhiteboardSelection({ boardId, references: [], attachments: [], error: describeError(cause) });
    });
  }, [resolveComposerReferences]);

  async function attachReferences(incoming: Reference[], limits: ComposerReferenceLimits = { total: maxAgentReferences, images: trial ? 1 : maxAgentReferences },
    sessionId = activeAgentTab.current, reveal = true) {
    if (!editable || !sessionId) return;
    const refs = agent.tabs.find(tab => tab.id === sessionId)?.references ?? [];
    const { loaded, error } = await resolveComposerReferences(incoming, limits.imagesOnly);
    if (error) setError(error);
    if (!loaded.length) return;
    function combine(current: ComposerReference[]) {
      const next = new Map(current.map(item => [item.versionId, item]));
      let images = current.filter(item => imageMimes.includes(item.version.mime)).length;
      let total = limits.imagesOnly ? images : current.length;
      let skipped = 0;
      for (const ref of loaded) {
        if (!next.has(ref.versionId)) {
          const image = imageMimes.includes(ref.version.mime);
          if (next.size >= maxAgentReferences || total >= limits.total || (image && images >= limits.images)) {
            skipped++;
            continue;
          }
          total++;
          if (image) images++;
        }
        next.set(ref.versionId, ref);
      }
      return { items: [...next.values()], skipped };
    }
    const planned = combine(refs);
    if (planned.skipped) setNotice(uiText('当前轮的文件或图片引用额度已满，有 {0} 个素材未添加。', planned.skipped));
    if (reveal && activeAgentTab.current === sessionId) showAgent();
    agent.updateTabs(tab => tab.id === sessionId
      ? { ...tab, references: tab.references === refs ? planned.items : combine(tab.references).items } : tab);
  }
  function attachRef(ref: Reference) { return attachReferences([ref]); }
  function attachMarkdown(excerpt?: MarkdownExcerpt) {
    if (!excerpt) { setMarkdownQuote(undefined); return; }
    const sessionId = activeAgentTab.current;
    if (!sessionId || !selection || !version || !editable) return;
    setMarkdownQuote({ sessionId, quote: { ...selection, ...excerpt, filename: version.filename, ordinal: version.ordinal } });
    showAgent();
  }
  const selectedKind = version && mediaKind(version.mime);
  const isImage = selectedKind === 'image';
  const selected = asset && version && selection ? { ...selection, name: version.filename, version, count: comments.length } : null;

  async function perform(work: () => Promise<void>) {
    setError(''); setNotice(''); setBusy(true);
    try { await work(); } catch (cause) { setError(describeError(cause)); } finally { setBusy(false); }
  }

  async function reconnectLocal() {
    const bridge = desktop?.projectDirectories;
    const location = project.location;
    if (!bridge || location?.host.kind !== 'local' || busy) return;
    await perform(async () => {
      const picked = await bridge.choose();
      if (!picked) return;
      const normalized = (path: string) => path.replace(/\\/g, '/').toLowerCase();
      if (normalized(picked.directory) !== normalized(location.directory)) throw new Error(uiText('请选择工程保存的目录：{0}', location.directory));
      const prepared = await bridge.prepare({ ...location, choiceId: picked.id });
      await bridge.bind(project.id, prepared.id);
      connection.retry();
    });
  }

  async function chooseSaveDirectory() {
    try {
      if (await desktop?.chooseSaveDirectory()) setNotice('保存目录已选择');
    } catch (cause) { setError(describeError(cause)); }
  }

  function saveToBrowserFolder(folder: string, item: Version) {
    if (!browserFolders || busy) return;
    void perform(async () => {
      if (await saveStudioLocalFile(project.id, folder, item)) setNotice(uiText('已将 {0} 保存到本机。', item.filename));
    });
  }

  async function openInPhotoshop(filePath: string) {
    const open = desktop?.openInPhotoshop;
    if (!open || busy) return;
    await perform(async () => {
      const result = await open(filePath);
      if (!result) return;
      if ('error' in result) setError(result.error);
      else setNotice(uiText('已保存 {0} 并发送到 Photoshop。', result.filename));
    });
  }

  async function openInExplorer(folder: string, version?: Version) {
    const open = desktop?.openInExplorer;
    if (!open || busy || remoteProject) return;
    await perform(async () => {
      const asset = version && { fileUrl: version.fileUrl, filename: version.filename, sha256: version.sha256 };
      const result = await open({ projectId: project.id, folder, asset });
      if (result.status === 'unlinked') {
        if (project.location && editable) setVersionFolderDialog({ folder });
        else if (editable && desktop?.versionFolders) setVersionFolderDialog({ folder, connect: true });
        else setError('请先为工作区目录连接本机文件夹。');
      } else if (result.status === 'missing') setError('找不到对应的本机文件夹。请检查目录路径。');
      else if (result.status === 'error') setError(result.message);
      else if (result.status === 'opened' && result.filename) setNotice(uiText('已保存并定位 {0}', result.filename));
    });
  }

  async function editAssetTag(tagId: string, selected: boolean) {
    if (!asset || !assetPath || !editable) return;
    const key = asset.id + ':' + tagId;
    if (pendingTags.has(key)) return;
    setPendingTags(current => new Set(current).add(key));
    setError('');
    try {
      await api(assetPath + '/tags', json('PATCH', { tagId, selected }));
      await refresh();
    } catch (cause) { setError(describeError(cause)); }
    finally {
      setPendingTags(current => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  }

  function appliedTagChip(tag: Tag, assetId: string) {
    const pending = pendingTags.has(assetId + ':' + tag.id);
    return <span className="asset-tag" key={tag.id}>
      <button className="tag-chip" title={uiText("查找同标签素材")} onClick={() => quickTag(tag.id)}>{tag.name}</button>
      {editable && <button className="tag-remove" aria-label={uiText("移除标签 {0}", tag.name)} title={uiText("移除标签 {0}", tag.name)}
        aria-disabled={pending} onClick={event => {
          if (pending) return;
          if (event.detail === 0) tagPickerButton.current?.focus();
          void editAssetTag(tag.id, false);
        }}><Icon name="close" /></button>}
    </span>;
  }

  function restoreVersion(id: string) {
    if (!versioned || !asset || !assetPath || !editable) return;
    void perform(async () => {
      const ref = await saveFile(() => api<Reference>(`${assetPath}/versions/${id}/restore`, json('POST', { operationId: operationId(), baseVersionId: asset.latest.id })));
      await refresh(); open(ref, true, 'versions');
    });
  }

  async function createAssetFolder(path: string) {
    if (localLibrary) await localLibrary.createFolder(path);
    else await api(prefix + '/folders', json('POST', { folder: path }));
  }

  async function importAssets(input: (File | ClipboardAsset)[] | Promise<DroppedAssets>, updated?: Reference, destination = folder ?? '', pasted = false) {
    if (!editable || busy || (Array.isArray(input) && !input.length)) return;
    const selectedFolder = asset?.folder ?? folder ?? '';
    await perform(async () => {
      const batch = await input;
      const drop = Array.isArray(batch) ? undefined : batch;
      const files = Array.isArray(batch) ? batch : batch.files;
      let last: Reference | undefined;
      const failures = drop?.unreadable.map(path => path + ' · ' + uiText('无法读取拖入的文件夹或文件。')) ?? [];
      const list = updated ? files.slice(0, 1) : files;
      const usedNames = new Set(pasted ? gallery.assets.map(a=>[a.folder,a.latest.filename].join('/').toLowerCase()) : []);
      let imported = 0, duplicates = 0, createdFolders = 0;
      for (const relative of drop?.emptyFolders ?? []) {
        const path = [destination, relative].filter(Boolean).join('/');
        if (gallery.folders.includes(path)) continue;
        try { await createAssetFolder(path); createdFolders++; }
        catch (cause) { failures.push(path + ' · ' + uiText(describeError(cause))); }
      }
      for (const [position, item] of list.entries()) {
        const source = item instanceof File ? { file: item, folder: item.webkitRelativePath.split('/').slice(0, -1).join('/') } : item;
        const originalName = 'file' in source ? source.file.name : source.filename;
        if (updated && !versioned && asset && formatForFilename(originalName)?.[1] !== asset.latest.mime) {
          throw new Error('请选择与原文件格式相同的文件。');
        }
        if (list.length >= 20 && position % 20 === 0) setNotice(uiText('正在导入 {0} / {1} 项素材…', position + 1, list.length));
        const relative = !updated && 'file' in source ? source.folder : '';
        const targetFolder = [updated ? selectedFolder : destination, relative].filter(Boolean).join('/');
        let filename = localLibrary && updated && asset ? asset.latest.filename : originalName;
        if (pasted) {
          const dot = filename.lastIndexOf('.');
          const stem = dot > 0 ? filename.slice(0,dot) : filename;
          const extension = dot > 0 ? filename.slice(dot) : '';
          for (let suffix=2; usedNames.has([targetFolder,filename].join('/').toLowerCase()); suffix++) filename = stem + ' (' + suffix + ')' + extension;
          usedNames.add([targetFolder,filename].join('/').toLowerCase());
        }
        const params = new URLSearchParams({ filename, folder: targetFolder, operationId: operationId() });
        if (relative || localLibrary || pasted) params.set('preservePath', '1');
        if (pasted) params.set('createOnly','1');
        if (updated) params.set('baseVersionId', updated.versionId);
        try {
          if (boardUpgrade && formatForFilename(originalName)?.[1] === whiteboardMime) throw new Error(boardUpgrade);
          let file: File;
          if ('file' in source) file = source.file;
          else {
            const response = await fetch(source.fileUrl, { mode: 'same-origin' });
            if (!response.ok) throw new Error(uiText('引用的素材内容已不可用。'));
            file = new File([await response.blob()], originalName, { type: source.mime });
          }
          const result = await saveFile(() => api<Reference & { deduplicated: boolean }>(`${updated ? `${prefix}/assets/${updated.assetId}/versions` : `${prefix}/assets`}?${params}`,
            { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream' } }));
          if (result.deduplicated) duplicates++; else imported++;
          last = result;
        } catch (cause) { failures.push(`${originalName} · ${uiText(describeError(cause))}`); }
      }
      await refresh();
      if (last) open(last, Boolean(updated), updated && detailTab === 'versions' ? 'versions' : 'info');
      setNotice([imported ? uiText(versioned ? '已保存 {0} 项草稿' : '已保存 {0} 项素材', imported) : '',
        duplicates ? uiText('复用 {0} 项已有素材', duplicates) : '',
        createdFolders ? uiText('已创建 {0} 个文件夹', createdFolders) : ''].filter(Boolean).join(' · '));
      if (failures.length) setError(failures.join('\n'));
    });
  }

  async function saveCurrentVersion(content: Blob, filename: string, operation: string) {
    if (!asset || !version || !editable || version.id !== asset.latest.id) throw new Error('文件已更新，请重新打开后保存。');
    const params = new URLSearchParams({ filename, folder: asset.folder, operationId: operation, baseVersionId: version.id });
    return saveFile(() => api<Reference>(`${prefix}/assets/${asset.id}/versions?${params}`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: content,
    }));
  }

  async function saveEditedVersion(content: Blob, filename: string) {
    const ref = await saveCurrentVersion(content, filename, operationId());
    await refresh();
    setCompare(null);
    open(ref, true, 'versions', false);
  }

  async function createWhiteboard(targetFolder: string, fromTemplate = false) {
    if (!editable || busy || !ready) return;
    await perform(async () => {
      if (boardUpgrade) throw new Error(boardUpgrade);
      const prefixPath = targetFolder ? targetFolder + '/' : '';
      const paths = new Set([...gallery.folders,
        ...gallery.assets.map(item => [item.folder, item.latest.filename].filter(Boolean).join('/'))].map(path => path.toLowerCase()));
      for (let number = 1; ; number++) {
        const filename = uiText('未命名白板') + (number === 1 ? '' : ' ' + number) + '.canvas';
        if (paths.has((prefixPath + filename).toLowerCase())) continue;
        const params = new URLSearchParams({ filename, folder: targetFolder, operationId: operationId(), preservePath: '1', createOnly: '1' });
        let ref: Reference;
        try {
          ref = await saveFile(() => api<Reference>(prefix + '/assets?' + params, {
            method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: new Blob([JSON.stringify({ nodes: [], edges: [] })]),
          }));
        } catch (cause) {
          if (cause instanceof Error && cause.cause === 409 && cause.message.includes('同名文件')) continue;
          throw cause;
        }
        if (fromTemplate) setWhiteboardsWithTemplates(current => new Set(current).add(ref.assetId));
        try { await refresh(); } finally { showWhiteboard(ref.assetId, filename); }
        return;
      }
    });
  }

  async function saveWhiteboard(board: Asset, source: string, baseVersionId: string, operation: string) {
    if (boardUpgrade) throw new Error(boardUpgrade);
    if (!editable || !ready) throw new Error('当前无法写入工程。');
    const params = new URLSearchParams({ filename: board.latest.filename, folder: board.folder, operationId: operation, baseVersionId });
    let result: Reference;
    try {
      result = await saveFile(() => api<Reference>(`${prefix}/assets/${board.id}/versions?${params}`, {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: new Blob([source]),
      }));
    } catch (cause) {
      await refresh().catch(() => {});
      throw cause;
    }
    void refresh().catch(cause => setError(describeError(cause)));
    return result.versionId;
  }

  async function saveProcessedImage(file: File, targetFolder: string, operation: string) {
    if (!editable || !ready) throw new Error('当前无法写入工程。');
    const params = new URLSearchParams({ filename: file.name, folder: targetFolder, operationId: operation, preservePath: '1', createOnly: 'numbered' });
    const saved = await saveFile(() => api<Reference & { filename?: string }>(prefix + '/assets?' + params, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
    }));
    void refresh().catch(cause => setError(describeError(cause)));
    return saved.filename ?? file.name;
  }

  async function saveBoardMedia(items: { file: File; operation: string }[], targetFolder: string, signal?: AbortSignal) {
    if (!editable || !ready) throw new Error('当前无法写入工程。');
    const write = async () => {
      const results: (Reference & { filename: string })[] = [];
      let failure: unknown;
      for (const { file, operation } of items) {
        const params = new URLSearchParams({ filename: file.name, folder: targetFolder, operationId: operation, preservePath: '1', createOnly: 'numbered' });
        try {
          signal?.throwIfAborted();
          const ref = await api<Reference & { filename?: string }>(prefix + '/assets?' + params, {
            method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
          });
          results.push({ ...ref, filename: ref.filename ?? file.name });
        } catch (cause) { failure = cause; break; }
      }
      return { results, failure };
    };
    const upload = await (localLibrary ? localLibrary.save(write, result => result.results) : write());
    await refresh().catch(cause => setError(describeError(cause)));
    if (upload.failure) throw upload.failure;
    return upload.results;
  }

  async function saveVideoOutputs(tool: VideoTool, items: { file: File; operation: string }[], signal: AbortSignal) {
    if (!asset || !version) throw new Error('当前无法写入工程。');
    const folderName = `${version.filename.replace(/\.[^.]+$/, '').slice(0, 205)}-frames`;
    const framesFolder = [asset.folder, folderName].filter(Boolean).join('/');
    const longestName = Math.max(...items.map(({ file }) => file.name.length));
    const folder = tool === 'video-extract' && validProjectNamePart(folderName) && framesFolder.length + longestName + 1 <= maxProjectPath
      ? framesFolder : asset.folder;
    await saveBoardMedia(items, folder, signal);
  }

  async function sendWhiteboardSelection({ references, attachments }: WhiteboardAgentSelection) {
    const sessionId = activeAgentTab.current;
    if (!sessionId) throw new Error('请先打开一个 Agent 会话。');
    if (attachments.length && !composerAttachments.current.get(sessionId)?.pinWhiteboard(attachments)) throw new Error('当前会话无法添加附件，请检查附件数量及大小。');
    if (references.length) await attachReferences(references, undefined, sessionId);
    else if (attachments.length) showAgent();
  }

  async function overwriteProcessedImage(file: File, operation: string) {
    if (!ready || !version) throw new Error('当前无法写入工程。');
    if (file.name !== version.filename || file.type !== version.mime) throw new Error('覆盖图片时必须保留原文件名和格式。');
    const ref = await saveCurrentVersion(file, version.filename, operation);
    await refresh().catch(cause => setError(describeError(cause)));
    setSelections(current => current.length === 1 && current[0] === picked ? [ref] : current);
  }

  async function saveTrimmedVersion(start: number, end: number, trimId: string) {
    if (!versionPath || !canTrim) return;
    const ref = await saveFile(() => api<Reference>(versionPath + '/trim', json('POST', { operationId: trimId, start, end })));
    await refresh();
    open(ref, true, 'versions', false);
  }

  const changeFolder = useCallback((next: string | null) => {
    setScope('all'); setFolder(next); setLarge(false); select(undefined);
    setAssetLocation(undefined);
    previousScroll.current = 0;
    assetScroll.current?.scrollTo(0, 0);
  }, [select]);
  function changeScope(next: AssetScope) { changeFolder(null); setScope(next); }
  function openFavoriteFolder(path: string) {
    changeFolder(path);
    revealDirectory(path);
  }
  function locateAsset(asset: Asset) {
    activate('assets');
    changeFolder(asset.folder);
    setIncludeSubfolders(false);
    clearSearch(); setFilters(blankFilters);
    expandDirectory();
    setDirectoryReveal({ folder: asset.folder });
    setTab('info');
    select({ assetId: asset.id, versionId: asset.latest.id });
    setAssetLocation({ id: asset.id });
  }
  async function showSavedAgentAsset(ref: Reference, preview: boolean) {
    try {
      let item = lastGallery.current.assets.find(asset => asset.id === ref.assetId);
      if (!item) {
        await refresh();
        item = lastGallery.current.assets.find(asset => asset.id === ref.assetId);
      }
      if (!item) throw new Error('素材已不在当前项目中。');
      if (preview) open(ref, true, 'info', false, item);
      else locateAsset(item);
    } catch (cause) {
      setError(describeError(cause));
    }
  }
  function closeDialog() {
    workspaceDialog.current?.close();
    setProjectPickerOpen(false);
  }
  function navigate(next: 'assets' | 'versions') {
    if (isLibrary && assetScroll.current) previousScroll.current = assetScroll.current.scrollTop;
    activate(next); if (next === 'assets') setLarge(false); setDetailsDrawer(false);
    setAssetMenu(undefined);
    setAssetLocation(undefined);
  }
  function showSearchResults() {
    if (!isLibrary) navigate('assets');
    previousScroll.current = 0;
    assetScroll.current?.scrollTo(0, 0);
  }
  function changeSearchText(text: string) {
    const trimmed = text.trim();
    setQuery(text);
    if (trimmed !== query.trim() && (trimmed || searchImage)) showSearchResults();
  }
  function clearSearch() {
    setQuery(''); setSearchImage(undefined);
  }
  function clearSearchText() {
    changeSearchText('');
    searchInput.current?.focus();
  }
  function changeSearchImage(image?: SearchImage) {
    setSearchImage(image);
    if (image) setFilters(current => current.type === 'audio' || current.type === 'markdown' ? { ...current, type: '' } : current);
    if (image || query.trim()) showSearchResults();
    searchInput.current?.focus();
  }
  function toggleSearchMode() {
    setSemantic(!semantic);
    if (semantic) setSearchImage(undefined);
    if (query.trim()) showSearchResults();
    searchInput.current?.focus();
  }
  function locate(id: string) { setTab('comments'); showDetails(); setHighlight(id); setTimeout(() => commentRow.current?.scrollIntoView({ block: 'nearest' }), 0); }
  async function saveComment() {
    if (!versionPath || !feedback.trim() || readOnly) return;
    const url = versionPath;
    await perform(async () => {
      const note = await api<Comment>(url + '/comments', json('POST', { text: feedback, region }));
      setComments(rows => [...rows, note]);
      setLoaded(previous => previous && { ...previous, gallery: { ...previous.gallery,
        assets: previous.gallery.assets.map(item => item.latest.id === version?.id
          ? { ...item, commentCount: item.commentCount + 1 } : item) } });
      if (version) updateReferenceCount(version.id, comments.length + 1);
      setFeedback(''); setRegion(null);
    });
  }

  useEffect(() => {
    if (screen) return;
    const libraryTarget = (target:EventTarget|null) => isLibrary && assetVisible && panes.focus===assetSide && target instanceof Element &&
      (target===document.body || !!target.closest('.workspace-main, .directory')) &&
      !target.closest('input,textarea,select,[contenteditable]:not([contenteditable=false])') && !document.querySelector(':popover-open,dialog[open]');
    function paste(event:ClipboardEvent) {
      const destination=pasteDestination.current;
      pasteDestination.current=undefined;
      const fromMenu=!!destination && destination.expires>Date.now();
      if (!editable || busy || event.defaultPrevented || (!fromMenu && !libraryTarget(event.target))) return;
      const files=Array.from(event.clipboardData?.files ?? []);
      const targetFolder = fromMenu ? destination.folder : folder ?? '';
      if (competition) {
        event.preventDefault();
        void pasteStudioFiles(targetFolder, files);
      }
      else if (files.length) {event.preventDefault();void importAssets(files,undefined,targetFolder,true);}
      else if (fromMenu) setNotice('剪贴板中没有文件。');
    }
    function shortcuts(event: KeyboardEvent) {
      if(event.defaultPrevented || event.isComposing || event.altKey) return;
      const mod=event.ctrlKey || event.metaKey, key=event.key.toLowerCase();
      const inEditor=event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable]:not([contenteditable=false]),.terminal-pane,.cm-editor');
      if(!inEditor && !document.querySelector(':popover-open, dialog[open]')) {
        const group=panes[panes.focus];
        let jump:(()=>void)|undefined;
        if(mod && key===',' && !event.shiftKey && !embeddedProject) jump=appSettings;
        if(mod && event.shiftKey && key==='g') jump=()=>navigate('versions');
        if(mod && event.shiftKey && key==='e') jump=()=>navigate('assets');
        if(mod && key==='tab' && group.ids.length>1) {
          const next=group.ids.indexOf(group.active??'')+(event.shiftKey?-1:1);
          jump=()=>activate(group.ids[(next+group.ids.length)%group.ids.length]);
        }
        if(mod && key==='w' && group.active && !event.shiftKey) jump=()=>void closeWorkspaceTabs([group.active!]);
        if(key==='f1' && !embeddedProject) jump=openGuide;
        if(jump){event.preventDefault();if(!event.repeat)jump();return;}
      }
      if (libraryTarget(event.target) && !busy && !window.getSelection()?.toString()) {
        const selected=gallery.assets.filter(a=>selectedReferences.has(a.id));
        const single=selected.length===1?selected[0]:undefined;
        let run:(()=>void)|undefined;
        if(mod && key==='c' && selected.length && (event.shiftKey || desktop?.fileClipboard || embeddedProject || competition)) run=()=>event.shiftKey?copyPaths(selected):copyFiles(selected);
        if(mod && !event.shiftKey && key==='a') run=()=>selectAssets(visible,'replace');
        if(mod && !event.shiftKey && key==='i' && editable) run=()=>uploadInput.current?.click();
        if(!mod && key==='enter' && single && !(event.target instanceof Element && event.target.closest('button,a'))) run=()=>pick(single,true);
        if(!mod && key==='f5') run=()=>void refresh().catch(e=>setError(describeError(e)));
        if(single && editable && (!localProject || desktop?.projectDirectories?.changeLocalEntry)) {
          if(!mod && key==='f2') run=()=>setEntryDialog({action:'rename',target:{asset:single}});
          if(!mod && key==='delete') run=()=>setEntryDialog({action:'delete',target:{asset:single}});
          if(mod && !event.shiftKey && key==='d') run=()=>setEntryDialog({action:'copy',target:{asset:single}});
        }
        if(run){event.preventDefault();if(!event.repeat)run();return;}
      }
      if (event.target instanceof Element && event.target.closest('.terminal-pane')) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && online && !event.defaultPrevented
        && !document.querySelector(':popover-open, dialog[open]')) {
        event.preventDefault();
        if (detailCompact) setDetailsDrawer(false);
        if (isLibrary && searchInput.current) searchInput.current.focus({ preventScroll: true });
        else {
          focusSearchOnOpen.current = true;
          navigate('assets');
        }
      }
      if (large && assetVisible && panes.focus === assetSide && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
            (detailCompact && detailsDrawer) || document.fullscreenElement || document.querySelector(':popover-open, dialog[open]')) return;
        const scene = previewScene.current;
        const target = event.target instanceof Element ? event.target : document.activeElement;
        if (target && target !== document.body && (!scene?.contains(target) ||
            target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="slider"], video, audio'))) return;
        const button = scene?.querySelector<HTMLButtonElement>(`.asset-preview-step[aria-keyshortcuts="${event.key}"]`);
        if (button && !button.disabled && button.getClientRects().length) {
          event.preventDefault();
          if (!event.repeat || !button.hasAttribute('data-wrap')) button.click();
        }
        return;
      }
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector(':popover-open, dialog[open]')) return;
      if (detailCompact && detailsDrawer) setDetailsDrawer(false);
      else if (large && assetVisible && panes.focus === assetSide) closePreview();
    }
    window.addEventListener('keydown', shortcuts); window.addEventListener('paste',paste);
    return () => {window.removeEventListener('keydown', shortcuts); window.removeEventListener('paste',paste);};
  });

  const favorite = useCallback((id: string) => {
    const next = favoriteIds.has(id) ? favorites.filter(item => item !== id) : [...favorites, id];
    setFavorites(next);
    writeBrowserPreference('gamesparker-favorites:' + project.id, JSON.stringify(next));
  }, [favorites, project.id]);
  function favoriteFolder(path: string) {
    if (!path) return;
    setFavoriteFolders(current => current.includes(path) ? current.filter(item => item !== path) : [...current, path]);
  }

  function writeLibraryEntry(change: LibraryEntryChange) {
    if (localLibrary) return localLibrary.changeEntry(change);
    return api(prefix + '/library/change-entry', json('POST', change));
  }

  const canMoveAssets = editable && ready && !busy && (!localProject || Boolean(desktop?.projectDirectories?.changeLocalEntry));

  function dropAssetsInFolder(destination: string, transfer: DataTransfer) {
    if (!canMoveAssets) return;
    let refs: Reference[] | undefined;
    try { refs = assetDropReferences(transfer); }
    catch (cause) { setError(describeError(cause)); return; }
    if (!refs?.length) return;
    const selection = [...new Map(refs.map(ref => [ref.assetId, ref])).values()];
    void perform(async () => {
      const before = await readGallery();
      const byId = new Map(before.assets.map(item => [item.id, item]));
      const sources = selection.map(ref => {
        const item = byId.get(ref.assetId);
        if (!item || item.latest.id !== ref.versionId) throw new Error('素材已有变化，请刷新后重试。');
        return item;
      }).filter(item => item.folder !== destination);
      if (!sources.length) return;
      await Promise.all(sources.map(item => boardEditors.current.get(item.id)?.flush()));
      const current = await readGallery();
      const currentById = new Map(current.assets.map(item => [item.id, item]));
      const destinations = new Set([
        ...current.folders,
        ...current.assets.filter(item => item.folder === destination).map(assetLibraryPath),
      ].map(path => path.toLowerCase()));
      const changes = sources.map((original): LibraryEntryChange => {
        const item = currentById.get(original.id);
        const source = assetLibraryPath(original);
        if (!item || assetLibraryPath(item) !== source
          || (!boardEditors.current.has(original.id) && item.latest.id !== original.latest.id)) throw new Error('素材已有变化，请刷新后重试。');
        const target = [destination, item.latest.filename].filter(Boolean).join('/');
        if (target.length > maxProjectPath) throw new Error('名称无效或路径过长。');
        const key = target.toLowerCase();
        if (destinations.has(key)) throw new Error('此目录下已有同名文件或文件夹。');
        destinations.add(key);
        return { operationId: operationId(), source, target,
          file: { assetId: item.id, versionId: item.latest.id, sha256: item.latest.sha256 } };
      });
      let moved = 0;
      try {
        for (const change of changes) {
          await writeLibraryEntry(change);
          moved++;
        }
      } catch (cause) {
        await refresh().catch(() => {});
        throw cause;
      }
      await refresh();
      setNotice(uiText('已移动 {0} 项素材。', moved));
    });
  }

  async function editLibraryEntry(action: LibraryEntryAction, entry: LibraryEntryTarget, name: string) {
    if (!editable || !ready) throw new Error('当前无法写入工程。');
    const source = 'asset' in entry ? assetLibraryPath(entry.asset) : entry.folder;
    const parent = source.split('/').slice(0, -1).join('/');
    const target = action === 'delete' ? undefined : [parent, name].filter(Boolean).join('/');
    if (target && (!validProjectNamePart(name) || target.length > maxProjectPath)) throw new Error('名称无效或路径过长。');
    const affected = gallery.assets.filter(item => 'asset' in entry
      ? item.id === entry.asset.id : item.folder === source || item.folder.startsWith(source + '/'));
    const ids = new Set(affected.map(item => item.id));
    await Promise.all(affected.map(item => boardEditors.current.get(item.id)?.flush()));
    const current = 'asset' in entry ? (await readGallery()).assets.find(item => item.id === entry.asset.id) : undefined;
    if ('asset' in entry && (!current || assetLibraryPath(current) !== source)) throw new Error('素材路径已有变化，请刷新后重试。');
    const operation = operationId();
    if (action === 'copy' && current) {
      const reference = await saveFile(() => api<Reference>(`${prefix}/assets/${current.id}/copy`, json('POST', {
        operationId: operation, versionId: current.latest.id, filename: name, folder: parent,
      })));
      await refresh();
      locateAsset({ ...current, id: reference.assetId, latest: { ...current.latest, id: reference.versionId, filename: name } });
      return;
    }
    const file = current && { assetId: current.id, versionId: current.latest.id, sha256: current.latest.sha256 };
    const change: LibraryEntryChange = { operationId: operation, source, target, file };
    await writeLibraryEntry(change);
    if (!target) {
      setPanes(old => old.whiteboards.filter(board => ids.has(board.id)).reduce((layout, board) => closeWhiteboardTab(layout, board.id), old));
      if (selections.some(item => ids.has(item.assetId))) select(undefined);
    } else if (current) {
      setPanes(old => ({ ...old, whiteboards: old.whiteboards.map(board => board.id === current.id ? { ...board, title: name } : board) }));
    }
    if (!current) {
      const contains = (path: string) => path === source || path.startsWith(source + '/');
      setFavoriteFolders(paths => paths.flatMap(path => contains(path) ? target ? [target + path.slice(source.length)] : [] : [path]));
      if (target || (folder && contains(folder))) changeFolder(target ?? parent);
      if (target) revealDirectory(target);
    }
    await refresh();
    if (target && current) locateAsset({ ...current, latest: { ...current.latest, filename: name } });
  }

  const showAssetMenu = useCallback<OpenAssetMenu>((event, target) => {
    event.preventDefault();
    event.stopPropagation();
    const trigger = event.target instanceof Element ? event.target.closest<HTMLElement>('button, [tabindex]') : null;
    const anchor = trigger && event.currentTarget.contains(trigger) ? trigger
      : event.currentTarget.querySelector<HTMLElement>('.directory-select, .asset-list-name') ?? event.currentTarget;
    const keyboard = event.clientX === 0 && event.clientY === 0;
    const bounds = keyboard ? anchor.getBoundingClientRect() : undefined;
    setAssetMenu({ target, anchor, x: bounds?.left ?? event.clientX, y: bounds?.bottom ?? event.clientY });
  }, []);

  async function clipboardCommand(action:'copy'|'paste',files?:DesktopDragAsset[]) {
    if (desktop?.fileClipboard) return action==='paste' ? desktop.fileClipboard.paste() : desktop.fileClipboard.copy(files!);
    if (embeddedProject) {
      return new Promise<void>((resolve,reject)=>{
        const channel = new MessageChannel();
        const timer=setTimeout(()=>{channel.port1.close();reject(Error(uiText('剪贴板操作超时。')));},65000);
        channel.port1.onmessage=e=>{clearTimeout(timer);channel.port1.close();e.data.ok?resolve():reject(Error(e.data.error));};
        parent.postMessage({kind:'asset-clipboard',action,files},'https://workspace.gamesparker.invalid',[channel.port2]);
      });
    }
    throw Error(uiText('复制原文件到系统剪贴板需要 Windows 客户端。'));
  }
  function copyFiles(items:Asset[]) {
    if (competition) {
      void copyStudioAssets(items.map(({ latest }) => latest)).then(() => setNotice(uiText('已复制 {0} 个文件', items.length)));
      return;
    }
    void clipboardCommand('copy',items.map(({projectId,latest})=>({projectId,fileUrl:latest.fileUrl,filename:latest.filename,sha256:latest.sha256,bytes:latest.bytes})))
      .then(()=>setNotice(uiText('已复制 {0} 个文件',items.length))).catch(e=>setError(describeError(e)));
  }
  function copyPaths(items:Asset[]) {
    void copyText(items.map(a=>assetLibraryPath(a)).join('\n')).then(()=>setNotice('已复制资源路径')).catch(e=>setError(describeError(e)));
  }
  function menuSelection(item:Asset) { return selectedReferences.has(item.id) ? gallery.assets.filter(a=>selectedReferences.has(a.id)) : [item]; }
  async function pasteStudioFiles(directory: string, files?: File[]) {
    const items = await readStudioAssets(files);
    if (items.length) await importAssets(items, undefined, directory, true);
    else setNotice(uiText('剪贴板中没有文件。'));
  }
  function pasteFiles(directory:string) {
    if (competition) {
      void pasteStudioFiles(directory);
      return;
    }
    pasteDestination.current={folder:directory,expires:Date.now()+2500};
    void clipboardCommand('paste').catch(e=>{pasteDestination.current=undefined;setError(describeError(e));});
  }

  function assetMenuItems(target: AssetMenuTarget): AssetMenuItem[] {
    const localEditNeedsUpdate = localProject && !desktop?.projectDirectories?.changeLocalEntry;
    const showEditing = editable || competition;
    const cannotEdit = busy || !ready || !editable;
    const rename: AssetMenuItem = {
      label: uiText("重命名"), hint:"F2", icon: 'edit', disabled: cannotEdit || localEditNeedsUpdate,
      title: localEditNeedsUpdate ? uiText("请更新 Windows 客户端") : undefined,
      run: () => setEntryDialog({ target, action: 'rename' }),
    };
    const remove: AssetMenuItem = {
      label: uiText("删除"), hint:"Del", icon: 'trash', disabled: cannotEdit || localEditNeedsUpdate, separator: true, destructive: true,
      title: localEditNeedsUpdate ? uiText("请更新 Windows 客户端") : undefined,
      run: () => setEntryDialog({ target, action: 'delete' }),
    };
    const explorer: AssetMenuItem = {
      label: uiText("在资源管理器中打开"), icon: 'folder', disabled: busy || !desktop?.openInExplorer,
      title: !desktop?.openInExplorer ? (desktop ? uiText("请更新 Windows 客户端") : uiText("请使用 Windows 客户端")) : undefined,
      run: () => {
        if ('asset' in target) void openInExplorer(target.asset.folder, target.asset.latest);
        else void openInExplorer(target.folder);
      },
    };
    if ('asset' in target) {
      const { asset } = target;
      const image = mediaKind(asset.latest.mime) === 'image';
      const shortcut = shortcuts.entries.find(entry => entry.kind === 'asset' && entry.id === asset.id);
      return [
        ...(asset.latest.mime === whiteboardMime ? [{ label: uiText("打开白板"), icon: 'whiteboard' as const,
          run: () => showWhiteboard(asset.id, asset.latest.filename) }] : []),
        { label: uiText("在项目目录中定位"), icon: 'folderLocate', run: () => locateAsset(asset) },
        ...(!remoteProject ? [browserFolders ? { label: uiText('保存到本机…'), icon: 'folder' as const, disabled: busy,
          run: () => saveToBrowserFolder(asset.folder, asset.latest) } : explorer] : []),
        { label: image ? uiText("下载原图") : uiText("下载原文件"), icon: 'download', href: asset.latest.fileUrl + '?download=1' },
        { label:uiText('复制文件'), icon:'copy', hint:'Ctrl+C', disabled:!desktop?.fileClipboard && !embeddedProject && !competition, run:()=>copyFiles(menuSelection(asset)) },
        { label:uiText('复制资源路径'), icon:'folder', hint:'Ctrl+Shift+C', run:()=>copyPaths(menuSelection(asset)) },
        ...(showEditing ? [
          ...((desktop?.fileClipboard || embeddedProject || competition) ? [{label:uiText('粘贴文件'),icon:'import' as const,hint:'Ctrl+V',disabled:cannotEdit,run:()=>pasteFiles(asset.folder)}] : []),
          { label: uiText("创建副本"), hint:'Ctrl+D', icon: 'copy' as const, separator: true, disabled: cannotEdit || Boolean(boardUpgrade && asset.latest.mime === whiteboardMime),
            run: () => setEntryDialog({ target, action: 'copy' }) },
          rename,
          { label: uiText("新建白板"), icon: 'whiteboard' as const, disabled: cannotEdit, run: () => void createWhiteboard(asset.folder) },
          { label: uiText('从素材模板新建白板'), icon: 'layers' as const, disabled: cannotEdit, run: () => void createWhiteboard(asset.folder, true) },
        ] : []),
        { label: favoriteIds.has(asset.id) ? uiText("取消收藏") : uiText("收藏"), icon: 'bookmark', separator: true, run: () => favorite(asset.id) },
        { label: shortcut ? uiText("移除快捷入口") : uiText("添加到快捷入口"), icon: 'bolt',
          run: () => { if (shortcut) void shortcuts.remove(shortcut); else shortcuts.addAssets([asset.id]); } },
        ...(showEditing ? [remove] : []),
      ];
    }
    const items: AssetMenuItem[] = [];
    if (!target.background) items.push({ label: uiText("打开文件夹"), icon: 'folder', run: () => changeFolder(target.folder) });
    else if (showEditing) items.push({ label: uiText("导入素材"), icon: 'import', disabled: cannotEdit, run: () => uploadInput.current?.click() });
    if (showEditing && (desktop?.fileClipboard || embeddedProject || competition)) items.push({label:uiText('粘贴文件'),icon:'import',hint:'Ctrl+V',disabled:cannotEdit,run:()=>pasteFiles(target.folder)});
    if (target.disclosure) items.push({
      label: target.disclosure.expanded ? uiText("折叠子文件夹") : uiText("展开子文件夹"),
      icon: 'down', run: target.disclosure.toggle,
    });
    if (!remoteProject) items.push(explorer);
    if (target.addFolder || competition) items.push({ label: uiText("新建子文件夹"), icon: 'plus', separator: items.length > 0,
      disabled: !target.addFolder, run: () => target.addFolder?.() });
    if (showEditing) items.push({ label: uiText("新建白板"), icon: 'whiteboard', separator: !competition && !target.addFolder && items.length > 0,
      disabled: cannotEdit, run: () => void createWhiteboard(target.folder) });
    if (showEditing) items.push({ label: uiText('从素材模板新建白板'), icon: 'layers', disabled: cannotEdit, run: () => void createWhiteboard(target.folder, true) });
    if (showEditing && target.folder && !target.background) items.push(rename);
    if (target.folder && !target.background) items.push({
      label: favoriteFolders.includes(target.folder) ? uiText("取消收藏文件夹") : uiText("收藏文件夹"), icon: 'star', separator: true,
      run: () => favoriteFolder(target.folder),
    });
    if (showEditing && target.folder && !target.background) items.push(remove);
    return items;
  }
  function quickTag(id: string) {
    setLarge(false);
    setFilters(current => ({ ...current, tags: current.tags.includes(id) ? current.tags.filter(tag => tag !== id) : [...current.tags, id] }));
  }

  const canConfirm = versioned && editable && version?.id === asset?.latest.id && version?.state === 'draft';
  const recent = useMemo(() => {
    if (scope !== 'recent') return [];
    return gallery.assets.map(asset => ({ asset, createdAt: Date.parse(asset.createdAt) }))
      .sort((left, right) => right.createdAt - left.createdAt)
      .slice(0, recentAssetLimit).map(item => item.asset);
  }, [gallery.assets, scope]);
  const favoriteAssets = useMemo(() => gallery.assets.filter(item => favoriteIds.has(item.id)), [gallery.assets, favoriteIds]);
  const availableFavoriteFolders = useMemo(() => {
    const directories = new Set(gallery.folders);
    return favoriteFolders.filter(path => directories.has(path));
  }, [favoriteFolders, gallery.folders]);
  const baseAssets = scope === 'recent' ? recent : scope === 'favorites' ? favoriteAssets : gallery.assets;
  const searchText = query.trim();
  const semanticInput = useMemo(() => semantic && (searchText || searchImage) ? { text: searchText, image: searchImage } : undefined,
    [semantic, searchText, searchImage]);
  const searchImageData = searchImage?.dataUrl;
  const semanticPulseKey = useMemo(() => semantic && (searchText || searchImageData) ? Symbol() : undefined,
    [semantic, searchText, searchImageData]);
  const semanticActive = Boolean(semanticInput);
  const keywordSearch = semantic ? '' : searchText;
  const searching = Boolean(keywordSearch || semanticInput);
  const filesOnly = searching || includeSubfolders;
  const searchTerm = keywordSearch.toLowerCase();
  const searchKind: SemanticKind = filters.type === 'alpha' || filters.type === 'opaque' ? 'image' : (filters.type || 'all') as SemanticKind;
  const filtering = hasAssetFilters(filters);
  const scopeAssets = useMemo(() => baseAssets.filter(item => {
    const inFolder = folder === null || item.folder === folder || (filesOnly && (!folder || item.folder.startsWith(folder + '/')));
    return inFolder && matchesAsset(item, filters, searchTerm);
  }), [baseAssets, filesOnly, filters, folder, searchTerm]);
  const searchByImage = Boolean(searchImageData);
  const searchableAssets = useMemo(() => semanticActive
    ? scopeAssets.filter(item => matchesSemanticKind(item.latest.mime, searchKind, searchByImage))
      .toSorted((a, b) => a.id.localeCompare(b.id)) : [],
    [semanticActive, scopeAssets, searchKind, searchByImage]);
  const searchAssetIds = semanticActive && (filtering || scope !== 'all')
    ? searchableAssets.map(item => item.id).join(',') : undefined;
  // Whiteboard search indexes the file's metadata. Canvas layout edits only affect its saved version.
  const searchAssetRevision = useMemo(() => JSON.stringify(searchableAssets.map(item => [
    item.id, item.latest.mime, semanticAssetMetadata(item),
    item.latest.mime === whiteboardMime ? null : item.latest.id,
    item.latest.thumbnailUrl?.split('?')[0],
  ])), [searchableAssets]);
  const semanticSearch = useSemanticSearch({ path: prefix, input: ready ? semanticInput : undefined, kind: searchKind, folder,
    assetIds: searchAssetIds, assetRevision: searchAssetRevision, capabilitiesRevision, retry: searchRetry });
  const keywordRevealKey = useMemo(() => keywordSearch ? Symbol() : undefined, [keywordSearch]);
  const searchRevealKey = semanticSearch.revealKey ?? keywordRevealKey;
  const searchHits = semanticSearch.result?.hits;
  const searchRanks = useMemo(() => new Map(searchHits
    ?.filter(hit => semanticAccuracy === 0 || hit.score >= semanticAccuracy / 100)
    .map((hit, rank) => [hit.assetId, { versionId: hit.versionId, rank }])), [searchHits, semanticAccuracy]);
  const candidates = useMemo(() => {
    if (!semanticSearch.active) return scopeAssets;
    return searchableAssets.filter(item => {
      const match = searchRanks.get(item.id);
      return match && (item.latest.mime === whiteboardMime || match.versionId === item.latest.id);
    }).sort((left, right) => searchRanks.get(left.id)!.rank - searchRanks.get(right.id)!.rank);
  }, [semanticSearch.active, searchableAssets, scopeAssets, searchRanks]);
  const { rows: visible, pending: palettePending, failures: paletteFailures } = useColorFilter(candidates, filters.color, filters.colorAccuracy, trial ? 1 : 4);
  const previewIndex = large && asset ? visible.findIndex(item => item.id === asset.id) : -1;
  const childFolders = useMemo(() => folder === null || filesOnly ? [] : gallery.folders
    .filter(item => item && item.split('/').slice(0, -1).join('/') === folder), [folder, filesOnly, gallery.folders]);
  const showBackdrop = detailCompact && detailsVisible;
  const shellClasses = ['workspace', 'split-workspace', trial && 'trial-workspace', singlePane && 'single-pane',
    agentVisible && 'agent-visible', detailsDocked && 'details-docked',
    detailsVisible && 'details-visible', isLibrary && 'library-open',
    directoryVisible && 'directory-docked'].filter(Boolean).join(' ');
  const notices = <>
    {error && <p className="main-alert error" role="alert">{uiText(error)} <button aria-label={uiText("关闭提示")} onClick={() => setError('')}>×</button></p>}

  </>;

  const picker = {
    projects, currentId: project.id, hosts, hostChecks, localHostname, preferences: projectPreferences,
    onPreferences: onProjectPreferences, choose, configureProject, changeProjectIcon, deleteProject,
  };
  const createOnFilteredHost = () => create(projectHostForCreation(hosts, projectPreferences));

  function focusContent(target: EventTarget) {
    const side = target instanceof Element && target.closest<HTMLElement>('.pane-content')?.dataset.side;
    if (side === 'left' || side === 'right') focusSide(side);
  }
  function moveWorkspaceTab(id: string, side: Side, before?: string) {
    setDraggingTab(false);
    setPanes(current => moveTab(current, id, side, before));
  }
  function splitWorkspaceTab(id: string, side: Side) {
    setDraggingTab(false);
    setPanes(current => splitTab(current, id, side));
  }
  return <div className={shellClasses} data-screen={screen} data-competition={competition || undefined} data-tab-dragging={draggingTab || undefined} onFocusCapture={event => focusContent(event.target)}
    onPointerDownCapture={event => focusContent(event.target)} style={{
    '--left-pane': leftWidth + 'px', '--directory-width': directorySize + 'px', '--detail-panel': detailSize + 'px',
    '--directory-rail-width': directoryRailWidth + 'px',
  } as CSSProperties}>
    {!embeddedProject && <WorkspaceRail picker={picker} home={screen === 'home'} showHome={showHome} canCreate={canCreate}
      create={create} manageHosts={manageHosts} appSettings={appSettings} themePreference={themePreference}
      onTheme={onTheme} trial={Boolean(trial)} desktopPresentation={competition} openPicker={() => setProjectPickerOpen(true)} />}

    {home}
    {settingsPanel}
    {sides.map(side => panes[side].ids.length > 0 && <WorkspaceTabs key={side} layout={panes} side={side} compact={compact} online={online} desktopPresentation={competition}
      focus={focusSide} select={activate} move={moveWorkspaceTab} split={split ? undefined : splitWorkspaceTab}
      dragging={draggingTab} onDragTab={() => setDraggingTab(true)}
      create={dest => addBrowser(undefined, dest)} close={ids => void closeWorkspaceTabs(ids)}
      reopen={(id, dest) => setPanes(current => openFixedTab(current, id, dest))}
      createTerminal={terminalBridge && editable && !trial && (project.location || embeddedProject) ? createTerminal : undefined} />)}
    {!singlePane && <PanelResize side="panes" size={leftWidth} min={240} max={maxLeft}
      commit={width => { if (desktop) storeWidth('split:' + project.id, width); setPanes(current => ({ ...current, width })); }} />}
    <aside id="agent-panel" className="pane-content assistant-panel" data-side={agentSide} hidden={!agentVisible} aria-label={uiText("Agent 对话")}>
      <AgentSessionTabs sessions={agent} visible={agentVisible} writable={editable} onClose={ids => void closeAgentTabs(ids)} onReload={reloadAgentTab}
        onNew={competition && !editable ? async () => agent.openDraft() : editable ? () => agent.create((agent.active && composerAttachments.current.get(agent.active)?.selection) || { runner }) : undefined} />
      {agent.history && <AgentHistory sessions={agent} writable={editable} />}
      {!agent.history && !agent.tabs.length && <div className="empty-note">
        {agent.loading ? <span role="status">{uiText("正在读取会话…")}</span> : <><p role="alert" className="error">{uiText(agent.error)}</p>
          <button type="button" onClick={() => void agent.refresh()}>{uiText("重试")}</button></>}
      </div>}
      {agent.tabs.map(session => {
        if (session.subagentId && session.conversationId) {
          const id = session.conversationId;
          const root = agent.conversations.find(item => item.id === id);
          const detail = agent.details[id];
          const child = detail?.agents.find(item => item.id === session.subagentId);
          const parent = child?.parentId ? detail?.agents.find(item => item.id === child.parentId) : undefined;
          return <SubagentPanel key={session.id} tabId={session.id}
            hidden={!agentVisible || agent.history || agent.active !== session.id} agent={child} loading={!detail}
            error={detail?.error} pending={Boolean(detail?.waiting.includes(session.subagentId))}
            parent={parent ? subagentTitle(parent) : agentSessionTitle(root)} children={detail?.agents.filter(item => item.parentId === session.subagentId) ?? []}
            openParent={() => parent ? agent.openSubagent(id, parent.id) : agent.openTab(id)}
            waiting={detail?.waiting ?? []} openAgent={childId => agent.openSubagent(id, childId)} />;
        }
        return <AgentPanel key={session.id} sessionId={session.id} runtime={agentRuntime} hostname={executionHostname} theme={theme}
        conversation={agent.conversations.find(item => item.id === session.conversationId)}
        notificationRun={notificationRun?.conversationId === session.conversationId ? notificationRun : undefined}
        createConversation={selection => agent.create(selection, session.id)}
        openConversation={selection => agent.create(selection)}
        remember={item => agent.remember(item, session.id)}
        onFork={item => { agent.remember(item); agent.openTab(item.id); }}
        refreshConversations={agent.refresh}
        reportSession={agent.report} openSubagent={agent.openSubagent}
        project={project} defaultRunner={runner} capabilitiesRevision={capabilitiesRevision + connection.revision} followupMode={followupMode}
        references={session.references} markdownQuote={markdownQuote?.sessionId === session.id ? markdownQuote.quote : undefined}
        whiteboardSelection={agent.active === session.id && whiteboardSelection?.boardId === boardForAgent ? whiteboardSelection : undefined}
        selected={selected} onReference={ref => void attachReferences([ref], undefined, session.id)}
        attachmentRef={handle => {
          if (handle) composerAttachments.current.set(session.id, handle);
          else composerAttachments.current.delete(session.id);
        }}
        selectedSession={agent.active === session.id}
        hidden={!agentVisible || agent.history || agent.active !== session.id} readOnly={readOnly} desktopPresentation={competition && !canWriteProject} trial={Boolean(trial)} showCodexQuota={Boolean(settings)}
        onRemove={id => agent.updateTabs(tab => tab.id === session.id
          ? { ...tab, references: tab.references.filter(item => item.versionId !== id) } : tab)}
        onReferencesSent={versionIds => {
          const sent = new Set(versionIds);
          agent.updateTabs(tab => tab.id === session.id
            ? { ...tab, references: tab.references.filter(item => !sent.has(item.versionId)) } : tab);
        }}
        openPlugins={openPlugins}
        onRemoveMarkdownQuote={quote => setMarkdownQuote(current => current?.quote === quote ? undefined : current)}
        onInspect={ref => open(ref, true, 'comments')}
        onBrowserRun={agentBrowserEnabled ? browserAgent.start : undefined}
        onPreviewSaved={ref => void showSavedAgentAsset(ref, true)} onLocateSaved={ref => void showSavedAgentAsset(ref, false)}
        gallery={gallery}
        syncAssets={localLibrary?.gallery}
        onWorkspaceAction={action => {
          if (action.type === 'refreshAssets') void refresh().catch(cause => setError(describeError(cause)));
          if (action.type === 'refreshGoal') void agent.refresh();
        }}
        onDropReferences={(incoming, limits) => void attachReferences(incoming, limits, session.id)} />;
      })}
    </aside>
    <section className="pane-content pane-version" data-side={sideOf(panes, 'versions')} aria-label={uiText("版本管理")} hidden={!versionsVisible}>
      {(versionsVisible || openedVersions) && online && <VersionManagement key={project.id} project={project} editable={editable} desktopPresentation={competition} hosted={competition}
        configure={configureProject && !project.tutorial && (project.location || competition) ? () => configureProject(project, !project.location?.svnUrl) : undefined}
        visible={versionsVisible && !screen} status={repositoryStatus} locate={path => {
          const item = gallery.assets.find(a=>[a.folder,a.latest.filename].filter(Boolean).join('/')===path);
          if (item) locateAsset(item);
          else {
            activate('assets'); clearSearch(); setFilters(blankFilters);
            let directory=path;
            while(directory && !gallery.folders.includes(directory)) directory=directory.split('/').slice(0,-1).join('/');
            openFavoriteFolder(directory); setNotice(path);
          }
        }} create={canCreate ? () => create() : undefined} changed={refresh} />}
      {!online && <p className="empty-note">{uiText("工程主机未连接")}</p>}
    </section>
    {browserTabs.map(tab => <section key={tab.id} className="pane-content" data-side={sideOf(panes, tab.id)}
      hidden={!visibleTab(tab.id)} aria-label={uiText("浏览器页")}>
      <AnnotatedHtmlBrowser projectId={project.id} attachNote={note => attachNote(note)} loadAnnotations={!readOnly} desktopPresentation={competition} tab={tab} visible={!screen && visibleTab(tab.id)} focused={!screen && panes[panes.focus].active === tab.id}
        localProjectId={competition ? project.id : undefined}
        findProjectDocument={competition ? findBrowserDocument : undefined}
        showDeviceFrame={showDeviceFrame} onDeviceFrameChange={changeDeviceFrame}
        showDisplayCutout={showDisplayCutout} onDisplayCutoutChange={changeDisplayCutout}
        showFoldCrease={showFoldCrease} onFoldCreaseChange={changeFoldCrease}
        onActivate={activate} work={browserAgent.workByTab.get(tab.id)} onChange={updateBrowser} onViewportChange={updateBrowserViewport} onOpen={openBrowserLink} latestDocument={latestBrowserDocument}
        onAttach={readOnly ? undefined : attachBrowserFiles} />
    </section>)}
    {panes.whiteboards.map(tab => {
      const assets = ready ? gallery.assets : lastGallery.current.assets;
      const board = assets.find(item => item.id === tab.id && item.latest.mime === whiteboardMime);
      return <section key={tab.id} className="pane-content" data-side={sideOf(panes, tab.id)} hidden={!visibleTab(tab.id)} aria-label={tab.title}>
        {board && <div className="whiteboard-host" hidden={!ready}>
          <Suspense fallback={<p className="empty-note" role="status">{uiText("正在打开白板…")}</p>}>
            <WhiteboardPane key={board.id} asset={board} assets={assets} editable={editable && !boardUpgrade} desktopPresentation={competition && !canWriteProject}
              readOnlyMessage={canWriteProject ? boardUpgrade : undefined}
              ref={handle => { if (handle) boardEditors.current.set(tab.id, handle); else boardEditors.current.delete(tab.id); }}
              save={(source, base, operation) => saveWhiteboard(board, source, base, operation)} locateAsset={locateAsset} openAsset={open}
              startWithTemplates={whiteboardsWithTemplates.has(tab.id)} saveMedia={saveBoardMedia} settings={manageHosts}
              generationPath={canWriteProject && !trial ? competition ? `${prefix}/agent-settings/board-jobs`
                : `/hosts/${encodeURIComponent(project.location?.host.kind === 'ssh' ? projectHostId(project.location.host) : 'service')}/agent-settings/board-jobs` : undefined}
              textGenerationPath={agentRuntime.onDesktop ? '/hosts/local/agent-settings/board-jobs' : undefined}
              generationRevision={capabilitiesRevision + connection.revision}
              sendToAgent={sendWhiteboardSelection} onAgentSelection={boardForAgent === tab.id ? receiveWhiteboardSelection : undefined} />
          </Suspense>
        </div>}
        {!ready ? <div className="host-empty" role="status">
          <strong>{online ? libraryError || uiText("正在读取工程目录…") : uiText("工程主机未连接")}</strong>
          <button type="button" onClick={() => online ? void refresh().catch(() => {}) : connection.retry()}><Icon name="refresh" />{uiText("重试")}</button>
        </div> : !board && <div className="host-empty"><strong>{uiText("工程目录中已找不到这份白板")}</strong>
          <button type="button" onClick={() => void closeWorkspaceTabs([tab.id])}><Icon name="close" />{uiText("关闭白板")}</button></div>}
      </section>;
    })}
    {terminalBridge && panes.terminals.map(tab => <section key={tab.id} className="pane-content" data-side={sideOf(panes, tab.id)}
      hidden={!visibleTab(tab.id)} aria-label={uiText("工程终端")}>
      <Suspense fallback={<p className="empty-note">{uiText("正在启动终端…")}</p>}>
        <TerminalPane id={tab.id} bridge={terminalBridge} startup={terminals.current.get(tab.id)!}
          focused={!screen && visibleTab(tab.id) && panes[panes.focus].active === tab.id} theme={theme} />
      </Suspense>
    </section>)}
    <section className="studio-workspace pane-content" id="project-workspace" data-side={assetSide} data-preview-kind={previewKind}
      hidden={!assetVisible} aria-label={uiText("项目工作区")}>
    {online ? <>
    <aside className="directory" aria-label={uiText("资产库目录")} hidden={!isLibrary}>
      <header className="directory-heading">
        <button ref={directoryToggle} type="button" className="plain directory-toggle" aria-label={directoryVisible ? uiText("收起目录") : uiText("展开目录")}
          title={directoryVisible ? uiText("收起目录") : uiText("展开目录")} aria-controls="asset-directory" aria-expanded={directoryVisible}
          onClick={directoryVisible ? collapseDirectory : expandDirectory}>
          <Icon name={directoryVisible ? 'sidebarClose' : 'sidebarOpen'} />
        </button>
        {directoryVisible && <strong className="truncate" title={project.name}>{project.name}</strong>}
      </header>
      <AssetDirectory gallery={gallery} rootName={rootFolderName} favorites={favoriteAssets.length} favoriteFolders={availableFavoriteFolders} recent={Math.min(recentAssetLimit, gallery.assets.length)}
        shortcuts={shortcuts} selectedAssetIds={selections.map(ref => ref.assetId)} openAssetShortcut={asset => pick(asset, true)}
        scope={scope} folder={folder} reveal={directoryReveal} enabled={editable} desktopPresentation={competition} busy={busy} compact={!directoryVisible}
        onScope={changeScope} onFolder={changeFolder} onFolderDrop={canMoveAssets ? dropAssetsInFolder : undefined} onContext={showAssetMenu}
        onOpenFavoriteFolder={openFavoriteFolder} onToggleFavoriteFolder={favoriteFolder} onShowFavoriteFolders={expandDirectory}
        onImport={() => uploadInput.current?.click()} onImportFolder={() => folderInput.current?.click()}
        onVersionFolders={!project.location && folderBridge && editable ? () => setVersionFolderDialog({ folder }) : undefined}
        onFolderAdd={async path => { await createAssetFolder(path); await refresh(); }} />
      {directoryVisible && <PanelResize side="directory" size={directorySize} min={directoryMinimum} max={maxDirectory}
        commit={width => { setDirectoryWidth(width); storeWidth('directory', width); }} collapse={collapseDirectory} />}
    </aside>
    <main className="workspace-main" aria-label={uiText("资产库")} onDragOver={event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      if (hasAssetDrag(event.dataTransfer)) event.dataTransfer.dropEffect = 'none';
    }}
      onDrop={event => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        if (!editable || busy) return;
        try {
          if (!assetDropReferences(event.dataTransfer)) void importAssets(readDroppedAssets(event.dataTransfer));
        } catch (cause) { setError(describeError(cause)); }
      }}>
    {isLibrary && notice && <p className="main-alert library-toast" role="status">{uiText(notice.text)} <button aria-label={uiText("关闭提示")} onClick={() => setNotice('')}>×</button></p>}
      {!isLibrary && notices}
      <div className="workspace-scene" ref={previewScene} data-library={isLibrary || undefined} key={large ? 'preview' : 'library'}>
      {!ready ? <div className="host-empty" role="status">{libraryError ? <>
        <strong>{uiText("无法读取资产库")}</strong><span>{uiText(libraryError)}</span><button onClick={() => void refresh().catch(() => {})}>{uiText("重试")}</button>
      </> : <span>{uiText("正在读取工程目录…")}</span>}</div> : large ? asset && version ? <>
        <header className="gallery-heading">
          <button className="outline-control" onClick={closePreview}><Icon name="arrow" className="back-arrow" />{uiText("返回资产库")}</button>
          <div className="preview-identity"><strong className="truncate" title={version.filename}>{version.filename}</strong>
            {versioned && <span className="badge version-label">{compare ? uiText("版本对比") : <>{uiText("查看版本") + " "}<b>{versionLabel(version)}</b></>}</span>}
            {(remoteProject || !versioned) && version.id !== asset.latest.id && <button className="plain" onClick={() => open({assetId: asset.id, versionId: asset.latest.id}, true, tab, false)}>{versioned ? uiText("查看最新版本 ") + versionLabel(asset.latest) : uiText("查看当前文件")}</button>}</div>
          {isImage && !compare && <small className="preview-dimensions" title={uiText("尺寸")}>{version.width} × {version.height}</small>}
        </header>
        <div className="asset-preview-view">
          <RenderErrorBoundary resetKey={version.id + (compare ? ':' + compare.id : '')} fallback={retry =>
            <div className="host-empty" role="alert">
              <strong>{uiText("无法打开素材预览")}</strong>
              <button type="button" onClick={retry}><Icon name="refresh" />{uiText("重试")}</button>
            </div>}>
          {isImage ? <Preview annotationActions={annotationActions} desktopPresentation={competition}
            imageTools={{ canSave: editable && ready, save: saveProcessedImage, overwrite: version.id === asset.latest.id ? overwriteProcessedImage : undefined }}
            asset={asset} version={version} versions={versions} comments={comments} highlighted={highlight} highlight={setHighlight} locate={locate}
            region={readOnly ? null : region} readOnly={readOnly} busy={busy} comparing={versioned ? compare : null} onExitCompare={id => {
              setCompare(null);
              if (id !== version.id) open({ assetId: asset.id, versionId: id }, true, tab);
            }}
            onRestoreVersion={versioned && editable ? restoreVersion : undefined} onRegion={next => { setRegion(next); setTab('comments'); showDetails(); }} />
            : version.mime === whiteboardMime ? <div className="whiteboard-host">
              <Suspense fallback={<p className="empty-note" role="status">{uiText("正在打开白板…")}</p>}>
                <WhiteboardPane key={version.id} asset={{ ...asset, latest: version }} assets={gallery.assets} editable={false} desktopPresentation={competition} locateAsset={locateAsset} openAsset={open} />
              </Suspense>
            </div> : <MediaPreview annotationActions={annotationActions} desktopPresentation={competition} key={version.id} version={version} versioned={versioned} theme={theme} comparing={versioned ? compare : null} versions={versions} onCompare={setCompare} onExit={() => setCompare(null)}
              inspector={previewInspector} toolsVisible={previewToolsVisible} showTools={showPreviewTools}
              markdownDrafts={markdownDrafts.current}
              saveMarkdown={editable && version.id === asset.latest.id ? source => saveEditedVersion(new Blob([source]), version.filename) : undefined}
              onMarkdownSelection={editable ? attachMarkdown : undefined}
              saveTrim={canTrim ? saveTrimmedVersion : undefined}
              saveVideo={editable && ready ? saveVideoOutputs : undefined}
              saveModel={editable && version.id === asset.latest.id && (versioned || version.mime === 'model/gltf-binary') ? saveEditedVersion : undefined}
              onModelPictures={editable ? (item, views) => { void saveModelPictures(item.fileUrl, views).then(refresh).catch(() => {}); } : undefined} />}
          </RenderErrorBoundary>
          {!compare && previewIndex >= 0 && visible.length > 1 && <AssetPreviewSteps key={'asset-steps:' + version.id} assets={visible} index={previewIndex}
            disabled={busy} open={item => open({ assetId: item.id, versionId: item.latest.id }, true, 'preview', false)} />}
        </div>
      </> : asset ? <p className="empty-note" role="status">{uiText("正在加载素材…")}</p>
        : <div className="host-empty" role="status"><strong>{uiText("工程目录中已找不到此素材")}</strong><button onClick={closePreview}>{uiText("返回资产库")}</button></div>
      : <AssetBrowser desktopPresentation={competition} fileMarks={repositoryStatus.marks} cloudMarks={versioned && !project.location} versioned={versioned} scope={scope} folder={folder} folders={childFolders} selection={selectedReferences} location={assetLocation}
        includeSubfolders={includeSubfolders} onIncludeSubfolders={searching ? undefined : next => {
          setIncludeSubfolders(next);
          previousScroll.current = 0;
          assetScroll.current?.scrollTo(0, 0);
        }}
        directoryVisible={directoryVisible} onOpenDirectory={() => revealDirectory()}
        assets={visible} pending={palettePending} semanticActive={semanticSearch.active} semanticPending={semanticSearch.pending}
        searchRevealKey={searchRevealKey}
        searchPulseKey={semanticSearch.active && semanticPulseKey !== completedSearchPulse ? semanticPulseKey : undefined}
        onSearchPulseComplete={setCompletedSearchPulse}
        failures={paletteFailures} tags={gallery.tags} tagGroups={gallery.tagGroups}
        onManageTags={editable ? () => setTagManager('manage') : undefined} query={keywordSearch}
        searchControls={<SearchControls inputRef={searchInput} value={query} semantic={semantic} image={searchImage} accuracy={semanticAccuracy}
          onAccuracy={accuracy => {
            setSemanticAccuracy(accuracy);
            writeBrowserPreference(semanticAccuracyKey, String(accuracy));
          }}
          desktopPresentation={competition} onToggle={readOnly && competition ? undefined : toggleSearchMode} onImage={changeSearchImage} onValue={changeSearchText} onClear={clearSearchText} />}
        searchCriteria={semanticSearch.active && semanticInput ? <SemanticSearchCriteria text={semanticInput.text} image={semanticInput.image}
          onClearText={clearSearchText} onClearImage={() => changeSearchImage(undefined)} /> : undefined}
        searchFeedback={semanticSearch.active && <SemanticSearchFeedback search={semanticSearch} count={visible.length} matchingColor={palettePending}
          belowAccuracy={Boolean(searchHits?.length && !searchRanks.size)} onRetry={() => setSearchRetry(value => value + 1)} onSettings={settings} />}
        clearSearch={clearSearch}
        filters={filters} onFilters={setFilters} favorites={favoriteIds} onFavorite={favorite} onOpenFolder={changeFolder} onFolderDrop={canMoveAssets ? dropAssetsInFolder : undefined} onContext={showAssetMenu}
        onPick={pick} onSelect={selectAssets} onClearSelection={select} layout={layout} onLayout={setLayout} thumb={thumb} onThumb={setThumb}
        scrollRef={assetScroll} notices={notices} fileDrag={fileDrag} />}
      </div>
    </main>
    {hasInspector && <button type="button" className="plain-icon details-toggle" aria-label={uiText("切换详情面板")}
      title={detailsVisible ? uiText("收起详情面板") : uiText("展开详情面板")} aria-controls="workspace-inspector"
      aria-expanded={detailsVisible} onClick={detailsVisible ? closeDetails : showDetails}>
      <Icon name="sidebarOpen" className="details-open-icon" /><Icon name="sidebarClose" className="details-close-icon" />
    </button>}
    <aside className="inspector" aria-label={uiText("资源详情")} hidden={!hasInspector}>
      <div className="inspector-body">
      <header className="inspector-heading">
        <div className="inspector-heading-content" inert={!detailsVisible}>
        <strong>{uiText("资源详情")}</strong>
        {assetVisible && asset && version && <ToolPopover label="" title={uiText("资源操作")} icon="dots">{close => <>
          <a href={version.fileUrl + '?download=1'}><Icon name={isImage ? 'image' : 'document'} />{isImage ? uiText("下载原图") : uiText("下载原文件")}</a>
          {!remoteProject && (desktop?.openInExplorer || competition) && <button disabled={busy || !desktop?.openInExplorer && !browserFolders} onClick={() => {
            close();
            if (browserFolders) saveToBrowserFolder(asset.folder, version);
            else void openInExplorer(asset.folder, version);
          }}><Icon name="folder" />{uiText(browserFolders ? '保存到本机…' : '在资源管理器中打开')}</button>}
          {imageMimes.includes(version.mime) && (desktop?.openInPhotoshop || competition) && <button disabled={busy || !desktop?.openInPhotoshop} onClick={() => { close(); void openInPhotoshop(version.fileUrl); }}>
            <Icon name="image" />{uiText("用 Photoshop 打开")}</button>}
          {(desktop || competition) && <button disabled={!desktop && (!browserFolders || !editable)} onClick={() => {
            close();
            if (browserFolders && !desktop) setVersionFolderDialog({ folder: asset.folder, connect: true });
            else void chooseSaveDirectory();
          }}><Icon name="folder" />{uiText("选择本机保存目录")}</button>}
          {(editable || competition) && <button disabled={!editable} onClick={() => { close(); versionInput.current?.click(); }}><Icon name="upload" />{versioned ? uiText("导入更新草稿") : uiText("替换文件…")}</button>}
        </>}</ToolPopover>}
        </div>
      </header>
      <div id="workspace-inspector" className="inspector-content" inert={!detailsVisible}>
      {selections.length > 1 ? <p className="empty-note">{uiText("已选择") + " "}{selections.length}{" " + uiText("项素材。")}</p>
        : !asset || !version ? <p className="empty-note">{uiText("选中素材查看详情。")}</p> : <>
        <nav className="detail-tabs" aria-label={uiText("资源详情页签")}>
          {([
            ['info', '信息', 'document'], ['comments', '批注', 'chat'], ['versions', versioned && '版本', 'layers'],
            ['preview', previewTabTitle, previewKind === 'markdown' ? 'list' : 'box'],
          ] as const).map(([item, label, icon]) => label &&
            <button key={item} type="button" title={uiText(label)} aria-pressed={detailTab === item} data-active={detailTab === item}
              onClick={() => setTab(item)}><Icon name={icon} /><span className="truncate">{uiText(label)}</span></button>)}
        </nav>
        {previewTabTitle && <div className="inspector-format" hidden={detailTab !== 'preview'} ref={setPreviewInspector} />}
        {detailTab !== 'preview' && <div className="detail-scroll" key={detailTab}>
          {detailTab === 'info' && <>
            {!large && (selectedKind === 'video' || selectedKind === 'audio'
              ? detailsVisible && <InlineMediaPreview key={version.id} version={version} title={version.filename} open={() => selection && open(selection)} />
              : <button className="detail-preview" aria-label={isImage ? uiText("打开大图预览") : uiText("打开素材预览")}
                onClick={() => selection && open(selection)}><MediaThumbnail version={version} asset={asset} alt={version.filename} /></button>)}
            {palette.length > 0 && <div className="palette" aria-label={uiText("素材主色")}><small>{uiText("主色")}</small>{palette.map(color =>
              <button key={color} aria-label={uiText("按相近颜色筛选 ") + color} title={color} style={{ backgroundColor: color }} onClick={() => {
                navigate('assets'); setFilters(current => ({ ...current, color }));
                if (detailCompact) setDetailsDrawer(false);
              }} />)}</div>}
            <header className="asset-info-heading">
              <div className="asset-info-title">
                <h3 title={version.filename}>{version.filename}</h3>
                <button className="plain-icon" aria-label={favoriteIds.has(asset.id) ? uiText("取消收藏") : uiText("收藏")}
                  title={favoriteIds.has(asset.id) ? uiText("取消收藏") : uiText("收藏")}
                  aria-pressed={favoriteIds.has(asset.id)} onClick={() => favorite(asset.id)}><Icon name="bookmark" /></button>
              </div>
              <div className="asset-info-meta"><small>{mimeNames[version.mime]}{versioned && ' · ' + versionLabel(version)}</small>
                {versioned && <span className="badge asset-info-state" data-state={assetState(version)}>{assetStateLabel(version)}</span>}</div>
            </header>
            <div className="asset-tags" ref={tagRegion}>
              <strong className="detail-label">{uiText("标签")}</strong>
              {(asset.tags.length > 0 || editable || competition) && <div className="tag-list">
                {(editable || competition ? asset.tags.slice(0, -1) : asset.tags).map(tag => appliedTagChip(tag, asset.id))}
                {(editable || competition) && <div className="tag-list-tail">
                  {lastTag && appliedTagChip(lastTag, asset.id)}
                  <button ref={tagPickerButton} className="tag-add" aria-label={uiText("添加标签")} title={uiText("添加标签")}
                    disabled={!editable} aria-expanded={tagPickerOpen} aria-controls={editable ? 'asset-tag-picker' : undefined}
                    onClick={() => setTagPickerAsset(tagPickerOpen ? undefined : asset.id)}><Icon name="plus" /></button>
                </div>}
              </div>}
              {editable && <div id="asset-tag-picker" hidden={!tagPickerOpen}>
                {availableTags.length > 0 && <div className="tag-picks" role="group" aria-label={uiText("可添加标签")}>{availableTags.map(tag =>
                  <button key={tag.id} className="tag-chip" aria-disabled={pendingTags.has(asset.id + ':' + tag.id)} onClick={event => {
                    if (pendingTags.has(asset.id + ':' + tag.id)) return;
                    if (event.detail === 0) tagPickerButton.current?.focus();
                    void editAssetTag(tag.id, true);
                  }}>{tag.name}</button>)}</div>}
                <div className="tag-picker-actions">
                  <button className="tag-new" onClick={() => setTagManager('create')}><Icon name="plus" />{uiText("新建项目标签")}</button>
                </div>
              </div>}
            </div>
            {asset.tagStatus && <p className="muted" role="status">{uiText(tagStatus[asset.tagStatus])}{asset.tagError ? ` · ${asset.tagError}` : ''}</p>}
            {asset.tagStatus === 'failed' && editable && <button onClick={() => void perform(async () => { await api(assetPath! + '/match-tags', json('POST', {})); await refresh(); })}>{uiText("重新匹配标签")}</button>}
            <div className="asset-description-field">
              <label className="detail-label" htmlFor="asset-description">{uiText("描述")}</label>
              <textarea aria-label={uiText("资源描述")} id="asset-description" key={asset.id} defaultValue={asset.description} placeholder={uiText("添加资源描述…")} disabled={!editable} onBlur={event => {
                const description = event.target.value;
                if (description !== asset.description) void perform(async () => { await api(assetPath!, json('PATCH', { description })); await refresh(); });
              }} />
            </div>
            <section className="detail-section" aria-label={uiText("文件信息")}><strong className="detail-label">{uiText("文件信息")}</strong>
              <dl className="file-facts">
                <div><dt>{uiText("源文件")}</dt><dd>{version.filename}</dd></div>
                <div><dt>{uiText("目录")}</dt><dd>{asset.folder || uiText("根目录")}</dd></div>
                {isImage && <div><dt>{uiText("尺寸")}</dt><dd>{version.width} × {version.height}</dd></div>}
                <div><dt>{uiText("大小")}</dt><dd>{fileSize(version.bytes)}</dd></div>
                <div><dt>{uiText("更新时间")}</dt><dd>{new Date(asset.updatedAt).toLocaleString(getLanguage())}</dd></div>
                <div><dt>SHA-256</dt><dd title={version.sha256}><code>{version.sha256.slice(0, 12)}</code></dd></div>
              </dl>
            </section>
            <details className="disclosure detail-section detail-source">
              <summary><Icon name="down" />{uiText("来源与引用")}</summary>
              <div className="detail-source-actions">
                <a className="button outline-control" href={`${version.fileUrl}?download=1`}><Icon name="download" />{isImage ? uiText("下载原图") : uiText("下载原文件")}</a>
                {selected && (editable || competition) && <button className="outline-control" disabled={!editable} onClick={() => void attachRef(selected)}><Icon name="link" />{uiText("引用给 Agent")}</button>}
              </div>
            </details>
          </>}
          {detailTab === 'comments' && <>
            <header className="detail-list-heading"><h3>{version.filename}</h3><small>{versioned && versionLabel(version) + ' · '}{comments.length}{" " + uiText("条批注")}</small></header>
            {comments.map(comment => <div key={comment.id} ref={highlight === comment.id ? commentRow : undefined} className="comment" data-active={highlight === comment.id}
              onPointerEnter={() => comment.region && setHighlight(comment.id)} onPointerLeave={() => setHighlight(null)}>
              <header>{comment.number && <b>{comment.number}</b>}<strong>{comment.author}</strong><small>{comment.resolved ? uiText("已解决") : uiText("待处理")}</small></header><p className="preserve">{comment.text}</p>
              <div className="row">{comment.region && <button className="plain" onClick={() => { setLarge(true); locate(comment.id); }}>{uiText("定位标记")}</button>}
                {comment.visual && <button className="plain" onClick={() => setViewNote(comment.visual!)}>{uiText("回看画面")}</button>}
                {editable && comment.visual && <button className="plain" onClick={() => void attachNote(comment.visual!,version.filename).catch(cause => setError(describeError(cause)))}>{uiText("引用批注")}</button>}
                {!readOnly && <button className="plain" onClick={() => void perform(async () => { await api(`${versionPath}/comments/${comment.id}`, json('PATCH', { resolved: !comment.resolved })); setComments(rows => rows.map(row => row.id === comment.id ? { ...row, resolved: !row.resolved } : row)); })}>{comment.resolved ? uiText("重新打开") : uiText("标记已解决")}</button>}</div>
            </div>)}
            {(!readOnly || competition) && <div className="comment-editor">
              <label className="field">{region ? uiText("填写区域意见") : versioned ? uiText("新增批注 · ") + versionLabel(version) : uiText("新增批注")}<textarea aria-label={region ? uiText("区域意见") : uiText("新增批注")}
                disabled={readOnly} placeholder={uiText("写下批注…")} value={feedback} onChange={event => setFeedback(event.target.value)} maxLength={4000} /></label>
              <button className="primary" disabled={readOnly || !feedback.trim() || busy} onClick={() => void saveComment()}>{region ? uiText("保存标记与意见") : uiText("发送批注")}</button>
              {region && <button onClick={() => setRegion(null)}>{uiText("取消框选")}</button>}
            </div>}
          </>}
          {detailTab === 'versions' && <>
            <header className="detail-list-heading">
              <h3>{version.filename}</h3>
            </header>
            {editable && <button className="outline-control" disabled={busy} onClick={() => versionInput.current?.click()}><Icon name="upload" />{uiText("导入更新草稿")}</button>}
            <div className="version-list">{versions.map(item => <div key={item.id} className="version-item" data-active={version.id === item.id}>
              <button onClick={() => open({ assetId: asset.id, versionId: item.id }, true, 'versions')}><MediaThumbnail version={item} /><span>{versionLabel(item)} <small>{item.id === asset.publishedId ? uiText("库内当前版") : item.state === 'draft' ? uiText("草稿") : uiText("历史版")}</small></span></button>
              {item.note && <p>{item.note}</p>}{item.id !== version.id && <div className="row">{(isImage || mediaKind(version.mime) === 'model') && <button onClick={() => { setLarge(true); setCompare(item); }}>{uiText("与当前选中对比")}</button>}
                {editable && <button disabled={busy} onClick={() => restoreVersion(item.id)}>{uiText("恢复为草稿")}</button>}</div>}
            </div>)}</div>
          </>}
        </div>}
        <footer className="detail-actions">
          {canConfirm && <button className="primary" disabled={busy} onClick={() => void perform(async () => {
            await api(versionPath! + '/publish', json('POST', {})); await refresh(); setVersions(await apiList<Version>(assetPath! + '/versions')); setNotice('已确认提交资源库。');
          })}>{uiText("确认提交资源库")}</button>}
          {selected && (editable || competition) && <button className="outline-control detail-agent-action" disabled={!editable} onClick={() => void attachRef(selected)}><Icon name="link" />{uiText("引用给 Agent")}</button>}
        </footer>
      </>}
      </div>
      </div>
      {detailsDocked && <PanelResize side="details" size={detailSize} min={detailMinimum} max={maxDetail}
        commit={width => { setDetailWidth(width); storeWidth('details', width); }} />}
    </aside>
    </> : <main className="host-empty" aria-label={uiText("资产库连接状态")}>
      <Icon name={connection.state === 'directory-unavailable' ? 'folder' : 'hosts'} />
      <strong>{connection.state === 'connecting' ? uiText("正在连接主机…") : connection.state === 'directory-unavailable' ? uiText("工程目录不可用") : uiText("Host 未连接")}</strong>
      <span>{[project.location?.host.kind === 'ssh' ? project.location.host.destination : '', project.name].filter(Boolean).join(' · ')}</span>
      {connection.detail && <small>{uiText(connection.detail)}</small>}
      {connection.state !== 'connecting' && <div className="row">
        {connection.needsLocalBinding && project.location?.host.kind === 'local' && project.role === 'owner' &&
          <button disabled={busy} onClick={() => void reconnectLocal()}>{uiText("选择本机目录")}</button>}
        <button onClick={connection.retry}><Icon name="refresh" />{uiText("重试")}</button>
      </div>}
      {error && <small role="alert">{uiText(error)}</small>}
    </main>}
    <button className="workspace-backdrop" aria-label={uiText("关闭浮动面板")} data-visible={showBackdrop} inert={!showBackdrop}
      onClick={() => setDetailsDrawer(false)} />
    </section>
    {connection.state === 'reconnecting' && <div className="host-reconnecting" role="status"><i aria-hidden="true" />{uiText("正在重新连接")}</div>}
    <footer className="statusbar">{trial ? <TrialFooter trial={trial} projectId={project.id} /> : <>
      <span className="app-version" title={uiText("当前版本")}>v{clientVersion}</span>
      {openGuide && <button className="edge" onClick={openGuide}>{uiText('新手引导')}</button>}
    </>}</footer>
    {isLibrary && assetMenu && <AssetContextMenu request={assetMenu} items={assetMenuItems(assetMenu.target)}
      onClose={() => setAssetMenu(current => current === assetMenu ? undefined : current)} />}
    {entryDialog && <LibraryEntryDialog {...entryDialog} assets={gallery.assets} disk={localProject || remoteProject}
      submit={name => editLibraryEntry(entryDialog.action, entryDialog.target, name)} onClose={() => setEntryDialog(undefined)} />}
    {versionFolderDialog && (project.location || folderBridge) && <VersionFoldersDialog bridge={folderBridge} browser={Boolean(browserFolders)} projectId={project.id}
      projectLocation={project.location ?? undefined} repository={repositoryStatus.repository}
      folders={gallery.folders} current={versionFolderDialog.folder} startAdding={versionFolderDialog.connect}
      close={() => setVersionFolderDialog(undefined)}
      openVersions={() => { setVersionFolderDialog(undefined); navigate('versions'); }} />}
    {viewNote && <VisualNoteViewer note={viewNote} close={() => setViewNote(undefined)} />}
    <input ref={uploadInput} type="file" accept={mediaAccept} hidden multiple onChange={event => { void importAssets(Array.from(event.target.files ?? [])); event.target.value = ''; }} />
    <input ref={element => { folderInput.current = element; element?.setAttribute('webkitdirectory', ''); }}
      type="file" aria-label={uiText("选择素材文件夹")} hidden multiple onChange={event => { void importAssets(Array.from(event.target.files ?? [])); event.target.value = ''; }} />
    <input ref={versionInput} type="file" accept={mediaAccept} hidden onChange={event => { if (asset) void importAssets(Array.from(event.target.files ?? []), { assetId: asset.id, versionId: asset.latest.id }); event.target.value = ''; }} />
    {tagManager && editable && <ProjectTagsDialog tags={gallery.tags} groupNames={gallery.tagGroups} projectPath={prefix}
      createTag={tagManager === 'create'} refresh={refresh} close={() => setTagManager(undefined)} />}
    {projectPickerOpen && <dialog ref={workspaceDialog} className="modal project-members-modal"
      aria-labelledby="modal-title" onClose={() => setProjectPickerOpen(false)} onClick={event => {
        if (event.currentTarget !== event.target) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) closeDialog();
      }}>
      <header className="section-heading"><h3 id="modal-title">{uiText('项目')}</h3>
        <button type="button" aria-label={uiText("关闭")} onClick={closeDialog}>×</button></header>
      <ProjectPicker {...picker} choose={id => { closeDialog(); choose(id); }}
        configureProject={configureProject ? item => { closeDialog(); configureProject(item); } : undefined}
        changeProjectIcon={changeProjectIcon ? item => { closeDialog(); changeProjectIcon(item); } : undefined}
        deleteProject={deleteProject ? item => { closeDialog(); deleteProject(item); } : undefined} />
      {canCreate && <button className="primary" onClick={() => { closeDialog(); createOnFilteredHost(); }}>{uiText("新建工程")}</button>}
      {error && <p className="error" role="alert">{uiText(error)}</p>}
    </dialog>}
  </div>;
}
