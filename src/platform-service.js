/**
 * 平台路由层：统一管理 Fish Audio / ElevenLabs / MOSS 三个 TTS 平台
 * 对上层（IPC / UI）暴露一致的接口，按当前平台 + 当前 Key 自动分发
 */

const { FishService } = require('./fish-service');
const { ElevenLabsService } = require('./elevenlabs-service');
const { MossService } = require('./moss-service');

const PLATFORMS = [
  { id: 'fish', name: 'Fish Audio', keyHint: 'fish.audio', defaultModel: 's3-pro-free' },
  { id: 'elevenlabs', name: 'ElevenLabs', keyHint: 'elevenlabs.io', defaultModel: 'eleven_multilingual_v2' },
  { id: 'moss', name: 'MOSS', keyHint: 'platform.moss.cn', defaultModel: 'moss-tts-2.0-flash-preview' }
];

const VALID_PLATFORMS = PLATFORMS.map((p) => p.id);

class PlatformService {
  constructor(configStore) {
    this.store = configStore;
    this._fish = new FishService('');
    this._eleven = new ElevenLabsService('');
    this._moss = new MossService('');
  }

  /** 当前平台 ID */
  getPlatform() {
    const config = this.store.getConfig();
    return VALID_PLATFORMS.includes(config.platform) ? config.platform : 'fish';
  }

  /** 取当前平台当前激活 Key 的明文（无可用 Key 返回空串） */
  getActiveKey(platform) {
    const config = this.store.getConfig();
    const p = platform || config.platform;
    const account = config.accounts && config.accounts[p];
    if (!account) return { id: '', alias: '', key: '' };
    const keys = Array.isArray(account.keys) ? account.keys : [];
    let key = keys.find((k) => k.id === account.activeKeyId && k.enabled);
    if (!key) key = keys.find((k) => k.enabled);
    return key ? { id: key.id, alias: key.alias || '未命名 Key', key: key.key || '' } : { id: '', alias: '', key: '' };
  }

  /** 按当前平台返回已注入 Key 的服务实例 */
  _service() {
    const platform = this.getPlatform();
    const active = this.getActiveKey(platform);
    if (platform === 'elevenlabs') {
      this._eleven.setApiKey(active.key);
      return this._eleven;
    }
    if (platform === 'moss') {
      this._moss.setApiKey(active.key);
      return this._moss;
    }
    this._fish.setApiKey(active.key);
    return this._fish;
  }

  /** 用指定平台的指定 Key 构造服务（用于测活/额度批量查询） */
  serviceFor(platform, apiKey) {
    if (platform === 'elevenlabs') return new ElevenLabsService(apiKey);
    if (platform === 'moss') return new MossService(apiKey);
    return new FishService(apiKey);
  }

  async synthesize(params) {
    return await this._service().synthesize(params);
  }

  async getModels() {
    return await this._service().getModels();
  }

  async getVoices() {
    return await this._service().getVoices();
  }

  async getMyVoices() {
    return await this._service().getMyVoices();
  }

  async cloneVoice(params) {
    return await this._service().cloneVoice(params);
  }

  async deleteVoice(voiceId) {
    return await this._service().deleteVoice(voiceId);
  }

  /** 查询当前平台当前 Key 的额度，并规范化输出 */
  async getQuota() {
    const platform = this.getPlatform();
    const active = this.getActiveKey(platform);
    if (!active.key) {
      return { platform, keyId: '', alias: '', used: 0, limit: 0, remaining: 0, unit: '', tier: '', error: '尚未配置 API Key' };
    }
    try {
      const service = this.serviceFor(platform, active.key);
      const data = await service.getAccount();
      return { platform, keyId: active.id, alias: active.alias, ...data };
    } catch (err) {
      return { platform, keyId: active.id, alias: active.alias, error: err.message || String(err) };
    }
  }
}

module.exports = { PlatformService, PLATFORMS };
