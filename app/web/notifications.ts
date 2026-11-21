import type { AgentRun } from '../shared/contracts.ts';
import { runnerNames } from '../shared/contracts.ts';
import { api } from './api.ts';
import { desktop } from './desktop.ts';

export type PermissionState = NotificationPermission | 'unsupported';
const soundKey = 'gamesparker-notification-sound';
export function notificationSound() { return localStorage.getItem(soundKey) !== 'off'; }
export function saveNotificationSound(on: boolean) { localStorage.setItem(soundKey, on ? 'on' : 'off'); }

export async function notificationPermission(): Promise<PermissionState> {
  if (desktop?.notifications) return desktop.notifications.permission();
  if (!desktop && window.isSecureContext && 'Notification' in window) return Notification.permission;
  return 'unsupported';
}

export async function allowNotifications(enabled: boolean): Promise<PermissionState> {
  if (desktop?.notifications) return desktop.notifications.allow(enabled);
  return Notification.requestPermission();
}

export async function showNotification(title: string, body: string, tag?: string) {
  const silent = !notificationSound();
  if (desktop?.notifications) return desktop.notifications.show(title, body, silent);
  const notice = new Notification(title, { body, silent, tag });
  notice.onclick = () => { window.focus(); notice.close(); };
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
export async function notifyRun(run: AgentRun, projectName: string, visible: boolean) {
  stopBackgroundCheck(run.id);
  if (run.status !== 'succeeded' && run.status !== 'failed') return;
  if (visible && !document.hidden && document.hasFocus()) return;
  if (await notificationPermission() !== 'granted') return;
  const runner = runnerNames[run.runner];
  await showNotification(runner + (run.status === 'failed' ? ' 处理失败' : ' 已完成'), projectName + ' · ' + run.prompt.slice(0, 96), run.id);
}
export function watchBackgroundRun(projectId: string, projectName: string, id: string) {
  stopBackgroundCheck(id);
  const until = Date.now() + 24 * 60 * 60 * 1000;
  function schedule() {
    const timer = setTimeout(async () => {
      try {
        if (await notificationPermission() !== 'granted') { pending.delete(id); return; }
        const run = await api<AgentRun>(`/projects/${projectId}/runs/${id}`, { signal: AbortSignal.timeout(15_000) });
        if (pending.get(id) !== timer) return;
        if (run.status !== 'queued' && run.status !== 'running') {
          await notifyRun(run, projectName, false); return;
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
