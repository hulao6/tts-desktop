/**
 * IPC 处理器注册模块
 * 由主进程调用，抽成独立模块以便测试脚本复用真实处理逻辑
 */

const fs = require('fs');
const path = require('path');
const { ipcMain, shell, dialog } = require('electron');

/**
 * @param {Object} ctx
 * @param {ConfigStore} ctx.store 配置存储实例
 * @param {FishService} ctx.fishService API 服务实例
 * @param {Function} ctx.getWindow 获取当前窗口的函数
 */
function registerIpcHandlers({ store, fishService, getWindow }) {
  ipcMain.handle('get-config', () => {
    return store.getConfig();
  });

  ipcMain.handle('save-config', async (_event, config) => {
    const result = store.saveConfig(config);
    if (result.success && fishService) {
      fishService.setApiKey(store.getConfig().apiKey);
    }
    return result;
  });

  ipcMain.handle('get-models', async () => {
    return await fishService.getModels();
  });

  ipcMain.handle('get-voices', async () => {
    return await fishService.getVoices();
  });

  /** 获取「我的」音色（克隆生成的） */
  ipcMain.handle('get-my-voices', async () => {
    try {
      fishService.setApiKey(store.getConfig().apiKey);
      return { success: true, voices: await fishService.getMyVoices() };
    } catch (err) {
      return { success: false, error: err.message, voices: [] };
    }
  });

  /** 选择参考音频文件（支持多选） */
  ipcMain.handle('choose-audio-files', async () => {
    const result = await dialog.showOpenDialog(getWindow(), {
      title: '选择参考音频（建议 10~30 秒、干净的单人语音）',
      buttonLabel: '选择音频',
      filters: [
        { name: '音频文件', extensions: ['wav', 'mp3', 'm4a', 'ogg', 'flac', 'aac'] },
        { name: '所有文件', extensions: ['*'] }
      ],
      properties: ['openFile', 'multiSelections']
    });
    if (result.canceled || result.filePaths.length === 0) {
      return { canceled: true };
    }
    return {
      canceled: false,
      files: result.filePaths.map((p) => ({ path: p, name: path.basename(p) }))
    };
  });

  /** 克隆音色：上传参考音频创建持久化音色 */
  ipcMain.handle('clone-voice', async (_event, params) => {
    try {
      fishService.setApiKey(store.getConfig().apiKey);
      const result = await fishService.cloneVoice(params);

      // fast 模式下通常创建后即可用；这里做一次轻量确认，但不因超时而失败
      let state = result.state;
      try {
        const voice = await fishService.getVoice(result.id);
        state = voice.state || state;
      } catch {
        // 查询失败不影响克隆结果本身，UI 会在「我的音色」中展示
      }

      return { success: true, voice: { ...result, state } };
    } catch (err) {
      return { success: false, error: err.message || String(err) };
    }
  });

  /** 删除音色 */
  ipcMain.handle('delete-voice', async (_event, voiceId) => {
    try {
      fishService.setApiKey(store.getConfig().apiKey);
      await fishService.deleteVoice(voiceId);
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('synthesize', async (_event, params) => {
    try {
      fishService.setApiKey(store.getConfig().apiKey);
      const audioBuffer = await fishService.synthesize(params);

      const config = store.getConfig();
      const saveDir = store.ensureSaveDir(config.saveDir);
      const timestamp = new Date();
      const stamp = [
        timestamp.getFullYear(),
        String(timestamp.getMonth() + 1).padStart(2, '0'),
        String(timestamp.getDate()).padStart(2, '0'),
        '_',
        String(timestamp.getHours()).padStart(2, '0'),
        String(timestamp.getMinutes()).padStart(2, '0'),
        String(timestamp.getSeconds()).padStart(2, '0')
      ].join('');
      const format = (params.format || 'mp3').replace(/[^a-z0-9]/gi, '') || 'mp3';
      const filename = `tts_${stamp}.${format}`;
      const filePath = path.join(saveDir, filename);
      fs.writeFileSync(filePath, audioBuffer);

      store.addHistory({
        text: params.text,
        filePath,
        time: new Date().toISOString(),
        model: params.model || config.model,
        format,
        size: audioBuffer.length
      });

      const win = getWindow();
      if (win) win.webContents.send('history-updated');

      return { success: true, filePath };
    } catch (err) {
      return { success: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('play-audio', async (_event, filePath) => {
    try {
      if (!filePath || !fs.existsSync(filePath)) {
        throw new Error('音频文件不存在');
      }
      await shell.openPath(filePath);
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('open-save-dir', async () => {
    const config = store.getConfig();
    const saveDir = store.ensureSaveDir(config.saveDir);
    await shell.openPath(saveDir);
  });

  /** 另存为：弹出系统保存对话框，把已生成的音频复制到用户指定位置 */
  ipcMain.handle('save-audio-as', async (_event, filePath) => {
    try {
      if (!filePath || !fs.existsSync(filePath)) {
        throw new Error('音频文件不存在');
      }
      const defaultName = path.basename(filePath);
      const ext = path.extname(filePath).slice(1).toLowerCase();
      const result = await dialog.showSaveDialog(getWindow(), {
        title: '另存音频为',
        defaultPath: defaultName,
        buttonLabel: '保存',
        filters: [
          { name: ext === 'wav' ? 'WAV 音频' : 'MP3 音频', extensions: [ext || 'mp3'] },
          { name: '所有文件', extensions: ['*'] }
        ]
      });
      if (result.canceled || !result.filePath) {
        return { canceled: true };
      }
      // 用户可能改了扩展名，按实际输入路径保存
      fs.copyFileSync(filePath, result.filePath);
      return { canceled: false, success: true, filePath: result.filePath };
    } catch (err) {
      return { success: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('choose-save-dir', async () => {
    const result = await dialog.showOpenDialog(getWindow(), {
      properties: ['openDirectory'],
      title: '选择音频输出目录'
    });
    if (result.canceled || result.filePaths.length === 0) {
      return { canceled: true };
    }
    return { canceled: false, path: result.filePaths[0] };
  });

  ipcMain.handle('get-history', () => {
    return store.getHistory();
  });

  ipcMain.handle('clear-history', () => {
    return store.clearHistory();
  });

  ipcMain.handle('validate-api-key', async () => {
    try {
      fishService.setApiKey(store.getConfig().apiKey);
      const account = await fishService.getAccount();
      return { success: true, account };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });
}

module.exports = { registerIpcHandlers };
