/**
 * 本地配置与历史记录存储模块
 * - API Key 使用 Electron safeStorage 进行系统级加密（Windows DPAPI / macOS Keychain）
 * - 配置与历史记录以 JSON 文件保存在用户数据目录
 */

const fs = require('fs');
const path = require('path');
const { safeStorage } = require('electron');

const DEFAULT_CONFIG = {
  apiKey: '',
  model: 's3-pro-free',
  referenceId: '',
  speed: 1.0,
  format: 'mp3',
  saveDir: '',
  autoPlay: false
};

class ConfigStore {
  constructor(userDataPath) {
    this.userDataPath = userDataPath;
    this.configPath = path.join(userDataPath, 'config.json');
    this.keyPath = path.join(userDataPath, 'api-key.enc');
    this.historyPath = path.join(userDataPath, 'history.json');
    this._ensureDir();
  }

  _ensureDir() {
    if (!fs.existsSync(this.userDataPath)) {
      fs.mkdirSync(this.userDataPath, { recursive: true });
    }
  }

  /** 读取配置（API Key 已解密） */
  getConfig() {
    let config = { ...DEFAULT_CONFIG };
    try {
      if (fs.existsSync(this.configPath)) {
        const raw = fs.readFileSync(this.configPath, 'utf-8');
        config = { ...config, ...JSON.parse(raw) };
      }
    } catch {
      // 配置文件损坏时使用默认值
    }
    config.apiKey = this._readKey();
    if (!config.saveDir) {
      config.saveDir = path.join(require('electron').app.getPath('documents'), 'Fish-TTS-Output');
    }
    return config;
  }

  /** 保存配置（API Key 单独加密存储） */
  saveConfig(config) {
    try {
      const { apiKey, ...rest } = config;
      let existing = {};
      try {
        if (fs.existsSync(this.configPath)) {
          existing = JSON.parse(fs.readFileSync(this.configPath, 'utf-8'));
        }
      } catch {
        existing = {};
      }
      const merged = { ...DEFAULT_CONFIG, ...existing, ...rest };
      fs.writeFileSync(this.configPath, JSON.stringify(merged, null, 2), 'utf-8');
      if (typeof apiKey === 'string' && apiKey.trim()) {
        this._writeKey(apiKey.trim());
      } else if (apiKey === '') {
        // 显式清空
        if (fs.existsSync(this.keyPath)) fs.unlinkSync(this.keyPath);
      }
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  _writeKey(plainKey) {
    if (safeStorage.isEncryptionAvailable()) {
      const encrypted = safeStorage.encryptString(plainKey);
      fs.writeFileSync(this.keyPath, encrypted, { mode: 0o600 });
    } else {
      // 降级方案：仅当系统加密不可用时（极少数环境）
      fs.writeFileSync(this.keyPath, Buffer.from(plainKey, 'utf-8'), { mode: 0o600 });
    }
  }

  _readKey() {
    try {
      if (!fs.existsSync(this.keyPath)) return '';
      const buf = fs.readFileSync(this.keyPath);
      if (safeStorage.isEncryptionAvailable()) {
        return safeStorage.decryptString(buf);
      }
      return buf.toString('utf-8');
    } catch {
      return '';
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

module.exports = { ConfigStore, DEFAULT_CONFIG };
