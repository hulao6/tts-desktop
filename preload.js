/**
 * 预加载脚本 - 在渲染进程与主进程之间建立安全桥梁
 * 仅暴露必要的 API，渲染进程无法直接访问 Node.js
 */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  getConfig: () => ipcRenderer.invoke('get-config'),
  saveConfig: (config) => ipcRenderer.invoke('save-config', config),
  getModels: () => ipcRenderer.invoke('get-models'),
  getVoices: () => ipcRenderer.invoke('get-voices'),
  getMyVoices: () => ipcRenderer.invoke('get-my-voices'),
  chooseAudioFiles: () => ipcRenderer.invoke('choose-audio-files'),
  cloneVoice: (params) => ipcRenderer.invoke('clone-voice', params),
  deleteVoice: (voiceId) => ipcRenderer.invoke('delete-voice', voiceId),
  synthesize: (params) => ipcRenderer.invoke('synthesize', params),
  playAudio: (filePath) => ipcRenderer.invoke('play-audio', filePath),
  openSaveDir: () => ipcRenderer.invoke('open-save-dir'),
  saveAudioAs: (filePath) => ipcRenderer.invoke('save-audio-as', filePath),
  chooseSaveDir: () => ipcRenderer.invoke('choose-save-dir'),
  getHistory: () => ipcRenderer.invoke('get-history'),
  clearHistory: () => ipcRenderer.invoke('clear-history'),
  validateApiKey: () => ipcRenderer.invoke('validate-api-key'),
  onHistoryUpdated: (callback) => {
    ipcRenderer.on('history-updated', () => callback());
  }
});
