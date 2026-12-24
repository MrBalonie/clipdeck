const { contextBridge, ipcRenderer } = require('electron');

function onEvent(channel, callback) {
  const listener = (_event, data) => callback(data);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('clipdeck', {
  // Window controls (frameless titlebar)
  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    maximizeToggle: () => ipcRenderer.invoke('window:maximize-toggle'),
    close: () => ipcRenderer.invoke('window:close'),
    isMaximized: () => ipcRenderer.invoke('window:is-maximized'),
    onMaximizedChange: (cb) => onEvent('window:maximized-changed', cb),
  },

  // Config & settings
  config: {
    get: () => ipcRenderer.invoke('config:get'),
    save: (partial) => ipcRenderer.invoke('config:save', partial),
    pickFolder: (title, defaultPath) => ipcRenderer.invoke('dialog:pick-folder', { title, defaultPath }),
    getCapabilities: () => ipcRenderer.invoke('system:capabilities'),
    recheckCapabilities: () => ipcRenderer.invoke('system:recheck-capabilities'),
    copyText: (text) => ipcRenderer.invoke('system:copy-text', { text }),
    getVersion: () => ipcRenderer.invoke('system:version'),
    getCacheInfo: () => ipcRenderer.invoke('cache:info'),
    clearCache: () => ipcRenderer.invoke('cache:clear'),
  },

  // Library scanning & metadata
  library: {
    scan: () => ipcRenderer.invoke('library:scan'),
    requestThumbnail: (clipId, highPriority) => ipcRenderer.invoke('library:request-thumb', { clipId, highPriority }),
    precacheVisible: (clipIds) => ipcRenderer.invoke('library:precache-visible', { clipIds }),
    onThumbnailReady: (cb) => onEvent('library:thumb-ready', cb),
    onAudioCached: (cb) => onEvent('library:audio-cached', cb),
    onPrecacheStatus: (cb) => onEvent('library:precache-status', cb),
    onClipsUpdated: (cb) => onEvent('library:updated', cb),
  },

  // Clip editing, probing, proxies
  clip: {
    open: (clipId) => ipcRenderer.invoke('clip:open', { clipId }),
    saveEdit: (clipId, editState) => ipcRenderer.invoke('clip:save-edit', { clipId, editState }),
    rename: (clipId, title) => ipcRenderer.invoke('clip:rename', { clipId, title }),
    setGameBulk: (clipIds, game) => ipcRenderer.invoke('clip:set-game-bulk', { clipIds, game }),
    revealSource: (filePath) => ipcRenderer.invoke('shell:reveal-file', { filePath }),
    openFolder: (folderPath) => ipcRenderer.invoke('shell:open-folder', { folderPath }),
    onProxyProgress: (cb) => onEvent('clip:proxy-progress', cb),
  },

  // Offline local Whisper transcripts
  transcript: {
    listModels: () => ipcRenderer.invoke('transcript:list-models'),
    downloadModel: (modelId) => ipcRenderer.invoke('transcript:download-model', { modelId }),
    run: (payload) => ipcRenderer.invoke('transcript:run', payload),
    exportSrt: (payload) => ipcRenderer.invoke('transcript:export-srt', payload),
    onModelProgress: (cb) => onEvent('transcript:model-progress', cb),
    onProgress: (cb) => onEvent('transcript:progress', cb),
  },

  // Exports & native drag-to-Discord
  export: {
    start: (payload) => ipcRenderer.invoke('export:start', payload),
    cancel: (jobId) => ipcRenderer.invoke('export:cancel', { jobId }),
    onProgress: (cb) => onEvent('export:progress', cb),
    startDrag: (filePath) => ipcRenderer.send('export:start-drag', { filePath }),
    copyFile: (filePath) => ipcRenderer.invoke('export:copy-file', { filePath }),
  },
});
