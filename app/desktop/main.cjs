const { app, BrowserWindow, Menu, dialog, session, shell } = require('electron');
const { createHash } = require('node:crypto');
const { mkdtempSync, readFileSync } = require('node:fs');
const { realpath, rmdir, unlink } = require('node:fs/promises');
const path = require('node:path');
const { isAssetDownload, parseWorkspaceUrl, saveLocalAsset } = require('./local-save.cjs');

function configuredWorkspace() {
  if (process.env.GAMESPARKER_DESKTOP_URL) return parseWorkspaceUrl(process.env.GAMESPARKER_DESKTOP_URL);
  if (app.isPackaged) {
    try {
      return parseWorkspaceUrl(readFileSync(path.join(path.dirname(process.execPath), 'workspace-url.txt'), 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return parseWorkspaceUrl('http://127.0.0.1:8770');
}

function openWorkspace(workspace) {
  let directory;
  const partition = 'persist:gamesparker-' + createHash('sha256').update(workspace.origin).digest('hex').slice(0, 16);
  const browserSession = session.fromPartition(partition);
  browserSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  browserSession.setPermissionCheckHandler(() => false);
  const window = new BrowserWindow({ width: 1440, height: 900, title: 'GameSparker',
    webPreferences: { session: browserSession, sandbox: true, contextIsolation: true, nodeIntegration: false } });

  function status(message) {
    if (!window.isDestroyed()) window.setTitle(`GameSparker · ${message}`);
  }

  function showError(message) {
    if (!window.isDestroyed()) void dialog.showMessageBox(window, { type: 'error', title: 'GameSparker', message });
  }

  async function chooseDirectory() {
    try {
      const chosen = await dialog.showOpenDialog(window, { title: '选择素材保存目录',
        defaultPath: directory ?? app.getPath('downloads'), properties: ['openDirectory'] });
      if (chosen.canceled || !chosen.filePaths[0]) return;
      directory = await realpath(chosen.filePaths[0]);
      installMenu();
      status(`保存目录 ${directory}`);
    } catch {
      showError('无法访问此目录，请选择另一个保存目录。');
    }
  }

  function installMenu() {
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { label: '本机保存', submenu: [
        { label: '选择保存目录…', accelerator: 'Ctrl+Shift+S', click: () => void chooseDirectory() },
        { label: directory ?? '尚未选择保存目录', enabled: false },
      ] },
      { label: '视图', submenu: [{ role: 'reload', label: '刷新' }] },
    ]));
  }

  installMenu();
  window.on('page-title-updated', event => event.preventDefault());
  function limitNavigation(event) {
    if (!URL.canParse(event.url) || new URL(event.url).origin !== workspace.origin) event.preventDefault();
  }
  window.webContents.on('will-navigate', limitNavigation);
  window.webContents.on('will-redirect', limitNavigation);
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (URL.canParse(url)) {
      const target = new URL(url);
      if (!target.username && !target.password && (target.origin === workspace.origin || target.origin === 'https://auth.openai.com')) {
        void shell.openExternal(target.href).catch(() => showError('无法在系统浏览器中打开链接。'));
      }
    }
    return { action: 'deny' };
  });

  browserSession.on('will-download', (event, item, contents) => {
    const target = directory;
    const mime = item.getMimeType();
    if (!target || contents !== window.webContents || !item.hasUserGesture() || item.getInitiatorOrigin() !== workspace.origin
        || !isAssetDownload(item.getURLChain(), mime, workspace.origin)) return;
    const original = item.getFilename();
    let staging;
    try {
      staging = mkdtempSync(path.join(app.getPath('temp'), 'gamesparker-save-'));
    } catch {
      event.preventDefault();
      showError('无法准备下载文件，请检查本机临时目录。');
      return;
    }
    const stagedFile = path.join(staging, 'asset');
    item.setSavePath(stagedFile);
    item.once('done', async (_doneEvent, state) => {
      try {
        if (state === 'cancelled') return;
        if (state !== 'completed') throw new Error('下载中断');
        const filename = await saveLocalAsset(stagedFile, target, original, mime);
        status(`已保存 ${filename}`);
      } catch {
        status('保存失败');
        showError('未能保存原图。请检查连接和保存目录后重试。');
      } finally {
        await Promise.allSettled([unlink(stagedFile), unlink(stagedFile + '.crdownload')]);
        await rmdir(staging).catch(() => {});
      }
    });
  });

  const load = () => window.loadURL(workspace.href).catch(() => {
    status('工作区连接失败');
    showError(`无法打开 ${workspace.href}。请检查连接后重启客户端。`);
  });
  void load();
}

app.whenReady().then(() => {
  try {
    openWorkspace(configuredWorkspace());
  } catch (error) {
    dialog.showErrorBox('GameSparker 启动失败', error.message);
    app.quit();
  }
});
app.on('window-all-closed', () => app.quit());
