import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, MouseEvent, PointerEvent, Ref } from 'react';
import type { Asset, Gallery, Tag, Version } from '../shared/contracts.ts';
import { api } from './api.ts';
import { ColorFilter, toRgb } from './color-filter.tsx';
import { Icon, ToolPopover } from './workspace-chrome.tsx';
import type { IconName } from './workspace-chrome.tsx';

export type AssetScope = 'all' | 'favorites' | 'recent';
export type AssetLayout = 'grid' | 'list';
export const scopeNames = { all: '全部资源', favorites: '我的收藏', recent: '最近添加' };
const scopeIcons: Record<AssetScope, IconName> = { all: 'grid', favorites: 'bookmark', recent: 'clock' };
const mimeNames: Record<string, string> = { 'image/png': 'PNG', 'image/jpeg': 'JPEG', 'image/webp': 'WebP' };
const states = { draft: '草稿', published: '已入库', pending: '待评审', changes: '待修改' } as const;
export const assetState = (v: Version) => v.reviewState === 'pending' || v.reviewState === 'changes' ? v.reviewState : v.state;
export const assetStateLabel = (v: Version) => states[assetState(v)];

const sizeFields = { minWidth: '最小宽度', maxWidth: '最大宽度', minHeight: '最小高度', maxHeight: '最大高度' };
const filterNames = { color: '颜色', tags: '标签', size: '尺寸', comment: '批注', link: '链接', date: '日期', type: '类型', format: '格式', status: '状态' };
type FilterName = keyof typeof filterNames;
const choices: Record<Exclude<FilterName, 'color' | 'tags' | 'size'>, Readonly<Record<string, string>>> = {
  comment: { with: '有批注', without: '无批注' },
  link: { with: '来自交付包', without: '无交付来源' },
  date: { '1': '过去 24 小时', '7': '最近七天', '30': '最近一个月', '90': '最近 90 天' },
  type: { alpha: '带透明通道', opaque: '无透明通道' },
  format: mimeNames,
  status: states,
};
export interface AssetFilters {
  color: string;
  tags: string[];
  size: Partial<Record<keyof typeof sizeFields, number>>;
  comment: string;
  link: string;
  date: string;
  type: string;
  format: string;
  status: string;
}
export const blankFilters: AssetFilters = { color: '', tags: [], size: {}, comment: '', link: '', date: '', type: '', format: '', status: '' };
const filterKeys = Object.keys(filterNames) as FilterName[];
const isActive = (filters: AssetFilters, key: FilterName) =>
  key === 'tags' ? filters.tags.length > 0 : key === 'size' ? Object.keys(filters.size).length > 0 : Boolean(filters[key]);
export function hasAssetFilters(filters: AssetFilters) { return filterKeys.some(key => isActive(filters, key)); }

export function matchesAsset(item: Asset, filters: AssetFilters, term: string) {
  const { width, height, alpha, mime, source } = item.latest;
  const { minWidth = 0, maxWidth = Infinity, minHeight = 0, maxHeight = Infinity } = filters.size;
  return (!filters.format || mime === filters.format)
    && (!filters.status || assetState(item.latest) === filters.status)
    && (!filters.type || alpha === (filters.type === 'alpha'))
    && (!filters.comment || (item.commentCount > 0) === (filters.comment === 'with'))
    && (!filters.link || Boolean(source) === (filters.link === 'with'))
    && (!filters.date || Date.parse(item.updatedAt) >= Date.now() - Number(filters.date) * 86400000)
    && width >= minWidth && width <= maxWidth && height >= minHeight && height <= maxHeight
    && filters.tags.every(id => item.tags.some(tag => tag.id === id))
    && (!term || [item.name, item.latest.filename, item.description, ...item.tags.map(tag => tag.name)].some(value => value.toLowerCase().includes(term)));
}

