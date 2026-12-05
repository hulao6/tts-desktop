/**
 * 音色克隆单元测试（mock fetch，不发起真实网络请求、不消耗额度）
 * 验证：multipart 表单字段构造、文件格式/大小预校验、状态查询、删除请求
 *
 * 运行：env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe --no-sandbox test/clone-test.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  FishService,
  CLONE_AUDIO_EXTENSIONS,
  CLONE_MAX_FILES,
  CLONE_MAX_FILE_SIZE
} = require('../src/fish-service');

let pass = 0;
let fail = 0;
function check(name, cond, detail) {
  if (cond) { console.log('[PASS]', name); pass++; }
  else { console.log('[FAIL]', name, detail === undefined ? '' : detail); fail++; }
}

// ---- mock fetch：记录请求，返回可控响应 ----
const originalFetch = global.fetch;
let lastRequest = null;
let mockResponse = { ok: true, status: 200, json: async () => ({}) };

global.fetch = async function (url, options) {
  lastRequest = { url, options };
  return mockResponse;
};

// 准备临时音频文件
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fish-clone-test-'));
const wavPath = path.join(tmpDir, 'sample.wav');
const txtPath = path.join(tmpDir, 'notes.txt');
const bigPath = path.join(tmpDir, 'huge.wav');
fs.writeFileSync(wavPath, Buffer.alloc(1024)); // 1KB 假音频
fs.writeFileSync(txtPath, 'not audio');
fs.writeFileSync(bigPath, Buffer.alloc(CLONE_MAX_FILE_SIZE + 1));

async function main() {
  const service = new FishService('test-key');

  // 1. 常量校验
  check('支持的音频格式包含 wav/mp3/m4a', ['wav','mp3','m4a'].every(e => CLONE_AUDIO_EXTENSIONS.includes('.' + e)));
  check('最大文件数常量为 20', CLONE_MAX_FILES === 20, CLONE_MAX_FILES);

  // 2. 空标题拦截
  try {
    await service.cloneVoice({ title: '', samples: [{ path: wavPath, name: 'sample.wav' }] });
    check('空标题被拦截', false);
  } catch (err) {
    check('空标题被拦截', err.message.includes('音色名称'), err.message);
  }

  // 3. 空音频列表拦截
  try {
    await service.cloneVoice({ title: '测试音色', samples: [] });
    check('空音频列表被拦截', false);
  } catch (err) {
    check('空音频列表被拦截', err.message.includes('至少') && err.message.includes('参考音频'), err.message);
  }

  // 4. 不支持的格式拦截（请求不应发出）
  lastRequest = null;
  try {
    await service.cloneVoice({ title: '测试音色', samples: [{ path: txtPath, name: 'notes.txt' }] });
    check('非法音频格式被拦截', false);
  } catch (err) {
    check('非法音频格式被拦截', err.message.includes('不支持的音频格式'), err.message);
    check('非法格式时未发出网络请求', lastRequest === null);
  }

  // 5. 超大文件拦截
  try {
    await service.cloneVoice({ title: '测试音色', samples: [{ path: bigPath, name: 'huge.wav' }] });
    check('超大文件被拦截', false);
  } catch (err) {
    check('超大文件被拦截', err.message.includes('50MB'), err.message);
  }

  // 6. 正常克隆：验证 multipart 构造
  mockResponse = {
    ok: true,
    status: 201,
    json: async () => ({ _id: 'voice-abc123', state: 'created', title: '我的音色' })
  };
  lastRequest = null;
  const result = await service.cloneVoice({
    title: '我的音色',
    description: '测试描述',
    samples: [{ path: wavPath, name: 'sample.wav' }],
    texts: ['这是逐字稿内容']
  });

  check('克隆返回正确 ID', result.id === 'voice-abc123', result.id);
  check('克隆返回正确名称', result.name === '我的音色', result.name);
  check('请求 URL 为 /model', lastRequest.url === 'https://api.fish.audio/model', lastRequest.url);
  check('请求方法为 POST', lastRequest.options.method === 'POST');
  check('只带 Authorization 头（不手动设置 Content-Type）',
    Object.keys(lastRequest.options.headers).join(',') === 'Authorization',
    Object.keys(lastRequest.options.headers).join(','));
  check('请求体是 FormData', lastRequest.options.body instanceof FormData);

  const form = lastRequest.options.body;
  check('表单含 type=tts', form.get('type') === 'tts');
  check('表单含 title', form.get('title') === '我的音色');
  check('表单含 train_mode=fast', form.get('train_mode') === 'fast');
  check('表单含 visibility=private', form.get('visibility') === 'private');
  check('表单含 description', form.get('description') === '测试描述');
  check('表单含 texts', form.get('texts') === '这是逐字稿内容');
  const voices = form.getAll('voices');
  check('表单含 voices 文件', voices.length === 1 && voices[0] instanceof Blob, voices.length);
  check('voices 文件名正确', voices[0].name === 'sample.wav', voices[0].name);
  check('voices MIME 为 audio/wav', voices[0].type === 'audio/wav', voices[0].type);

  // 7. 状态查询
  mockResponse = {
    ok: true,
    status: 200,
    json: async () => ({ _id: 'voice-abc123', title: '我的音色', state: 'trained', visibility: 'private' })
  };
  const voice = await service.getVoice('voice-abc123');
  check('getVoice URL 正确', lastRequest.url === 'https://api.fish.audio/model/voice-abc123', lastRequest.url);
  check('getVoice 返回 state', voice.state === 'trained', voice.state);

  // 8. 我的音色列表
  mockResponse = {
    ok: true,
    status: 200,
    json: async () => ({ total: 1, items: [{ _id: 'voice-abc123', title: '我的音色', state: 'trained' }] })
  };
  const myVoices = await service.getMyVoices();
  check('getMyVoices URL 带 self=true', lastRequest.url.includes('self=true'), lastRequest.url);
  check('getMyVoices 返回 1 个音色', myVoices.length === 1, myVoices.length);
  check('getMyVoices 映射 title -> name', myVoices[0].name === '我的音色', myVoices[0].name);

  // 9. 删除音色
  mockResponse = { ok: true, status: 200, json: async () => ({}) };
  const del = await service.deleteVoice('voice-abc123');
  check('deleteVoice 返回成功', del.success === true);
  check('deleteVoice 请求方法为 DELETE', lastRequest.options.method === 'DELETE');
  check('deleteVoice URL 正确', lastRequest.url === 'https://api.fish.audio/model/voice-abc123', lastRequest.url);

  // 10. 401 错误上抛
  mockResponse = {
    ok: false,
    status: 401,
    text: async () => JSON.stringify({ message: 'Invalid Token', status: 401 })
  };
  try {
    await service.getMyVoices();
    check('401 错误正确上抛', false);
  } catch (err) {
    check('401 错误正确上抛', err.message.includes('API Key') || err.message.includes('401'), err.message);
  }

  // 清理
  global.fetch = originalFetch;
  fs.rmSync(tmpDir, { recursive: true, force: true });

  console.log('\n[CLONE TEST] 通过 ' + pass + ' 项，失败 ' + fail + ' 项');
  process.exit(fail === 0 ? 0 : 1);
}

main().catch(err => {
  console.error('[CLONE TEST FAIL]', err);
  global.fetch = originalFetch;
  process.exit(1);
});
