const { contextBridge, ipcRenderer } = require('electron');

if (process.isMainFrame && location.origin === 'https://workspace.gamesparker.invalid') {
  const initial = ipcRenderer.sendSync('ssh-workspace:read-theme');
  if (['light', 'dark', 'system'].includes(initial)) localStorage.setItem('gamesparker-theme', initial);
  contextBridge.exposeInMainWorld('gameSparkerRemoteAppearance', {
    choose: value => ipcRenderer.send('ssh-workspace:choose-theme', value),
    onTheme: listener => {
      const notify = (_event, value) => listener(value);
      ipcRenderer.on('ssh-workspace:theme', notify);
      return () => ipcRenderer.off('ssh-workspace:theme', notify);
    },
  });
}
