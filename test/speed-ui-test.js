/**
 * 免费模型语速 UI 联动测试（Electron）
 * 覆盖：s3-pro-free 语速滑块可用、记忆语速生效、切模型保持一致
 * 运行：env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe --no-sandbox test/speed-ui-test.js
 */
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const root = path.join(__dirname, '..');

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log('[PASS]', name); }
  else { failed++; console.log('[FAIL]', name, detail === undefined ? '' : JSON.stringify(detail)); }
}

app.whenReady().then(async () => {
  const m = (v) => () => v;
  let synthPayload = null;
  const config = {
    apiKey: 'fish_key', platform: 'fish', model: 's3-pro-free', referenceId: '',
    speed: 1.1, format: 'mp3', autoPlay: false,
    accounts: {
      fish: {
        keys: [{ id: 'k1', alias: 'pc', key: 'fish_key', enabled: true, hasKey: true }],
        activeKeyId: 'k1', model: 's3-pro-free', voiceId: '', quota: null
      },
      elevenlabs: { keys: [], activeKeyId: '', model: 'eleven_multilingual_v2', voiceId: '', quota: null },
      moss: { keys: [], activeKeyId: '', model: 'moss-tts-2.0-flash-preview', voiceId: '', quota: null }
    }
  };
  let models = [
    { id: 's3-pro-free', name: 'S3 Pro Free' },
    { id: 's3-pro', name: 'S3 Pro' }
  ];

  ipcMain.handle('get-config', m(config));
  ipcMain.handle('get-platforms', m({ platforms: [], current: 'fish' }));
  ipcMain.handle('get-models', () => models);
  ipcMain.handle('get-voices', m([]));
  ipcMain.handle('get-my-voices', m({ success: true, voices: [] }));
  ipcMain.handle('get-history', m([]));
  ipcMain.handle('get-quota', m({ used: 0, limit: 0, remaining: 0 }));
  ipcMain.handle('get-all-quotas', m([]));
  ipcMain.handle('synthesize', (_e, p) => { synthPayload = p; return { success: true, filePath: 'C:/tts/out.mp3' }; });

  const win = new BrowserWindow({
    width: 1120, height: 780, show: false,
    webPreferences: { preload: path.join(root, 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });

  await win.loadFile(path.join(root, 'renderer', 'index.html'));
  await new Promise(r => setTimeout(r, 500));
  await win.webContents.executeJavaScript(`localStorage.setItem('fish-tts-ui-state', JSON.stringify({ speed: 1.1 }))`);
  await win.loadFile(path.join(root, 'renderer', 'index.html'));
  await new Promise(r => setTimeout(r, 600));

  const readUI = () => win.webContents.executeJavaScript(`(() => ({
    disabled: document.getElementById('speedRange').disabled,
    value: document.getElementById('speedRange').value,
    hasHint: !!(document.getElementById('speedHint') && !document.getElementById('speedHint').hidden),
    hintText: (document.getElementById('speedHint') && !document.getElementById('speedHint').hidden)
      ? document.getElementById('speedHint').textContent : '',
    label: document.getElementById('speedValue').textContent,
    model: document.getElementById('modelSelect').value
  }))()`);

  let s = await readUI();
  check('默认模型为 s3-pro-free', s.model === 's3-pro-free', s.model);
  check('免费模型语速滑块可用', s.disabled === false, s.disabled);
  check('不再显示「不支持语速」提示', s.hasHint === false, s.hasHint);
  check('免费模型显示记忆语速 1.1×', s.label === '1.1×' && s.value === '1.1', s);

  await win.webContents.executeJavaScript(`document.getElementById('textInput').value = '测试文本'; document.getElementById('generateBtn').click()`);
  await new Promise(r => setTimeout(r, 400));
  check('免费模型生成 payload.speed=1.1', synthPayload && synthPayload.speed === 1.1, synthPayload);

  // 调整滑块并验证新值生效
  await win.webContents.executeJavaScript(`(() => {
    var el = document.getElementById('speedRange');
    el.value = '1.4';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await new Promise(r => setTimeout(r, 200));
  s = await readUI();
  check('调整后语速标签显示 1.4×', s.label === '1.4×', s.label);

  await win.webContents.executeJavaScript(`document.getElementById('generateBtn').click()`);
  await new Promise(r => setTimeout(r, 400));
  check('免费模型生成 payload.speed=1.4', synthPayload && synthPayload.speed === 1.4, synthPayload);

  // 切换付费模型，语速应保持一致
  await win.webContents.executeJavaScript(`(() => {
    var sel = document.getElementById('modelSelect');
    sel.value = 's3-pro';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await new Promise(r => setTimeout(r, 200));
  s = await readUI();
  check('切换模型后语速仍为 1.4×', s.disabled === false && s.label === '1.4×', s);

  await win.webContents.executeJavaScript(`document.getElementById('generateBtn').click()`);
  await new Promise(r => setTimeout(r, 400));
  check('付费模型生成 payload.speed=1.4', synthPayload && synthPayload.speed === 1.4, synthPayload);

  // ElevenLabs v4：服务端不支持语速，UI 提示将使用本地保音调变速
  config.platform = 'elevenlabs';
  config.model = 'eleven_v4';
  await win.loadFile(path.join(root, 'renderer', 'index.html'));
  await new Promise(r => setTimeout(r, 500));
  s = await readUI();
  check('ElevenLabs v4 显示本地保音调变速提示', s.hasHint && s.hintText.includes('本地保音调变速'), s);

  // MOSS：官方不支持服务端语速，UI 明确提示本地保音调变速
  config.platform = 'moss';
  config.model = 'moss-tts-2.0-flash-preview';
  models = [{ id: 'moss-tts-2.0-flash-preview', name: 'MOSS TTS 2.0 Flash' }];
  await win.loadFile(path.join(root, 'renderer', 'index.html'));
  await new Promise(r => setTimeout(r, 500));
  s = await readUI();
  check('MOSS 显示本地保音调变速提示', s.hasHint && s.hintText.includes('MOSS 不支持服务端语速'), s);
  check('MOSS 平台 tab 为选中态', await win.webContents.executeJavaScript(
    `document.querySelector('.platform-tab[data-platform="moss"]').classList.contains('active')`));

  console.log(`[SPEED UI TEST] ${passed} passed, ${failed} failed`);
  win.destroy();
  app.exit(failed === 0 ? 0 : 1);
}).catch(e => { console.error('[SPEED UI TEST ERROR]', e); app.exit(1); });
