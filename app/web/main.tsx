import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { Project, Setup } from '../shared/contracts.ts';
import { api, describeError, json } from './api.ts';
import { Brand } from './brand.tsx';
import { FirstRun } from './setup.tsx';
import { Workspace } from './workspace.tsx';
import './styles.css';
import './workspace.css';

interface Bootstrap { setup: Setup; projects: Project[]; canCreate: boolean }

function App() {
  const [bootstrap, setBootstrap] = useState<Bootstrap>();
  const [projectId, setProjectId] = useState(localStorage.getItem('gamesparker-project') ?? '');
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const project = bootstrap?.projects.find(item => item.id === projectId) ?? bootstrap?.projects[0];

  function load() {
    setError('');
    void api<Bootstrap>('/bootstrap').then(setBootstrap).catch(cause => setError(describeError(cause)));
  }
  useEffect(load, []);
  function choose(id: string) { setProjectId(id); localStorage.setItem('gamesparker-project', id); }
  async function saveSetup(setup: Setup) {
    const saved = await api<Setup>('/onboarding', json('PUT', setup));
    setBootstrap(previous => previous && { ...previous, setup: saved });
  }
  async function createProject(name: string, tutorial = false) {
    const item = await api<Project>('/projects', json('POST', { name, tutorial }));
    setBootstrap(previous => previous && { ...previous, projects: [item, ...previous.projects.filter(project => project.id !== item.id)] });
    choose(item.id);
  }
  async function finish(setup: Setup, choice: 'sample' | 'blank' | 'skip', name?: string) {
    if (choice === 'sample') await createProject('Tiny Swords · 入门工程', true);
    if (choice === 'blank' && name) await createProject(name);
    await saveSetup(setup);
  }
  function setup() {
    if (bootstrap) void saveSetup({ ...bootstrap.setup, status: 'pending', step: 'welcome' }).catch(cause => setError(describeError(cause)));
  }

  if (!bootstrap) return <main className="splash"><Brand name />{error ? <><p className="error" role="alert">{error}</p><button onClick={load}>重新连接</button></> : <p role="status">正在打开工作区</p>}</main>;
  if (bootstrap.setup.status === 'pending') return <FirstRun setup={bootstrap.setup} save={saveSetup} finish={finish} canCreate={bootstrap.canCreate} />;
  return <>
    {project ? <Workspace key={project.id} project={project} projects={bootstrap.projects} runner={bootstrap.setup.runner} choose={choose}
      create={() => { setName(''); setCreating(true); }} help={setup} canCreate={bootstrap.canCreate} /> :
      <main className="splash"><Brand name /><p>暂无可打开的项目。</p><div className="row">
        {bootstrap.canCreate && <button className="primary" onClick={() => setCreating(true)}>新建工程</button>}<button onClick={setup}>首次设置</button>
      </div></main>}
    {creating && <div className="modal-backdrop"><section className="modal" role="dialog" aria-modal="true" aria-label="新建工程">
      <header className="section-heading"><h3>新建工程</h3><button aria-label="关闭" onClick={() => setCreating(false)}>×</button></header>
      <form onSubmit={event => {
        event.preventDefault(); setError(''); setBusy(true);
        void createProject(name.trim()).then(() => { setCreating(false); setName(''); }).catch(cause => setError(describeError(cause))).finally(() => setBusy(false));
      }}><label className="field">项目名称<input value={name} onChange={event => setName(event.target.value)} autoFocus required maxLength={80} /></label>
        {error && <p className="error" role="alert">{error}</p>}<button className="primary" disabled={busy || !name.trim()}>创建工程</button>
      </form>
    </section></div>}
  </>;
}

createRoot(document.getElementById('root')!).render(<App />);
