'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('fusionBridge', {
    onCommand: callback => ipcRenderer.on('fusion-command', (_event, command) => callback(command)),
    ready: () => ipcRenderer.send('fusion-ready'),
    line: line => ipcRenderer.send('fusion-line', line),
    error: message => ipcRenderer.send('fusion-error', message)
});
