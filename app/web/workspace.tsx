import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { Asset, Comment, Gallery, ImportedPackage, MarkdownExcerpt, MarkdownQuote, PackagePlan, Project, ProjectHost, Reference, Region, Runner, Tag, TrialStatus, Version } from '../shared/contracts.ts';
import { exampleAssetFilename, maxAgentReferences, projectUsesVersions } from '../shared/contracts.ts';
import { formatForFilename, imageMimes, mediaAccept, mediaKind, mimeNames } from '../shared/media.ts';
import type { SemanticKind } from '../shared/media.ts';
import { api, describeError, fileSize, json, operationId } from './api.ts';
import { AgentPanel } from './agent-panel.tsx';
import type { ComposerReference, ComposerReferenceLimits, ComposerSuggestion } from './agent-panel.tsx';
import { Preview } from './preview.tsx';
import { InlineMediaPreview, MediaPreview } from './media-preview.tsx';
import { MediaThumbnail } from './media-thumbnail.tsx';
import { SearchControls, SemanticSearchCriteria, SemanticSearchFeedback, useSemanticSearch } from './semantic-search.tsx';
import type { SearchImage } from './semantic-search.tsx';
import { VersionFoldersDialog } from './version-folders.tsx';
import { localProjectLibrary } from './local-project-library.ts';
import { Deliveries, Reviews } from './project-panels.tsx';
import { ProjectPicker, ProjectPickerPopover, projectHostForCreation, useProjectContextMenu } from './project-picker.tsx';
import { findProjectHost, visibleProjects } from './project-hosts.ts';
import type { ProjectHostEntry, ProjectListPreferences } from './project-hosts.ts';
import type { HostCheck } from './host-management.tsx';
import { Brand } from './brand.tsx';
import { AssetBrowser, AssetDirectory, assetState, assetStateLabel, blankFilters, hasAssetFilters, matchesAsset, useColorFilter } from './asset-browser.tsx';
import type { AssetFilters, AssetLayout, AssetScope, AssetSelectionMode } from './asset-browser.tsx';
import { AssetContextMenu } from './asset-context-menu.tsx';
import type { AssetMenuItem, AssetMenuRequest, AssetMenuTarget, OpenAssetMenu } from './asset-context-menu.tsx';
import { Icon, PanelResize, ToolPopover, useViewportWidth } from './workspace-chrome.tsx';
import { TrialFooter } from './trial.tsx';
import type { ConnectionSnapshot } from './project-connection.ts';
import { desktop } from './desktop.ts';
import type { Theme, ThemePreference } from './desktop.ts';

interface Props {
  project: Project;
  projects: Project[];
  hosts: ProjectHostEntry[];
  hostChecks?: Readonly<Record<string, HostCheck>>;
  projectPreferences: ProjectListPreferences;
  onProjectPreferences(preferences: ProjectListPreferences): void;
  runner: Runner;
  choose(id: string): void;
  create(host?: ProjectHost): void;
  configureProject?(item: Project): void;
  manageHosts?: () => void;
  help(): void;
  settings?: () => void;
  capabilitiesRevision: number;
  theme: Theme;
  themePreference: ThemePreference;
  onTheme(preference: ThemePreference): void;
  canCreate: boolean;
  connection: ConnectionSnapshot & { retry(): void };
  trial?: TrialStatus;
}

const empty: Gallery = { assets: [], tags: [], folders: [], quota: { limit: 1, used: 0 } };
const tagStatus = { queued: '等待匹配标签', running: '正在识别图片', matched: '已匹配项目标签', empty: '没有匹配的标签', failed: '标签匹配失败', superseded: '已保留手动标签' };
const spritePrompt = '用引用素材制作一张 128 × 128 的透明 PNG 道具图标，保留像素边缘，检查实际尺寸和透明区域。';
const versionLabel = (item: Version) => `V${item.ordinal}`;
const viewTabs = [['assets', 'image', '资产'], ['reviews', 'team', '评审'], ['delivery', 'upload', '交付']] as const;
const themeOptions = [['light', 'sun', '浅色主题'], ['dark', 'moon', '深色主题'], ['system', 'monitor', '跟随系统']] as const;
const loadWidth = (panel: string) => Number(localStorage.getItem('gamesparker-ui-width:' + panel)) || 0;
const storeWidth = (panel: string, width: number) => localStorage.setItem('gamesparker-ui-width:' + panel, String(width));
const fitWidth = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const directoryRailWidth = 44;
const semanticAccuracyKey = 'gamesparker-semantic-accuracy';
const defaultSemanticAccuracy = 45;

function loadFavorites(key: string): string[] {
  try {
    const values: unknown = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(values) ? values.filter((item): item is string => typeof item === 'string') : [];
  } catch { return []; }
}