export function useColorFilter(candidates: Asset[], color: string, concurrency: number) {
  const cache = useRef(new Map<string, string[]>());
  const [batch, setBatch] = useState<{ items: Asset[]; color: string; rows: Asset[]; failures: number }>();

  useEffect(() => {
    if (!color) return;
    const request = new AbortController();
    const target = toRgb(color);
    let cursor = 0, failures = 0;
    const matches = new Set<string>();
    async function scan() {
      while (cursor < candidates.length && !request.signal.aborted) {
        const item = candidates[cursor++];
        try {
          const { sha256, fileUrl } = item.latest;
          let colors = cache.current.get(sha256);
          if (!colors) {
            colors = await api<string[]>(fileUrl.slice('/api'.length).replace(/\/file$/, '/palette'), { signal: request.signal });
            cache.current.set(sha256, colors);
          }
          if (colors.some(hex => toRgb(hex).reduce((sum, value, index) => sum + (value - target[index]) ** 2, 0) <= 72 ** 2)) matches.add(item.id);
        } catch {
          if (!request.signal.aborted) failures++;
        }
      }
    }
    void Promise.all(Array.from({ length: Math.min(candidates.length, concurrency) }, scan)).then(() => {
      if (!request.signal.aborted) setBatch({ items: candidates, color, rows: candidates.filter(item => matches.has(item.id)), failures });
    });
    return () => request.abort();
  }, [candidates, color, concurrency]);

  if (!color) return { rows: candidates, pending: false, failures: 0 };
  if (batch?.items === candidates && batch.color === color) return { rows: batch.rows, pending: false, failures: batch.failures };
  return { rows: [], pending: true, failures: 0 };
}

interface DirectoryProps {
  gallery: Gallery;
  favorites: number;
  recent: number;
  scope: AssetScope;
  folder: string | null;
  enabled: boolean;
  busy: boolean;
  onScope(scope: AssetScope): void;
  onFolder(path: string): void;
  onImport(): void;
  onImportPackage(): void;
  onFolderAdd(): void;
  onTagAdd(): void;
  onTag(id: string): void;
  onClose(): void;
}

export function AssetDirectory({ gallery, favorites, recent, scope, folder, enabled, busy, onScope, onFolder, onImport,
  onImportPackage, onFolderAdd, onTagAdd, onTag, onClose }: DirectoryProps) {
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  const folders = new Map<string, string[]>();
  const counts = new Map<string, number>();
  for (const item of gallery.folders) {
    if (!item) continue;
    const parent = item.split('/').slice(0, -1).join('/');
    const siblings = folders.get(parent);
    if (siblings) siblings.push(item);
    else folders.set(parent, [item]);
  }
  for (const asset of gallery.assets) {
    const parts = asset.folder ? asset.folder.split('/') : [];
    for (let count = 0; count <= parts.length; count++) {
      const ancestor = parts.slice(0, count).join('/');
      counts.set(ancestor, (counts.get(ancestor) ?? 0) + 1);
    }
  }
  const navCounts = { all: gallery.assets.length, favorites, recent };
  function branch(path: string, depth: number) {
    const name = path.split('/').at(-1) || '项目根目录';
    const children = folders.get(path) ?? [];
    const isClosed = closed[path] ?? (depth >= 2);
    return <div key={path}>
      <div className="directory-row" data-active={scope === 'all' && folder === path} style={{ '--depth': depth } as CSSProperties}>
        {children.length > 0 ? <button className="directory-chevron" type="button" aria-expanded={!isClosed}
          aria-label={(isClosed ? '展开 ' : '收起 ') + name} onClick={() => setClosed({ ...closed, [path]: !isClosed })}><Icon name="down" /></button>
          : <span className="directory-chevron" />}
        <button className="directory-select" aria-current={scope === 'all' && folder === path ? 'true' : undefined}
          title={path || name} onClick={() => onFolder(path)}><Icon name="folder" /><span className="truncate">{name}</span><small>{counts.get(path) ?? 0}</small></button>
      </div>
      {children.length > 0 && <div className="directory-branch" data-expanded={!isClosed} inert={isClosed}>
        <div>{children.map(child => branch(child, depth + 1))}</div>
      </div>}
    </div>;
  }
  return <div className="directory-content">
    <header className="directory-drawer-heading pane-heading"><strong>资产库目录</strong>
      <button className="plain-icon edge" aria-label="关闭目录" onClick={onClose}><Icon name="close" /></button></header>
    {enabled && <div className="asset-actions">
      <button className="primary" disabled={busy} onClick={onImport}><Icon name="upload" />导入素材</button>
      <ToolPopover label="" title="更多导入方式" icon="down">{close =>
        <button disabled={busy} onClick={() => { close(); onImportPackage(); }}><Icon name="box" />导入交付 ZIP</button>
      }</ToolPopover>
    </div>}
    <div className="directory-scopes">
      {(Object.keys(scopeNames) as AssetScope[]).map(item => <button className="directory-scope" key={item}
        data-active={scope === item && folder === null} onClick={() => onScope(item)}>
        <Icon name={scopeIcons[item]} /><span>{scopeNames[item]}</span><small>{navCounts[item]}</small>
      </button>)}
    </div>
    <header className="directory-title"><strong>资产库目录</strong>{enabled && <button className="plain-icon" aria-label="新建文件夹" title="新建文件夹" onClick={onFolderAdd}><Icon name="plus" /></button>}</header>
    <div className="directory-tree">{branch('', 0)}</div>
    <details className="directory-tags disclosure">
      <summary>标签与整理</summary>
      <div className="tag-list">{gallery.tags.map(tag => <button key={tag.id} onClick={() => onTag(tag.id)}>{tag.name}</button>)}
        {enabled && <button onClick={onTagAdd}>＋ 新建标签</button>}</div>
    </details>
  </div>;
}

