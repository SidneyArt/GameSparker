import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { projectRunsOnDesktop } from '../shared/contracts.ts';
import type { AgentFollowupMode, AgentNotificationTarget, Project, ProjectHost, ProjectLocation, Setup, TrialStatus } from '../shared/contracts.ts';
import { api, describeError, json } from './api.ts';
import { Brand } from './brand.tsx';
import { RenderErrorBoundary } from './render-error-boundary.tsx';
import { HomeScreen } from './home.tsx';
import { FirstRun, GuideDialog } from './setup.tsx';
import { ProjectCreateDialog } from './project-create.tsx';
import type { ProjectTemplate } from './project-create.tsx';
import { ProjectDeleteDialog } from './project-delete.tsx';
import { ProjectIconDialog } from './project-icon.tsx';
import { ProjectSettingsDialog } from './project-settings.tsx';
import { HostManagementDialog, useHostChecks } from './host-management.tsx';
import type { AppSettingsSection } from './host-management.tsx';
import { findProjectHost, loadProjectHosts, loadProjectListPreferences, orderProjects, projectHostEntries, projectHostId,
  removeProjectHost, saveProjectHost, storeProjectHosts, storeProjectListPreferences } from './project-hosts.ts';
import type { HostSettingsPage } from './host-management.tsx';
import type { ExecutionHost } from './project-hosts.ts';
import { useRemoteWindowDrag } from './remote-window-drag.ts';
import { useRemoteTerminalHost } from './remote-terminal.ts';
import { randomHostColor } from './host-logo.tsx';
import type { HostAppearance } from './project-hosts.ts';
import { Workspace, WorkspaceRail, embeddedProject } from './workspace.tsx';
import { useProjectConnection } from './use-project-connection.ts';
import { onAgentNotificationOpen } from './notifications.ts';
import { TrialEntry } from './trial.tsx';
import { desktop } from './desktop.ts';
import { setLanguage, useLanguage, uiText } from './language.ts';
import type { DesktopIdentity, Theme, ThemePreference, SshProject } from './desktop.ts';
import workspacePackage from '../package.json' with { type: 'json' };
import desktopPackage from '../desktop/package.json' with { type: 'json' };
import { installWheelControls } from './wheel-select.ts';
import { applyFontPreferences, normalizeFontPreferences, readFontPreferences } from './font-preferences.ts';
import { readBrowserPreference, writeBrowserPreference } from './browser-preferences.ts';
import './styles.css';
import './workspace.css';
import './light-theme.css';

interface Bootstrap { setup: Setup; projects: Project[]; canCreate: boolean; executionHost?: ExecutionHost; trial?: TrialStatus; competition?: boolean;
  sshHosts?: { destination: string; name: string }[] }
type StudioProject = Project & { templateId: string; entry: { versionId: string }; templateDefault?: boolean; templatePublicId?: string };
type StudioView = 'play' | 'assets' | 'portrait' | 'workspace';
function studioRoute(): { projectId: string; view: StudioView } {
  const query = new URLSearchParams(location.search);
  const view = query.get('view');
  return { projectId: query.get('project') ?? '', view: view === 'portrait' || view === 'assets' || view === 'workspace' ? view : 'play' };
}
function isStudioProject(project: Project | undefined): project is StudioProject {
  return Boolean(project && 'templateId' in project && typeof project.templateId === 'string'
    && 'entry' in project && project.entry && typeof project.entry === 'object' && 'versionId' in project.entry
    && typeof project.entry.versionId === 'string');
}
type SettingsTarget = { initialPage?: HostSettingsPage; initialSection?: AppSettingsSection };

type SampleSetup = { id: string; state: 'preparing' }
  | { id: string; state: 'ready'; location: ProjectLocation }
  | { id: string; state: 'failed'; error: string };

const root = document.getElementById('root')!;
const startup = document.getElementById('startup');
startup?.setAttribute('aria-label', uiText('正在打开工作区'));
if (embeddedProject) { startup?.remove(); root.inert = false; }
const entryUrl = new URL(location.href);
const desktopSplash = desktop && entryUrl.searchParams.get('desktop-splash');
const nativeOverlay = desktopSplash === 'overlay';
const playedStartup = nativeOverlay || desktopSplash === 'shown';
if (playedStartup) {
  if (nativeOverlay) { startup?.remove(); root.inert = false; }
  else startup?.setAttribute('data-static', '');
  entryUrl.searchParams.delete('desktop-splash');
  history.replaceState(history.state, '', entryUrl);
}
const startupFinished = !startup || embeddedProject || playedStartup || 'finished' in startup.dataset ? Promise.resolve()
  : new Promise<void>(resolve => {
    const deadline = window.setTimeout(finish, 1900);
    function finish() {
      clearTimeout(deadline);
      document.removeEventListener('gamesparker:startup-finished', finish);
      resolve();
    }
    document.addEventListener('gamesparker:startup-finished', finish, { once: true });
  });

