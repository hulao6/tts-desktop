/**
 * IPC 处理器注册模块
 * 由主进程调用，抽成独立模块以便测试脚本复用真实处理逻辑
 * 同时兼容旧签名（fishService）与新签名（platformService 多平台路由）
 */

const fs = require('fs');
const path = require('path');
const { ipcMain, shell, dialog } = require('electron');
const { PLATFORMS } = require('./platform-service');
const { FishService } = require('./fish-service');
const { NO_SPEED_MODELS: EL_NO_SPEED_MODELS } = require('./elevenlabs-service');
const { applyTempo } = require('./audio-tempo');

/**
 * 校验 Fish Key 是否为真正的 Fish Audio API Key 且具备 tts:write 权限
 * 管理 Key / 其他平台 Key 不能用于合成，必须在添加前拦下，避免误激活
 */
async function verifyFishKey(rawKey) {
  const key = String(rawKey || '').trim();
  if (!key) return { ok: false, error: 'API Key 不能为空' };
  if (!key.startsWith('sk-fish-')) {
    return {
      ok: false,
      error: '这不是 Fish Audio API Key（应以 sk-fish- 开头）。管理 Key 或其他平台的 Key 不能用于合成；请在 https://fish.audio/app/api-keys 创建 Scoped Key 并勾选 Text to Speech（tts:write）'
    };
  }
  try {
    const info = await new FishService(key).getKeyInfo();
    const scopes = Array.isArray(info.effective_scopes) ? info.effective_scopes : [];
    if (info.key_type === 'scoped' && scopes.length && !scopes.includes('tts:write')) {
      return {
        ok: false,
        error: '该 Key 缺少 tts:write（Text to Speech）权限；请在 https://fish.audio/app/api-keys 编辑该 Key，勾选 Text to Speech 后保存'
      };
    }
    return { ok: true, keyInfo: info };
  } catch (err) {
    // 4xx 说明服务端明确拒绝该 Key；网络/5xx 不阻断离线保存
    if (err && err.status >= 400 && err.status < 500) {
      return { ok: false, error: err.message || String(err) };
    }
    return { ok: true, warning: err.message || String(err) };
  }
}

/**
 * @param {Object} ctx
 * @param {ConfigStore} ctx.store 配置存储实例
 * @param {PlatformService} [ctx.platformService] 多平台路由（新）
 * @param {FishService} [ctx.fishService] 旧版单平台服务（兼容测试）
 * @param {Function} ctx.getWindow 获取当前窗口的函数
 */
