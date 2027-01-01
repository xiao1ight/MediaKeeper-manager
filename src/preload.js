const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('api', {
  call: (name, ...args) => ipcRenderer.invoke('call', name, ...args),
  on: fn => { ipcRenderer.on('event', (_e, channel, data) => fn(channel, data)) }
})
