const { contextBridge, ipcRenderer } = require('electron');
const versionFolder = (action, ...args) => ipcRenderer.invoke('desktop:version-folder:' + action, ...args);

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
  onAssetSaved: callback => {
    const listener = (_event, filename) => callback(filename);
    ipcRenderer.on('desktop:asset-saved', listener);
    return () => { ipcRenderer.removeListener('desktop:asset-saved', listener); };
  },
});
