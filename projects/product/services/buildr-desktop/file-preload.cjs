const {contextBridge, ipcRenderer} = require('electron');
contextBridge.exposeInMainWorld('buildrOpenBrowserFile', async url => {
  if (!navigator.userActivation.isActive) return 'failed';
  return ipcRenderer.invoke('buildr:open-browser-file', url);
});
