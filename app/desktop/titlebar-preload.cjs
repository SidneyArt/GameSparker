const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('titleBar', {
  chooseDirectory: () => ipcRenderer.invoke('desktop:choose-directory'),
  refresh: () => ipcRenderer.invoke('desktop:refresh'),
  onStatus: callback => {
    ipcRenderer.on('desktop:status', (_event, message, detail) => callback(message, detail));
  },
});
