/* ===================================================================
   Fish TTS 桌面客户端 — 渲染进程逻辑
   依赖主进程通过 preload 暴露的 window.electronAPI（均返回 Promise）
   =================================================================== */
(function () {
  'use strict';

  // ---------- 基础工具 ----------
  const $ = function (id) { return document.getElementById(id); };
  const api = window.electronAPI;
  const CACHE_KEY = 'fish-tts-ui-state'; // 仅缓存非敏感 UI 状态，绝不缓存 API Key

  const dom = {
    settingsBtn: $('settingsBtn'),
    textInput: $('textInput'),
    charCount: $('charCount'),
    clearTextBtn: $('clearTextBtn'),
    modelSelect: $('modelSelect'),
    voiceSelect: $('voiceSelect'),
    speedRange: $('speedRange'),
    speedValue: $('speedValue'),
    speedHint: $('speedHint'),
    formatSelect: $('formatSelect'),
    generateBtn: $('generateBtn'),
    statusText: $('statusText'),
    resultArea: $('resultArea'),
    emptyResult: $('emptyResult'),
    audioPlayer: $('audioPlayer'),
    resultPath: $('resultPath'),
    resultFormat: $('resultFormat'),
    playBtn: $('playBtn'),
    saveAsBtn: $('saveAsBtn'),
    openFolderBtn: $('openFolderBtn'),
    historyList: $('historyList'),
    historyEmpty: $('historyEmpty'),
    clearHistoryBtn: $('clearHistoryBtn'),
    settingsOverlay: $('settingsOverlay'),
    closeSettingsBtn: $('closeSettingsBtn'),
    cancelSettingsBtn: $('cancelSettingsBtn'),
    saveSettingsBtn: $('saveSettingsBtn'),
    apiKeyInput: $('apiKeyInput'),
    toggleApiKeyBtn: $('toggleApiKeyBtn'),
    autoPlayCheck: $('autoPlayCheck'),
    eyeOpen: document.querySelector('#toggleApiKeyBtn .eye-open'),
    eyeClosed: document.querySelector('#toggleApiKeyBtn .eye-closed'),
    saveDirInput: $('saveDirInput'),
    chooseSaveDirBtn: $('chooseSaveDirBtn'),
    openSaveDirBtn: $('openSaveDirBtn'),
    // 音色克隆
    openCloneBtn: $('openCloneBtn'),
    cloneOverlay: $('cloneOverlay'),
    cloneTip: $('cloneTip'),
    closeCloneBtn: $('closeCloneBtn'),
    cancelCloneBtn: $('cancelCloneBtn'),
    chooseAudioBtn: $('chooseAudioBtn'),
    selectedAudioList: $('selectedAudioList'),
    cloneNameInput: $('cloneNameInput'),
    cloneDescInput: $('cloneDescInput'),
    cloneTextsInput: $('cloneTextsInput'),
    cloneStatus: $('cloneStatus'),
    startCloneBtn: $('startCloneBtn'),
    refreshMyVoicesBtn: $('refreshMyVoicesBtn'),
    myVoiceList: $('myVoiceList'),
    // 多平台 / 多 Key / 额度
    platformTabs: $('platformTabs'),
    quotaText: $('quotaText'),
    quotaPct: $('quotaPct'),
    quotaFill: $('quotaFill'),
    quotaHint: $('quotaHint'),
    refreshQuotaBtn: $('refreshQuotaBtn'),
    apiKeyList: $('apiKeyList'),
    keyListLabel: $('keyListLabel'),
    keyHint: $('keyHint'),
    refreshKeysBtn: $('refreshKeysBtn'),
    newKeyAlias: $('newKeyAlias'),
    addKeyBtn: $('addKeyBtn'),
    toastContainer: $('toastContainer')
  };

  // 应用状态
  let config = {};          // 最新配置（来自主进程）
  let models = [];          // 模型列表
  let publicVoices = [];    // 公共音色列表
  let historyItems = [];    // 历史记录
  let currentFilePath = ''; // 最近一次合成文件路径
  let isGenerating = false; // 防止重复点击生成
  let audioErrorShown = false;
  let selectedAudioFiles = []; // 克隆时选中的参考音频 [{ path, name, size }]
  let isCloning = false;       // 防止重复点击克隆
  let myVoices = [];           // 我的音色（克隆生成的）
  let myVoicesError = '';      // 获取我的音色失败原因

  /** 读取本地 UI 缓存 */
  function readUiCache() {
    try {
      return JSON.parse(localStorage.getItem(CACHE_KEY) || '{}') || {};
    } catch (e) {
      return {};
    }
  }

  /** 写入本地 UI 缓存（合并更新） */
  function writeUiCache(patch) {
    try {
      const next = Object.assign(readUiCache(), patch || {});
      localStorage.setItem(CACHE_KEY, JSON.stringify(next));
    } catch (e) {
      /* localStorage 不可用时静默忽略 */
    }
  }

  /** 安全调用：失败时返回默认值 */
  async function safeCall(fn, fallback) {
    try {
      const value = await fn();
      return value === undefined || value === null ? fallback : value;
    } catch (e) {
      console.error('[Fish TTS] 调用失败:', e);
      return fallback;
    }
  }

  /** HTML 转义，防止历史文本注入 */
  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /**
   * 将本地路径转换为 file:// URL
   * Windows: D:\a\b.mp3 -> file:///D:/a/b.mp3
   * UNC:     \\server\share\x.mp3 -> file://server/share/x.mp3
   * Unix:    /home/u/x.mp3 -> file:///home/u/x.mp3
   * 每段单独编码，保留盘符冒号与路径分隔符。
   */
  function toFileUrl(filePath) {
    if (!filePath) return '';
    let p = String(filePath).trim();
    if (/^file:\/\//i.test(p)) return p; // 已经是 URL
    p = p.replace(/\\/g, '/');
    const encoded = p.split('/').map(function (seg, index) {
      // 首段可能为 Windows 盘符 "D:"，不要编码冒号
      if (index === 0 && /^[A-Za-z]:$/.test(seg)) return seg;
      return encodeURIComponent(seg);
    }).join('/');
    if (/^[A-Za-z]:\//.test(encoded)) return 'file:///' + encoded;
    if (encoded.indexOf('//') === 0) return 'file:' + encoded;
    if (encoded.charAt(0) === '/') return 'file://' + encoded;
    return 'file:///' + encoded;
  }

  // ---------- 提示 ----------
  /** 右下角 Toast 提示 */
  function showToast(message, type) {
    type = type || 'info';
    const toast = document.createElement('div');
    toast.className = 'toast ' + type;
    toast.textContent = message;
    dom.toastContainer.appendChild(toast);
    window.setTimeout(function () {
      toast.classList.add('fade-out');
      window.setTimeout(function () {
        if (toast.parentNode) toast.parentNode.removeChild(toast);
      }, 260);
    }, 3200);
  }

  /** 生成按钮下方的状态栏 */
  function setStatus(message, type) {
    dom.statusText.textContent = message || '';
    dom.statusText.className = 'status-text' + (type ? ' ' + type : '');
  }

  function setLoading(loading) {
    isGenerating = !!loading;
    dom.generateBtn.disabled = !!loading;
    dom.generateBtn.classList.toggle('loading', !!loading);
    dom.generateBtn.querySelector('.btn-text').textContent = loading ? '生成中…' : '生成语音';
  }

  // ---------- 多平台 / 多 Key / 额度 ----------
  const PLATFORM_NAMES = { fish: 'Fish Audio', elevenlabs: 'ElevenLabs', moss: 'MOSS' };
  const KEY_HINTS = {
    fish: '前往 <strong>fish.audio</strong> 获取 API Key（sk-fish- 开头）。可添加多个 Key，额度不足时手动切换。',
    elevenlabs: '前往 <strong>elevenlabs.io</strong> → API Keys 获取。可添加多个 Key，额度不足时手动切换。',
    moss: '前往 <strong>platform.moss.cn</strong> → API Key 管理平台获取。MOSS 不提供余额查询 API，用量与积分请在控制台查看。'
  };
  let platformInfo = { platforms: [], current: 'fish' };

  function currentPlatform() {
    return PLATFORM_NAMES[config.platform] ? config.platform : 'fish';
  }

  /** 渲染平台 tab 选中态 */
  function renderPlatformTabs() {
    const p = currentPlatform();
    Array.prototype.forEach.call(dom.platformTabs.querySelectorAll('.platform-tab'), function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-platform') === p);
    });
    dom.keyListLabel.textContent = PLATFORM_NAMES[p] + ' API Key 管理';
    dom.keyHint.innerHTML = KEY_HINTS[p] || KEY_HINTS.fish;
  }

  /** 格式化额度数字 */
  function fmtQuota(n) {
    const v = Number(n) || 0;
    if (v >= 1000000) return (v / 1000000).toFixed(1) + 'M';
    if (v >= 1000) return (v / 1000).toFixed(1) + 'K';
    return String(v);
  }

  /** 渲染额度总览 */
  function renderQuota(quota) {
    if (!quota) {
      dom.quotaText.textContent = '点击刷新查看额度';
      dom.quotaPct.textContent = '';
      dom.quotaFill.style.width = '0%';
      dom.quotaHint.textContent = '';
      return;
    }
    if (quota.error) {
      const notSet = quota.error === '尚未配置 API Key';
      dom.quotaText.textContent = notSet ? '尚未配置 API Key' : '额度查询失败';
      dom.quotaText.title = notSet ? '' : quota.error;
      dom.quotaPct.textContent = '';
      dom.quotaFill.style.width = '0%';
      dom.quotaHint.textContent = notSet
        ? '在下方添加 API Key 并设为当前后即可查看额度'
        : quota.error;
      return;
    }
    if (quota.quotaUnsupported) {
      dom.quotaText.textContent = '积分制（控制台查看）';
      dom.quotaPct.textContent = '';
      dom.quotaFill.style.width = '0%';
      dom.quotaFill.className = 'quota-fill';
      dom.quotaHint.textContent = quota.hint || '该平台未提供余额查询 API';
      dom.quotaHint.title = dom.quotaHint.textContent;
      return;
    }
    const used = Number(quota.used) || 0;
    const limit = Number(quota.limit) || 0;
    const remaining = Number(quota.remaining) || 0;
    const pct = limit > 0 ? Math.min(100, Math.round(used / limit * 100)) : 0;
    dom.quotaText.textContent = quota.unit === 'characters'
      ? '已用 ' + fmtQuota(used) + ' / ' + fmtQuota(limit) + ' 字符 · 剩余 ' + fmtQuota(remaining)
      : '已用 ' + fmtQuota(used) + ' · 剩余 ' + fmtQuota(remaining);
    dom.quotaPct.textContent = limit > 0 ? pct + '%' : '';
    dom.quotaFill.style.width = pct + '%';
    dom.quotaFill.className = 'quota-fill' + (pct >= 95 ? ' empty' : (pct >= 80 ? ' low' : ''));
    dom.quotaHint.textContent = quota.alias ? '当前 Key：' + quota.alias : '';
  }

  /** 渲染 Key 列表 */
  function renderKeyList(quotas) {
    const p = currentPlatform();
    const acc = (config.accounts && config.accounts[p]) || { keys: [], activeKeyId: '' };
    const keys = Array.isArray(acc.keys) ? acc.keys : [];
    const quotaMap = {};
    (quotas || []).forEach(function (q) { quotaMap[q.id] = q; });

    dom.apiKeyList.innerHTML = '';
    if (!keys.length) {
      const li = document.createElement('li');
      li.className = 'key-empty';
      li.textContent = '还没有 API Key，请在下方添加';
      dom.apiKeyList.appendChild(li);
      return;
    }

    keys.forEach(function (k) {
      const isActive = k.id === acc.activeKeyId;
      const li = document.createElement('li');
      if (isActive && k.enabled) li.className = 'active';

      const main = document.createElement('div');
      main.className = 'key-main';
      const alias = document.createElement('span');
      alias.className = 'key-alias';
      alias.textContent = k.alias || '未命名 Key';
      if (isActive && k.enabled) {
        const badge = document.createElement('span');
        badge.className = 'badge-active';
        badge.textContent = '当前';
        alias.appendChild(badge);
      }
      const mask = document.createElement('span');
      mask.className = 'key-mask';
      const tail = String(k.key || '').slice(-6);
      mask.textContent = k.hasKey === false ? '（未设置）' : (tail ? '····' + tail : '······');
      main.appendChild(alias);
      main.appendChild(mask);

      const quotaEl = document.createElement('span');
      quotaEl.className = 'key-quota';
      const q = quotaMap[k.id];
      if (q && q.quotaUnsupported) {
        quotaEl.textContent = '控制台查看';
        quotaEl.title = q.hint || '该平台未提供余额查询 API';
      } else if (q && q.error) {
        const notSet = q.error === '尚未配置 API Key';
        const missingPerm = /缺少\s+([\w:]+)\s+权限/.exec(q.error);
        let short = '额度查询失败';
        if (missingPerm) short = '缺少 ' + missingPerm[1] + ' 权限';
        else if (/不是有效的 Fish Audio API Key|管理 Key/.test(q.error)) short = '非 Fish API Key';
        else if (/无效的 API Key|401/.test(q.error)) short = 'Key 无效';
        quotaEl.textContent = notSet ? '未设置' : short;
        if (!notSet) {
          quotaEl.classList.add('error');
          quotaEl.title = q.error;
        }
      } else if (q && q.limit > 0) {
        quotaEl.textContent = '剩余 ' + fmtQuota(q.remaining) + '/' + fmtQuota(q.limit);
      } else if (q) {
        quotaEl.textContent = '已用 ' + fmtQuota(q.used);
      } else {
        quotaEl.textContent = '额度未查询';
      }

      const actions = document.createElement('div');
      actions.className = 'key-actions';
      const activeBtn = document.createElement('button');
      activeBtn.type = 'button';
      activeBtn.className = 'key-btn' + (isActive && k.enabled ? ' is-active' : '');
      activeBtn.textContent = isActive && k.enabled ? '使用中' : '设为当前';
      activeBtn.disabled = (isActive && k.enabled) || k.enabled === false;
      activeBtn.addEventListener('click', function () { setActiveKey(k.id); });

      const toggleLbl = document.createElement('label');
      toggleLbl.className = 'key-toggle';
      const toggle = document.createElement('input');
      toggle.type = 'checkbox';
      toggle.checked = k.enabled !== false;
      toggle.title = '启用 / 停用';
      toggle.addEventListener('change', function () { toggleKey(k.id, toggle.checked); });
      toggleLbl.appendChild(toggle);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'key-btn danger';
      delBtn.textContent = '删除';
      delBtn.addEventListener('click', function () { removeKey(k.id, k.alias); });

      actions.appendChild(activeBtn);
      actions.appendChild(toggleLbl);
      actions.appendChild(delBtn);
      li.appendChild(main);
      li.appendChild(quotaEl);
      li.appendChild(actions);
      dom.apiKeyList.appendChild(li);
    });
  }

  /** 刷新 Key 列表（含各自额度） */
  async function refreshKeyList() {
    if (!api.getAllQuotas) {
      renderKeyList([]);
      return;
    }
    const quotas = await safeCall(function () { return api.getAllQuotas(currentPlatform()); }, []);
    renderKeyList(quotas);
  }

  /** 刷新当前 Key 额度 */
  async function refreshQuota() {
    if (!api.getQuota) return;
    const quota = await safeCall(function () { return api.getQuota(); }, null);
    renderQuota(quota);
  }

  /** 切换平台：调用主进程切换，然后重新加载模型/音色/额度/Key */
  async function switchPlatform(platform) {
    if (!api.switchPlatform || platform === currentPlatform()) return;
    const result = await safeCall(function () { return api.switchPlatform(platform); }, null);
    if (!result || !result.success) {
      showToast('切换平台失败', 'error');
      return;
    }
    config = result.config || config;
    renderPlatformTabs();
    await Promise.all([loadModels(), loadVoices(), loadMyVoices(), refreshQuota(), refreshKeyList()]);
    showToast('已切换到 ' + PLATFORM_NAMES[platform], 'success');
  }

  /** 添加 Key */
  async function addKey() {
    const key = dom.apiKeyInput.value.trim();
    const alias = dom.newKeyAlias.value.trim();
    if (!key) {
      showToast('请粘贴 API Key', 'warning');
      return;
    }
    const result = await safeCall(function () {
      return api.addApiKey({ platform: currentPlatform(), alias: alias, key: key });
    }, null);
    if (!result || !result.success) {
      showToast('添加失败：' + ((result && result.error) || '未知错误'), 'error');
      return;
    }
    dom.apiKeyInput.value = '';
    dom.newKeyAlias.value = '';
    config = await safeCall(function () { return api.getConfig(); }, config);
    renderPlatformTabs();
    // 新 Key 可能自动激活，需同步刷新模型/音色与我的音色，否则仍显示旧 Key 的列表
    await Promise.all([loadModels(), loadVoices(), loadMyVoices(), refreshQuota(), refreshKeyList()]);
    showToast('API Key 已添加', 'success');
  }

  /** 设为当前 Key */
  async function setActiveKey(id) {
    const result = await safeCall(function () {
      return api.setActiveKey({ platform: currentPlatform(), id: id });
    }, null);
    if (!result || !result.success) {
      showToast('切换失败：' + ((result && result.error) || '未知错误'), 'error');
      return;
    }
    config = await safeCall(function () { return api.getConfig(); }, config);
    await Promise.all([loadModels(), loadVoices(), loadMyVoices(), refreshQuota(), refreshKeyList()]);
    showToast('已切换当前 Key', 'success');
  }

  /** 启用/停用 Key */
  async function toggleKey(id, enabled) {
    const result = await safeCall(function () {
      return api.updateApiKey({ platform: currentPlatform(), id: id, enabled: enabled });
    }, null);
    if (!result || !result.success) {
      showToast('更新失败：' + ((result && result.error) || '未知错误'), 'error');
      return;
    }
    config = await safeCall(function () { return api.getConfig(); }, config);
    await Promise.all([refreshQuota(), refreshKeyList()]);
  }

  /** 删除 Key */
  async function removeKey(id, alias) {
    if (!window.confirm('确定删除 API Key「' + (alias || id) + '」吗？')) return;
    const result = await safeCall(function () {
      return api.removeApiKey({ platform: currentPlatform(), id: id });
    }, null);
    if (!result || !result.success) {
      showToast('删除失败：' + ((result && result.error) || '未知错误'), 'error');
      return;
    }
    config = await safeCall(function () { return api.getConfig(); }, config);
    await Promise.all([loadModels(), loadVoices(), loadMyVoices(), refreshQuota(), refreshKeyList()]);
    showToast('API Key 已删除', 'success');
  }

  // ---------- 表单 ----------
  function updateCharCount() {
    dom.charCount.textContent = dom.textInput.value.length + ' 字';
  }

  function updateSpeedLabel() {
    dom.speedValue.textContent = Number(dom.speedRange.value).toFixed(1) + '×';
    if (!dom.speedHint) return;
    // 与 src/elevenlabs-service.js 的 NO_SPEED_MODELS、src/moss-service.js 保持一致
    const p = currentPlatform();
    const elNoServerSpeed = p === 'elevenlabs'
      && ['eleven_v3', 'eleven_v3_conversational', 'eleven_v4', 'eleven_v4_turbo']
        .includes(String(dom.modelSelect.value || ''));
    const mossNoServerSpeed = p === 'moss';
    const localTempo = elNoServerSpeed || mossNoServerSpeed;
    dom.speedHint.hidden = !localTempo;
    dom.speedHint.textContent = mossNoServerSpeed
      ? 'MOSS 不支持服务端语速，将用本地保音调变速（音高不变）'
      : (elNoServerSpeed ? '该模型不支持服务端语速，将用本地保音调变速（音高不变）' : '');
  }

  /** 把配置写入界面（下拉框选项可能尚未加载，先记录目标值） */
  function applyConfigToForm(cfg) {
    config = cfg || {};
    const cache = readUiCache();
    // apiKeyInput 现在是「添加 Key」输入框，不再预填当前 Key（避免误改）
    dom.saveDirInput.value = config.saveDir || '';
    dom.autoPlayCheck.checked = config.autoPlay === true;

    // 语速优先取本地缓存（用户最近的调整），其次配置文件，最后默认 1.0
    // 注意：config.speed 有默认值 1.0，直接判断会恒定为真，导致缓存值被忽略
    const cachedSpeed = Number(cache.speed);
    const configSpeed = Number(config.speed);
    let speed = 1;
    if (isFinite(cachedSpeed) && cache.speed !== undefined && cache.speed !== null) {
      speed = cachedSpeed;
    } else if (isFinite(configSpeed) && config.speed !== undefined && config.speed !== null) {
      speed = configSpeed;
    }
    dom.speedRange.value = String(Math.min(2, Math.max(0.5, speed)));

    const format = config.format || cache.format || 'mp3';
    dom.formatSelect.value = format === 'wav' ? 'wav' : 'mp3';

    // 等待模型/音色选项加载完成后再选中
    const modelId = config.model || cache.model || '';
    const voiceId = config.referenceId || cache.referenceId || '';
    applySelectValue(dom.modelSelect, modelId);
    applySelectValue(dom.voiceSelect, voiceId);
    updateSpeedLabel();
  }

  /** 选中下拉框；若目标值不在选项里则补一个选项，避免配置丢失
   *  @param {string} [label] 补选项时使用的显示文本，避免把音色 ID 直接显示给用户 */
  function applySelectValue(select, value, label) {
    if (!value) return;
    let found = false;
    for (let i = 0; i < select.options.length; i++) {
      if (select.options[i].value === value) { found = true; break; }
    }
    if (!found) {
      const option = document.createElement('option');
      option.value = value;
      // 优先用传入的名称，其次从已加载的音色/模型数据里查，最后才回退到 ID
      option.textContent = label || findVoiceName(value) || findModelName(value) || value;
      select.appendChild(option);
    }
    select.value = value;
  }

  /** 根据 ID 查音色名称（含克隆音色） */
  function findVoiceName(id) {
    const all = (publicVoices || []).concat(myVoices || []);
    const hit = all.find(function (v) { return v.id === id; });
    return hit ? hit.name : '';
  }

  /** 根据 ID 查模型名称 */
  function findModelName(id) {
    const hit = (models || []).find(function (m) { return m.id === id; });
    return hit ? hit.name : '';
  }

  function collectConfigFromForm() {
    const p = currentPlatform();
    const next = Object.assign({}, config, {
      saveDir: dom.saveDirInput.value.trim(),
      model: dom.modelSelect.value,
      referenceId: dom.voiceSelect.value,
      speed: Number(dom.speedRange.value),
      format: dom.formatSelect.value,
      autoPlay: dom.autoPlayCheck.checked
    });
    // 不再从 apiKeyInput 读取（它现在是"添加 Key"输入框）；保留顶层 apiKey 镜像
    next.apiKey = config.apiKey || '';
    if (config.accounts && config.accounts[p]) {
      config.accounts[p].model = dom.modelSelect.value;
      config.accounts[p].voiceId = dom.voiceSelect.value;
      next.accounts = config.accounts;
    }
    return next;
  }

  // ---------- 数据加载 ----------
  async function loadModels() {
    const list = await safeCall(function () { return api.getModels(); }, []);
    models = Array.isArray(list) ? list : [];
    dom.modelSelect.innerHTML = '';
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = models.length ? '请选择模型' : '暂无可用模型';
    dom.modelSelect.appendChild(placeholder);
    models.forEach(function (m) {
      const option = document.createElement('option');
      option.value = m.id;
      option.textContent = m.name || m.id;
      dom.modelSelect.appendChild(option);
    });
    // 恢复配置中的模型选择（若存在）
    const wanted = config.model || readUiCache().model || '';
    if (wanted) applySelectValue(dom.modelSelect, wanted);
    updateSpeedLabel();
  }

  async function loadVoices() {
    // 并行加载公共音色与「我的」克隆音色，克隆音色在下拉框里显示名称而非 ID
    const [publicList, myResult] = await Promise.all([
      safeCall(function () { return api.getVoices(); }, []),
      api.getMyVoices
        ? safeCall(function () { return api.getMyVoices(); }, { success: false, voices: [] })
        : Promise.resolve({ success: false, voices: [] })
    ]);

    publicVoices = Array.isArray(publicList) ? publicList : [];
    if (myResult && myResult.success && Array.isArray(myResult.voices)) {
      myVoices = myResult.voices;
    }

    dom.voiceSelect.innerHTML = '';
    const empty = document.createElement('option');
    empty.value = '';
    empty.textContent = '默认音色';
    dom.voiceSelect.appendChild(empty);

    // ElevenLabs 的音色列表本身包含我的克隆音色，按 ID 去重并统一标注
    const readyStates = ['trained', 'ready', 'created'];
    const myById = new Map();
    myVoices.forEach(function (v) { if (v.id) myById.set(v.id, v); });
    const added = new Set();

    // 公共音色（若同时是我的克隆音色，显示「我的音色 ·」前缀；未就绪的不加入）
    publicVoices.forEach(function (v) {
      if (!v.id || added.has(v.id)) return;
      const mine = myById.get(v.id);
      if (mine && mine.state && !readyStates.includes(mine.state)) return;
      added.add(v.id);
      const option = document.createElement('option');
      option.value = v.id;
      option.textContent = mine ? '我的音色 · ' + (mine.name || v.name || v.id) : (v.name || v.id);
      dom.voiceSelect.appendChild(option);
    });

    // 我的克隆音色：若公共列表未返回则补上，已就绪的才可选
    myVoices.forEach(function (v) {
      if (!v.id || added.has(v.id)) return;
      if (v.state && !readyStates.includes(v.state)) return;
      added.add(v.id);
      const option = document.createElement('option');
      option.value = v.id;
      option.textContent = '我的音色 · ' + (v.name || v.id);
      dom.voiceSelect.appendChild(option);
    });

    const wanted = config.referenceId || readUiCache().referenceId || '';
    if (wanted) applySelectValue(dom.voiceSelect, wanted, findVoiceName(wanted));
  }

  async function loadHistory() {
    const list = await safeCall(function () { return api.getHistory(); }, []);
    historyItems = Array.isArray(list) ? list : [];
    renderHistory();
  }

  function renderHistory() {
    dom.historyList.innerHTML = '';
    dom.historyEmpty.hidden = historyItems.length > 0;
    historyItems.forEach(function (item, index) {
      const li = document.createElement('li');
      li.className = 'history-item';
      li.setAttribute('data-index', String(index));
      li.title = '点击重新播放';

      const modelName = (models.find(function (m) { return m.id === item.model; }) || {}).name || item.model || '未知模型';
      const rawText = String(item.text || '');
      const preview = rawText.length > 40 ? rawText.slice(0, 40) + '…' : rawText;

      li.innerHTML =
        '<span class="history-play"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg></span>' +
        '<span class="history-info">' +
          '<span class="history-text">' + escapeHtml(preview || '（空文本）') + '</span>' +
          '<span class="history-meta"><span>' + escapeHtml(item.time || '未知时间') + '</span><span>' + escapeHtml(modelName) + '</span></span>' +
        '</span>';
      dom.historyList.appendChild(li);
    });
  }

  // ---------- 核心操作 ----------
  async function generateSpeech() {
    if (isGenerating) return;

    const text = dom.textInput.value.trim();
    if (!text) {
      showToast('请先输入要转换的文本', 'warning');
      dom.textInput.focus();
      return;
    }
    const current = collectConfigFromForm();
    if (!current.apiKey) {
      showToast('尚未配置 API Key，请先完成设置', 'warning');
      openSettings();
      return;
    }

    const payload = {
      text: text,
      model: dom.modelSelect.value,
      referenceId: dom.voiceSelect.value,
      speed: Number(dom.speedRange.value),
      format: dom.formatSelect.value
    };

    setLoading(true);
    setStatus('正在合成语音，请稍候…');
    try {
      const result = await api.synthesize(payload);
      if (!result || !result.success) {
        const message = (result && result.error) || '合成失败，请稍后重试';
        setStatus(message, 'error');
        showToast(message, 'error');
        return;
      }

      currentFilePath = result.filePath || '';
      showResult(currentFilePath, payload.format);
      setStatus('合成成功', 'success');
      showToast('语音已生成', 'success');

      // 自动播放：等音频元数据就绪后再播放，避免 src 刚设置时 play() 失败
      if (dom.autoPlayCheck.checked && currentFilePath) {
        autoPlayResult(currentFilePath);
      }
      writeUiCache({
        model: payload.model,
        referenceId: payload.referenceId,
        speed: payload.speed,
        format: payload.format
      });
      refreshHistory();
    } catch (e) {
      const detail = e && e.message ? e.message : '未知错误';
      setStatus('网络异常或合成失败：' + detail, 'error');
      showToast('网络异常或合成失败：' + detail, 'error');
    } finally {
      setLoading(false);
    }
  }

  /** 合成成功后刷新结果区 */
  function showResult(filePath, format) {
    dom.resultArea.hidden = false;
    dom.emptyResult.hidden = true;
    dom.audioPlayer.src = toFileUrl(filePath);
    dom.resultPath.textContent = filePath || '';
    dom.resultPath.title = filePath || '';
    dom.resultFormat.textContent = String(format || 'mp3').toUpperCase();
    audioErrorShown = false;
  }

  /**
   * 从文件路径推断音频格式（用于历史音频回填结果区显示）
   */
  function formatFromPath(filePath) {
    const ext = String(filePath || '').toLowerCase().split('.').pop();
    return ext === 'wav' ? 'wav' : 'mp3';
  }

  /**
   * 内嵌播放器通用播放：等待音频就绪后播放，成功返回 true，失败返回 false。
   * 所有播放场景（手动、自动、历史）共用，保证体验一致——不弹系统播放器。
   * @param {number} timeoutMs 等待音频就绪的超时
   */
  function playEmbedded(timeoutMs) {
    return new Promise(function (resolve) {
      const audio = dom.audioPlayer;
      let settled = false;

      function done(ok) {
        if (settled) return;
        settled = true;
        resolve(ok);
      }

      function tryPlay() {
        if (settled) return;
        try {
          audio.currentTime = 0;
          const promise = audio.play();
          if (promise && typeof promise.then === 'function') {
            promise.then(function () { done(true); }).catch(function () { done(false); });
          } else {
            done(true);
          }
        } catch (e) {
          done(false);
        }
      }

      if (audio.readyState >= 2) {
        tryPlay();
      } else {
        audio.addEventListener('canplay', tryPlay, { once: true });
        audio.addEventListener('error', function () { done(false); }, { once: true });
        window.setTimeout(function () { done(false); }, timeoutMs || 2000);
      }
    });
  }

  /** 生成完成后的自动播放：内嵌播放，失败静默回退到系统播放器 */
  async function autoPlayResult(filePath) {
    const ok = await playEmbedded(2000);
    if (!ok) {
      // 内嵌播放不可用则交给系统播放器，但不打扰用户（不弹 toast）
      try { await api.playAudio(filePath); } catch (e) { /* 静默 */ }
    }
  }

  /**
   * 播放音频：优先且默认使用内嵌播放器（与新生成音频体验一致）。
   * 无论是本次生成还是历史音频，都先把 <audio> 指向目标文件并回填结果区，
   * 只有内嵌播放器彻底不可用（格式不支持/文件缺失）时才回退系统播放器。
   */
  async function playAudio(filePath) {
    if (!filePath) {
      showToast('没有可播放的音频', 'warning');
      return;
    }

    const src = toFileUrl(filePath);
    if (filePath !== currentFilePath || dom.audioPlayer.src !== src) {
      // 历史音频：切换到内嵌播放器并回填结果区，行为与刚生成的音频一致
      currentFilePath = filePath;
      showResult(filePath, formatFromPath(filePath));
    }

    const ok = await playEmbedded(2000);
    if (ok) return;

    // 内嵌播放失败才回退系统播放器
    try {
      const result = await api.playAudio(filePath);
      if (!result || !result.success) {
        throw new Error((result && result.error) || '播放失败');
      }
    } catch (e) {
      showToast('播放失败：' + (e && e.message ? e.message : '未知错误'), 'error');
    }
  }

  async function openSaveDir() {
    try {
      await api.openSaveDir();
    } catch (e) {
      showToast('打开输出文件夹失败：' + (e && e.message ? e.message : '未知错误'), 'error');
    }
  }

  /** 另存为：把当前生成的音频复制到用户指定位置 */
  async function saveAudioAs() {
    if (!currentFilePath) {
      showToast('请先生成语音', 'warning');
      return;
    }
    try {
      const result = await api.saveAudioAs(currentFilePath);
      if (!result || result.canceled) return;
      // 成功以 filePath 为准；兼容旧版仅返回 filePath 的 handler，
      // 避免把成功结果误判为失败（历史 bug：缺 success 字段却报"另存失败"）
      if (result.success === false || !result.filePath) {
        throw new Error(result.error || '另存失败');
      }
      showToast('已保存到：' + result.filePath, 'success');
    } catch (e) {
      showToast('另存为失败：' + (e && e.message ? e.message : '未知错误'), 'error');
    }
  }

  async function chooseSaveDir() {
    try {
      const result = await api.chooseSaveDir();
      if (!result || result.canceled) return;
      if (result.path) {
        dom.saveDirInput.value = result.path;
        showToast('已选择输出目录，点击「保存设置」生效', 'success');
      }
    } catch (e) {
      showToast('选择目录失败：' + (e && e.message ? e.message : '未知错误'), 'error');
    }
  }

  // ---------- 音色克隆 ----------
  function openClone() {
    // 打开前重置表单，避免上次残留
    selectedAudioFiles = [];
    dom.cloneNameInput.value = '';
    dom.cloneDescInput.value = '';
    dom.cloneTextsInput.value = '';
    dom.cloneStatus.hidden = true;
    if (dom.cloneTip) {
      const p = currentPlatform();
      dom.cloneTip.textContent = p === 'moss'
        ? '上传 1 段干净的单人语音（wav / mp3 / m4a / flac，≤10 MB、≤30 秒），MOSS 会注册为可复用的专属音色。'
        : (p === 'elevenlabs'
          ? '上传一段干净的单人语音（建议 10~30 秒），ElevenLabs 会生成一个可复用的专属音色。'
          : '上传一段干净的单人语音（建议 10~30 秒），Fish Audio 会生成一个可复用的专属音色。');
    }
    renderSelectedAudio();
    dom.cloneOverlay.hidden = false;
  }

  function closeClone() {
    if (isCloning) return; // 克隆中不允许关闭，避免状态错乱
    dom.cloneOverlay.hidden = true;
  }

  function renderSelectedAudio() {
    dom.selectedAudioList.innerHTML = '';
    if (!selectedAudioFiles.length) {
      const li = document.createElement('li');
      li.className = 'audio-empty';
      li.textContent = '尚未选择文件';
      dom.selectedAudioList.appendChild(li);
      return;
    }
    selectedAudioFiles.forEach(function (file, index) {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.className = 'audio-name';
      name.textContent = file.name;
      name.title = file.path;
      const size = document.createElement('span');
      size.className = 'audio-size';
      size.textContent = formatFileSize(file.size) + ' · ' + (index + 1);
      li.appendChild(name);
      li.appendChild(size);
      dom.selectedAudioList.appendChild(li);
    });
  }

  function formatFileSize(bytes) {
    if (!bytes && bytes !== 0) return '';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1024 / 1024).toFixed(1) + ' MB';
  }

  async function chooseAudioFiles() {
    try {
      const result = await api.chooseAudioFiles();
      if (!result || result.canceled) return;
      selectedAudioFiles = selectedAudioFiles.concat(result.files || []);
      renderSelectedAudio();
      showToast('已选择 ' + selectedAudioFiles.length + ' 个音频文件', 'info');
    } catch (e) {
      showToast('选择音频失败：' + (e && e.message ? e.message : '未知错误'), 'error');
    }
  }

  function setCloning(cloning) {
    isCloning = !!cloning;
    dom.startCloneBtn.disabled = !!cloning;
    dom.startCloneBtn.classList.toggle('loading', !!cloning);
    dom.startCloneBtn.querySelector('.btn-text').textContent = cloning ? '克隆中…' : '开始克隆';
    dom.chooseAudioBtn.disabled = !!cloning;
  }

  function setCloneStatus(message, type) {
    dom.cloneStatus.textContent = message || '';
    dom.cloneStatus.className = 'status-text' + (type ? ' ' + type : '');
    dom.cloneStatus.hidden = !message;
  }

  async function startClone() {
    if (isCloning) return;

    if (!selectedAudioFiles.length) {
      showToast('请先选择参考音频文件', 'warning');
      return;
    }
    const title = dom.cloneNameInput.value.trim();
    if (!title) {
      showToast('请填写音色名称', 'warning');
      dom.cloneNameInput.focus();
      return;
    }

    // 逐字稿按行拆分，空行忽略
    const texts = dom.cloneTextsInput.value.split('\n').map(function (line) {
      return line.trim();
    }).filter(Boolean);

    setCloning(true);
    setCloneStatus('正在上传音频并创建音色，请稍候…', '');
    try {
      const result = await api.cloneVoice({
        title: title,
        description: dom.cloneDescInput.value.trim(),
        samples: selectedAudioFiles.map(function (f) { return { path: f.path, name: f.name }; }),
        texts: texts
      });
      if (!result || !result.success) {
        const message = (result && result.error) || '克隆失败，请稍后重试';
        setCloneStatus(message, 'error');
        showToast(message, 'error');
        return;
      }

      const state = (result.voice && result.voice.state) || '';
      setCloneStatus('克隆成功！音色「' + result.voice.name + '」已创建' + (state ? '（状态：' + state + '）' : ''), 'success');
      showToast('音色克隆成功', 'success');

      // 刷新音色下拉框与「我的音色」，并自动选中新音色
      await Promise.all([loadVoices(), loadMyVoices()]);
      applySelectValue(dom.voiceSelect, result.voice.id, '我的音色 · ' + result.voice.name);
      config.referenceId = result.voice.id;
      writeUiCache({ referenceId: result.voice.id });

      // 成功后延迟关闭，让用户看到成功状态
      window.setTimeout(function () {
        dom.cloneOverlay.hidden = true;
      }, 900);
    } catch (e) {
      const detail = e && e.message ? e.message : '未知错误';
      setCloneStatus('克隆异常：' + detail, 'error');
      showToast('克隆异常：' + detail, 'error');
    } finally {
      setCloning(false);
    }
  }

  async function loadMyVoices() {
    if (!api.getMyVoices) return;
    const result = await safeCall(function () { return api.getMyVoices(); }, { success: false, voices: [] });
    myVoices = (result && result.success && Array.isArray(result.voices)) ? result.voices : [];
    myVoicesError = (result && result.success) ? '' : ((result && result.error) || '');
    renderMyVoices();
  }

  function renderMyVoices() {
    dom.myVoiceList.innerHTML = '';
    if (!myVoices.length) {
      const li = document.createElement('li');
      li.className = myVoicesError ? 'my-voice-empty my-voice-error' : 'my-voice-empty';
      li.textContent = myVoicesError
        ? '获取失败：' + myVoicesError
        : '还没有克隆的音色，点击左侧「＋ 克隆音色」创建（网页端在线克隆的音色也会同步显示）';
      if (myVoicesError) li.title = myVoicesError;
      dom.myVoiceList.appendChild(li);
      return;
    }
    myVoices.forEach(function (voice) {
      const li = document.createElement('li');

      const name = document.createElement('span');
      name.className = 'voice-name';
      name.textContent = voice.name;
      name.title = 'ID: ' + voice.id;

      const state = document.createElement('span');
      const readyStates = ['trained', 'ready', 'created'];
      state.className = 'voice-state ' + (readyStates.includes(voice.state) ? 'ready' : (voice.state === 'failed' ? 'failed' : 'pending'));
      state.textContent = voice.state ? translateVoiceState(voice.state) : '';

      li.appendChild(name);
      li.appendChild(state);
      // MOSS 官方未提供删除音色接口
      if (currentPlatform() !== 'moss') {
        const del = document.createElement('button');
        del.className = 'voice-delete';
        del.type = 'button';
        del.title = '删除音色';
        del.textContent = '×';
        del.addEventListener('click', function () { deleteVoice(voice); });
        li.appendChild(del);
      }
      dom.myVoiceList.appendChild(li);
    });
  }

  function translateVoiceState(state) {
    return {
      created: '就绪', trained: '就绪', ready: '就绪',
      training: '训练中', queued: '排队中', failed: '失败'
    }[state] || state;
  }

  async function deleteVoice(voice) {
    if (!window.confirm('确定要删除音色「' + voice.name + '」吗？此操作不可撤销。')) return;
    try {
      const result = await api.deleteVoice(voice.id);
      if (!result || !result.success) {
        throw new Error((result && result.error) || '删除失败');
      }
      showToast('音色已删除', 'success');
      // 若删除的是当前选中音色，重置为默认
      if (dom.voiceSelect.value === voice.id) {
        dom.voiceSelect.value = '';
        config.referenceId = '';
        writeUiCache({ referenceId: '' });
      }
      await Promise.all([loadVoices(), loadMyVoices()]);
    } catch (e) {
      showToast('删除音色失败：' + (e && e.message ? e.message : '未知错误'), 'error');
    }
  }

  async function clearHistory() {
    if (!window.confirm('确定要清空所有历史记录吗？')) return;
    try {
      const result = await api.clearHistory();
      if (!result || !result.success) throw new Error('清空失败');
      await loadHistory();
      showToast('历史记录已清空', 'success');
    } catch (e) {
      showToast('清空历史失败：' + (e && e.message ? e.message : '未知错误'), 'error');
    }
  }

  // ------- 设置抽屉 -------
  function openSettings() {
    dom.settingsOverlay.hidden = false;
    renderPlatformTabs();
    renderQuota((config.accounts && config.accounts[currentPlatform()] && config.accounts[currentPlatform()].quota) || null);
    refreshKeyList();
    refreshQuota();
  }

  function closeSettings() {
    dom.settingsOverlay.hidden = true;
  }

  async function saveSettings() {
    const next = collectConfigFromForm();
    try {
      const result = await api.saveConfig(next);
      if (!result || !result.success) throw new Error('保存失败');
      config = next;
      closeSettings();
      showToast('设置已保存', 'success');
      if (!next.apiKey) showToast('尚未配置 API Key，生成语音前请先在设置中添加', 'warning');
    } catch (e) {
      showToast('保存设置失败：' + (e && e.message ? e.message : '未知错误'), 'error');
    }
  }

  function toggleApiKeyVisibility() {
    const isPassword = dom.apiKeyInput.type === 'password';
    dom.apiKeyInput.type = isPassword ? 'text' : 'password';
    dom.eyeOpen.hidden = isPassword;
    dom.eyeClosed.hidden = !isPassword;
  }

  // 合成后主动刷新一次历史（若主进程未触发 onHistoryUpdated）
  async function refreshHistory() {
    await loadHistory();
  }

  // ---------- 事件绑定 ----------
  function bindEvents() {
    dom.textInput.addEventListener('input', updateCharCount);
    dom.textInput.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        generateSpeech();
      }
    });
    dom.clearTextBtn.addEventListener('click', function () {
      dom.textInput.value = '';
      updateCharCount();
      dom.textInput.focus();
    });

    dom.speedRange.addEventListener('input', function () {
      updateSpeedLabel();
      writeUiCache({ speed: Number(dom.speedRange.value) });
    });
    // 松开滑块时持久化到配置文件，确保重启后记住语速（input 只写 localStorage，change 写盘）
    dom.speedRange.addEventListener('change', function () {
      const next = collectConfigFromForm();
      api.saveConfig(next).then(function (result) {
        if (result && result.success) config = next;
      }).catch(function () { /* 写盘失败不影响本次使用，localStorage 仍保留 */ });
    });
    dom.modelSelect.addEventListener('change', function () {
      writeUiCache({ model: dom.modelSelect.value });
      updateSpeedLabel();
    });
    dom.voiceSelect.addEventListener('change', function () {
      writeUiCache({ referenceId: dom.voiceSelect.value });
    });
    dom.formatSelect.addEventListener('change', function () {
      writeUiCache({ format: dom.formatSelect.value });
    });

    dom.generateBtn.addEventListener('click', generateSpeech);
    dom.playBtn.addEventListener('click', function () { playAudio(currentFilePath); });
    dom.saveAsBtn.addEventListener('click', saveAudioAs);
    dom.openFolderBtn.addEventListener('click', openSaveDir);
    dom.clearHistoryBtn.addEventListener('click', clearHistory);

    dom.historyList.addEventListener('click', function (e) {
      const li = e.target.closest ? e.target.closest('.history-item') : null;
      if (!li) return;
      const index = Number(li.getAttribute('data-index'));
      const item = historyItems[index];
      if (item && item.filePath) playAudio(item.filePath);
    });

    dom.audioPlayer.addEventListener('error', function () {
      if (audioErrorShown) return;
      audioErrorShown = true;
      showToast('音频文件加载失败，可使用“播放”按钮重试', 'warning');
    });

    dom.settingsBtn.addEventListener('click', openSettings);
    dom.closeSettingsBtn.addEventListener('click', closeSettings);
    dom.cancelSettingsBtn.addEventListener('click', closeSettings);
    dom.saveSettingsBtn.addEventListener('click', saveSettings);
    dom.toggleApiKeyBtn.addEventListener('click', toggleApiKeyVisibility);
    dom.chooseSaveDirBtn.addEventListener('click', chooseSaveDir);
    dom.openSaveDirBtn.addEventListener('click', openSaveDir);

    // 多平台 / 多 Key / 额度
    dom.platformTabs.addEventListener('click', function (e) {
      const btn = e.target.closest ? e.target.closest('.platform-tab') : null;
      if (!btn) return;
      switchPlatform(btn.getAttribute('data-platform'));
    });
    dom.addKeyBtn.addEventListener('click', addKey);
    dom.refreshQuotaBtn.addEventListener('click', refreshQuota);
    dom.refreshKeysBtn.addEventListener('click', refreshKeyList);
    dom.newKeyAlias.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); dom.apiKeyInput.focus(); }
    });
    dom.apiKeyInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); addKey(); }
    });

    // 音色克隆
    dom.openCloneBtn.addEventListener('click', openClone);
    dom.closeCloneBtn.addEventListener('click', closeClone);
    dom.cancelCloneBtn.addEventListener('click', closeClone);
    dom.chooseAudioBtn.addEventListener('click', chooseAudioFiles);
    dom.startCloneBtn.addEventListener('click', startClone);
    dom.refreshMyVoicesBtn.addEventListener('click', loadMyVoices);

    // 点击遮罩关闭
    const settingsBackdrop = dom.settingsOverlay.querySelector('[data-close-settings]');
    if (settingsBackdrop) settingsBackdrop.addEventListener('click', closeSettings);
    const cloneBackdrop = dom.cloneOverlay.querySelector('[data-close-clone]');
    if (cloneBackdrop) cloneBackdrop.addEventListener('click', closeClone);

    // Esc 关闭弹窗（克隆中不可关闭）
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (!dom.cloneOverlay.hidden) closeClone();
      else if (!dom.settingsOverlay.hidden) closeSettings();
    });
  }

  // ---------- 初始化 ----------
  async function init() {
    bindEvents();
    updateCharCount();
    updateSpeedLabel();

    if (!api) {
      setStatus('运行环境异常：未检测到 electronAPI', 'error');
      showToast('请在 Electron 桌面客户端中运行本应用', 'error');
      dom.generateBtn.disabled = true;
      return;
    }

    config = await safeCall(function () { return api.getConfig(); }, {});
    platformInfo = await safeCall(function () { return api.getPlatforms(); }, { platforms: [], current: 'fish' });
    applyConfigToForm(config);
    renderPlatformTabs();

    await Promise.all([loadModels(), loadVoices(), loadHistory(), loadMyVoices()]);

    // 可选监听：主进程历史更新时自动刷新
    if (typeof api.onHistoryUpdated === 'function') {
      try {
        api.onHistoryUpdated(function () { loadHistory(); });
      } catch (e) {
        console.warn('[Fish TTS] 注册历史更新监听失败', e);
      }
    }

    if (!config.apiKey) {
      setStatus('请先配置 API Key', 'warning');
      openSettings();
      showToast('首次使用：请先在设置中添加 API Key（Fish Audio 或 ElevenLabs）', 'warning');
    } else {
      setStatus('准备就绪');
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
