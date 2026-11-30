const { randomUUID } = require('node:crypto');
const { writeFile } = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { pickElement } = require('./browser-picker.cjs');
const { controlPage } = require('./browser-control.cjs');
const { lanNetworks, startHtmlPreview } = require('./lan-html-preview.cjs');
const { responseBytes } = require('./version-folders.cjs');
const { displayOverlay, paintDisplayOverlay } = require('./browser-display-overlay.cjs');

const previewScheme = 'gamesparker-preview';
const idPattern = '[\\da-f]{8}(?:-[\\da-f]{4}){3}-[\\da-f]{12}';
const tabId = new RegExp('^' + idPattern + '$', 'i');
const revision = 'revision=[a-f0-9]{64}';
const output = 'output=' + idPattern;
const gameQuery = `(?:\\?(?:${revision}(?:&${output})?|${output}(?:&${revision})?))?`;
const previewRoute = new RegExp(`^/api/projects/${idPattern}/(?:assets/${idPattern}/versions/${idPattern}/html-preview|(?:conversations/${idPattern}/)?runs/${idPattern}/html-game${gameQuery})$`, 'i');
const assetPreviewRoute = new RegExp(`^(/api/projects/${idPattern}/assets/${idPattern})/versions/${idPattern}/html-preview$`, 'i');
const maxPngLength = 8 * 1024 * 1024;
const emulatedScrollbarStyle = ':root, :root body { scrollbar-width: none !important; }';

function previewPolicy(response) {
  const policy = response.headers.get('content-security-policy');
  if (policy?.startsWith('sandbox allow-scripts;') && response.headers.get('content-type')?.startsWith('text/html')) return policy;
}

