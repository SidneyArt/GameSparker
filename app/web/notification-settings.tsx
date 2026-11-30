import { uiText } from './language.ts';
import { useEffect, useState } from 'react';
import { describeError } from './api.ts';
import { desktop } from './desktop.ts';
import { allowNotifications, notificationPermission, notificationSound, saveNotificationSound, showNotification, subscribeNotificationPreferences } from './notifications.ts';
import type { PermissionState } from './notifications.ts';
import { Icon } from './workspace-chrome.tsx';

const labels = { granted: '已授权', default: '允许通知', denied: '已阻止', unsupported: '当前不可用', embedded: '当前不可用' };
export function NotificationSettings() {
  const [permission, setPermission] = useState<PermissionState>();
  const [sound, setSound] = useState(notificationSound);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    const refresh = () => { void notificationPermission().then(value => { if (live) setPermission(value); })
      .catch(cause => { if (live) setError(describeError(cause)); }); };
    refresh(); window.addEventListener('focus', refresh);
    const unsubscribe = subscribeNotificationPreferences(() => { setSound(notificationSound()); refresh(); });
    return () => { live = false; unsubscribe(); window.removeEventListener('focus', refresh); };
  }, []);
  async function act(kind: 'refresh' | 'permission' | 'test') {
    setBusy(true); setNotice(''); setError('');
    try {
      if (kind === 'test') {
        await showNotification('Game Sparker', uiText('这是一条测试通知。'));
        setNotice('测试通知已发送。');
      } else {
        const next = kind === 'refresh' ? await notificationPermission() : await allowNotifications(permission !== 'granted');
        setPermission(next);
        if (kind === 'refresh') setNotice('通知权限已刷新。');
      }
    } catch (cause) { setError(describeError(cause)); }
    finally { setBusy(false); }
  }
  const canChange = permission === 'default' || permission === 'granted';
  return <>
    <header className="settings-subheading"><h3 className="settings-section-title">{uiText("桌面通知")}</h3><button type="button" className="plain" disabled={busy} onClick={() => void act('refresh')}><Icon name="refresh" />{uiText("刷新")}</button></header>
    <div className="settings-group">
      <div className="settings-row"><div>{uiText("通知权限")}<small>{permission === 'unsupported' ? desktop ? uiText("请使用新版 Windows 客户端接收通知。") : uiText("请使用桌面客户端，或通过 HTTPS 打开工作区。")
          : permission === 'embedded' ? uiText("请在浏览器标签页中直接打开工作区后开启通知。")
          : permission === 'denied' ? uiText("请在浏览器的网站权限中允许通知，然后刷新。") : uiText("离开会话后，在 Agent 完成或处理失败时提醒。")}</small></div>
        <button disabled={busy || !canChange} title={permission === 'granted' ? uiText("点击停用桌面通知") : undefined}
          onClick={() => void act('permission')}>{uiText(permission ? labels[permission] : '读取中…')}</button></div>
      <div className="settings-row"><div>{uiText("播放声音")}<small>{uiText("收到桌面通知时播放声音")}</small></div>
        <button type="button" role="switch" className="host-provider-switch" aria-label={uiText("播放声音")} aria-checked={sound}
          onClick={() => { saveNotificationSound(!sound); setSound(!sound); }}><span /></button></div>
      <div className="settings-row"><div>{uiText("测试通知")}<small>{uiText("使用当前设置发送测试通知")}</small></div>
        <button disabled={busy || permission !== 'granted'} onClick={() => void act('test')}>{uiText("发送")}</button></div>
    </div>
    <p className={'settings-note ' + (error ? 'error' : 'muted')} role="status">{uiText(error || notice)}</p>
  </>;
}
