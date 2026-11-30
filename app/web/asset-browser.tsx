import { uiText, useLanguage } from './language.ts';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, Dispatch, DragEvent, KeyboardEvent, MouseEvent, PointerEvent, ReactNode, RefObject, SetStateAction } from 'react';
import type { Asset, Gallery, Reference, Tag, Version } from '../shared/contracts.ts';
import { mediaKind, mediaLabels, mimeNames } from '../shared/media.ts';
import { maxProjectPath, validProjectNamePart } from '../shared/project-paths.ts';
import { api, apiList, describeError } from './api.ts';
import { readBrowserPreference, writeBrowserPreference } from './browser-preferences.ts';
import type { OpenAssetMenu } from './asset-context-menu.tsx';
import { AssetDragSource } from './asset-file-drag.tsx';
import { assetDragMime, assetDropReferences, hasAssetDrag } from './asset-drop.ts';
import type { AssetFileDragActions } from './asset-file-drag.tsx';
import { ShortcutSection } from './directory-shortcuts.tsx';
import type { DirectoryShortcuts } from './directory-shortcuts.tsx';
import { ColorFilter, toRgb } from './color-filter.tsx';
import { MediaThumbnail } from './media-thumbnail.tsx';
import { SearchEdgePulse, useSearchResultCount } from './semantic-search.tsx';
import { Icon, PanelResize, ToolPopover } from './workspace-chrome.tsx';
import type { IconName } from './workspace-chrome.tsx';
import { statusLabels } from './repository-status.ts';
import { stepOption } from './wheel-select.ts';
import { useAssetWindow } from './asset-window.ts';
import { useAssetMarquee } from './asset-marquee.ts';
import { groupProjectTags, tagGroupTitle } from './project-tags.ts';
import './project-tags.css';

export type AssetScope = 'all' | 'favorites' | 'recent';
export type AssetLayout = 'grid' | 'list';
export type AssetSelectionMode = 'toggle' | 'replace' | 'add';
export const scopeNames = { all: '全部资源', favorites: '我的收藏', recent: '最近添加' };
const scopeIcons: Record<AssetScope, IconName> = { all: 'grid', favorites: 'bookmark', recent: 'clock' };
const states = { draft: '草稿', published: '已入库' } as const;
export const assetState = (v: Version) => v.state;
export const assetStateLabel = (v: Version) => uiText(states[assetState(v)]);
const markIcons:Record<string, IconName> = {
  '=':'check', published:'check', '?':'questionMark', draft:'edit', M:'edit', A:'plus', D:'minus', '!':'minus',
  C:'bolt', R:'refresh', T:'refresh', I:'minus', S:'layers', P:'layers',
};
function FileStatusIcon({asset, marks, cloud}:{asset:Asset; marks?:ReadonlyMap<string,string>; cloud?:boolean}) {
  const path=[asset.folder,asset.latest.filename].filter(Boolean).join('/');
  const flag=marks?.get(path) ?? (cloud?asset.latest.state:undefined);
  if(!flag)return null;
  const label=uiText(statusLabels[flag] || flag);
  return <span role="img" aria-label={label} title={label} className="file-status-icon" data-status={flag}><Icon name={markIcons[flag] ?? 'document'}/></span>;
}
const thumbnailSize = { min: 104, max: 272, step: 8 };

const sizeFields = { minWidth: '最小宽度', maxWidth: '最大宽度', minHeight: '最小高度', maxHeight: '最大高度' };
const filterNames = { color: '颜色', tags: '标签', size: '尺寸', comment: '批注', date: '日期', type: '类型', format: '格式', status: '状态' };
type FilterName = keyof typeof filterNames;
const choices: Record<Exclude<FilterName, 'color' | 'tags' | 'size'>, Readonly<Record<string, string>>> = {
  comment: { with: '有批注', without: '无批注' },
  date: { '1': '过去 24 小时', '7': '最近七天', '30': '最近一个月', '90': '最近 90 天' },
  type: mediaLabels,
  format: mimeNames,
  status: states,
};
const filterOptions = (key: keyof typeof choices) => Object.entries({ '': '不限', ...choices[key] });
export interface AssetFilters {
  color: string;
  colorAccuracy: number;
  tags: string[];
  size: Partial<Record<keyof typeof sizeFields, number>>;
  comment: string;
  date: string;
  type: string;
  format: string;
  status: string;
}
export const blankFilters: AssetFilters = { color: '', colorAccuracy: 60, tags: [], size: {}, comment: '', date: '', type: '', format: '', status: '' };
const filterKeys = Object.keys(filterNames) as FilterName[];
const defaultHiddenFilters: FilterName[] = ['status'];
const hiddenFiltersKey = 'gamesparker-hidden-asset-filters';
const isActive = (filters: AssetFilters, key: FilterName) =>
  key === 'tags' ? filters.tags.length > 0 : key === 'size' ? Object.keys(filters.size).length > 0 : Boolean(filters[key]);
export function hasAssetFilters(filters: AssetFilters) { return filterKeys.some(key => isActive(filters, key)); }

export function matchesAsset(item: Asset, filters: AssetFilters, term: string) {
  const { width, height, mime } = item.latest;
  const kind = mediaKind(mime);
  const { minWidth = 0, maxWidth = Infinity, minHeight = 0, maxHeight = Infinity } = filters.size;
  return (!filters.format || mime === filters.format)
    && (!filters.status || assetState(item.latest) === filters.status)
    && (!filters.type || filters.type === kind)
    && (!filters.comment || (item.commentCount > 0) === (filters.comment === 'with'))
    && (!filters.date || Date.parse(item.updatedAt) >= Date.now() - Number(filters.date) * 86400000)
    && (!Object.keys(filters.size).length || (kind === 'image' && width >= minWidth && width <= maxWidth && height >= minHeight && height <= maxHeight))
    && filters.tags.every(id => item.tags.some(tag => tag.id === id))
    && (!term || [item.name, item.latest.filename, item.description, ...item.tags.map(tag => tag.name)].some(value => value.toLowerCase().includes(term)));
}

export function useColorFilter(candidates: Asset[], color: string, accuracy: number, concurrency: number) {
  const cache = useRef(new Map<string, string[]>());
  const [batch, setBatch] = useState<{ items: Asset[]; color: string; accuracy: number; rows: Asset[]; failures: number }>();

  useEffect(() => {
    if (!color) return;
    const request = new AbortController();
    const target = toRgb(color);
    const maxDistance = 180 * (100 - accuracy) / 100;
    let cursor = 0, failures = 0;
    const matches = new Set<string>();
    async function scan() {
      while (cursor < candidates.length && !request.signal.aborted) {
        const item = candidates[cursor++];
        if (mediaKind(item.latest.mime) !== 'image') continue;
        try {
          const { sha256, fileUrl } = item.latest;
          let colors = cache.current.get(sha256);
          if (!colors) {
            colors = await apiList<string>(fileUrl.slice('/api'.length).replace(/\/file$/, '/palette'), { signal: request.signal });
            cache.current.set(sha256, colors);
          }
          if (colors.some(hex => toRgb(hex).reduce((sum, value, index) => sum + (value - target[index]) ** 2, 0) <= maxDistance ** 2)) matches.add(item.id);
        } catch {
          if (!request.signal.aborted) failures++;
        }
      }
    }
    void Promise.all(Array.from({ length: Math.min(candidates.length, concurrency) }, scan)).then(() => {
      if (!request.signal.aborted) setBatch({ items: candidates, color, accuracy, rows: candidates.filter(item => matches.has(item.id)), failures });
    });
    return () => request.abort();
  }, [candidates, color, accuracy, concurrency]);

  if (!color) return { rows: candidates, pending: false, failures: 0 };
  if (batch?.items === candidates && batch.color === color && batch.accuracy === accuracy) return { rows: batch.rows, pending: false, failures: batch.failures };
  return { rows: [], pending: true, failures: 0 };
}

