import { uiText } from './language.ts';
import { HostLogo } from './host-logo.tsx';
import { createPortal } from 'react-dom';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { ButtonHTMLAttributes } from 'react';
import type { Project, ProjectHost } from '../shared/contracts.ts';
import { ContextMenu } from './asset-context-menu.tsx';
import type { AssetMenuItem, MenuPosition } from './asset-context-menu.tsx';
import type { HostCheck } from './host-management.tsx';
import { findProjectHost, moveProject, orderProjects, projectHostId, projectHostName, visibleProjects } from './project-hosts.ts';
import type { ProjectHostEntry, ProjectListPreferences } from './project-hosts.ts';
import { ProjectIcon } from './project-icon.tsx';
import { Icon, ToolPopover } from './workspace-chrome.tsx';
import './project-picker.css';

interface PickerProps {
  projects: Project[];
  currentId: string;
  hosts: ProjectHostEntry[];
  preferences: ProjectListPreferences;
  hostChecks?: Readonly<Record<string, HostCheck>>;
  localHostname?: string;
  desktopPresentation?: boolean;
  onPreferences(preferences: ProjectListPreferences): void;
  choose(id: string): void;
  configureProject?(item: Project): void;
  changeProjectIcon?(item: Project): void;
  deleteProject?(item: Project): void;
}

const hostCheckLabel = {
  checking: '正在检查连接',
  available: '最近一次检查可连接',
  unreachable: '最近一次检查连接失败',
};
const matchesText = (value: string, query: string) => value.normalize('NFC').toLowerCase().includes(query);
const toggleId = (selected: string[], id: string) => selected.includes(id)
  ? selected.filter(item => item !== id) : [...selected, id];

export function projectHostForCreation(hosts: ProjectHostEntry[], preferences: ProjectListPreferences): ProjectHost | undefined {
  if (preferences.hostIds.length !== 1) return undefined;
  return hosts.find(host => host.id === preferences.hostIds[0])?.host ?? undefined;
}

function useProjectContextMenu({ configureProject, changeProjectIcon, deleteProject, hideProject, desktopPresentation }:
  Pick<PickerProps, 'configureProject' | 'changeProjectIcon' | 'deleteProject' | 'desktopPresentation'> & { hideProject?(item: Project): void }) {
  const [request, setRequest] = useState<MenuPosition & { project: Project }>();
  const canEdit = (project: Project) => project.role === 'owner' && !project.id.startsWith('remote/');
  function projectMenuTrigger(project: Project): ButtonHTMLAttributes<HTMLButtonElement> | undefined {
    if (!desktopPresentation && !hideProject && !(canEdit(project) && (configureProject || changeProjectIcon || deleteProject))) return;
    function open(anchor: HTMLButtonElement, x?: number, y?: number) {
      const bounds = anchor.getBoundingClientRect();
      setRequest({ project, anchor, x: x ?? bounds.left, y: y ?? bounds.bottom });
    }
    return {
      'aria-haspopup': 'menu',
      onContextMenu(event) {
        event.preventDefault();
        open(event.currentTarget, event.clientX || undefined, event.clientY || undefined);
      },
      onKeyDown(event) {
        if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
        event.preventDefault();
        open(event.currentTarget);
      },
    };
  }
  const items: AssetMenuItem[] = [];
  if (request && hideProject) items.push({ label: uiText('从侧栏隐藏'), icon: 'eyeOff', run: () => hideProject(request.project) });
  if (request && (canEdit(request.project) || desktopPresentation)) {
    const writable = canEdit(request.project);
    if (changeProjectIcon || desktopPresentation) items.push({ label: uiText("更换图标"), icon: 'image', disabled: !writable || !changeProjectIcon,
      run: () => changeProjectIcon?.(request.project) });
    if (configureProject || desktopPresentation) items.push({ label: uiText("工程设置"), icon: 'settings', disabled: !writable || !configureProject,
      run: () => configureProject?.(request.project) });
    if (deleteProject || desktopPresentation) items.push({ label: uiText("删除工程"), icon: 'trash', separator: true, destructive: true,
      disabled: !writable || !deleteProject, run: () => deleteProject?.(request.project) });
  }
  const projectMenu = request && items.length > 0 && <ContextMenu name={request.project.name} className="project-context-menu"
    request={request} onClose={() => setRequest(current => current === request ? undefined : current)} items={items} />;
  return { projectMenu, projectMenuTrigger };
}

