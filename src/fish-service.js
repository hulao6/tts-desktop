/**
 * Fish Audio API 服务模块
 * 封装 TTS 合成、模型列表、音色列表等 REST 接口
 * 使用 Node.js 22 内置 fetch，无第三方依赖
 */

const API_BASE = 'https://api.fish.audio';

// 内置模型列表（作为 API 不可用时的兜底，也用于首次启动展示）
// 免费模型 s3-pro-free 在 $0 余额下即可使用，但不支持自定义 prosody.speed
const FALLBACK_MODELS = [
  { id: 's3-pro-free', name: 'S3 Pro Free（免费推荐）', supportsSpeed: false },
  { id: 's3-pro', name: 'S3 Pro（高质量·付费）', supportsSpeed: true },
  { id: 'drama-3', name: 'Drama 3（情感表达·付费）', supportsSpeed: true },
  { id: 's2.1-pro', name: 'S2.1 Pro（旧版·付费）', supportsSpeed: true }
];

// 免费模型（*-free）只能使用默认语速 1.0，发送 prosody.speed 会被 API 拒绝
function supportsSpeed(model) {
  return !/-free$/i.test(String(model || ''));
}

const ERROR_MESSAGES = {
  400: '请求参数有误，请检查文本、音色 ID 或模型设置',
  401: 'API Key 无效或已过期，请到设置中重新配置',
  402: 'API 余额不足，请充值或更换为免费模型（s3-pro-free）',
  403: '没有权限访问该资源',
  404: '请求的模型或音色不存在',
  413: '音频文件过大，请压缩后重试',
  415: '文件格式不支持，请上传 wav / mp3 等常见音频格式',
  422: '音频参数不合法，请检查采样文件',
  429: '请求过于频繁，请稍后再试',
  500: 'Fish Audio 服务暂时不可用，请稍后重试',
  502: '网关错误，请稍后重试',
  503: '服务维护中，请稍后重试'
};

// 音色克隆：允许的音频扩展名（官方：干净、单声道、单说话人效果最佳）
const CLONE_AUDIO_EXTENSIONS = ['.wav', '.mp3', '.m4a', '.ogg', '.flac', '.aac'];
const CLONE_MAX_FILES = 20;
const CLONE_MAX_FILE_SIZE = 50 * 1024 * 1024; // 50MB 单文件上限，防止误选超大文件

class FishService {
  constructor(apiKey) {
    this.apiKey = apiKey || '';
  }

  setApiKey(apiKey) {
    this.apiKey = apiKey || '';
  }

  /** 构造公共请求头 */
  _headers(extra = {}) {
    return {
      'Authorization': `Bearer ${this.apiKey}`,
      'Content-Type': 'application/json',
      ...extra
    };
  }

  _requireKey() {
    if (!this.apiKey) {
      throw new Error('尚未配置 API Key，请先在设置中填写');
    }
  }

