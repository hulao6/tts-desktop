/**
 * 配置存储测试：验证 API Key 加密存储、配置读写、历史记录
 * 运行：env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe --no-sandbox test/store-test.js
 */
const { app } = require('electron');
const path = require('path');
const fs = require('fs');

const { ConfigStore } = require('../src/config-store');

let pass = 0;
let fail = 0;
function check(name, cond, detail) {
  if (cond) { console.log('[PASS]', name); pass++; }
  else { console.log('[FAIL]', name, detail || ''); fail++; }
}

app.whenReady().then(() => {
  const testDir = path.join(app.getPath('temp'), 'fish-tts-store-test-' + Date.now());
  const store = new ConfigStore(testDir);

  // 1. 默认配置
  const def = store.getConfig();
  check('默认配置返回对象', !!def && typeof def === 'object');
  check('默认模型为 s3-pro-free', def.model === 's3-pro-free', def.model);
  check('默认 API Key 为空', def.apiKey === '');
  check('默认输出目录非空', !!def.saveDir);

  // 2. 保存并读取 API Key（加密往返）
  const testKey = 'sk_test_secret_key_12345';
  const saveResult = store.saveConfig({ apiKey: testKey, model: 's3-pro', speed: 1.5 });
  check('保存配置成功', saveResult.success === true);
  const loaded = store.getConfig();
  check('API Key 解密往返正确', loaded.apiKey === testKey, loaded.apiKey);
  check('模型配置持久化', loaded.model === 's3-pro', loaded.model);
  check('语速配置持久化', loaded.speed === 1.5, loaded.speed);

  // 3. 验证 API Key 未明文落盘
  const keyFile = path.join(testDir, 'api-key.enc');
  const configFile = path.join(testDir, 'config.json');
  check('API Key 独立加密文件存在', fs.existsSync(keyFile));
  const configText = fs.readFileSync(configFile, 'utf-8');
  check('配置文件不含明文 API Key', !configText.includes(testKey));

  // 4. 清空 API Key
  store.saveConfig({ apiKey: '' });
  check('清空 API Key 后读取为空', store.getConfig().apiKey === '');

  // 5. 历史记录
  store.addHistory({ text: '测试文本1', filePath: '/tmp/a.mp3', time: new Date().toISOString(), model: 's3-pro-free' });
  store.addHistory({ text: '测试文本2', filePath: '/tmp/b.mp3', time: new Date().toISOString(), model: 's3-pro-free' });
  const history = store.getHistory();
  check('历史记录条数为 2', history.length === 2, history.length);
  check('历史记录按时间倒序', history[0].text === '测试文本2', history[0].text);
  const clearResult = store.clearHistory();
  check('清空历史成功', clearResult.success === true);
  check('清空后历史为空', store.getHistory().length === 0);

  // 清理
  fs.rmSync(testDir, { recursive: true, force: true });

  console.log(`\n[STORE TEST] 通过 ${pass} 项，失败 ${fail} 项`);
  app.exit(fail === 0 ? 0 : 1);
});