type FolderDrop = (folder: string, transfer: DataTransfer) => void;

function folderDropHandlers(path: string, drop?: FolderDrop) {
  if (!drop) return {};
  return {
    onDragOver(event: DragEvent<HTMLElement>) {
      if (!hasAssetDrag(event.dataTransfer)) return;
      event.preventDefault();
      event.stopPropagation();
      // The native Windows drag advertises a copy. The app performs the move after validating the references.
      event.dataTransfer.dropEffect = event.dataTransfer.types.includes(assetDragMime) ? 'move' : 'copy';
      event.currentTarget.dataset.assetDrop = 'true';
    },
    onDragLeave(event: DragEvent<HTMLElement>) {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
        delete event.currentTarget.dataset.assetDrop;
      }
    },
    onDrop(event: DragEvent<HTMLElement>) {
      delete event.currentTarget.dataset.assetDrop;
      if (!hasAssetDrag(event.dataTransfer) && !event.dataTransfer.files.length) return;
      if (!hasAssetDrag(event.dataTransfer) && !assetDropReferences(event.dataTransfer)) return;
      event.preventDefault();
      event.stopPropagation();
      drop(path, event.dataTransfer);
    },
  };
}

interface DirectoryProps {
  onFolderDrop?: FolderDrop;
  gallery: Gallery;
  rootName: string;
  favorites: number;
  favoriteFolders: string[];
  shortcuts: DirectoryShortcuts;
  selectedAssetIds: string[];
  openAssetShortcut(asset: Asset): void;
  recent: number;
  scope: AssetScope;
  folder: string | null;
  reveal?: { folder?: string };
  enabled: boolean;
  desktopPresentation?: boolean;
  busy: boolean;
  compact: boolean;
  onScope(scope: AssetScope): void;
  onFolder(path: string, keepDirectory?: boolean): void;
  onOpenFavoriteFolder(path: string): void;
  onToggleFavoriteFolder(path: string): void;
  onShowFavoriteFolders(): void;
  onContext: OpenAssetMenu;
  onImport(): void;
  onImportFolder(): void;
  onVersionFolders?(): void;
  onFolderAdd(path: string): Promise<void>;
}

function useDirectorySection(key: string, initialHeight: number) {
  const [height, setHeight] = useState(() => {
    try { return Math.max(0, Number.parseInt(localStorage.getItem(key) || '', 10) || initialHeight); }
    catch { return initialHeight; }
  });
  const [closed, setClosed] = useState(() => {
    try { return localStorage.getItem(key + '-closed') === 'true'; } catch { return false; }
  });
  function collapse(value: boolean) {
    setClosed(value);
    try { localStorage.setItem(key + '-closed', String(value)); } catch {}
  }
  function resize(value: number) {
    setHeight(value);
    collapse(false);
    try { localStorage.setItem(key, String(value)); } catch {}
  }
  return { height, closed, collapse, resize };
}

const parentFolder = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));

