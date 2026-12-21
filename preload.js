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
  // 多平台 / 多 Key / 额度
  getPlatforms: () => ipcRenderer.invoke('get-platforms'),
  switchPlatform: (platform) => ipcRenderer.invoke('switch-platform', platform),
  getQuota: () => ipcRenderer.invoke('get-quota'),
  getAllQuotas: (platform) => ipcRenderer.invoke('get-all-quotas', platform),
  addApiKey: (params) => ipcRenderer.invoke('add-api-key', params),
  updateApiKey: (params) => ipcRenderer.invoke('update-api-key', params),
  removeApiKey: (params) => ipcRenderer.invoke('remove-api-key', params),
  setActiveKey: (params) => ipcRenderer.invoke('set-active-key', params),
  testApiKey: (params) => ipcRenderer.invoke('test-api-key', params),
  onHistoryUpdated: (callback) => {
    ipcRenderer.on('history-updated', () => callback());
  }
});
