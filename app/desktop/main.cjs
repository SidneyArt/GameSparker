const { app, BrowserWindow, Menu, dialog, ipcMain, nativeTheme, session, shell } = require('electron');
const { createHash } = require('node:crypto');
const { mkdtempSync, readFileSync } = require('node:fs');
const { mkdir, realpath, rmdir, unlink } = require('node:fs/promises');
const path = require('node:path');
const { assetDownloadUrl, isAssetDownload, parseWorkspaceUrl, saveDownloadedAsset, saveLocalAsset } = require('./local-save.cjs');
const { findPhotoshop, openPhotoshop } = require('./photoshop.cjs');
const { VersionFolders } = require('./version-folders.cjs');

const icon = path.join(__dirname, 'gamesparker.ico');
const caption = light => ({ color: light ? '#f5f5f5' : '#28292d', symbolColor: light ? '#242529' : '#d5d8dd', height: 46 });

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
  const workspaceKey = createHash('sha256').update(workspace.origin).digest('hex').slice(0, 16);
  const partition = 'persist:gamesparker-' + workspaceKey;
  const userData = app.getPath('userData');
  await mkdir(userData, { recursive: true });
  const versionFolders = new VersionFolders(path.join(userData, 'version-folders-' + workspaceKey + '.json'));
  await versionFolders.load();
  const browserSession = session.fromPartition(partition);
  browserSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  browserSession.setPermissionCheckHandler(() => false);
  Menu.setApplicationMenu(null);
  const window = new BrowserWindow({ width: 1440, height: 900, minWidth: 420, minHeight: 320, icon,
    title: 'GameSparker', titleBarStyle: 'hidden', titleBarOverlay: caption(false), backgroundColor: '#202124',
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
  const versionFolderActions = {
    list: projectId => versionFolders.list(projectId),
    choose: async () => {
      const picked = await dialog.showOpenDialog(window, { title: '选择本机版本目录', properties: ['openDirectory'] });
      return picked.canceled || !picked.filePaths[0] ? null : versionFolders.choose(picked.filePaths[0]);
    },
    create: data => versionFolders.create(data),
    remove: id => versionFolders.remove(id),
    scan: id => versionFolders.scan(id),
    read: (id, relative) => versionFolders.read(id, relative),
    download: (id, change) => versionFolders.download(id, change, workspace.origin,
      url => browserSession.fetch(url, { credentials: 'include', redirect: 'error', signal: AbortSignal.timeout(60_000) })),
    finish: (id, baseline) => versionFolders.finish(id, baseline),
  };
  for (const [action, handler] of Object.entries(versionFolderActions)) {
    ipcMain.handle('desktop:version-folder:' + action, (event, ...args) => {
      if (!fromWorkspace(event)) throw new Error('无权访问本机版本目录。');
      return handler(...args);
    });
  }
  ipcMain.handle('desktop:choose-directory', event => fromWorkspace(event) ? chooseDirectory() : false);
  ipcMain.handle('desktop:open-in-photoshop', async (event, filePath) => {
    if (!fromWorkspace(event)) return null;
    const url = assetDownloadUrl(filePath, workspace.origin);
    if (!url) return { error: '无法识别选中版本的原图地址。' };
    let filename;
    try {
      const photoshop = await findPhotoshop();
      if (!photoshop) return { error: '找不到 Photoshop。请确认本机已安装 Adobe Photoshop。' };
      if (!directory && !(await chooseDirectory())) return null;
      const target = directory;
      const response = await browserSession.fetch(url, { credentials: 'include', redirect: 'error', signal: AbortSignal.timeout(60_000) });
      filename = await saveDownloadedAsset(response, target, app.getPath('temp'));
      await openPhotoshop(photoshop, path.join(target, filename));
      return { filename };
    } catch {
      return { error: filename ? `已保存 ${filename}。未能启动 Photoshop。`
        : '未能保存原图。请检查连接和保存目录后重试。' };
    }
  });
  function updateWindowTheme() {
    if (window.isDestroyed()) return;
    const light = !nativeTheme.shouldUseDarkColors;
    window.setBackgroundColor(light ? '#ffffff' : '#202124');
    window.setTitleBarOverlay(caption(light));
  }
  nativeTheme.on('updated', updateWindowTheme);
  window.once('closed', () => nativeTheme.off('updated', updateWindowTheme));
  ipcMain.on('desktop:set-theme', (event, preference) => {
    if (!fromWorkspace(event) || !['light', 'dark', 'system'].includes(preference)) return;
    nativeTheme.themeSource = preference;
    updateWindowTheme();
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
    const mime = item.getMimeType().split(';', 1)[0].trim().toLowerCase();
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
        showError('未能保存原文件。请检查连接和保存目录后重试。');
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

app.whenReady().then(async () => {
  try {
    app.setAppUserModelId('com.gamesparker.desktop');
    await openWorkspace(configuredWorkspace());
  } catch (error) {
    dialog.showErrorBox('GameSparker 启动失败', error.message);
    app.quit();
  }
});
app.on('window-all-closed', () => app.quit());
