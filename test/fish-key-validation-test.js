/**
 * Fish Audio Key 类型与权限校验测试（Electron）
 * 覆盖：管理 Key / 非 Fish Key 误填、401 invalid_api_key、403 insufficient_scope、
 *      402 消费上限、GET /apikey/self 自省、add-api-key / test-api-key 拦截
 * 运行：env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe --no-sandbox test/fish-key-validation-test.js
 */
const { app, ipcMain } = require('electron');
const { FishService } = require('../src/fish-service');

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log('[PASS]', name); }
  else { failed++; console.log('[FAIL]', name, detail === undefined ? '' : JSON.stringify(detail)); }
}

function makeResponse(status, body, headers = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (k) => headers[k.toLowerCase()] || null },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    json: async () => body
  };
}

app.whenReady().then(async () => {
  const origFetch = global.fetch;

  // 1. 服务端错误码解析（不依赖网络）
  const svc = new FishService('dummy');
  let err = await svc._handleError(makeResponse(401,
    { status: 401, message: 'This endpoint requires a Fish Audio API key.' }));
  check('401 非 Fish API Key 识别为 invalid_api_key', err.code === 'invalid_api_key', err);
  check('401 提示 sk-fish- 与管理 Key 区别', /sk-fish-/.test(err.message) && /管理 Key/.test(err.message), err.message);

  err = await svc._handleError(makeResponse(401, { status: 401, message: 'Invalid Token' },
    { 'x-fish-error-code': 'invalid_api_key', 'x-fish-error-source': 'gateway' }));
  check('401 x-fish-error-code 头解析', err.code === 'invalid_api_key' && /管理 Key/.test(err.message), err.message);

  err = await svc._handleError(makeResponse(403, { status: 403, message: 'Forbidden' },
    { 'x-fish-error-code': 'insufficient_scope', 'x-fish-required-scope': 'tts:write' }));
  check('403 insufficient_scope 提示缺失 tts:write 与 fish.ai 控制台', err.code === 'insufficient_scope'
    && err.requiredScope === 'tts:write' && /tts:write/.test(err.message) && /fish\.ai/.test(err.message), err.message);

  err = await svc._handleError(makeResponse(402, { status: 402, message: 'Spend limit' },
    { 'x-fish-error-code': 'api_key_spend_limit_exceeded' }));
  check('402 识别 Key 消费上限', err.code === 'api_key_spend_limit_exceeded' && /USD 消费上限/.test(err.message), err.message);

  err = await svc._handleError(makeResponse(403,
    { code: 'api_key_scope_forbidden', required_scopes: ['models:write'], message: 'Missing scope' }));
  check('平台端点 api_key_scope_forbidden 解析', err.code === 'api_key_scope_forbidden'
    && err.requiredScope === 'models:write', err.message);

  // 2. mock /apikey/self 与 /wallet/self/api-credit
  global.fetch = async (url) => {
    if (String(url).endsWith('/apikey/self')) {
      const key = global.fetch.lastKey || '';
      if (key === 'sk-fish-valid') return makeResponse(200, {
        key_type: 'scoped', effective_scopes: ['tts:write', 'models:read']
      });
      if (key === 'sk-fish-noscope') return makeResponse(200, {
        key_type: 'scoped', effective_scopes: ['agents:read', 'billing:read']
      });
      return makeResponse(401, { status: 401, message: 'This endpoint requires a Fish Audio API key.' });
    }
    if (String(url).endsWith('/wallet/self/api-credit')) {
      return makeResponse(200, { credit: 10.0 });
    }
    return makeResponse(404, { message: 'not found' });
  };
  // 把当前测试 Key 注入 fetch 的闭包（包装 fetch，读取 Authorization 头）
  const innerFetch = global.fetch;
  global.fetch = async (url, opt = {}) => {
    global.fetch.lastKey = String((opt.headers && opt.headers.Authorization) || '').replace(/^Bearer\s+/i, '');
    return innerFetch(url, opt);
  };

  const info = await new FishService('sk-fish-valid').getKeyInfo();
  check('getKeyInfo 解析 key_type 与 effective_scopes', info.key_type === 'scoped'
    && info.effective_scopes.includes('tts:write'), info);

  // 3. IPC 层：捕获真实 handler
  const handlers = {};
  const origHandle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, fn) => { handlers[channel] = fn; return origHandle(channel, fn); };
  let addCalls = 0;
  const store = { addKey: (p) => { addCalls++; return { success: true, key: p }; } };
  const platformService = { getPlatform: () => 'fish', serviceFor: (_p, key) => new FishService(key) };
  require('../src/ipc-handlers').registerIpcHandlers({ store, platformService, getWindow: () => null });
  ipcMain.handle = origHandle;

  let res = await handlers['add-api-key']({}, { platform: 'fish', alias: 'admin', key: 'sk-api-4f3example' });
  check('add-api-key 拒绝 sk-api- 管理 Key', res.success === false && /管理 Key/.test(res.error) && addCalls === 0, res);

  res = await handlers['add-api-key']({}, { platform: 'fish', alias: 'bad', key: 'sk-fish-expired' });
  check('add-api-key 拒绝 /apikey/self 401 的 Key', res.success === false && /sk-fish-/.test(res.error) && addCalls === 0, res);

  res = await handlers['add-api-key']({}, { platform: 'fish', alias: 'no-tts', key: 'sk-fish-noscope' });
  check('add-api-key 拒绝缺 tts:write 的 scoped Key', res.success === false && /tts:write/.test(res.error) && addCalls === 0, res);

  res = await handlers['add-api-key']({}, { platform: 'fish', alias: 'good', key: 'sk-fish-valid' });
  check('add-api-key 接受含 tts:write 的有效 Key', res.success === true && addCalls === 1, res);

  res = await handlers['test-api-key']({}, { platform: 'fish', key: 'sk-fish-valid' });
  check('test-api-key 返回 keyInfo', res.success === true && res.keyInfo && res.keyInfo.key_type === 'scoped', res);

  res = await handlers['test-api-key']({}, { platform: 'fish', key: 'sk-api-4f3example' });
  check('test-api-key 明确拒绝非 Fish Key', res.success === false && /管理 Key/.test(res.error), res);

  global.fetch = origFetch;
  console.log(`[FISH KEY TEST] ${passed} passed, ${failed} failed`);
  app.exit(failed === 0 ? 0 : 1);
}).catch(e => { console.error('[FISH KEY TEST ERROR]', e); app.exit(1); });