export function AssetDirectory({ gallery, rootName, favorites, favoriteFolders, shortcuts, selectedAssetIds, openAssetShortcut, recent, scope, folder, reveal, enabled, desktopPresentation, busy, compact, onScope, onFolder,
  onOpenFavoriteFolder, onToggleFavoriteFolder, onShowFavoriteFolders, onContext, onImport, onImportFolder,
  onVersionFolders, onFolderAdd, onFolderDrop }: DirectoryProps) {
  const [closed, setClosed] = useState(() => new Map<string, boolean>());
  const [focusedFolder, setFocusedFolder] = useState<string>();
  const [folderDraft, setFolderDraft] = useState<{ parent: string; name: string; error?: string }>();
  const [creatingFolder, setCreatingFolder] = useState(false);
  const favoriteSection = useDirectorySection('gamesparker-folder-favorites-height', 112);
  const shortcutSection = useDirectorySection('gamesparker-shortcuts-height', 108);
  const [availableHeight, setAvailableHeight] = useState(320);
  const directoryContent = useRef<HTMLDivElement>(null);
  const directoryScroll = useRef<HTMLDivElement>(null);
  const folderForm = useRef<HTMLFormElement>(null);
  const activeScopeRow = useRef<HTMLButtonElement>(null);
  const revealedFolderRow = useRef<HTMLDivElement>(null);
  const nextFocus = useRef<{ path: string; backwards: boolean } | undefined>(undefined);
  const paneHeight = Math.max(0, availableHeight - 16);
  const lowerSpace = paneHeight - Math.min(156, Math.floor(paneHeight / 2));
  const headerHeight = Math.min(34, Math.floor(lowerSpace / 2));
  const desiredFavorite = favoriteSection.closed ? headerHeight : Math.max(headerHeight, favoriteSection.height);
  const desiredShortcuts = shortcutSection.closed ? headerHeight : Math.max(headerHeight, shortcutSection.height);
  const scale = Math.min(1, (lowerSpace - 2 * headerHeight) / Math.max(1, desiredFavorite + desiredShortcuts - 2 * headerHeight));
  const displayedFavoritesHeight = headerHeight + Math.floor((desiredFavorite - headerHeight) * scale);
  const displayedShortcutsHeight = headerHeight + Math.floor((desiredShortcuts - headerHeight) * scale);
  const activeFavorite = !!folder && favoriteFolders.includes(folder);
  const canFavorite = !!folder && gallery.folders.includes(folder);
  useLayoutEffect(() => {
    const content = directoryContent.current;
    if (!content) return;
    const measure = () => {
      const height = content.clientHeight;
      if (height) setAvailableHeight(height);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return () => observer.disconnect();
  }, []);
  const tree = useMemo(() => {
    if (compact) return;
    const children = new Map<string, string[]>();
    const counts = new Map<string, number>();
    for (const item of gallery.folders) {
      if (!item) continue;
      const parent = parentFolder(item);
      const siblings = children.get(parent);
      if (siblings) siblings.push(item);
      else children.set(parent, [item]);
    }
    for (const asset of gallery.assets) {
      let path = asset.folder;
      for (;;) {
        counts.set(path, (counts.get(path) ?? 0) + 1);
        if (!path) break;
        path = parentFolder(path);
      }
    }
    return { children, counts };
  }, [compact, gallery.folders, gallery.assets]);
  const { rows, indices } = useMemo(() => {
    const rows: { path: string; depth: number; hasChildren: boolean; isClosed: boolean }[] = [];
    const indices = new Map<string, number>();
    function visit(path: string, depth: number) {
      const children = tree?.children.get(path);
      const isClosed = closed.get(path) ?? depth >= 2;
      indices.set(path, rows.length);
      rows.push({ path, depth, hasChildren: Boolean(children?.length), isClosed });
      if (!isClosed && children) for (const child of children) visit(child, depth + 1);
    }
    if (tree) visit('', 0);
    return { rows, indices };
  }, [tree, closed]);
  const indexOf = (path?: string) => path === undefined ? -1 : indices.get(path) ?? -1;
  const revealIndex = indexOf(reveal?.folder);
  const draftIndex = enabled ? indexOf(folderDraft?.parent) : -1;
  const expandedRow = rows[draftIndex]?.isClosed === false ? draftIndex : -1;
  const windowed = !compact && gallery.folders.length >= 150;
  const { setCollection, slices, scrollTo } = useAssetWindow(directoryScroll, 'list', thumbnailSize.min, windowed,
    { row: expandedRow, content: folderForm });
  const rowAt = (index: number) => directoryScroll.current?.querySelector<HTMLElement>('[data-directory-index="' + index + '"]');
  const focusStops = (entry: HTMLElement) => [...entry.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)')];

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (!windowed || event.key !== 'Tab' || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    const entry = event.target instanceof Element && event.target.closest<HTMLElement>('[data-directory-index]');
    if (!entry) return;
    const backwards = event.shiftKey;
    const stops = focusStops(entry);
    const index = Number(entry.dataset.directoryIndex) + (backwards ? -1 : 1);
    if (event.target !== (backwards ? stops[0] : stops.at(-1)) || !rows[index] || rowAt(index)) return;
    event.preventDefault();
    nextFocus.current = { path: rows[index].path, backwards };
    scrollTo(index, false);
  }

  useLayoutEffect(() => {
    const next = nextFocus.current;
    if (!next) return;
    const index = indexOf(next.path);
    if (index < 0) { nextFocus.current = undefined; return; }
    const entry = rowAt(index);
    if (!entry) return;
    nextFocus.current = undefined;
    const stops = focusStops(entry);
    (next.backwards ? stops.at(-1) : stops[0])?.focus({ preventScroll: true });
  });

  useLayoutEffect(() => {
    if (!reveal?.folder) return;
    const parts = reveal.folder.split('/');
    setClosed(current => {
      const next = new Map(current);
      for (let depth = 0; depth < parts.length; depth++) next.set(parts.slice(0, depth).join('/'), false);
      return next;
    });
  }, [reveal]);
  useLayoutEffect(() => {
    if (!reveal) return;
    let animation: Animation | undefined;
    const frame = requestAnimationFrame(() => {
      const locatingFolder = reveal.folder !== undefined;
      const row = locatingFolder ? revealedFolderRow.current : activeScopeRow.current;
      if (!row) return;
      row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      if (locatingFolder) return;
      const highlight = {
        backgroundColor: 'var(--action-selected)',
        boxShadow: 'inset 0 0 0 1px var(--selection-accent)',
      };
      const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
      animation = row.animate(reducedMotion ? [highlight, highlight] : [{ ...highlight, offset: 0.35 }], 720);
    });
    return () => { cancelAnimationFrame(frame); animation?.cancel(); };
  }, [reveal, revealIndex]);
  const navCounts = { all: gallery.assets.length, favorites, recent };
  const showWriteActions = enabled || desktopPresentation;
  const readOnlyTitle = enabled ? undefined : uiText('当前工程处于只读状态。');
  const importDisabled = !enabled || busy;
  async function submitFolder() {
    if (!enabled || !folderDraft || creatingFolder) return;
    const name = folderDraft.name.trim();
    const path = folderDraft.parent ? folderDraft.parent + '/' + name : name;
    const error = !validProjectNamePart(name) || path.length > maxProjectPath
      ? '请输入有效的文件夹名称。'
      : gallery.folders.includes(path) ? '已有同名文件夹。' : '';
    if (error) { setFolderDraft({ ...folderDraft, error }); return; }
    setCreatingFolder(true);
    try {
      await onFolderAdd(path);
      setFolderDraft(undefined);
    } catch (cause) { setFolderDraft({ ...folderDraft, error: describeError(cause) }); }
    finally { setCreatingFolder(false); }
  }
  function folderEntry(index: number) {
    const { path, depth, hasChildren, isClosed } = rows[index];
    const name = path.slice(path.lastIndexOf('/') + 1) || rootName;
    const addingHere = expandedRow === index && folderDraft?.parent === path;
    const canAdd = enabled && !busy && !creatingFolder && path.length < maxProjectPath - 1;
    function toggle() { setClosed(current => new Map(current).set(path, !(current.get(path) ?? depth >= 2))); }
    function addFolder() {
      setClosed(current => new Map(current).set(path, false));
      setFolderDraft({ parent: path, name: '' });
    }
    return <div key={'folder:' + path} data-directory-index={index} onFocus={() => setFocusedFolder(path)}>
      <div className="directory-row" data-entry-index={index} ref={reveal?.folder === path ? revealedFolderRow : undefined}
        data-active={scope === 'all' && folder === path} style={{ '--depth': depth } as CSSProperties}
        {...folderDropHandlers(path, onFolderDrop)}
        onContextMenu={event => onContext(event, { folder: path, disclosure: hasChildren ? { expanded: !isClosed, toggle } : undefined,
          addFolder: canAdd ? addFolder : undefined })}
        onDoubleClick={event => {
          if (hasChildren && event.target instanceof Element && !event.target.closest('.directory-chevron, .directory-add')) toggle();
        }}>
        {hasChildren ? <button className="directory-chevron" type="button" aria-expanded={!isClosed}
          aria-label={(isClosed ? uiText("展开 ") : uiText("收起 ")) + name} onClick={event => { if (event.detail < 2) toggle(); }}><Icon name="down" /></button>
          : <span className="directory-chevron" />}
        <button className="directory-select" aria-current={scope === 'all' && folder === path ? 'true' : undefined} aria-haspopup="menu"
          title={(path || name) + (hasChildren ? uiText(isClosed ? ' · 双击展开' : ' · 双击折叠') : '')} onClick={event => {
            if (event.detail > 1 && hasChildren) return;
            const touch = 'pointerType' in event.nativeEvent && event.nativeEvent.pointerType === 'touch';
            onFolder(path, hasChildren && event.detail === 1 && !touch);
          }}><Icon name="folder" /><span className="truncate">{name}</span></button>
        <span className="directory-row-end">
          <small>{tree?.counts.get(path) ?? 0}</small>
          {showWriteActions && <button type="button" className="plain-icon directory-add" aria-label={uiText("在 {0} 下新建文件夹", name)}
            title={readOnlyTitle ?? uiText("新建子文件夹")} disabled={!canAdd} onClick={canAdd ? addFolder : undefined}><Icon name="plus" /></button>}
        </span>
      </div>
      {addingHere && <form ref={folderForm} className="directory-folder-form" style={{ '--depth': depth + 1 } as CSSProperties}
        onSubmit={event => { event.preventDefault(); void submitFolder(); }}
        onKeyDown={event => {
          if (event.key === 'Escape' && !creatingFolder) { event.preventDefault(); setFolderDraft(undefined); }
        }}>
        <div className="directory-folder-input"><input aria-label={uiText("新文件夹名称")} placeholder={uiText("文件夹名称")} autoFocus
          value={folderDraft.name} disabled={creatingFolder} maxLength={maxProjectPath - (path ? path.length + 1 : 0)}
          onChange={event => setFolderDraft({ parent: path, name: event.target.value })} />
          <button type="submit" className="plain-icon" aria-label={uiText("创建文件夹")} disabled={creatingFolder || !folderDraft.name.trim()}><Icon name="check" /></button>
          <button type="button" className="plain-icon" aria-label={uiText("取消新建文件夹")} disabled={creatingFolder}
            onClick={() => setFolderDraft(undefined)}><Icon name="close" /></button>
        </div>
        {folderDraft.error && <small className="error" role="alert">{folderDraft.error}</small>}
      </form>}
    </div>;
  }
  return <div id="asset-directory" className="directory-content" data-compact={compact} ref={directoryContent}
    style={{ '--folder-favorites-height': displayedFavoritesHeight + 'px', '--shortcuts-height': displayedShortcutsHeight + 'px',
      '--directory-section-min': headerHeight + 'px' } as CSSProperties}>
    <div className="directory-main" ref={directoryScroll}>
      {showWriteActions && <div className="asset-actions" title={readOnlyTitle ?? (compact ? uiText("导入素材") : undefined)}>
        {!compact && <button className="primary" disabled={importDisabled} onClick={enabled ? onImport : undefined}><Icon name="import" />{uiText("导入素材")}</button>}
        <ToolPopover label="" title={compact ? uiText("导入素材") : uiText("更多导入方式")} icon={compact ? 'import' : 'down'}>{close => <>
          {compact && <button disabled={importDisabled} title={readOnlyTitle} onClick={enabled ? () => { close(); onImport(); } : undefined}><Icon name="import" />{uiText("导入素材")}</button>}
          <button disabled={importDisabled} title={readOnlyTitle} onClick={enabled ? () => { close(); onImportFolder(); } : undefined}><Icon name="folder" />{uiText("导入文件夹")}</button>
          {(onVersionFolders || desktopPresentation) && <button disabled={importDisabled || !onVersionFolders}
            title={readOnlyTitle} onClick={onVersionFolders && enabled ? () => { close(); onVersionFolders(); } : undefined}><Icon name="link" />{uiText("资源管理器目录")}</button>}
        </>}</ToolPopover>
      </div>}
      <div className="directory-scopes">
        {(Object.keys(scopeNames) as AssetScope[]).map(item => {
          const current = scope === item && folder === null;
          return <button type="button" className="directory-scope" key={item}
            ref={current ? activeScopeRow : undefined} aria-current={current ? 'page' : undefined}
            aria-label={uiText(scopeNames[item])} title={compact ? uiText(scopeNames[item]) : undefined} onClick={() => onScope(item)}
            onContextMenu={item === 'all' ? event => onContext(event, { folder: '' }) : undefined}>
            <Icon name={scopeIcons[item]} /><span>{uiText(scopeNames[item])}</span><small>{navCounts[item]}</small>
          </button>;
        })}
      </div>
      <hr className="directory-root-divider" />
      {compact ? <div className="directory-scopes">
        <button type="button" className="directory-scope" data-active={folder === ''} aria-label={rootName}
          title={rootName} onClick={() => onFolder('')} onContextMenu={event => onContext(event, { folder: '' })}><Icon name="folder" /></button>
      </div> : <div className="directory-tree" ref={setCollection} onKeyDown={navigate}
        onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocusedFolder(undefined); }}>
        {slices(rows.length, [revealIndex, expandedRow, indexOf(focusedFolder), indexOf(nextFocus.current?.path)]).flatMap((slice, index) =>
          'space' in slice ? [<div key={'space-' + index} aria-hidden="true" style={{ height: slice.space }} />]
            : Array.from({ length: slice.end - slice.start }, (_, offset) => folderEntry(slice.start + offset)))}
      </div>}
    </div>
    {compact ? <div className="directory-favorites-compact directory-scopes">
      <button type="button" className="directory-scope" aria-label={uiText("收藏文件夹")} title={uiText("收藏文件夹")}
        onClick={() => { favoriteSection.collapse(false); onShowFavoriteFolders(); }}><Icon name="star" /></button>
      <button type="button" className="directory-scope" aria-label={uiText("快捷入口")} title={uiText("快捷入口")}
        onClick={() => { shortcutSection.collapse(false); onShowFavoriteFolders(); }}><Icon name="bolt" /></button>
    </div> : <>
      <PanelResize side="folder-favorites" size={displayedFavoritesHeight} min={headerHeight} max={lowerSpace - displayedShortcutsHeight}
        toggle={() => favoriteSection.collapse(!favoriteSection.closed)} commit={value => {
          if (value <= headerHeight) favoriteSection.collapse(true);
          else { if (!shortcutSection.closed) shortcutSection.resize(displayedShortcutsHeight); favoriteSection.resize(value); }
        }} />
      <section id="directory-favorites" className="directory-favorites" data-closed={favoriteSection.closed} aria-label={uiText("收藏文件夹")}>
        <button type="button" className="directory-scope directory-favorites-heading" aria-label={uiText("收藏文件夹")}
          aria-pressed={canFavorite ? activeFavorite : undefined} disabled={!canFavorite}
          title={canFavorite ? (activeFavorite ? uiText("取消收藏当前文件夹") : uiText("收藏当前文件夹")) : uiText("收藏文件夹")}
          onClick={() => { if (folder) onToggleFavoriteFolder(folder); }}>
          <Icon name="star" /><span>{uiText("收藏文件夹")}</span><small>{favoriteFolders.length}</small>
        </button>
        {!favoriteSection.closed && (favoriteFolders.length ? <ul className="directory-favorite-items">
          {favoriteFolders.map(path => <li key={path}>
            <button type="button" className="directory-favorite-row directory-scope" title={path} aria-haspopup="menu"
              data-active={scope === 'all' && folder === path} aria-current={scope === 'all' && folder === path ? 'location' : undefined}
              onClick={() => onOpenFavoriteFolder(path)} onContextMenu={event => onContext(event, { folder: path })}>
              <Icon name="folder" /><span className="truncate">{path.split('/').at(-1)}</span>
            </button>
          </li>)}
        </ul> : <small className="directory-favorite-empty">{uiText("右键文件夹即可收藏")}</small>)}
      </section>
      <PanelResize side="shortcuts" size={displayedShortcutsHeight} min={headerHeight} max={lowerSpace - headerHeight}
        toggle={() => shortcutSection.collapse(!shortcutSection.closed)} commit={value => {
          if (value <= headerHeight) shortcutSection.collapse(true);
          else {
            if (!favoriteSection.closed) favoriteSection.resize(Math.max(headerHeight, displayedFavoritesHeight + displayedShortcutsHeight - value));
            shortcutSection.resize(value);
          }
        }} />
      <ShortcutSection shortcuts={shortcuts} selected={selectedAssetIds} open={openAssetShortcut} collapsed={shortcutSection.closed}
        expand={() => shortcutSection.collapse(false)} />
    </>}
  </div>;
}

