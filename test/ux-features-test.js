/**
 * UX 功能测试：自动播放选项、克隆音色名称显示、另存为
 * mock IPC，用真实 renderer.js 逻辑验证
 *
 * 运行：env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe --no-sandbox test/ux-features-test.js
 */
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

const root = path.join(__dirname, '..');
let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { console.log('[PASS]', name); pass++; }
  else { console.log('[FAIL]', name, detail === undefined ? '' : detail); fail++; }
}

// 临时音频文件（用于另存为复制测试）
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fish-ux-test-'));
const srcAudio = path.join(tmpDir, 'source.mp3');
fs.writeFileSync(srcAudio, Buffer.from('fake-mp3-data'));

app.whenReady().then(async () => {
  let savedConfig = { apiKey: 'k', model: 's3-pro-free', autoPlay: false, referenceId: '' };
  let saveAsCalled = false;
  let playAudioCalled = false;

  const m = (v) => () => v;
  ipcMain.handle('get-config', () => savedConfig);
  ipcMain.handle('save-config', (_e, cfg) => { savedConfig = cfg; return { success: true }; });
  ipcMain.handle('get-models', m([{ id: 's3-pro-free', name: 'S3 Pro Free' }]));
  ipcMain.handle('get-voices', m([{ id: 'public-1', name: '公共音色A' }]));
  ipcMain.handle('get-my-voices', m({ success: true, voices: [
    { id: 'clone-abc123', name: '我的旁白音色', state: 'trained' },
    { id: 'clone-training', name: '训练中音色', state: 'training' }
  ]}));
  ipcMain.handle('get-history', m([]));
  ipcMain.handle('get-platforms', m({ platforms: [], current: 'fish' }));
  ipcMain.handle('get-quota', m({ used: 100, limit: 1000, remaining: 900, unit: 'characters' }));
  ipcMain.handle('get-all-quotas', m([]));
  ipcMain.handle('synthesize', m({ success: true, filePath: srcAudio }));
  ipcMain.handle('play-audio', () => { playAudioCalled = true; return { success: true }; });
  let saveAsMode = 'success';
  ipcMain.handle('save-audio-as', (_e, filePath) => {
    saveAsCalled = true;
    if (saveAsMode === 'failure') return { success: false, error: '磁盘写入失败' };
    const dest = path.join(tmpDir, 'saved-copy.mp3');
    fs.copyFileSync(filePath, dest);
    // 故意不返回 success 字段，覆盖历史 bug：成功却被误报"另存失败"
    return { canceled: false, filePath: dest };
  });

  const win = new BrowserWindow({
    width: 1120, height: 780, show: false,
    webPreferences: {
      preload: path.join(root, 'preload.js'),
      contextIsolation: true, nodeIntegration: false
    }
  });
  await win.loadFile(path.join(root, 'renderer', 'index.html'));
  await new Promise(r => setTimeout(r, 700));

  // === 1. 自动播放勾选框 ===
  const autoPlayInit = await win.webContents.executeJavaScript(`
    document.getElementById('autoPlayCheck').checked
  `);
  check('自动播放默认未勾选（默认关闭）', autoPlayInit === false, autoPlayInit);

  // 勾选并保存配置
  await win.webContents.executeJavaScript(`
    (function(){
      document.getElementById('autoPlayCheck').checked = true;
      document.getElementById('settingsBtn').click();
    })()
  `);
  await new Promise(r => setTimeout(r, 100));
  await win.webContents.executeJavaScript(`document.getElementById('saveSettingsBtn').click()`);
  await new Promise(r => setTimeout(r, 200));
  check('勾选后 autoPlay 写入配置', savedConfig.autoPlay === true, JSON.stringify(savedConfig));

  // === 2. 克隆音色显示名称而非 ID ===
  const voiceOptions = await win.webContents.executeJavaScript(`
    Array.prototype.slice.call(document.getElementById('voiceSelect').options).map(function(o){
      return { value: o.value, text: o.textContent };
    })
  `);
  const clonedOption = voiceOptions.find(o => o.value === 'clone-abc123');
  check('克隆音色出现在下拉框', !!clonedOption, JSON.stringify(voiceOptions));
  check('克隆音色显示名称而非 ID',
    clonedOption && clonedOption.text.includes('我的旁白音色') && !clonedOption.text.includes('clone-abc123'),
    clonedOption && clonedOption.text);
  const trainingOption = voiceOptions.find(o => o.value === 'clone-training');
  check('训练中的音色不加入下拉框', !trainingOption);

  // === 3. 另存为 ===
  await win.webContents.executeJavaScript(`document.getElementById('closeSettingsBtn').click()`);
  const saveAsExists = await win.webContents.executeJavaScript(`
    typeof document.getElementById('saveAsBtn') === 'object'
  `);
  check('另存为按钮存在', saveAsExists);

  // 先生成一次让 currentFilePath 有值
  await win.webContents.executeJavaScript(`
    (function(){
      document.getElementById('textInput').value = '测试文本';
      document.getElementById('textInput').dispatchEvent(new Event('input', { bubbles: true }));
    })()
  `);
  await win.webContents.executeJavaScript(`document.getElementById('generateBtn').click()`);
  // 等待超过自动播放的 2 秒兜底，确保回退到系统播放器
  await new Promise(r => setTimeout(r, 2600));

  await win.webContents.executeJavaScript(`document.getElementById('saveAsBtn').click()`);
  await new Promise(r => setTimeout(r, 300));
  check('另存为触发 IPC 调用', saveAsCalled === true);
  const copied = fs.existsSync(path.join(tmpDir, 'saved-copy.mp3'));
  check('音频文件被复制到目标位置', copied);
  const saveAsToasts = await win.webContents.executeJavaScript(`
    Array.from(document.querySelectorAll('#toastContainer .toast'))
      .map(function (t) { return t.className + '|' + t.textContent; })
  `);
  check('另存为成功时提示成功而非失败',
    saveAsToasts.some(t => t.includes('success') && t.includes('已保存到')),
    JSON.stringify(saveAsToasts));
  check('另存为成功时无失败提示',
    !saveAsToasts.some(t => t.includes('另存为失败')),
    JSON.stringify(saveAsToasts));

  // === 4. 自动播放实际触发（autoPlay 已勾选，假音频内嵌播放会失败并回退到系统播放器） ===
  check('生成后自动播放被触发', playAudioCalled === true);

  // 清理
  win.destroy();
  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log('\n[UX TEST] 通过 ' + pass + ' 项，失败 ' + fail + ' 项');
  app.exit(fail === 0 ? 0 : 1);
}).catch(err => {
  console.error('[UX TEST FAIL]', err);
  fs.rmSync(tmpDir, { recursive: true, force: true });
  app.exit(1);
});
