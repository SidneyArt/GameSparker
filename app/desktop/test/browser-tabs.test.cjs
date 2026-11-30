const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const { pickElement } = require('../browser-picker.cjs');
const { browserUrl, previewRoute, registerBrowserTabs } = require('../browser-tabs.cjs');

test('browser navigation allows HTTP and HTTPS, including local development pages', () => {
  assert.equal(browserUrl('https://example.com'), 'https://example.com/');
  assert.equal(browserUrl('http://localhost:5173/?tab=2'), 'http://localhost:5173/?tab=2');
  for (const invalid of ['javascript:alert(1)', 'file:///C:/Windows/', 'data:text/html,x', 'https://user:pass@example.com/', 'gamesparker-preview://document/test']) {
    assert.equal(browserUrl(invalid), undefined);
  }
});

test('browser previews can fetch only the original sandboxed HTML routes', () => {
  const id = '3e81be7c-4036-48d2-811b-94becfa86917';
  const project = '/api/projects/' + id;
  const version = project + '/assets/' + id + '/versions/' + id;
  const run = project + '/conversations/' + id + '/runs/' + id;
  assert(previewRoute.test(version + '/html-preview'));
  assert(previewRoute.test(run + '/html-game'));
  const game = project + '/runs/' + id + '/html-game';
  assert(previewRoute.test(game));
  const revision = 'revision=' + 'a'.repeat(64);
  assert(previewRoute.test(game + '?' + revision));
  assert(previewRoute.test(game + '?' + revision + '&output=' + id));
  assert(previewRoute.test(game + '?output=' + id + '&' + revision));
  for (const invalid of ['/api/bootstrap', version + '/file', run + '/html-game/save', game + '?revision=123',
    game + '?' + revision + '&redirect=1', game + '?output=' + id + '&output=' + id, game + '?output=bad',
    version + '/html-preview?redirect=1', '//example.com/' + version]) {
    assert.equal(previewRoute.test(invalid), false);
  }
});

test('browser screenshot export waits for the native PNG clipboard write', async () => {
  const handlers = new Map();
  const window = Object.assign(new EventEmitter(), { webContents: new EventEmitter() });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO9lCi8AAAAASUVORK5CYII=', 'base64');
  const written = Promise.withResolvers();
  const clipboard = { async write([item]) {
    assert.equal(item.contents['image/png'].type, 'image/png');
    assert.deepEqual(Buffer.from(await item.contents['image/png'].arrayBuffer()), png);
    await written.promise;
  } };
  const partition = { setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, protocol: { handle() {} } };
  const electron = {
    clipboard,
    ClipboardItem: class { constructor(contents) { this.contents = contents; } },
    nativeImage: { createFromDataURL: () => ({ isEmpty: () => false, toPNG: () => png }) },
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    session: { fromPartition: () => partition },
  };
  registerBrowserTabs({ electron, window, workspace: new URL('http://localhost:8780'), workspaceKey: 'test', fromWorkspace: () => true });

  const copy = handlers.get('desktop:browser:export');
  let completed = false;
  const result = copy({}, '3e81be7c-4036-48d2-811b-94becfa86917', 'copy',
    'data:image/png;base64,' + png.toString('base64')).then(value => (completed = value));
  await Promise.resolve();
  assert.equal(completed, false);
  written.resolve();
  assert.equal(await result, true);
});

test('element selection resolves after the picker has been removed and a clean frame painted', async () => {
  let attached = false, painted = false, sequence = 0;
  const frames = new Map();
  const window = new EventTarget();
  const element = { id: 'counter', localName: 'button', innerText: 'Start',
    getBoundingClientRect: () => ({ left: 1, top: 2, width: 80, height: 40 }) };
  const world = {
    AbortController, CSS: { escape: value => value }, window, innerWidth: 440, innerHeight: 956,
    setTimeout() {}, clearTimeout() {},
    document: {
      createElement: () => ({ style: {}, append() {}, setAttribute() {}, attachShadow() { return this; }, remove() { attached = false; } }),
      documentElement: { append() { attached = true; } },
      elementFromPoint: () => element, querySelectorAll: () => [element],
    },
    requestAnimationFrame(callback) { frames.set(++sequence, callback); return sequence; },
    cancelAnimationFrame(id) { frames.delete(id); },
  };
  function paint() {
    for (const [id, callback] of [...frames]) { frames.delete(id); callback(); }
    painted = attached;
  }
  function select() {
    const pending = runInNewContext('(' + pickElement.toString() + ')("Pick element", "Esc")', world);
    paint();
    const click = new Event('click');
    Object.defineProperty(click, 'isTrusted', { value: true });
    window.dispatchEvent(click);
    return pending;
  }

  let captured;
  const selection = select().then(result => { captured = { result, painted }; });
  assert.equal(attached, false);
  await Promise.resolve();
  assert.equal(captured, undefined);
  paint();
  paint();
  await selection;
  assert.equal(captured.result.selector, '#counter');
  assert.equal(captured.painted, false);

  const cancelled = select();
  world.gameSparkerCancelPick();
  assert.equal(await cancelled, null);
  assert.equal(frames.size, 0);
});