  /**
   * 统一错误处理：解析响应文本，区分 JSON 错误与文本错误
   */
  async _handleError(response) {
    let detail = '';
    try {
      const text = await response.text();
      try {
        const json = JSON.parse(text);
        detail = json.detail || json.message || json.error || text;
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
   * TTS 语音合成
   * @param {Object} params
   * @param {string} params.text 待合成文本
   * @param {string} params.model 模型 ID，默认 s3-pro-free
   * @param {string} params.referenceId 音色 ID，为空则使用默认音色
   * @param {number} params.speed 语速 0.5~2.0
   * @param {string} params.format 音频格式 mp3 / wav
   * @returns {Promise<Buffer>} 音频二进制数据
   */
  async synthesize({ text, model = 's3-pro-free', referenceId = '', speed = 1.0, format = 'mp3' }) {
    this._requireKey();
    if (!text || !text.trim()) {
      throw new Error('文本内容不能为空');
    }

    const send = async (includeProsody) => {
      const body = {
        text: text.trim(),
        format,
        // 显式指定 latency（s3-pro-free 不支持 low，用 normal 最稳妥）
        latency: 'normal'
      };
      // 语速：官方 REST 统一用 prosody.speed（0.5~2.0）；免费模型不支持
      if (includeProsody && speed && speed !== 1) {
        body.prosody = { speed };
      }
      if (referenceId) {
        body.reference_id = referenceId;
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 120000); // 2 分钟超时
      try {
        const response = await fetch(`${API_BASE}/v1/tts`, {
          method: 'POST',
          headers: this._headers({ model }),
          body: JSON.stringify(body),
          signal: controller.signal
        });

        if (!response.ok) {
          const err = await this._handleError(response);
          err.prosodySpeedRejected = response.status === 400 && /prosody\.speed/i.test(err.message || '');
          throw err;
        }

        const arrayBuffer = await response.arrayBuffer();
        if (!arrayBuffer || arrayBuffer.byteLength === 0) {
          throw new Error('API 返回的音频数据为空');
        }
        return Buffer.from(arrayBuffer);
      } finally {
        clearTimeout(timeout);
      }
    };

    const wantProsody = Boolean(speed && speed !== 1) && supportsSpeed(model);
    try {
      try {
        return await send(wantProsody);
      } catch (err) {
        // 未知模型若同样拒绝 prosody.speed，自动省略后重试一次
        if (wantProsody && err.prosodySpeedRejected) {
          return await send(false);
        }
        throw err;
      }
    } catch (err) {
      if (err.name === 'AbortError') {
        throw new Error('合成超时，请检查网络或稍后重试');
      }
      if (err.message && (err.message.includes('fetch failed') || err.code === 'ECONNREFUSED')) {
        throw new Error('无法连接 Fish Audio 服务，请检查网络连接');
      }
      throw err;
    }
  }

  /**
   * 获取 TTS 后端模型列表
   * 注意：Fish Audio 没有 GET /v1/models 端点，模型是通过 model 请求头选择的，
   * 因此这里直接返回经过官方文档核实的模型清单。
   */
  async getModels() {
    return FALLBACK_MODELS;
  }

  /**
   * 获取音色列表
   * 官方端点：GET /model?page_size=50&sort_by=score（List Models，返回音色模型）
   * reference_id 即 items[]._id
   */
  async getVoices() {
    try {
      this._requireKey();
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15000);
      let response;
      try {
        response = await fetch(`${API_BASE}/model?page_size=50&page_number=1&sort_by=score`, {
          method: 'GET',
          headers: this._headers(),
          signal: controller.signal
        });
      } finally {
        clearTimeout(timeout);
      }
      if (!response.ok) {
        return [];
      }
      const data = await response.json();
      const list = Array.isArray(data) ? data : (data.items || data.data || []);
      if (!Array.isArray(list)) {
        return [];
      }
      return list.map((item) => ({
        id: String(item._id || item.id || ''),
        name: String(item.title || item.name || '未命名音色')
      })).filter((v) => v.id);
    } catch {
      return [];
    }
  }

  /**
   * 获取「我的」音色列表（克隆生成的音色）
   * 官方端点：GET /model?self=true
   */
  async getMyVoices() {
    try {
      this._requireKey();
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15000);
      let response;
      try {
        response = await fetch(`${API_BASE}/model?self=true&page_size=50&page_number=1`, {
          method: 'GET',
          headers: this._headers(),
          signal: controller.signal
        });
      } finally {
        clearTimeout(timeout);
      }
      if (!response.ok) {
        throw await this._handleError(response);
      }
      const data = await response.json();
      const list = Array.isArray(data) ? data : (data.items || []);
      if (!Array.isArray(list)) return [];
      return list.map((item) => ({
        id: String(item._id || item.id || ''),
        name: String(item.title || '未命名音色'),
        state: String(item.state || ''),
        visibility: String(item.visibility || 'private'),
        createdAt: item.created_at || ''
      })).filter((v) => v.id);
    } catch (err) {
      // 401 等错误需要上抛，让 UI 提示用户；网络类错误也上抛以区分
      throw err;
    }
  }

  /**
   * 克隆音色：上传参考音频创建持久化音色模型
   * 官方端点：POST /model（multipart/form-data）
   * train_mode=fast => 创建后立即可用，无需等待异步训练
   *
   * @param {Object} params
   * @param {string} params.title 音色名称（必填）
   * @param {Array<{path:string, name:string}>} params.samples 参考音频文件，1~20 个
   * @param {string[]} [params.texts] 与 samples 一一对应的逐字稿，不传则服务端自动 ASR
   * @param {string} [params.description] 描述
   * @returns {Promise<{id:string, state:string, name:string}>}
   */
  async cloneVoice({ title, samples, texts = [], description = '' }) {
    this._requireKey();
    if (!title || !title.trim()) {
      throw new Error('请填写音色名称');
    }
    if (!Array.isArray(samples) || samples.length === 0) {
      throw new Error('请至少选择一个参考音频文件');
    }
    if (samples.length > CLONE_MAX_FILES) {
      throw new Error(`最多支持 ${CLONE_MAX_FILES} 个参考音频文件`);
    }

    const fs = require('fs');
    const path = require('path');

    // 本地预校验：文件存在、扩展名合法、大小合理
    for (const sample of samples) {
      const ext = path.extname(sample.path || '').toLowerCase();
      if (!CLONE_AUDIO_EXTENSIONS.includes(ext)) {
        throw new Error(`不支持的音频格式「${ext || '未知'}」，请用 wav / mp3 / m4a / ogg / flac / aac`);
      }
      let stat;
      try {
        stat = fs.statSync(sample.path);
      } catch {
        throw new Error(`无法读取音频文件：${sample.name || sample.path}`);
      }
      if (stat.size === 0) {
        throw new Error(`音频文件为空：${sample.name}`);
      }
      if (stat.size > CLONE_MAX_FILE_SIZE) {
        throw new Error(`音频文件超过 50MB：${sample.name}`);
      }
    }

    // 构造 multipart/form-data（Node 22 原生 FormData + Blob，无需第三方依赖）
    const form = new FormData();
    form.append('type', 'tts');
    form.append('title', title.trim());
    form.append('train_mode', 'fast');   // 即时克隆，创建后即可用
    form.append('visibility', 'private');
    if (description) form.append('description', description);

    for (const sample of samples) {
      const buf = fs.readFileSync(sample.path);
      const ext = path.extname(sample.path).toLowerCase();
      const mime = {
        '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4',
        '.ogg': 'audio/ogg', '.flac': 'audio/flac', '.aac': 'audio/aac'
      }[ext] || 'application/octet-stream';
      // Blob 第三个参数需显式给 contentType，Node 的 FormData 才会带上
      form.append('voices', new Blob([buf], { type: mime }), sample.name || path.basename(sample.path));
    }
    if (Array.isArray(texts)) {
      for (const t of texts) {
        if (typeof t === 'string' && t.trim()) form.append('texts', t.trim());
      }
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 180000); // 上传+处理，3 分钟超时
    try {
      const response = await fetch(`${API_BASE}/model`, {
        method: 'POST',
        // 注意：不能手动设置 Content-Type，fetch 会自动补上带 boundary 的 multipart 头
        headers: { Authorization: `Bearer ${this.apiKey}` },
        body: form,
        signal: controller.signal
      });
      if (!response.ok) {
        throw await this._handleError(response);
      }
      const data = await response.json();
      const id = String(data._id || data.id || '');
      if (!id) {
        throw new Error('音色创建成功但未返回 ID，请到「我的音色」中刷新查看');
      }
      return {
        id,
        state: String(data.state || ''),
        name: String(data.title || title.trim())
      };
    } catch (err) {
      if (err.name === 'AbortError') {
        throw new Error('克隆超时，请检查网络或换用更短的音频样本');
      }
      if (err.message && err.message.includes('fetch failed')) {
        throw new Error('无法连接 Fish Audio 服务，请检查网络连接');
      }
      throw err;
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * 查询单个音色状态（用于确认 fast 克隆是否已就绪）
   * 官方端点：GET /model/{id}
   */
  async getVoice(voiceId) {
    this._requireKey();
    if (!voiceId) throw new Error('音色 ID 不能为空');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(`${API_BASE}/model/${encodeURIComponent(voiceId)}`, {
        method: 'GET',
        headers: this._headers(),
        signal: controller.signal
      });
      if (!response.ok) {
        throw await this._handleError(response);
      }
      const data = await response.json();
      return {
        id: String(data._id || data.id || voiceId),
        name: String(data.title || '未命名音色'),
        state: String(data.state || ''),
        visibility: String(data.visibility || 'private')
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * 等待音色就绪（可选调用；train_mode=fast 通常创建后即可用）
   * @param {string} voiceId
   * @param {Object} opts { timeout=120000, interval=3000, onProgress }
   * @returns {Promise<Object>} 最终的音色状态
   */
  async waitForVoice(voiceId, { timeout = 120000, interval = 3000, onProgress } = {}) {
    const readyStates = ['trained', 'ready', 'created']; // fast 模式下 created 即表示可用
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const voice = await this.getVoice(voiceId);
      if (onProgress) onProgress(voice);
      if (readyStates.includes(voice.state)) return voice;
      if (voice.state === 'failed') {
        throw new Error('音色训练失败，请换用更清晰的音频样本后重试');
      }
      await new Promise((resolve) => setTimeout(resolve, interval));
    }
    throw new Error('等待音色就绪超时，可稍后到「我的音色」中查看状态');
  }

  /**
   * 删除音色模型
   * 官方端点：DELETE /model/{id}
   */
  async deleteVoice(voiceId) {
    this._requireKey();
    if (!voiceId) throw new Error('音色 ID 不能为空');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(`${API_BASE}/model/${encodeURIComponent(voiceId)}`, {
        method: 'DELETE',
        headers: this._headers(),
        signal: controller.signal
      });
      if (!response.ok) {
        throw await this._handleError(response);
      }
      return { success: true };
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * 校验 API Key 并查询账户余额
   * 官方端点：GET /wallet/self/api-credit
   */
  async getAccount() {
    this._requireKey();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(`${API_BASE}/wallet/self/api-credit`, {
        method: 'GET',
        headers: this._headers(),
        signal: controller.signal
      });
      if (!response.ok) {
        throw await this._handleError(response);
      }
      return await response.json();
    } finally {
      clearTimeout(timeout);
    }
  }
}

module.exports = {
  FishService,
  FALLBACK_MODELS,
  ERROR_MESSAGES,
  API_BASE,
  supportsSpeed,
  CLONE_AUDIO_EXTENSIONS,
  CLONE_MAX_FILES,
  CLONE_MAX_FILE_SIZE
};
