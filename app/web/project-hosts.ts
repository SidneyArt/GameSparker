import type { Project, ProjectHost } from '../shared/contracts.ts';
import { uiText } from './language.ts';

const registryKey = 'gamesparker-project-hosts';
const recentHostsKey = 'gamesparker-project-ssh-hosts';
const projectListKey = 'gamesparker-project-list';
const hostNameLimit = 80;
const serviceHostId = 'service';

export interface ProjectHostRegistration {
  destination: string;
  name: string;
}

export interface HostAppearance { color: string; image?: string }

export interface ProjectHostEntry {
  appearance?: HostAppearance;
  id: string;
  host: ProjectHost | null;
  name: string;
  saved: boolean;
  projectCount: number;
  hostname?: string;
  aliasIds?: string[];
}

export interface ExecutionHost { name: string; sshAliases: string[]; desktopWorkspace?: boolean }

export function projectHostName(entry: ProjectHostEntry) {
  return entry.host?.kind === 'local' ? uiText('本机') : entry.name;
}

export function findProjectHost(hosts: readonly ProjectHostEntry[], id: string) {
  return hosts.find(entry => entry.id === id || entry.aliasIds?.includes(id));
}

export interface ProjectListPreferences {
  showHostIcons?: boolean;
  hiddenProjectIds?: string[];
  hostIds: string[];
  order: string[];
}

export function normalizeProjectHostDestination(value: string): string {
  const invalid = () => new Error('请输入 SSH 主机、user@host 或 ssh://user@host:端口。');
  if (typeof value !== 'string' || value.length > 512) throw invalid();
  const input = value.trim();
  const match = /^ssh:\/\//i.test(input)
    ? /^ssh:\/\/(?:([a-z0-9_.-]+)@)?(\[[a-f0-9:]+\]|[a-z0-9_.-]+)(?::(\d{1,5}))?\/?$/i.exec(input)
    : /^(?:([a-z0-9_.-]+)@)?(\[[a-f0-9:]+\]|[a-z0-9_.-]+|[a-f0-9:]+)$/i.exec(input);
  if (!match) throw invalid();
  const [, user, namedHost, rawPort] = match;
  const host = namedHost.startsWith('[') ? namedHost.slice(1, -1) : namedHost;
  const ipv6 = host.includes(':') && URL.canParse('http://[' + host + ']/');
  const port = rawPort === undefined ? undefined : Number(rawPort);
  // Keep alias case and explicit ports since OpenSSH can resolve them differently.
  if (user?.startsWith('-') || !(/^[a-z0-9][a-z0-9_.-]*$/i.test(host) || ipv6)
    || (port !== undefined && (port < 1 || port > 65535))) throw invalid();
  const destination = (user ? user + '@' : '') + (ipv6 ? '[' + host + ']' : host);
  return port === undefined ? destination : 'ssh://' + destination + ':' + port;
}

export function projectHostId(host?: ProjectHost | null): string {
  if (host?.kind === 'local') return 'local';
  if (host?.kind === 'ssh') {
    try { return 'ssh:' + normalizeProjectHostDestination(host.destination); } catch {}
  }
  return serviceHostId;
}

export function saveProjectHost(registrations: readonly ProjectHostRegistration[], destination: string, name?: string): ProjectHostRegistration[] {
  const normalized = normalizeProjectHostDestination(destination);
  const displayName = name?.trim();
  if (displayName && (displayName.length > hostNameLimit || /\p{Cc}/u.test(displayName))) {
    throw new Error('主机名称无效或过长。');
  }
  const index = registrations.findIndex(entry => entry.destination === normalized);
  const entry = { destination: normalized, name: displayName || registrations[index]?.name || normalized.slice(0, hostNameLimit) };
  if (index < 0) return [...registrations, entry];
  return registrations.map((previous, position) => position === index ? entry : previous);
}

export function removeProjectHost(registrations: readonly ProjectHostRegistration[], id: string): ProjectHostRegistration[] {
  return registrations.filter(entry => projectHostId({ kind: 'ssh', destination: entry.destination }) !== id);
}

export function loadProjectHosts(storage?: Pick<Storage, 'getItem'>): ProjectHostRegistration[] {
  const entries = new Map<string, ProjectHostRegistration>();
  try {
    const source = storage ?? localStorage;
    const registry = source.getItem(registryKey);
    const stored: unknown = JSON.parse(registry ?? source.getItem(recentHostsKey) ?? '[]');
    if (!Array.isArray(stored)) return [];
    for (const item of stored) {
      const legacy = registry === null && typeof item === 'string';
      const address = legacy ? item : item?.destination;
      const label = legacy ? '' : item?.name;
      if (typeof address !== 'string' || typeof label !== 'string') continue;
      try {
        const destination = normalizeProjectHostDestination(address);
        if (!entries.has(destination)) {
          const name = label.trim();
          entries.set(destination, {
            destination,
            name: name && !/\p{Cc}/u.test(name) ? name.slice(0, hostNameLimit) : destination.slice(0, hostNameLimit),
          });
        }
      } catch {}
    }
  } catch {}
  return [...entries.values()];
}

