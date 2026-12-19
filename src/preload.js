const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('jarvis', {
  on: (ch, fn) => ipcRenderer.on(ch, (e, d) => fn(d)),
  send: (ch, d) => ipcRenderer.send(ch, d),
});
