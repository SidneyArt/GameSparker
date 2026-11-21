const { app, ipcMain, Notification, shell } = require('electron');
const { access, mkdir, unlink, writeFile } = require('node:fs/promises');
const path = require('node:path');

function registerNotifications({ window, fromWorkspace, userData, workspaceKey }) {
  const permissionFile = path.join(userData, 'notifications-' + workspaceKey + '.enabled');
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
  let registered = false;
  async function registerShortcut() {
    if (registered || process.platform !== 'win32' || !app.isPackaged) return;
    const programs = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
    await mkdir(programs, { recursive: true });
    if (!shell.writeShortcutLink(path.join(programs, 'GameSparker.lnk'), {
      target: process.execPath, cwd: path.dirname(process.execPath), description: 'GameSparker',
      appUserModelId: 'com.gamesparker.desktop', toastActivatorClsid: app.toastActivatorCLSID,
    })) throw new Error('无法向 Windows 注册 GameSparker 通知。');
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
  handle('desktop:notification-show', async (title, body, silent) => {
    if (await permission() !== 'granted') throw new Error('请先允许桌面通知。');
    if (typeof title !== 'string' || typeof body !== 'string' || typeof silent !== 'boolean') throw new Error('通知格式有误。');
    await registerShortcut();
    const notice = new Notification({ title: title.slice(0, 100), body: body.slice(0, 240), silent });
    notice.on('click', () => {
      if (window.isDestroyed()) return;
      if (window.isMinimized()) window.restore();
      window.show(); window.focus();
    });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('系统未确认显示，请检查 Windows 通知设置。')), 7000);
      notice.once('show', () => { clearTimeout(timer); resolve(); });
      notice.once('failed', () => { clearTimeout(timer); reject(new Error('发送失败，请检查 Windows 的通知权限。')); });
      notice.show();
    });
  });
}
module.exports = { registerNotifications };
