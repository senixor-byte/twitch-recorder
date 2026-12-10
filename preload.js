const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('recorder', {
  settings: () => ipcRenderer.invoke('settings'),
  open: (value) => ipcRenderer.invoke('open-channel', value),
  folder: () => ipcRenderer.invoke('folder'),
  reveal: () => ipcRenderer.invoke('reveal'),
  begin: () => ipcRenderer.invoke('begin'),
  finish: () => ipcRenderer.invoke('finish'),
  minimizeTest: () => ipcRenderer.invoke('test-minimize'),
  reportTest: (value) => ipcRenderer.invoke('test-result', value),
  onStatus: (listener) => ipcRenderer.on('status', (_event, value, playing) => listener(value, playing)),
  onRecordingStarted: (listener) => ipcRenderer.on('recording-started', (_event, quality) => listener(quality)),
  onRecordingFinished: (listener) => ipcRenderer.on('recording-finished', (_event, result) => listener(result)),
  onStop: (listener) => ipcRenderer.on('stop', () => listener())
});