interface BrowserProps {
  scope: AssetScope;
  folder: string | null;
  folders: string[];
  selection?: string;
  assets: Asset[];
  pending: boolean;
  failures: number;
  tags: Tag[];
  query: string;
  clearQuery(): void;
  filters: AssetFilters;
  onFilters(next: AssetFilters): void;
  favorites: string[];
  onFavorite(id: string): void;
  onOpenFolder(path: string): void;
  onPick(asset: Asset, large?: boolean): void;
  onClearSelection(): void;
  layout: AssetLayout;
  onLayout(layout: AssetLayout): void;
  thumb: number;
  onThumb(thumb: number): void;
  scrollRef: Ref<HTMLDivElement>;
}

export function AssetBrowser({ scope, folder, folders, selection, assets, pending, failures, tags, query, clearQuery, filters, onFilters,
  favorites, onFavorite, onOpenFolder, onPick, onClearSelection, layout, onLayout, thumb, onThumb, scrollRef }: BrowserProps) {
  const folderPointerType = useRef('');
  const active = filterKeys.filter(key => isActive(filters, key));
  const parts = folder ? folder.split('/') : [];
  const breadcrumbs = folder === null ? [{ path: '', name: scopeNames[scope] }] : [
    { path: '', name: '项目根目录' },
    ...parts.map((name, index) => ({ name, path: parts.slice(0, index + 1).join('/') })),
  ];

  function filterChip(key: string, label: string, removalLabel: string, remove: () => void, color?: string) {
    return <button key={key} type="button" className="filter-chip" aria-label={removalLabel} title={removalLabel} onClick={remove}>
      {color && <span className="filter-swatch" style={{ background: color }} />}
      <span>{label}</span><Icon name="close" />
    </button>;
  }

  function selectedChips(key: FilterName) {
    if (key === 'tags') return filters.tags.map(id => {
      const name = tags.find(tag => tag.id === id)?.name ?? '已删除的标签';
      return filterChip('tag-' + id, name, '清除标签 ' + name,
        () => onFilters({ ...filters, tags: filters.tags.filter(item => item !== id) }));
    });
    if (key === 'size') return (Object.keys(sizeFields) as Array<keyof typeof sizeFields>).flatMap(field => {
      const value = filters.size[field];
      if (value === undefined) return [];
      return filterChip(field, `${sizeFields[field]} · ${value} px`, '清除' + sizeFields[field], () => {
        const size = { ...filters.size };
        delete size[field];
        onFilters({ ...filters, size });
      });
    });
    const value = key === 'color' ? filters.color : choices[key][filters[key]] ?? filters[key];
    return filterChip(key, `${filterNames[key]} · ${value}`, '清除' + filterNames[key],
      () => onFilters({ ...filters, [key]: '' }), key === 'color' ? value : undefined);
  }

  function clearOnBackground(event: MouseEvent<HTMLDivElement>) {
    if (event.target === event.currentTarget) onClearSelection();
  }

  function folderActivation(path: string) {
    return {
      title: path + ' · 双击打开',
      onPointerDown: (event: PointerEvent<HTMLButtonElement>) => { folderPointerType.current = event.pointerType; },
      onClick: (event: MouseEvent<HTMLButtonElement>) => {
        const pointerType = 'pointerType' in event.nativeEvent ? event.nativeEvent.pointerType : folderPointerType.current;
        folderPointerType.current = '';
        if (event.detail === 0 || pointerType === 'touch') onOpenFolder(path);
      },
      onDoubleClick: () => onOpenFolder(path),
    };
  }

  function control(key: FilterName, close: () => void, open: boolean) {
    if (key === 'color') return open && <ColorFilter initialColor={filters.color || '#7aa7ed'} apply={color => {
      onFilters({ ...filters, color }); close();
    }} />;
    if (key === 'tags') return <div className="filter-options">
      {tags.map(tag => <label key={tag.id}><input type="checkbox" checked={filters.tags.includes(tag.id)} onChange={event => onFilters({
        ...filters, tags: event.target.checked ? [...filters.tags, tag.id] : filters.tags.filter(id => id !== tag.id),
      })} />{tag.name}</label>)}
      {tags.length === 0 && <small>此项目还没有标签。</small>}
      <button type="button" onClick={close}>完成</button>
    </div>;
    if (key === 'size') return <form className="filter-form size-fields" onSubmit={event => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const size = Object.fromEntries([...fields].filter(([, value]) => value !== '').map(([name, value]) => [name, Number(value)]));
      onFilters({ ...filters, size }); close();
    }}>{Object.entries(sizeFields).map(([name, label]) => <label key={name}>{label}<input type="number" min="1" max="32768" name={name}
      placeholder="不限" key={filters.size[name as keyof typeof sizeFields] ?? 'all'}
      defaultValue={filters.size[name as keyof typeof sizeFields]} /></label>)}<button type="submit" className="primary">应用</button></form>;
    return <div className="filter-options">{Object.entries({ '': '不限', ...choices[key] }).map(([value, label]) =>
      <button key={value} type="button" data-active={filters[key] === value} onClick={() => { onFilters({ ...filters, [key]: value }); close(); }}>{label}</button>
    )}</div>;
  }

  return <>
    <header className="library-toolbar">
      <div className="library-crumb">
        <nav className="library-path" aria-label="资源目录路径">{breadcrumbs.map(({ path, name }, index) =>
          <span className="library-path-segment" key={path}>
            {index > 0 && <span className="muted" aria-hidden="true">/</span>}
            {index === breadcrumbs.length - 1 ? <strong className="truncate" aria-current="page" title={path || name}>{name}</strong>
              : <button type="button" className="plain truncate" title={path || name} onClick={() => onOpenFolder(path)}>{name}</button>}
          </span>)}</nav>
        <span className="badge">{pending ? '…' : assets.length}</span>
      </div>
      <div className="filterbar" role="group" aria-label="资源筛选">
        {filterKeys.map(key => <ToolPopover key={key} label={filterNames[key]} title={'按' + filterNames[key] + '筛选'}
          selected={isActive(filters, key)} icon={key === 'color' ? 'eye' : undefined}>{(close, open) => control(key, close, open)}</ToolPopover>)}
      </div>
      <div className="library-view"><ToolPopover label="视图" title="资源视图" icon="grid">{close => <>
        <div className="row view-mode">
          <button aria-pressed={layout === 'grid'} onClick={() => { onLayout('grid'); close(); }}><Icon name="grid" />网格</button>
          <button aria-pressed={layout === 'list'} onClick={() => { onLayout('list'); close(); }}><Icon name="list" />列表</button>
        </div>
        <label className="field">缩略图大小<input aria-label="缩略图大小" type="range" min="104" max="272" step="8" value={thumb} onChange={event => onThumb(+event.target.value)} /></label>
      </>}</ToolPopover></div>
    </header>
    {(active.length > 0 || query.trim()) && <div className="selected-filters" role="group" aria-label="已选筛选条件">
      {active.flatMap(selectedChips)}
      {query.trim() && filterChip('query', '搜索 · ' + query.trim(), '清除搜索', clearQuery)}
      <button className="clear-filters" onClick={() => { onFilters(blankFilters); clearQuery(); }}>清空筛选</button>
    </div>}
    {pending && <p className="empty-note" role="status">正在匹配主色…</p>}
    {failures > 0 && <p className="empty-note" role="status">{failures} 项素材暂时无法读取主色。</p>}
    <div className="asset-scroll" ref={scrollRef} onClick={clearOnBackground}>
      {layout === 'list' ? <table className="asset-table">
        <thead><tr><th>名称</th><th>格式</th><th>版本</th><th>状态</th><th>负责人</th></tr></thead>
        <tbody>
          {folders.map(path => <tr key={path}><td colSpan={5}><button className="plain folder-list-button" type="button" {...folderActivation(path)}>
            <Icon name="folder" />{path.split('/').at(-1)}
          </button></td></tr>)}
          {assets.map(item => <tr key={item.id} data-active={selection === item.id} onClick={() => onPick(item)} onDoubleClick={() => onPick(item, true)}>
            <td><button className="plain asset-list-name" onClick={event => {
              event.stopPropagation(); onPick(item, event.detail === 0);
            }}><span className="table-thumb"><img src={item.latest.fileUrl} alt="" loading="lazy" /></span><span className="truncate">{item.name}</span></button></td>
            <td>{mimeNames[item.latest.mime]}</td><td>V{item.latest.ordinal}</td><td><span className="badge">{assetStateLabel(item.latest)}</span></td>
            <td className="truncate" title={item.latest.author}>{item.latest.author}</td>
          </tr>)}
        </tbody>
      </table> : <div className="asset-gallery" style={{ '--thumb': thumb + 'px' } as CSSProperties} onClick={clearOnBackground}>
        {folders.map(path => {
          const name = path.split('/').at(-1);
          return <button className="folder-card" key={path} type="button" aria-label={'打开文件夹 ' + name} {...folderActivation(path)}>
            <span className="thumbnail"><Icon name="folder" /></span>
            <span className="asset-card-title"><strong className="truncate">{name}</strong><span className="asset-caption-meta"><small>文件夹</small></span></span>
          </button>;
        })}
        {assets.map(item => {
          const marked = favorites.includes(item.id), selected = item.id === selection;
          return <article className="asset-card" key={item.id} data-asset={item.id} data-active={selected} tabIndex={0} aria-label={item.name}
            draggable onDragStart={event => event.dataTransfer.setData('application/x-gamesparker-ref', JSON.stringify({ assetId: item.id, versionId: item.latest.id }))}
            onClick={() => onPick(item)} onDoubleClick={() => onPick(item, true)} onKeyDown={event => {
              if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); onPick(item, true); }
            }}>
            <div className="thumbnail checker"><img src={item.latest.fileUrl} alt="" loading="lazy" draggable={false} />
              <small className="thumb-format">{mimeNames[item.latest.mime]}</small><small className="thumb-version">V{item.latest.ordinal}</small>
              {selected && <button type="button" className="thumb-selection" aria-label="取消选择" title="取消选择"
                onClick={event => { event.stopPropagation(); onClearSelection(); }}><Icon name="check" /></button>}
              <div className="card-actions">
                <button className="plain-icon" data-marked={marked} aria-pressed={marked} aria-label={marked ? '取消收藏' : '收藏'}
                  onDoubleClick={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); onFavorite(item.id); }}><Icon name="bookmark" /></button>
                <button className="plain-icon" aria-label="大图预览" onDoubleClick={event => event.stopPropagation()}
                  onClick={event => { event.stopPropagation(); onPick(item, true); }}><Icon name="eye" /></button>
              </div>
            </div>
            <div className="asset-card-title"><strong className="truncate" title={item.name}>{item.name}</strong>
              <div className="asset-caption-meta"><small>{item.latest.width} × {item.latest.height}</small>
                <i className="status-dot" data-state={assetState(item.latest)} title={assetStateLabel(item.latest)} /></div>
            </div>
          </article>;
        })}
      </div>}
      {!pending && !assets.length && !folders.length && <p className="empty-note">{active.length || query.trim() ? '没有找到匹配的素材。'
        : scope === 'favorites' ? '还没有收藏的素材。' : '将 PNG、JPEG 或 WebP 拖到这里，或点击导入素材。'}</p>}
    </div>
  </>;
}
