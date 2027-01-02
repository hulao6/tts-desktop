/**
 * 本地配置与历史记录存储模块
 * - API Key 使用 Electron safeStorage 进行系统级加密（Windows DPAPI / macOS Keychain）
 * - 支持多平台（Fish Audio / ElevenLabs / MOSS）、每平台多个 API Key
 * - 配置与历史记录以 JSON 文件保存在用户数据目录
 */

const fs = require('fs');
const path = require('path');
const { safeStorage } = require('electron');

const DEFAULT_CONFIG = {
  // 旧字段：保留兼容（renderer 与旧测试依赖），值 = 当前平台当前 Key
  apiKey: '',
  model: 's3-pro-free',
  referenceId: '',
  speed: 1.0,
  format: 'mp3',
  saveDir: '',
  autoPlay: false,
  // 新字段
  platform: 'fish',
  accounts: {
    fish: { keys: [], activeKeyId: '', model: 's3-pro-free', voiceId: '', quota: null },
    elevenlabs: { keys: [], activeKeyId: '', model: 'eleven_multilingual_v2', voiceId: '', quota: null },
    moss: { keys: [], activeKeyId: '', model: 'moss-tts-2.0-flash-preview', voiceId: '', quota: null }
  }
};

const PLATFORM_IDS = Object.keys(DEFAULT_CONFIG.accounts);

function normalizePlatform(p) {
  return PLATFORM_IDS.includes(p) ? p : 'fish';
}

/** 生成 Key 的唯一 ID */
function newKeyId() {
  return 'k_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
}

class ConfigStore {
  constructor(userDataPath) {
    this.userDataPath = userDataPath;
    this.configPath = path.join(userDataPath, 'config.json');
    this.keyPath = path.join(userDataPath, 'api-key.enc');
    this.keysPath = path.join(userDataPath, 'keys.enc');
    this.historyPath = path.join(userDataPath, 'history.json');
    this._ensureDir();
    this._migrate();
  }

  _ensureDir() {
    if (!fs.existsSync(this.userDataPath)) {
      fs.mkdirSync(this.userDataPath, { recursive: true });
    }
  }

  /**
   * 迁移旧配置：旧版只有单个 apiKey（存在 api-key.enc），
   * 迁移为 fish 平台下的一个 Key，保留原有行为。
   */
  _migrate() {
    try {
      if (fs.existsSync(this.keysPath)) return; // 新格式已存在
      const oldKey = this._readRawKey();
      if (!oldKey) return;
      let config = {};
      try {
        config = JSON.parse(fs.readFileSync(this.configPath, 'utf-8'));
      } catch { /* 忽略损坏 */ }
      if (config.accounts) return; // 已是新格式

      const id = newKeyId();
      config.accounts = {
        fish: {
          keys: [{ id, alias: '默认 Key', key: oldKey, enabled: true }],
          activeKeyId: id,
          model: config.model || 's3-pro-free',
          voiceId: config.referenceId || '',
          quota: null
        },
        elevenlabs: { keys: [], activeKeyId: '', model: 'eleven_multilingual_v2', voiceId: '', quota: null },
        moss: { keys: [], activeKeyId: '', model: 'moss-tts-2.0-flash-preview', voiceId: '', quota: null }
      };
      config.platform = 'fish';
      fs.writeFileSync(this.configPath, JSON.stringify(config, null, 2), 'utf-8');
    } catch { /* 迁移失败不影响主流程 */ }
  }

  _encrypt(text) {
    if (safeStorage.isEncryptionAvailable()) {
      return safeStorage.encryptString(text);
    }
    return Buffer.from(text, 'utf-8'); // 降级：系统加密不可用时
  }

  _decrypt(buf) {
    if (!buf) return '';
    try {
      if (safeStorage.isEncryptionAvailable()) return safeStorage.decryptString(buf);
      return buf.toString('utf-8');
    } catch {
      return '';
    }
  }

  /** 读取旧的单 Key 文件 */
  _readRawKey() {
    try {
      if (!fs.existsSync(this.keyPath)) return '';
      return this._decrypt(fs.readFileSync(this.keyPath));
    } catch {
      return '';
    }
  }