function App() {
  const language = useLanguage();
  useEffect(installWheelControls, []);
  useEffect(() => { desktop?.setLanguage?.(language); }, [language]);
  const [themePreference, setThemePreference] = useState<ThemePreference>(() => {
    const saved = (embeddedProject && new URLSearchParams(location.search).get('theme')) || readBrowserPreference('gamesparker-theme');
    return saved === 'light' || saved === 'system' ? saved : 'dark';
  });
  const [remote, setRemote] = useState<SshProject>();
  const [browsingHost, setBrowsingHost] = useState<string>();
  const [embeddedVisible, setEmbeddedVisible] = useState(true);
  const [capabilitiesRevision, setCapabilitiesRevision] = useState(0);
  const refreshCapabilities = useCallback(() => setCapabilitiesRevision(value => value + 1), []);
  const parentCapabilitiesRevision = useRef(0);
  const remoteFrame = useRef<HTMLIFrameElement>(null);
  const dragRanges = useRemoteWindowDrag(embeddedProject, remoteFrame, remote?.url);
  useRemoteTerminalHost(remoteFrame, remote);
  const requestNumber = useRef(0);
  const [fonts, setFonts] = useState(readFontPreferences);
  useLayoutEffect(() => applyFontPreferences(fonts), [fonts]);
  useLayoutEffect(() => {
    if (!embeddedProject) return;
    const update = (event: MessageEvent) => {
      if (event.source !== parent || event.origin !== 'https://workspace.gamesparker.invalid') return;
      if (['light', 'dark', 'system'].includes(event.data?.theme)) setThemePreference(event.data.theme);
      if (typeof event.data?.visible === 'boolean') setEmbeddedVisible(event.data.visible);
      if (event.data?.fonts) {
        const next = normalizeFontPreferences(event.data.fonts);
        setFonts(current => current.general === next.general && current.agent === next.agent && current.markdown === next.markdown ? current : next);
      }
      const revision = event.data?.capabilitiesRevision;
      if (Number.isSafeInteger(revision) && revision > parentCapabilitiesRevision.current) {
        parentCapabilitiesRevision.current = revision;
        refreshCapabilities();
      }
    };
    window.addEventListener('message', update);
    document.documentElement.dataset.projectContent = '';
    return () => window.removeEventListener('message', update);
  }, [refreshCapabilities]);
  useEffect(() => {
    if (!remote || !desktop?.fileClipboard) return;
    const origin = new URL(remote.url).origin;
    const handle = (event:MessageEvent) => {
      const frame = remoteFrame.current;
      if (!frame || frame.hidden || event.source !== frame.contentWindow || event.origin !== origin || event.data?.kind !== 'asset-clipboard') return;
      const reply = event.ports[0];
      if (!reply) return;
      const {action,files} = event.data;
      const bridge = desktop!.fileClipboard!;
      const request = action === 'paste' ? bridge.paste() : action === 'copy' && Array.isArray(files) && files.length &&
        files.every(item=>item?.projectId===remote.id) ? bridge.copy(files,origin) : Promise.reject(Error('文件选择无效。'));
      void request.then(()=>reply.postMessage({ok:true}),error=>reply.postMessage({error:describeError(error)})).finally(()=>reply.close());
    };
    window.addEventListener('message',handle);
    return ()=>window.removeEventListener('message',handle);
  },[remote]);
  function syncRemoteWorkspace() {
    const frame = remoteFrame.current;
    if (remote && frame) frame.contentWindow?.postMessage(
      { theme: themePreference, visible: !frame.hidden, capabilitiesRevision, fonts }, new URL(remote.url).origin);
  }
  const [systemTheme, setSystemTheme] = useState<Theme>(() => matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const [followupMode, setFollowupMode] = useState<AgentFollowupMode>(() =>
    readBrowserPreference('gamesparker-agent-followup') === 'steer' ? 'steer' : 'queue');
  useEffect(() => { writeBrowserPreference('gamesparker-agent-followup', followupMode); }, [followupMode]);
  const theme = themePreference === 'system' ? systemTheme : themePreference;
  const [bootstrap, setBootstrap] = useState<Bootstrap>();
  const competition = Boolean(bootstrap?.competition);
  const [studioSelection, setStudioSelection] = useState(studioRoute);
  const [launchStudioView, setLaunchStudioView] = useState(true);
  useEffect(() => {
    if (!competition) return;
    function navigate() {
      setStudioSelection(studioRoute());
      setLaunchStudioView(true);
      setHostManagerPage(undefined);
    }
    window.addEventListener('popstate', navigate);
    return () => window.removeEventListener('popstate', navigate);
  }, [competition]);
  const openStudioProject = useCallback((id: string, view: StudioView = 'play') => {
    const url = new URL(location.href);
    if (id) url.searchParams.set('project', id);
    else url.searchParams.delete('project');
    if (id && view !== 'play') url.searchParams.set('view', view);
    else url.searchParams.delete('view');
    if (url.href !== location.href) history.pushState(null, '', url);
    setStudioSelection({ projectId: id, view });
    setLaunchStudioView(true);
    setHostManagerPage(undefined);
  }, []);
  const [projectId, setProjectId] = useState(() => new URLSearchParams(location.search).get('project') || readBrowserPreference('gamesparker-project') || '');
  const [templatePreview, setTemplatePreview] = useState<{ projectId: string; templateId: string } | undefined>(() => {
    const query = new URLSearchParams(location.search);
    const templateId = embeddedProject && query.get('playTemplate');
    const projectId = query.get('project');
    return templateId && projectId ? { projectId, templateId } : undefined;
  });
  const templateOpened = useCallback(() => {
    setTemplatePreview(undefined);
    setLaunchStudioView(false);
    if (embeddedProject) {
      const url = new URL(location.href);
      url.searchParams.delete('playTemplate');
      history.replaceState(history.state, '', url);
    }
  }, []);
  const [homeVisible, setHomeVisible] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [agentNotification, setAgentNotification] = useState<AgentNotificationTarget>();
  const [notificationError, setNotificationError] = useState('');
  const [sample, setSample] = useState<SampleSetup>();
  const [error, setError] = useState('');
  const waitingForBootstrap = !bootstrap && !error;
  const [creating, setCreating] = useState<{ host?: ProjectHost; template?: ProjectTemplate }>();
  const [projectSettings, setProjectSettings] = useState<{ project: Project; connectSvn?: boolean }>();
  const [projectIcon, setProjectIcon] = useState<Project>();
  const [projectToDelete, setProjectToDelete] = useState<Project>();
  const configuringProject = projectSettings?.project;
  const [hostManagerPage, setHostManagerPage] = useState<SettingsTarget & { revision: number }>();
  useLayoutEffect(syncRemoteWorkspace, [remote, themePreference, homeVisible, Boolean(hostManagerPage), capabilitiesRevision, fonts]);
  const [hostLooks, setHostLooks] = useState<Record<string, HostAppearance>>(() => {
    try { return JSON.parse(readBrowserPreference('gamesparker-host-appearance') || '{}') ?? {}; } catch { return {}; }
  });
  useEffect(() => {
    if (competition) {
      writeBrowserPreference('gamesparker-host-appearance', JSON.stringify(hostLooks));
      return;
    }
    try { localStorage.setItem('gamesparker-host-appearance', JSON.stringify(hostLooks)); }
    catch { if (desktop) setNotificationError(uiText('主机外观保存失败。')); }
  }, [hostLooks, competition]);
  const [hostRegistrations, setHostRegistrations] = useState(() => loadProjectHosts());
  const [projectPreferences, setProjectPreferences] = useState(() => loadProjectListPreferences());
  const admission = useRef(0);
  const catalog = bootstrap?.projects;
  const sampleId = bootstrap && !bootstrap.trial
    ? catalog?.find(item => item.tutorial && item.role === 'owner' && !item.location)?.id : undefined;
  const prepareSample = useCallback((id: string) => {
    const bridge = desktop?.projectDirectories;
    if (!bridge?.localSample) return;
    setSample({ id, state: 'preparing' });
    void bridge.localSample(id).then(async location => {
      await api(`/projects/${id}/local-directory/sample`, { method: 'PUT' });
      setSample(current => current?.id === id ? { id, state: 'ready', location } : current);
    }).catch(cause => {
      setSample(current => current?.id === id ? { id, state: 'failed', error: describeError(cause) } : current);
    });
  }, []);
  useEffect(() => { if (sampleId) prepareSample(sampleId); }, [sampleId, prepareSample]);
  const projects = useMemo(() => {
    if (competition) return catalog?.map(item => isStudioProject(item) && (item.templateDefault || item.role === 'reviewer')
      ? { ...item, name: uiText(item.name) } : item);
    if (sample?.state === 'ready' && sample.id === sampleId) {
      return catalog?.map(item => item.id === sampleId ? { ...item, location: sample.location, usesVersions: false } : item);
    }
    return catalog;
  }, [catalog, competition, language, sample, sampleId]);
  const studioProject = competition ? projects?.find(item => item.id === studioSelection.projectId ||
    (isStudioProject(item) && item.templateDefault && item.templatePublicId === studioSelection.projectId)) : undefined;
  const project = competition ? studioProject ?? projects?.[0] : projects?.find(item => item.id === projectId) ?? projects?.[0];
  const homeShown = competition ? !studioProject : homeVisible;
  const studioTemplate = isStudioProject(project) ? project : undefined;
  const studioLaunch = competition && launchStudioView && studioProject ? studioSelection.view : undefined;
  const notificationProjectId = projects?.find(item => item.id === agentNotification?.projectId)?.id;
  const executionHost = bootstrap?.executionHost;

  const { checks, check: checkHost, verified: hostVerified } = useHostChecks();
  const remoteProjects = useMemo(() => hostRegistrations.flatMap(({ destination }) =>
    (checks[projectHostId({ kind: 'ssh', destination })]?.projects ?? []).map(item => ({
      ...item, id: 'remote/' + encodeURIComponent(destination) + '/' + item.id, remoteId: item.id, destination,
      tutorial: false, role: 'owner' as const, location: { host: { kind: 'ssh' as const, destination }, directory: '', svnUrl: null },
    }))), [hostRegistrations, checks]);
  const listedProjects = useMemo(() => competition
    ? projects ?? []
    : [...projects ?? [], ...remoteProjects], [projects, remoteProjects, competition]);
  const studioHosts = bootstrap?.sshHosts;
  const hosts = useMemo(() => projectHostEntries(listedProjects, competition ? studioHosts ?? [] : hostRegistrations, location.host, executionHost)
    .filter(host => !competition || host.id === 'service' || host.host?.kind === 'ssh')
    .map(host => ({ ...host, appearance: hostLooks[host.id] })), [listedProjects, hostRegistrations, studioHosts, executionHost, hostLooks, competition]);
  useEffect(() => {
    if (!bootstrap?.canCreate || !desktop?.sshWorkspaces) return;
    const refresh = () => { for (const { destination } of hostRegistrations) void checkHost({ kind: 'ssh', destination }); };
    refresh();
    window.addEventListener('focus', refresh);
    const changed = (event: Event) => {
      const destination = (event as CustomEvent<string>).detail;
      if (hostRegistrations.some(host => host.destination === destination)) refresh();
      else if (destination) {
        const id = projectHostId({ kind: 'ssh', destination });
        setHostLooks(current => ({ ...current, [id]: current[id] ?? { color: randomHostColor() } }));
        setHostRegistrations(current => saveProjectHost(current, destination));
      }
    };
    window.addEventListener('ssh-workspace-changed', changed);
    return () => { window.removeEventListener('focus', refresh); window.removeEventListener('ssh-workspace-changed', changed); };
  }, [bootstrap?.canCreate, hostRegistrations, checkHost]);
  useLayoutEffect(() => {
    if (!browsingHost) return;
    window.dispatchEvent(new CustomEvent('browse-project-host', { detail: browsingHost }));
    setBrowsingHost(undefined);
  }, [browsingHost]);
  function browseHost(destination: string) {
    setHostManagerPage(undefined);
    setBrowsingHost(projectHostId({ kind: 'ssh', destination }));
  }
  const [desktopIdentity, setDesktopIdentity] = useState<DesktopIdentity>();
  useEffect(() => {
    desktop?.identity?.().then(setDesktopIdentity).catch(() => {});
  }, []);
  const preparingSample = Boolean(desktop?.projectDirectories?.localSample && project && project.id === sampleId && sample?.state !== 'ready');
  const connection = useProjectConnection(preparingSample ? undefined : project);
  const currentHostId = findProjectHost(hosts, projectHostId(project?.location?.host))?.id;
  useEffect(() => {
    if (!bootstrap?.canCreate || bootstrap.trial) return;
    for (const { id, host, hostname } of hosts) {
      if (!(hostManagerPage || id === currentHostId)) continue;
      if (host?.kind === 'ssh' && !hostname && !checks[id]?.finishedAt && checks[id]?.state !== 'checking') void checkHost(host);
    }
  }, [currentHostId, hostManagerPage, bootstrap, hosts, checks, checkHost]);
  const hostChecks = project && currentHostId && checks[currentHostId]?.state !== 'checking' ? { ...checks, [currentHostId]: {
    ...checks[currentHostId],
    state: connection.state === 'connecting' ? 'checking' as const : connection.state === 'reconnecting' ? 'unreachable' as const : 'available' as const,
    detail: connection.detail,
  } } : checks;
  useEffect(() => { storeProjectHosts(hostRegistrations); }, [hostRegistrations]);
  useEffect(() => { storeProjectListPreferences(projectPreferences); }, [projectPreferences]);
  useEffect(() => {
    if (!projects) return;
    const validProjects = new Set(listedProjects.map(item => item.id));
    setProjectPreferences(current => {
      const hostIds = [...new Set(current.hostIds.flatMap(id => {
        const host = findProjectHost(hosts, id);
        return host ? [host.id] : [];
      }))];
      const order = current.order.filter(id => validProjects.has(id) || remoteHostStillRegistered(id));
      function remoteHostStillRegistered(id: string) {
        return id.startsWith('remote/') && hostRegistrations.some(host => id.startsWith('remote/' + encodeURIComponent(host.destination) + '/'));
      }
      return hostIds.length === current.hostIds.length && hostIds.every((id, i) => id === current.hostIds[i]) && order.length === current.order.length
        ? current : { hostIds, order };
    });
  }, [hosts, projects, listedProjects, hostRegistrations]);

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.toggleAttribute('data-desktop', Boolean(desktop));
    document.documentElement.toggleAttribute('data-studio', competition);
  }, [theme, competition]);
  useLayoutEffect(() => {
    if (waitingForBootstrap) return;
    if (nativeOverlay) {
      desktop?.workspaceStartupReady?.();
      return;
    }
    const dismiss = () => { startup?.remove(); root.inert = false; };
    if (!startup?.isConnected || error || !startupFinished) { dismiss(); return; }
    let cancelled = false;
    void startupFinished.then(() => {
      if (cancelled || !startup.isConnected) return;
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) { dismiss(); return; }
      startup.inert = true;
      const fade = startup.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150, easing: 'ease-out', fill: 'forwards' });
      void fade.finished.then(dismiss, dismiss);
    });
    return () => { cancelled = true; };
  }, [waitingForBootstrap, error]);
  useEffect(() => {
    const preference = matchMedia('(prefers-color-scheme: dark)');
    const sync = () => setSystemTheme(preference.matches ? 'dark' : 'light');
    preference.addEventListener('change', sync);
    sync();
    return () => preference.removeEventListener('change', sync);
  }, []);
  useLayoutEffect(() => {
    writeBrowserPreference('gamesparker-theme', themePreference);
    desktop?.setTheme(themePreference);
  }, [themePreference]);

  const [bootstrapAttempt, retryBootstrap] = useState(0);
  useEffect(() => {
    if (bootstrap) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let failures = 0;
    const load = async () => {
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(18_000)]);
        const data = await api<Bootstrap>('/bootstrap', { signal });
        if (!controller.signal.aborted) { setBootstrap(data); setError(''); }
      } catch (cause) {
        if (controller.signal.aborted) return;
        setError(describeError(cause));
        timer = setTimeout(load, Math.min(15000, 1000 * 2 ** Math.min(failures++, 4)));
      }
    };
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [Boolean(bootstrap), bootstrapAttempt]);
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
      const result = await api<Bootstrap>('/trial/start', json('POST', { id }));
      admission.current++;
      setBootstrap(result);
      if (location.hash) window.history.replaceState(null, '', location.pathname + location.search);
    } catch (cause) { setError(describeError(cause)); throw cause; }
  }
  const openRemote = useCallback(async (destination: string, id?: string, templateId?: string) => {
    const ticket = ++requestNumber.current;
    if (!id || remote?.id !== id || remote?.destination !== destination) {
      const selected = await desktop?.sshWorkspaces?.open(destination, id);
      if (!selected || ticket !== requestNumber.current) return;
      const url = new URL(selected.url);
      url.searchParams.set('theme', readBrowserPreference('gamesparker-theme') || 'dark');
      if (templateId) url.searchParams.set('playTemplate', templateId);
      setRemote(current => current?.id === selected.id && current.destination === selected.destination
        ? { ...current, name: selected.name }
        : { ...selected, url: url.href });
    }
    setHomeVisible(false);
    setHostManagerPage(undefined);
  }, [remote?.destination, remote?.id]);
  const choose = useCallback((id: string) => {
    if (competition) {
      openStudioProject(id, 'workspace');
      return;
    }
    const target = remoteProjects.find(item => item.id === id);
    if (target) {
      void openRemote(target.destination, target.remoteId).catch(e => setNotificationError(describeError(e)));
      return;
    }
    requestNumber.current++;
    setRemote(undefined);
    setHomeVisible(false);
    setHostManagerPage(undefined);
    setProjectId(id);
    writeBrowserPreference('gamesparker-project', id);
  }, [remoteProjects, openRemote, competition, openStudioProject]);
  const clearAgentNotification = useCallback((target: AgentNotificationTarget, message?: string) => {
    if (message) setNotificationError(message);
    setAgentNotification(current => current === target ? undefined : current);
  }, []);
  useEffect(() => onAgentNotificationOpen(target => {
    setNotificationError('');
    setAgentNotification(target);
  }), []);
  const setupStatus = bootstrap?.setup.status;
  useEffect(() => {
    if (!agentNotification || !setupStatus || setupStatus === 'pending') return;
    if (!notificationProjectId) {
      clearAgentNotification(agentNotification, '找不到这条通知对应的工程。');
      return;
    }
    choose(notificationProjectId);
  }, [agentNotification, notificationProjectId, setupStatus, choose, clearAgentNotification]);
  async function saveSetup(setup: Setup) {
    const saved = await api<Setup>('/onboarding', json('PUT', setup));
    setBootstrap(previous => previous && { ...previous, setup: saved });
  }
  function openProject(item: Project, templateId?: string) {
    setBootstrap(previous => previous && { ...previous, projects: [item, ...previous.projects.filter(project => project.id !== item.id)] });
    if (templateId) setTemplatePreview({ projectId: item.id, templateId });
    choose(item.id);
  }
  function updateProject(item: Project) {
    setBootstrap(previous => previous && {
      ...previous, projects: previous.projects.map(project => project.id === item.id ? { ...project, ...item } : project),
    });
  }
  function projectRemoved(id: string) {
    if (project?.id === id || projectId === id) {
      const remaining = (catalog ?? []).filter(item => item.id !== id);
      choose(orderProjects(remaining, projectPreferences.order)[0]?.id ?? '');
    }
    setBootstrap(previous => previous && { ...previous, projects: previous.projects.filter(item => item.id !== id) });
    setProjectToDelete(undefined);
  }
  function create(host?: ProjectHost) { setCreating({ host }); }
  function createTemplate(template: ProjectTemplate) { setCreating({ template }); }
  function saveHost(destination: string, name: string, replacingId?: string) {
    const id = projectHostId({ kind: 'ssh', destination });
    const moved = replacingId && replacingId !== id;
    const registrations = saveProjectHost(moved ? removeProjectHost(hostRegistrations, replacingId) : hostRegistrations, destination, name);
    if (moved || !hostRegistrations.some(host => host.destination === destination)) setHostLooks(current => {
      const next = { ...current, [id]: (replacingId && current[replacingId]) || current[id] || { color: randomHostColor() } };
      if (moved) delete next[replacingId];
      return next;
    });
    setHostRegistrations(registrations);
    if (moved && replacingId.startsWith('ssh:')) void desktop?.sshWorkspaces?.forgetPassword?.(replacingId.slice(4)).catch(e => setNotificationError(describeError(e)));
    if (moved) setProjectPreferences(current => ({
      ...current, hostIds: [...new Set(current.hostIds.map(host => host === replacingId ? id : host))],
    }));
  }
  async function saveStudioHost(input: { destination: string; name: string; hostKey?: string }) {
    const host = await api<{ destination: string; name: string }>('/hosts/ssh', json('PUT', input));
    setBootstrap(previous => previous && { ...previous, sshHosts: saveProjectHost(previous.sshHosts ?? [], host.destination, host.name) });
    hostVerified({ kind: 'ssh', destination: host.destination });
    return projectHostId({ kind: 'ssh', destination: host.destination });
  }
  function openSettings(target: SettingsTarget = {}) {
    setHostManagerPage(current => ({ ...target, revision: (current?.revision ?? 0) + 1 }));
  }
  function setProjectSettingsForRail(item: Project) { setProjectSettings({ project: item }); }
  function openModelSettings(target?: Project) {
    const id = target?.location?.host.kind === 'ssh' ? projectHostId(target.location.host) : 'service';
    openSettings({ initialPage: { hostId: findProjectHost(hosts, id)?.id ?? id, section: 'providers' } });
  }

  if (waitingForBootstrap && startup?.isConnected) return null;
  if (!bootstrap) return <main className="splash"><Brand name />{error ? <><p role="status">{uiText("正在重新连接项目服务…")}</p><small>{uiText(error)}</small><button onClick={() => retryBootstrap(value => value + 1)}>{uiText("立即重试")}</button></> : <p role="status">{uiText("正在打开工作区")}</p>}</main>;
  const showHome = () => {
    if (competition) openStudioProject('');
    else { setHostManagerPage(undefined); setHomeVisible(true); }
  };
  const homeScreen = <HomeScreen create={bootstrap.canCreate ? () => create() : undefined}
    createTemplate={bootstrap.canCreate ? createTemplate : undefined} desktopPresentation={competition}
    openTemplate={competition && !bootstrap.canCreate ? template => {
      const item = projects?.find(project => isStudioProject(project) && project.templateId === template.id);
      if (item) openStudioProject(item.id);
    } : undefined} />;
  const openGuide = !remote && !bootstrap.trial ? () => setGuideOpen(true) : undefined;
  const guideHost = desktop?.agent ? 'local' : 'service';
  const canConfigureProjects = bootstrap.canCreate && !bootstrap.trial;
  const canManageHosts = canConfigureProjects;
  const manageHosts = competition ? () => openSettings({ initialSection: 'hosts' })
    : canManageHosts ? () => openSettings() : undefined;
  const openPlugins = canManageHosts ? () => openSettings({ initialPage: {
    hostId: project && projectRunsOnDesktop(project) ? 'local' : currentHostId ?? 'service',
    section: 'plugins',
  } }) : undefined;
  const appSettings = () => openSettings({ initialSection: 'appearance', initialPage: {
    hostId: remote ? projectHostId({ kind: 'ssh', destination: remote.destination }) : currentHostId ?? 'service', section: 'overview' } });
  const settingsInWorkspace = Boolean(remote || ((!bootstrap.trial || project) && bootstrap.setup.status !== 'pending'));
  const hostManager = hostManagerPage && <HostManagementDialog key={hostManagerPage.revision}
    browseHost={browseHost} embedded={settingsInWorkspace} backLabel={uiText(settingsInWorkspace && homeShown ? '返回主页' : '返回工作区')} localHostname={uiText("本机")}
    hosts={hosts} canManage={canManageHosts} desktopPresentation={competition} language={language} onLanguage={setLanguage} openGuide={openGuide}
    fonts={fonts} onFonts={setFonts}
    followupMode={followupMode} onFollowupMode={setFollowupMode}
    theme={themePreference} onTheme={setThemePreference} initialSection={hostManagerPage.initialSection}
    checks={{ ...hostChecks, ...checks }} check={async host => {
    const result = await checkHost(host);
    if (project && currentHostId === findProjectHost(hosts, projectHostId(host))?.id) connection.retry();
    return result;
  }} save={saveHost} saveStudio={competition ? saveStudioHost : undefined}
    saveAppearance={(id, value) => setHostLooks(current => ({ ...current, [id]: value }))}
    remove={async id => {
      if (competition && id.startsWith('ssh:')) {
        await api('/hosts/ssh', json('DELETE', { destination: id.slice(4) }));
        setBootstrap(previous => previous && { ...previous, sshHosts: removeProjectHost(previous.sshHosts ?? [], id) });
      } else {
        if (id.startsWith('ssh:')) void desktop?.sshWorkspaces?.forgetPassword?.(id.slice(4)).catch(e => setNotificationError(describeError(e)));
        setHostRegistrations(current => removeProjectHost(current, id));
      }
      setHostLooks(current => { const next = { ...current }; delete next[id]; return next; });
    }} initialPage={hostManagerPage.initialPage}
    project={remote ? undefined : project} updateProject={updateProject} onChanged={refreshCapabilities} close={() => setHostManagerPage(undefined)} />;
  if (bootstrap.trial && !project) return <>
    <TrialEntry trial={bootstrap.trial} error={error} enter={enterTrial} appSettings={appSettings} />
    {hostManager}
  </>;
  if (!remote && bootstrap.setup.status === 'pending' && (competition || !(project && new URLSearchParams(location.search).get('project') === project.id))) return <>
    <FirstRun hostId={guideHost} canCreate={bootstrap.canCreate} runner={bootstrap.setup.runner} startAtConnection={bootstrap.setup.step === 'connect'} finish={async runner => {
      await saveSetup({ runner, status: 'completed', step: 'start' });
      setHomeVisible(true);
    }} skip={competition && bootstrap.canCreate ? async runner => {
      await saveSetup({ runner, status: 'skipped', step: 'start' });
      setHomeVisible(true);
    } : undefined} />
    {hostManager}
  </>;
  return <>
    {(remote || !project) ? <div className="workspace shared-project-shell" data-screen={hostManager ? 'settings' : homeVisible || !remote ? 'home' : undefined} data-competition={competition || undefined}>
      <WorkspaceRail picker={{ projects: listedProjects, currentId: remote ? 'remote/' + encodeURIComponent(remote.destination) + '/' + remote.id : '',
        hosts, hostChecks, preferences: projectPreferences, onPreferences: setProjectPreferences, choose, configureProject: setProjectSettingsForRail, changeProjectIcon: setProjectIcon, deleteProject: setProjectToDelete, localHostname: uiText("本机") }}
        home={homeShown} showHome={showHome}
        canCreate={bootstrap.canCreate} create={create} manageHosts={manageHosts} appSettings={appSettings}
        themePreference={themePreference} onTheme={setThemePreference} desktopPresentation={competition}
        openPicker={() => document.querySelector<HTMLButtonElement>('.project-picker-trigger')?.click()} />
      {remote && !hostManager && !homeVisible && <div aria-hidden="true" className="remote-window-grip">
        {dragRanges.map(range => <i key={range.left} style={range} />)}
      </div>}
      {remote && <iframe key={remote.url} ref={remoteFrame} className="remote-project-content" title={remote.name} src={remote.url} onLoad={syncRemoteWorkspace}
        hidden={Boolean(hostManager || homeVisible)} sandbox="allow-scripts allow-same-origin allow-forms allow-downloads allow-modals" />}
      {(homeShown || !remote) && homeScreen}
      {hostManager}
    </div> : project && projects ? <Workspace key={project.id} active={embeddedVisible} competition={competition} project={project} projects={listedProjects} runner={bootstrap.setup.runner} followupMode={followupMode} choose={choose}
      layoutRevision={competition && project.role === 'reviewer' ? studioTemplate?.entry.versionId : undefined}
      templatePreview={studioLaunch === 'play' || studioLaunch === 'portrait' ? studioTemplate?.templateId
        : templatePreview?.projectId === project.id ? templatePreview.templateId : undefined}
      defaultTemplatePreview={competition && studioLaunch !== 'assets' && (studioTemplate?.templateDefault || project.role === 'reviewer') ? studioTemplate?.templateId : undefined}
      templatePreviewOrientation={studioLaunch === 'portrait' ? 'portrait' : undefined}
      templateAssets={studioLaunch === 'assets'} onTemplateOpened={templateOpened}
      agentNotification={agentNotification?.projectId === project.id ? agentNotification : undefined} onAgentNotificationHandled={clearAgentNotification}
      hosts={hosts} hostChecks={hostChecks} projectPreferences={projectPreferences} onProjectPreferences={setProjectPreferences} manageHosts={manageHosts}
      create={create} openGuide={openGuide} appSettings={appSettings} openPlugins={openPlugins} settings={canManageHosts ? () => openModelSettings(project) : undefined}
      configureProject={canConfigureProjects ? (project, connectSvn) => setProjectSettings({ project, connectSvn }) : undefined}
      changeProjectIcon={canConfigureProjects ? setProjectIcon : undefined}
      deleteProject={!bootstrap.trial && bootstrap.canCreate ? setProjectToDelete : undefined}
      canCreate={bootstrap.canCreate} connection={connection} trial={bootstrap.trial} capabilitiesRevision={capabilitiesRevision}
      theme={theme} themePreference={themePreference} onTheme={setThemePreference}
      showHome={showHome} settingsPanel={hostManager}
      localHostname={uiText("本机")} clientVersion={desktopIdentity?.version ?? (competition ? desktopPackage.version
        : embeddedProject && new URLSearchParams(location.search).get('clientVersion') || workspacePackage.version)}
      home={homeShown ? homeScreen : undefined} /> : null}
    {sampleId && project?.id === sampleId && sample?.id === sampleId && sample.state !== 'ready' &&
      <div className="sample-setup-notice" role={sample.state === 'failed' ? 'alert' : 'status'}>
        {sample.state === 'failed' ? <>
          <span>{uiText("本机示例准备失败。")}<small>{uiText(sample.error)}</small></span>
          <button type="button" onClick={() => prepareSample(sampleId)}>{uiText("重试")}</button>
        </> : <span>{uiText("正在将示例素材保存到本机…")}</span>}
      </div>}
    {!settingsInWorkspace && hostManager}
    {projectIcon && <ProjectIconDialog project={projectIcon} close={() => setProjectIcon(undefined)} saved={updateProject} />}
    {projectToDelete && <ProjectDeleteDialog key={'delete-' + projectToDelete.id} project={projectToDelete}
      close={() => setProjectToDelete(undefined)} removed={projectRemoved} />}
    {configuringProject && <ProjectSettingsDialog project={configuringProject} connectSvn={projectSettings?.connectSvn} hosted={competition}
      sshHosts={competition ? hosts.filter(host => host.host?.kind === 'ssh') : undefined}
      manageHosts={competition ? () => { setProjectSettings(undefined); openSettings({ initialSection: 'hosts' }); } : undefined}
      hostName={findProjectHost(hosts, projectHostId(configuringProject.location?.host))?.name ?? location.host}
      close={() => setProjectSettings(undefined)} saved={updateProject}
      openAgentSettings={() => {
        setProjectSettings(undefined); openModelSettings(configuringProject);
      }} />}
    {creating && <ProjectCreateDialog hosted={competition} openRemote={openRemote} hosts={hosts} hostVerified={hostVerified} startingHost={creating.host} template={creating.template} close={() => setCreating(undefined)}
      created={item => { openProject(item, creating.template?.id); setCreating(undefined); }} />}
    {guideOpen && openGuide && <GuideDialog hostId={guideHost} canCreate={bootstrap.canCreate} desktopPresentation={competition} runner={bootstrap.setup.runner}
      close={() => { setGuideOpen(false); refreshCapabilities(); }} finish={async runner => {
        if (bootstrap.setup.status !== 'completed' || bootstrap.setup.runner !== runner) {
          await saveSetup({ runner, status: 'completed', step: 'start' });
        }
      }} skip={competition && bootstrap.canCreate ? async runner => {
        await saveSetup({ runner, status: 'skipped', step: 'start' });
      } : undefined} />}
    {notificationError && <p className="main-alert notification-error error" role="alert">{notificationError} <button aria-label={uiText("关闭提示")} onClick={() => setNotificationError('')}>×</button></p>}
  </>;
}

function WorkspaceRecovery() {
  useLayoutEffect(() => {
    startup?.remove();
    root.inert = false;
    if (nativeOverlay) desktop?.workspaceStartupReady?.();
  }, []);
  return <main className="splash" role="alert">
    <Brand name />
    <strong>{uiText("工作区遇到了错误")}</strong>
    <button type="button" onClick={() => location.reload()}>{uiText("重新加载工作区")}</button>
  </main>;
}

createRoot(root).render(<RenderErrorBoundary fallback={() => <WorkspaceRecovery />}><App /></RenderErrorBoundary>);
