const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');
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
  assert(previewRoute.test(game + '?revision=' + 'a'.repeat(64)));
  for (const invalid of ['/api/bootstrap', version + '/file', run + '/html-game/save', game + '?revision=123',
    game + '?revision=' + 'a'.repeat(64) + '&redirect=1', version + '/html-preview?redirect=1', '//example.com/' + version]) {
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
