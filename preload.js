const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('recorder', {
  settings: () => ipcRenderer.invoke('settings'),
  open: (value) => ipcRenderer.invoke('open-channel', value),
  newTab: () => ipcRenderer.invoke('new-tab'),
  close: (channel) => ipcRenderer.invoke('close-channel', channel),
  folder: () => ipcRenderer.invoke('folder'),
  reveal: () => ipcRenderer.invoke('reveal'),
  begin: (channel) => ipcRenderer.invoke('begin', channel),
  finish: (channel) => ipcRenderer.invoke('finish', channel),
  previewTest: (channel) => ipcRenderer.invoke('test-preview', channel),
  reportTest: (value) => ipcRenderer.invoke('test-result', value),
  onStatus: (listener) => ipcRenderer.on('status', (_event, channel, value) => listener(channel, value)),
  onRecordingStarted: (listener) => ipcRenderer.on('recording-started', (_event, channel, quality) => listener(channel, quality)),
  onRecordingPreroll: (listener) => ipcRenderer.on('recording-preroll', (_event, channel) => listener(channel)),
  onRecordingFinished: (listener) => ipcRenderer.on('recording-finished', (_event, channel, result) => listener(channel, result))
});