  /** 读取所有 Key 的加密映射 { id: plainKey } */
  _readKeys() {
    try {
      if (!fs.existsSync(this.keysPath)) return {};
      const buf = fs.readFileSync(this.keysPath);
      const json = this._decrypt(buf);
      return json ? (JSON.parse(json) || {}) : {};
    } catch {
      return {};
    }
  }

  /** 写入所有 Key 的加密映射 */
  _writeKeys(map) {
    const json = JSON.stringify(map || {});
    fs.writeFileSync(this.keysPath, this._encrypt(json), { mode: 0o600 });
  }

  /** 读取配置（API Key 已解密并注入 accounts） */
  getConfig() {
    let config = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
    try {
      if (fs.existsSync(this.configPath)) {
        const raw = fs.readFileSync(this.configPath, 'utf-8');
        const disk = JSON.parse(raw);
        config = { ...config, ...disk };
      }
    } catch { /* 配置文件损坏时使用默认值 */ }

    // 确保 accounts 结构完整
    const diskAccounts = config.accounts || {};
    config.accounts = {};
    for (const p of PLATFORM_IDS) {
      config.accounts[p] = { ...DEFAULT_CONFIG.accounts[p], ...(diskAccounts[p] || {}) };
    }

    // 注入解密后的 Key
    const keyMap = this._readKeys();
    for (const p of PLATFORM_IDS) {
      const acc = config.accounts[p];
      acc.keys = Array.isArray(acc.keys) ? acc.keys : [];
      acc.keys.forEach((k) => { k.key = keyMap[k.id] || ''; });
    }

    // 兼容：若 keys.enc 不存在但旧 api-key.enc 有值（迁移未执行），补进 fish
    if (!fs.existsSync(this.keysPath)) {
      const oldKey = this._readRawKey();
      if (oldKey && !config.accounts.fish.keys.length) {
        const id = newKeyId();
        config.accounts.fish.keys.push({ id, alias: '默认 Key', key: oldKey, enabled: true });
        config.accounts.fish.activeKeyId = id;
      }
    }

    // 顶层字段镜像：当前平台当前 Key
    const platform = normalizePlatform(config.platform);
    config.platform = platform;
    const acc = config.accounts[platform];
    const active = acc.keys.find((k) => k.id === acc.activeKeyId && k.enabled) || acc.keys.find((k) => k.enabled);
    config.apiKey = active ? (active.key || '') : '';
    config.model = acc.model || DEFAULT_CONFIG.accounts[platform].model;
    config.referenceId = acc.voiceId || '';

    if (!config.saveDir) {
      config.saveDir = path.join(require('electron').app.getPath('documents'), 'Fish-TTS-Output');
    }
    return config;
  }

