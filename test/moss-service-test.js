/**
 * MOSS API 服务测试（Node）
 * 覆盖：POST /v1/audio/speech 参数、JSON/url 交付、错误码诊断、
 *       GET /v1/models 过滤、公开/私有音色 cursor 分页、音色注册 multipart 与约束、
 *       getAccount 无余额 API 说明
 * 运行：node test/moss-service-test.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  MossService,
  DEFAULT_VOICE,
  DEFAULT_MODEL,
  QUOTA_HINT
} = require('../src/moss-service');

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log('[PASS]', name); }
  else { failed++; console.log('[FAIL]', name, detail === undefined ? '' : JSON.stringify(detail)); }
}

const originalFetch = global.fetch;
let calls = [];
let responder = null;

global.fetch = async (url, options = {}) => {
  calls.push({ url, options });
  return responder(url, options);
};

function jsonResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
    json: async () => data,
    text: async () => JSON.stringify(data)
  };
}

function audioResponse(buf, contentType = 'audio/mpeg', status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => (k.toLowerCase() === 'content-type' ? contentType : null) },
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
    text: async () => ''
  };
}

(async () => {
  const svc = new MossService('moss-test-key');

  // 1. 中文合成：必填字段、language=Chinese、不发送 speed、默认音色
  calls = [];
  const mp3 = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00]);
  responder = () => audioResponse(mp3);
  let out = await svc.synthesize({ text: '欢迎使用 MOSS API。', speed: 1.5, format: 'mp3' });
  let req = calls[0];
  let body = JSON.parse(req.options.body);
  check('合成端点为 POST /v1/audio/speech', req.url === 'https://api.moss.cn/v1/audio/speech' && req.options.method === 'POST', req.url);
  check('Bearer 认证头正确', req.options.headers.Authorization === 'Bearer moss-test-key', req.options.headers);
  check('默认 model 与 voice_id 正确', body.model === DEFAULT_MODEL && body.voice_id === DEFAULT_VOICE, body);
  check('中文文本发送 language=Chinese', body.language === 'Chinese', body);
  check('delivery_method=audio 且 response_format=mp3', body.delivery_method === 'audio' && body.response_format === 'mp3', body);
  check('不发送官方不支持的 speed 字段', !('speed' in body), body);
  check('返回 MP3 Buffer', Buffer.isBuffer(out) && out.equals(mp3));

  // 2. 指定 referenceId、英文文本、WAV 格式、1.0-pro 不传 language
  calls = [];
  responder = () => audioResponse(Buffer.from('RIFF'), 'audio/wav');
  out = await svc.synthesize({ text: 'Hello world.', model: 'moss-tts-1.0-pro', referenceId: 'v-123', format: 'wav' });
  body = JSON.parse(calls[0].options.body);
  check('使用指定 voice_id', body.voice_id === 'v-123', body);
  check('英文文本省略 language', !('language' in body), body);
  check('WAV 格式透传', body.response_format === 'wav' && out.toString() === 'RIFF', body);

  calls = [];
  responder = () => audioResponse(Buffer.from('RIFF'), 'audio/wav');
  await svc.synthesize({ text: '中文', model: 'moss-tts-1.0-pro' });
  check('1.0-pro 模型不传 language', !('language' in JSON.parse(calls[0].options.body)));

  // 3. delivery_method=url 的 JSON 响应二次下载
  calls = [];
  responder = (url) => url.includes('/v1/audio/speech')
    ? jsonResponse({ url: 'https://cdn.example.com/out.mp3', usage: { input_characters: 4 } })
    : audioResponse(mp3);
  out = await svc.synthesize({ text: '测试文本' });
  check('JSON 响应时下载 url 音频', calls.length === 2 && out.equals(mp3), calls.length);

  // 4. 错误码诊断
  calls = [];
  responder = () => jsonResponse({ error: { message: 'Invalid api key', type: 'authentication_error', code: 'authentication_error' } }, 401);
  let err = null;
  try { await svc.synthesize({ text: '测试' }); } catch (e) { err = e; }
  check('401 给出可执行的 Key 指引', err && err.status === 401 && /api-keys/.test(err.message), err && err.message);

  responder = () => jsonResponse({ error: { message: 'no credits', code: 'insufficient_credits' } }, 402);
  err = null;
  try { await svc.synthesize({ text: '测试' }); } catch (e) { err = e; }
  check('402 insufficient_credits 提示积分不足', err && /积分余额不足/.test(err.message), err && err.message);

  responder = () => jsonResponse({ error: { message: 'voice missing', code: 'voice_not_found' } }, 404);
  err = null;
  try { await svc.synthesize({ text: '测试' }); } catch (e) { err = e; }
  check('404 voice_not_found 提示刷新音色', err && /音色不存在/.test(err.message), err && err.message);

  responder = () => jsonResponse({ error: { message: 'too many', code: 'concurrency_limit_exceeded' } }, 429);
  err = null;
  try { await svc.synthesize({ text: '测试' }); } catch (e) { err = e; }
  check('429 并发超限提示', err && /并发超限/.test(err.message), err && err.message);

  // 5. getModels 过滤 TTS 模型
  calls = [];
  responder = () => jsonResponse({ object: 'list', data: [
    { id: 'moss-tts-2.0-flash-preview' },
    { id: 'moss-tts-2.0-pro-preview-2026-12-15' },
    { id: 'moss-transcribe-diarize-pro' },
    { id: 'nex-n2.6' }
  ] });
  const models = await svc.getModels();
  check('getModels 只保留 moss-tts-*', models.length === 2 && models.every((m) => m.id.startsWith('moss-tts-')), models);
  check('快照模型名称有标注', /快照/.test(models[1].name), models[1]);

  responder = () => jsonResponse({ error: { message: 'server error', code: 'internal' } }, 500);
  const fallback = await svc.getModels();
  check('5xx 时 getModels 降级内置列表', fallback.length >= 3);

  responder = () => jsonResponse({ error: { message: 'bad key', code: 'authentication_error' } }, 401);
  err = null;
  try { await svc.getModels(); } catch (e) { err = e; }
  check('getModels 401 不掩盖 Key 错误', err && err.status === 401);

  // 6. 公开/私有音色分页
  calls = [];
  responder = (url) => url.includes('after=cur_2')
    ? jsonResponse({ object: 'list', data: [{ id: 'pub-2', name: '第二页音色' }], has_more: false })
    : jsonResponse({ object: 'list', data: [{ id: 'pub-1', name: '暖暖' }], has_more: true, next_cursor: 'cur_2' });
  const publicVoices = await svc.getVoices();
  check('公开音色分页拉取 2 页', calls.length === 2 && calls[1].url.includes('after=cur_2'), calls.map((c) => c.url));
  check('公开音色映射 id/name/category', publicVoices.length === 2 && publicVoices[0].category === 'public', publicVoices);

  calls = [];
  responder = (url) => url.includes('voices/private')
    ? jsonResponse({ data: [{ id: 'priv-1', voice_name: '我的音色', status: 'active', visibility: 'private' },
      { id: 'priv-2', name: '审核中音色', status: 'pending' }], has_more: false })
    : jsonResponse({ data: [], has_more: false });
  const myVoices = await svc.getMyVoices();
  check('私有音色映射就绪状态', myVoices.length === 2 && myVoices[0].state === 'ready' && myVoices[0].name === '我的音色', myVoices);
  check('未就绪音色保留真实状态', myVoices[1].state === 'pending', myVoices[1]);

  // 7. 音色注册 multipart
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'moss-clone-'));
  const wavPath = path.join(tmpDir, 'sample.wav');
  fs.writeFileSync(wavPath, Buffer.from('RIFF0000WAVEfmt '));
  calls = [];
  responder = () => jsonResponse({ id: 'voice-new-1', object: 'audio.voice', name: '我的旁白', created_at: 1700000000 });
  let cloned = await svc.cloneVoice({ title: '我的旁白', samples: [{ path: wavPath, name: 'sample.wav' }] });
  req = calls[0];
  check('注册端点为 POST /v1/audio/voices', req.url === 'https://api.moss.cn/v1/audio/voices' && req.options.method === 'POST');
  check('请求体为 FormData 且带 name/audio_sample', req.options.body instanceof FormData
    && req.options.body.get('name') === '我的旁白'
    && req.options.body.get('audio_sample') instanceof Blob, req.options.body);
  check('注册返回统一音色结构', cloned.id === 'voice-new-1' && cloned.name === '我的旁白' && cloned.state === 'ready', cloned);

  err = null;
  try { await svc.cloneVoice({ title: 'x', samples: [{ path: wavPath }, { path: wavPath }] }); } catch (e) { err = e; }
  check('多文件注册被明确拒绝', err && /1 个参考音频/.test(err.message), err && err.message);

  const tooBig = path.join(tmpDir, 'big.flac');
  fs.writeFileSync(tooBig, Buffer.alloc(10 * 1024 * 1024 + 1));
  err = null;
  try { await svc.cloneVoice({ title: 'x', samples: [{ path: tooBig }] }); } catch (e) { err = e; }
  check('超过 10 MB 的参考音频被拦下', err && /10 MB/.test(err.message), err && err.message);

  const badExt = path.join(tmpDir, 'sample.ogg');
  fs.writeFileSync(badExt, Buffer.from('OggS'));
  err = null;
  try { await svc.cloneVoice({ title: 'x', samples: [{ path: badExt }] }); } catch (e) { err = e; }
  check('不支持的格式被拦下', err && /wav \/ mp3 \/ m4a \/ flac/.test(err.message), err && err.message);

  err = null;
  try { await svc.deleteVoice('voice-new-1'); } catch (e) { err = e; }
  check('删除音色给出控制台指引', err && /未提供删除音色接口/.test(err.message), err && err.message);

  // 8. getAccount：连通性校验 + 无余额 API 说明
  calls = [];
  responder = () => jsonResponse({ object: 'list', data: [{ id: 'moss-tts-2.0-flash-preview' }] });
  const account = await svc.getAccount();
  check('getAccount 校验 Key 连通性', calls[0].url === 'https://api.moss.cn/v1/models');
  check('明确标注无余额查询 API', account.quotaUnsupported === true && account.hint === QUOTA_HINT, account);
  check('不误报 0 额度为错误', !account.error && account.limit === 0, account);

  responder = () => jsonResponse({ error: { message: 'bad key', code: 'authentication_error' } }, 401);
  err = null;
  try { await svc.getAccount(); } catch (e) { err = e; }
  check('getAccount 401 抛真实错误', err && err.status === 401);

  fs.rmSync(tmpDir, { recursive: true, force: true });
  global.fetch = originalFetch;
  console.log(`[MOSS SERVICE TEST] ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
})().catch((e) => {
  console.error('[MOSS SERVICE TEST ERROR]', e);
  global.fetch = originalFetch;
  process.exit(1);
});