export function storeProjectHosts(registrations: readonly ProjectHostRegistration[], storage?: Pick<Storage, 'setItem'>): void {
  try { (storage ?? localStorage).setItem(registryKey, JSON.stringify(registrations)); } catch {}
}

export function projectHostEntries(projects: readonly Project[], registrations: readonly ProjectHostRegistration[], serviceAddress: string, executionHost?: ExecutionHost): ProjectHostEntry[] {
  const entries = new Map<string, ProjectHostEntry>([['local', {
    id: 'local', host: { kind: 'local' }, name: '本机', saved: true, projectCount: 0,
  }]]);
  for (const registration of registrations) {
    const host: ProjectHost = { kind: 'ssh', destination: registration.destination };
    const id = projectHostId(host);
    if (id !== serviceHostId) entries.set(id, { id, host, name: registration.name, saved: true, projectCount: 0 });
  }
  // Only the server can confirm that two SSH destinations use its own runtime and account.
  const nativeIds = new Set((executionHost?.sshAliases ?? []).map(destination => projectHostId({ kind: 'ssh', destination })));
  nativeIds.delete(serviceHostId);
  const native = registrations.find(item => nativeIds.has(projectHostId({ kind: 'ssh', destination: item.destination })));
  const nativeId = native ? projectHostId({ kind: 'ssh', destination: native.destination }) : nativeIds.values().next().value;
  if (nativeId) {
    const host = { kind: 'ssh' as const, destination: nativeId.slice(4) };
    for (const id of nativeIds) if (id !== nativeId) entries.delete(id);
    entries.set(nativeId, { id: nativeId, host, name: native?.name ?? host.destination, saved: Boolean(native),
      projectCount: 0, hostname: executionHost?.name, aliasIds: [serviceHostId, ...nativeIds] });
  } else if (executionHost?.desktopWorkspace) {
    entries.get('local')!.aliasIds = [serviceHostId];
  } else if (executionHost) {
    entries.set(serviceHostId, { id: serviceHostId, host: null, name: executionHost.name || serviceAddress, saved: false, projectCount: 0, hostname: executionHost.name });
  }
  for (const project of projects) {
    const host = project.location?.host ?? null;
    const source = projectHostId(host);
    const id = nativeId && (source === serviceHostId || nativeIds.has(source)) ? nativeId : executionHost?.desktopWorkspace && source === serviceHostId ? 'local' : source;
    const existing = entries.get(id);
    if (existing) existing.projectCount++;
    else if (id === serviceHostId) entries.set(id, { id, host: null, name: executionHost?.name || serviceAddress, saved: false, projectCount: 1, hostname: executionHost?.name });
    else if (host?.kind === 'ssh') entries.set(id, { id, host, name: host.destination, saved: false, projectCount: 1 });
  }
  return [...entries.values()];
}

function filterIds(ids: unknown): string[] {
  return Array.isArray(ids)
    ? [...new Set(ids.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 520 && id !== 'all'))]
    : [];
}

export function loadProjectListPreferences(storage?: Pick<Storage, 'getItem'>): ProjectListPreferences {
  const defaults: ProjectListPreferences = { hostIds: [], order: [] };
  try {
    const saved = JSON.parse((storage ?? localStorage).getItem(projectListKey) ?? 'null') as Partial<ProjectListPreferences> | null;
    if (!saved) return defaults;
    const hiddenProjectIds = filterIds(saved.hiddenProjectIds);
    return {
      hostIds: [...new Set(filterIds(saved.hostIds).map(id => id === 'unassigned' ? serviceHostId : id))],
      order: filterIds(saved.order),
      ...(hiddenProjectIds.length ? { hiddenProjectIds } : {}),
      ...(saved.showHostIcons === false ? { showHostIcons: false } : {}),
    };
  } catch { return defaults; }
}

export function storeProjectListPreferences(preferences: ProjectListPreferences, storage?: Pick<Storage, 'setItem'>): void {
  try { (storage ?? localStorage).setItem(projectListKey, JSON.stringify(preferences)); } catch {}
}

export function orderProjects(projects: readonly Project[], order: readonly string[]): Project[] {
  const positions = new Map(order.map((id, index) => [id, index]));
  return [...projects].sort((left, right) => (positions.get(left.id) ?? order.length) - (positions.get(right.id) ?? order.length)
    || (Date.parse(right.createdAt) || 0) - (Date.parse(left.createdAt) || 0));
}

export function moveProject(projects: readonly Project[], order: readonly string[], id: string, target: string, after: boolean) {
  const ids = orderProjects(projects, order).map(item => item.id);
  if (id === target || !ids.includes(id) || !ids.includes(target)) return ids;
  const next = ids.filter(value => value !== id);
  next.splice(next.indexOf(target) + Number(after), 0, id);
  return next;
}

export function visibleProjects(projects: readonly Project[], preferences: ProjectListPreferences, hosts: readonly ProjectHostEntry[] = []): Project[] {
  const hostIds = new Set(preferences.hostIds);
  return orderProjects(projects, preferences.order).filter(project => {
    const source = projectHostId(project.location?.host);
    return !hostIds.size || hostIds.has(findProjectHost(hosts, source)?.id ?? source);
  });
}
