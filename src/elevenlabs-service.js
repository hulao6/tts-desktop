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
const NO_SPEED_MODELS = ['eleven_v3', 'eleven_v3_conversational', 'eleven_v4', 'eleven_v4_turbo'];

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
    let code = '';
    try {
      const text = await response.text();
      try {
        const json = JSON.parse(text);
        if (json && json.detail && typeof json.detail === 'object') {
          code = String(json.detail.code || json.detail.status || '');
        }
        detail = json && json.detail && json.detail.message
          ? json.detail.message
          : (json && (json.detail || json.message || json.error)) || text;
      } catch {
        detail = text;
      }
    } catch {
      detail = '';
    }

    // ElevenLabs 缺权限时返回 401 + detail.code=missing_permissions，
    // 不能笼统报“API Key 无效”，否则用户会误去重新生成 Key
    const missing = /missing (?:the )?permission (\w+)/i.exec(String(detail));
    if (code === 'missing_permissions' || missing) {
      const perm = missing ? missing[1] : '相应';
      const error = new Error(
        `API Key 缺少 ${perm} 权限，请在 ElevenLabs → API Keys 中开启 Voices (read)、User (read) 与 Text to Speech 权限后重试`
      );
      error.status = response.status;
      error.code = 'missing_permissions';
      error.permission = missing ? missing[1] : '';
      error.detail = detail;
      return error;
    }

    const base = ERROR_MESSAGES[response.status] || `请求失败（HTTP ${response.status}）`;
    const msg = detail && detail !== base ? `${base}：${String(detail).slice(0, 200)}` : base;
    const error = new Error(msg);
    error.status = response.status;
    error.detail = detail;
    return error;
  }

  /** 统一带超时的 GET 请求 */
  async _fetchWithTimeout(url, timeoutMs = 15000) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, {
        method: 'GET',
        headers: this._headers(),
        signal: controller.signal
      });
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * 拉取当前 Key 可见的全部音色原始列表
   * 优先 /v2/voices 分页（v1 已弃用且工作区音色 >500 会失效），失败时降级 /v1/voices
   */
  async _fetchVoicesRaw() {
    this._requireKey();
    let v2Error = null;
    let gotV2 = false;
    const all = [];
    try {
      let nextToken = '';
      for (let page = 0; page < 30; page++) {
        const qs = new URLSearchParams({ page_size: '100', include_total_count: 'false' });
        if (nextToken) qs.set('next_page_token', nextToken);
        const response = await this._fetchWithTimeout(`${API_BASE}/v2/voices?${qs.toString()}`, 20000);
        if (!response.ok) {
          v2Error = await this._handleError(response);
          break;
        }
        const data = await response.json();
        if (!Array.isArray(data.voices)) break;
        gotV2 = true;
        all.push(...data.voices);
        if (!data.has_more || !data.next_page_token) break;
        nextToken = data.next_page_token;
      }
    } catch (err) {
      v2Error = err;
    }
    if (gotV2) return all;

    const response = await this._fetchWithTimeout(`${API_BASE}/v1/voices`, 15000);
    if (!response.ok) {
      throw await this._handleError(response);
    }
    const data = await response.json();
    const list = Array.isArray(data) ? data : (data.voices || []);
    if (!Array.isArray(list)) throw new Error('音色列表响应格式异常');
    return list;
  }

  /** fine_tuning.state 在 v1 是对象、v2 可能是字符串，统一取值 */
  _fineTuningState(voice) {
    const ft = voice.fine_tuning;
    if (!ft) return '';
    const state = ft.state;
    if (typeof state === 'string') return state;
    if (state && typeof state === 'object') {
      const values = Object.values(state).map(String);
      return values.includes('fine_tuned') ? 'fine_tuned' : (values[0] || '');
    }
    return '';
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

  /** 获取全部可用音色（含网页端创建的克隆），优先 /v2/voices 分页，失败降级 /v1/voices */
  async getVoices() {
    try {
      const list = await this._fetchVoicesRaw();
      return list.map((v) => ({
        id: String(v.voice_id || ''),
        name: String(v.name || '未命名音色'),
        category: String(v.category || ''),
        isOwner: v.is_owner === true ? true : (v.is_owner === false ? false : null),
        voiceType: String(v.voice_type || ''),
        fineTuningState: this._fineTuningState(v)
      })).filter((v) => v.id);
    } catch (err) {
      this.lastVoicesError = err;
      return [];
    }
  }

  /**
   * 「我的」音色：IVC 为 category=cloned，PVC 为 category=professional
   * 排除声音库/默认音色（voice_type 为 community/default，或 is_owner=false）
   * 输出结构对齐 FishService.getMyVoices
   */
  async getMyVoices() {
    let list;
    try {
      list = await this._fetchVoicesRaw();
      this.lastVoicesError = null;
    } catch (err) {
      this.lastVoicesError = err;
      const hint = err.code === 'missing_permissions'
        ? ''
        : (err.status === 403
          ? '（请在 ElevenLabs → API Keys 中给该 Key 开启 Voices (read) 权限，并确认与网页登录同一工作区）'
          : '');
      throw new Error('获取音色列表失败：' + err.message + hint);
    }

    const result = new Map();
    for (const v of list) {
      const id = String(v.voice_id || '');
      if (!id || result.has(id)) continue;
      const category = String(v.category || '');
      const voiceType = String(v.voice_type || '');
      const isMine = !['community', 'default'].includes(voiceType)
        && v.is_owner !== false
        && (category === 'cloned' || category === 'professional' || v.is_owner === true);
      if (!isMine) continue;

      let state = 'ready';
      if (category === 'professional') {
        const ft = this._fineTuningState(v);
        if (ft === 'failed') state = 'failed';
        else if (ft === 'queued' || ft === 'delayed') state = 'queued';
        else if (['draft', 'not_verified', 'not_started', 'fine_tuning'].includes(ft)) state = 'training';
      }
      result.set(id, {
        id,
        name: String(v.name || '未命名音色'),
        state,
        visibility: 'private',
        category
      });
    }
    return Array.from(result.values());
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
  NO_SPEED_MODELS,
  API_BASE
};
