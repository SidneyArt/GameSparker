const { app, ipcMain, Notification, shell } = require('electron');
const { access, mkdir, unlink, writeFile } = require('node:fs/promises');
const path = require('node:path');

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function agentTarget(input) {
  const { projectId, conversationId, runId } = input ?? {};
  if ([projectId, conversationId, runId].every(value => typeof value === 'string' && uuid.test(value))) {
    return { projectId: projectId.toLowerCase(), conversationId: conversationId.toLowerCase(), runId: runId.toLowerCase() };
  }
}

function escapeXml(value) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
  return value.toWellFormed().replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/[&<>"']/g, character => entities[character]);
}

function registerNotifications({ window, fromWorkspace, userData, workspaceKey, revealWorkspace }) {
  const permissionFile = path.join(userData, 'notifications-' + workspaceKey + '.enabled');
  const launchPrefix = 'gamesparker-agent:' + workspaceKey + ':';
  const useActivator = process.platform === 'win32' && typeof Notification.handleActivation === 'function';
  const activeNotices = new Set();
  let pendingTarget;
  function open(target) {
    if (window.isDestroyed()) return;
    if (target) revealWorkspace?.();
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
    if (target) {
      pendingTarget = target;
      window.webContents.send('desktop:notification-open');
    }
  }
  if (useActivator) Notification.handleActivation(details => {
    if (details.type !== 'click' || typeof details.arguments !== 'string' || !details.arguments.startsWith(launchPrefix)) return;
    const [projectId, conversationId, runId, extra] = details.arguments.slice(launchPrefix.length).split('/');
    const target = extra === undefined && agentTarget({ projectId, conversationId, runId });
    if (target) open(target);
  });

  async function permission() {
    if (!Notification.isSupported()) return 'unsupported';
    try { await access(permissionFile); return 'granted'; }
    catch (error) { if (error.code === 'ENOENT') return 'default'; throw error; }
  }
  function handle(channel, action) {
    ipcMain.handle(channel, (event, ...args) => {
      if (!fromWorkspace(event)) throw new Error('仅工作区可使用桌面通知。');
      return action(...args);
    });
  }
  handle('desktop:notification-take-target', () => {
    const target = pendingTarget;
    pendingTarget = undefined;
    return target;
  });
  let registered = false;
  async function registerShortcut() {
    if (registered || process.platform !== 'win32' || !app.isPackaged) return;
    const programs = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
    await mkdir(programs, { recursive: true });
    const name = app.getName();
    if (!shell.writeShortcutLink(path.join(programs, name + '.lnk'), {
      target: process.execPath, cwd: path.dirname(process.execPath), description: name,
      appUserModelId: 'com.gamesparker.desktop', toastActivatorClsid: app.toastActivatorCLSID,
    })) throw new Error('无法向 Windows 注册 Game Sparker 通知。');
    registered = true;
  }
  handle('desktop:notification-permission', permission);
  handle('desktop:notification-allow', async enabled => {
    if (enabled === true && Notification.isSupported()) {
      await registerShortcut();
      await writeFile(permissionFile, '', { mode: 0o600 });
    } else if (enabled === false) {
      await unlink(permissionFile).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
    return permission();
  });
  handle('desktop:notification-show', async (title, body, silent, destination) => {
    if (await permission() !== 'granted') throw new Error('请先允许桌面通知。');
    if (typeof title !== 'string' || typeof body !== 'string' || typeof silent !== 'boolean') throw new Error('通知格式有误。');
    const target = agentTarget(destination);
    if (destination !== undefined && !target) throw new Error('通知的会话地址无效。');
    await registerShortcut();
    title = title.slice(0, 100);
    body = body.slice(0, 240);
    const nativeTarget = useActivator && target;
    const launch = target && launchPrefix + [target.projectId, target.conversationId, target.runId].join('/');
    const toastXml = nativeTarget ? `<toast launch="${launch}" activationType="foreground"><visual><binding template="ToastGeneric"><text>${escapeXml(title)}</text><text>${escapeXml(body)}</text></binding></visual>${silent ? '<audio silent="true"/>' : ''}</toast>` : undefined;
    const notice = new Notification({ title, body, silent, toastXml });
    activeNotices.add(notice);
    const release = () => activeNotices.delete(notice);
    // A visible Windows toast can deliver its click directly to the live instance.
    notice.once('click', () => { release(); open(target); });
    notice.once('close', release);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        release();
        reject(new Error('系统未确认显示，请检查 Windows 通知设置。'));
      }, 7000);
      notice.once('show', () => { clearTimeout(timer); resolve(); });
      notice.once('failed', () => {
        clearTimeout(timer);
        release();
        reject(new Error('发送失败，请检查 Windows 的通知权限。'));
      });
      notice.show();
    });
  });
}
module.exports = { registerNotifications };