function registerIpcHandlers({ store, platformService, fishService, getWindow }) {
  // 兼容旧调用：没有 platformService 时，用 fishService 包一层极简适配器
  const svc = platformService || (fishService ? {
    synthesize: (p) => fishService.synthesize(p),
    getModels: () => fishService.getModels(),
    getVoices: () => fishService.getVoices(),
    getMyVoices: () => fishService.getMyVoices(),
    cloneVoice: (p) => fishService.cloneVoice(p),
    deleteVoice: (id) => fishService.deleteVoice(id),
    getQuota: async () => {
      try { return { ...(await fishService.getAccount()), alias: '' }; }
      catch (err) { return { error: err.message }; }
    },
    getPlatform: () => 'fish'
  } : null);

  ipcMain.handle('get-config', () => store.getConfig());

  ipcMain.handle('save-config', async (_event, config) => {
    const result = store.saveConfig(config);
    if (result.success && fishService) {
      fishService.setApiKey(store.getConfig().apiKey);
    }
    return result;
  });

  ipcMain.handle('get-models', async () => await svc.getModels());

  ipcMain.handle('get-voices', async () => await svc.getVoices());

  /** 获取「我的」音色（克隆生成的） */
  ipcMain.handle('get-my-voices', async () => {
    try {
      return { success: true, voices: await svc.getMyVoices() };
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
      const result = await svc.cloneVoice(params);

      // 轻量确认音色状态，失败不影响克隆结果本身
      let state = result.state;
      if (platformService && platformService.getPlatform() === 'fish' && result.id) {
        try {
          const voice = await platformService._service().getVoice(result.id);
          state = voice.state || state;
        } catch { /* 忽略 */ }
      }

      return { success: true, voice: { ...result, state } };
    } catch (err) {
      return { success: false, error: err.message || String(err) };
    }
  });

  /** 删除音色 */
  ipcMain.handle('delete-voice', async (_event, voiceId) => {
    try {
      await svc.deleteVoice(voiceId);
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('synthesize', async (_event, params) => {
    try {
      const config = store.getConfig();
      const model = params.model || config.model || '';
      const platform = config.platform || 'fish';
      // 服务端不支持语速的场景：Fish 免费档（拒绝 prosody.speed 400）、
      // ElevenLabs v3/v4 系列（官方不支持 voice_settings.speed）、
      // MOSS 全系列（官方 /v1/audio/speech 无 speed 字段）
      // 均不改请求语速，合成后用本地 WSOLA 保音调变速，确保滑块真实生效
      const freeFish = platform === 'fish' && /-free$/i.test(String(model));
      const elLocalTempo = platform === 'elevenlabs' && EL_NO_SPEED_MODELS.includes(String(model));
      const mossLocalTempo = platform === 'moss';
      const localTempo = freeFish || elLocalTempo || mossLocalTempo;
      const requestParams = localTempo ? Object.assign({}, params, { speed: 1.0 }) : params;
      let audioBuffer = await svc.synthesize(requestParams);
      const speed = Number(params.speed);
      if (isFinite(speed) && speed !== 1 && (localTempo || audioBuffer._prosodyFallback)) {
        audioBuffer = await applyTempo(audioBuffer, speed);
      }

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
        platform: config.platform,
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

  ipcMain.handle('get-history', () => store.getHistory());

  ipcMain.handle('clear-history', () => store.clearHistory());

  /** 校验 Key（旧通道：校验当前平台当前 Key） */
  ipcMain.handle('validate-api-key', async () => {
    try {
      const account = await svc.getQuota();
      if (account.error) throw new Error(account.error);
      return { success: true, account };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ============ 多平台 / 多 Key 新增通道 ============

  /** 平台清单与当前平台 */
  ipcMain.handle('get-platforms', () => ({
    platforms: PLATFORMS,
    current: store.getConfig().platform
  }));

  /** 切换平台（同步切换模型/音色到该平台上次选择） */
  ipcMain.handle('switch-platform', (_event, platform) => {
    const result = store.setPlatform(platform);
    if (result.success) {
      const config = store.getConfig();
      return { success: true, config };
    }
    return result;
  });

  /** 批量查询某平台所有启用 Key 的额度 */
  ipcMain.handle('get-all-quotas', async (_event, platform) => {
    const config = store.getConfig();
    const p = platform || config.platform;
    const acc = config.accounts[p];
    if (!acc || !platformService) return [];
    const results = [];
    for (const k of acc.keys.filter((x) => x.enabled && x.key)) {
      try {
        const service = platformService.serviceFor(p, k.key);
        const data = await service.getAccount();
        results.push({ id: k.id, alias: k.alias, ...data });
      } catch (err) {
        results.push({ id: k.id, alias: k.alias, error: err.message || String(err) });
      }
    }
    return results;
  });

  /** 查询当前 Key 额度并缓存 */
  ipcMain.handle('get-quota', async () => {
    const result = await svc.getQuota();
    if (!result.error && platformService) {
      store.setQuota(platformService.getPlatform(), result);
    }
    return result;
  });

  ipcMain.handle('add-api-key', async (_event, params) => {
    const p = params || {};
    const platform = p.platform || (platformService ? platformService.getPlatform() : 'fish');
    if (platform === 'fish') {
      const check = await verifyFishKey(p.key);
      if (!check.ok) return { success: false, error: check.error };
    }
    return store.addKey({ ...p, platform });
  });
  ipcMain.handle('update-api-key', (_event, params) => store.updateKey(params || {}));
  ipcMain.handle('remove-api-key', (_event, params) => store.removeKey(params || {}));
  ipcMain.handle('set-active-key', (_event, params) => store.setActiveKey(params || {}));

  /** 测试指定 Key 的连通性与额度（不切换当前 Key） */
  ipcMain.handle('test-api-key', async (_event, { platform, key } = {}) => {
    if (!key || !key.trim()) return { success: false, error: 'API Key 不能为空' };
    const p = platform || (platformService ? platformService.getPlatform() : 'fish');
    let keyInfo = null;
    if (p === 'fish') {
      const check = await verifyFishKey(key);
      if (!check.ok) return { success: false, error: check.error };
      keyInfo = check.keyInfo || null;
    }
    try {
      const service = platformService
        ? platformService.serviceFor(p, key.trim())
        : (fishService ? (fishService.setApiKey(key.trim()), fishService) : null);
      if (!service) throw new Error('服务未初始化');
      const account = await service.getAccount();
      const result = { success: true, account };
      if (keyInfo) result.keyInfo = keyInfo;
      return result;
    } catch (err) {
      return { success: false, error: err.message || String(err) };
    }
  });
}

module.exports = { registerIpcHandlers };