export function ProjectRail({ projects, currentId, hosts, preferences, onPreferences, choose, ...actions }: PickerProps) {
  const [hover, setHover] = useState<{ project: Project; left: number; top: number }>();
  const { projectMenu, projectMenuTrigger } = useProjectContextMenu({ ...actions, hideProject(item) {
    setHover(undefined);
    onPreferences({ ...preferences, hiddenProjectIds: [...(preferences.hiddenProjectIds ?? []), item.id] });
  } });
  function showTip(project: Project, tile: HTMLElement) {
    const box = tile.getBoundingClientRect();
    setHover({ project, left: box.right + 7, top: Math.min(box.top, window.innerHeight - 64) });
  }
  const tipHost = hover && findProjectHost(hosts, projectHostId(hover.project.location?.host));
  const dragging = useRef<string>(undefined);
  const [dragId, setDragId] = useState<string>();
  const [drop, setDrop] = useState<{ id: string; after: boolean }>();
  const hidden = new Set(preferences.hiddenProjectIds);
  const visible = orderProjects(projects, preferences.order).filter(item => !hidden.has(item.id));
  function reorder(id: string, target: string, after: boolean) {
    onPreferences({ ...preferences, order: moveProject(projects, preferences.order, id, target, after) });
  }
  function endDrag() {
    dragging.current = undefined;
    setDragId(undefined); setDrop(undefined);
  }
  return <>
    <nav className="project-rail" aria-label={uiText("项目")} onScroll={() => setHover(undefined)} onDragLeave={event => {
      if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDrop(undefined);
    }}>
      {visible.map((item, index) => {
        const current = item.id === currentId;
        const host = findProjectHost(hosts, projectHostId(item.location?.host));
        const local = (item.location?.host.kind ?? host?.host?.kind) === 'local';
        const hostLabel = uiText(local ? '本机' : '远程主机');
        const menu = projectMenuTrigger(item);
        return <button key={item.id} type="button" className="project-tile" {...menu} aria-label={item.name} aria-description={hostLabel}
          onPointerEnter={e => { if (e.pointerType === 'mouse' && !dragging.current) showTip(item, e.currentTarget); }}
          onPointerLeave={() => setHover(undefined)} onFocus={e => { if (e.currentTarget.matches(':focus-visible')) showTip(item, e.currentTarget); }}
          onBlur={() => setHover(undefined)}
          aria-current={current ? 'page' : undefined} onClick={() => choose(item.id)} draggable={visible.length > 1}
          aria-keyshortcuts={visible.length > 1 ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
          data-dragging={dragId === item.id || undefined} data-drop={drop?.id === item.id ? drop.after ? 'after' : 'before' : undefined}
          onDragStart={event => {
            setHover(undefined); dragging.current = item.id;
            setDragId(item.id);
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('application/x-gamesparker-project', item.id);
          }}
          onDragEnd={endDrag}
          onDragOver={event => {
            if (!dragging.current || dragging.current === item.id) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
            const box = event.currentTarget.getBoundingClientRect();
            const after = event.clientY >= box.top + box.height / 2;
            if (drop?.id !== item.id || drop.after !== after) setDrop({ id: item.id, after });
          }}
          onDrop={event => {
            const id = dragging.current;
            if (!id || id === item.id) return;
            event.preventDefault();
            const box = event.currentTarget.getBoundingClientRect();
            reorder(id, item.id, event.clientY >= box.top + box.height / 2);
            endDrag();
          }}
          onKeyDown={event => {
            menu?.onKeyDown?.(event);
            if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
            const after = event.key === 'ArrowDown';
            const target = visible[index + (after ? 1 : -1)];
            if (target) { event.preventDefault(); reorder(item.id, target.id, after); }
          }}>
          <ProjectIcon project={item} rail />
          {preferences.showHostIcons !== false && <span className="project-host-badge" aria-hidden="true"><HostLogo host={host} /></span>}
        </button>;
      })}
    </nav>
    {hover && !projectMenu && createPortal(<div className="project-host-tip" role="tooltip" style={{ left: hover.left, top: hover.top }}>
      <strong>{hover.project.name}</strong><span><HostLogo host={tipHost} />{tipHost?.hostname || (tipHost && projectHostName(tipHost)) || uiText('远程主机')}</span>
    </div>, document.body)}
    {projectMenu}
  </>;
}

export function ProjectPicker({ projects, currentId, hosts, preferences, hostChecks, localHostname, onPreferences, choose, ...actions }: PickerProps) {
  const [search, setSearch] = useState('');
  const [checked, setChecked] = useState<string[]>([]);
  const selectAll = useRef<HTMLInputElement>(null);
  const { projectMenu, projectMenuTrigger } = useProjectContextMenu(actions);
  const query = search.trim().normalize('NFC').toLowerCase();
  const known = new Map(hosts.map(item => [item.id, item]));
  const selected = Boolean(preferences.hostIds.length);
  const hiddenProjectIds = preferences.hiddenProjectIds ?? [];
  const nameOf = (host?: ProjectHostEntry) => host
    ? (host.host?.kind === 'local' ? localHostname : host.hostname || hostChecks?.[host.id]?.hostname) || projectHostName(host)
    : uiText('服务主机');
  const hostScope = !selected ? uiText('所有主机') : preferences.hostIds.length === 1 && known.has(preferences.hostIds[0])
    ? nameOf(known.get(preferences.hostIds[0])) : uiText('已选 {0} 台主机', preferences.hostIds.length);
  const hostOf = (project: Project) => findProjectHost(hosts, projectHostId(project.location?.host));
  const matches = visibleProjects(projects, preferences, hosts).filter(project => !query || [
    project.name, project.location?.directory ?? '', nameOf(hostOf(project)), hostOf(project)?.name ?? '',
    project.location?.host.kind === 'ssh' ? project.location.host.destination : '',
  ].some(value => matchesText(value, query)));
  const groups = Map.groupBy(matches, project => hostOf(project)?.id ?? projectHostId(project.location?.host));
  const checkedIds = new Set(checked);
  const selectedProjects = matches.filter(project => checkedIds.has(project.id));
  const allChecked = matches.length > 0 && selectedProjects.length === matches.length;
  const hiddenIds = new Set(hiddenProjectIds);
  const someHidden = selectedProjects.some(project => hiddenIds.has(project.id));
  const someVisible = selectedProjects.some(project => !hiddenIds.has(project.id));
  useLayoutEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = selectedProjects.length > 0 && !allChecked;
  }, [selectedProjects.length, allChecked]);

  function setHosts(hostIds: string[]) {
    setChecked([]);
    onPreferences({ ...preferences, hostIds });
  }

  function setSelectedVisibility(hide: boolean) {
    const ids = new Set(hiddenProjectIds);
    for (const project of selectedProjects) {
      if (hide) ids.add(project.id);
      else ids.delete(project.id);
    }
    onPreferences({ ...preferences, hiddenProjectIds: [...ids] });
  }

  function openRow(item: Project) {
    const current = item.id === currentId;
    const hidden = hiddenIds.has(item.id);
    const visibilityLabel = uiText(hidden ? '在侧栏显示 {0}' : '从侧栏隐藏 {0}', item.name);
    return <li key={item.id} data-checked={checkedIds.has(item.id) || undefined}>
      <label className="project-picker-checkbox">
        <input type="checkbox" aria-label={uiText('选择项目 {0}', item.name)} checked={checkedIds.has(item.id)}
          onChange={() => setChecked(current => toggleId(current, item.id))} />
      </label>
      <button className="project-picker-row" type="button" {...projectMenuTrigger(item)} aria-current={current ? 'page' : undefined}
        onClick={() => choose(item.id)} title={item.location?.directory || item.name}>
        <ProjectIcon project={item} />
        <span className="project-picker-name">
          <strong className="truncate">{item.name}</strong>
        </span>
        {current && <Icon name="check" className="project-picker-current" />}
      </button>
      <button type="button" className="plain-icon project-picker-visibility" data-hidden={hidden}
        title={visibilityLabel} aria-label={visibilityLabel}
        onClick={() => onPreferences({ ...preferences, hiddenProjectIds: toggleId(hiddenProjectIds, item.id) })}>
        <Icon name={hidden ? 'eyeOff' : 'eye'} />
      </button>
    </li>;
  }

  return <div className="project-picker-content">
    <div className="project-picker-toolbar">
      <label className="project-picker-search">
        <Icon name="search" />
        <input type="search" aria-label={uiText("搜索项目")} placeholder={uiText("搜索项目")} value={search}
          onChange={event => { setSearch(event.target.value); setChecked([]); }} />
      </label>
      <ToolPopover label={hostScope} title={uiText('按主机筛选') + ' · ' + hostScope}
        triggerContent={<span className="project-picker-host-label">{uiText('按主机筛选')}</span>}
        icon="hosts" selected={selected} menuWidth={330}>
      {() => <div className="project-picker-choices" role="group" aria-label={uiText("按主机筛选")}>
          <button className="project-picker-all" type="button" aria-pressed={!preferences.hostIds.length}
            onClick={() => setHosts([])}>{uiText("所有主机")}{!preferences.hostIds.length && <Icon name="check" />}
          </button>
          {hosts.map(item => {
            const check = hostChecks?.[item.id];
            const name = nameOf(item);
            return <label className="project-picker-choice" key={item.id}>
              <input type="checkbox" checked={preferences.hostIds.includes(item.id)} aria-label={name}
                onChange={() => setHosts(toggleId(preferences.hostIds, item.id))} />
              {check && <span className="project-picker-check" data-state={check.state} role="img"
                aria-label={uiText(hostCheckLabel[check.state])} title={[uiText(hostCheckLabel[check.state]), check.detail && uiText(check.detail)].filter(Boolean).join(' · ')} />}
              <span className="truncate" title={name}>{name}</span>
              <small>{check?.workspaceError && !item.projectCount ? '—' : item.projectCount}</small>
            </label>;
          })}
      </div>}
      </ToolPopover>
    </div>
    <div className="project-picker-display">
      <small>{uiText('{0} 个项目', matches.length)}</small>
      {(selected || query) && <button type="button" className="plain" onClick={() => {
        setSearch('');
        setHosts([]);
      }}>{uiText("清除筛选")}</button>}
      <label className="project-badge-toggle"><input type="checkbox" checked={preferences.showHostIcons !== false}
        onChange={event => onPreferences({ ...preferences, showHostIcons: event.target.checked })} />{uiText('显示主机图标')}</label>
    </div>
    {matches.length > 0 && <div className="project-picker-bulk" data-has-selection={selectedProjects.length > 0}>
      <div className="project-picker-bulk-selection">
        <label className="project-picker-select-all" title={uiText(selected || query ? '全选筛选结果' : '全选项目')}>
          <input ref={selectAll} type="checkbox" checked={allChecked}
            aria-label={uiText(selected || query ? '全选筛选结果' : '全选项目')}
            onChange={event => setChecked(event.target.checked ? matches.map(project => project.id) : [])} />
          <span>{uiText('全选')}</span>
        </label>
        {selectedProjects.length > 0 && <span className="project-picker-selected-count"
          role="status">{uiText('已选 {0} 项', selectedProjects.length)}</span>}
      </div>
      {selectedProjects.length > 0 &&
        <div className="project-picker-bulk-actions" role="group" aria-label={uiText('所选项目的侧栏显隐')}>
          <button type="button" disabled={!someHidden} onClick={() => setSelectedVisibility(false)}
            aria-label={uiText('在侧栏显示所选项目')} title={uiText('在侧栏显示所选项目')}>
            <Icon name="eye" />{uiText('显示')}
          </button>
          <button type="button" disabled={!someVisible} onClick={() => setSelectedVisibility(true)}
            aria-label={uiText('从侧栏隐藏所选项目')} title={uiText('从侧栏隐藏所选项目')}>
            <Icon name="eyeOff" />{uiText('隐藏')}
          </button>
        </div>}
    </div>}
    <div className="project-picker-results">
      {!matches.length ? <p className="project-picker-empty">{uiText(preferences.hostIds.map(id => hostChecks?.[id]?.workspaceError).find(Boolean) || "没有匹配的项目")}</p> : [...groups].map(([id, items]) => {
        const host = known.get(id);
        const hostName = nameOf(host);
        return <section className="project-picker-group" key={id} aria-label={hostName}>
          <h4 className="truncate" title={hostName}>{hostName}</h4>
          <ul>{items.map(openRow)}</ul>
        </section>;
      })}
    </div>
    {projectMenu}
  </div>;
}