interface BrowserProps {
  onFolderDrop?: FolderDrop;
  versioned?: boolean;
  desktopPresentation?: boolean;
  scope: AssetScope;
  folder: string | null;
  folders: string[];
  includeSubfolders: boolean;
  onIncludeSubfolders?(value: boolean): void;
  selection: ReadonlyMap<string, Reference>;
  location?: { id: string };
  directoryVisible: boolean;
  onOpenDirectory(): void;
  assets: Asset[];
  pending: boolean;
  semanticActive?: boolean;
  semanticPending?: boolean;
  searchRevealKey?: symbol;
  searchPulseKey?: symbol;
  onSearchPulseComplete(key: symbol): void;
  failures: number;
  tags: Tag[];
  tagGroups?: string[];
  onManageTags?(): void;
  query: string;
  searchControls: ReactNode;
  searchCriteria?: ReactNode;
  searchFeedback?: ReactNode;
  clearSearch(): void;
  filters: AssetFilters;
  onFilters(next: AssetFilters): void;
  favorites: ReadonlySet<string>;
  onFavorite(id: string): void;
  onOpenFolder(path: string): void;
  onContext: OpenAssetMenu;
  onPick(asset: Asset, large?: boolean): void;
  onSelect(assets: Asset[], mode: AssetSelectionMode): void;
  onClearSelection(): void;
  layout: AssetLayout;
  onLayout(layout: AssetLayout): void;
  thumb: number;
  onThumb: Dispatch<SetStateAction<number>>;
  scrollRef: RefObject<HTMLDivElement | null>;
  notices: ReactNode;
  fileMarks?:ReadonlyMap<string,string>;
  cloudMarks?:boolean;
  fileDrag?: AssetFileDragActions;
}

