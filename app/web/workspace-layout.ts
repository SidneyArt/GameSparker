import type { BrowserTarget } from './desktop.ts';
import type { BrowserTab } from './html-browser.tsx';
import { restoreBrowserViewport } from './browser-viewport-presets.ts';
import { readBrowserPreference } from './browser-preferences.ts';
import { localHtmlId } from './studio-local-shortcuts.ts';
import { previewLocationSuffix } from './studio-playtest.ts';

export const sides = ['left', 'right'] as const;
export type Side = typeof sides[number];
export const fixedTabs = ['agent', 'assets', 'versions'] as const;
interface Group { ids: string[]; active: string | null }
export interface TerminalTab { id: string; title: string }
export interface WhiteboardTab { id: string; title: string }
export interface WorkspaceLayout {
  left: Group;
  right: Group;
  focus: Side;
  width: number;
  browsers: BrowserTab[];
  terminals: TerminalTab[];
  whiteboards: WhiteboardTab[];
}
export const layoutKey = (project: string) => 'gamesparker-workspace-tabs:' + project;
const defaults = (): WorkspaceLayout => ({
  left: { ids: ['agent'], active: 'agent' }, right: { ids: ['assets', 'versions'], active: 'assets' },
  focus: 'right', width: 0, browsers: [], terminals: [], whiteboards: [],
});

function restoredTarget(target: BrowserTarget | undefined, project: string): BrowserTarget | undefined {
  if (target?.kind === 'url' && typeof target.url === 'string') {
    const url = URL.parse(target.url);
    if (url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return { kind: 'url', url: url.href };
  }
  if (target?.kind === 'document' && typeof target.document?.filename === 'string'
    && typeof target.document.previewUrl === 'string' && target.document.previewUrl.startsWith('/api/projects/' + project + '/')
    && /^\/api\/projects\/[\da-f-]+\/(?:assets\/[\da-f-]+\/versions\/[\da-f-]+\/html-preview|(?:conversations\/[\da-f-]+\/)?runs\/[\da-f-]+\/html-game(?:\?revision=[a-f0-9]{64})?)$/i.test(target.document.previewUrl)) {
    return { kind: 'document', document: { filename: target.document.filename, previewUrl: target.document.previewUrl,
      locationSuffix: previewLocationSuffix(target.document.locationSuffix) } };
  }
  if (target?.kind === 'document' && typeof target.document?.filename === 'string' && typeof target.document.previewUrl === 'string'
    && localHtmlId(target.document.previewUrl)) return { kind: 'document', document: { filename: target.document.filename, previewUrl: target.document.previewUrl } };
}

export function readLayout(project: string, storage?: Pick<Storage, 'getItem'>, revision?: string): WorkspaceLayout {
  try {
    const key = layoutKey(project);
    const saved = JSON.parse((storage ? storage.getItem(key) : readBrowserPreference(key)) ?? 'null');
    const result = defaults();
    if (!saved || (revision !== undefined && saved.revision !== revision) || !Array.isArray(saved.left?.ids) || !Array.isArray(saved.right?.ids)) return result;
    const known = new Set<string>(fixedTabs);
    const validId = (id: unknown): id is string => typeof id === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id) && !known.has(id);
    for (const item of Array.isArray(saved.browsers) ? saved.browsers : []) {
      if (!validId(item?.id)) continue;
      known.add(item.id);
      const initial = restoredTarget(item.target ?? item.initial, project);
      const initialViewport = restoreBrowserViewport(item.initialViewport);
      result.browsers.push({ id: item.id, initial, ...(initialViewport && { initialViewport }),
        title: typeof item.title === 'string' ? item.title : undefined,
        agent: item.agent === true ? true : undefined });
    }
    for (const item of Array.isArray(saved.whiteboards) ? saved.whiteboards : []) {
      if (!validId(item?.id) || typeof item.title !== 'string' || !item.title) continue;
      known.add(item.id);
      result.whiteboards.push({ id: item.id, title: item.title });
    }
    for (const side of sides) {
      const ids: string[] = saved[side].ids.filter((id: unknown) => typeof id === 'string' && known.delete(id));
      result[side] = { ids, active: ids.includes(saved[side].active) ? saved[side].active : ids[0] ?? null };
    }
    if (Array.isArray(saved.closedFixed)) {
      for (const id of fixedTabs) if (saved.closedFixed.includes(id)) known.delete(id);
    }
    for (const id of known) {
      const group = result[id === 'agent' ? 'left' : 'right'];
      group.ids.push(id); group.active ??= id;
    }
    result.focus = saved.focus === 'left' ? 'left' : 'right';
    if (!result.left.ids.length && !result.right.ids.length) return defaults();
    if (!result[result.focus].ids.length) result.focus = otherSide(result.focus);
    result.width = Number.isFinite(saved.width) && saved.width > 0 ? saved.width : 0;
    return result;
  } catch { return defaults(); }
}

