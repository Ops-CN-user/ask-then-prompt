'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  info: () => ipcRenderer.invoke('app:info'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: s => ipcRenderer.invoke('settings:save', s),
  callModel: (messages, temperature) => ipcRenderer.invoke('model:call', messages, temperature),
  fetchUrl: url => ipcRenderer.invoke('context:fetchUrl', url),
  listModels: baseUrl => ipcRenderer.invoke('models:list', baseUrl),
  hide: () => ipcRenderer.invoke('window:hide'),
  quit: () => ipcRenderer.invoke('app:quit'),
  pauseShortcut: () => ipcRenderer.invoke('shortcut:pause'),
  resumeShortcut: () => ipcRenderer.invoke('shortcut:resume'),
  copy: text => ipcRenderer.invoke('clipboard:copy', text),
  replace: text => ipcRenderer.invoke('selection:replace', text),
  feedback: category => ipcRenderer.invoke('shell:feedback', category),
  openHttps: url => ipcRenderer.invoke('shell:openHttps', url),
  onSelection: cb => ipcRenderer.on('selection', (_e, text) => cb(text)),
  onWinState: cb => ipcRenderer.on('win:state', (_e, state) => cb(state)),
});
