/**
 * 冒烟测试：验证应用能否正常启动、窗口加载、IPC 通道可用
 * 运行：npx electron test/smoke-test.js
 */
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const { FishService } = require('../src/fish-service');
const { ConfigStore } = require('../src/config-store');
const { registerIpcHandlers } = require('../src/ipc-handlers');

const projectRoot = path.join(__dirname, '..');
let exitCode = 0;
let testWin = null;

function log(msg) {
  console.log('[SMOKE]', msg);
}

function fail(msg) {
  console.error('[SMOKE FAIL]', msg);
  exitCode = 1;
}

app.whenReady().then(async () => {
  log('Electron 已启动，版本 ' + process.versions.electron);

  // 注册真实的 IPC 处理器（与主进程完全相同的代码路径）
  const testUserData = path.join(projectRoot, 'test', '.userdata');
  const store = new ConfigStore(testUserData);
  const fishService = new FishService('');
  registerIpcHandlers({ store, fishService, getWindow: () => testWin });
  log('IPC 处理器已注册（使用真实模块）');

  // 1. 检查关键文件存在
  const requiredFiles = [
    'main.js', 'preload.js',
    'src/fish-service.js', 'src/config-store.js',
    'renderer/index.html', 'renderer/styles.css', 'renderer/renderer.js'
  ];
  for (const file of requiredFiles) {
    const full = path.join(projectRoot, file);
    if (!fs.existsSync(full)) {
      fail(`缺少文件: ${file}`);
    } else {
      log(`文件存在: ${file}`);
    }
  }

  // 2. 加载主界面并检测渲染
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: path.join(projectRoot, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  testWin = win;

  try {
    await win.loadFile(path.join(projectRoot, 'renderer', 'index.html'));
    log('页面加载成功');

    // 3. 检查 electronAPI 是否注入
    const apiCheck = await win.webContents.executeJavaScript(`
      (function() {
        var api = window.electronAPI;
        if (!api) return { ok: false, reason: 'electronAPI 未注入' };
        var required = ['getConfig','saveConfig','getModels','getVoices','getMyVoices','chooseAudioFiles','cloneVoice','deleteVoice','synthesize','playAudio','openSaveDir','saveAudioAs','getHistory','clearHistory'];
        var missing = required.filter(function(k){ return typeof api[k] !== 'function'; });
        return { ok: missing.length === 0, missing: missing };
      })()
    `);
    if (!apiCheck.ok) {
      fail('electronAPI 注入失败: ' + JSON.stringify(apiCheck));
    } else {
      log('electronAPI 全部方法可用');
    }

    // 4. 检查 DOM 关键元素
    const domCheck = await win.webContents.executeJavaScript(`
      (function() {
        var ids = ['textInput','modelSelect','voiceSelect','generateBtn','settingsBtn','historyList',
                   'openCloneBtn','cloneOverlay','chooseAudioBtn','cloneNameInput','startCloneBtn','myVoiceList',
                   'autoPlayCheck','saveAsBtn'];
        var missing = ids.filter(function(id){ return !document.getElementById(id); });
        return { ok: missing.length === 0, missing: missing, title: document.title };
      })()
    `);
    if (!domCheck.ok) {
      fail('DOM 元素缺失: ' + JSON.stringify(domCheck.missing));
    } else {
      log('DOM 关键元素齐全，标题: ' + domCheck.title);
    }

    // 5. 测试 IPC 往返（get-config）
    const configCheck = await win.webContents.executeJavaScript(`
      window.electronAPI.getConfig().then(function(c){
        return { ok: !!c && typeof c === 'object', hasModel: !!c.model };
      }).catch(function(e){ return { ok: false, error: String(e) }; })
    `);
    if (!configCheck.ok) {
      fail('get-config IPC 失败: ' + JSON.stringify(configCheck));
    } else {
      log('IPC get-config 往返成功');
    }

  } catch (err) {
    fail('测试执行异常: ' + err.message);
  }

  win.destroy();
  log(exitCode === 0 ? '✅ 冒烟测试全部通过' : '❌ 冒烟测试存在失败项');
  app.exit(exitCode);
});