export function ProjectPickerPopover({ create, manageHosts, ...props }: PickerProps & {
  create?: (host?: ProjectHost) => void;
  manageHosts?: () => void;
}) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const [scoped, setScoped] = useState<string[]>();
  const preferences = scoped ? { ...props.preferences, hostIds: scoped } : props.preferences;
  const filtered = Boolean(props.preferences.hostIds.length);
  useLayoutEffect(() => {
    const browse = (event: Event) => {
      setScoped([(event as CustomEvent<string>).detail]);
      if (!panel.current?.matches(':popover-open')) trigger.current?.click();
    };
    window.addEventListener('browse-project-host', browse);
    return () => window.removeEventListener('browse-project-host', browse);
  }, [props.preferences]);
  useLayoutEffect(() => {
    if (open) panel.current?.querySelector('input')?.focus();
  }, [open]);
  function close() { panel.current?.hidePopover(); }
  return <>
    <button ref={trigger} type="button" className="plain-icon project-picker-trigger" aria-label={uiText("筛选与切换项目")}
      aria-expanded={open} aria-controls={id} aria-haspopup="dialog" title={uiText("筛选与切换项目")} data-filtered={filtered}
      popoverTarget={id} onClick={event => {
        const anchor = event.currentTarget.getBoundingClientRect();
        panel.current?.style.setProperty('--project-picker-top', Math.max(8, anchor.top) + 'px');
        panel.current?.style.setProperty('--project-picker-left', anchor.right + 9 + 'px');
      }}>
      <Icon name="projectFilter" />
    </button>
    <div className="project-picker-popover" id={id} ref={panel} popover="auto" role="dialog" aria-label={uiText("筛选与切换项目")}
      onToggle={event => {
        if (event.target !== event.currentTarget) return;
        setOpen(event.newState === 'open');
        if (event.newState === 'closed') setScoped(undefined);
      }}>
      <header className="project-picker-heading">
        <h2>{uiText("项目")}</h2>
        <button className="plain-icon" type="button" aria-label={uiText("关闭项目列表")} title={uiText("关闭项目列表")} onClick={close}><Icon name="close" /></button>
      </header>
      {open && <ProjectPicker key={scoped?.join(',') ?? 'all'} {...props} preferences={preferences} onPreferences={next => {
        if (!scoped) return props.onPreferences(next);
        setScoped(next.hostIds);
        const { hostIds: _scoped, ...nextPreferences } = next;
        props.onPreferences({ ...nextPreferences, hostIds: props.preferences.hostIds });
      }} choose={id => { close(); props.choose(id); }}
        configureProject={props.configureProject ? item => { close(); props.configureProject?.(item); } : undefined}
        changeProjectIcon={props.changeProjectIcon ? item => { close(); props.changeProjectIcon?.(item); } : undefined}
        deleteProject={props.deleteProject ? item => { close(); props.deleteProject?.(item); } : undefined} />}
      {(create || manageHosts || props.desktopPresentation) && <footer className="project-picker-footer">
        {(manageHosts || props.desktopPresentation) && <button className="plain" type="button" disabled={!manageHosts} onClick={() => { close(); manageHosts?.(); }}>
          <Icon name="hosts" />{uiText("主机管理")}</button>}
        {(create || props.desktopPresentation) && <button type="button" className="project-picker-create" disabled={!create}
          onClick={() => { close(); create?.(projectHostForCreation(props.hosts, preferences)); }}>
          <Icon name="plus" />{uiText("新建工程")}</button>}
      </footer>}
    </div>
  </>;
}
