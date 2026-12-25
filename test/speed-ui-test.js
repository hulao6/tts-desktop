/**
 * 免费模型语速 UI 联动测试（Electron）
 * 覆盖：s3-pro-free 禁用语速滑块 + 提示 + 生成用 1.0，切付费模型恢复记忆语速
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
      elevenlabs: { keys: [], activeKeyId: '', model: 'eleven_multilingual_v2', voiceId: '', quota: null }
    }
  };

  ipcMain.handle('get-config', m(config));
  ipcMain.handle('get-platforms', m({ platforms: [], current: 'fish' }));
  ipcMain.handle('get-models', m([
    { id: 's3-pro-free', name: 'S3 Pro Free', supportsSpeed: false },
    { id: 's3-pro', name: 'S3 Pro', supportsSpeed: true }
  ]));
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
    hintHidden: document.getElementById('speedHint').hidden,
    hintText: document.getElementById('speedHint').textContent,
    label: document.getElementById('speedValue').textContent,
    model: document.getElementById('modelSelect').value
  }))()`);

  let s = await readUI();
  check('默认模型为 s3-pro-free', s.model === 's3-pro-free', s.model);
  check('免费模型禁用语速滑块', s.disabled === true, s.disabled);
  check('免费模型显示不支持语速提示', s.hintHidden === false && s.hintText.includes('不支持自定义语速'), s.hintText);
  check('免费模型语速标签显示 1.0×', s.label === '1.0×', s.label);
  check('滑块仍保留记忆语速 1.1', s.value === '1.1', s.value);

  await win.webContents.executeJavaScript(`document.getElementById('textInput').value = '测试文本'; document.getElementById('generateBtn').click()`);
  await new Promise(r => setTimeout(r, 400));
  check('免费模型生成 payload.speed=1.0', synthPayload && synthPayload.speed === 1.0, synthPayload);
  s = await readUI();
  check('免费模型生成后记忆语速未被覆盖', s.value === '1.1', s.value);

  // 切换付费模型
  await win.webContents.executeJavaScript(`(() => {
    var sel = document.getElementById('modelSelect');
    sel.value = 's3-pro';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await new Promise(r => setTimeout(r, 200));
  s = await readUI();
  check('付费模型启用语速滑块', s.disabled === false, s.disabled);
  check('付费模型隐藏提示', s.hintHidden === true, s.hintHidden);
  check('付费模型恢复记忆语速 1.1×', s.label === '1.1×', s.label);

  await win.webContents.executeJavaScript(`document.getElementById('generateBtn').click()`);
  await new Promise(r => setTimeout(r, 400));
  check('付费模型生成 payload.speed=1.1', synthPayload && synthPayload.speed === 1.1, synthPayload);

  console.log(`[SPEED UI TEST] ${passed} passed, ${failed} failed`);
  win.destroy();
  app.exit(failed === 0 ? 0 : 1);
}).catch(e => { console.error('[SPEED UI TEST ERROR]', e); app.exit(1); });
