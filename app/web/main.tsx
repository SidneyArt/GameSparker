import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { exampleProjectName } from '../shared/contracts.ts';
import type { Project, Setup, TrialStatus } from '../shared/contracts.ts';
import { api, describeError, json } from './api.ts';
import { Brand } from './brand.tsx';
import { FirstRun } from './setup.tsx';
import { AgentSettingsDialog } from './agent-settings.tsx';
import { Workspace } from './workspace.tsx';
import { TrialEntry } from './trial.tsx';
import { desktop } from './desktop.ts';
import type { Theme, ThemePreference } from './desktop.ts';
import './styles.css';
import './workspace.css';
import './light-theme.css';

interface Bootstrap { setup: Setup; projects: Project[]; canCreate: boolean; trial?: TrialStatus }

const root = document.getElementById('root')!;
const startup = document.getElementById('startup');
const startupFinished = playStartup(startup);

function App() {
  const [themePreference, setThemePreference] = useState<ThemePreference>(() => {
    const saved = localStorage.getItem('gamesparker-theme');
    return saved === 'light' || saved === 'system' ? saved : 'dark';
  });
  const [systemTheme, setSystemTheme] = useState<Theme>(() => matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const theme = themePreference === 'system' ? systemTheme : themePreference;
  const [bootstrap, setBootstrap] = useState<Bootstrap>();
  const [projectId, setProjectId] = useState(localStorage.getItem('gamesparker-project') ?? '');
  const [error, setError] = useState('');
  const waitingForBootstrap = !bootstrap && !error;
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [capabilitiesRevision, setCapabilitiesRevision] = useState(0);
  const refreshCapabilities = useCallback(() => setCapabilitiesRevision(value => value + 1), []);
  const [busy, setBusy] = useState(false);
  const [invite, setInvite] = useState(() => new URLSearchParams(location.hash.slice(1)).get('review'));
  const admission = useRef(0);
  const project = bootstrap?.projects.find(item => item.id === projectId) ?? bootstrap?.projects[0];

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.toggleAttribute('data-desktop', Boolean(desktop));
  }, [theme]);
  useLayoutEffect(() => {
    if (waitingForBootstrap || !startup?.isConnected) return;
    const dismiss = () => {
      startup.remove();
      root.inert = false;
    };
    if (error || !startupFinished) { dismiss(); return; }
    void startupFinished.then(dismiss);
  }, [waitingForBootstrap, error]);
  useEffect(() => {
    const preference = matchMedia('(prefers-color-scheme: dark)');
    const sync = () => setSystemTheme(preference.matches ? 'dark' : 'light');
    preference.addEventListener('change', sync);
    sync();
    return () => preference.removeEventListener('change', sync);
  }, []);
  useLayoutEffect(() => {
    localStorage.setItem('gamesparker-theme', themePreference);
    desktop?.setTheme(themePreference);
  }, [themePreference]);

  function load() {
    setError('');
    void api<Bootstrap>('/bootstrap').then(setBootstrap).catch(cause => setError(describeError(cause)));
  }
  useEffect(load, []);
  const trialEnabled = Boolean(bootstrap?.trial);
  useEffect(() => {
    if (!trialEnabled) return;
    let pending: AbortController | undefined;
    function refresh() {
      pending?.abort();
      const request = new AbortController();
      pending = request;
      const revision = admission.current;
      void api<Bootstrap>('/bootstrap', { signal: request.signal }).then(next => {
        if (!request.signal.aborted && revision === admission.current) setBootstrap(next);
      }).catch(() => {});
    }
    const timer = setInterval(refresh, 4000);
    window.addEventListener('focus', refresh);
    return () => { pending?.abort(); clearInterval(timer); window.removeEventListener('focus', refresh); };
  }, [trialEnabled]);

  async function enterTrial(id: string) {
    setError('');
    try {
      const result = await api<Bootstrap>(invite ? '/trial/join' : '/trial/start', json('POST', { id, ...(invite ? { invite } : {}) }));
      admission.current++;
      setBootstrap(result);
      setInvite(null);
      if (location.hash) window.history.replaceState(null, '', location.pathname + location.search);
    } catch (cause) { setError(describeError(cause)); throw cause; }
  }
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
    if (choice === 'sample') await createProject(exampleProjectName, true);
    if (choice === 'blank' && name) await createProject(name);
    await saveSetup(setup);
  }
  function setup() {
    if (bootstrap) void saveSetup({ ...bootstrap.setup, status: 'pending', step: 'welcome' }).catch(cause => setError(describeError(cause)));
  }

  if (waitingForBootstrap && startup?.isConnected) return null;
  if (!bootstrap) return <main className="splash"><Brand name />{error ? <><p className="error" role="alert">{error}</p><button onClick={load}>重新连接</button></> : <p role="status">正在打开工作区</p>}</main>;
  if (bootstrap.trial && (invite || !project)) return <TrialEntry trial={bootstrap.trial} invite={invite} error={error} enter={enterTrial} />;
  if (bootstrap.setup.status === 'pending') return <FirstRun setup={bootstrap.setup} save={saveSetup} finish={finish} canCreate={bootstrap.canCreate} />;
  return <>
    {project ? <Workspace key={project.id} project={project} projects={bootstrap.projects} runner={bootstrap.setup.runner} choose={choose}
      create={() => { setName(''); setCreating(true); }} help={setup} settings={bootstrap.canCreate && !bootstrap.trial ? () => setSettingsOpen(true) : undefined}
      canCreate={bootstrap.canCreate} trial={bootstrap.trial} capabilitiesRevision={capabilitiesRevision}
      theme={theme} themePreference={themePreference} onTheme={setThemePreference} /> :
      <main className="splash"><Brand name /><p>暂无可打开的项目。</p><div className="row">
        {bootstrap.canCreate && <button className="primary" onClick={() => setCreating(true)}>新建工程</button>}
        {bootstrap.canCreate && !bootstrap.trial && <button onClick={() => setSettingsOpen(true)}>模型设置</button>}
        <button onClick={setup}>首次设置</button>
      </div></main>}
    {settingsOpen && <AgentSettingsDialog close={() => setSettingsOpen(false)} onChanged={refreshCapabilities} />}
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

function playStartup(screen: HTMLElement | null) {
  if (!screen) return;
  const sound = screen.querySelector('audio');
  screen.addEventListener('animationend', function playSnap(event) {
    if (event.animationName !== 'startup-drop') return;
    this.removeEventListener('animationend', playSnap);
    void sound?.play().catch(() => {});
  });
  screen.dataset.playing = '';
  const animations = screen.getAnimations({ subtree: true });
  if (!animations.length) return;
  return Promise.allSettled(animations.map(animation => animation.finished)).then(async () => {
    if (!screen.isConnected || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    await new Promise<void>(resolve => window.setTimeout(resolve, 400));
  });
}

createRoot(root).render(<App />);
