const electron = require('electron');
const { app, BrowserWindow, WebContentsView, Menu, dialog, ipcMain, nativeImage, nativeTheme, protocol, screen, session, shell, utilityProcess } = electron;
const { createHash, randomInt, randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { once } = require('node:events');
const { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require('node:fs');
const { mkdir, realpath, rmdir, unlink } = require('node:fs/promises');
const { hostname } = require('node:os');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { promisify } = require('node:util');
const { assetDownloadUrl, isAssetDownload, matchesLocalAsset, saveDownloadedAsset, saveLocalAsset } = require('./local-save.cjs');
const { findPhotoshop, openPhotoshop } = require('./photoshop.cjs');
const { ProjectDirectories } = require('./project-directories.cjs');
const { fileShortcuts } = require('./file-shortcuts.cjs');
const { createLocalSample } = require('./project-sample.cjs');
const { fileDragCache } = require('./file-drag.cjs');
const { localProjectLibrary } = require('./local-project-library.cjs');
const { VersionFolders, responseBytes } = require('./version-folders.cjs');
const { registerNotifications } = require('./notifications.cjs');
const { registerBrowserTabs, previewScheme } = require('./browser-tabs.cjs');
const { registerLocalAgent } = require('./local-agent.cjs');
const { registerProjectTerminals, sshTerminalLocation } = require('./project-terminals.cjs');
const { registerAccount } = require('./account.cjs');
const { quitForUpdate, registerUpdates } = require('./update.cjs');
const { desktopLanguage } = require('./language.cjs');
const { desktopTheme } = require('./theme.cjs');
const { localWorkspaceUrl, parseWorkspaceSetting, startLocalWorkspace } = require('./workspace-service.cjs');

protocol.registerSchemesAsPrivileged([{ scheme: previewScheme, privileges: { standard: true, secure: true } }]);

// Keep the existing workspace, sign-in and single-instance lock across the display-name change.
if (!app.commandLine.hasSwitch('user-data-dir')) {
  const profile = path.join(app.getPath('appData'), 'GameSparker');
  mkdirSync(profile, { recursive: true });
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
}

const icon = path.join(__dirname, 'gamesparker.ico');
// Match the workspace header's 40 px content area plus the 1 px top edge.
const captionHeight = 41;
const workspaceBackground = light => light ? '#ffffff' : '#202123';
function caption(light, zoom = 1, { guide, shades } = { guide: false, shades: 0 }) {
  // Match the guide's --base or the workspace's --topbar-fill under any modal backdrops.
  const fill = guide ? workspaceBackground(light) : light ? '#f9f9f9' : '#242529';
  const base = [1, 3, 5].map(index => parseInt(fill.slice(index, index + 2), 16));
  const shade = [10, 11, 16];
  const transmission = (70 / 255) ** shades;
  const color = '#' + base.map((value, i) =>
    Math.round(shade[i] + (value - shade[i]) * transmission).toString(16).padStart(2, '0')).join('');
  return { color, symbolColor: light && !shades ? '#242529' : '#d5d8dd', height: Math.round(captionHeight * zoom) };
}

function revealWorkspaceWindow(window) {
  if (window.isDestroyed()) return;
  window.show();
  if (window.isMinimized()) window.restore();
  window.focus();
}

async function installUpdate(window, installer) {
  // Wait for Electron to release the executable and shut down its workspace before starting NSIS.
  const attempt = path.join(path.dirname(installer), randomUUID());
  const ready = attempt + '.started';
  const permission = attempt + '.install-ready';
  const encode = lines => Buffer.from(lines.join('\n'), 'utf16le').toString('base64');
  const helper = encode([
    '$ErrorActionPreference = "Stop"',
    '$parentProcess = Get-Process -Id ([int]$env:GAMESPARKER_UPDATE_PARENT)',
    '[IO.File]::WriteAllText($env:GAMESPARKER_UPDATE_READY, "1")',
    'if (!$parentProcess.WaitForExit(120000)) { exit 1 }',
    'if (!(Test-Path -LiteralPath $env:GAMESPARKER_UPDATE_PERMISSION -PathType Leaf)) { exit 1 }',
    'Remove-Item -LiteralPath $env:GAMESPARKER_UPDATE_PERMISSION -Force',
    "Start-Process -FilePath $env:GAMESPARKER_UPDATE_INSTALLER -ArgumentList '/S','--updated','--force-run' -WindowStyle Hidden",
  ]);
  const bootstrap = encode([
    '$ErrorActionPreference = "Stop"',
    "$helper = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand',$env:GAMESPARKER_UPDATE_HELPER -WindowStyle Hidden -PassThru",
    '[Console]::Write($helper.Id.ToString())',
  ]);
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const permit = () => writeFileSync(permission, '', { flag: 'wx' });
  let helperPid;
  try {
    const { stdout } = await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', bootstrap], {
      windowsHide: true, timeout: 12_000,
      env: {
        ...process.env, GAMESPARKER_UPDATE_PARENT: String(process.pid), GAMESPARKER_UPDATE_INSTALLER: installer,
        GAMESPARKER_UPDATE_HELPER: helper, GAMESPARKER_UPDATE_READY: ready, GAMESPARKER_UPDATE_PERMISSION: permission,
      },
    });
    const pid = Number(stdout);
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) throw new Error('Update helper did not start');
    helperPid = pid;
    for (let i = 0; i < 100 && !existsSync(ready); i++) await wait(100);
    if (!existsSync(ready)) throw new Error('Update helper did not acquire the application process');
    await unlink(ready);
    window.once('closed', permit);
    await quitForUpdate(app, window);
  } catch (error) {
    if (helperPid) {
      try { process.kill(helperPid); } catch { /* The helper already exited. */ }
    }
    await unlink(ready).catch(() => {});
    throw error;
  } finally {
    window.removeListener('closed', permit);
  }
}

