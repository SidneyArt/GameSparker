const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const target = {
  projectId: '1b9e93b6-6b49-4890-af4d-b9b177048278',
  conversationId: 'a53ec07b-404b-4d3d-a99e-5a2049b815f5',
  runId: 'dfae520f-9f84-474a-82dc-b0d88a276203',
};
const launch = 'gamesparker-agent:workspace:' + Object.values(target).join('/');

async function fixture(earlyClick) {
  const calls = [], handlers = new Map();
  const window = {
    isDestroyed: () => false, isMinimized: () => true,
    restore: () => calls.push('restore'), show: () => calls.push('show'), focus: () => calls.push('focus'),
    webContents: { send: channel => calls.push(channel) },
  };
  let activate, notice;
  class Notification extends EventEmitter {
    static isSupported() { return true; }
    static handleActivation(callback) { activate = callback; if (earlyClick) callback(earlyClick); }
    constructor(options) { super(); this.options = options; notice = this; }
    show() { this.emit('show'); }
  }
  const electron = { Notification, app: { isPackaged: false }, ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) } };
  const module = { exports: {} };
  vm.runInNewContext(await readFile(path.join(__dirname, '..', 'notifications.cjs'), 'utf8'), {
    require: name => name === 'electron' ? electron : name === 'node:fs/promises' ? { async access() {} } : require(name),
    module, process: { platform: 'win32' }, setTimeout, clearTimeout,
  });
  module.exports.registerNotifications({ window, fromWorkspace: event => event.allowed, userData: 'test', workspaceKey: 'workspace',
    revealWorkspace: () => calls.push('reveal') });
  const invoke = (name, ...args) => handlers.get('desktop:notification-' + name)({ allowed: true }, ...args);
  return { calls, handlers, invoke, click: value => activate(value), notice: () => notice };
}

test('an Agent toast carries a scoped destination and only activation consumes it', async () => {
  const { calls, handlers, invoke, click, notice } = await fixture();
  await invoke('show', '任务 <甲>', '提示 & 说明', true, target);
  assert.match(notice().options.toastXml, /<text>任务 &lt;甲&gt;<\/text><text>提示 &amp; 说明<\/text>/);
  assert.match(notice().options.toastXml, /<audio silent="true"\/>/);
  assert(notice().options.toastXml.includes('launch="' + launch + '"'));
  assert.equal(invoke('take-target'), undefined);
  click({ type: 'click', arguments: launch.replace(':workspace:', ':other:') });
  click({ type: 'reply', arguments: launch });
  click({ type: 'click', arguments: launch + '/extra' });
  assert.deepEqual(calls, []);
  notice().emit('click');
  assert.deepEqual(calls, ['reveal', 'restore', 'show', 'focus', 'desktop:notification-open']);
  assert.throws(() => handlers.get('desktop:notification-take-target')({}), /仅工作区/);
  assert.deepEqual({ ...invoke('take-target') }, target);
  assert.equal(invoke('take-target'), undefined);
});

test('a notification clicked while starting waits for the workspace renderer', async () => {
  const { calls, invoke, notice } = await fixture({ type: 'click', arguments: launch });
  assert.deepEqual({ ...invoke('take-target') }, target);
  calls.length = 0;
  await invoke('show', 'GameSparker', '测试通知', false);
  notice().emit('click');
  assert.deepEqual(calls, ['restore', 'show', 'focus']);
  assert.equal(invoke('take-target'), undefined);
});
