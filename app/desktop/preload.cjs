const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('gameSparkerDesktop', {
  chooseSaveDirectory: () => navigator.userActivation.isActive
    ? ipcRenderer.invoke('desktop:choose-directory') : Promise.resolve(false),
  openInPhotoshop: filePath => navigator.userActivation.isActive
    ? ipcRenderer.invoke('desktop:open-in-photoshop', filePath) : Promise.resolve(null),
  setTheme: theme => ipcRenderer.send('desktop:set-theme', theme),
  onAssetSaved: callback => {
    const listener = (_event, filename) => callback(filename);
    ipcRenderer.on('desktop:asset-saved', listener);
    return () => { ipcRenderer.removeListener('desktop:asset-saved', listener); };
  },
});
