'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  // Resolves to { value } or { error: { message, status } }.
  call: (name, ...args) => ipcRenderer.invoke('call', name, ...args),
  on(channel, listener) {
    if (['state', 'open', 'scheme', 'find-open', 'find-close', 'find-result'].includes(channel)) {
      ipcRenderer.on(channel, (_event, value) => listener(value));
    }
  },
});
