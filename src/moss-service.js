/**
 * MOSS API 服务模块
 * 官方文档：https://platform.moss.cn/docs/scenarios/single-voice
 * 接口形态与 FishService / ElevenLabsService 对齐，供平台路由层统一调用。
 *
 * 官方约束（2027-01-02 核对）：
 * - POST /v1/audio/speech 的 voice_id 必填，只接受音色 ID，不接受参考音频
 * - 服务端不支持 speed 字段，语速由上层用本地 WSOLA 保音调变速实现
 * - 没有账户余额/额度查询 API，getAccount 仅做 Key 连通性校验并给出控制台查看指引
 */

const API_BASE = 'https://api.moss.cn';

// 官方公开音色「暖暖」（中文普通话女声）；官方场景示例音色作为兜底
const DEFAULT_MODEL = 'moss-tts-2.0-flash-preview';
const DEFAULT_VOICE = '6c3152b1-1d4f-4e49-ade3-09f447712fec';
const FALLBACK_VOICE = '94aa4989-c7e9-5007-ae42-ab401823e6c9';

const FALLBACK_MODELS = [
  { id: 'moss-tts-2.0-flash-preview', name: 'MOSS TTS 2.0 Flash（推荐·中文友好）' },
  { id: 'moss-tts-2.0-pro-preview', name: 'MOSS TTS 2.0 Pro（高质量·文本规范化）' },
  { id: 'moss-tts-1.5-flash', name: 'MOSS TTS 1.5 Flash（快速·多语种）' },
  { id: 'moss-tts-1.0-pro', name: 'MOSS TTS 1.0 Pro（稳定版）' }
];

const CLONE_EXTENSIONS = ['.wav', '.mp3', '.m4a', '.flac'];
const CLONE_MAX_BYTES = 10 * 1024 * 1024; // 官方限制 10 MB / 30 秒
const VOICE_PAGE_LIMIT = 150;
const VOICE_MAX_PAGES = 5;

const QUOTA_HINT = 'MOSS 官方未提供余额查询 API，请到 platform.moss.cn/app/usage 查看用量与积分余额';

const ERROR_MESSAGES = {
  400: '请求参数有误，请检查文本、音色 ID 或模型设置',
  401: 'API Key 无效或已过期，请在 https://platform.moss.cn/app/api-keys 重新获取',
  402: '积分余额不足，请在 MOSS 控制台充值后重试',
  403: 'API Key 权限不足或请求被安全策略拦截',
  404: '音色或模型不存在，请确认 voice_id 来自 MOSS 公开/私有音色列表',
  409: '资源冲突，请稍后重试',
  429: '请求频率或并发超限，请稍后重试',
  500: 'MOSS 服务暂时不可用，请稍后重试',
  502: '网关错误，请稍后重试',
  503: '服务维护中，请稍后重试',
  504: '上游服务超时，请稍后重试'
};

class MossService {
  constructor(apiKey) {
    this.apiKey = apiKey || '';
  }

  setApiKey(apiKey) {
    this.apiKey = apiKey || '';
  }

  _headers(extra = {}) {
    return {
      'Authorization': `Bearer ${this.apiKey}`,
      ...extra
    };
  }

  _requireKey() {
    if (!this.apiKey) {
      throw new Error('尚未配置 MOSS API Key，请先在设置中填写');
    }
  }

  /** 解析官方 {"error":{"message","type","code"}} 结构并给出可执行提示 */
  async _handleError(response) {
    let detail = '';
    let body = {};
    try {
      const text = await response.text();
      try {
        body = JSON.parse(text);
        detail = (body.error && body.error.message) || body.message || text;
      } catch {
        detail = text;
      }
    } catch {
      detail = '';
    }
    const code = String((body.error && body.error.code) || body.code || '');
    const base = ERROR_MESSAGES[response.status] || `请求失败（HTTP ${response.status}）`;
    let msg = detail && detail !== base ? `${base}：${String(detail).slice(0, 200)}` : base;
    if (code === 'insufficient_credits') {
      msg = 'MOSS 积分余额不足，请在 https://platform.moss.cn/app/usage 查看并充值';
    } else if (code === 'voice_not_found') {
      msg = 'MOSS 音色不存在或不可用，请到「我的音色」刷新后重新选择';
    } else if (code === 'rate_limit_exceeded' || code === 'concurrency_limit_exceeded') {
      msg = `${base}（${code}），请降低请求频率或稍后重试`;
    } else if (code === 'authentication_error') {
      msg = 'MOSS API Key 无效，请在 https://platform.moss.cn/app/api-keys 重新获取';
    }
    const error = new Error(msg);
    error.status = response.status;
    error.code = code;
    error.detail = detail;
    return error;
  }