export function AssetBrowser({ fileMarks, cloudMarks, versioned = true, desktopPresentation, scope, folder, folders, includeSubfolders, onIncludeSubfolders, selection, location, directoryVisible, onOpenDirectory, assets, pending, semanticActive, semanticPending, failures, tags, tagGroups, onManageTags, query, fileDrag,
  searchRevealKey, searchPulseKey, onSearchPulseComplete, searchControls, searchCriteria, searchFeedback, clearSearch, filters, onFilters, favorites, onFavorite, onOpenFolder, onFolderDrop, onContext, onPick, onSelect, onClearSelection, layout, onLayout, thumb, onThumb, scrollRef, notices }: BrowserProps) {
  const selectionAnchor = useRef<string>(undefined);
  useEffect(() => {
    const area = scrollRef.current;
    if (!area) return;
    function resizeThumbnails(event: WheelEvent) {
      if (!event.ctrlKey || !event.deltaY) return;
      event.preventDefault();
      const { min, max, step } = thumbnailSize;
      onThumb(size => Math.max(min, Math.min(max, size - Math.sign(event.deltaY) * step)));
    }
    area.addEventListener('wheel', resizeThumbnails, { passive: false });
    return () => area.removeEventListener('wheel', resizeThumbnails);
  }, [onThumb, scrollRef]);
  const [hiddenFilters, setHiddenFilters] = useState<FilterName[]>(() => {
    try {
      const saved: unknown = JSON.parse(readBrowserPreference(hiddenFiltersKey) ?? 'null');
      // Older preferences tracked hidden options when every filter was visible by default.
      if (Array.isArray(saved)) return filterKeys.filter(key => defaultHiddenFilters.includes(key) || saved.includes(key));
      if (saved && typeof saved === 'object' && 'hidden' in saved && Array.isArray(saved.hidden)) {
        const { hidden } = saved;
        return filterKeys.filter(key => hidden.includes(key));
      }
    } catch { /* Fall back to the default toolbar. */ }
    return defaultHiddenFilters;
  });
  const availableFilters = versioned ? filterKeys : filterKeys.filter(key => key !== 'status');
  const active = availableFilters.filter(key => isActive(filters, key));
  const parts = folder ? folder.split('/') : [];
  const breadcrumbs = [
    { path: '', name: uiText('根目录') },
    ...parts.map((name, index) => ({ name, path: parts.slice(0, index + 1).join('/') })),
  ];
  const count = <span className="badge">{(pending || semanticPending) && !assets.length ? '…' : assets.length}</span>;
  const sizeLabel = layout === 'grid' ? '网格大小' : '列表行高';

  function filterChip(key: string, label: string, removalLabel: string, remove: () => void, color?: string) {
    return <button key={key} type="button" className="filter-chip" aria-label={removalLabel} title={removalLabel} onClick={remove}>
      {color && <span className="filter-swatch" style={{ background: color }} />}
      <span className="truncate">{label}</span><Icon name="close" />
    </button>;
  }

  function selectedChips(key: FilterName) {
    if (key === 'tags') return filters.tags.map(id => {
      const name = tags.find(tag => tag.id === id)?.name ?? uiText('已删除的标签');
      return filterChip('tag-' + id, name, uiText('清除标签 ') + name,
        () => onFilters({ ...filters, tags: filters.tags.filter(item => item !== id) }));
    });
    if (key === 'size') return (Object.keys(sizeFields) as Array<keyof typeof sizeFields>).flatMap(field => {
      const value = filters.size[field];
      if (value === undefined) return [];
      return filterChip(field, `${uiText(sizeFields[field])} · ${value} px`, uiText('清除 ') + uiText(sizeFields[field]), () => {
        const size = { ...filters.size };
        delete size[field];
        onFilters({ ...filters, size });
      });
    });
    const value = key === 'color' ? filters.color : uiText(choices[key][filters[key]] ?? filters[key]);
    return filterChip(key, `${uiText(filterNames[key])} · ${value}`, uiText('清除{0}', uiText(filterNames[key])),
      () => onFilters({ ...filters, [key]: '' }), key === 'color' ? value : undefined);
  }

  function control(key: FilterName, close: () => void, open: boolean) {
    if (key === 'color') return open && <ColorFilter initialColor={filters.color || '#7aa7ed'} initialAccuracy={filters.colorAccuracy}
      apply={(color, colorAccuracy) => {
        onFilters({ ...filters, color, colorAccuracy }); close();
      }} />;
    if (key === 'tags') {
      const groups = groupProjectTags(tags, tagGroups);
      return <div className="tag-filter-menu">
        <div className="filter-options" role="group" aria-label={uiText("项目标签")}>
          {groups.map(group => <section className="tag-filter-group" key={group.name} aria-label={tagGroupTitle(group.name)}>
            <h4>{tagGroupTitle(group.name)}</h4>
            {group.tags.map(tag => <label key={tag.id}>
              <input type="checkbox" checked={filters.tags.includes(tag.id)} onChange={event => onFilters({
                ...filters, tags: event.target.checked ? [...filters.tags, tag.id] : filters.tags.filter(id => id !== tag.id),
              })} />
              <span>{tag.name}</span>
            </label>)}
            {!group.tags.length && <small className="muted">{uiText("组内暂无标签。")}</small>}
          </section>)}
          {!groups.length && <small>{uiText("此项目还没有标签。")}</small>}
        </div>
        <footer className="tag-filter-actions">
          {(onManageTags || desktopPresentation) && <button type="button" className="plain" disabled={!onManageTags}
            title={!onManageTags ? uiText('当前工程处于只读状态。') : undefined}
            onClick={onManageTags ? () => { close(); onManageTags(); } : undefined}>
            <Icon name="settings" />{uiText("管理标签")}
          </button>}
          <button type="button" className="plain" onClick={close}>{uiText("完成")}</button>
        </footer>
      </div>;
    }
    if (key === 'size') return <form className="filter-form size-fields" onSubmit={event => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const size = Object.fromEntries([...fields].filter(([, value]) => value !== '').map(([name, value]) => [name, Number(value)]));
      onFilters({ ...filters, size }); close();
    }}>{Object.entries(sizeFields).map(([name, label]) => <label key={name}>{uiText(label)}<input type="number" min="1" max="32768" name={name}
      placeholder={uiText("不限")} key={filters.size[name as keyof typeof sizeFields] ?? 'all'}
      defaultValue={filters.size[name as keyof typeof sizeFields]} /></label>)}<button type="submit" className="primary">{uiText("应用")}</button></form>;
    return <div className="filter-options filter-choice-options">{filterOptions(key).map(([value, label]) =>
      <button key={value} type="button" aria-pressed={filters[key] === value} onClick={() => { onFilters({ ...filters, [key]: value }); close(); }}>
        <span>{uiText(label)}</span>{filters[key] === value && <Icon name="check" />}
      </button>
    )}</div>;
  }

  return <>
    <header className="library-toolbar" data-folder={folder !== null || undefined}>
      <div className="library-crumb">
        {folder === null ? <button type="button" className="plain library-scope" aria-label={uiText(scopeNames[scope])}
          title={uiText("打开资产库目录")} aria-controls="asset-directory" aria-expanded={directoryVisible} onClick={onOpenDirectory}>
          <Icon name={scopeIcons[scope]} /><span className="truncate">{uiText(scopeNames[scope])}</span>{count}
        </button> : <><nav className="library-path" aria-label={uiText("资源目录路径")}>{breadcrumbs.map(({ path, name }, index) =>
          <span className="library-path-segment" key={path}>
            {index > 0 && <span className="muted" aria-hidden="true">/</span>}
            {index === breadcrumbs.length - 1 ? <strong className="truncate" aria-current="page" title={path || name}>{name}</strong>
              : <button type="button" className="plain truncate" title={path || name} onClick={() => onOpenFolder(path)}>{name}</button>}
          </span>)}</nav>
        {count}</>}
      </div>
      <div className="library-filter-row">
        <div className="filterbar" role="group" aria-label={uiText("资源筛选")}>
          {availableFilters.filter(key => !hiddenFilters.includes(key)).map(key => <ToolPopover key={key} label={uiText(filterNames[key])} title={uiText('按{0}筛选', uiText(filterNames[key]))}
            selected={isActive(filters, key)} icon={key === 'color' ? 'colorWheel' : undefined}
            cycle={key === 'color' || key === 'tags' || key === 'size' ? undefined : direction => {
              const next = stepOption(filterOptions(key).map(([value]) => value), filters[key], direction);
              if (next !== undefined) onFilters({ ...filters, [key]: next });
            }}>{(close, open) => control(key, close, open)}</ToolPopover>)}
          <div className="filter-settings">
            <ToolPopover label="" title={uiText("筛选设置")} icon="settings">{() =>
              <div className="filter-options filter-visibility" role="group" aria-label={uiText("显示在工具栏的筛选项")}>
                {availableFilters.map(key => <label key={key}>
                  <input type="checkbox" checked={!hiddenFilters.includes(key)} onChange={event => {
                    const next = event.target.checked ? hiddenFilters.filter(item => item !== key) : [...hiddenFilters, key];
                    setHiddenFilters(next);
                    writeBrowserPreference(hiddenFiltersKey, JSON.stringify({ hidden: next }));
                  }} />{uiText(filterNames[key])}
                </label>)}
              </div>
            }</ToolPopover>
          </div>
        </div>
        {folder !== null && onIncludeSubfolders && <label className="folder-recursion" title={uiText("显示当前目录及各级子目录中的资源")}>
          <span>{uiText("仅展示资源")}</span>
          <input type="checkbox" role="switch" checked={includeSubfolders} onChange={event => onIncludeSubfolders(event.target.checked)} />
        </label>}
      </div>
      <div className="library-search">{searchControls}</div>
      <div className="library-view"><ToolPopover label={uiText("视图")} title={uiText("资源视图")} tooltip={uiText("资源视图")} icon="grid"
        cycle={direction => { if (direction > 0 ? layout === 'grid' : layout === 'list') onLayout(direction > 0 ? 'list' : 'grid'); }}>{() => <>
        <div className="row view-mode">
          <button aria-pressed={layout === 'grid'} onClick={() => onLayout('grid')}><Icon name="grid" />{uiText("网格")}</button>
          <button aria-pressed={layout === 'list'} onClick={() => onLayout('list')}><Icon name="list" />{uiText("列表")}</button>
        </div>
        <label className="field">{uiText(sizeLabel)}<input aria-label={uiText(sizeLabel)} type="range" {...thumbnailSize} value={thumb} onChange={event => onThumb(+event.target.value)} /></label>
      </>}</ToolPopover></div>
    </header>
    {(active.length > 0 || query.trim() || searchCriteria) && <div className="selected-filters" role="group" aria-label={uiText("已选筛选条件")}>
      <div className="filter-chip-list">
        {searchCriteria}
        {query.trim() && filterChip('query', uiText('搜索') + ' · ' + query.trim(), uiText('清除搜索'), clearSearch)}
        {active.flatMap(selectedChips)}
      </div>
      <button type="button" className="clear-filters" onClick={() => { onFilters(blankFilters); clearSearch(); }}>{uiText("清空筛选")}</button>
    </div>}
    {notices}
    {selection.size > 1 && <div className="asset-selection-summary">
      <span role="status">{uiText("已选择") + " "}{selection.size}{" " + uiText("项素材")}</span>
      <button className="plain" onClick={() => { selectionAnchor.current = undefined; onClearSelection(); }}>{uiText("取消多选")}</button>
    </div>}
    {pending && <p className="empty-note" role="status">{uiText("正在匹配主色…")}</p>}
    {failures > 0 && <p className="empty-note" role="status">{failures}{" " + uiText("项素材暂时无法读取主色。")}</p>}
    <AssetCollection fileMarks={fileMarks} cloudMarks={cloudMarks} versioned={versioned} assets={assets} folder={folder} folders={folders} selection={selection} selectionAnchor={selectionAnchor} location={location}
      searchFeedback={searchFeedback} searchRevealKey={searchRevealKey} searchPending={pending || Boolean(semanticPending)}
      searchPulseKey={searchPulseKey} onSearchPulseComplete={onSearchPulseComplete}
      favorites={favorites} layout={layout} thumb={thumb} scrollRef={scrollRef} fileDrag={fileDrag}
      onPick={onPick} onSelect={onSelect} onFavorite={onFavorite} onOpenFolder={onOpenFolder} onFolderDrop={onFolderDrop} onContext={onContext} onClearSelection={onClearSelection}
      emptyMessage={!pending && !semanticActive && !assets.length && !folders.length
        ? active.length || query.trim() ? '没有找到匹配的素材。' : scope === 'favorites' ? '还没有收藏的素材。' : '将素材拖到这里，或点击导入素材。'
        : undefined} />
  </>;
}

