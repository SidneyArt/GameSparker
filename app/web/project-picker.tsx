import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { ButtonHTMLAttributes } from 'react';
import type { Project, ProjectHost } from '../shared/contracts.ts';
import { ContextMenu } from './asset-context-menu.tsx';
import type { MenuPosition } from './asset-context-menu.tsx';
import type { HostCheck } from './host-management.tsx';
import { findProjectHost, projectHostId, visibleProjects } from './project-hosts.ts';
import type { ProjectHostEntry, ProjectListPreferences } from './project-hosts.ts';
import { Icon } from './workspace-chrome.tsx';
import './project-picker.css';

interface PickerProps {
  projects: Project[];
  currentId: string;
  hosts: ProjectHostEntry[];
  preferences: ProjectListPreferences;
  hostChecks?: Readonly<Record<string, HostCheck>>;
  onPreferences(preferences: ProjectListPreferences): void;
  choose(id: string): void;
  configureProject?(item: Project): void;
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

export function useProjectContextMenu(configureProject?: (item: Project) => void) {
  const [request, setRequest] = useState<MenuPosition & { project: Project }>();
  function projectMenuTrigger(project: Project): ButtonHTMLAttributes<HTMLButtonElement> | undefined {
    if (!configureProject || project.role !== 'owner') return;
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
  const projectMenu = request && configureProject && <ContextMenu name={request.project.name} className="project-context-menu"
    request={request} onClose={() => setRequest(current => current === request ? undefined : current)}
    items={[{ label: '工程设置', icon: 'settings', run: () => configureProject(request.project) }]} />;
  return { projectMenu, projectMenuTrigger };
}

export function ProjectPicker({ projects, currentId, hosts, preferences, hostChecks, onPreferences, choose, configureProject }: PickerProps) {
  const [search, setSearch] = useState('');
  const { projectMenu, projectMenuTrigger } = useProjectContextMenu(configureProject);
  const query = search.trim().normalize('NFC').toLowerCase();
  const known = new Map(hosts.map(item => [item.id, item]));
  const selected = Boolean(preferences.hostIds.length || preferences.projectIds.length);
  const hostOf = (project: Project) => findProjectHost(hosts, projectHostId(project.location?.host));
  const matches = visibleProjects(projects, preferences, hosts).filter(project => !query || [
    project.name, project.location?.directory ?? '', hostOf(project)?.name ?? '',
    project.location?.host.kind === 'ssh' ? project.location.host.destination : '',
  ].some(value => matchesText(value, query)));
  const groups = Map.groupBy(matches, project => hostOf(project)?.id ?? projectHostId(project.location?.host));
  const scopedProjectChoices = visibleProjects(projects, { ...preferences, projectIds: [] }, hosts);
  const hiddenProjectSelections = preferences.projectIds.filter(id => !scopedProjectChoices.some(item => item.id === id)).length;

  function openRow(item: Project) {
    const current = item.id === currentId;
    return <li key={item.id}>
      <button className="project-picker-row" type="button" {...projectMenuTrigger(item)} aria-current={current ? 'page' : undefined}
        onClick={() => choose(item.id)} title={item.location?.directory || item.name}>
        <Icon name="folder" />
        <span className="project-picker-name">
          <strong className="truncate">{item.name}</strong>
        </span>
        {current && <Icon name="check" className="project-picker-current" />}
      </button>
    </li>;
  }

  return <div className="project-picker-content">
    <label className="project-picker-search">
      <Icon name="search" />
      <input type="search" aria-label="搜索项目" placeholder="搜索项目" value={search}
        onChange={event => setSearch(event.target.value)} />
    </label>
    <div className="project-picker-filters">
      <details className="project-picker-filter">
        <summary>主机{preferences.hostIds.length > 0 && <span>{preferences.hostIds.length}</span>}<Icon name="down" /></summary>
        <div className="project-picker-choices" role="group" aria-label="按主机筛选">
          <button className="project-picker-all" type="button" aria-pressed={!preferences.hostIds.length}
            onClick={() => onPreferences({ ...preferences, hostIds: [] })}>
            所有主机{!preferences.hostIds.length && <Icon name="check" />}
          </button>
          {hosts.map(item => {
            const check = hostChecks?.[item.id];
            return <label className="project-picker-choice" key={item.id}>
              <input type="checkbox" checked={preferences.hostIds.includes(item.id)} aria-label={item.name}
                onChange={() => onPreferences({ ...preferences, hostIds: toggleId(preferences.hostIds, item.id) })} />
              {check && <span className="project-picker-check" data-state={check.state} role="img"
                aria-label={hostCheckLabel[check.state]} title={[hostCheckLabel[check.state], check.detail].filter(Boolean).join(' · ')} />}
              <span className="truncate" title={item.name}>{item.name}</span>
              <small>{item.projectCount}</small>
            </label>;
          })}
        </div>
      </details>
      <details className="project-picker-filter">
        <summary>项目{preferences.projectIds.length > 0 && <span>{preferences.projectIds.length}</span>}<Icon name="down" /></summary>
        <div className="project-picker-choices" role="group" aria-label="按项目筛选">
          <button className="project-picker-all" type="button" aria-pressed={!preferences.projectIds.length}
            onClick={() => onPreferences({ ...preferences, projectIds: [] })}>
            所有项目{!preferences.projectIds.length && <Icon name="check" />}
          </button>
          {scopedProjectChoices.map(item => {
            const hostName = hostOf(item)?.name;
            return <label className="project-picker-choice" key={item.id}>
              <input type="checkbox" checked={preferences.projectIds.includes(item.id)} aria-label={item.name}
                onChange={() => onPreferences({ ...preferences, projectIds: toggleId(preferences.projectIds, item.id) })} />
              <span className="truncate" title={item.name}>{item.name}</span>
              {hostName && <small className="truncate" title={hostName}>{hostName}</small>}
            </label>;
          })}
          {!scopedProjectChoices.length && <small className="project-picker-filter-empty">所选主机没有项目</small>}
          {hiddenProjectSelections > 0 && <small className="project-picker-filter-empty">另有 {hiddenProjectSelections} 个已选项目在其他主机</small>}
        </div>
      </details>
      <label className="project-picker-sort">
        <select aria-label="项目排序" value={preferences.sort} onChange={event => onPreferences({
          ...preferences, sort: event.target.value === 'name' ? 'name' : 'recent',
        })}>
          <option value="recent">最近创建</option>
          <option value="name">按名称</option>
        </select>
      </label>
    </div>
    <div className="project-picker-display">
      {(selected || query) && <button type="button" className="plain" onClick={() => {
        setSearch('');
        onPreferences({ ...preferences, hostIds: [], projectIds: [] });
      }}>清除筛选</button>}
      <small role="status">{matches.length} 个项目</small>
    </div>
    <div className="project-picker-results">
      {!matches.length ? <p className="project-picker-empty">没有匹配的项目</p> : [...groups].map(([id, items]) => {
        const hostName = known.get(id)?.name ?? '服务主机';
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
  const filtered = Boolean(props.preferences.hostIds.length || props.preferences.projectIds.length);
  useLayoutEffect(() => {
    if (open) panel.current?.querySelector('input')?.focus();
  }, [open]);
  function close() { panel.current?.hidePopover(); }
  return <>
    <button type="button" className="plain-icon project-picker-trigger" aria-label="筛选与切换项目"
      aria-expanded={open} aria-controls={id} aria-haspopup="dialog" title="筛选与切换项目" data-filtered={filtered}
      popoverTarget={id} onClick={event => {
        const anchor = event.currentTarget.getBoundingClientRect();
        panel.current?.style.setProperty('--project-picker-top', Math.max(8, anchor.top) + 'px');
        panel.current?.style.setProperty('--project-picker-left', anchor.right + 9 + 'px');
      }}>
      <Icon name="projectFilter" />
    </button>
    <div className="project-picker-popover" id={id} ref={panel} popover="auto" role="dialog" aria-label="筛选与切换项目"
      onToggle={event => {
        if (event.target === event.currentTarget) setOpen(event.newState === 'open');
      }}>
      <header className="project-picker-heading">
        <h2>项目</h2>
        {manageHosts && <button className="plain" type="button" onClick={() => { close(); manageHosts(); }}>
          <Icon name="hosts" />主机管理
        </button>}
        <button className="plain-icon" type="button" aria-label="关闭项目列表" title="关闭项目列表" onClick={close}><Icon name="close" /></button>
      </header>
      {open && <ProjectPicker {...props} choose={id => { close(); props.choose(id); }}
        configureProject={props.configureProject ? item => { close(); props.configureProject?.(item); } : undefined} />}
      {create && <footer className="project-picker-footer">
        <button type="button" className="plain" onClick={() => { close(); create(projectHostForCreation(props.hosts, props.preferences)); }}>
          <Icon name="plus" />新建工程
        </button>
      </footer>}
    </div>
  </>;
}
