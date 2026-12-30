const {contextBridge, ipcRenderer} = require('electron');
if (process.platform === 'darwin') contextBridge.exposeInMainWorld('buildrMacTitleBar', true);
contextBridge.exposeInMainWorld('buildrOpenBrowserFile', async url => {
  if (!navigator.userActivation.isActive) return 'failed';
  return ipcRenderer.invoke('buildr:open-browser-file', url);
});
