const { contextBridge, ipcRenderer, webUtils } = require('electron');
const versionFolder = (action, ...args) => ipcRenderer.invoke('desktop:version-folder:' + action, ...args);
const projectDirectory = (action, ...args) => ipcRenderer.invoke('desktop:project-directory:' + action, ...args);
const browser = (action, ...args) => ipcRenderer.invoke('desktop:browser:' + action, ...args);
const terminal = (action, ...args) => ipcRenderer.invoke('desktop:terminal:' + action, ...args);
const shortcutAction = (action, ...args) => navigator.userActivation.isActive
  ? ipcRenderer.invoke('desktop:file-shortcut:' + action, ...args) : Promise.reject(new Error('请点击快捷入口操作。'));
const chooseProjectDirectory = (action, ...args) => navigator.userActivation.isActive
  ? projectDirectory(action, ...args) : Promise.reject(new Error('请在工程界面操作目录。'));

const workspacePage = window === window.top && ['http:', 'https:'].includes(window.location.protocol)
  && ['/', '/index.html'].includes(window.location.pathname);
if (window === window.top && window.location.protocol === 'file:' && window.location.pathname.endsWith('/startup.html')) {
  window.addEventListener('load', () => {
    const screen = document.getElementById('startup');
    const sound = screen.querySelector('audio');
    document.documentElement.lang = new URLSearchParams(window.location.search).get('lang') === 'en' ? 'en' : 'zh-CN';
    if (document.documentElement.lang === 'en') screen.setAttribute('aria-label', 'Opening workspace');
    screen.querySelector('#startup-spark').addEventListener('animationend', () => { void sound?.play().catch(() => {}); }, { once: true });
    screen.dataset.playing = '';
    const animations = screen.getAnimations({ subtree: true });
    void Promise.allSettled(animations.map(animation => animation.finished)).then(() => ipcRenderer.send('desktop:startup-finished'));
  }, { once: true });
}
if (window === window.top && window.location.protocol === 'file:' && window.location.pathname.endsWith('/reconnecting.html')) {
  window.addEventListener('DOMContentLoaded', () => {
    const params = new URLSearchParams(window.location.search);
    document.documentElement.lang = params.get('lang') === 'en' ? 'en' : 'zh-CN';
  }, { once: true });
}
let fileDragPointer = null;
let activeFileDrag;
const preparedFileDrags = new Map();
if (workspacePage) {
  const standaloneGuide = 'main.provider-setup';
  let caption = { guide: false, shades: 0 };
  function syncCaption() {
    const surfaces = [...document.querySelectorAll(`dialog:modal, ${standaloneGuide}`)];
    const guideIndex = surfaces.findLastIndex(surface => surface.matches(`.guide-dialog, ${standaloneGuide}`));
    const next = { guide: guideIndex >= 0, shades: surfaces.length - guideIndex - 1 };
    if (next.guide !== caption.guide || next.shades !== caption.shades) {
      caption = next;
      ipcRenderer.send('desktop:caption-surface', caption);
    }
  }
  window.addEventListener('DOMContentLoaded', () => {
    const trackedSurfaces = `dialog, ${standaloneGuide}`;
    const containsSurface = node => node.nodeType === Node.ELEMENT_NODE
      && (node.matches(trackedSurfaces) || node.querySelector(trackedSurfaces));
    const captionObserver = new MutationObserver(records => {
      if (records.some(record => record.type === 'attributes' ? record.target.localName === 'dialog'
        : [...record.addedNodes, ...record.removedNodes].some(containsSurface))) syncCaption();
    });
    captionObserver.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
    syncCaption();
  }, { once: true });
  let captionPointer;
  window.addEventListener('pointerdown', event => {
    if (!event.isTrusted || event.button !== 0 || !event.target.closest?.('.remote-window-grip i')) return;
    captionPointer = event.pointerId;
    event.target.setPointerCapture(event.pointerId);
    ipcRenderer.send('desktop:caption-drag', 'start', event.screenX, event.screenY);
  });
  window.addEventListener('pointermove', event => {
    if (event.isTrusted && event.pointerId === captionPointer && (event.buttons & 1))
      ipcRenderer.send('desktop:caption-drag', 'move', event.screenX, event.screenY);
  });
  function endCaptionDrag(event) {
    if (event.pointerId !== captionPointer) return;
    captionPointer = undefined;
    ipcRenderer.send('desktop:caption-drag', 'end');
  }
  window.addEventListener('lostpointercapture', endCaptionDrag, true);
  window.addEventListener('pointerup', endCaptionDrag, true);
  window.addEventListener('dblclick', event => {
    if (event.isTrusted && event.target.closest?.('.remote-window-grip i')) ipcRenderer.send('desktop:caption-drag', 'maximize');
  });
  ipcRenderer.on('desktop:file-drag:end', (_event, token) => {
    if (activeFileDrag?.token === token) activeFileDrag.finished = true;
  });
  window.addEventListener('pointerdown', event => {
    if (event.isTrusted && event.pointerType === 'mouse' && event.button === 0) {
      activeFileDrag = undefined;
      fileDragPointer = event.pointerId;
    }
  }, true);
  function endFileDragPress(event) {
    if (event.isTrusted && event.pointerId === fileDragPointer) fileDragPointer = null;
  }
  window.addEventListener('pointerup', endFileDragPress, true);
  window.addEventListener('pointercancel', endFileDragPress, true);
  window.addEventListener('lostpointercapture', endFileDragPress, true);
  window.addEventListener('pointermove', event => {
    if (!(event.buttons & 1)) endFileDragPress(event);
  }, true);
  window.addEventListener('blur', () => { fileDragPointer = null; });
  window.addEventListener('keydown', event => {
    if (event.isTrusted && event.key === 'Escape') fileDragPointer = null;
  }, true);
}
const browserListeners = new Set();
const terminalListeners = new Set();
if (workspacePage) ipcRenderer.on('desktop:browser-event', (_event, data) => {
  for (const listener of browserListeners) listener(data);
});
if (workspacePage) ipcRenderer.on('desktop:terminal-event', (_event, data) => {
  for (const listener of terminalListeners) listener(data);
});
if (workspacePage) contextBridge.exposeInMainWorld('gameSparkerDesktop', {
  ...(window.location.origin === 'https://workspace.gamesparker.invalid' && {
    sshWorkspaces: {
      connect: (destination, password) => ipcRenderer.invoke('ssh-workspace:connect', destination, password),
      forgetPassword: destination => ipcRenderer.invoke('ssh-workspace:forget-password', destination),
      catalog: destination => ipcRenderer.invoke('ssh-workspace:catalog', destination),
      open: (destination, id) => ipcRenderer.invoke('ssh-workspace:open', destination, id),
      create: (destination, request) => ipcRenderer.invoke('ssh-workspace:create', destination, request),
    },
  }),
  agent: {
    capabilities: () => ipcRenderer.invoke('desktop:agent:capabilities'),
    skills: projectId => ipcRenderer.invoke('desktop:agent:skills', projectId),
    blenderInputs: (projectId, path, offset) => ipcRenderer.invoke('desktop:agent:blenderInputs', projectId, path, offset),
    settings: (verb, path, body) => verb === 'GET' || navigator.userActivation.isActive
      ? ipcRenderer.invoke('desktop:agent:settings', verb, path, body)
      : Promise.reject(new Error('请在本机主机设置里操作。')),
    prepare: (projectId, runId, selection) => navigator.userActivation.isActive
      ? ipcRenderer.invoke('desktop:agent:prepare', projectId, runId, selection)
      : Promise.reject(new Error('请从当前会话发送本机 Agent 消息。')),
    release: runId => ipcRenderer.invoke('desktop:agent:release', runId),
  },
  browser: {
    supportsDisplayCutout: true,
    supportsFoldCrease: true,
    supportsRoundedPhoneScreen: true,
    supportsLayoutCheck: true,
    navigate: (id, target, agent) => browser('navigate', id, target, agent),
    reloadDocument: (id, currentPreviewUrl, document) => browser('reloadDocument', id, currentPreviewUrl, document),
    control: (id, command) => browser('control', id, command),
    surface: (id, surface) => browser('surface', id, surface),
    close: id => browser('close', id),
    shareLan: (id, previewUrl, address) => navigator.userActivation.isActive
      ? browser('shareLan', id, previewUrl, address) : Promise.reject(new Error('请点击手机预览按钮。')),
    stopLan: (id, previewUrl) => browser('stopLan', id, previewUrl),
    action: (id, action) => browser('action', id, action),
    fullscreen: id => navigator.userActivation.isActive
      ? browser('fullscreen', id) : Promise.reject(new Error('请点击网页工具栏的全屏按钮。')),
    capture: id => browser('capture', id),
    pick: id => browser('pick', id),
    export: (id, action, data) => navigator.userActivation.isActive
      ? browser('export', id, action, data) : Promise.reject(new Error('请点击截图操作。')),
    subscribe: callback => {
      browserListeners.add(callback);
      return () => { browserListeners.delete(callback); };
    },
  },
  account: {
    state: () => ipcRenderer.invoke('desktop:account:state'),
    start: provider => navigator.userActivation.isActive
      ? ipcRenderer.invoke('desktop:account:start', provider) : Promise.reject(new Error('请点击账号登录按钮。')),
    cancel: () => ipcRenderer.invoke('desktop:account:cancel'),
    signOut: () => navigator.userActivation.isActive
      ? ipcRenderer.invoke('desktop:account:signOut') : Promise.reject(new Error('请点击退出登录按钮。')),
    subscribe: callback => {
      const listener = (_event, state) => callback(state);
      ipcRenderer.on('desktop:account-state', listener);
      return () => ipcRenderer.removeListener('desktop:account-state', listener);
    },
  },
  update: {
    state: () => ipcRenderer.invoke('desktop:update:state'),
    check: () => ipcRenderer.invoke('desktop:update:check'),
    install: () => navigator.userActivation.isActive
      ? ipcRenderer.invoke('desktop:update:install') : Promise.reject(new Error('请点击更新按钮。')),
    openReleases: () => navigator.userActivation.isActive
      ? ipcRenderer.invoke('desktop:update:openReleases') : Promise.reject(new Error('请点击发布页按钮。')),
    subscribe: callback => {
      const listener = (_event, state) => callback(state);
      ipcRenderer.on('desktop:update-state', listener);
      return () => ipcRenderer.removeListener('desktop:update-state', listener);
    },
  },
  terminal: {
    start: (id, projectId, remoteOrigin) => navigator.userActivation.isActive
      ? terminal('start', id, projectId, remoteOrigin) : Promise.reject(new Error('请点击新建终端。')),
    listen: id => terminal('listen', id),
    ack: id => terminal('ack', id),
    input: (id, data) => terminal('input', id, data),
    resize: (id, columns, rows) => terminal('resize', id, columns, rows),
    focus: (id, active) => terminal('focus', id, active),
    close: id => terminal('close', id),
    subscribe: callback => {
      terminalListeners.add(callback);
      return () => { terminalListeners.delete(callback); };
    },
  },
  notifications: {
    permission: () => ipcRenderer.invoke('desktop:notification-permission'),
    allow: enabled => navigator.userActivation.isActive
      ? ipcRenderer.invoke('desktop:notification-allow', enabled) : Promise.reject(new Error('请在通知设置中操作。')),
    show: (title, body, silent, target) => ipcRenderer.invoke('desktop:notification-show', title, body, silent, target),
    onOpen: callback => {
      let listening = true;
      const read = () => {
        void ipcRenderer.invoke('desktop:notification-take-target').then(target => {
          if (listening && target) callback(target);
        }).catch(() => {});
      };
      ipcRenderer.on('desktop:notification-open', read);
      read();
      return () => {
        listening = false;
        ipcRenderer.removeListener('desktop:notification-open', read);
      };
    },
  },
  chooseSaveDirectory: () => navigator.userActivation.isActive
    ? ipcRenderer.invoke('desktop:choose-directory') : Promise.resolve(false),
  openMediaResult: (hostId, jobId) => navigator.userActivation.isActive
    ? ipcRenderer.invoke('desktop:open-media-result', hostId, jobId) : Promise.reject(new Error('请点击生成文件链接。')),
  openInPhotoshop: filePath => navigator.userActivation.isActive
    ? ipcRenderer.invoke('desktop:open-in-photoshop', filePath) : Promise.resolve(null),
  openInExplorer: target => navigator.userActivation.isActive
    ? ipcRenderer.invoke('desktop:open-in-explorer', target) : Promise.resolve({ status: 'cancelled' }),
  fileClipboard: {
    copy: (files, origin) => navigator.userActivation.isActive ? ipcRenderer.invoke('desktop:copy-files', files, origin) : Promise.reject(new Error('请在资源库中复制文件。')),
    paste: () => navigator.userActivation.isActive ? ipcRenderer.invoke('desktop:paste-files') : Promise.reject(new Error('请在资源库中粘贴文件。')),
  },
  fileDrag: {
    prepare: async files => {
      const result = await ipcRenderer.invoke('desktop:file-drag:prepare', files);
      const now = Date.now();
      for (const [token, batch] of preparedFileDrags) if (batch.expires <= now) preparedFileDrags.delete(token);
      const paths = new Map(result.files.map(address => [address.path.toLowerCase(),
        { assetId: address.assetId, versionId: address.versionId }]));
      preparedFileDrags.set(result.token, { paths, expires: now + 120_000 });
      return result.token;
    },
    start: token => {
      if (fileDragPointer === null) return false;
      fileDragPointer = null;
      const batch = preparedFileDrags.get(token);
      if (batch) activeFileDrag = { token, paths: batch.paths, finished: false };
      ipcRenderer.send('desktop:file-drag:start', token);
      return true;
    },
    isActive: () => Boolean(activeFileDrag && !activeFileDrag.finished),
    referencesFor: files => {
      if (!activeFileDrag || !files.length) return;
      const references = files.map(file => activeFileDrag.paths.get(webUtils.getPathForFile(file).toLowerCase()));
      if (references.every(Boolean)) return references;
    },
  },
  identity: () => ipcRenderer.invoke('desktop:identity'),
  setTheme: theme => ipcRenderer.send('desktop:set-theme', theme),
  setLanguage: language => ipcRenderer.send('desktop:set-language', language),
  fileShortcuts: {
    list: projectId => ipcRenderer.invoke('desktop:file-shortcut:list', projectId),
    choose: projectId => shortcutAction('choose', projectId),
    open: (projectId, id) => shortcutAction('open', projectId, id),
    remove: (projectId, id) => shortcutAction('remove', projectId, id),
  },
  versionFolders: {
    list: projectId => versionFolder('list', projectId),
    choose: () => navigator.userActivation.isActive ? versionFolder('choose') : Promise.resolve(null),
    create: data => versionFolder('create', data),
    remove: id => versionFolder('remove', id),
    scan: id => navigator.userActivation.isActive ? versionFolder('scan', id) : Promise.reject(new Error('请点击同步按钮。')),
    read: (id, relative) => versionFolder('read', id, relative),
    download: (id, change) => versionFolder('download', id, change),
    finish: (id, baseline) => versionFolder('finish', id, baseline),
  },
  projectDirectories: {
    supportsTemplates: true,
    supportsWhiteboards: true,
    supportsModelOverwrite: true,
    supportsModelOutputs: true,
    supportsSvnFileChanges: true,
    choose: () => navigator.userActivation.isActive ? projectDirectory('choose') : Promise.resolve(null),
    browse: (host, directory) => chooseProjectDirectory('browse', host, directory),
    prepare: input => input?.host?.kind === 'local'
      ? projectDirectory('prepare', input) : chooseProjectDirectory('prepare', input),
    prepareSvn: (projectId, svnUrl, choiceId) => chooseProjectDirectory('prepareSvn', projectId, svnUrl, choiceId),
    bind: (projectId, preparationId) => projectDirectory('bind', projectId, preparationId),
    link: projectId => projectDirectory('link', projectId),
    probeLocal: projectId => projectDirectory('probeLocal', projectId),
    locateFile: (id, path) => chooseProjectDirectory('locateFile',id,path),
    localCatalog: projectId => projectDirectory('localCatalog', projectId),
    readLocal: (projectId, relative, digest) => projectDirectory('readLocal', projectId, relative, digest),
    saveAgentOutput: async (...args) => {
      const result = await ipcRenderer.invoke('desktop:agent:saveOutput', ...args);
      if (result.error) throw new Error(result.error, { cause: result.status });
      return result.ref;
    },
    saveLocalModel: (projectId, intent, recover) => projectDirectory('saveLocalModel', projectId, intent, recover),
    saveLocalModelFile: (projectId, intent, recover) => projectDirectory('saveLocalModelFile', projectId, intent, recover),
    saveLocal: (projectId, changes) => projectDirectory('saveLocal', projectId, changes),
    createLocalFolder: (projectId, relative) => projectDirectory('createLocalFolder', projectId, relative),
    changeLocalEntry: (projectId, change) => projectDirectory('changeLocalEntry', projectId, change),
    localSample: projectId => projectDirectory('localSample', projectId),
    vcs: (id, provider, action, value) => ['status','files','fileStatus','fileStatusChanges','history','branches','revisions','revisionFiles','repositoryPath','revisionDiff','diff','stagedDiff','previewFile'].includes(action)
      ? projectDirectory('vcs', id, provider, action, value) : chooseProjectDirectory('vcs', id, provider, action, value),
    svn: (projectId, action, argument) => action === 'status' ? projectDirectory('svn', projectId, action)
      : chooseProjectDirectory('svn', projectId, action, argument),
  },
  onAssetSaved: callback => {
    const listener = (_event, filename) => callback(filename);
    ipcRenderer.on('desktop:asset-saved', listener);
    return () => { ipcRenderer.removeListener('desktop:asset-saved', listener); };
  },
});
