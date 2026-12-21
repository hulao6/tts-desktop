/**
 * ElevenLabs API 服务模块
 * 封装 TTS 合成、模型/音色列表、额度查询、音色克隆
 * 接口与 FishService 对齐，供平台路由层统一调用
 * 使用 Node 22 内置 fetch，无第三方依赖
 */

const API_BASE = 'https://api.elevenlabs.io';

// 官方默认模型：multilingual v2，中文支持好且支持语速控制
const DEFAULT_MODEL = 'eleven_multilingual_v2';
const DEFAULT_VOICE = 'JBFqnCBsd6RMkjVDRZzb'; // George

// 语速：官方范围 0.7~1.2；UI 沿用 0.5~2.0 的语义，这里做 clamp
const SPEED_MIN = 0.7;
const SPEED_MAX = 1.2;

// 官方说明：v3 / v4 / v4-turbo 不支持语速控制，发送 speed 会被忽略
const NO_SPEED_MODELS = ['eleven_v3', 'eleven_v4', 'eleven_v4_turbo'];

const FALLBACK_MODELS = [
  { id: 'eleven_multilingual_v2', name: 'Multilingual v2（推荐·中文友好）' },
  { id: 'eleven_flash_v2_5', name: 'Flash v2.5（低延迟·支持语速）' },
  { id: 'eleven_turbo_v2_5', name: 'Turbo v2.5（快速·支持语速）' },
  { id: 'eleven_v3', name: 'Eleven v3（情感表达·不支持语速）' }
];

const ERROR_MESSAGES = {
  400: '请求参数有误，请检查文本、音色 ID 或模型设置',
  401: 'API Key 无效或已过期，请到设置中重新配置',
  403: '没有权限访问该资源，请检查 Key 所属工作区',
  404: '音色或模型不存在',
  422: '请求参数不合法（文本过长或参数超出范围）',
  429: '请求过于频繁或额度已用尽，请稍后重试或更换 Key',
  500: 'ElevenLabs 服务暂时不可用，请稍后重试',
  502: '网关错误，请稍后重试',
  503: '服务维护中，请稍后重试'
};

class ElevenLabsService {
  constructor(apiKey) {
    this.apiKey = apiKey || '';
  }

  setApiKey(apiKey) {
    this.apiKey = apiKey || '';
  }

  _headers(extra = {}) {
    return {
      'xi-api-key': this.apiKey,
      'Content-Type': 'application/json',
      ...extra
    };
  }

  _requireKey() {
    if (!this.apiKey) {
      throw new Error('尚未配置 ElevenLabs API Key，请先在设置中填写');
    }
  }

  async _handleError(response) {
    let detail = '';
    try {
      const text = await response.text();
      try {
        const json = JSON.parse(text);
        detail = json.detail && json.detail.message
          ? json.detail.message
          : (json.detail || json.message || json.error || text);
      } catch {
        detail = text;
      }
    } catch {
      detail = '';
    }
    const base = ERROR_MESSAGES[response.status] || `请求失败（HTTP ${response.status}）`;
    const msg = detail && detail !== base ? `${base}：${String(detail).slice(0, 200)}` : base;
    const error = new Error(msg);
    error.status = response.status;
    error.detail = detail;
    return error;
  }

  /**
   * TTS 合成
   * POST /v1/text-to-speech/{voice_id}?output_format=mp3_44100_128
   * 响应为二进制音频流
   */
  async synthesize({ text, model = DEFAULT_MODEL, referenceId = '', speed = 1.0, format = 'mp3' }) {
    this._requireKey();
    if (!text || !text.trim()) {
      throw new Error('文本内容不能为空');
    }

    const voiceId = referenceId || DEFAULT_VOICE;
    const modelId = model || DEFAULT_MODEL;
    // wav / pcm 需要 Pro 订阅；为稳定起见统一请求 mp3，避免普通账户 403
    const outputFormat = 'mp3_44100_128';

    const body = {
      text: text.trim(),
      model_id: modelId
    };

    // 语速映射：UI 0.5~2.0 -> 官方 0.7~1.2，1.0 保持不变
    if (!NO_SPEED_MODELS.includes(modelId)) {
      const s = Number(speed);
      if (isFinite(s) && s !== 1) {
        const mapped = Math.min(SPEED_MAX, Math.max(SPEED_MIN, s));
        body.voice_settings = { speed: Number(mapped.toFixed(2)) };
      }
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 120000);
    try {
      const response = await fetch(
        `${API_BASE}/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=${outputFormat}`,
        {
          method: 'POST',
          headers: this._headers(),
          body: JSON.stringify(body),
          signal: controller.signal
        }
      );
      if (!response.ok) {
        throw await this._handleError(response);
      }
      const arrayBuffer = await response.arrayBuffer();
      if (!arrayBuffer || arrayBuffer.byteLength === 0) {
        throw new Error('API 返回的音频数据为空');
      }
      // 统一按 mp3 落盘（ElevenLabs 默认输出即 mp3）
      return Buffer.from(arrayBuffer);
    } catch (err) {
      if (err.name === 'AbortError') {
        throw new Error('合成超时，请检查网络或稍后重试');
      }
      if (err.message && (err.message.includes('fetch failed') || err.code === 'ECONNREFUSED')) {
        throw new Error('无法连接 ElevenLabs 服务，请检查网络连接');
      }
      throw err;
    } finally {
      clearTimeout(timeout);
    }
  }

