import type { AgentNotificationTarget, AgentRun, Project } from '../shared/contracts.ts';
import { runnerNames } from '../shared/contracts.ts';
import { api } from './api.ts';
import { readBrowserPreference, writeBrowserPreference } from './browser-preferences.ts';
import { desktop } from './desktop.ts';
import { uiText } from './language.ts';

export type PermissionState = NotificationPermission | 'unsupported' | 'embedded';
const soundKey = 'gamesparker-notification-sound';
const enabledKey = 'gamesparker-notification-enabled';
export function notificationSound() { return readBrowserPreference(soundKey) !== 'off'; }
export function saveNotificationSound(on: boolean) { writeBrowserPreference(soundKey, on ? 'on' : 'off'); }
export function subscribeNotificationPreferences(refresh: () => void) {
  const update = (event: StorageEvent) => {
    if (event.key === null || event.key === soundKey || event.key === enabledKey) refresh();
  };
  window.addEventListener('storage', update);
  return () => window.removeEventListener('storage', update);
}

function browserPermission(): PermissionState {
  if (desktop || !window.isSecureContext || !('Notification' in window)) return 'unsupported';
  try { if (window.top && window.top.location.origin !== window.location.origin) return 'embedded'; }
  catch { return 'embedded'; }
  return window.Notification.permission;
}

export async function notificationPermission(): Promise<PermissionState> {
  if (desktop?.notifications) return desktop.notifications.permission();
  const permission = browserPermission();
  return permission === 'granted' && readBrowserPreference(enabledKey) === 'off' ? 'default' : permission;
}

export async function allowNotifications(enabled: boolean): Promise<PermissionState> {
  if (desktop?.notifications) return desktop.notifications.allow(enabled);
  const current = browserPermission();
  if (current !== 'default' && current !== 'granted') return current;
  if (!enabled) {
    writeBrowserPreference(enabledKey, 'off');
    return 'default';
  }
  const permission = current === 'granted' ? current : await window.Notification.requestPermission();
  if (permission === 'granted') writeBrowserPreference(enabledKey, 'on');
  return permission;
}

const openListeners = new Set<(target: AgentNotificationTarget) => void>();
export function onAgentNotificationOpen(open: (target: AgentNotificationTarget) => void) {
  openListeners.add(open);
  const unsubscribe = desktop?.notifications?.onOpen?.(open);
  return () => {
    openListeners.delete(open);
    unsubscribe?.();
  };
}

export async function showNotification(title: string, body: string, target?: AgentNotificationTarget) {
  const silent = !notificationSound();
  if (desktop?.notifications) return desktop.notifications.show(title, body, silent, target);
  if (await notificationPermission() !== 'granted') throw new Error('请先允许桌面通知。');
  const notice = new window.Notification(title, { body, silent, tag: target?.runId });
  notice.onclick = () => {
    window.focus();
    notice.close();
    if (target) for (const open of openListeners) open(target);
  };
  await new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error('浏览器未确认显示通知。')), 7000);
    notice.onshow = () => { clearTimeout(timer); resolve(); };
    notice.onerror = () => { clearTimeout(timer); reject(new Error('通知发送失败，请检查系统通知设置。')); };
  });
}

// The visible chat receives the final state on its existing stream. Continue watching
// a pending turn if the user leaves its chat or project before the stream finishes.
const pending = new Map<string, ReturnType<typeof setTimeout>>();
export function stopBackgroundCheck(id: string) {
  clearTimeout(pending.get(id)); pending.delete(id);
}
export async function notifyRun(run: AgentRun, project: Pick<Project, 'id' | 'name'>, visible: boolean) {
  stopBackgroundCheck(run.id);
  if (run.status !== 'succeeded' && run.status !== 'failed') return;
  if (visible && !document.hidden && document.hasFocus()) return;
  if (await notificationPermission() !== 'granted') return;
  const runner = runnerNames[run.runner];
  await showNotification(uiText(run.status === 'failed' ? '{0} 处理失败' : '{0} 已完成', runner), project.name + ' · ' + run.prompt.slice(0, 96),
    { projectId: project.id, conversationId: run.conversationId, runId: run.id });
}
export function watchBackgroundRun(project: Pick<Project, 'id' | 'name'>, id: string) {
  stopBackgroundCheck(id);
  const until = Date.now() + 24 * 60 * 60 * 1000;
  function schedule() {
    const timer = setTimeout(async () => {
      try {
        const permission = desktop ? await notificationPermission() : browserPermission();
        if (pending.get(id) !== timer) return;
        if (permission !== 'granted') { pending.delete(id); return; }
        const run = await api<AgentRun>(`/projects/${project.id}/runs/${id}`, { signal: AbortSignal.timeout(15_000) });
        if (pending.get(id) !== timer) return;
        if (run.status !== 'queued' && run.status !== 'running') {
          await notifyRun(run, project, false); return;
        }
      } catch (cause) {
        if (cause instanceof Error && [401, 403, 404].includes(Number(cause.cause))) { pending.delete(id); return; }
      }
      if (pending.get(id) === timer) {
        if (Date.now() < until) schedule(); else pending.delete(id);
      }
    }, 5000);
    pending.set(id, timer);
  }
  schedule();
}