function browserUrl(value) {
  if (typeof value !== 'string' || value.length > 8192) return undefined;
  const url = URL.parse(value);
  if (url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href;
}

function registerBrowserTabs({ electron, window, workspace, workspaceKey, fromWorkspace, fetchAsset, uiText = text => text, zoomWorkspace }) {
  const { ClipboardItem, WebContentsView, app, clipboard, dialog, ipcMain, nativeImage, session, shell } = electron;
  const appContents = window.webContents;
  const browserSession = session.fromPartition('persist:gamesparker-browser-' + workspaceKey);
  const pages = new Map();
  const previews = new Map();
  let fullscreenPage;
  let enteredWindowFullscreen = false;
  const previewFor = url => previews.get(url.split('#', 1)[0]);
  const pickerWorld = 1004;
  const send = (id, event) => {
    if (!appContents.isDestroyed()) appContents.send('desktop:browser-event', { id, ...event });
  };

  function prepareSession(partition) {
    partition.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    partition.setPermissionCheckHandler(() => false);
    partition.protocol.handle(previewScheme, async request => {
      const entry = previewFor(request.url);
      if (entry?.partition !== partition || request.method !== 'GET') return new Response(null, { status: 404 });
      try {
        const response = await fetchAsset(new URL(entry.document.previewUrl, workspace.origin).href);
        const policy = previewPolicy(response);
        if (!response.ok || !policy) {
          return new Response(null, { status: response.ok ? 403 : response.status });
        }
        return new Response(response.body, { headers: {
          'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': policy, 'Cache-Control': 'no-store',
        } });
      } catch { return new Response(null, { status: 502 }); }
    });
  }
  prepareSession(browserSession);

  function pageIdentity(page) {
    const current = page.pending ?? page.contents.getURL();
    const document = previewFor(current)?.document;
    return { url: document ? undefined : browserUrl(current), filename: document?.filename,
      title: document?.filename || page.contents.getTitle().slice(0, 240), loading: page.contents.isLoadingMainFrame() };
  }

  function update(page) {
    const { contents } = page;
    if (contents.isDestroyed()) return;
    const current = page.pending ?? contents.getURL();
    const document = previewFor(current)?.document;
    if (page.lan && (page.lan.previewUrl !== document?.previewUrl || page.error)) stopLan(page);
    const target = document ? { kind: 'document', document } : browserUrl(current) ? { kind: 'url', url: current } : page.target;
    send(page.id, { type: 'state', state: { target, title: document?.filename || contents.getTitle().slice(0, 240),
      loading: contents.isLoadingMainFrame(), back: contents.navigationHistory.canGoBack(), forward: contents.navigationHistory.canGoForward(), error: page.error } });
  }

  function cancelPick(page) {
    if (!page?.picking || page.contents.isDestroyed()) return;
    void page.contents.executeJavaScriptInIsolatedWorld(pickerWorld, [{ code: 'globalThis.gameSparkerCancelPick?.()' }]).catch(() => {});
  }

  function createPage(id, automated) {
    // The shared tab does not inherit the cookies or saved sessions of manually opened pages.
    const partition = automated ? session.fromPartition('gamesparker-agent-browser-' + randomUUID(), { cache: false }) : browserSession;
    if (automated) prepareSession(partition);
    const view = new WebContentsView({ webPreferences: { session: partition, sandbox: true, contextIsolation: true, nodeIntegration: false,
      webviewTag: false, disableDialogs: true } });
    const contents = view.webContents;
    view.setVisible(false);
    window.contentView.addChildView(view);
    const page = { id, view, contents, partition, automated, previewUrls: new Set(), picker: 0 };
    pages.set(id, page);
    contents.on('focus', () => { if (page.visible) send(id, { type: 'activate' }); });
    contents.on('dom-ready', () => {
      if (page.device) emulateDevice(page, page.view.getBounds(), page.device);
      page.documentReady = true;
      syncEmulatedScrollbars(page);
      if (page.displayOverlay) paintDisplayOverlay(contents, page.displayOverlay);
    });
    const allowPage = url => Boolean(browserUrl(url) || page.previewUrls.has(url.split('#', 1)[0]));
    const limit = event => { if (event.isMainFrame !== false && !allowPage(event.url)) event.preventDefault(); };
    contents.on('will-navigate', limit);
    contents.on('will-redirect', limit);
    contents.setWindowOpenHandler(({ url }) => {
      const target = browserUrl(url);
      if (target && page.visible) send(page.id, { type: 'open', url: target });
      return { action: 'deny' };
    });
    contents.on('did-start-navigation', details => {
      if (!details.isMainFrame) return;
      if (!details.isSameDocument) {
        page.documentReady = false;
        page.scrollbarStyle = undefined;
      }
      page.picker++;
      page.picking = false;
      page.error = undefined;
      const next = browserUrl(details.url), document = previewFor(details.url)?.document;
      page.pending = details.url;
      if (document) page.target = { kind: 'document', document };
      else if (next) page.target = { kind: 'url', url: next };
      update(page);
    });
    contents.on('did-fail-load', (_event, code, detail, _url, mainFrame) => {
      if (!mainFrame || code === -3) return;
      page.error = detail || '网页加载失败。';
      update(page);
    });
    contents.on('render-process-gone', () => { page.error = '网页已停止响应，请重新加载。'; update(page); });
    for (const event of ['did-navigate', 'did-navigate-in-page']) contents.on(event, () => { page.pending = undefined; update(page); });
    for (const event of ['did-stop-loading', 'page-title-updated']) contents.on(event, () => update(page));
    contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || !page.visible) return;
      const key = input.key.toLowerCase();
      if (fullscreenPage === page && ['escape', 'f11'].includes(key)) {
        event.preventDefault(); leaveFullscreen(); return;
      }
      if (fullscreenPage !== page && zoomWorkspace?.(event, input)) return;
      if (input.control && !input.shift && key === 'l') {
        event.preventDefault(); leaveFullscreen(); appContents.focus(); send(id, { type: 'focus' });
      } else if (input.control && key === 'r') {
        event.preventDefault(); (input.shift ? contents.reloadIgnoringCache() : contents.reload());
      } else if (input.alt && ['arrowleft', 'arrowright'].includes(key)) {
        event.preventDefault(); move(page, key === 'arrowleft' ? 'back' : 'forward');
      }
    });
    return page;
  }

  function move(page, action) {
    const history = page.contents.navigationHistory;
    if (action === 'back' && history.canGoBack()) history.goBack();
    if (action === 'forward' && history.canGoForward()) history.goForward();
  }

  function stopLan(page) {
    page.lan?.preview?.close();
    page.lan = undefined;
  }

  async function shareLan(id, previewUrl, address) {
    const page = pages.get(id);
    const current = page && !page.contents.isDestroyed() && page.contents.getURL().split('#', 1)[0];
    const document = current && page.previewUrls.has(current) && previewFor(current)?.document;
    if (!document || document.previewUrl !== previewUrl || page.pending || page.error || page.contents.isLoadingMainFrame()) {
      throw new Error('请先打开可试玩的 HTML 文件。');
    }
    const networks = lanNetworks();
    const selected = address === undefined ? networks[0] : networks.find(network => network.address === address);
    if (!selected) throw new Error('未找到可用的局域网网卡，请检查电脑的网络连接。');
    const list = networks.map(({ name, address }) => ({ name, address }));
    const previous = page.lan;
    if (previous?.previewUrl === previewUrl && previous.address === selected.address && previous.preview) {
      return { url: previous.preview.url, qr: previous.preview.qr, address: selected.address, networks: list };
    }

    stopLan(page);
    const sharing = { previewUrl, address: selected.address, preview: undefined };
    page.lan = sharing;
    const changed = () => new Error('预览页已切换，请重新打开手机预览。');
    try {
      const response = await fetchAsset(new URL(document.previewUrl, workspace.origin).href);
      const policy = previewPolicy(response);
      if (!response.ok || !policy) throw new Error('无法载入此 HTML 预览。');
      const bytes = await responseBytes(response, Infinity);
      if (page.lan !== sharing) throw changed();
      const preview = await startHtmlPreview(selected, bytes, policy, response.headers.get('permissions-policy'));
      if (page.lan !== sharing) {
        preview.close();
        throw changed();
      }
      sharing.preview = preview;
      return { url: preview.url, qr: preview.qr, address: selected.address, networks: list };
    } catch (error) {
      if (page.lan === sharing) stopLan(page);
      throw error;
    }
  }

  function close(id) {
    const page = pages.get(id);
    if (!page) return;
    page.visible = false;
    stopLan(page);
    pages.delete(id);
    if (fullscreenPage === page) leaveFullscreen();
    for (const url of page.previewUrls) previews.delete(url);
    closeDevTools(page);
    if (!window.isDestroyed()) window.contentView.removeChildView(page.view);
    if (!page.contents.isDestroyed()) page.contents.close();
    if (page.automated) {
      page.partition.protocol.unhandle(previewScheme);
      void page.partition.clearStorageData().catch(() => {});
    }
  }

  function closeDevTools(page) {
    const tools = page.devtools;
    if (!tools) return;
    page.devtools = undefined;
    if (!page.contents.isDestroyed()) page.contents.closeDevTools();
    if (!window.isDestroyed()) window.contentView.removeChildView(tools);
    if (!tools.webContents.isDestroyed()) tools.webContents.close();
    if (pages.has(page.id)) renderSurface(page);
  }

  function toggleDevTools(page) {
    if (page.devtools) { closeDevTools(page); return; }
    const tools = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
    page.devtools = tools;
    tools.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    tools.webContents.on('will-navigate', event => event.preventDefault());
    window.contentView.addChildView(tools);
    page.contents.once('devtools-closed', () => { if (page.devtools === tools) closeDevTools(page); });
    page.contents.setDevToolsWebContents(tools.webContents);
    page.contents.openDevTools({ mode: 'detach', activate: false });
    renderSurface(page);
  }

  function emulateDevice(page, bounds, size) {
    page.contents.enableDeviceEmulation({ screenPosition: 'desktop', viewSize: size,
      scale: Math.min(bounds.width / size.width, bounds.height / size.height), deviceScaleFactor: 1 });
  }

  function syncEmulatedScrollbars(page) {
    if (!page.documentReady) return;
    if (page.device && !page.scrollbarStyle) {
      page.scrollbarStyle = page.contents.insertCSS(emulatedScrollbarStyle, { cssOrigin: 'user' }).catch(() => undefined);
    } else if (!page.device && page.scrollbarStyle) {
      const style = page.scrollbarStyle;
      page.scrollbarStyle = undefined;
      void style.then(key => key && page.contents.removeInsertedCSS(key)).catch(() => {});
    }
  }

  function renderSurface(page) {
    if (window.isDestroyed()) return;
    const [w, h] = window.getContentSize();
    const surface = !fullscreenPage ? page.surface
      : fullscreenPage === page ? { bounds: { x: 0, y: 0, width: w, height: h } } : null;
    if (!surface) {
      page.devtools?.setVisible(false);
      if (page.visible) { cancelPick(page); page.visible = false; page.view.setVisible(false); }
      return;
    }
    const { x, y, width, height } = surface.bounds ?? {};
    if (![x, y, width, height].every(Number.isFinite)) return;
    const zoom = fullscreenPage ? 1 : appContents.getZoomFactor();
    const left = Math.min(w, Math.max(0, Math.round(x * zoom)));
    const top = Math.min(h, Math.max(0, Math.round(y * zoom)));
    const bounds = { x: left, y: top, width: Math.min(w - left, Math.round(width * zoom)), height: Math.min(h - top, Math.round(height * zoom)) };
    if (bounds.width < 1 || bounds.height < 1) {
      page.devtools?.setVisible(false);
      if (page.visible) { cancelPick(page); page.visible = false; page.view.setVisible(false); }
      return;
    }
    if (page.devtools) {
      const toolsHeight = Math.floor(bounds.height * 0.45);
      bounds.height -= toolsHeight;
      page.devtools.setBounds({ ...bounds, y: top + bounds.height, height: toolsHeight });
      page.devtools.setVisible(toolsHeight > 0);
    }
    const device = surface.device;
    const size = device && [device.width, device.height].every(value => Number.isInteger(value) && value >= 200 && value <= 5120) ? device : undefined;
    const fit = size ? Math.min(bounds.width / size.width, bounds.height / size.height) : 1;
    const cornerRadius = size && Number.isFinite(surface.cornerRadius)
      ? Math.max(0, Math.min(Math.round(surface.cornerRadius * fit), Math.floor(Math.min(bounds.width, bounds.height) / 2))) : 0;
    if (cornerRadius !== (page.cornerRadius ?? 0)) {
      page.view.setBorderRadius(cornerRadius);
      page.cornerRadius = cornerRadius;
    }
    const next = JSON.stringify([bounds, size]);
    if (next !== page.layout) {
      page.view.setBounds(bounds);
      if (size) emulateDevice(page, bounds, size);
      else if (page.device) page.contents.disableDeviceEmulation();
      page.device = size;
      syncEmulatedScrollbars(page);
      page.layout = next;
    }
    const display = size ? displayOverlay(surface) : undefined;
    if (JSON.stringify(display) !== JSON.stringify(page.displayOverlay)) {
      page.displayOverlay = display;
      paintDisplayOverlay(page.contents, display);
    }
    page.visible = true;
    page.view.setVisible(true);
  }

  function leaveFullscreen(restoreWindow = true) {
    if (!fullscreenPage) return;
    fullscreenPage = undefined;
    const restore = restoreWindow && enteredWindowFullscreen;
    enteredWindowFullscreen = false;
    if (window.isDestroyed()) return;
    if (restore) window.setFullScreen(false);
    for (const page of pages.values()) renderSurface(page);
  }

  function enterFullscreen(page) {
    if (!page?.visible || page.error || page.contents.isDestroyed()) throw new Error('请在已打开的网页中进入全屏。');
    if (fullscreenPage === page) return;
    cancelPick(page);
    fullscreenPage = page;
    enteredWindowFullscreen = !window.isFullScreen();
    if (enteredWindowFullscreen) window.setFullScreen(true);
    for (const current of pages.values()) renderSurface(current);
    page.contents.focus();
  }

  async function capture(page, element) {
    if (!page.visible) throw new Error('请在当前浏览器页截图。');
    const url = page.contents.getURL();
    let image = await page.contents.capturePage();
    if (!page.visible || url !== page.contents.getURL() || image.isEmpty()) throw new Error('当前网页没有可截取的画面。');
    if (element) {
      const size = image.getSize();
      const scaleX = size.width / element.viewportWidth, scaleY = size.height / element.viewportHeight;
      const x = Math.max(0, Math.floor(element.x * scaleX)), y = Math.max(0, Math.floor(element.y * scaleY));
      const right = Math.min(size.width, Math.ceil((element.x + element.width) * scaleX));
      const bottom = Math.min(size.height, Math.ceil((element.y + element.height) * scaleY));
      if (!(right > x && bottom > y)) throw new Error('该元素不在当前可见区域。');
      image = image.crop({ x, y, width: right - x, height: bottom - y });
    }
    const maximum = Math.max(image.getSize().width, image.getSize().height);
    if (maximum > 3000) image = image.resize({ width: Math.round(image.getSize().width * 3000 / maximum) });
    let png = image.toPNG();
    while (png.length > maxPngLength - 4096 && image.getSize().width > 1) {
      image = image.resize({ width: Math.max(1, Math.floor(image.getSize().width * .75)) });
      png = image.toPNG();
    }
    const document = previewFor(url)?.document;
    return { png: 'data:image/png;base64,' + png.toString('base64'), url: document?.filename ?? browserUrl(url) ?? '',
      title: document?.filename || page.contents.getTitle().slice(0, 240), width: image.getSize().width, height: image.getSize().height,
      element: element && { selector: element.selector, text: element.text, viewportWidth: element.viewportWidth, viewportHeight: element.viewportHeight } };
  }

  function navigate(id, target, automated) {
    let url;
    if (target?.kind === 'url') url = browserUrl(target.url);
    else if (target?.kind !== 'document' || typeof target.document?.previewUrl !== 'string' ||
      !previewRoute.test(target.document.previewUrl) || typeof target.document.filename !== 'string') throw new Error('网页地址或 HTML 资源无效。');
    if (!url && target.kind !== 'document') throw new Error('请输入 HTTP 或 HTTPS 网址。');
    const page = pages.get(id) ?? createPage(id, automated);
    if (automated !== page.automated) throw new Error('无法切换页签的浏览会话。');
    cancelPick(page);
    page.error = undefined;
    page.target = target;
    if (target.kind === 'document') {
      const document = { previewUrl: target.document.previewUrl, filename: target.document.filename.slice(0, 255) };
      url = [...page.previewUrls].find(candidate => previews.get(candidate)?.document.previewUrl === document.previewUrl);
      if (!url) {
        url = previewScheme + '://document/' + randomUUID();
        page.previewUrls.add(url);
        previews.set(url, { partition: page.contents.session, document });
      }
    }
    page.pending = url;
    const pending = page.contents.loadURL(url);
    update(page);
    return { page, pending };
  }

  const handlers = {
    navigate: (id, target, automated) => { void navigate(id, target, automated === true).pending.catch(() => {}); },
    reloadDocument: (id, currentPreviewUrl, latest) => {
      const page = pages.get(id);
      if (!page || page.contents.isDestroyed() || page.contents.isLoadingMainFrame()) return;
      const current = page.contents.getURL().split('#', 1)[0];
      const url = page.pending?.split('#', 1)[0] ?? current;
      const entry = previews.get(url);
      if (!entry || !page.previewUrls.has(url) || entry.document.previewUrl !== currentPreviewUrl) return;

      const asset = assetPreviewRoute.exec(currentPreviewUrl)?.[1];
      if (!asset || typeof latest?.filename !== 'string' || typeof latest?.previewUrl !== 'string' ||
        assetPreviewRoute.exec(latest.previewUrl)?.[1] !== asset) throw new Error('无法在当前页签刷新此素材。');

      // Retain the internal URL so refreshing a version leaves the navigation history intact.
      const document = { previewUrl: latest.previewUrl, filename: latest.filename.slice(0, 255) };
      cancelPick(page);
      entry.document = document;
      page.target = { kind: 'document', document };
      page.error = undefined;
      if (current === url) page.contents.reload();
      else void page.contents.loadURL(url).catch(() => {});
      update(page);
    },
    control: async (id, command) => {
      if (command?.action === 'open') {
        const { page, pending } = navigate(id, command.target, true);
        const deadline = new AbortController();
        try {
          await Promise.race([pending, wait(10_000, undefined, { signal: deadline.signal })]);
        } catch {
          if (page.contents.isDestroyed()) throw new Error('Agent 页签已关闭。');
          throw new Error(page.error || '网页未能打开。');
        } finally { deadline.abort(); }
        return { value: pageIdentity(page) };
      }
      const page = pages.get(id);
      if (!page?.automated || !page.visible) throw new Error('请在当前 Agent 页签操作。');
      if (!command?.action || page.error || page.contents.isWaitingForResponse()) throw new Error('网页尚未就绪。');
      return controlPage(page, command, () => page.visible);
    },
    surface: (id, surface) => {
      const page = pages.get(id);
      if (!page) return;
      page.surface = surface;
      if (!surface && fullscreenPage === page) leaveFullscreen();
      else renderSurface(page);
    },
    fullscreen: id => enterFullscreen(pages.get(id)),
    close,
    shareLan,
    stopLan: (id, previewUrl) => {
      const page = pages.get(id);
      if (page?.lan && page.lan.previewUrl === previewUrl) stopLan(page);
    },
    action: (id, action) => {
      const page = pages.get(id);
      if (!page) return;
      const contents = page.contents;
      if (action === 'back' || action === 'forward') move(page, action);
      else if (action === 'reload') { page.error = undefined; contents.reload(); }
      else if (action === 'stop') contents.stop();
      else if (action === 'devtools' && page.visible) toggleDevTools(page);
      else if (action === 'external') {
        const url = browserUrl(contents.getURL());
        if (url) return shell.openExternal(url);
      } else if (action === 'cancel-pick') cancelPick(page);
    },
    capture: (id) => {
      const page = pages.get(id);
      if (!page) throw new Error('网页尚未打开。');
      return capture(page);
    },
    pick: async (id) => {
      const page = pages.get(id);
      if (!page?.visible) return null;
      const epoch = ++page.picker;
      page.picking = true;
      try {
        page.contents.focus();
        const labels = [uiText('选取网页元素'), uiText('Esc 取消')];
        const code = '(' + pickElement.toString() + ')(...' + JSON.stringify(labels) + ')';
        const selected = await page.contents.executeJavaScriptInIsolatedWorld(pickerWorld, [{ code }]);
        if (!selected || !page.visible || page.picker !== epoch) return null;
        return await capture(page, selected);
      } finally { if (page.picker === epoch) page.picking = false; }
    },
    export: async (_id, action, data) => {
      if (!['copy', 'save'].includes(action) || typeof data !== 'string' || data.length > Math.ceil(maxPngLength * 4 / 3) + 64 ||
          !data.startsWith('data:image/png;base64,')) throw new Error('截图格式无效。');
      const image = nativeImage.createFromDataURL(data);
      if (image.isEmpty()) throw new Error('截图为空。');
      if (action === 'copy') {
        await clipboard.write([new ClipboardItem({ 'image/png': new Blob([image.toPNG()], { type: 'image/png' }) })]);
        return true;
      }
      const output = await dialog.showSaveDialog(window, { title: uiText('保存网页截图'), defaultPath: path.join(app.getPath('downloads'), uiText('网页截图.png')),
        filters: [{ name: uiText('PNG 图片'), extensions: ['png'] }] });
      if (output.canceled || !output.filePath) return false;
      await writeFile(output.filePath, image.toPNG());
      return true;
    },
  };
  for (const [key, handler] of Object.entries(handlers)) {
    ipcMain.handle('desktop:browser:' + key, (event, id, ...args) => {
      if (!fromWorkspace(event) || typeof id !== 'string' || !tabId.test(id)) throw new Error('浏览器页不可用。');
      return handler(id, ...args);
    });
  }
  const clear = () => { for (const id of pages.keys()) close(id); };
  const resizeFullscreen = () => { if (fullscreenPage) renderSurface(fullscreenPage); };
  window.on('resize', resizeFullscreen);
  window.on('enter-full-screen', resizeFullscreen);
  window.on('leave-full-screen', () => leaveFullscreen(false));
  appContents.on('before-input-event', (event, input) => {
    if (fullscreenPage && input.type === 'keyDown' && ['escape', 'f11'].includes(input.key.toLowerCase())) {
      event.preventDefault();
      leaveFullscreen();
    }
  });
  appContents.on('did-start-navigation', event => { if (event.isMainFrame && !event.isSameDocument) clear(); });
  appContents.on('render-process-gone', clear);
  window.once('closed', () => {
    clear();
    browserSession.protocol.unhandle(previewScheme);
    for (const key of Object.keys(handlers)) ipcMain.removeHandler('desktop:browser:' + key);
  });
  return leaveFullscreen;
}

module.exports = { registerBrowserTabs, browserUrl, previewScheme, previewRoute };