export function Workspace({ project, projects, hosts, hostChecks, projectPreferences, onProjectPreferences, runner, choose, create,
  configureProject, manageHosts, help, settings, canCreate, connection, trial, capabilitiesRevision, theme, themePreference, onTheme }: Props) {
  const { projectMenu, projectMenuTrigger } = useProjectContextMenu(configureProject);
  const versioned = projectUsesVersions(project);
  const online = connection.state === 'connected';
  const [loaded, setLoaded] = useState<{ revision: number; gallery: Gallery }>();
  const ready = online && loaded?.revision === connection.revision;
  const gallery = ready ? loaded.gallery : empty;
  const [libraryError, setLibraryError] = useState('');
  const [view, setView] = useState<'assets' | 'reviews' | 'delivery'>('assets');
  const [reviewFocus, setReviewFocus] = useState<string>();
  const [deliveryFocus, setDeliveryFocus] = useState<string>();
  const [layout, setLayout] = useState<AssetLayout>('grid');
  const [thumb, setThumb] = useState(168);
  const [scope, setScope] = useState<AssetScope>('all');
  const [folder, setFolder] = useState<string | null>(null);
  const [includeSubfolders, setIncludeSubfolders] = useState(false);
  const [query, setQuery] = useState('');
  const [semantic, setSemantic] = useState(false);
  const [semanticAccuracy, setSemanticAccuracy] = useState(() => {
    const saved = Number(localStorage.getItem(semanticAccuracyKey) ?? defaultSemanticAccuracy);
    return Number.isFinite(saved) ? Math.min(100, Math.max(0, Math.round(saved))) : defaultSemanticAccuracy;
  });
  const [searchImage, setSearchImage] = useState<SearchImage>();
  const [searchRetry, setSearchRetry] = useState(0);
  const [savedFilters, setFilters] = useState<AssetFilters>(blankFilters);
  const filters = useMemo(() => versioned || !savedFilters.status ? savedFilters : { ...savedFilters, status: '' }, [versioned, savedFilters]);
  const folderFavoritesKey = 'gamesparker-folder-favorites:' + project.id;
  const [favorites, setFavorites] = useState(() => loadFavorites('gamesparker-favorites:' + project.id));
  const [favoriteFolders, setFavoriteFolders] = useState(() => [...new Set(loadFavorites(folderFavoritesKey).filter(Boolean))]);
  useEffect(() => {
    try { localStorage.setItem(folderFavoritesKey, JSON.stringify(favoriteFolders)); } catch {}
  }, [folderFavoritesKey, favoriteFolders]);
  const [selections, setSelections] = useState<Reference[]>([]);
  const picked = selections.length === 1 ? selections[0] : undefined;
  const selectedReferences = useMemo(() => new Map(selections.map(item => [item.assetId, item])), [selections]);
  const [versions, setVersions] = useState<Version[]>([]);
  const [comments, setComments] = useState<Comment[]>([]);
  const [palette, setPalette] = useState<string[]>([]);
  const [large, setLarge] = useState(false);
  const [previewFromReview, setPreviewFromReview] = useState(false);
  const [compare, setCompare] = useState<Version | null>(null);
  const [tab, setTab] = useState<'info' | 'comments' | 'versions' | 'preview'>('info');
  const [previewInspector, setPreviewInspector] = useState<HTMLDivElement | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [region, setRegion] = useState<Region | null>(null);
  const [feedback, setFeedback] = useState('');
  const [refs, setRefs] = useState<ComposerReference[]>([]);
  const [markdownQuote, setMarkdownQuote] = useState<MarkdownQuote>();
  const markdownDrafts = useRef(new Map<string, string>());
  const [suggestion, suggest] = useState<ComposerSuggestion>();
  const [collapseAgent, toggleAgent] = useState(false);
  const [collapseDetail, toggleDetail] = useState(true);
  const [history, setHistory] = useState(false);
  const [agentDrawer, setAgentDrawer] = useState(false);
  const [directoryDrawer, setDirectoryDrawer] = useState(false);
  const [directoryCollapsed, setDirectoryCollapsed] = useState(false);
  const [directoryReveal, setDirectoryReveal] = useState<{ folder?: string }>();
  const [assetLocation, setAssetLocation] = useState<{ id: string }>();
  const [detailsDrawer, setDetailsDrawer] = useState(false);
  const [agentWidth, setAgentWidth] = useState(() => loadWidth('agent'));
  const [directoryWidth, setDirectoryWidth] = useState(() => loadWidth('directory'));
  const [detailWidth, setDetailWidth] = useState(() => loadWidth('details'));
  const [reviewDetail, setReviewDetail] = useState<HTMLDivElement | null>(null);
  const [pane, setPane] = useState<'projects' | 'tags' | 'member' | 'review' | null>(null);
  const [versionFolderDialog, setVersionFolderDialog] = useState<{ folder: string | null; connect?: boolean }>();
  const [assetMenu, setAssetMenu] = useState<AssetMenuRequest>();
  const [packageImport, setPackageImport] = useState<{ file: File; plan: PackagePlan; operation: string }>();
  const [formText, setFormText] = useState('');
  const [formAux, setFormAux] = useState('');
  const [members, setMembers] = useState<{ login: string; role: string }[]>([]);
  const [reviewInvite, setReviewInvite] = useState('');
  const [tagPickerAsset, setTagPickerAsset] = useState<string>();
  const [pendingTags, setPendingTags] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [tour, setTour] = useState(project.tutorial && !localStorage.getItem(`gamesparker-tour:${project.id}`) ? 1 : 0);
  const uploadInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const modelPictureQueue = useRef(Promise.resolve());
  const packageInput = useRef<HTMLInputElement>(null);
  const versionInput = useRef<HTMLInputElement>(null);
  const reviewRow = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const directoryToggle = useRef<HTMLButtonElement>(null);
  const assetScroll = useRef<HTMLDivElement>(null);
  const previousScroll = useRef(0);
  const galleryRequests = useRef({ sent: 0, applied: 0 });
  const tagRegion = useRef<HTMLDivElement>(null);
  const tagPickerButton = useRef<HTMLButtonElement>(null);
  const viewportWidth = useViewportWidth();
  const agentCompact = viewportWidth <= 1100;
  const directoryCompact = viewportWidth <= 720;
  const detailCompact = viewportWidth <= 760;
  const directoryCrowded = viewportWidth <= 1399;
  const wide = viewportWidth >= 1750;
  const isLibrary = online && view === 'assets' && !large;
  const agentDocked = !agentCompact && !collapseAgent;
  const agentVisible = agentCompact ? agentDrawer : agentDocked;
  const detailsDocked = online && view !== 'delivery' && !detailCompact && !collapseDetail;
  const detailsVisible = online && view !== 'delivery' && (detailCompact ? detailsDrawer : detailsDocked);
  const directoryCanDock = !directoryCompact && !(detailsDocked && directoryCrowded);
  const directoryDocked = isLibrary && directoryCanDock && !directoryCollapsed;
  const directoryVisible = directoryDocked || (isLibrary && !directoryCanDock && directoryDrawer);
  const maxAgent = fitWidth(viewportWidth - 832, 280, 640);
  const agentSize = fitWidth(agentWidth || (wide ? 360 : viewportWidth < 1440 ? 300 : 320), 280, maxAgent);
  const panelBudget = viewportWidth - 52 - (agentDocked ? agentSize : 0) - 320;
  const preferredDetail = fitWidth(detailWidth || (wide ? 340 : 320), 280, 520);
  const maxDirectory = fitWidth(panelBudget - (detailsDocked ? preferredDetail : 0), 180, 360);
  const directorySize = fitWidth(directoryWidth || (wide ? 200 : viewportWidth < 1440 ? 180 : 188), 180, maxDirectory);
  const maxDetail = fitWidth(panelBudget - (directoryDocked ? directorySize : isLibrary ? directoryRailWidth : 0), 280, 520);
  const detailSize = fitWidth(preferredDetail, 280, maxDetail);
  const prefix = `/projects/${project.id}`;
  const asset = gallery.assets.find(item => item.id === picked?.assetId);
  const pinnedFile = picked && (previewFromReview || markdownDrafts.current.has(picked.versionId));
  const selection = !versioned && !pinnedFile && asset && picked?.versionId !== asset.latest.id
    ? { assetId: asset.id, versionId: asset.latest.id } : picked;
  const version = asset?.latest.id === selection?.versionId ? asset?.latest : versions.find(item => item.id === selection?.versionId);
  const assetPath = asset && `${prefix}/assets/${asset.id}`;
  const versionPath = version && `${assetPath}/versions/${version.id}`;
  const readOnly = !online || Boolean(trial && trial.state !== 'active');
  const editable = project.role === 'owner' && !readOnly;
  const remoteProject = project.location?.host.kind === 'ssh' || connection.source === 'ssh';
  const localProject = project.location?.host.kind === 'local';
  const localLibrary = useMemo(() => localProject ? localProjectLibrary(project.id, desktop?.projectDirectories) : undefined, [project.id, localProject]);
  function saveFile<T extends Reference>(work: () => Promise<T>) {
    return localLibrary ? localLibrary.save(work, ref => [ref]) : work();
  }
  const previewKind = view === 'assets' && large && version ? mediaKind(version.mime) : undefined;
  const markdownPreviewVersion = editable && previewKind === 'markdown' ? version?.id : undefined;
  useLayoutEffect(() => { setMarkdownQuote(undefined); }, [markdownPreviewVersion]);
  const canTrim = (previewKind === 'audio' || previewKind === 'video') && editable && version?.id === asset?.latest.id;
  const previewTabTitle = previewKind === 'model' ? '预览' : previewKind === 'markdown' ? '大纲' : canTrim ? '剪辑' : undefined;
  const detailTab = (tab === 'versions' && !versioned) || (tab === 'preview' && !previewTabTitle) ? 'info' : tab;
  const previewToolsVisible = detailTab === 'preview' && detailsVisible;
  const tagPickerOpen = editable && Boolean(asset && tagPickerAsset === asset.id);
  const availableTags = tagPickerOpen && asset ? gallery.tags.filter(tag => !asset.tags.some(item => item.id === tag.id)) : [];
  const lastTag = asset?.tags.at(-1);
  const waiting = gallery.assets.some(item => item.tagStatus === 'queued' || item.tagStatus === 'running');

  const refresh = useCallback(async () => {
    if (!online) return;
    const requests = galleryRequests.current;
    const request = ++requests.sent;
    try {
      const next = await (localLibrary?.gallery() ?? api<Gallery>(prefix + '/gallery', { cache: 'no-store' }));
      if (requests !== galleryRequests.current || request <= requests.applied) return;
      requests.applied = request;
      setLibraryError('');
      setLoaded({ revision: connection.revision, gallery: next });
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
  }, [online, prefix, connection.revision, connection.retry, remoteProject, localLibrary]);
  const beforeFileAction = localLibrary && !versioned ? refresh : undefined;
  useEffect(() => {
    void refresh().catch(() => {});
    return () => { galleryRequests.current = { sent: 0, applied: 0 }; };
  }, [refresh]);
  useEffect(() => {
    if (!online || (!remoteProject && !localLibrary)) return;
    let pending = false;
    const update = () => {
      if (pending || document.hidden) return;
      pending = true;
      void refresh().catch(() => {}).finally(() => { pending = false; });
    };
    const timer = setInterval(update, 10000);
    window.addEventListener('focus', update);
    return () => { clearInterval(timer); window.removeEventListener('focus', update); };
  }, [refresh, online, remoteProject, localLibrary]);
  useEffect(() => {
    if (!online) {
      setVersionFolderDialog(undefined); setAssetMenu(undefined); setDetailsDrawer(false);
      setDirectoryDrawer(false); setPackageImport(undefined); setError(''); setNotice('');
    }
  }, [online]);
  useEffect(() => desktop?.onAssetSaved(filename => setNotice(`已保存 ${filename}`)), []);
  useEffect(() => {
    if (directoryCanDock) setDirectoryDrawer(false);
  }, [directoryCanDock]);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void refresh().catch(cause => setError(describeError(cause))), 1200);
    return () => clearInterval(timer);
  }, [refresh, waiting]);
  useEffect(() => {
    if (!tagPickerOpen || pane === 'tags') return;
    function closeTagPickerOutside(event: MouseEvent) {
      if (tagRegion.current && !event.composedPath().includes(tagRegion.current)) setTagPickerAsset(undefined);
    }
    document.addEventListener('click', closeTagPickerOutside, true);
    return () => document.removeEventListener('click', closeTagPickerOutside, true);
  }, [tagPickerOpen, pane]);
  useEffect(() => {
    if (!online || !selection || (!versioned && selection.versionId === asset?.latest.id)) { setVersions([]); return; }
    const controller = new AbortController();
    void api<Version[]>(`${prefix}/assets/${selection.assetId}/versions`, { signal: controller.signal }).then(setVersions)
      .catch(cause => { if (!controller.signal.aborted) setError(describeError(cause)); });
    return () => controller.abort();
  }, [prefix, online, versioned, selection?.assetId, selection?.versionId, asset?.latest.id]);
  useEffect(() => {
    setComments([]); setPalette([]); setFeedback(''); setRegion(null); setHighlight(null); setCompare(null);
    if (!online || !selection) return;
    const controller = new AbortController();
    const url = `${prefix}/assets/${selection.assetId}/versions/${selection.versionId}`;
    void api<Comment[]>(url + '/comments', { signal: controller.signal }).then(rows => {
      setComments(rows); setRefs(items => items.map(item => item.versionId === selection.versionId ? { ...item, count: rows.length } : item));
    }).catch(cause => { if (!controller.signal.aborted) setError(describeError(cause)); });
    void api<string[]>(url + '/palette', { signal: controller.signal }).then(setPalette).catch(() => {});
    return () => controller.abort();
  }, [prefix, online, selection?.assetId, selection?.versionId]);

  function showAgent() {
    toggleAgent(false);
    if (agentCompact) { setAgentDrawer(true); setDirectoryDrawer(false); setDetailsDrawer(false); }
  }
  const showDetails = useCallback(() => {
    toggleDetail(false);
    if (detailCompact) { setDetailsDrawer(true); setDirectoryDrawer(false); setAgentDrawer(false); }
  }, [detailCompact]);
  const closeDetails = useCallback(() => { toggleDetail(true); setDetailsDrawer(false); }, []);
  function showPreviewTools() { setTab('preview'); showDetails(); }
  function collapseDirectory() {
    setDirectoryWidth(loadWidth('directory'));
    setDirectoryDrawer(false);
    setDirectoryCollapsed(true);
    requestAnimationFrame(() => directoryToggle.current?.focus({ preventScroll: true }));
  }
  function expandDirectory() {
    setDirectoryCollapsed(false);
    if (!directoryCanDock) {
      setDirectoryDrawer(true); setAgentDrawer(false); setDetailsDrawer(false);
    }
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
  const open = useCallback((ref: Reference, preview = true, details: typeof tab = 'info', revealDetails = true) => {
    if (view === 'reviews') { setPreviewFromReview(true); setReviewFocus(ref.versionId); }
    if (preview) {
      if (assetScroll.current) previousScroll.current = assetScroll.current.scrollTop;
      setAssetLocation(undefined);
      setDirectoryDrawer(false);
      setAssetMenu(undefined);
    }
    if (ref.assetId !== selection?.assetId) setTagPickerAsset(undefined);
    const kind = mediaKind(gallery.assets.find(item => item.id === ref.assetId)?.latest.mime ?? '');
    setView('assets'); setLarge(preview); select(ref);
    const nextTab = details === 'versions' && !versioned ? 'info' : details;
    setTab(preview && nextTab === 'info' && (kind === 'model' || kind === 'markdown') ? 'preview' : nextTab);
    if (!revealDetails) return;
    if (!detailCompact || !preview || details !== 'info') showDetails();
    else setDetailsDrawer(false);
  }, [view, versioned, selection?.assetId, gallery.assets, detailCompact, select, showDetails]);
  const pick = useCallback((item: Asset, preview = false) => {
    if (!preview && item.id === selection?.assetId) { select(undefined); return; }
    open({ assetId: item.id, versionId: item.latest.id }, preview, 'info', false);
  }, [selection?.assetId, open, select]);
  function closePreview() {
    setLarge(false); setCompare(null); setHighlight(null); setDirectoryDrawer(false);
    if (previewFromReview) { setView('reviews'); setPreviewFromReview(false); }
  }
  useLayoutEffect(() => {
    if (isLibrary && assetScroll.current) assetScroll.current.scrollTop = previousScroll.current;
  }, [isLibrary]);
  async function attachReferences(incoming: Reference[], limits: ComposerReferenceLimits = { total: maxAgentReferences, images: trial ? 1 : maxAgentReferences }) {
    if (!editable) return;
    const byAsset = new Map(gallery.assets.map(item => [item.id, item]));
    const unique = new Map(incoming.map(ref => [ref.versionId, ref]));
    const results = await Promise.allSettled([...unique.values()].map(async ref => {
      const item = byAsset.get(ref.assetId);
      if (!item) throw new Error('素材已不在当前项目中。');
      let version = item.latest;
      let count = item.commentCount;
      if (version.id !== ref.versionId) {
        const source = `${prefix}/assets/${ref.assetId}/versions`;
        const [rows, notes] = await Promise.all([api<Version[]>(source), api<Comment[]>(`${source}/${ref.versionId}/comments`)]);
        const pinned = rows.find(entry => entry.id === ref.versionId);
        if (!pinned) throw new Error('引用的素材内容已不可用。');
        version = pinned;
        count = notes.length;
      }
      if (limits.imagesOnly && !imageMimes.includes(version.mime)) throw new Error('参考图编辑需要 PNG、JPEG 或 WebP 图片。');
      return { ...ref, name: item.name, version, count };
    }));
    const loaded = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
    const failed = results.find(result => result.status === 'rejected');
    if (failed) setError(`有素材未能引用。${describeError(failed.reason)}`);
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
    if (planned.skipped) setNotice(`当前轮的文件或图片引用额度已满，有 ${planned.skipped} 个素材未添加。`);
    showAgent(); setHistory(false);
    setRefs(current => current === refs ? planned.items : combine(current).items);
  }
  function attachRef(ref: Reference) { return attachReferences([ref]); }
  function attachMarkdown(excerpt?: MarkdownExcerpt) {
    if (!excerpt) { setMarkdownQuote(undefined); return; }
    if (!selection || !version || !editable) return;
    setMarkdownQuote({ ...selection, ...excerpt, filename: version.filename, ordinal: version.ordinal });
    showAgent(); setHistory(false);
  }
  const selectedKind = version && mediaKind(version.mime);
  const isImage = selectedKind === 'image';
  const selected = asset && version && selection ? { ...selection, name: asset.name, version, count: comments.length } : null;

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
      if (normalized(picked.directory) !== normalized(location.directory)) throw new Error('请选择工程保存的目录：' + location.directory);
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

  async function openInPhotoshop(filePath: string) {
    const open = desktop?.openInPhotoshop;
    if (!open || busy) return;
    await perform(async () => {
      const result = await open(filePath);
      if (!result) return;
      if ('error' in result) setError(result.error);
      else setNotice(`已保存 ${result.filename} 并发送到 Photoshop。`);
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
      else if (result.status === 'opened' && result.filename) setNotice('已保存并定位 ' + result.filename);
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
      <button className="tag-chip" title="查找同标签素材" onClick={() => quickTag(tag.id)}>{tag.name}</button>
      {editable && <button className="tag-remove" aria-label={`移除标签 ${tag.name}`} title={`移除标签 ${tag.name}`}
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

  async function importAssets(files: File[], updated?: Reference) {
    if (!files.length || !editable || busy) return;
    const selectedFolder = asset?.folder ?? folder ?? '';
    await perform(async () => {
      let last: Reference | undefined;
      const failures: string[] = [];
      const list = updated ? files.slice(0, 1) : files;
      let imported = 0, duplicates = 0;
      for (const [position, file] of list.entries()) {
        if (updated && !versioned && asset && formatForFilename(file.name)?.[1] !== asset.latest.mime) {
          throw new Error('请选择与原文件格式相同的文件。');
        }
        if (list.length >= 20 && position % 20 === 0) setNotice(`正在导入 ${position + 1} / ${list.length} 项素材…`);
        const relative = updated ? '' : file.webkitRelativePath.split('/').slice(0, -1).join('/');
        const targetFolder = [updated ? selectedFolder : (folder ?? ''), relative].filter(Boolean).join('/');
        const params = new URLSearchParams({ filename: localLibrary && updated && asset ? asset.latest.filename : file.name, folder: targetFolder, operationId: operationId() });
        if (relative || localLibrary) params.set('preservePath', '1');
        if (updated) params.set('baseVersionId', updated.versionId);
        try {
          const result = await saveFile(() => api<Reference & { deduplicated: boolean }>(`${updated ? `${prefix}/assets/${updated.assetId}/versions` : `${prefix}/assets`}?${params}`,
            { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream' } }));
          if (result.deduplicated) duplicates++; else imported++;
          const format = formatForFilename(file.name);
          if (!result.deduplicated && format?.[0] === 'model') {
            const fileUrl = `/api${prefix}/assets/${result.assetId}/versions/${result.versionId}/file`;
            modelPictureQueue.current = modelPictureQueue.current.then(async () => {
              const { renderModelPictures } = await import('./model-scene.ts');
              const views = await renderModelPictures({ mime: format[1], fileUrl });
              await saveModelPictures(fileUrl, views);
            }).catch(() => {});
          }
          last = result;
        } catch (cause) { failures.push(`${file.name} · ${describeError(cause)}`); }
      }
      await refresh();
      if (last) open(last, Boolean(updated));
      setNotice([imported ? `已保存 ${imported} 项${versioned ? '草稿' : '素材'}` : '', duplicates ? `复用 ${duplicates} 项已有素材` : ''].filter(Boolean).join(' · '));
      if (failures.length) setError(failures.join('\n'));
    });
  }

  async function saveModelPictures(fileUrl: string, views: string[]) {
    await api(fileUrl.slice(4).replace(/\/file$/, '/model-previews'), json('POST', { views }));
    await refresh();
  }

  async function saveEditedVersion(content: Blob, filename: string) {
    if (!asset || !version || !editable || version.id !== asset.latest.id) throw new Error('文件已更新，请重新打开后保存。');
    const params = new URLSearchParams({ filename, folder: asset.folder, operationId: operationId(), baseVersionId: version.id });
    const ref = await saveFile(() => api<Reference>(`${prefix}/assets/${asset.id}/versions?${params}`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: content,
    }));
    await refresh();
    setCompare(null);
    open(ref, true, 'versions', false);
  }

  async function saveTrimmedVersion(start: number, end: number, trimId: string) {
    if (!versionPath || !canTrim) return;
    const ref = await saveFile(() => api<Reference>(versionPath + '/trim', json('POST', { operationId: trimId, start, end })));
    await refresh();
    open(ref, true, 'versions', false);
  }

  async function inspectPackage(file: File, target = folder ?? 'imports') {
    if (!editable || busy) return;
    await perform(async () => {
      const params = new URLSearchParams({ folder: target });
      const plan = await api<PackagePlan>(prefix + '/import-package/check?' + params, {
        method: 'POST', body: file, headers: { 'Content-Type': 'application/zip' },
      });
      setPackageImport({ file, plan, operation: operationId() });
    });
  }

  async function confirmPackage() {
    if (!packageImport || busy || !editable) return;
    const { file, plan, operation } = packageImport;
    await perform(async () => {
      const params = new URLSearchParams({ folder: plan.folder, confirmation: plan.confirmation, operationId: operation });
      const submit = () => api<ImportedPackage>(prefix + '/import-package?' + params, {
        method: 'POST', body: file, headers: { 'Content-Type': 'application/zip' },
      });
      const receipt = localLibrary ? await localLibrary.save(submit, result => result.drafts) : await submit();
      await refresh();
      setPackageImport(undefined);
      changeFolder(plan.folder);
      open(receipt.drafts[0], false, 'versions');
      setNotice('已导入 ' + receipt.drafts.length + (versioned ? ' 项草稿' : ' 项素材'));
    });
  }

  const changeFolder = useCallback((next: string | null, keepDirectory = false) => {
    setScope('all'); setFolder(next); setLarge(false); select(undefined);
    setAssetLocation(undefined);
    if (!keepDirectory) {
      setDirectoryDrawer(false);
      if (directoryCrowded && directoryDrawer) closeDetails();
    }
    previousScroll.current = 0;
    assetScroll.current?.scrollTo(0, 0);
  }, [directoryCrowded, directoryDrawer, closeDetails, select]);
  function changeScope(next: AssetScope) { changeFolder(null); setScope(next); }
  function openFavoriteFolder(path: string) {
    changeFolder(path, true);
    revealDirectory(path);
  }
  function locateAsset(asset: Asset) {
    changeFolder(asset.folder);
    setIncludeSubfolders(false);
    setQuery(''); setSearchImage(undefined); setFilters(blankFilters);
    if (directoryCanDock) expandDirectory();
    setDirectoryReveal({ folder: asset.folder });
    setTab('info');
    select({ assetId: asset.id, versionId: asset.latest.id });
    setAssetLocation({ id: asset.id });
  }
  function newDialog(next: typeof pane) { setFormText(''); setFormAux(''); setPane(next); }
  function navigate(next: typeof view) {
    if (isLibrary && assetScroll.current) previousScroll.current = assetScroll.current.scrollTop;
    setView(next); setLarge(false); setPreviewFromReview(false); setDirectoryDrawer(false); setDetailsDrawer(false);
    setAssetMenu(undefined);
    setAssetLocation(undefined);
  }
  function showReview(versionId: string) { setReviewFocus(versionId); navigate('reviews'); }
  function showDelivery(id?: string) {
    setDeliveryFocus(id); navigate('delivery');
    void refresh().catch(cause => setError(describeError(cause)));
  }
  async function saveDialog() {
    if (!editable) return;
    await perform(async () => {
      if (pane === 'tags') await api(prefix + '/tags', json('POST', { name: formText, group: formAux || '用途' }));
      if (pane === 'member') await api(prefix + '/members', json('POST', { login: formText }));
      if (pane === 'review' && versionPath) {
        await beforeFileAction?.();
        await api(versionPath + '/review', json('POST', { action: 'pending', note: formText, reviewer: formAux }));
      }
      setPane(null); await refresh();
      if (pane === 'review' && version) showReview(version.id);
    });
  }
  function openReview() {
    if (!editable) return;
    void api<typeof members>(prefix + '/members').then(rows => { setMembers(rows.filter(member => member.role === 'reviewer')); newDialog('review'); })
      .catch(cause => setError(describeError(cause)));
  }
  async function inviteReviewer() {
    if (!trial || !editable || busy) return;
    newDialog('projects');
    await perform(async () => {
      const result = await api<{ invite: string }>('/trial/review-invite', json('POST', {}));
      setReviewInvite(location.origin + '/#review=' + result.invite);
    });
  }
  function locate(id: string) { setTab('comments'); showDetails(); setHighlight(id); setTimeout(() => reviewRow.current?.scrollIntoView({ block: 'nearest' }), 0); }
  async function saveComment() {
    if (!versionPath || !feedback.trim() || readOnly) return;
    const url = versionPath;
    await perform(async () => {
      const note = await api<Comment>(url + '/comments', json('POST', { text: feedback, region }));
      setComments(rows => [...rows, note]);
      setLoaded(previous => previous && { ...previous, gallery: { ...previous.gallery,
        assets: previous.gallery.assets.map(item => item.latest.id === version?.id
          ? { ...item, commentCount: item.commentCount + 1 } : item) } });
      setRefs(items => items.map(ref => ref.versionId === version?.id ? { ...ref, count: ref.count + 1 } : ref));
      setFeedback(''); setRegion(null);
    });
  }

  useEffect(() => {
    function shortcuts(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault(); searchInput.current?.focus();
      }
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector(':popover-open, dialog[open]')) return;
      if (packageImport && !busy) setPackageImport(undefined);
      else if (pane) setPane(null);
      else if (agentCompact && agentDrawer) setAgentDrawer(false);
      else if (directoryDrawer && !directoryDocked) setDirectoryDrawer(false);
      else if (detailCompact && detailsDrawer) setDetailsDrawer(false);
      else if (large) closePreview();
    }
    window.addEventListener('keydown', shortcuts);
    return () => window.removeEventListener('keydown', shortcuts);
  });

  const favorite = useCallback((id: string) => {
    const next = favorites.includes(id) ? favorites.filter(item => item !== id) : [...favorites, id];
    setFavorites(next);
    localStorage.setItem('gamesparker-favorites:' + project.id, JSON.stringify(next));
  }, [favorites, project.id]);
  function favoriteFolder(path: string) {
    if (!path) return;
    setFavoriteFolders(current => current.includes(path) ? current.filter(item => item !== path) : [...current, path]);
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

  function assetMenuItems(target: AssetMenuTarget): AssetMenuItem[] {
    const explorer: AssetMenuItem = {
      label: '在资源管理器中打开', icon: 'folder', disabled: busy || !desktop?.openInExplorer,
      title: !desktop?.openInExplorer ? (desktop ? '请更新 Windows 客户端' : '请使用 Windows 客户端') : undefined,
      run: () => {
        if ('asset' in target) void openInExplorer(target.asset.folder, target.asset.latest);
        else void openInExplorer(target.folder);
      },
    };
    if ('asset' in target) {
      const { asset } = target;
      const image = mediaKind(asset.latest.mime) === 'image';
      return [
        { label: '在项目目录中定位', icon: 'folderLocate', run: () => locateAsset(asset) },
        ...(!remoteProject ? [explorer] : []),
        { label: image ? '下载原图' : '下载原文件', icon: 'download', href: asset.latest.fileUrl + '?download=1' },
        { label: favorites.includes(asset.id) ? '取消收藏' : '收藏', icon: 'bookmark', run: () => favorite(asset.id) },
      ];
    }
    const items: AssetMenuItem[] = [];
    if (!target.background) items.push({ label: '打开文件夹', icon: 'folder', run: () => changeFolder(target.folder) });
    else if (editable) items.push({ label: '导入素材', icon: 'import', disabled: busy, run: () => uploadInput.current?.click() });
    if (target.disclosure) items.push({
      label: target.disclosure.expanded ? '折叠子文件夹' : '展开子文件夹',
      icon: 'down', run: target.disclosure.toggle,
    });
    if (target.addFolder) items.push({ label: '新建子文件夹', icon: 'plus', run: target.addFolder });
    if (target.folder && !target.background) items.push({
      label: favoriteFolders.includes(target.folder) ? '取消收藏文件夹' : '收藏文件夹', icon: 'star',
      run: () => favoriteFolder(target.folder),
    });
    return remoteProject ? items : [...items, explorer];
  }
  function quickTag(id: string) {
    setLarge(false);
    setFilters(current => ({ ...current, tags: current.tags.includes(id) ? current.tags.filter(tag => tag !== id) : [...current.tags, id] }));
  }

  const canRequestReview = editable && version && version.id === asset?.latest.id && !version.reviewState && (!versioned || version.state === 'draft');
  const canConfirm = versioned && editable && version?.id === asset?.latest.id && version?.state === 'draft'
    && version.reviewState !== 'pending' && version.reviewState !== 'changes';
  const recent = useMemo(() => gallery.assets.toSorted((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, 8), [gallery.assets]);
  const favoriteAssets = useMemo(() => gallery.assets.filter(item => favorites.includes(item.id)), [gallery.assets, favorites]);
  const availableFavoriteFolders = useMemo(() => {
    const directories = new Set(gallery.folders);
    return favoriteFolders.filter(path => directories.has(path));
  }, [favoriteFolders, gallery.folders]);
  const baseAssets = scope === 'recent' ? recent : scope === 'favorites' ? favoriteAssets : gallery.assets;
  const queryText = query.trim();
  const hasSearchInput = Boolean(queryText || searchImage);
  const semanticActive = semantic && hasSearchInput;
  const searching = semantic || hasSearchInput;
  const filesOnly = searching || includeSubfolders;
  const searchTerm = semantic ? '' : queryText.toLowerCase();
  const searchKind: SemanticKind = filters.type === 'alpha' || filters.type === 'opaque' ? 'image' : (filters.type || 'all') as SemanticKind;
  const filtering = hasAssetFilters(filters);
  const scopeAssets = useMemo(() => baseAssets.filter(item => {
    const inFolder = folder === null || item.folder === folder || (filesOnly && (!folder || item.folder.startsWith(folder + '/')));
    return inFolder && matchesAsset(item, filters, searchTerm);
  }), [baseAssets, filesOnly, filters, folder, searchTerm]);
  const searchAssetIds = semanticActive && (filtering || scope !== 'all')
    ? scopeAssets.map(item => item.id).join(',') : undefined;
  const searchAssetRevision = semanticActive ? scopeAssets.map(item => `${item.latest.id}:${item.updatedAt}:${Boolean(item.latest.thumbnailUrl)}`).join(',') : undefined;
  const semanticSearch = useSemanticSearch({ path: prefix, enabled: online && semantic, text: query, image: searchImage, kind: searchKind, folder,
    assetIds: searchAssetIds, assetRevision: searchAssetRevision, capabilitiesRevision, retry: searchRetry });
  const searchHits = semanticSearch.result?.hits;
  const searchRanks = useMemo(() => new Map(searchHits
    ?.filter(hit => semanticAccuracy === 0 || hit.score >= semanticAccuracy / 100)
    .map((hit, rank) => [hit.versionId, rank])), [searchHits, semanticAccuracy]);
  const candidates = useMemo(() => semanticSearch.active ? scopeAssets.filter(item => searchRanks.has(item.latest.id))
    .sort((left, right) => searchRanks.get(left.latest.id)! - searchRanks.get(right.latest.id)!) : scopeAssets, [semanticSearch.active, scopeAssets, searchRanks]);
  const { rows: visible, pending: palettePending, failures: paletteFailures } = useColorFilter(candidates, filters.color, filters.colorAccuracy, trial ? 1 : 4);
  const childFolders = useMemo(() => folder === null || filesOnly || filtering ? [] : gallery.folders
    .filter(item => item && item.split('/').slice(0, -1).join('/') === folder), [folder, filesOnly, filtering, gallery.folders]);
  const tourSample = tour > 0 ? gallery.assets.find(item => item.latest.filename === exampleAssetFilename)
    ?? gallery.assets.find(item => item.latest.filename === 'regular_07.png') : undefined;
  const otherDrawerVisible = (agentCompact && agentDrawer) || (directoryVisible && !directoryDocked);
  const showBackdrop = otherDrawerVisible || (detailCompact && detailsVisible);
  const shellClasses = ['workspace', trial && 'trial-workspace',
    agentDocked && 'agent-docked', agentVisible && 'agent-visible', detailsDocked && 'details-docked',
    detailsVisible && 'details-visible', isLibrary && 'library-open',
    directoryDocked && 'directory-docked', directoryVisible && 'directory-visible'].filter(Boolean).join(' ');
  const notices = <>
    {error && !packageImport && <p className="main-alert error" role="alert">{error} <button aria-label="关闭提示" onClick={() => setError('')}>×</button></p>}
    {notice && <p className="main-alert" role="status">{notice} <button aria-label="关闭提示" onClick={() => setNotice('')}>×</button></p>}
    {tour > 0 && editable && <div className="tour" role="region" aria-label="示例工程引导">
      <strong>{['预览一张素材', '交给 Agent', '检查 Godot 交付'][tour - 1]}</strong>
      <span>{[tourSample ? `打开${tourSample.name}，查看源文件。` : '加载示例素材。', '将图标固定到会话，试做透明道具。', '选择素材生成 ZIP，并检查 Godot 导入。'][tour - 1]}</span>
      <button disabled={tour <= 2 && !tourSample} onClick={() => {
        if (tour === 1 && tourSample) pick(tourSample, true);
        if (tour === 2 && tourSample) { void attachRef({ assetId: tourSample.id, versionId: tourSample.latest.id }); suggest({ id: operationId(), text: spritePrompt }); }
        if (tour === 3) { navigate('delivery'); localStorage.setItem(`gamesparker-tour:${project.id}`, 'done'); setTour(0); }
        else setTour(tour + 1);
      }}>{['打开素材', '引用示例', '打开交付'][tour - 1]}</button>
      <button aria-label="结束引导" onClick={() => { localStorage.setItem(`gamesparker-tour:${project.id}`, 'done'); setTour(0); }}>×</button>
    </div>}
  </>;

  const matchingProjects = visibleProjects(projects, projectPreferences, hosts);
  const currentOutsideFilter = !matchingProjects.some(item => item.id === project.id);
  const railProjects = currentOutsideFilter ? [project, ...matchingProjects] : matchingProjects;
  const picker = {
    projects, currentId: project.id, hosts, hostChecks, preferences: projectPreferences,
    onPreferences: onProjectPreferences, choose, configureProject,
  };
  const createOnFilteredHost = () => create(projectHostForCreation(hosts, projectPreferences));

  return <div className={shellClasses} style={{
    '--agent-panel': agentSize + 'px', '--directory-width': (directoryCanDock ? directorySize : 236) + 'px', '--detail-panel': detailSize + 'px',
    '--directory-rail-width': directoryRailWidth + 'px',
  } as CSSProperties}>
    <aside className="utility-rail" aria-label="快捷栏">
      <button className="logo-button" aria-controls="agent-panel" aria-expanded={agentVisible}
        aria-label={agentVisible ? '收起 Agent' : '展开 Agent'} title={agentVisible ? '收起 Agent' : '展开 Agent'} onClick={() => {
          if (agentVisible) { if (agentCompact) setAgentDrawer(false); else toggleAgent(true); }
          else showAgent();
        }}>
        <Brand />
        <Icon name={agentVisible ? 'sidebarClose' : 'sidebarOpen'} />
      </button>
      <ProjectPickerPopover {...picker} create={canCreate ? create : undefined} manageHosts={manageHosts} />
      <nav className="project-rail" aria-label="项目">
        {railProjects.map(item => {
          const current = item.id === project.id;
          const latest = current ? gallery.assets[0]?.latest.id : undefined;
          const preview = `/api/projects/${item.id}/preview${latest ? '?v=' + latest : ''}`;
          const outsideFilter = current && currentOutsideFilter;
          return <button key={item.id} className="project-tile" {...projectMenuTrigger(item)} aria-label={item.name}
            title={outsideFilter ? item.name + ' · 当前项目（筛选之外）' : item.name} data-outside-filter={outsideFilter || undefined}
            aria-current={current ? 'page' : undefined} onClick={() => choose(item.id)}>
            <span aria-hidden="true">{Array.from(item.name.trim())[0] ?? '·'}</span>
            {(!current || latest) && <img key={preview} src={preview} alt="" decoding="async" loading="lazy" draggable={false}
              onError={event => { event.currentTarget.hidden = true; }} />}
          </button>;
        })}
      </nav>
      {projectMenu}
      {canCreate && <button className="plain-icon rail-create-project" title="新建工程" aria-label="新建工程" onClick={createOnFilteredHost}><Icon name="plus" /></button>}
      <div className="rail-footer">
        <ToolPopover label="" title="切换颜色主题" placement="above" icon={themeOptions.find(([value]) => value === themePreference)?.[1]}>
          {close => <div className="theme-options" role="group" aria-label="颜色主题">
            {themeOptions.map(([value, icon, label]) => <button key={value} type="button" aria-pressed={themePreference === value}
              onClick={() => { onTheme(value); close(); }}>
              <Icon name={icon} /><span>{label}</span>{themePreference === value && <Icon name="check" className="theme-check" />}
            </button>)}
          </div>}
        </ToolPopover>
        {settings && <button className="plain-icon" aria-label="当前主机的模型设置" title="当前主机的模型设置" aria-haspopup="dialog" onClick={settings}><Icon name="settings" /></button>}
        {manageHosts && <button className="plain-icon" aria-label="主机管理" title="主机管理" aria-haspopup="dialog" onClick={manageHosts}><Icon name="hosts" /></button>}
        <button className="account-avatar" aria-label="项目与成员" title="项目与成员" onClick={() => newDialog('projects')}>{project.role === 'reviewer' ? '评' : trial ? '访' : '管'}</button>
      </div>
    </aside>
    <header className="topbar" aria-label="项目工具栏">
      <nav className="workspace-tabs" aria-label="工作区页面">
        <div className="tabstrip">{viewTabs.map(([key, icon, label]) => {
          const active = (previewFromReview ? 'reviews' : view) === key;
          return <button key={key} aria-label={label} aria-current={active ? 'page' : undefined} data-active={active}
            onClick={() => key === 'delivery' ? showDelivery() : navigate(key)}><Icon name={icon} /><span>{label}</span></button>;
        })}</div>
        {online && <SearchControls inputRef={searchInput} value={query} semantic={semantic} image={searchImage} accuracy={semanticAccuracy}
          onAccuracy={accuracy => {
            setSemanticAccuracy(accuracy);
            localStorage.setItem(semanticAccuracyKey, String(accuracy));
          }}
          onToggle={() => {
            setSemantic(!semantic);
            if (semantic) setSearchImage(undefined);
            else { if (!isLibrary) navigate('assets'); searchInput.current?.focus(); }
          }} onImage={image => {
            setSearchImage(image);
            if (image) setFilters(current => current.type === 'audio' || current.type === 'markdown' ? { ...current, type: '' } : current);
            if (image && !isLibrary) navigate('assets');
          }} onValue={value => {
            setQuery(value);
            if (!isLibrary) navigate('assets');
          }} />}
      </nav>
    </header>
    <AgentPanel project={project} defaultRunner={runner} capabilitiesRevision={capabilitiesRevision + connection.revision} references={refs} markdownQuote={markdownQuote}
      selected={selected} onReference={attachRef}
      hidden={!agentVisible} history={history} setHistory={setHistory} readOnly={readOnly} trial={Boolean(trial)} showCodexQuota={Boolean(settings)}
      resizer={agentDocked && <PanelResize side="agent" size={agentSize} min={280} max={maxAgent}
        commit={width => { setAgentWidth(width); storeWidth('agent', width); }} />}
      onRemove={id => setRefs(items => items.filter(item => item.versionId !== id))}
      onRemoveMarkdownQuote={quote => setMarkdownQuote(current => current === quote ? undefined : current)} onInspect={ref => open(ref, true, 'comments')}
      saveFile={saveFile} onSaved={ref => { void refresh().then(() => open(ref, true, 'versions')).catch(cause => setError(describeError(cause))); }} folder={folder ?? ''} suggestion={suggestion}
      onWorkspaceAction={action => {
        if (action.type === 'openAsset') open(action.reference, true, action.tab);
        else void refresh().catch(cause => setError(describeError(cause)));
      }}
      onDropReferences={(incoming, limits) => void attachReferences(incoming, limits)} />
    <section className="studio-workspace" aria-label="项目工作区">
    {online ? <>
    <aside className="directory" aria-label="资产库目录" hidden={!isLibrary} inert={agentCompact && agentDrawer}>
      <header className="directory-heading">
        <button ref={directoryToggle} type="button" className="plain directory-toggle" aria-label={directoryVisible ? '收起目录' : '展开目录'}
          title={directoryVisible ? '收起目录' : '展开目录'} aria-controls="asset-directory" aria-expanded={directoryVisible}
          onClick={directoryVisible ? collapseDirectory : expandDirectory}>
          <Icon name={directoryVisible ? 'sidebarClose' : 'sidebarOpen'} />
        </button>
        {directoryVisible && <strong className="truncate" title={project.name}>{project.name}</strong>}
        {directoryVisible && project.location && editable && <button type="button" className="plain-icon project-directory-button"
          aria-label="项目目录" title="项目目录" onClick={() => setVersionFolderDialog({ folder: null })}><Icon name="folderLocate" /></button>}
      </header>
      <AssetDirectory gallery={gallery} favorites={favoriteAssets.length} favoriteFolders={availableFavoriteFolders} recent={recent.length}
        scope={scope} folder={folder} reveal={directoryReveal} enabled={editable} busy={busy} compact={!directoryVisible}
        onScope={changeScope} onFolder={changeFolder} onContext={showAssetMenu}
        onOpenFavoriteFolder={openFavoriteFolder} onToggleFavoriteFolder={favoriteFolder} onShowFavoriteFolders={expandDirectory}
        onImport={() => uploadInput.current?.click()} onImportFolder={() => folderInput.current?.click()} onImportPackage={() => packageInput.current?.click()}
        onVersionFolders={!project.location && desktop?.versionFolders && editable ? () => setVersionFolderDialog({ folder }) : undefined}
        onFolderAdd={async path => { if (localLibrary) await localLibrary.createFolder(path);
          else await api(prefix + '/folders', json('POST', { folder: path })); await refresh(); }} />
      {directoryDocked && <PanelResize side="directory" size={directorySize} min={180} max={maxDirectory}
        commit={width => { setDirectoryWidth(width); storeWidth('directory', width); }} collapse={collapseDirectory} />}
    </aside>
    <main className="workspace-main" aria-label={viewTabs.find(([key]) => key === view)?.[2]} onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
      onDrop={event => { if (event.dataTransfer.files.length) { event.preventDefault(); void importAssets(Array.from(event.dataTransfer.files)); } }}>
      {!isLibrary && notices}
      <div className="workspace-scene" key={view === 'assets' ? (large ? 'preview' : 'library') : view}>
      {!ready ? <div className="host-empty" role="status">{libraryError ? <>
        <strong>无法读取资产库</strong><span>{libraryError}</span><button onClick={() => void refresh().catch(() => {})}>重试</button>
      </> : <span>正在读取工程目录…</span>}</div> : view === 'reviews' ? <Reviews project={project} focusId={reviewFocus} detailTarget={reviewDetail} onShowDetails={showDetails} readOnly={readOnly} beforeFileAction={beforeFileAction}
        onInspect={ref => open(ref, true, 'comments')} onDelivery={showDelivery} onRequestReview={canRequestReview ? openReview : undefined} />
        : view === 'delivery' ? <Deliveries project={project} assets={gallery.assets} focusId={deliveryFocus} readOnly={readOnly} beforeFileAction={beforeFileAction}
          onInspect={ref => open(ref, false, 'versions')} onImport={editable ? () => packageInput.current?.click() : undefined} /> : large ? asset && version ? <>
        <header className="gallery-heading">
          <button className="outline-control" onClick={closePreview}><Icon name="arrow" className="back-arrow" />{previewFromReview ? '返回评审' : '返回资产库'}</button>
          <div className="preview-identity"><strong className="truncate" title={asset.name}>{asset.name}</strong>
            {versioned && <span className="badge version-label">{compare ? '版本对比' : <>查看版本 <b>{versionLabel(version)}</b></>}</span>}
            {(remoteProject || !versioned) && version.id !== asset.latest.id && <button className="plain" onClick={() => open({assetId: asset.id, versionId: asset.latest.id}, true, tab, false)}>{versioned ? '查看最新版本 ' + versionLabel(asset.latest) : '查看当前文件'}</button>}</div>
        </header>
        {isImage ? <Preview asset={asset} version={version} versions={versions} comments={comments} highlighted={highlight} highlight={setHighlight} locate={locate}
          region={readOnly ? null : region} readOnly={readOnly} busy={busy} comparing={versioned ? compare : null} onExitCompare={id => {
            setCompare(null);
            if (id !== version.id) open({ assetId: asset.id, versionId: id }, true, tab);
          }}
          onRestoreVersion={versioned && editable ? restoreVersion : undefined} onRegion={next => { setRegion(next); setTab('comments'); showDetails(); }} />
          : <MediaPreview key={version.id} version={version} versioned={versioned} theme={theme} comparing={versioned ? compare : null} versions={versions} onCompare={setCompare} onExit={() => setCompare(null)}
            inspector={previewInspector} toolsVisible={previewToolsVisible} showTools={showPreviewTools}
            markdownDrafts={markdownDrafts.current}
            saveMarkdown={editable && version.id === asset.latest.id ? source => saveEditedVersion(new Blob([source]), version.filename) : undefined}
            onMarkdownSelection={editable ? attachMarkdown : undefined}
            saveTrim={canTrim ? saveTrimmedVersion : undefined}
            saveModel={editable && version.id === asset.latest.id && (versioned || version.mime === 'model/gltf-binary') ? saveEditedVersion : undefined}
            onModelPictures={editable ? (item, views) => { void saveModelPictures(item.fileUrl, views).catch(() => {}); } : undefined} />}
      </> : asset ? <p className="empty-note" role="status">正在加载素材…</p>
        : <div className="host-empty" role="status"><strong>工程目录中已找不到此素材</strong><button onClick={closePreview}>{previewFromReview ? '返回评审' : '返回资产库'}</button></div>
      : <AssetBrowser versioned={versioned} scope={scope} folder={folder} folders={childFolders} selection={selectedReferences} location={assetLocation}
        includeSubfolders={includeSubfolders} onIncludeSubfolders={searching ? undefined : next => {
          setIncludeSubfolders(next);
          previousScroll.current = 0;
          assetScroll.current?.scrollTo(0, 0);
        }}
        directoryVisible={directoryVisible} onOpenDirectory={() => revealDirectory()}
        assets={visible} pending={palettePending} semanticActive={semanticSearch.active} semanticPending={semanticSearch.pending}
        searchRevealKey={semanticSearch.revealKey}
        failures={paletteFailures} tags={gallery.tags} onTagAdd={editable ? () => newDialog('tags') : undefined} query={semantic ? '' : query}
        searchCriteria={semanticSearch.active ? <SemanticSearchCriteria text={query} image={searchImage}
          onClearText={() => setQuery('')} onClearImage={() => setSearchImage(undefined)} /> : undefined}
        searchFeedback={semanticSearch.active && <SemanticSearchFeedback search={semanticSearch} count={visible.length} matchingColor={palettePending}
          belowAccuracy={Boolean(searchHits?.length && !searchRanks.size)} onRetry={() => setSearchRetry(value => value + 1)} onSettings={settings} />}
        clearSearch={() => { setQuery(''); setSearchImage(undefined); }}
        filters={filters} onFilters={setFilters} favorites={favorites} onFavorite={favorite} onOpenFolder={changeFolder} onContext={showAssetMenu}
        onPick={pick} onSelect={selectAssets} onClearSelection={select} layout={layout} onLayout={setLayout} thumb={thumb} onThumb={setThumb}
        scrollRef={assetScroll} notices={notices} />}
      </div>
    </main>
    {view !== 'delivery' && <button type="button" className="plain-icon details-toggle" aria-label="切换详情面板"
      title={detailsVisible ? '收起详情面板' : '展开详情面板'} aria-controls="workspace-inspector"
      aria-expanded={detailsVisible} inert={otherDrawerVisible} onClick={detailsVisible ? closeDetails : showDetails}>
      <Icon name="sidebarOpen" className="details-open-icon" /><Icon name="sidebarClose" className="details-close-icon" />
    </button>}
    <aside className="inspector" aria-label={view === 'reviews' ? '评审详情' : '资源详情'} hidden={view === 'delivery'}>
      <div className="inspector-body">
      <header className="inspector-heading">
        <div className="inspector-heading-content" inert={!detailsVisible}>
        <strong>{view === 'reviews' ? '评审详情' : '资源详情'}</strong>
        {view === 'assets' && asset && version && <ToolPopover label="" title="资源操作" icon="dots">{close => <>
          <a href={version.fileUrl + '?download=1'}><Icon name={isImage ? 'image' : 'document'} />{isImage ? '下载原图' : '下载原文件'}</a>
          {!remoteProject && desktop?.openInExplorer && <button disabled={busy} onClick={() => { close(); void openInExplorer(asset.folder, version); }}>
            <Icon name="folder" />在资源管理器中打开
          </button>}
          {imageMimes.includes(version.mime) && desktop?.openInPhotoshop && <button disabled={busy} onClick={() => { close(); void openInPhotoshop(version.fileUrl); }}>
            <Icon name="image" />用 Photoshop 打开
          </button>}
          {desktop && <button onClick={() => { close(); void chooseSaveDirectory(); }}><Icon name="folder" />选择本机保存目录</button>}
          {editable && <button onClick={() => { close(); versionInput.current?.click(); }}><Icon name="upload" />{versioned ? '导入更新草稿' : '替换文件…'}</button>}
          {canRequestReview && <button onClick={() => { close(); openReview(); }}><Icon name="team" />发起评审</button>}
        </>}</ToolPopover>}
        </div>
      </header>
      <div id="workspace-inspector" className="inspector-content" inert={!detailsVisible}>
      {view === 'reviews' ? <div className="review-detail-target" ref={setReviewDetail} />
        : selections.length > 1 ? <p className="empty-note">已选择 {selections.length} 项素材。</p>
        : !asset || !version ? <p className="empty-note">选中素材查看详情。</p> : <>
        <nav className="detail-tabs" aria-label="资源详情页签">
          {([
            ['info', '信息', 'document'], ['comments', '批注', 'chat'], ['versions', versioned && '版本', 'layers'],
            ['preview', previewTabTitle, previewKind === 'markdown' ? 'list' : previewKind === 'model' ? 'box' : 'ruler'],
          ] as const).map(([item, label, icon]) => label &&
            <button key={item} type="button" aria-pressed={detailTab === item} data-active={detailTab === item}
              onClick={() => setTab(item)}><Icon name={icon} />{label}</button>)}
        </nav>
        {previewTabTitle && <div className="inspector-format" hidden={detailTab !== 'preview'} ref={setPreviewInspector} />}
        {detailTab !== 'preview' && <div className="detail-scroll" key={detailTab}>
          {detailTab === 'info' && <>
            {!large && (selectedKind === 'video' || selectedKind === 'audio'
              ? detailsVisible && <InlineMediaPreview key={version.id} version={version} title={asset.name} open={() => selection && open(selection)} />
              : <button className="detail-preview" aria-label={isImage ? '打开大图预览' : '打开素材预览'}
                onClick={() => selection && open(selection)}><MediaThumbnail version={version} asset={asset} alt={asset.name} /></button>)}
            {palette.length > 0 && <div className="palette" aria-label="素材主色"><small>主色</small>{palette.map(color =>
              <button key={color} aria-label={'按相近颜色筛选 ' + color} title={color} style={{ backgroundColor: color }} onClick={() => {
                navigate('assets'); setFilters(current => ({ ...current, color }));
                if (detailCompact) setDetailsDrawer(false);
              }} />)}</div>}
            <header className="asset-info-heading">
              <div className="asset-info-title">
                <h3 title={asset.name}>{asset.name}</h3>
                <button className="plain-icon" aria-label={favorites.includes(asset.id) ? '取消收藏' : '收藏'}
                  title={favorites.includes(asset.id) ? '取消收藏' : '收藏'}
                  aria-pressed={favorites.includes(asset.id)} onClick={() => favorite(asset.id)}><Icon name="bookmark" /></button>
              </div>
              <div className="asset-info-meta"><small>{mimeNames[version.mime]}{versioned && ' · ' + versionLabel(version)}</small>
                {versioned && <span className="badge asset-info-state" data-state={assetState(version)}>{assetStateLabel(version)}</span>}</div>
            </header>
            <div className="asset-tags" ref={tagRegion}>
              <strong className="detail-label">标签</strong>
              {(asset.tags.length > 0 || editable) && <div className="tag-list">
                {(editable ? asset.tags.slice(0, -1) : asset.tags).map(tag => appliedTagChip(tag, asset.id))}
                {editable && <div className="tag-list-tail">
                  {lastTag && appliedTagChip(lastTag, asset.id)}
                  <button ref={tagPickerButton} className="tag-add" aria-label="添加标签" title="添加标签"
                    aria-expanded={tagPickerOpen} aria-controls="asset-tag-picker"
                    onClick={() => setTagPickerAsset(tagPickerOpen ? undefined : asset.id)}><Icon name="plus" /></button>
                </div>}
              </div>}
              {editable && <div id="asset-tag-picker" hidden={!tagPickerOpen}>
                {availableTags.length > 0 && <div className="tag-picks" role="group" aria-label="可添加标签">{availableTags.map(tag =>
                  <button key={tag.id} className="tag-chip" aria-disabled={pendingTags.has(asset.id + ':' + tag.id)} onClick={event => {
                    if (pendingTags.has(asset.id + ':' + tag.id)) return;
                    if (event.detail === 0) tagPickerButton.current?.focus();
                    void editAssetTag(tag.id, true);
                  }}>{tag.name}</button>)}</div>}
                <div className="tag-picker-actions">
                  <button className="tag-new" onClick={() => newDialog('tags')}><Icon name="plus" />新建项目标签</button>
                </div>
              </div>}
            </div>
            {asset.tagStatus && <p className="muted" role="status">{tagStatus[asset.tagStatus]}{asset.tagError ? ` · ${asset.tagError}` : ''}</p>}
            {asset.tagStatus === 'failed' && editable && <button onClick={() => void perform(async () => { await api(assetPath! + '/match-tags', json('POST', {})); await refresh(); })}>重新匹配标签</button>}
            <div className="asset-description-field">
              <label className="detail-label" htmlFor="asset-description">描述</label>
              <textarea aria-label="资源描述" id="asset-description" key={asset.id} defaultValue={asset.description} placeholder="添加资源描述…" disabled={!editable} onBlur={event => {
                const description = event.target.value;
                if (description !== asset.description) void perform(async () => { await api(assetPath!, json('PATCH', { description })); await refresh(); });
              }} />
            </div>
            <section className="detail-section" aria-label="文件信息"><strong className="detail-label">文件信息</strong>
              <dl className="file-facts">
                <div><dt>源文件</dt><dd>{version.filename}</dd></div>
                <div><dt>目录</dt><dd>{asset.folder || '根目录'}</dd></div>
                {isImage && <div><dt>尺寸</dt><dd>{version.width} × {version.height}</dd></div>}
                <div><dt>大小</dt><dd>{fileSize(version.bytes)}</dd></div>
                <div><dt>更新时间</dt><dd>{new Date(asset.updatedAt).toLocaleString('zh-CN')}</dd></div>
                <div><dt>SHA-256</dt><dd title={version.sha256}><code>{version.sha256.slice(0, 12)}</code></dd></div>
              </dl>
            </section>
            <details className="disclosure detail-section detail-source">
              <summary><Icon name="down" />来源与引用</summary>
              {version.source && <p className="muted">来自交付包{versioned && ' · 源版本 ' + version.source.versionId.slice(0, 8)}</p>}
              <div className="detail-source-actions">
                <a className="button outline-control" href={`${version.fileUrl}?download=1`}><Icon name="download" />{isImage ? '下载原图' : '下载原文件'}</a>
                {selected && editable && <button className="outline-control" onClick={() => void attachRef(selected)}><Icon name="link" />引用给 Agent</button>}
              </div>
            </details>
          </>}
          {detailTab === 'comments' && <>
            <header className="detail-list-heading"><h3>{asset.name}</h3><small>{versioned && versionLabel(version) + ' · '}{comments.length} 条批注</small></header>
            {comments.map(comment => <div key={comment.id} ref={highlight === comment.id ? reviewRow : undefined} className="comment" data-active={highlight === comment.id}
              onPointerEnter={() => comment.region && setHighlight(comment.id)} onPointerLeave={() => setHighlight(null)}>
              <header>{comment.number && <b>{comment.number}</b>}<strong>{comment.author}</strong><small>{comment.resolved ? '已解决' : '待处理'}</small></header><p className="preserve">{comment.text}</p>
              <div className="row">{comment.region && <button className="plain" onClick={() => { setLarge(true); locate(comment.id); }}>定位标记</button>}
                {!readOnly && <button className="plain" onClick={() => void perform(async () => { await api(`${versionPath}/comments/${comment.id}`, json('PATCH', { resolved: !comment.resolved })); setComments(rows => rows.map(row => row.id === comment.id ? { ...row, resolved: !row.resolved } : row)); })}>{comment.resolved ? '重新打开' : '标记已解决'}</button>}</div>
            </div>)}
            {!readOnly && <div className="comment-editor">
              <label className="field">{region ? '填写区域意见' : versioned ? '新增批注 · ' + versionLabel(version) : '新增批注'}<textarea aria-label={region ? '区域意见' : '新增批注'}
                placeholder="写下批注…" value={feedback} onChange={event => setFeedback(event.target.value)} maxLength={4000} /></label>
              <button className="primary" disabled={!feedback.trim() || busy} onClick={() => void saveComment()}>{region ? '保存标记与意见' : '发送批注'}</button>
              {region && <button onClick={() => setRegion(null)}>取消框选</button>}
            </div>}
          </>}
          {detailTab === 'versions' && <>
            <header className="detail-list-heading">
              <h3>{asset.name}</h3>
              {version.source && <small title={version.source.versionId}>来自交付包 · 源版本 {version.source.versionId.slice(0, 8)}</small>}
            </header>
            {editable && <button className="outline-control" disabled={busy} onClick={() => versionInput.current?.click()}><Icon name="upload" />导入更新草稿</button>}
            <div className="version-list">{versions.map(item => <div key={item.id} className="version-item" data-active={version.id === item.id}>
              <button onClick={() => open({ assetId: asset.id, versionId: item.id }, true, 'versions')}><MediaThumbnail version={item} /><span>{versionLabel(item)} <small>{item.id === asset.publishedId ? '库内当前版' : item.state === 'draft' ? '草稿' : '历史版'}</small></span></button>
              {item.note && <p>{item.note}</p>}{item.id !== version.id && <div className="row">{(isImage || mediaKind(version.mime) === 'model') && <button onClick={() => { setLarge(true); setCompare(item); }}>与当前选中对比</button>}
                {editable && <button disabled={busy} onClick={() => restoreVersion(item.id)}>恢复为草稿</button>}</div>}
            </div>)}</div>
          </>}
        </div>}
        <footer className="detail-actions">
          {version.reviewState ? <button onClick={() => showReview(version.id)}>查看评审</button>
            : canRequestReview && <button onClick={openReview}>送审</button>}
          {canConfirm && <button className="primary" disabled={busy} onClick={() => void perform(async () => {
            await api(versionPath! + '/publish', json('POST', {})); await refresh(); setVersions(await api<Version[]>(assetPath! + '/versions')); setNotice('已确认提交资源库。');
          })}>确认提交资源库</button>}
          {selected && editable && <button className="outline-control detail-agent-action" onClick={() => void attachRef(selected)}><Icon name="link" />引用给 Agent</button>}
          {editable && selected && imageMimes.includes(selected.version.mime) && <button className="primary creative-action" title="使用像素道具模板" onClick={() => {
            setRefs([selected]); showAgent(); setHistory(false);
            suggest({ id: operationId(), templateMode: 'edit' });
          }}><Icon name="spark" />AI 创作</button>}
        </footer>
      </>}
      </div>
      </div>
      {detailsDocked && <PanelResize side="details" size={detailSize} min={280} max={maxDetail}
        commit={width => { setDetailWidth(width); storeWidth('details', width); }} />}
    </aside>
    </> : <main className="host-empty" aria-label="资产库连接状态">
      <Icon name={connection.state === 'directory-unavailable' ? 'folder' : 'hosts'} />
      <strong>{connection.state === 'connecting' ? '正在连接主机…' : connection.state === 'directory-unavailable' ? '工程目录不可用' : 'Host 未连接'}</strong>
      <span>{[project.location?.host.kind === 'ssh' ? project.location.host.destination : '', project.name].filter(Boolean).join(' · ')}</span>
      {connection.detail && <small>{connection.detail}</small>}
      {connection.state !== 'connecting' && <div className="row">
        {connection.needsLocalBinding && project.location?.host.kind === 'local' && project.role === 'owner' &&
          <button disabled={busy} onClick={() => void reconnectLocal()}>选择本机目录</button>}
        <button onClick={connection.retry}><Icon name="refresh" />重试</button>
      </div>}
      {error && <small role="alert">{error}</small>}
    </main>}
    </section>
    {connection.state === 'reconnecting' && <div className="host-reconnecting" role="status"><i aria-hidden="true" />正在重新连接</div>}
    <button className="workspace-backdrop" aria-label="关闭浮动面板" data-visible={showBackdrop} inert={!showBackdrop}
      onClick={() => { setAgentDrawer(false); setDirectoryDrawer(false); setDetailsDrawer(false); }} />
    <footer className="statusbar">{trial ? <TrialFooter trial={trial} projectId={project.id} /> : <>
      <span title={`项目服务 ${location.origin}`}>私有工作区</span>
      {project.role === 'owner' && <span className="truncate" title={project.location?.directory}>
        {project.location?.host.kind === 'ssh' ? `SSH · ${project.location.host.destination}` : project.location ? '本机目录' : findProjectHost(hosts, 'service')?.name}
      </span>}
      <span className="edge">{ready && `${fileSize(gallery.quota.used)} / ${fileSize(gallery.quota.limit)}`}</span>
      <button onClick={help}>首次设置与帮助</button>
    </>}</footer>
    {isLibrary && assetMenu && <AssetContextMenu request={assetMenu} items={assetMenuItems(assetMenu.target)}
      onClose={() => setAssetMenu(current => current === assetMenu ? undefined : current)} />}
    {versionFolderDialog && (project.location || desktop?.versionFolders) && <VersionFoldersDialog bridge={desktop?.versionFolders} projectId={project.id}
      projectDirectories={desktop?.projectDirectories} projectLocation={project.location ?? undefined}
      folders={gallery.folders} current={versionFolderDialog.folder} startAdding={versionFolderDialog.connect}
      close={() => setVersionFolderDialog(undefined)}
      changed={() => { void refresh().catch(cause => setError(describeError(cause))); }} />}
    <input ref={uploadInput} type="file" accept={mediaAccept} hidden multiple onChange={event => { void importAssets(Array.from(event.target.files ?? [])); event.target.value = ''; }} />
    <input ref={element => { folderInput.current = element; element?.setAttribute('webkitdirectory', ''); }}
      type="file" aria-label="选择素材文件夹" hidden multiple onChange={event => { void importAssets(Array.from(event.target.files ?? [])); event.target.value = ''; }} />
    <input ref={packageInput} type="file" aria-label="选择交付 ZIP" accept=".zip,application/zip" hidden onChange={event => {
      const file = event.target.files?.[0];
      if (file) void inspectPackage(file);
      event.target.value = '';
    }} />
    <input ref={versionInput} type="file" accept={mediaAccept} hidden onChange={event => { if (asset) void importAssets(Array.from(event.target.files ?? []), { assetId: asset.id, versionId: asset.latest.id }); event.target.value = ''; }} />
    {packageImport && editable && <div className="modal-backdrop" onClick={event => { if (!busy && event.currentTarget === event.target) setPackageImport(undefined); }}>
      <section className="modal" role="dialog" aria-modal="true" aria-label="预检交付包">
        <header className="section-heading"><h3>预检交付包</h3><button aria-label="关闭" disabled={busy} onClick={() => setPackageImport(undefined)}>×</button></header>
        <p className="muted">目标目录 {packageImport.plan.folder || '根目录'}</p>
        <ul className="package-preview">{packageImport.plan.entries.map(entry => <li key={entry.sourceVersionId}>
          <strong>{entry.name}</strong> <small>{entry.width} × {entry.height}</small>
          {entry.sourceName !== entry.name && <small className="package-rename">原名 {entry.sourceName} · 同名已重命名</small>}
        </li>)}</ul>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="row">
          <button className="primary" disabled={busy} onClick={() => void confirmPackage()}>{versioned ? '导入为草稿' : '导入文件'}</button>
          <button disabled={busy} onClick={() => void inspectPackage(packageImport.file, packageImport.plan.folder)}>重新检查</button>
        </div>
      </section>
    </div>}
    {pane && (pane === 'projects' || editable) && <div className="modal-backdrop" onClick={event => { if (event.currentTarget === event.target) setPane(null); }}>
      <section className={pane === 'projects' ? 'modal project-members-modal' : 'modal'} role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <header className="section-heading"><h3 id="modal-title">{{ projects: '项目', tags: '新建标签', member: '添加评审人', review: '提交评审' }[pane]}</h3><button aria-label="关闭" onClick={() => setPane(null)}>×</button></header>
        {pane === 'projects' ? <>
          <ProjectPicker {...picker} choose={id => { setPane(null); choose(id); }}
            configureProject={configureProject ? item => { setPane(null); configureProject(item); } : undefined} />
          {(canCreate || editable) && <div className="row">
            {canCreate && <button className="primary" onClick={() => { setPane(null); createOnFilteredHost(); }}>新建工程</button>}
            {editable && (trial
              ? <button disabled={busy} onClick={() => void inviteReviewer()}>{reviewInvite ? '更新评审邀请' : '生成评审邀请'}</button>
              : <button onClick={() => newDialog('member')}>添加评审人</button>)}
          </div>}
          {editable && trial && reviewInvite && <label className="field">评审邀请链接
            <input readOnly value={reviewInvite} onFocus={event => event.currentTarget.select()} />
            <small>用另一个浏览器或隐私窗口打开，链接可加入一位评审人。</small>
          </label>}
          {error && <p className="error" role="alert">{error}</p>}
        </> : <form onSubmit={event => { event.preventDefault(); void saveDialog(); }}>
          <label className="field">{{ tags: '标签名称', member: 'Tailscale 登录名', review: '评审说明' }[pane]}<input value={formText} onChange={event => setFormText(event.target.value)} required /></label>
          {pane === 'tags' && <label className="field">分组<input placeholder="用途" value={formAux} onChange={event => setFormAux(event.target.value)} /></label>}
          {pane === 'review' && <label className="field">评审人<select required value={formAux} onChange={event => setFormAux(event.target.value)}><option value="">选择评审人</option>{members.map(item => <option key={item.login}>{item.login}</option>)}</select>
            {members.length === 0 && (trial
              ? <button type="button" disabled={busy} onClick={() => void inviteReviewer()}>生成评审邀请</button>
              : <button type="button" onClick={() => newDialog('member')}>先添加评审人</button>)}
          </label>}
          {error && <p className="error" role="alert">{error}</p>}
          <button className="primary" disabled={busy || (pane === 'review' && !formAux)}>确认</button>
        </form>}
      </section>
    </div>}
  </div>;
}
