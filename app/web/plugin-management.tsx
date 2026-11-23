import { useId, useRef, useState } from 'react';
import type { BuiltinPluginId, Project } from '../shared/contracts.ts';
import { api, describeError, json } from './api.ts';
import { builtinPlugins } from './builtin-plugins.ts';
import { uiText } from './language.ts';
import { Icon } from './workspace-chrome.tsx';
import './plugin-management.css';

const categories = ['全部', ...new Set(builtinPlugins.map(plugin => plugin.category))];

export function PluginManagement({ project, hostName, configureHost, updateProject }: {
  project?: Project;
  hostName?: string;
  configureHost(): void;
  updateProject(project: Project): void;
}) {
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
    setError('');
    try {
      const updated = await api<Project>(`/projects/${project.id}/settings`, json('PATCH', { plugins: { blender: next } }));
      updateProject(updated);
    } catch (cause) { setError(describeError(cause)); }
    finally { savingRequest.current = false; setSaving(false); }
  }

  if (active) return <div className="plugin-management">
    <button type="button" className="plugin-back" autoFocus onClick={() => {
      setSelected(undefined); setError('');
      requestAnimationFrame(() => searchField.current?.focus());
    }}>
      <Icon name="arrow" />{uiText('返回插件列表')}
    </button>
    <section className="plugin-detail" aria-labelledby={detailTitle}>
      <header className="plugin-detail-heading">
        <span className="plugin-mark"><Icon name={active.icon} /></span>
        <div><h3 id={detailTitle}>{active.name}</h3><span className="muted">{uiText(active.category)}</span></div>
        <span className="plugin-source">{uiText('内置')}</span>
      </header>
      <p>{uiText(active.description)}</p>
      <div className="plugin-detail-settings">
        {project && <div className="plugin-setting-row">
          <div><strong>{uiText('在当前工程中启用')}</strong><small className="muted" title={project.name}>{project.name}</small></div>
          <button type="button" role="switch" className="host-provider-switch" aria-label={uiText('在当前工程中启用')}
            aria-checked={enabled} disabled={saving || project.role !== 'owner'}
            onClick={() => void enableBlender(!enabled)}><span /></button>
        </div>}
        <div className="plugin-setting-row">
          <div><strong>{uiText('执行主机')}</strong>{hostName && <small className="muted" title={hostName}>{hostName}</small>}</div>
          <button type="button" onClick={configureHost}><Icon name="settings" />{uiText('配置 Blender')}</button>
        </div>
      </div>
      {saving && <small role="status">{uiText('正在保存…')}</small>}
      {error && <p role="alert" className="error">{uiText(error)}</p>}
    </section>
  </div>;

  return <div className="plugin-management">
    <div className="plugin-toolbar">
      <div className="plugin-view-switch" role="group" aria-label={uiText('插件视图')}>
        <button type="button" aria-pressed={view === 'discover'} onClick={() => setView('discover')}>{uiText('发现')}</button>
        <button type="button" aria-pressed={view === 'installed'} onClick={() => setView('installed')}>{uiText('已安装')}</button>
      </div>
      <label className="plugin-search host-manager-search"><Icon name="search" />
        <input ref={searchField} type="search" aria-label={uiText('搜索插件')} placeholder={uiText('搜索插件…')} value={query}
          onChange={event => setQuery(event.target.value)} />
      </label>
    </div>
    <div className="plugin-filters" role="group" aria-label={uiText('插件分类')}>
      {categories.map(item => <button key={item} type="button" aria-pressed={category === item}
        onClick={() => setCategory(item)}>{uiText(item)}</button>)}
    </div>
    {visible.length ? <div className="plugin-grid">
      {visible.map(plugin => <button key={plugin.id} type="button" className="plugin-card" onClick={() => setSelected(plugin.id)}>
        <span className="plugin-mark"><Icon name={plugin.icon} /></span>
        <span className="plugin-card-text"><strong>{plugin.name}</strong>
          <span>{uiText(plugin.description)}</span>
        </span>
        {view === 'installed' && project
          ? <span className="plugin-source" data-enabled={enabled}>{uiText(enabled ? '工程已启用' : '工程已停用')}</span>
          : <span className="plugin-source">{uiText('内置')}</span>}
      </button>)}
    </div> : <p className="plugin-empty muted" role="status">{uiText('找不到符合条件的插件。')}</p>}
  </div>;
}