  /** 统一带超时的 fetch */
  async _fetch(url, options = {}, timeoutMs = 20000) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, {
        ...options,
        headers: { ...this._headers(), ...(options.headers || {}) },
        signal: controller.signal
      });
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw new Error(`MOSS 请求超时（${Math.round(timeoutMs / 1000)} 秒），请稍后重试`);
      }
      throw err;
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * 合成语音：POST /v1/audio/speech
   * 使用 delivery_method=audio 直接取二进制，避免结果 URL 过期或二次下载失败
   */
  async synthesize({ text, model = DEFAULT_MODEL, referenceId = '', speed = 1.0, format = 'mp3' }) {
    this._requireKey();
    const input = String(text || '').trim();
    if (!input) throw new Error('文本内容不能为空');

    const voiceId = String(referenceId || '').trim() || DEFAULT_VOICE;
    const body = {
      model: model || DEFAULT_MODEL,
      input,
      voice_id: voiceId,
      response_format: format === 'wav' ? 'wav' : 'mp3',
      delivery_method: 'audio'
    };
    // 2.0 Pro 建议显式指定语言；中文文本按官方 Enum 传 "Chinese"，不传 zh
    if (!/^moss-tts-1\.0-pro/.test(String(body.model)) && /[\u4e00-\u9fff]/.test(input)) {
      body.language = 'Chinese';
    }
    // 注意：MOSS 官方不支持 speed，语速由 ipc-handlers.js 合成后本地 WSOLA 处理

    const textBytes = Buffer.byteLength(input, 'utf8');
    const timeoutMs = Math.min(240000, 90000 + textBytes * 80);
    const response = await this._fetch(`${API_BASE}/v1/audio/speech`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }, timeoutMs);

    if (!response.ok) throw await this._handleError(response);

    const contentType = String((response.headers && response.headers.get('content-type')) || '');
    if (/application\/json/i.test(contentType)) {
      const data = await response.json();
      const url = data.url || data.audio_url;
      if (!url) throw new Error('MOSS 未返回音频数据或下载链接');
      const dl = await this._fetch(url, {}, 60000);
      if (!dl.ok) throw await this._handleError(dl);
      return Buffer.from(await dl.arrayBuffer());
    }
    return Buffer.from(await response.arrayBuffer());
  }

  /** 查询可用模型：GET /v1/models，过滤出 TTS 模型；失败时返回内置列表 */
  async getModels() {
    this._requireKey();
    let response;
    try {
      response = await this._fetch(`${API_BASE}/v1/models`, { method: 'GET' }, 15000);
    } catch (err) {
      if (/401|403/.test(err.message)) throw err;
      return FALLBACK_MODELS;
    }
    if (!response.ok) {
      const err = await this._handleError(response);
      if (response.status === 401 || response.status === 403) throw err;
      return FALLBACK_MODELS;
    }
    const data = await response.json();
    const list = Array.isArray(data) ? data : (data.data || []);
    const tts = list
      .filter((m) => /^moss-tts-/i.test(String(m.id || '')))
      .map((m) => ({ id: String(m.id), name: this._modelName(String(m.id)) }));
    return tts.length ? tts : FALLBACK_MODELS;
  }

  _modelName(id) {
    const known = FALLBACK_MODELS.find((m) => m.id === id);
    if (known) return known.name;
    return id.replace(/-(\d{4}-\d{2}-\d{2})$/, '（快照）');
  }

  /** 分页拉取公开/私有音色（cursor 分页，limit 最大 150） */
  async _fetchVoicePages(endpoint) {
    this._requireKey();
    const all = [];
    let after = '';
    for (let page = 0; page < VOICE_MAX_PAGES; page++) {
      const qs = new URLSearchParams({ limit: String(VOICE_PAGE_LIMIT) });
      if (after) qs.set('after', after);
      const response = await this._fetch(`${API_BASE}${endpoint}?${qs.toString()}`, { method: 'GET' }, 20000);
      if (!response.ok) {
        const err = await this._handleError(response);
        if (err.code === 'cursor_invalid' && page > 0) break; // 游标失效，保留已取数据
        throw err;
      }
      const data = await response.json();
      const list = Array.isArray(data.data) ? data.data : [];
      all.push(...list);
      if (!data.has_more || !data.next_cursor) break;
      after = data.next_cursor;
    }
    return all;
  }

  _mapVoice(v) {
    const id = String(v.id || v.voice_id || '');
    const name = String(v.name || v.voice_name || id);
    return {
      id,
      name,
      visibility: String(v.visibility || ''),
      review_status: String(v.review_status || ''),
      rawStatus: String(v.status || '')
    };
  }

  /** 公共音色：GET /v1/audio/voices/public */
  async getVoices() {
    const list = await this._fetchVoicePages('/v1/audio/voices/public');
    return list.map((v) => ({ ...this._mapVoice(v), category: 'public' })).filter((v) => v.id);
  }

  /** 我的私有音色：GET /v1/audio/voices/private */
  async getMyVoices() {
    const list = await this._fetchVoicePages('/v1/audio/voices/private');
    return list.map((v) => {
      const item = this._mapVoice(v);
      const ready = ['active', 'ready', 'trained', 'created', 'available', ''].includes(item.rawStatus.toLowerCase());
      return {
        id: item.id,
        name: item.name,
        state: ready ? 'ready' : (item.rawStatus || 'pending'),
        visibility: item.visibility || 'private'
      };
    }).filter((v) => v.id);
  }

  /**
   * 音色注册：POST /v1/audio/voices（multipart/form-data）
   * 官方仅支持单个 audio_sample 文件，≤10 MB、≤30 秒，格式 wav/mp3/m4a/flac
   */
  async cloneVoice({ title, samples }) {
    this._requireKey();
    if (!title || !title.trim()) throw new Error('请填写音色名称');
    if (!Array.isArray(samples) || samples.length === 0) throw new Error('请至少选择一个参考音频文件');
    if (samples.length > 1) {
      throw new Error('MOSS 音色注册一次只支持 1 个参考音频，请只选择 1 个文件');
    }

    const fs = require('fs');
    const path = require('path');
    const sample = samples[0];
    const filePath = String(sample.path || '');
    const ext = path.extname(filePath).toLowerCase();
    if (!CLONE_EXTENSIONS.includes(ext)) {
      throw new Error('MOSS 参考音频仅支持 wav / mp3 / m4a / flac 格式');
    }
    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch {
      throw new Error('参考音频文件不存在或无法读取');
    }
    if (stat.size > CLONE_MAX_BYTES) {
      throw new Error('MOSS 参考音频不能超过 10 MB');
    }
    if (stat.size === 0) throw new Error('参考音频文件为空');

    const bytes = fs.readFileSync(filePath);
    const form = new FormData();
    form.append('name', title.trim());
    form.append('audio_sample', new Blob([bytes]), path.basename(filePath));

    const response = await this._fetch(`${API_BASE}/v1/audio/voices`, {
      method: 'POST',
      body: form
    }, 120000);
    if (!response.ok) throw await this._handleError(response);
    const data = await response.json();
    const id = String(data.id || data.voice_id || '');
    if (!id) throw new Error('MOSS 音色注册未返回 voice_id');
    return { id, name: String(data.name || title.trim()), state: 'ready', visibility: 'private' };
  }

  /** MOSS 官方没有删除音色的 API */
  async deleteVoice() {
    throw new Error('MOSS 官方未提供删除音色接口，请到 MOSS 控制台（create.moss.cn）管理音色');
  }

  /**
   * Key 连通性校验（官方没有余额查询 API）
   * 用 GET /v1/models 验证 Key 有效，再返回明确的不支持说明，避免误报 0 额度
   */
  async getAccount() {
    this._requireKey();
    const response = await this._fetch(`${API_BASE}/v1/models`, { method: 'GET' }, 15000);
    if (!response.ok) throw await this._handleError(response);
    return {
      supported: false,
      quotaUnsupported: true,
      used: 0,
      limit: 0,
      remaining: 0,
      unit: '',
      tier: '积分制',
      hint: QUOTA_HINT
    };
  }
}

module.exports = {
  MossService,
  API_BASE,
  DEFAULT_MODEL,
  DEFAULT_VOICE,
  FALLBACK_MODELS,
  QUOTA_HINT
};
