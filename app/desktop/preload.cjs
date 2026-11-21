const { contextBridge, ipcRenderer } = require('electron');
const versionFolder = (action, ...args) => ipcRenderer.invoke('desktop:version-folder:' + action, ...args);
const projectDirectory = (action, ...args) => ipcRenderer.invoke('desktop:project-directory:' + action, ...args);
const chooseProjectDirectory = (action, ...args) => navigator.userActivation.isActive
  ? projectDirectory(action, ...args) : Promise.reject(new Error('请在工程界面操作目录。'));

contextBridge.exposeInMainWorld('gameSparkerDesktop', {
  chooseSaveDirectory: () => navigator.userActivation.isActive
    ? ipcRenderer.invoke('desktop:choose-directory') : Promise.resolve(false),
  openInPhotoshop: filePath => navigator.userActivation.isActive
    ? ipcRenderer.invoke('desktop:open-in-photoshop', filePath) : Promise.resolve(null),
  openInExplorer: target => navigator.userActivation.isActive
    ? ipcRenderer.invoke('desktop:open-in-explorer', target) : Promise.resolve({ status: 'cancelled' }),
  setTheme: theme => ipcRenderer.send('desktop:set-theme', theme),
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
    choose: () => navigator.userActivation.isActive ? projectDirectory('choose') : Promise.resolve(null),
    browse: (host, directory) => chooseProjectDirectory('browse', host, directory),
    prepare: input => input?.host?.kind === 'local'
      ? projectDirectory('prepare', input) : chooseProjectDirectory('prepare', input),
    prepareSvn: (projectId, svnUrl, choiceId) => chooseProjectDirectory('prepareSvn', projectId, svnUrl, choiceId),
    bind: (projectId, preparationId) => projectDirectory('bind', projectId, preparationId),
    link: projectId => projectDirectory('link', projectId),
    probeLocal: projectId => projectDirectory('probeLocal', projectId),
    localCatalog: projectId => projectDirectory('localCatalog', projectId),
    readLocal: (projectId, relative, digest) => projectDirectory('readLocal', projectId, relative, digest),
    saveLocal: (projectId, changes) => projectDirectory('saveLocal', projectId, changes),
    createLocalFolder: (projectId, relative) => projectDirectory('createLocalFolder', projectId, relative),
    localSample: projectId => projectDirectory('localSample', projectId),
    svn: (projectId, action, argument) => chooseProjectDirectory('svn', projectId, action, argument),
  },
  onAssetSaved: callback => {
    const listener = (_event, filename) => callback(filename);
    ipcRenderer.on('desktop:asset-saved', listener);
    return () => { ipcRenderer.removeListener('desktop:asset-saved', listener); };
  },
});