export function otherSide(side: Side): Side { return side === 'left' ? 'right' : 'left'; }
export function sideOf(layout: WorkspaceLayout, id: string): Side { return layout.left.ids.includes(id) ? 'left' : 'right'; }
export function selectTab(layout: WorkspaceLayout, id: string): WorkspaceLayout {
  const side = sideOf(layout, id), group = layout[side];
  if (!group.ids.includes(id)) return openFixedTab(layout, id, id === 'agent' ? 'left' : 'right');
  if (layout.focus === side && group.active === id) return layout;
  return { ...layout, focus: side, [side]: { ...group, active: id } };
}
export function openFixedTab(layout: WorkspaceLayout, id: string, side: Side): WorkspaceLayout {
  if (!fixedTabs.some(tab => tab === id)) return layout;
  if (sides.some(name => layout[name].ids.includes(id))) return selectTab(layout, id);
  return { ...layout, focus: side, [side]: { ids: [...layout[side].ids, id], active: id } };
}
function remove(group: Group, id: string): Group {
  const ids = group.ids.filter(value => value !== id);
  return { ids, active: group.active === id ? ids[Math.min(group.ids.indexOf(id), ids.length - 1)] ?? null : group.active };
}
export function moveTab(layout: WorkspaceLayout, id: string, to: Side, before?: string): WorkspaceLayout {
  const from = sideOf(layout, id);
  if (!layout[from].ids.includes(id) || id === before) return layout;
  const source = remove(layout[from], id);
  const ids = [...(from === to ? source : layout[to]).ids];
  const index = before ? ids.indexOf(before) : -1;
  ids.splice(index < 0 ? ids.length : index, 0, id);
  return { ...layout, [from]: source, [to]: { ids, active: id }, focus: to };
}
export function splitTab(layout: WorkspaceLayout, id: string, to: Side): WorkspaceLayout {
  const from = sideOf(layout, id), remaining = otherSide(to);
  if (!layout[from].ids.includes(id) || layout[from].ids.length < 2 || layout[otherSide(from)].ids.length) return layout;
  return { ...layout, [to]: { ids: [id], active: id }, [remaining]: remove(layout[from], id), focus: to };
}

function closeTab(layout: WorkspaceLayout, id: string): WorkspaceLayout {
  const side = sideOf(layout, id), group = remove(layout[side], id);
  const next = { ...layout, [side]: group, focus: group.ids.length ? layout.focus : otherSide(side) };
  return next.left.ids.length || next.right.ids.length ? next : openFixedTab(next, 'assets', side);
}
export function closeFixedTab(layout: WorkspaceLayout, id: string): WorkspaceLayout {
  if (!fixedTabs.some(tab => tab === id) || !sides.some(side => layout[side].ids.includes(id))
    || layout.left.ids.length + layout.right.ids.length < 2) return layout;
  return closeTab(layout, id);
}

export function addBrowserTab(layout: WorkspaceLayout, browser: BrowserTab, side: Side): WorkspaceLayout {
  return { ...layout, browsers: [...layout.browsers, browser], focus: side,
    [side]: { ids: [...layout[side].ids, browser.id], active: browser.id } };
}
export function closeBrowserTab(layout: WorkspaceLayout, id: string): WorkspaceLayout {
  if (!layout.browsers.some(tab => tab.id === id)) return layout;
  return { ...closeTab(layout, id), browsers: layout.browsers.filter(tab => tab.id !== id) };
}

export function addTerminalTab(layout: WorkspaceLayout, tab: TerminalTab, side: Side): WorkspaceLayout {
  return { ...layout, terminals: [...layout.terminals, tab], focus: side,
    [side]: { ids: [...layout[side].ids, tab.id], active: tab.id } };
}

export function closeTerminalTab(layout: WorkspaceLayout, id: string): WorkspaceLayout {
  if (!layout.terminals.some(tab => tab.id === id)) return layout;
  return { ...closeTab(layout, id), terminals: layout.terminals.filter(tab => tab.id !== id) };
}

export function openWhiteboardTab(layout: WorkspaceLayout, tab: WhiteboardTab): WorkspaceLayout {
  if (layout.whiteboards.some(item => item.id === tab.id)) return selectTab(layout, tab.id);
  const side = sideOf(layout, 'assets');
  return { ...layout, whiteboards: [...layout.whiteboards, tab], focus: side,
    [side]: { ids: [...layout[side].ids, tab.id], active: tab.id } };
}

export function closeWhiteboardTab(layout: WorkspaceLayout, id: string): WorkspaceLayout {
  if (!layout.whiteboards.some(tab => tab.id === id)) return layout;
  return { ...closeTab(layout, id), whiteboards: layout.whiteboards.filter(tab => tab.id !== id) };
}
