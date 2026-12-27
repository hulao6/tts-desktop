/**
 * Fish 语速参数测试（纯 Node，mock fetch）
 * 覆盖：免费模型与付费模型均发送 prosody.speed、1.0 省略、服务端拒绝时自动降级重试
 * 运行：node test/fish-speed-test.js
 */
let pass = 0;
let fail = 0;
function check(name, cond, detail) {
  if (cond) { console.log('[PASS]', name); pass++; }
  else { console.log('[FAIL]', name, detail === undefined ? '' : detail); fail++; }
}

const originalFetch = global.fetch;
let calls = [];
function mockFetch(handler) {
  calls = [];
  global.fetch = async function (url, opts) {
    calls.push({ url, opts, body: JSON.parse(opts.body) });
    return handler(calls.length, url, opts);
  };
}
function audioResponse() {
  return { ok: true, status: 200, arrayBuffer: async () => Buffer.from('fake-audio').buffer };
}
function errorResponse(status, detail) {
  const text = JSON.stringify({ status, message: detail });
  return { ok: false, status, text: async () => text, json: async () => ({ status, message: detail }) };
}

async function main() {
  const { FishService, FALLBACK_MODELS } = require('../src/fish-service');
  const svc = new FishService('fish_test_key');

  check('模型清单包含免费模型', FALLBACK_MODELS.some(m => m.id === 's3-pro-free'));
  check('模型清单不再标记免费模型不支持语速',
    FALLBACK_MODELS.every(m => typeof m.supportsSpeed === 'undefined'));

  // 1. 免费模型 + 语速 1.1：正常发送 prosody.speed，只请求一次
  mockFetch(() => audioResponse());
  const buf = await svc.synthesize({ text: '你好', model: 's3-pro-free', speed: 1.1, format: 'mp3', referenceId: 'HDY001' });
  check('免费模型合成成功', Buffer.isBuffer(buf) && buf.length > 0);
  check('免费模型只请求一次', calls.length === 1, calls.length);
  check('免费模型发送 prosody.speed=1.1',
    calls[0].body.prosody && calls[0].body.prosody.speed === 1.1, JSON.stringify(calls[0].body));
  check('保留 format / reference_id，不显式指定 latency',
    calls[0].body.format === 'mp3' && calls[0].body.reference_id === 'HDY001' && !('latency' in calls[0].body),
    JSON.stringify(calls[0].body));

  // 2. 付费模型 + 语速 1.3：正常发送 prosody.speed
  mockFetch(() => audioResponse());
  await svc.synthesize({ text: '你好', model: 's3-pro', speed: 1.3 });
  check('付费模型发送 prosody.speed=1.3',
    calls[0].body.prosody && calls[0].body.prosody.speed === 1.3, JSON.stringify(calls[0].body.prosody));

  // 3. 语速 1.0（默认）：省略 prosody
  mockFetch(() => audioResponse());
  await svc.synthesize({ text: '你好', model: 's3-pro-free', speed: 1.0 });
  check('语速 1.0 不发送 prosody', !calls[0].body.prosody, JSON.stringify(calls[0].body));

  // 4. 服务端若仍因 prosody.speed 返回 400：自动省略后重试一次，并标记需本地变速
  mockFetch((n) => n === 1
    ? errorResponse(400, 'Model does not support custom prosody speed control (prosody.speed). Omit it to use the default speed (1.0)')
    : audioResponse());
  const fallbackBuf = await svc.synthesize({ text: '你好', model: 's3-pro-free', speed: 1.3 });
  check('prosody 被拒时自动重试', calls.length === 2, calls.length);
  check('首次请求带 prosody', calls[0].body.prosody && calls[0].body.prosody.speed === 1.3);
  check('重试请求省略 prosody', !calls[1].body.prosody, JSON.stringify(calls[1].body));
  check('降级结果标记 _prosodyFallback，避免上层静默使用 1.0×', fallbackBuf._prosodyFallback === true);

  // 5. 其他 400 错误不重试
  mockFetch(() => errorResponse(400, 'invalid reference_id'));
  let threw = null;
  try {
    await svc.synthesize({ text: '你好', model: 's3-pro-free', speed: 1.2 });
  } catch (e) { threw = e; }
  check('非 prosody 400 错误正常上抛', !!threw && threw.status === 400);
  check('非 prosody 400 错误不重试', calls.length === 1, calls.length);

  global.fetch = originalFetch;
  console.log('\n[FISH SPEED TEST] 通过 ' + pass + ' 项，失败 ' + fail + ' 项');
  process.exit(fail === 0 ? 0 : 1);
}

main().catch(err => { console.error('[FISH SPEED TEST FAIL]', err); process.exit(1); });
