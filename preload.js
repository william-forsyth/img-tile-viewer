'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  minimize:         () => ipcRenderer.send('window:minimize'),
  maximize:         () => ipcRenderer.send('window:maximize'),
  close:            () => ipcRenderer.send('window:close'),
  toggleFullscreen: () => ipcRenderer.send('window:fullscreen'),
  newWindow:        () => ipcRenderer.send('window:new'),
  onMaximizeChange: (cb) => ipcRenderer.on('window:maximized', (_, val) => cb(val)),
  onFullscreenChange: (cb) => ipcRenderer.on('window:fullscreened', (_, val) => cb(val)),

  // Folder sidebar
  pickFolderRoot:    ()      => ipcRenderer.invoke('folder:pick-root'),
  listDir:           (p)     => ipcRenderer.invoke('folder:list-dir', p),
  loadSidebarState:  ()      => ipcRenderer.invoke('folder:load-state'),
  saveSidebarState:  (state) => ipcRenderer.invoke('folder:save-state', state),
  watchFolder:       (p)     => ipcRenderer.invoke('folder:watch', p),
  unwatchFolder:     (p)     => ipcRenderer.invoke('folder:unwatch', p),
  openFolderInExplorer: (p)  => ipcRenderer.invoke('folder:open-in-explorer', p),
  loadGallery:       (p)        => ipcRenderer.invoke('folder:load-gallery', p),
  saveGallery:       (p, patch) => ipcRenderer.invoke('folder:save-gallery', p, patch),
  readFile:          (p)     => ipcRenderer.invoke('folder:read-file', p),
  trashFile:         (p)     => ipcRenderer.invoke('file:trash', p),
  trashFolder:       (p)     => ipcRenderer.invoke('folder:trash', p),
  onFolderChanged:   (cb)    => ipcRenderer.on('folder:changed', (_, data) => cb(data)),
});