test('native fullscreen restores emulation, corners and display overlays on Escape', async () => {
  const handlers = new Map(), views = [], events = [];
  const appContents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false, send: (_channel, event) => events.push(event), getZoomFactor: () => 1,
  });
  let full = false;
  const window = Object.assign(new EventEmitter(), { webContents: appContents, isDestroyed: () => false,
    getContentSize: () => full ? [1920, 1080] : [1000, 700], isFullScreen: () => full,
    setFullScreen(value) { full = value; this.emit(value ? 'enter-full-screen' : 'leave-full-screen'); },
    contentView: { addChildView: view => views.push(view) } });
  class WebContentsView {
    webContents = Object.assign(new EventEmitter(), {
      isDestroyed: () => false, getTitle: () => '', isLoadingMainFrame: () => false, loadURL: async () => {},
      navigationHistory: { canGoBack: () => false, canGoForward: () => false }, setWindowOpenHandler() {},
      focus() { this.emit('focus'); }, enableDeviceEmulation: options => { this.device = options.viewSize; },
      disableDeviceEmulation: () => { this.device = undefined; },
      insertCSS: async (css, options) => { this.scrollbar = { css, options }; return 'scrollbar'; },
      removeInsertedCSS: async key => { if (key === 'scrollbar') this.scrollbar = undefined; },
      async executeJavaScriptInIsolatedWorld(_world, [script]) { this.overlayScript = script.code; },
    });
    setVisible(value) { this.visible = value; }
    setBounds(value) { this.bounds = value; }
    setBorderRadius(value) { this.cornerRadius = value; }
    getBounds() { return this.bounds; }
  }
  const electron = { WebContentsView, ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    session: { fromPartition: () => ({ setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, protocol: { handle() {} } }) } };
  registerBrowserTabs({ electron, window, workspace: new URL('http://localhost:8780'), workspaceKey: 'dual', fromWorkspace: () => true });
  const navigate = handlers.get('desktop:browser:navigate'), surface = handlers.get('desktop:browser:surface');
  const fullscreen = handlers.get('desktop:browser:fullscreen');
  const phone = { width: 390, height: 844 };
  const cutout = { shape: 'notch', edge: 'top', position: .5, geometry: { width: 150, height: 29, inset: 0 } };
  const crease = { axis: 'horizontal' };
  const leftBounds = { x: 0, y: 35, width: 500, height: 600 };
  const leftSurface = { bounds: leftBounds, device: phone, cutout, crease, cornerRadius: 44 };
  const ids = ['71da4849-df76-4bd3-bd8a-faa2608bb59c', 'a6f5be72-fb41-4030-bd32-6df76e815af5'];
  ids.forEach((id, i) => {
    navigate({}, id, { kind: 'url', url: 'https://example.org/' + i });
    surface({}, id, i === 0 ? leftSurface : { bounds: { ...leftBounds, x: 500 } });
  });
  const left = views[0].webContents;
  const notch = /\{"shape":"notch","edge":"top","position":0\.5,"geometry":\{"width":150,"height":29,"inset":0\}\}/;
  const horizontal = /"crease":\{"axis":"horizontal"\}/;
  assert.match(left.overlayScript, notch);
  assert.match(left.overlayScript, horizontal);
  assert.equal(views[0].cornerRadius, 31);
  surface({}, ids[0], { ...leftSurface, cutout: undefined, crease: { axis: 'vertical', soft: true } });
  const creaseOnly = /\)\(\{"crease":\{"axis":"vertical","soft":true\}\},/;
  assert.match(left.overlayScript, creaseOnly);
  left.overlayScript = '';
  left.emit('dom-ready');
  assert.match(left.overlayScript, creaseOnly);
  assert.match(views[0].scrollbar.css, /scrollbar-width: none/);
  assert.equal(views[0].scrollbar.options.cssOrigin, 'user');
  surface({}, ids[0], { ...leftSurface, crease: { axis: 'invalid' } });
  assert.match(left.overlayScript, notch);
  assert.doesNotMatch(left.overlayScript, horizontal);
  surface({}, ids[0], { ...leftSurface, cutout: { ...cutout, shape: 'invalid' }, crease: undefined });
  assert.match(left.overlayScript, /\)\(null,/);
  assert.deepEqual(views[0].bounds, leftBounds);
  assert.deepEqual(views[0].device, phone);
  assert.equal(views[0].cornerRadius, 31);
  surface({}, ids[0], leftSurface);
  left.overlayScript = '';
  left.emit('dom-ready');
  assert.match(left.overlayScript, notch);
  assert.match(left.overlayScript, horizontal);
  assert.deepEqual(views.map(view => view.visible), [true, true]);
  assert.deepEqual(views.map(view => view.bounds.x), [0, 500]);
  views[0].webContents.emit('focus');
  assert.deepEqual(events.at(-1), { id: ids[0], type: 'activate' });
  fullscreen({}, ids[0]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(full, true);
  assert.deepEqual(views.map(view => view.visible), [true, false]);
  assert.equal(views[0].device, undefined);
  assert.equal(views[0].scrollbar, undefined);
  assert.equal(views[0].cornerRadius, 0);
  assert.match(left.overlayScript, /\)\(null,/);
  assert.deepEqual(views[0].bounds, { x: 0, y: 0, width: 1920, height: 1080 });
  surface({}, ids[1], { bounds: { x: 500, y: 35, width: 500, height: 600 } });
  assert.equal(views[1].visible, false);
  let handled = 0;
  views[0].webContents.emit('before-input-event', { preventDefault() { handled++; } }, { type: 'keyDown', key: 'Escape' });
  assert.equal(handled, 1);
  assert.equal(full, false);
  assert.deepEqual(views.map(view => view.visible), [true, true]);
  assert.deepEqual(views[0].bounds, { x: 0, y: 35, width: 500, height: 600 });
  assert.deepEqual(views[0].device, phone);
  assert.match(views[0].scrollbar.css, /scrollbar-width: none/);
  assert.equal(views[0].cornerRadius, 31);
  assert.match(left.overlayScript, notch);
  assert.match(left.overlayScript, horizontal);
  surface({}, ids[0], null);
  assert.deepEqual(views.map(view => view.visible), [false, true]);
  await assert.rejects(async () => handlers.get('desktop:browser:capture')({}, ids[0]), /当前浏览器页/);
});
