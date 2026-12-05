/**
 * Fish TTS 桌面客户端 - Electron 主进程
 * 负责窗口管理、IPC 通信、文件系统操作、调用 Fish Audio API
 */

const { app, BrowserWindow } = require('electron');
const path = require('path');

const { FishService } = require('./src/fish-service');
const { ConfigStore } = require('./src/config-store');
const { registerIpcHandlers } = require('./src/ipc-handlers');

let mainWindow = null;
let store = null;
let fishService = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1120,
    height: 780,
    minWidth: 900,
    minHeight: 640,
    title: 'Fish TTS 桌面客户端',
    backgroundColor: '#0f1117',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  // 移除默认菜单，界面更纯粹
  mainWindow.setMenu(null);
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  // 开发模式下可打开 DevTools：设置环境变量 FISH_TTS_DEV=1
  if (process.env.FISH_TTS_DEV === '1') {
    mainWindow.webContents.openDevTools();
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  const userDataPath = app.getPath('userData');
  store = new ConfigStore(userDataPath);
  const config = store.getConfig();
  fishService = new FishService(config.apiKey);

  // 注册所有 IPC 处理器
  registerIpcHandlers({
    store,
    fishService,
    getWindow: () => mainWindow
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
