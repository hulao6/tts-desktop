/**
 * 多平台 / 多 Key / 额度 测试（纯 Node，mock fetch）
 * 覆盖：ElevenLabsService 合成与语速映射、平台路由、ConfigStore 多 Key CRUD
 * 运行：node test/multi-platform-test.js
 */
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const os = require('os');

let pass = 0;
let fail = 0;
function check(name, cond, detail) {
  if (cond) { console.log('[PASS]', name); pass++; }
  else { console.log('[FAIL]', name, detail === undefined ? '' : detail); fail++; }
}

// ---------- mock fetch ----------
const originalFetch = global.fetch;
let lastFetch = null;
function mockFetch(handler) {
  global.fetch = async function (url, opts) {
    lastFetch = { url, opts };
    return handler(url, opts);
  };
}
function jsonResponse(data, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => data, text: async () => JSON.stringify(data), arrayBuffer: async () => Buffer.from('') };
}
function audioResponse(bytes) {
  return { ok: true, status: 200, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
}

async function main() {
  const { ElevenLabsService, DEFAULT_MODEL, SPEED_MIN, SPEED_MAX } = require('../src/elevenlabs-service');
  const { PlatformService, PLATFORMS } = require('../src/platform-service');

  // ===== 1. ElevenLabs TTS 请求结构 =====
  mockFetch(async (url, opts) => {
    assert(url.includes('/v1/text-to-speech/'), url);
    return audioResponse(Buffer.from('fake-audio'));
  });
  const el = new ElevenLabsService('xi_test_key');
  const buf = await el.synthesize({ text: '你好', model: 'eleven_multilingual_v2', referenceId: 'voice_123', speed: 1.0, format: 'mp3' });
  check('ElevenLabs 合成返回音频 Buffer', Buffer.isBuffer(buf) && buf.length > 0);
  check('TTS 端点含 voice_id', lastFetch.url.includes('/v1/text-to-speech/voice_123'), lastFetch.url);
  check('TTS 使用 xi-api-key 头', lastFetch.opts.headers['xi-api-key'] === 'xi_test_key');
  check('TTS 指定 output_format', lastFetch.url.includes('output_format=mp3_44100_128'), lastFetch.url);
  let body = JSON.parse(lastFetch.opts.body);
  check('TTS body 含 text', body.text === '你好');
  check('TTS body 含 model_id', body.model_id === 'eleven_multilingual_v2');
  check('语速 1.0 不发送 voice_settings', !body.voice_settings);

  // ===== 2. 语速映射 0.5~2.0 -> 0.7~1.2 =====
  await el.synthesize({ text: '测试', model: 'eleven_flash_v2_5', speed: 2.0 });
  body = JSON.parse(lastFetch.opts.body);
  check('语速 2.0 映射为上限 1.2', body.voice_settings && body.voice_settings.speed === SPEED_MAX, JSON.stringify(body.voice_settings));
  await el.synthesize({ text: '测试', model: 'eleven_flash_v2_5', speed: 0.5 });
  body = JSON.parse(lastFetch.opts.body);
  check('语速 0.5 映射为下限 0.7', body.voice_settings && body.voice_settings.speed === SPEED_MIN, JSON.stringify(body.voice_settings));
  await el.synthesize({ text: '测试', model: 'eleven_v4', speed: 1.5 });
  body = JSON.parse(lastFetch.opts.body);
  check('v4 模型不发送 speed（官方不支持）', !body.voice_settings, JSON.stringify(body.voice_settings));

  // ===== 3. 模型 / 音色 / 额度 =====
  mockFetch(async () => jsonResponse({ models: [
    { model_id: 'eleven_multilingual_v2', name: 'Multilingual v2', can_do_text_to_speech: true },
    { model_id: 'eleven_v3', name: 'v3', can_do_text_to_speech: true },
    { model_id: 'some_tts_false', name: 'no', can_do_text_to_speech: false }
  ] }));
  const models = await el.getModels();
  check('ElevenLabs 模型列表过滤非 TTS 模型', models.length === 2, JSON.stringify(models));

  mockFetch(async () => jsonResponse({ voices: [
    { voice_id: 'v1', name: 'Alice', category: 'premade' },
    { voice_id: 'v2', name: 'My Clone', category: 'cloned' }
  ] }));
  const voices = await el.getVoices();
  check('ElevenLabs 音色列表映射', voices.length === 2 && voices[0].id === 'v1');
  const myVoices = await el.getMyVoices();
  check('ElevenLabs 我的音色包含克隆音色', myVoices.length === 1 && myVoices[0].id === 'v2');

  mockFetch(async () => jsonResponse({ subscription: { character_count: 300, character_limit: 1000, tier: 'free' } }));
  const quota = await el.getAccount();
  check('ElevenLabs 额度规范化 used', quota.used === 300);
  check('ElevenLabs 额度规范化 limit', quota.limit === 1000);
  check('ElevenLabs 额度规范化 remaining', quota.remaining === 700);
  check('ElevenLabs 额度 unit=characters', quota.unit === 'characters');

  // ===== 4. 错误映射 =====
  mockFetch(async () => jsonResponse({ detail: { message: 'Invalid API key' } }, 401));
  try {
    await el.synthesize({ text: 'x' });
    check('401 错误应抛出', false);
  } catch (err) {
    check('401 错误映射为中文提示', err.message.includes('API Key 无效'), err.message);
  }

  // ===== 5. ConfigStore 多 Key CRUD（用 Electron 环境） =====
  // 该部分在 electron 测试脚本中运行，这里用纯 fs 结构验证平台清单
  check('平台清单含 fish / elevenlabs / moss', PLATFORMS.length === 3
    && PLATFORMS.map((p) => p.id).join(',') === 'fish,elevenlabs,moss', PLATFORMS);
  check('默认 ElevenLabs 模型正确', DEFAULT_MODEL === 'eleven_multilingual_v2');
  const { MossService } = require('../src/moss-service');
  const router = new PlatformService({ getConfig: () => ({ platform: 'moss', accounts: { moss: { keys: [] } } }) });
  check('平台路由 serviceFor 支持 moss', router.serviceFor('moss', 'k') instanceof MossService);
  check('MOSS 默认模型正确', PLATFORMS.find((p) => p.id === 'moss').defaultModel === 'moss-tts-2.0-flash-preview');

  global.fetch = originalFetch;
  console.log('\n[MULTI-PLATFORM TEST] 通过 ' + pass + ' 项，失败 ' + fail + ' 项');
  process.exit(fail === 0 ? 0 : 1);
}

main().catch(err => {
  global.fetch = originalFetch;
  console.error('[MULTI-PLATFORM TEST FAIL]', err);
  process.exit(1);
});
