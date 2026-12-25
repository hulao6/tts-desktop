/**
 * 播放与语速记忆专项测试
 * 1) 历史音频点击后走内嵌播放器（audio.src 指向历史文件），不调用系统播放器
 * 2) 语速优先用 localStorage 缓存值（模拟上次配置），重启后保持
 * 3) 松开滑块时把语速持久化到配置文件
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
  const HISTORY = [
    { text: '历史音频一', time: '今天 10:00', model: 's3-pro-free', filePath: 'C:/tts/history-one.mp3' },
    { text: '历史音频二', time: '昨天 20:00', model: 'drama-3', filePath: 'D:/tts/history-two.wav' }
  ];
  // 语速记忆需使用支持自定义语速的付费模型（s3-pro-free 不支持 prosody.speed）
  let savedConfig = { apiKey: 'k', model: 's3-pro', speed: 1.0, referenceId: '', format: 'mp3', autoPlay: false };
  let systemPlayerCalled = false;

  const m = (v) => () => v;
  ipcMain.handle('get-config', () => savedConfig);
  ipcMain.handle('save-config', (e, cfg) => { savedConfig = JSON.parse(JSON.stringify(cfg)); return { success: true }; });
  ipcMain.handle('get-models', m([{ id: 's3-pro', name: 'S3 Pro', supportsSpeed: true }]));
  ipcMain.handle('get-voices', m([]));
  ipcMain.handle('get-my-voices', m({ success: true, voices: [] }));
  ipcMain.handle('get-history', m(HISTORY));
  ipcMain.handle('play-audio', () => { systemPlayerCalled = true; return { success: true }; });
  ipcMain.handle('synthesize', m({ success: true, filePath: 'C:/tts/new.mp3' }));
  ipcMain.handle('open-save-dir', m({ success: true }));
  ipcMain.handle('save-audio-as', m({ success: true }));

  const win = new BrowserWindow({
    width: 1120, height: 780, show: false,
    webPreferences: { preload: path.join(root, 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });

  // === 测试 1：语速缓存优先（预置 localStorage.speed = 1.7，config.speed = 1.0）===
  // 先加载一次页面写入 localStorage，再重新加载触发 applyConfigToForm 读取缓存
  await win.loadFile(path.join(root, 'renderer', 'index.html'));
  await new Promise(r => setTimeout(r, 700));
  await win.webContents.executeJavaScript(`localStorage.setItem('fish-tts-ui-state', JSON.stringify({ speed: 1.7 }))`);
  await win.loadFile(path.join(root, 'renderer', 'index.html'));
  await new Promise(r => setTimeout(r, 700));

  const speedVal = await win.webContents.executeJavaScript(`document.getElementById('speedRange').value`);
  check('语速使用 localStorage 缓存值 1.7（而非配置默认 1.0）', Number(speedVal) === 1.7, speedVal);
  const speedLabel = await win.webContents.executeJavaScript(`document.getElementById('speedValue').textContent`);
  check('语速标签同步显示 1.7×', speedLabel.includes('1.7'), speedLabel);

  // === 测试 2：松开滑块持久化到配置文件 ===
  await win.webContents.executeJavaScript(`
    (function(){
      var s = document.getElementById('speedRange');
      s.value = '1.4';
      s.dispatchEvent(new Event('input', { bubbles: true }));
      s.dispatchEvent(new Event('change', { bubbles: true }));
    })();
  `);
  await new Promise(r => setTimeout(r, 400));
  check('松开滑块后语速持久化到配置文件', savedConfig.speed === 1.4, savedConfig);

  // === 测试 3：历史音频走内嵌播放器 ===
  // 覆盖 HTMLMediaElement.play 让内嵌播放"成功"，从而不应回退系统播放器
  await win.webContents.executeJavaScript(`
    (function(){
      HTMLMediaElement.prototype.play = function(){ return Promise.resolve(); };
      Object.defineProperty(HTMLMediaElement.prototype, 'readyState', { value: 4, configurable: true });
    })();
  `);
  systemPlayerCalled = false;

  await win.webContents.executeJavaScript(`
    (function(){
      var items = document.querySelectorAll('#historyList .history-item');
      if (items.length < 2) throw new Error('历史项渲染失败: ' + items.length);
      items[0].click();
    })();
  `);
  await new Promise(r => setTimeout(r, 500));

  const state = await win.webContents.executeJavaScript(`
    (function(){
      var audio = document.getElementById('audioPlayer');
      var result = document.getElementById('resultArea');
      return {
        src: audio.src,
        resultVisible: !result.hidden,
        pathText: document.getElementById('resultPath').textContent,
        format: document.getElementById('resultFormat').textContent
      };
    })();
  `);
  check('历史播放：audio.src 指向历史文件（内嵌）', state.src.includes('history-one.mp3'), state.src);
  check('历史播放：结果区显示（与新生成一致）', state.resultVisible === true, state);
  check('历史播放：结果区路径回填', state.pathText.includes('history-one.mp3'), state.pathText);
  check('历史播放：格式从扩展名推断为 MP3', state.format === 'MP3', state.format);
  check('历史播放：未调用系统播放器', systemPlayerCalled === false, systemPlayerCalled);

  // === 测试 4：点击第二条历史（wav），切换音源 ===
  await win.webContents.executeJavaScript(`document.querySelectorAll('#historyList .history-item')[1].click()`);
  await new Promise(r => setTimeout(r, 400));
  const state2 = await win.webContents.executeJavaScript(`
    (function(){
      return {
        src: document.getElementById('audioPlayer').src,
        format: document.getElementById('resultFormat').textContent
      };
    })();
  `);
  check('切换历史音频：src 更新为 wav 文件', state2.src.includes('history-two.wav'), state2.src);
  check('切换历史音频：格式显示 WAV', state2.format === 'WAV', state2.format);
  check('切换历史音频：仍未调用系统播放器', systemPlayerCalled === false, systemPlayerCalled);

  console.log(`[PLAYBACK SPEED TEST] ${passed} passed, ${failed} failed`);
  win.destroy();
  app.exit(failed === 0 ? 0 : 1);
}).catch(e => { console.error('[TEST ERROR]', e); app.exit(1); });
