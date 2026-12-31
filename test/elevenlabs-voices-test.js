/**
 * ElevenLabs 音色列表测试（纯 Node，mock fetch）
 * 覆盖：/v2/voices 分页、/v1/voices 降级、IVC/PVC 克隆识别、权限错误暴露
 * 运行：node test/elevenlabs-voices-test.js
 */
const assert = require('assert');

let pass = 0;
let fail = 0;
function check(name, cond, detail) {
  if (cond) { console.log('[PASS]', name); pass++; }
  else { console.log('[FAIL]', name, detail === undefined ? '' : detail); fail++; }
}

const originalFetch = global.fetch;
let requests = [];
function mockFetch(handler) {
  requests = [];
  global.fetch = async function (url, opts) {
    requests.push({ url: String(url), opts });
    return handler(String(url), opts);
  };
}
function jsonResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
    text: async () => JSON.stringify(data)
  };
}

async function main() {
  const { ElevenLabsService } = require('../src/elevenlabs-service');
  const el = new ElevenLabsService('xi_test_key');

  // ===== 1. /v2/voices 分页拉全（含网页端 IVC / PVC） =====
  const page1 = [
    { voice_id: 'premade-1', name: 'Rachel', category: 'professional', voice_type: 'default', is_owner: false },
    { voice_id: 'ivc-web', name: '网页即时克隆', category: 'cloned', voice_type: 'personal', is_owner: true },
    { voice_id: 'community-1', name: '声音库音色', category: 'cloned', voice_type: 'community', is_owner: false }
  ];
  const page2 = [
    { voice_id: 'pvc-web', name: '网页专业克隆', category: 'professional', voice_type: 'workspace', is_owner: true, fine_tuning: { state: 'fine_tuned' } },
    { voice_id: 'pvc-training', name: '训练中的专业克隆', category: 'professional', voice_type: 'personal', is_owner: true, fine_tuning: { state: 'fine_tuning' } },
    { voice_id: 'generated-1', name: 'Voice Design', category: 'generated', voice_type: 'personal', is_owner: true }
  ];
  mockFetch((url) => {
    if (url.includes('/v2/voices')) {
      if (url.includes('next_page_token=tok2')) return jsonResponse({ voices: page2, has_more: false, next_page_token: null });
      return jsonResponse({ voices: page1, has_more: true, next_page_token: 'tok2' });
    }
    return jsonResponse({ voices: [] });
  });
  const voices = await el.getVoices();
  check('优先调用 /v2/voices', requests[0].url.startsWith('https://api.elevenlabs.io/v2/voices'), requests[0].url);
  check('page_size=100', requests[0].url.includes('page_size=100'), requests[0].url);
  check('第二页带 next_page_token', requests[1].url.includes('next_page_token=tok2'), requests[1].url);
  check('两页音色全部返回', voices.length === 6, voices.length);

  const myVoices = await el.getMyVoices();
  const ids = myVoices.map((v) => v.id);
  check('识别网页即时克隆 IVC (cloned)', ids.includes('ivc-web'), ids);
  check('识别网页专业克隆 PVC (professional)', ids.includes('pvc-web'), ids);
  check('排除默认音色 Rachel (is_owner=false)', !ids.includes('premade-1'), ids);
  check('排除声音库音色 (voice_type=community)', !ids.includes('community-1'), ids);
  check('包含自己生成的 Voice Design 音色', ids.includes('generated-1'), ids);
  const training = myVoices.find((v) => v.id === 'pvc-training');
  check('PVC 训练中状态映射为 training', training && training.state === 'training', training);
  check('就绪音色 state=ready', myVoices.find((v) => v.id === 'pvc-web').state === 'ready');

  // ===== 2. v2 失败降级 /v1/voices，兼容 fine_tuning.state 对象 =====
  mockFetch((url) => {
    if (url.includes('/v2/voices')) return jsonResponse({ detail: 'Not Found' }, 404);
    return jsonResponse({ voices: [
      { voice_id: 'old-clone', name: '旧接口克隆', category: 'cloned' },
      { voice_id: 'old-pvc', name: '旧接口 PVC', category: 'professional', is_owner: true, fine_tuning: { state: { eleven_multilingual_v2: 'fine_tuned' } } },
      { voice_id: 'rachel', name: 'Rachel', category: 'professional', is_owner: false }
    ] });
  });
  const v1My = await el.getMyVoices();
  check('v2 不可用时降级到 /v1/voices', requests.some((r) => r.url.includes('/v1/voices')), requests.map((r) => r.url));
  check('v1 降级含 cloned 与自有 professional', v1My.length === 2, v1My);
  check('v1 fine_tuning.state 对象解析正确', v1My.find((v) => v.id === 'old-pvc').state === 'ready', v1My);

  // ===== 3. 权限不足时暴露原因，而非静默空列表 =====
  mockFetch(() => jsonResponse({ detail: { message: 'Missing scopes: voices_read' } }, 403));
  let err = null;
  try { await el.getMyVoices(); } catch (e) { err = e; }
  check('403 时 getMyVoices 抛出错误', !!err, err);
  check('错误包含 Voices (read) 权限指引', err && err.message.includes('Voices (read)'), err && err.message);
  check('403 时 getVoices 兼容返回空数组', Array.isArray(await el.getVoices()));

  // ===== 4. 401 missing_permissions：真实账号场景，不应误报 Key 无效 =====
  mockFetch(() => jsonResponse({
    detail: {
      type: 'authentication_error',
      code: 'unauthorized',
      message: 'The API key you used is missing the permission voices_read to execute this operation.',
      status: 'missing_permissions'
    }
  }, 401));
  err = null;
  try { await el.getMyVoices(); } catch (e) { err = e; }
  check('401 missing_permissions 抛出错误', !!err, err);
  check('不误报「API Key 无效」', err && !err.message.includes('API Key 无效'), err && err.message);
  check('明确指出缺少 voices_read 权限', err && err.message.includes('voices_read'), err && err.message);
  check('给出开启权限的操作指引', err && err.message.includes('API Keys'), err && err.message);

  global.fetch = originalFetch;
  console.log('\n[ELEVENLABS VOICES TEST] 通过 ' + pass + ' 项，失败 ' + fail + ' 项');
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((err) => {
  global.fetch = originalFetch;
  console.error('[ELEVENLABS VOICES TEST FAIL]', err);
  process.exit(1);
});