type CollectionProps = Pick<BrowserProps, 'fileMarks' | 'cloudMarks' | 'versioned' | 'assets' | 'folder' | 'folders' | 'selection' | 'location' | 'searchFeedback' | 'searchRevealKey'
  | 'searchPulseKey' | 'onSearchPulseComplete' | 'favorites' | 'layout' | 'thumb' | 'scrollRef' | 'fileDrag'
  | 'onPick' | 'onSelect' | 'onFavorite' | 'onOpenFolder' | 'onFolderDrop' | 'onContext' | 'onClearSelection'> & {
  emptyMessage?: string;
  searchPending: boolean;
  selectionAnchor: RefObject<string | undefined>;
};

const AssetCollection = memo(function AssetCollection({ fileMarks, cloudMarks, versioned, assets: results, folder, folders, selection, selectionAnchor, location, favorites, layout, thumb, scrollRef, fileDrag,
  onPick, onSelect, onFavorite, onOpenFolder, onFolderDrop, onContext, onClearSelection, emptyMessage, searchFeedback, searchRevealKey, searchPending, searchPulseKey, onSearchPulseComplete }: CollectionProps) {
  useLanguage();
  // The viewport already bounds rendering for large collections. Reveal the full scroll range immediately.
  const windowed = folders.length + results.length > 150;
  const resultCount = useSearchResultCount(results.length, windowed ? undefined : searchRevealKey);
  const loadingResults = searchPending || resultCount < results.length;
  useEffect(() => {
    if (searchPulseKey && !loadingResults) onSearchPulseComplete(searchPulseKey);
  }, [searchPulseKey, loadingResults, onSearchPulseComplete]);
  const assets = resultCount < results.length ? results.slice(0, resultCount) : results;
  const folderPointerType = useRef('');
  const count = folders.length + assets.length;
  const { setCollection, slices, scrollTo, entriesInRect } = useAssetWindow(scrollRef, layout, thumb, windowed);
  const marquee = useAssetMarquee(selection, rect => entriesInRect(rect, count).flatMap(index =>
    index >= folders.length && assets[index - folders.length] ? [assets[index - folders.length]] : []),
  (selected, mode) => {
    selectionAnchor.current = selected.at(-1)?.id;
    onSelect(selected, mode);
  }, results, layout, count, thumb);
  const isSelected = (id: string) => marquee.preview ? marquee.preview.ids.has(id) : selection.has(id);
  const [focused, setFocused] = useState<string>();
  const [dragged, setDragged] = useState<string>();
  const tabFocus = useRef<{ index: number; backwards: boolean } | undefined>(undefined);
  const located = useRef<typeof location>(undefined);
  const highlightAnimation = useRef<Animation | undefined>(undefined);
  const rowAt = (index: number) => scrollRef.current?.querySelector<HTMLElement>('[data-entry-index="' + index + '"]');
  const keyAt = (index: number) => index < folders.length ? 'folder:' + folders[index] : 'asset:' + assets[index - folders.length].id;
  function indexOf(key?: string) {
    if (!key) return -1;
    if (key.startsWith('folder:')) return folders.indexOf(key.slice(7));
    const id = key.slice(6);
    const index = assets.findIndex(asset => asset.id === id);
    return index < 0 ? -1 : folders.length + index;
  }
  const parts = slices(count, [indexOf(focused), indexOf(dragged), tabFocus.current?.index ?? -1]);

  function entryAt(target: EventTarget | null) {
    return target instanceof Element ? target.closest<HTMLElement>('[data-entry-index]') : null;
  }
  function focusStops(row: HTMLElement) {
    const children = [...row.querySelectorAll<HTMLElement>('button:not(:disabled), [tabindex="0"]')];
    return row.tabIndex >= 0 ? [row, ...children] : children;
  }
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (!windowed || event.key !== 'Tab' || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    const item = entryAt(event.target);
    if (!item) return;
    const backwards = event.shiftKey;
    const stops = focusStops(item);
    const index = Number(item.dataset.entryIndex) + (backwards ? -1 : 1);
    if (event.target !== (backwards ? stops[0] : stops.at(-1)) || index < 0 || index >= count || rowAt(index)) return;
    event.preventDefault();
    tabFocus.current = { index, backwards };
    scrollTo(index, false);
  }
  useLayoutEffect(() => {
    const next = tabFocus.current;
    if (!next) return;
    const item = rowAt(next.index);
    if (!item) return;
    tabFocus.current = undefined;
    const targets = focusStops(item);
    (next.backwards ? targets.at(-1) : targets[0])?.focus({ preventScroll: true });
  });

  useLayoutEffect(() => {
    if (!location || located.current === location) return;
    const index = indexOf('asset:' + location.id);
    if (index < 0) return;
    const item = rowAt(index);
    if (!item) { scrollTo(index, true); return; }
    located.current = location;
    selectionAnchor.current = location.id;
    item.scrollIntoView({ block: 'center', inline: 'nearest' });
    (item.querySelector<HTMLElement>('.asset-list-name') ?? item).focus({ preventScroll: true });
    const highlight = { backgroundColor: 'var(--action-selected)', boxShadow: 'inset 0 0 0 2px var(--selection-accent)' };
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    highlightAnimation.current?.cancel();
    highlightAnimation.current = item.animate(reducedMotion ? [highlight, highlight] : [{ ...highlight, offset: .25 }], 800);
  });
  useEffect(() => () => highlightAnimation.current?.cancel(), []);

  function mountedRows(render: (index: number) => ReactNode, space: (height: number, key: number) => ReactNode) {
    return parts.flatMap((part, key) => 'space' in part ? [space(part.space, key)]
      : Array.from({ length: part.end - part.start }, (_, offset) => render(part.start + offset)));
  }

  const entry = (index: number) => ({ 'data-entry-index': index, 'data-entry-key': keyAt(index) });

  function dragAsset(item: Asset, event: DragEvent) {
    const references = selection.size > 1 && selection.has(item.id) ? [...selection.values()]
      : [{ assetId: item.id, versionId: item.latest.id }];
    event.dataTransfer.effectAllowed = 'copyMove';
    event.dataTransfer.setData(assetDragMime, JSON.stringify(references));
  }

  function pickAsset(item: Asset, event: MouseEvent) {
    const additive = event.ctrlKey || event.metaKey;
    if (event.shiftKey) {
      const index = assets.findIndex(asset => asset.id === item.id);
      const anchor = selection.size ? assets.findIndex(asset => asset.id === selectionAnchor.current) : -1;
      const start = anchor < 0 ? index : anchor;
      if (anchor < 0) selectionAnchor.current = item.id;
      onSelect(assets.slice(Math.min(start, index), Math.max(start, index) + 1), additive ? 'add' : 'replace');
      return;
    }
    selectionAnchor.current = item.id;
    if (additive) onSelect([item], 'toggle');
    else if (event.detail < 2) onPick(item, event.detail === 0);
  }

  function selectionButton(item: Asset, className: string) {
    const selected = isSelected(item.id);
    const label = uiText(selected ? '取消选择 ' : '选择 ') + item.latest.filename;
    return <button type="button" className={className} aria-label={label} title={label} aria-pressed={selected}
      onDoubleClick={event => event.stopPropagation()} onClick={event => {
        event.stopPropagation();
        selectionAnchor.current = item.id;
        onSelect([item], 'toggle');
      }}>{selected && <Icon name="check" />}</button>;
  }

  function clearOnBackground(event: MouseEvent<HTMLDivElement>) {
    if (event.target === event.currentTarget) {
      selectionAnchor.current = undefined;
      onClearSelection();
    }
  }

  function folderActivation(path: string) {
    return {
      title: path + uiText(" · 双击打开"),
      onPointerDown: (event: PointerEvent<HTMLElement>) => { folderPointerType.current = event.pointerType; },
      onClick: (event: MouseEvent<HTMLElement>) => {
        const pointerType = 'pointerType' in event.nativeEvent ? event.nativeEvent.pointerType : folderPointerType.current;
        folderPointerType.current = '';
        if (event.detail === 0 || pointerType === 'touch') onOpenFolder(path);
      },
      onDoubleClick: () => onOpenFolder(path),
    };
  }

  return <>
    <SearchEdgePulse className="library-search-pulse" searching={Boolean(searchPulseKey) && loadingResults} />
    <div className="asset-scroll" ref={scrollRef} data-search-results={searchRevealKey !== undefined || undefined}
      {...marquee.handlers} data-marquee={marquee.preview ? 'true' : undefined}
      data-windowed={windowed || undefined}
      style={{ '--thumb': thumb + 'px' } as CSSProperties} onClick={clearOnBackground}
      onFocusCapture={windowed ? event => setFocused(entryAt(event.target)?.dataset.entryKey) : undefined}
      onBlurCapture={windowed ? event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(undefined);
      } : undefined}
      onDragStartCapture={windowed ? event => setDragged(entryAt(event.target)?.dataset.entryKey) : undefined}
      onDragEndCapture={windowed ? () => setDragged(undefined) : undefined}
      onContextMenu={event => onContext(event, { folder: folder ?? '', background: true })} onKeyDown={event => {
      navigate(event);
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
        event.preventDefault();
        onSelect(results, 'replace');
      }
    }}>
      {layout === 'list' ? <table className="asset-table" data-current-files={!versioned || undefined}
        data-windowed={windowed || undefined} aria-rowcount={windowed ? count + 1 : undefined}>
        <thead><tr><th>{uiText("名称")}</th><th>{uiText("格式")}</th>{versioned && <><th>{uiText("版本")}</th><th>{uiText("状态")}</th></>}<th>{uiText("负责人")}</th></tr></thead>
        <tbody ref={setCollection}>
          {mountedRows(index => {
            const rowIndex = windowed ? index + 2 : undefined;
            if (index < folders.length) {
              const path = folders[index];
              return <tr key={keyAt(index)} {...entry(index)} aria-rowindex={rowIndex} className="folder-list-row"
                onContextMenu={event => onContext(event, { folder: path })} {...folderActivation(path)} {...folderDropHandlers(path, onFolderDrop)}>
                <td><div className="asset-list-controls">
                  <span className="asset-list-selection-spacer" aria-hidden="true" />
                  <button className="plain asset-list-name folder-list-button" type="button" aria-haspopup="menu">
                    <span className="table-thumb"><Icon name="folder" /></span><span className="truncate">{path.split('/').at(-1)}</span>
                  </button>
                </div></td>
                <td colSpan={versioned ? 4 : 2} />
              </tr>;
            }
            const item = assets[index - folders.length];
            return <AssetDragSource tag="tr" key={keyAt(index)} {...entry(index)} aria-rowindex={rowIndex}
              asset={item} actions={fileDrag} data-asset={item.id} data-active={isSelected(item.id)}
              onContextMenu={event => onContext(event, { asset: item })}
              onDragStart={event => dragAsset(item, event)}
              onClick={event => pickAsset(item, event)} onDoubleClick={event => {
                if (!event.shiftKey && !event.ctrlKey && !event.metaKey) onPick(item, true);
              }}>
              <td><div className="asset-list-controls">{selectionButton(item, 'asset-selection')}
                <button className="plain asset-list-name" aria-haspopup="menu" onClick={event => {
                  event.stopPropagation(); pickAsset(item, event);
                }}><span className="table-thumb"><MediaThumbnail version={item.latest} asset={item} /><FileStatusIcon asset={item} marks={fileMarks} cloud={cloudMarks}/></span><span className="truncate" title={item.latest.filename}>{item.latest.filename}</span></button>
              </div></td>
              <td>{mimeNames[item.latest.mime]}</td>
              {versioned && <><td><small className="asset-version-number">V{item.latest.ordinal}</small></td><td><span className="badge">{assetStateLabel(item.latest)}</span></td></>}
              <td className="truncate" title={item.latest.author}>{item.latest.author}</td>
            </AssetDragSource>;
          }, (height, key) => <tr aria-hidden="true" key={'space:' + key} className="asset-row-space" style={{ height }} />)}
        </tbody>
      </table> : <div className="asset-gallery" ref={setCollection} data-windowed={windowed || undefined} onClick={clearOnBackground}>
        {mountedRows(index => {
          if (index < folders.length) {
            const path = folders[index], name = path.split('/').at(-1);
            return <button className="folder-card" key={keyAt(index)} {...entry(index)} type="button"
              aria-label={uiText("打开文件夹 ") + name} aria-haspopup="menu"
              onContextMenu={event => onContext(event, { folder: path })} {...folderActivation(path)} {...folderDropHandlers(path, onFolderDrop)}>
              <span className="thumbnail"><Icon name="folder" /></span>
              <span className="asset-card-title"><strong className="truncate">{name}</strong><span className="asset-caption-meta"><small>{uiText("文件夹")}</small></span></span>
            </button>;
          }
          const item = assets[index - folders.length];
          const marked = favorites.has(item.id), selected = isSelected(item.id);
          return <AssetDragSource tag="article" className="asset-card" key={keyAt(index)} {...entry(index)}
            asset={item} actions={fileDrag} data-asset={item.id} data-active={selected} tabIndex={0} aria-label={item.latest.filename}
            onContextMenu={event => onContext(event, { asset: item })}
            onDragStart={event => dragAsset(item, event)}
            onClick={event => pickAsset(item, event)} onDoubleClick={event => {
              if (!event.shiftKey && !event.ctrlKey && !event.metaKey) onPick(item, true);
            }} onKeyDown={event => {
              if (event.target !== event.currentTarget) return;
              if (event.key === 'Enter') { event.preventDefault(); onPick(item, true); }
              if (event.key === ' ') { event.preventDefault(); selectionAnchor.current = item.id; onSelect([item], 'toggle'); }
            }}>
            <div className="thumbnail checker"><MediaThumbnail version={item.latest} asset={item} />
              <small className="thumb-format">{mimeNames[item.latest.mime]}</small>
              <FileStatusIcon asset={item} marks={fileMarks} cloud={cloudMarks}/>
              {selectionButton(item, 'asset-selection thumb-selection')}
              <div className="card-actions">
                <button className="plain-icon" data-marked={marked} aria-pressed={marked} aria-label={marked ? uiText("取消收藏") : uiText("收藏")}
                  onDoubleClick={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); onFavorite(item.id); }}><Icon name="bookmark" /></button>
              </div>
            </div>
            <div className="asset-card-title"><strong className="truncate" title={item.latest.filename}>{item.latest.filename}</strong>
              <div className="asset-caption-meta"><small>{mediaKind(item.latest.mime) === 'image' ? `${item.latest.width} × ${item.latest.height}` : uiText(mediaLabels[mediaKind(item.latest.mime) ?? 'image'])}</small>
                {versioned && <small className="asset-version-number">V{item.latest.ordinal}</small>}
                {versioned && <i className="status-dot" data-state={assetState(item.latest)} title={assetStateLabel(item.latest)} />}</div>
            </div>
          </AssetDragSource>;
        }, (height, key) => <div aria-hidden="true" key={'space:' + key} className="asset-row-space" style={{ height }} />)}
      </div>}
      {emptyMessage && <p className="empty-note">{emptyMessage}</p>}
      {searchFeedback}
      {marquee.preview && <div className="asset-marquee" aria-hidden="true"
        style={{ left: marquee.preview.rect.left, top: marquee.preview.rect.top,
          width: marquee.preview.rect.right - marquee.preview.rect.left, height: marquee.preview.rect.bottom - marquee.preview.rect.top }} />}
    </div>
  </>;
});