function configuredWorkspace() {
  if (process.env.GAMESPARKER_DESKTOP_URL) return parseWorkspaceSetting(process.env.GAMESPARKER_DESKTOP_URL);
  if (!app.isPackaged) return new URL('http://127.0.0.1:8770');
  try {
    return parseWorkspaceSetting(readFileSync(path.join(path.dirname(process.execPath), 'workspace-url.txt'), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function loadDesktopSplash(window, language, show) {
  // Keep the exact last animation frame above the workspace while it navigates and boots.
  const view = new WebContentsView({ webPreferences: {
    preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false,
    backgroundThrottling: false,
  } });
  const contents = view.webContents;
  view.setBackgroundColor('#00000000');
  window.contentView.addChildView(view);
  const resize = () => {
    const [width, height] = window.getContentSize();
    view.setBounds({ x: 0, y: 0, width, height });
  };
  resize();
  window.on('resize', resize);
  const lifetime = new AbortController();
  const dispose = () => {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    window.removeListener('resize', resize);
    window.removeListener('closed', dispose);
    if (!window.isDestroyed()) window.contentView.removeChildView(view);
    if (!contents.isDestroyed()) contents.close();
  };
  window.once('closed', dispose);
  const animated = Promise.race([
    once(contents.ipc, 'desktop:startup-finished', { signal: lifetime.signal }),
    wait(1900, undefined, { signal: lifetime.signal }),
  ]);
  const query = { lang: language, variant: String(randomInt(3)) };
  const finished = Promise.all([contents.loadFile(path.join(__dirname, 'startup.html'), { query }).then(show), animated])
    .then(() => true, () => { dispose(); show(); return false; });
  let dismissing = false;
  async function dismiss() {
    if (dismissing || lifetime.signal.aborted) return;
    dismissing = true;
    if (!(await finished) || lifetime.signal.aborted) return;
    try {
      await contents.executeJavaScript(`
        matchMedia('(prefers-reduced-motion: reduce)').matches
          ? undefined
          : document.getElementById('startup').animate(
            [{ opacity: 1 }, { opacity: 0 }], { duration: 200, easing: 'ease-out', fill: 'forwards' }
          ).finished.then(() => undefined)
      `);
    } catch { /* The window can close during the fade. */ }
    finally { dispose(); }
  }
  return { finished, dismiss };
}

async function openWorkspace(workspace, startingService) {
  let directory;
  let choosing = false;
  let choosingProject = false;
  let exploring = false;
  const savedAssets = new Map();
  const workspaceKey = createHash('sha256').update(workspace.origin).digest('hex').slice(0, 16);
  const partition = 'persist:gamesparker-' + workspaceKey;
  const userData = app.getPath('userData');
  await mkdir(userData, { recursive: true });
  const language = desktopLanguage(path.join(userData, 'language-' + workspaceKey + '.txt'));
  const versionFolders = new VersionFolders(path.join(userData, 'version-folders-' + workspaceKey + '.json'));
  await versionFolders.load();
  const browserSession = session.fromPartition(partition);
  browserSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  browserSession.setPermissionCheckHandler(() => false);
  const theme = desktopTheme(path.join(userData, 'theme-' + workspaceKey + '.txt'));
  nativeTheme.themeSource = theme.preference;
  Menu.setApplicationMenu(null);
  const workArea = screen.getPrimaryDisplay().workArea;
  const width = Math.min(1440, workArea.width);
  const height = Math.min(1056, workArea.height);
  const afterUpdate = process.platform === 'win32' && app.commandLine.hasSwitch('updated');
  const splashColor = '#161a20';
  const window = new BrowserWindow({ show: false, width, height, minWidth: Math.min(420, width), minHeight: Math.min(320, height),
    x: workArea.x + Math.round((workArea.width - width) / 2), y: workArea.y + Math.round((workArea.height - height) / 2), icon,
    title: app.getName(), titleBarStyle: 'hidden', titleBarOverlay: { ...caption(false), color: splashColor },
    backgroundColor: splashColor,
    webPreferences: { session: browserSession, sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: path.join(__dirname, 'preload.cjs') } });
  const show = () => {
    if (afterUpdate) revealWorkspaceWindow(window);
    else if (!window.isDestroyed()) window.show();
  };
  const workspaceContents = window.webContents;
  let captionSurface = { guide: false, shades: 0 };
  if (startingService) {
    const previous = await theme.restoreLegacy(workspaceContents);
    if (window.isDestroyed()) return;
    if (previous) nativeTheme.themeSource = previous;
  }
  const startup = loadDesktopSplash(window, language.current(), show);
  const [localService, playedStartup] = await Promise.all([startingService, startup.finished]);
  if (window.isDestroyed()) return;
  localService?.connect(browserSession);
  const fetchAsset = (url, init = {}) => {
    const timeout = AbortSignal.timeout(60_000);
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    return browserSession.fetch(url, { ...init, credentials: 'include', redirect: 'error', signal });
  };
  const localSample = createLocalSample(versionFolders, { userData, workspaceKey, origin: workspace.origin, load: fetchAsset });
  const projectDirectories = new ProjectDirectories(versionFolders, async projectId => {
    const url = new URL('/api/projects/' + projectId + '/location', workspace.origin);
    try { return JSON.parse(await responseBytes(await fetchAsset(url.href), 16 * 1024)); }
    catch { throw new Error('无法从工作区验证工程目录，请检查连接和项目权限。'); }
  });

  const localLibrary = localProjectLibrary(projectDirectories, workspace.origin, fetchAsset, bytes => localAgent.exportBlenderFbx(bytes),
    path.join(userData, 'pending-model-overwrites-' + workspaceKey));
  const shortcuts = fileShortcuts(path.join(userData, 'file-shortcuts-' + workspaceKey + '.json'));

  async function saveAssetCopy(url, target, options) {
    const filename = await saveDownloadedAsset(await fetchAsset(url), target, app.getPath('temp'), {
      ...options, unlimitedAssets: workspace.origin === localWorkspaceUrl.origin,
    });
    savedAssets.set(url, { directory: target, filename });
    return filename;
  }

  function showError(message) {
    if (!window.isDestroyed()) void dialog.showMessageBox(window, { type: 'error', title: app.getName(), message: language.text(message) });
  }

  async function chooseDirectory(title = '选择素材保存目录') {
    if (choosing) return false;
    choosing = true;
    try {
      const chosen = await dialog.showOpenDialog(window, { title: language.text(title),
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
  if (localService) require('./ssh-workspace.cjs').registerSshWorkspaces({ ipcMain, fromWorkspace, window, localService });
  registerAccount({ ipcMain, window, shell, safeStorage: electron.safeStorage, fromWorkspace, userData, resources: app.isPackaged ? process.resourcesPath : undefined });
  const updates = registerUpdates({
    ipcMain, window, fromWorkspace,
    currentVersion: app.getVersion(),
    repository: 'SidneyArt/GameSparker',
    publicKey: app.isPackaged && process.platform === 'win32' && process.arch === 'x64'
      ? readFileSync(path.join(__dirname, 'update-public-key.pem'), 'utf8') : undefined,
    fetchRelease: (url, options) => electron.net.fetch(url, options),
    downloadDirectory: path.join(userData, 'updates'),
    install: installer => installUpdate(window, installer),
    openExternal: url => shell.openExternal(url),
  });
  const checkInBackground = () => void updates.check({ background: true });
  checkInBackground();
  const updateTimer = setInterval(checkInBackground, 15 * 60_000);
  updateTimer.unref();
  window.once('closed', () => clearInterval(updateTimer));
  let captionDrag;
  ipcMain.on('desktop:caption-drag', (event, phase, x, y) => {
    if (!fromWorkspace(event) || window.isFullScreen()) return;
    if (phase === 'maximize') {
      if (window.isMaximized()) window.unmaximize(); else window.maximize();
      return;
    }
    if (phase === 'end') { captionDrag = undefined; return; }
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (phase === 'start') { captionDrag = { x, y, bounds: window.getBounds() }; return; }
    if (phase !== 'move' || !captionDrag) return;
    let dx = x - captionDrag.x, dy = y - captionDrag.y;
    if (window.isMaximized()) {
      if (Math.abs(dx) + Math.abs(dy) < 5) return;
      const fraction = (captionDrag.x - captionDrag.bounds.x) / captionDrag.bounds.width;
      window.unmaximize();
      const bounds = window.getNormalBounds();
      captionDrag = { x, y, bounds: { ...bounds, x: x - bounds.width * fraction, y: y - 16 } };
      dx = dy = 0;
    }
    window.setPosition(Math.round(captionDrag.bounds.x + dx), Math.round(captionDrag.bounds.y + dy));
  });
  ipcMain.handle('desktop:identity', event => fromWorkspace(event) ? { hostname: hostname(), version: app.getVersion() } : undefined);
  const dragFiles = fileDragCache({ tempRoot: app.getPath('temp'), origin: workspace.origin, fetchAsset });
  const remoteCopyCaches = new Map();
  ipcMain.handle('desktop:copy-files', async (event, files, remoteOrigin) => {
    if (!fromWorkspace(event)) throw Error('工作区来源无效。');
    let cache = dragFiles;
    if (remoteOrigin) {
      const url = new URL(remoteOrigin);
      const client = localService?.projectHosts.get(url.hostname);
      if (!client || url.origin !== remoteOrigin || url.protocol !== 'https:') throw Error('远程工作区未连接。');
      if (!remoteCopyCaches.has(url.origin)) remoteCopyCaches.set(url.origin,fileDragCache({
        tempRoot:app.getPath('temp'), origin:url.origin, unlimitedAssets:true, fetchAsset:address=>client.request(new URL(address).pathname),
      }));
      cache = remoteCopyCaches.get(url.origin);
    }
    const token = await cache.prepare(files);
    let written;
    if (!cache.start(token, paths=>{written=require('./file-clipboard.cjs').writeFileDrop(paths);})) throw Error('请重新选择文件。');
    await written;
  });
  ipcMain.handle('desktop:paste-files',event=>{if(fromWorkspace(event))workspaceContents.paste();});
  const dragIcon = nativeImage.createFromPath(icon).resize({ width: 24 });
  let fileDragActive = false;
  ipcMain.handle('desktop:file-drag:prepare', async (event, files) => {
    if (!fromWorkspace(event)) throw new Error('无权拖出当前工作区的文件。');
    const token = await dragFiles.prepare(files);
    return { token, files: dragFiles.references(token) };
  });
  ipcMain.on('desktop:file-drag:start', (event, token) => {
    if (!fromWorkspace(event) || fileDragActive || typeof token !== 'string') return;
    fileDragActive = true;
    try {
      if (dragIcon.isEmpty() || !dragFiles.start(token, files => workspaceContents.startDrag({ files, icon: dragIcon }))) {
        showError('文件未准备好，请重新拖出。');
      }
    } catch {
      showError('无法拖出选中的文件。');
    } finally {
      fileDragActive = false;
      if (!workspaceContents.isDestroyed()) workspaceContents.send('desktop:file-drag:end', token);
    }
  });
  const exitBrowserFullscreen = registerBrowserTabs({ electron, window, workspace, workspaceKey, fromWorkspace, fetchAsset,
    uiText: language.text, zoomWorkspace });
  const localAgent = registerLocalAgent({ app, ipcMain, window, workspace, fromWorkspace, directoryFor: id => projectDirectories.probeLocal(id),
    writeAsset: localLibrary.writeAgentAsset, changeEntry: localLibrary.changeEntry,
    repository: projectDirectories.vcs.bind(projectDirectories),
    request: (url, options) => browserSession.fetch(url, { ...options, credentials: 'include', redirect: 'error' }) });
  const terminals = registerProjectTerminals({ ipcMain, window, fromWorkspace, locationFor: async (projectId, remoteOrigin, signal) => {
    if (remoteOrigin !== undefined) {
      const origin = typeof remoteOrigin === 'string' && URL.parse(remoteOrigin);
      const client = origin && origin.origin === remoteOrigin && origin.protocol === 'https:'
        ? localService?.projectHosts.get(origin.hostname) : undefined;
      if (!client) throw new Error('请先打开对应的 SSH 工作区。');
      return sshTerminalLocation(client, projectId, signal);
    }
    const url = new URL('/api/bootstrap', workspace.origin);
    const catalog = JSON.parse(await responseBytes(await fetchAsset(url.href, { signal }), 4 * 1024 * 1024));
    const project = Array.isArray(catalog.projects) && catalog.projects.find(item => item.id === projectId && item.role === 'owner');
    if (catalog.trial || !project) throw new Error('当前工程不允许打开终端。');
    if (project.location?.host.kind === 'ssh') return project.location;
    if (project.location?.host.kind === 'local' || project.tutorial && project.localSample) {
      const directory = await projectDirectories.probeLocal(projectId);
      if (directory && (!project.location || project.location.directory === directory)) return { host: { kind: 'local' }, directory };
    }
    throw new Error('请先在本机客户端连接工程目录。');
  } });
  ipcMain.handle('desktop:open-media-result', async (event, hostId, jobId) => {
    if (!fromWorkspace(event) || typeof hostId !== 'string' || hostId.length > 520 ||
        !(hostId === 'service' || hostId === 'local' || hostId.startsWith('ssh:')) ||
        typeof jobId !== 'string' || !/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(jobId)) throw new Error('生成文件标识无效。');
    const path = '/api/hosts/' + encodeURIComponent(hostId) + '/agent-settings/media-jobs/' + jobId;
    const result = JSON.parse(await responseBytes(await fetchAsset(new URL(path, workspace.origin).href), 32 * 1024));
    const target = typeof result.url === 'string' ? URL.parse(result.url) : null;
    if (result.state !== 'done' || !target || target.protocol !== 'https:' || target.username || target.password) throw new Error('生成文件链接已失效。');
    await shell.openExternal(target.href);
  });
  const shortcutActions = {
    list: projectId => shortcuts.list(projectId),
    choose: async projectId => {
      const picked = await dialog.showOpenDialog(window, {
        title: language.text('添加本机快捷入口'), properties: ['openFile'],
        filters: [{ name: language.text('HTML 或 Windows 应用程序'), extensions: ['html', 'htm', 'exe'] }],
      });
      return picked.canceled || !picked.filePaths[0] ? null : shortcuts.add(projectId, picked.filePaths[0]);
    },
    open: async (projectId, id) => {
      const { filename, kind } = await shortcuts.resolve(projectId, id);
      if (kind === 'exe' && process.platform !== 'win32') throw new Error('请在 Windows 客户端启动此应用程序。');
      const error = await shell.openPath(filename);
      if (error) throw new Error('无法打开快捷入口。' + error);
    },
    remove: (projectId, id) => shortcuts.remove(projectId, id),
  };
  for (const [action, handler] of Object.entries(shortcutActions)) {
    ipcMain.handle('desktop:file-shortcut:' + action, (event, ...args) => {
      if (!fromWorkspace(event)) throw new Error('无权访问快捷入口。');
      return handler(...args);
    });
  }
  registerNotifications({ window, fromWorkspace, userData, workspaceKey, revealWorkspace: exitBrowserFullscreen });
  const versionFolderActions = {
    list: projectId => versionFolders.list(projectId),
    choose: async () => {
      const picked = await dialog.showOpenDialog(window, { title: language.text('选择本机版本目录'), properties: ['openDirectory'] });
      return picked.canceled || !picked.filePaths[0] ? null : versionFolders.choose(picked.filePaths[0]);
    },
    create: data => versionFolders.create(data),
    remove: id => versionFolders.remove(id),
    scan: id => versionFolders.scan(id),
    read: (id, relative) => versionFolders.read(id, relative),
    download: (id, change) => versionFolders.download(id, change, workspace.origin, fetchAsset),
    finish: (id, baseline) => versionFolders.finish(id, baseline),
  };
  for (const [action, handler] of Object.entries(versionFolderActions)) {
    ipcMain.handle('desktop:version-folder:' + action, (event, ...args) => {
      if (!fromWorkspace(event)) throw new Error('无权访问本机版本目录。');
      return handler(...args);
    });
  }
  const projectDirectoryActions = {
    choose: async () => {
      if (choosingProject) return null;
      choosingProject = true;
      try {
        const picked = await dialog.showOpenDialog(window, { title: language.text('选择本机工程目录'), properties: ['openDirectory'] });
        return picked.canceled || !picked.filePaths[0] ? null : projectDirectories.choose(picked.filePaths[0]);
      } finally { choosingProject = false; }
    },
    browse: (host, directory) => projectDirectories.browse(host, directory),
    prepare: request => projectDirectories.prepare(request),
    prepareSvn: (projectId, svnUrl, choiceId) => projectDirectories.prepareSvn(projectId, svnUrl, choiceId),
    bind: (projectId, preparationId) => projectDirectories.bind(projectId, preparationId),
    link: projectId => projectDirectories.link(projectId),
    probeLocal: projectId => projectDirectories.probeLocal(projectId),
    locateFile: async (projectId, relative) => {
      const entry = await projectDirectories.locateFile(projectId,relative);
      if (entry.file) shell.showItemInFolder(entry.file);
      else if (await shell.openPath(entry.directory)) throw Error('无法打开文件夹。');
    },
    localCatalog: localLibrary.catalog,
    readLocal: localLibrary.read,
    saveLocal: localLibrary.save,
    saveLocalModel: localLibrary.saveModel,
    saveLocalModelFile: (id, intent, recover) => localLibrary.saveModel(id, intent, recover, true),
    createLocalFolder: localLibrary.mkdir,
    changeLocalEntry: localLibrary.changeEntry,
    localSample,
    vcs: (id, provider, action, value) => projectDirectories.vcs(id, provider, action, value),
    svn: (projectId, action, argument) => projectDirectories.svn(projectId, action, argument),
  };
  for (const [action, handler] of Object.entries(projectDirectoryActions)) {
    ipcMain.handle('desktop:project-directory:' + action, (event, ...args) => {
      if (!fromWorkspace(event)) throw new Error('无权访问工程目录。');
      return handler(...args);
    });
  }
  ipcMain.handle('desktop:choose-directory', event => fromWorkspace(event) ? chooseDirectory() : false);
  ipcMain.handle('desktop:open-in-explorer', async (event, request) => {
    if (!fromWorkspace(event) || exploring) return { status: 'cancelled' };
    const { projectId, folder, asset } = request ?? {};
    if (versionFolders.managedLink(projectId)?.host.kind === 'ssh') return { status: 'unlinked' };
    const url = asset && assetDownloadUrl(asset.fileUrl, workspace.origin);
    if (asset && (!url || !asset.fileUrl.startsWith('/api/projects/' + projectId + '/')
      || typeof asset.sha256 !== 'string' || !/^[\da-f]{64}$/.test(asset.sha256))) {
      return { status: 'error', message: '无法识别选中版本的地址。' };
    }
    exploring = true;
    let filename;
    try {
      const local = await versionFolders.explorerTarget(projectId, folder, asset);
      if (local.path) {
        if (asset) shell.showItemInFolder(local.path);
        else if (await shell.openPath(local.path)) throw new Error('无法打开文件夹。');
        return { status: 'opened' };
      }
      if (!asset) return local;
      const saved = savedAssets.get(url);
      if (saved && await realpath(saved.directory).catch(() => null) === saved.directory) {
        const file = path.join(saved.directory, saved.filename);
        if (await matchesLocalAsset(file, asset.sha256)) {
          shell.showItemInFolder(file);
          return { status: 'opened' };
        }
      }
      if (!directory && !(await chooseDirectory('选择原文件保存目录'))) return { status: 'cancelled' };
      const target = directory;
      filename = await saveAssetCopy(url, target, { imageOnly: false, sha256: asset.sha256 });
      shell.showItemInFolder(path.join(target, filename));
      return { status: 'opened', filename };
    } catch {
      return { status: 'error', message: filename ? '原文件已保存，未能在资源管理器中定位。'
        : '无法在资源管理器中打开。请检查本机目录和工作区连接。' };
    } finally {
      exploring = false;
    }
  });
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
      filename = await saveAssetCopy(url, target);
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
    window.setBackgroundColor(workspaceBackground(light));
    window.setTitleBarOverlay(caption(light, workspaceContents.getZoomFactor(), captionSurface));
  }
  function zoomWorkspace(event, input) {
    if (input.type !== 'keyDown' || !input.control || input.alt || input.meta) return false;
    const current = workspaceContents.getZoomLevel();
    let level;
    if (['+', '=', 'Add'].includes(input.key) || input.code === 'NumpadAdd') level = current + 0.5;
    else if (['-', 'Subtract'].includes(input.key) || input.code === 'NumpadSubtract') level = current - 0.5;
    else if (input.key === '0') level = 0;
    else return false;
    event.preventDefault();
    workspaceContents.setZoomLevel(Math.max(-3, Math.min(4, level)));
    updateWindowTheme();
    return true;
  }
  workspaceContents.on('did-finish-load', updateWindowTheme);
  workspaceContents.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isSameDocument && (captionSurface.guide || captionSurface.shades)) {
      captionSurface = { guide: false, shades: 0 };
      updateWindowTheme();
    }
  });
  ipcMain.on('desktop:caption-surface', (event, surface) => {
    if (!fromWorkspace(event) || typeof surface?.guide !== 'boolean'
      || !Number.isSafeInteger(surface.shades) || surface.shades < 0) return;
    captionSurface = { guide: surface.guide, shades: surface.shades };
    updateWindowTheme();
  });
  nativeTheme.on('updated', updateWindowTheme);
  window.once('closed', () => nativeTheme.off('updated', updateWindowTheme));
  ipcMain.on('desktop:set-theme', (event, preference) => {
    if (!fromWorkspace(event) || !theme.update(preference)) return;
    nativeTheme.themeSource = preference;
    updateWindowTheme();
  });
  ipcMain.on('desktop:set-language', (event, preference) => {
    if (fromWorkspace(event)) language.update(preference);
  });
  workspaceContents.on('before-input-event', (event, input) => {
    if (zoomWorkspace(event, input)) return;
    if (terminals.focused() || input.type !== 'keyDown' || input.isAutoRepeat || !input.control || input.alt || input.meta) return;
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
      if (!target.username && !target.password && ((!localService && target.origin === workspace.origin) || target.origin === 'https://auth.openai.com')) {
        void shell.openExternal(target.href).catch(() => showError('无法在系统浏览器中打开链接。'));
      }
    }
    return { action: 'deny' };
  });

  browserSession.on('will-download', (event, item, contents) => {
    const target = directory;
    const mime = item.getMimeType().split(';', 1)[0].trim().toLowerCase();
    const urls = item.getURLChain();
    if (!target || contents !== workspaceContents || !item.hasUserGesture() || item.getInitiatorOrigin() !== workspace.origin
        || !isAssetDownload(urls, mime, workspace.origin)) return;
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
        savedAssets.set(urls[0], { directory: target, filename });
        if (!workspaceContents.isDestroyed()) workspaceContents.send('desktop:asset-saved', filename);
      } catch {
        showError('未能保存原文件。请检查连接和保存目录后重试。');
      } finally {
        await Promise.allSettled([unlink(stagedFile), unlink(stagedFile + '.crdownload')]);
        await rmdir(staging).catch(() => {});
      }
    });
  });

  const entry = new URL(workspace);
  if (playedStartup) {
    entry.searchParams.set('desktop-splash', 'overlay');
    workspaceContents.ipc.once('desktop:workspace-startup-ready', () => void startup.dismiss());
  }
  async function loadWorkspace() {
    await workspaceContents.loadURL(entry.href);
    if (playedStartup) {
      // Older hosted workspaces may not send the ready signal.
      const fallback = setTimeout(() => void startup.dismiss(), 10_000);
      fallback.unref();
      entry.searchParams.delete('desktop-splash');
    }
  }
  if (localService) {
    await loadWorkspace();
    void localService.exited.then(() => {
      if (window.isDestroyed()) return;
      dialog.showErrorBox(app.getName(), `本机项目服务已退出，请重新打开 Game Sparker。\n日志位于 ${localService.logPath}`);
      app.quit();
    });
    return;
  }

  let reconnecting = false;
  const loadReconnectPage = async () => {
    await workspaceContents.loadFile(path.join(__dirname, 'reconnecting.html'), { query: { lang: language.current() } });
    void startup.dismiss();
    entry.searchParams.delete('desktop-splash');
  };
  const lifetime = new AbortController();
  window.once('closed', () => lifetime.abort());
  async function reconnectWorkspace() {
    if (reconnecting || lifetime.signal.aborted) return;
    reconnecting = true;
    let pause = 1000;
    try {
      await loadReconnectPage();
      while (!lifetime.signal.aborted) {
        await wait(pause, undefined, { signal: lifetime.signal });
        try {
          const response = await browserSession.fetch(workspace.href, { method: 'HEAD', cache: 'no-store',
            redirect: 'error', signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(10_000)]) });
          if (response.ok) {
            try { await loadWorkspace(); return; }
            catch { if (!lifetime.signal.aborted) await loadReconnectPage(); }
          }
        } catch { /* A later probe will retry the same configured address. */ }
        pause = Math.min(pause * 2, 15_000);
      }
    } catch (error) {
      if (!lifetime.signal.aborted) showError(error.message);
    } finally { reconnecting = false; }
  }
  workspaceContents.on('did-fail-load', (_event, code, _detail, url, mainFrame) => {
    if (mainFrame && code !== -3 && URL.canParse(url) && new URL(url).origin === workspace.origin) void reconnectWorkspace();
  });
  void loadWorkspace().catch(reconnectWorkspace);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const [window] = BrowserWindow.getAllWindows();
    if (!window || (!window.isVisible() && !window.isMinimized())) return;
    revealWorkspaceWindow(window);
  });
  void app.whenReady().then(startDesktop);
}

async function startDesktop() {
  const launch = new AbortController();
  try {
    app.setAppUserModelId('com.gamesparker.desktop');
    if (process.platform === 'win32') app.setToastActivatorCLSID('{B412403B-42C4-4E98-9EAD-6805D092D227}');
    const workspace = configuredWorkspace();
    if (workspace) {
      await openWorkspace(workspace);
      return;
    }
    const startingService = startLocalWorkspace(app, utilityProcess, launch.signal);
    void startingService.catch(() => {});
    app.once('will-quit', event => {
      event.preventDefault();
      launch.abort();
      void startingService.then(service => service.stop(), () => {}).finally(() => app.quit());
    });
    await openWorkspace(localWorkspaceUrl, startingService);
  } catch (error) {
    if (launch.signal.aborted) return;
    dialog.showErrorBox('Game Sparker 启动失败', error.message);
    app.quit();
  }
}
app.on('window-all-closed', () => app.quit());
