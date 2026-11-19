const { app, BrowserWindow, Menu, WebContentsView, dialog, ipcMain, session, shell } = require('electron');
const { createHash } = require('node:crypto');
const { mkdtempSync, readFileSync } = require('node:fs');
const { realpath, rmdir, unlink } = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { isAssetDownload, parseWorkspaceUrl, saveLocalAsset } = require('./local-save.cjs');

const titleBarHeight = 36;
const titleBarColor = '#28292d';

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

async function openWorkspace(workspace) {
  let directory;
  let choosing = false;
  const partition = 'persist:gamesparker-' + createHash('sha256').update(workspace.origin).digest('hex').slice(0, 16);
  const browserSession = session.fromPartition(partition);
  browserSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  browserSession.setPermissionCheckHandler(() => false);
  Menu.setApplicationMenu(null);
  const protectedPreferences = { sandbox: true, contextIsolation: true, nodeIntegration: false };
  const titleBarPage = path.join(__dirname, 'titlebar.html');
  const window = new BrowserWindow({ width: 1440, height: 900, minWidth: 420, minHeight: 320, show: false,
    title: 'GameSparker', backgroundColor: titleBarColor, titleBarStyle: 'hidden',
    titleBarOverlay: { color: titleBarColor, symbolColor: '#d5d8dd', height: titleBarHeight },
    webPreferences: { ...protectedPreferences, preload: path.join(__dirname, 'titlebar-preload.cjs') } });
  const view = new WebContentsView({ webPreferences: { ...protectedPreferences, session: browserSession } });
  const workspaceContents = view.webContents;
  view.setBackgroundColor('#202124');
  window.contentView.addChildView(view);
  function fitWorkspace() {
    const { width, height } = window.getContentBounds();
    view.setBounds({ x: 0, y: titleBarHeight, width, height: Math.max(0, height - titleBarHeight) });
  }
  window.on('resize', fitWorkspace);
  fitWorkspace();

  function status(message, detail = message) {
    if (window.isDestroyed()) return;
    window.setTitle(`GameSparker · ${message}`);
    window.webContents.send('desktop:status', message, detail);
  }

  function showError(message) {
    if (!window.isDestroyed()) void dialog.showMessageBox(window, { type: 'error', title: 'GameSparker', message });
  }

  async function chooseDirectory() {
    if (choosing) return;
    choosing = true;
    try {
      const chosen = await dialog.showOpenDialog(window, { title: '选择素材保存目录',
        defaultPath: directory ?? app.getPath('downloads'), properties: ['openDirectory'] });
      if (chosen.canceled || !chosen.filePaths[0]) return;
      directory = await realpath(chosen.filePaths[0]);
      status(`保存到 ${path.basename(directory) || directory}`, directory);
    } catch {
      showError('无法访问此目录，请选择另一个保存目录。');
    } finally {
      choosing = false;
    }
  }

  function fromTitleBar(event) {
    return event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame
      && event.senderFrame?.url === pathToFileURL(titleBarPage).href;
  }
  ipcMain.handle('desktop:choose-directory', async event => { if (fromTitleBar(event)) await chooseDirectory(); });
  ipcMain.handle('desktop:refresh', event => {
    if (fromTitleBar(event)) workspaceContents.reload();
  });
  window.on('closed', () => {
    ipcMain.removeHandler('desktop:choose-directory');
    ipcMain.removeHandler('desktop:refresh');
    if (!workspaceContents.isDestroyed()) workspaceContents.close();
  });
  for (const contents of [window.webContents, workspaceContents]) {
    contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || input.isAutoRepeat || !input.control || input.alt || input.meta) return;
      if (input.shift && input.key.toLowerCase() === 's') {
        event.preventDefault();
        void chooseDirectory();
      } else if (!input.shift && input.key.toLowerCase() === 'r') {
        event.preventDefault();
        workspaceContents.reload();
      }
    });
  }

  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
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
        status(`已保存 ${filename}`, path.join(target, filename));
      } catch {
        status('保存失败');
        showError('未能保存原图。请检查连接和保存目录后重试。');
      } finally {
        await Promise.allSettled([unlink(stagedFile), unlink(stagedFile + '.crdownload')]);
        await rmdir(staging).catch(() => {});
      }
    });
  });

  await window.loadFile(titleBarPage);
  window.show();
  void workspaceContents.loadURL(workspace.href).catch(() => {
    status('工作区连接失败');
    showError(`无法打开 ${workspace.href}。请检查连接后重启客户端。`);
  });
}

app.whenReady().then(async () => {
  try {
    await openWorkspace(configuredWorkspace());
  } catch (error) {
    dialog.showErrorBox('GameSparker 启动失败', error.message);
    app.quit();
  }
});
app.on('window-all-closed', () => app.quit());