  /** 获取可用模型列表（过滤出支持 TTS 的） */
  async getModels() {
    try {
      this._requireKey();
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15000);
      let response;
      try {
        response = await fetch(`${API_BASE}/v1/models`, {
          method: 'GET',
          headers: this._headers(),
          signal: controller.signal
        });
      } finally {
        clearTimeout(timeout);
      }
      if (!response.ok) return FALLBACK_MODELS;
      const data = await response.json();
      const list = Array.isArray(data) ? data : (data.models || []);
      if (!Array.isArray(list) || !list.length) return FALLBACK_MODELS;
      const ttsModels = list
        .filter((m) => m.can_do_text_to_speech !== false)
        .map((m) => ({ id: String(m.model_id), name: String(m.name || m.model_id) }));
      return ttsModels.length ? ttsModels : FALLBACK_MODELS;
    } catch {
      return FALLBACK_MODELS;
    }
  }

  /** 获取音色列表 GET /v1/voices */
  async getVoices() {
    try {
      this._requireKey();
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15000);
      let response;
      try {
        response = await fetch(`${API_BASE}/v1/voices`, {
          method: 'GET',
          headers: this._headers(),
          signal: controller.signal
        });
      } finally {
        clearTimeout(timeout);
      }
      if (!response.ok) return [];
      const data = await response.json();
      const list = Array.isArray(data) ? data : (data.voices || []);
      if (!Array.isArray(list)) return [];
      return list.map((v) => ({
        id: String(v.voice_id || ''),
        name: String(v.name || '未命名音色'),
        category: String(v.category || '')
      })).filter((v) => v.id);
    } catch {
      return [];
    }
  }

  /**
   * 「我的」音色：ElevenLabs 用 category === 'cloned' 区分克隆音色
   * 输出结构对齐 FishService.getMyVoices
   */
  async getMyVoices() {
    const voices = await this.getVoices();
    return voices
      .filter((v) => v.category === 'cloned')
      .map((v) => ({
        id: v.id,
        name: v.name,
        state: 'ready',
        visibility: 'private'
      }));
  }

  /**
   * 即时音色克隆 POST /v1/voices/add（multipart/form-data）
   * 官方建议 1~3 个干净的单人音频样本即可
   */
  async cloneVoice({ title, samples = [], description = '' }) {
    this._requireKey();
    if (!title || !title.trim()) throw new Error('请填写音色名称');
    if (!Array.isArray(samples) || samples.length === 0) throw new Error('请至少选择一个参考音频文件');

    const fs = require('fs');
    const path = require('path');
    const allowed = ['.wav', '.mp3', '.m4a', '.ogg', '.flac', '.aac'];

    const form = new FormData();
    form.append('name', title.trim());
    if (description) form.append('description', description);

    for (const sample of samples) {
      const ext = path.extname(sample.path || '').toLowerCase();
      if (!allowed.includes(ext)) {
        throw new Error(`不支持的音频格式「${ext || '未知'}」，请用 wav / mp3 / m4a 等常见格式`);
      }
      let buf;
      try {
        buf = fs.readFileSync(sample.path);
      } catch {
        throw new Error(`无法读取音频文件：${sample.name || sample.path}`);
      }
      if (!buf.length) throw new Error(`音频文件为空：${sample.name}`);
      const mime = { '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4' }[ext] || 'audio/octet-stream';
      form.append('files', new Blob([buf], { type: mime }), sample.name || path.basename(sample.path));
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 180000);
    try {
      const response = await fetch(`${API_BASE}/v1/voices/add`, {
        method: 'POST',
        // 不手动设置 Content-Type，fetch 自动补 boundary
        headers: { 'xi-api-key': this.apiKey },
        body: form,
        signal: controller.signal
      });
      if (!response.ok) throw await this._handleError(response);
      const data = await response.json();
      const id = String(data.voice_id || '');
      if (!id) throw new Error('音色创建成功但未返回 ID，请到「我的音色」中刷新查看');
      return { id, state: 'ready', name: title.trim() };
    } catch (err) {
      if (err.name === 'AbortError') throw new Error('克隆超时，请换用更短的音频样本');
      if (err.message && err.message.includes('fetch failed')) {
        throw new Error('无法连接 ElevenLabs 服务，请检查网络连接');
      }
      throw err;
    } finally {
      clearTimeout(timeout);
    }
  }

  /** 删除音色 DELETE /v1/voices/{id} */
  async deleteVoice(voiceId) {
    this._requireKey();
    if (!voiceId) throw new Error('音色 ID 不能为空');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(`${API_BASE}/v1/voices/${encodeURIComponent(voiceId)}`, {
        method: 'DELETE',
        headers: this._headers(),
        signal: controller.signal
      });
      if (!response.ok) throw await this._handleError(response);
      return { success: true };
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * 查询账户额度 GET /v1/user
   * 规范化为 { used, limit, remaining, unit, tier }
   */
  async getAccount() {
    this._requireKey();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(`${API_BASE}/v1/user`, {
        method: 'GET',
        headers: this._headers(),
        signal: controller.signal
      });
      if (!response.ok) throw await this._handleError(response);
      const data = await response.json();
      const sub = data.subscription || {};
      const used = Number(sub.character_count) || 0;
      const limit = Number(sub.character_limit) || 0;
      return {
        used,
        limit,
        remaining: limit > 0 ? Math.max(0, limit - used) : 0,
        unit: 'characters',
        tier: String(sub.tier || ''),
        raw: sub
      };
    } finally {
      clearTimeout(timeout);
    }
  }
}

module.exports = {
  ElevenLabsService,
  DEFAULT_MODEL,
  DEFAULT_VOICE,
  FALLBACK_MODELS,
  ERROR_MESSAGES,
  SPEED_MIN,
  SPEED_MAX,
  API_BASE
};
