const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('recorder', {
  settings: () => ipcRenderer.invoke('settings'),
  open: (value) => ipcRenderer.invoke('open-channel', value),
  folder: () => ipcRenderer.invoke('folder'),
  reveal: () => ipcRenderer.invoke('reveal'),
  prepare: () => ipcRenderer.invoke('prepare'),
  begin: () => ipcRenderer.invoke('begin'),
  append: (data) => ipcRenderer.invoke('append', data),
  finish: () => ipcRenderer.invoke('finish'),
  abort: () => ipcRenderer.invoke('abort'),
  minimizeTest: () => ipcRenderer.invoke('test-minimize'),
  reportTest: (value) => ipcRenderer.invoke('test-result', value),
  onStatus: (listener) => ipcRenderer.on('status', (_event, value, playing) => listener(value, playing)),
  onStop: (listener) => ipcRenderer.on('stop', () => listener())
});
