const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('recorder', {
  settings: () => ipcRenderer.invoke('settings'),
  open: (value) => ipcRenderer.invoke('open-channel', value),
  folder: () => ipcRenderer.invoke('folder'),
  reveal: () => ipcRenderer.invoke('reveal'),
  begin: (channel) => ipcRenderer.invoke('begin', channel),
  finish: (channel) => ipcRenderer.invoke('finish', channel),
  previewTest: (channel, locked) => ipcRenderer.invoke('test-preview', channel, locked),
  reportTest: (value) => ipcRenderer.invoke('test-result', value),
  onStatus: (listener) => ipcRenderer.on('status', (_event, channel, value) => listener(channel, value)),
  onRecordingStarted: (listener) => ipcRenderer.on('recording-started', (_event, channel, quality) => listener(channel, quality)),
  onRecordingFinished: (listener) => ipcRenderer.on('recording-finished', (_event, channel, result) => listener(channel, result))
});
