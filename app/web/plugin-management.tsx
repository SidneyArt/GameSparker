import { useId, useRef, useState } from 'react';
import { projectRunsOnDesktop } from '../shared/contracts.ts';
import type { BuiltinPluginId, Project } from '../shared/contracts.ts';
import { api, describeError, json } from './api.ts';
import { BlenderSettings, useBlenderHostSettings } from './blender-settings.tsx';
import { builtinPlugins } from './builtin-plugins.ts';
import { uiText } from './language.ts';
import { findProjectHost, projectHostId } from './project-hosts.ts';
import type { ProjectHostEntry } from './project-hosts.ts';
import { Icon } from './workspace-chrome.tsx';
import './plugin-management.css';

const categories = ['全部', ...new Set(builtinPlugins.map(plugin => plugin.category))];

export function PluginManagement({ project: currentProject, host, hosted = false, onHostChanged, updateProject, onSaving }: {
  project?: Project;
  host: ProjectHostEntry;
  hosted?: boolean;
  onHostChanged(): void;
  updateProject(project: Project): void;
  onSaving(value: boolean): void;
}) {
  const projectHostKey = currentProject && (projectRunsOnDesktop(currentProject) ? 'local' : projectHostId(currentProject.location?.host));
  const project = projectHostKey && findProjectHost([host], projectHostKey) ? currentProject : undefined;
  const blender = useBlenderHostSettings(host.id, onHostChanged, onSaving, hosted);
  const blenderStatusId = useId();
  const [view, setView] = useState<'discover' | 'installed'>('discover');
  const [category, setCategory] = useState('全部');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<BuiltinPluginId>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const savingRequest = useRef(false);
  const searchField = useRef<HTMLInputElement>(null);
  const detailTitle = useId();
  const active = builtinPlugins.find(plugin => plugin.id === selected);
  const search = query.trim().toLocaleLowerCase();
  const visible = builtinPlugins.filter(plugin => (category === '全部' || plugin.category === category)
    && [plugin.name, plugin.category, plugin.description, uiText(plugin.category), uiText(plugin.description)]
      .some(value => value.toLocaleLowerCase().includes(search)));
  const enabled = project?.plugins?.blender ?? true;

  async function enableBlender(next: boolean) {
    if (project?.role !== 'owner' || savingRequest.current) return;
    savingRequest.current = true;
    setSaving(true);
    onSaving(true);
    setError('');
    try {
      const updated = await api<Project>(`/projects/${project.id}/settings`, json('PATCH', { plugins: { blender: next } }));
      updateProject(updated);
    } catch (cause) { setError(describeError(cause)); }
    finally { savingRequest.current = false; setSaving(false); onSaving(false); }
  }

  if (active) return <section className="plugin-detail" aria-labelledby={detailTitle}>
    <button type="button" className="plugin-back" disabled={Boolean(blender.action || saving)} autoFocus onClick={() => {
      setSelected(undefined); setError(''); blender.clearFeedback();
      requestAnimationFrame(() => searchField.current?.focus());
    }}>
      <Icon name="arrow" />{uiText('返回插件列表')}
    </button>
    <header className="plugin-detail-heading">
      <span className="plugin-mark"><img className="icon" alt="" src={active.logo} /></span>
      <div className="plugin-detail-copy">
        <div className="plugin-detail-name"><h3 id={detailTitle}>{active.name}</h3><span className="plugin-source">{uiText('内置')}</span></div>
        <p>{uiText(active.description)}</p>
      </div>
    </header>
    <section aria-label={uiText('主机配置')}>
      <h4 className="settings-section-title">{uiText('主机配置')}</h4>
      {hosted && host.host?.kind === 'ssh' && <p className="muted">{uiText('Blender 在网页工作区运行，模型文件保存到 SSH 工程目录。')}</p>}
      <BlenderSettings host={blender} />
    </section>
    {project && <section aria-label={uiText('当前工程')}>
      <h4 className="settings-section-title">{uiText('当前工程')}</h4>
      <div className="settings-group">
        <div className="settings-row">
          <div className="plugin-setting-copy">
            <span>{uiText('在当前工程中启用')}</span>
            <small className="truncate" title={project.name}>{project.name}</small>
          </div>
          <button type="button" role="switch" className="host-provider-switch" aria-label={uiText('在当前工程中启用')}
            aria-checked={enabled} disabled={saving || Boolean(blender.action) || project.role !== 'owner'}
            onClick={() => void enableBlender(!enabled)}><span /></button>
        </div>
        {error && <p role="alert" className="plugin-error">{uiText(error)}</p>}
      </div>
    </section>}
  </section>;

  return <div className="plugin-catalog">
    <div className="plugin-toolbar">
      <div className="plugin-view-switch" role="group" aria-label={uiText('插件视图')}>
        <button type="button" aria-pressed={view === 'discover'} onClick={() => setView('discover')}>{uiText('发现')}</button>
        <button type="button" aria-pressed={view === 'installed'} onClick={() => setView('installed')}>{uiText('已安装')}</button>
      </div>
      <label className="plugin-search"><Icon name="search" />
        <input ref={searchField} type="search" aria-label={uiText('搜索插件')} placeholder={uiText('搜索插件…')} value={query}
          onChange={event => setQuery(event.target.value)} />
      </label>
    </div>
    <div className="plugin-browser">
      <div className="plugin-categories" role="group" aria-label={uiText('插件分类')}>
        {categories.map(item => <button key={item} type="button" aria-pressed={category === item}
          onClick={() => setCategory(item)}>{uiText(item === '全部' ? '全部插件' : item)}</button>)}
      </div>
      {visible.length ? <div className="plugin-grid">
        {visible.map(plugin => <article key={plugin.id} className="plugin-card">
          <header className="plugin-card-heading">
            <span className="plugin-mark"><img className="icon" alt="" src={plugin.logo} /></span>
            <h3>{plugin.name}</h3>
            <button type="button" role="switch" className="host-provider-switch" aria-label={uiText('允许 Agent 在此主机上使用 Blender')}
              aria-describedby={blenderStatusId} aria-checked={Boolean(blender.settings?.enabled)}
              disabled={Boolean(blender.action) || !blender.settings || hosted && !blender.settings.version}
              onClick={() => {
                if (blender.settings) void blender.save(!blender.settings.enabled, blender.settings.executable);
              }}><span /></button>
          </header>
          <p className="plugin-card-description">{uiText(plugin.description)}</p>
          <footer className="plugin-card-meta">
            <span>{uiText(plugin.category)} · {uiText('内置')}</span>
            {view === 'installed' && project &&
              <span className="plugin-project-status" data-enabled={enabled}>{uiText(enabled ? '工程已启用' : '工程已停用')}</span>}
            <button type="button" className="plugin-card-settings" disabled={Boolean(blender.action)}
              onClick={() => { blender.clearFeedback(); setSelected(plugin.id); }}>
              <Icon name="settings" />{uiText('设置')}
            </button>
          </footer>
          <div id={blenderStatusId} className={blender.error ? 'plugin-error' : 'plugin-host-status'}
            role={blender.error ? 'alert' : 'status'}>
            {blender.error ? <>{uiText(blender.error)}
              {blender.settings ? <> {uiText('请在设置中检查 Blender 配置。')}</>
                : <button type="button" onClick={blender.retry}>{uiText('重试')}</button>}</>
              : blender.action ? uiText('正在保存…')
              : blender.unavailable ? uiText(hosted ? '托管工作区未配置 Blender 执行环境。' : '请在 Game Sparker Windows 客户端中配置本机 Blender。')
              : !blender.settings ? uiText('正在读取 Blender 配置…')
              : (hosted || blender.settings.enabled) && !blender.settings.available ? uiText(blender.settings.detail)
              : null}
          </div>
        </article>)}
      </div> : <div className="plugin-empty">
        <p className="muted" role="status">{uiText('找不到符合条件的插件。')}</p>
        <button type="button" onClick={() => { setQuery(''); setCategory('全部'); searchField.current?.focus(); }}>
          {uiText('清空筛选')}
        </button>
      </div>}
    </div>
  </div>;
}
