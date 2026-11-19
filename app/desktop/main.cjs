const { app, BrowserWindow, Menu, dialog, ipcMain, nativeTheme, session, shell } = require('electron');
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
  let choosing = false;
  const partition = 'persist:gamesparker-' + createHash('sha256').update(workspace.origin).digest('hex').slice(0, 16);
  const browserSession = session.fromPartition(partition);
  browserSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  browserSession.setPermissionCheckHandler(() => false);
  Menu.setApplicationMenu(null);
  const window = new BrowserWindow({ width: 1440, height: 900, minWidth: 420, minHeight: 320,
    title: 'GameSparker', frame: false, backgroundColor: '#202124',
    webPreferences: { session: browserSession, sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: path.join(__dirname, 'preload.cjs') } });
  const workspaceContents = window.webContents;

  function showError(message) {
    if (!window.isDestroyed()) void dialog.showMessageBox(window, { type: 'error', title: 'GameSparker', message });
  }

  async function chooseDirectory() {
    if (choosing) return false;
    choosing = true;
    try {
      const chosen = await dialog.showOpenDialog(window, { title: '选择素材保存目录',
        defaultPath: directory ?? app.getPath('downloads'), properties: ['openDirectory'] });
      if (chosen.canceled || !chosen.filePaths[0]) return false;
      directory = await realpath(chosen.filePaths[0]);
      return true;
    } catch {
      showError('无法访问此目录，请选择另一个保存目录。');
      return false;
    } finally {
      choosing = false;
    }
  }

  function fromWorkspace(event) {
    const frame = event.senderFrame;
    return event.sender === workspaceContents && frame === workspaceContents.mainFrame
      && frame && URL.canParse(frame.url) && new URL(frame.url).origin === workspace.origin;
  }
  ipcMain.handle('desktop:choose-directory', event => fromWorkspace(event) ? chooseDirectory() : false);
  ipcMain.on('desktop:set-theme', (event, theme) => {
    if (!fromWorkspace(event) || (theme !== 'light' && theme !== 'dark')) return;
    nativeTheme.themeSource = theme;
    window.setBackgroundColor(theme === 'light' ? '#eef1f6' : '#202124');
  });
  workspaceContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.isAutoRepeat || !input.control || input.alt || input.meta) return;
    if (input.shift && input.key.toLowerCase() === 's') {
      event.preventDefault();
      void chooseDirectory();
    } else if (!input.shift && input.key.toLowerCase() === 'r') {
      event.preventDefault();
      workspaceContents.reload();
    }
  });

  function limitNavigation(event) {
    if (!URL.canParse(event.url) || new URL(event.url).origin !== workspace.origin) event.preventDefault();
  }
  workspaceContents.on('will-navigate', limitNavigation);
  workspaceContents.on('will-redirect', limitNavigation);
  workspaceContents.setWindowOpenHandler(({ url }) => {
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
    if (!target || contents !== workspaceContents || !item.hasUserGesture() || item.getInitiatorOrigin() !== workspace.origin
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
        if (!workspaceContents.isDestroyed()) workspaceContents.send('desktop:asset-saved', filename);
      } catch {
        showError('未能保存原图。请检查连接和保存目录后重试。');
      } finally {
        await Promise.allSettled([unlink(stagedFile), unlink(stagedFile + '.crdownload')]);
        await rmdir(staging).catch(() => {});
      }
    });
  });

  void workspaceContents.loadURL(workspace.href).catch(() => {
    showError(`无法打开 ${workspace.href}。请检查连接后重启客户端。`);
  });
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