  /** 保存配置（API Key 单独加密存储，config.json 不含明文） */
  saveConfig(config) {
    try {
      const { apiKey, accounts, platform, ...rest } = config || {};

      let existing = {};
      try {
        if (fs.existsSync(this.configPath)) existing = JSON.parse(fs.readFileSync(this.configPath, 'utf-8'));
      } catch { existing = {}; }

      // accounts：以传入为准，否则沿用磁盘
      const incomingAccounts = accounts || existing.accounts || {};
      const oldKeyMap = this._readKeys();
      const nextAccounts = {};
      const keyMap = {};
      for (const p of PLATFORM_IDS) {
        const src = incomingAccounts[p] || DEFAULT_CONFIG.accounts[p];
        const keys = Array.isArray(src.keys) ? src.keys : [];
        const cleanKeys = [];
        for (const k of keys) {
          const id = k.id || newKeyId();
          const plain = typeof k.key === 'string' ? k.key.trim() : '';
          if (plain) keyMap[id] = plain;
          cleanKeys.push({
            id,
            alias: String(k.alias || '未命名 Key'),
            enabled: k.enabled !== false,
            // 不落盘明文，仅标记该 Key 是否已有值
            hasKey: !!plain || !!oldKeyMap[id]
          });
        }
        nextAccounts[p] = {
          keys: cleanKeys,
          activeKeyId: src.activeKeyId || (cleanKeys[0] && cleanKeys[0].id) || '',
          model: src.model || DEFAULT_CONFIG.accounts[p].model,
          voiceId: src.voiceId || '',
          quota: src.quota || null
        };
      }

      // 兼容旧调用：saveConfig({ apiKey: 'xxx', model: '...' })
      // 未传 accounts 且传了 model/referenceId 时，反向同步到当前平台账户
      if (!accounts) {
        const targetPlatform = normalizePlatform(platform || existing.platform);
        if (typeof rest.model === 'string') nextAccounts[targetPlatform].model = rest.model;
        if (typeof rest.referenceId === 'string') nextAccounts[targetPlatform].voiceId = rest.referenceId;
      }

      // 传入 accounts 时以 accounts 为权威，忽略镜像 apiKey，避免覆盖当前 Key
      if (typeof apiKey === 'string' && !accounts) {
        const targetPlatform = normalizePlatform(platform || existing.platform);
        const acc = nextAccounts[targetPlatform];
        if (apiKey.trim()) {
          const active = acc.keys.find((k) => k.id === acc.activeKeyId) || acc.keys[0];
          if (active) {
            keyMap[active.id] = apiKey.trim();
            active.hasKey = true;
          } else {
            const id = newKeyId();
            acc.keys.push({ id, alias: '默认 Key', enabled: true, hasKey: true });
            acc.activeKeyId = id;
            keyMap[id] = apiKey.trim();
          }
        } else if (apiKey === '') {
          // 显式清空：删除所有 Key（兼容旧测试“清空 API Key 后读取为空”）
          nextAccounts[targetPlatform].keys = [];
          nextAccounts[targetPlatform].activeKeyId = '';
        }
      }

      // 合并旧 keyMap：UI 传回的 key 可能为空字符串（未改动），保留原值
      const mergedMap = { ...oldKeyMap, ...keyMap };
      // 清理已删除的 Key
      const allIds = new Set();
      for (const p of PLATFORM_IDS) nextAccounts[p].keys.forEach((k) => allIds.add(k.id));
      for (const id of Object.keys(mergedMap)) if (!allIds.has(id)) delete mergedMap[id];

      this._writeKeys(mergedMap);

      // 顶层 apiKey 单独加密（兼容旧文件与旧测试）
      const currentPlatform = normalizePlatform(platform || existing.platform);
      const curAcc = nextAccounts[currentPlatform];
      const curActive = curAcc.keys.find((k) => k.id === curAcc.activeKeyId) || curAcc.keys[0];
      const plainCurrent = curActive ? (mergedMap[curActive.id] || '') : '';
      if (plainCurrent) {
        this._writeKey(plainCurrent);
      } else if (fs.existsSync(this.keyPath)) {
        fs.unlinkSync(this.keyPath);
      }

      const merged = {
        ...DEFAULT_CONFIG,
        ...existing,
        ...rest,
        platform: currentPlatform,
        accounts: nextAccounts
      };
      // 不落盘明文 apiKey
      delete merged.apiKey;
      fs.writeFileSync(this.configPath, JSON.stringify(merged, null, 2), 'utf-8');
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  _writeKey(plainKey) {
    fs.writeFileSync(this.keyPath, this._encrypt(plainKey), { mode: 0o600 });
  }

  // ---------- 多 Key 管理 ----------

  /** 添加 Key：{ platform, alias, key } */
  addKey({ platform, alias, key }) {
    try {
      const p = normalizePlatform(platform);
      if (!key || !key.trim()) return { success: false, error: 'API Key 不能为空' };
      const config = this.getConfig();
      const acc = config.accounts[p];
      const id = newKeyId();
      acc.keys.push({ id, alias: String(alias || '未命名 Key').trim() || '未命名 Key', key: key.trim(), enabled: true });
      // 当前 Key 为空（如旧配置迁移留下的“默认 Key”）或已停用时，新 Key 自动生效
      const current = acc.keys.find((k) => k.id === acc.activeKeyId);
      if (!current || !current.key || !current.enabled) acc.activeKeyId = id;
      config.platform = p;
      // 删除镜像字段，避免 saveConfig 的旧版 apiKey 兼容分支误清空/覆盖 Key
      delete config.apiKey;
      return this.saveConfig(config);
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  /** 更新 Key：{ platform, id, alias, key, enabled }（key 为空表示不改） */
  updateKey({ platform, id, alias, key, enabled }) {
    try {
      const p = normalizePlatform(platform);
      const config = this.getConfig();
      const acc = config.accounts[p];
      const target = acc.keys.find((k) => k.id === id);
      if (!target) return { success: false, error: '未找到该 Key' };
      if (typeof alias === 'string') target.alias = alias.trim() || target.alias;
      if (typeof key === 'string' && key.trim()) target.key = key.trim();
      if (typeof enabled === 'boolean') target.enabled = enabled;
      config.platform = p;
      // 删除镜像字段，避免 saveConfig 的旧版 apiKey 兼容分支误清空/覆盖 Key
      delete config.apiKey;
      return this.saveConfig(config);
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  /** 删除 Key */
  removeKey({ platform, id }) {
    try {
      const p = normalizePlatform(platform);
      const config = this.getConfig();
      const acc = config.accounts[p];
      acc.keys = acc.keys.filter((k) => k.id !== id);
      if (acc.activeKeyId === id) {
        const next = acc.keys.find((k) => k.enabled);
        acc.activeKeyId = next ? next.id : '';
      }
      config.platform = p;
      // 删除镜像字段，避免 saveConfig 的旧版 apiKey 兼容分支误清空/覆盖 Key
      delete config.apiKey;
      return this.saveConfig(config);
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  /** 设为当前 Key */
  setActiveKey({ platform, id }) {
    try {
      const p = normalizePlatform(platform);
      const config = this.getConfig();
      const acc = config.accounts[p];
      const target = acc.keys.find((k) => k.id === id);
      if (!target) return { success: false, error: '未找到该 Key' };
      acc.activeKeyId = id;
      config.platform = p;
      // 删除镜像字段，避免 saveConfig 的旧版 apiKey 兼容分支误清空/覆盖 Key
      delete config.apiKey;
      return this.saveConfig(config);
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  /** 切换平台 */
  setPlatform(platform) {
    try {
      const p = normalizePlatform(platform);
      const config = this.getConfig();
      config.platform = p;
      config.model = config.accounts[p].model;
      config.referenceId = config.accounts[p].voiceId;
      return this.saveConfig(config);
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  /** 缓存某平台的额度信息 */
  setQuota(platform, quota) {
    try {
      const p = normalizePlatform(platform);
      const config = this.getConfig();
      config.accounts[p].quota = quota || null;
      config.platform = p;
      // 删除镜像字段，避免 saveConfig 的旧版 apiKey 兼容分支误清空/覆盖 Key
      delete config.apiKey;
      return this.saveConfig(config);
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  /** 获取历史记录（最多返回 100 条） */
  getHistory() {
    try {
      if (!fs.existsSync(this.historyPath)) return [];
      const data = JSON.parse(fs.readFileSync(this.historyPath, 'utf-8'));
      return Array.isArray(data) ? data.slice(0, 100) : [];
    } catch {
      return [];
    }
  }

  /** 添加一条历史记录 */
  addHistory(record) {
    try {
      const history = this.getHistory();
      history.unshift(record);
      fs.writeFileSync(this.historyPath, JSON.stringify(history.slice(0, 100), null, 2), 'utf-8');
      return true;
    } catch {
      return false;
    }
  }

  /** 清空历史记录 */
  clearHistory() {
    try {
      if (fs.existsSync(this.historyPath)) fs.unlinkSync(this.historyPath);
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  /** 确保输出目录存在 */
  ensureSaveDir(dir) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return dir;
  }
}

module.exports = { ConfigStore, DEFAULT_CONFIG, newKeyId };
