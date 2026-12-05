# Fish TTS 桌面客户端

基于 [Fish Audio API](https://fish.audio) 的跨平台语音合成桌面应用。输入文字，一键生成自然语音，支持音色选择、语速调节与历史记录。

![Electron](https://img.shields.io/badge/Electron-30-478bf9?logo=electron)
![Node.js](https://img.shields.io/badge/Node.js-22-339933?logo=node.js)
![License](https://img.shields.io/badge/license-MIT-green)

## ✨ 功能特性

- 🎙️ **文字转语音**：基于 Fish Audio TTS API，支持中文、英文等多语言
- 🎭 **音色克隆**：上传参考音频，一键克隆专属音色并永久复用（支持多次采样、逐字稿、音色管理）
- 🎭 **音色选择**：内置音色、公共音色库与「我的音色」（克隆生成）统一选择
- ⚡ **模型切换**：支持免费模型 `s3-pro-free`（$0 余额可用）及 S3 Pro / Drama 3 等付费高质量模型
- 🎚️ **语速调节**：0.5x ~ 2.0x 自由调整
- 📁 **本地保存**：音频文件保存到本地目录，支持一键打开输出文件夹、另存为到任意位置
- ▶️ **自动播放**：可选开启，生成完成后自动试听
- 📜 **历史记录**：自动记录最近 100 条合成历史，支持重新播放
- 🔐 **安全存储**：API Key 使用 Windows DPAPI / macOS Keychain 系统级加密，不明文落盘

## 📸 界面预览

![主界面](assets/screenshots/01-main界面.png)

<details>
<summary>点击展开更多界面</summary>

### 音色克隆

上传参考音频，一键生成专属音色：

![音色克隆](assets/screenshots/02-音色克隆.png)

### 设置与音色管理

配置 API Key、自动播放，管理克隆音色：

![设置与音色管理](assets/screenshots/03-设置与音色管理.png)

</details>

## 🚀 快速开始

### 1. 获取 API Key

1. 访问 [fish.audio](https://fish.audio) 注册账号
2. 登录后打开 **Get Started** 页面
3. 点击 **Get your API key**，一键生成并复制（仅显示一次，请妥善保存）

> 💡 新账号有免费额度，可直接使用 `s3-pro-free` 模型，无需充值。

### 2. 安装与运行

```bash
# 安装依赖
npm install

# 启动应用
npm start
```

首次启动时，点击右上角 **设置** 按钮，填入 API Key 即可开始使用。

### 3. 运行测试

```bash
# 冒烟测试（窗口加载、IPC 通道、DOM 元素）
env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe --no-sandbox test/smoke-test.js

# 配置存储测试（API Key 加密、历史记录读写）
env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe --no-sandbox test/store-test.js

# API 错误处理测试（使用无效 Key，不消耗真实额度）
env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe --no-sandbox test/api-error-test.js

# 音色克隆测试（mock fetch，不发起真实请求、不消耗额度）
env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe --no-sandbox test/clone-test.js

# UX 功能测试（自动播放、音色名称显示、另存为）
env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe --no-sandbox test/ux-features-test.js

# 播放与语速测试（历史音频内嵌播放、语速记忆）
env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe --no-sandbox test/playback-speed-test.js
```

> 💡 如果你的环境没有设置 `ELECTRON_RUN_AS_NODE=1`，可以直接用 `npx electron test/smoke-test.js`。

### 4. 打包为安装包

```bash
# Windows NSIS 安装包 + 便携版
npm run dist:win

# 仅便携版（无需安装，双击即用）
npm run dist:portable
```

打包结果在 `dist/` 目录。

## 📖 使用说明

1. **配置**：首次使用点击右上角 ⚙️，填入 Fish Audio API Key，选择输出目录
2. **输入文本**：在主输入框中输入想要合成的文字（支持多行）
3. **选择参数**：选择模型、音色（可留空使用默认）、调整语速、选择音频格式
4. **自动播放（可选）**：在设置中勾选「生成完成后自动播放」，生成后会自动试听（默认关闭）
5. **生成**：点击「生成语音」按钮，等待合成完成
6. **另存为**：生成结果区点击「另存为」，可把音频保存到任意位置；「打开文件夹」可查看所有输出
7. **历史**：下方历史记录可点击重新播放

### 🎭 克隆专属音色

1. 点击音色下拉框旁的「**＋ 克隆音色**」
2. 选择 1~20 个参考音频（建议 10~30 秒、干净的单人语音，无背景音乐）
3. 填写音色名称；可选填描述和逐字稿（每行对应一个音频文件，留空则由服务端自动识别）
4. 点击「开始克隆」，成功后新音色自动加入下拉框并选中
5. 在右上角「设置 → 我的音色」中可查看状态、刷新或删除克隆的音色

> 💡 克隆使用 `train_mode=fast` 即时模式，创建后即可用于合成；音色会保存为持久化模型，跨会话复用。

## 🏗️ 项目结构

```
tts-desktop/
├── main.js                  # Electron 主进程（窗口管理、IPC、文件操作）
├── preload.js               # 预加载脚本（安全暴露 API）
├── src/
│   ├── fish-service.js      # Fish Audio API 封装（TTS/模型/音色）
│   ├── config-store.js      # 配置与历史存储（API Key 加密）
│   └── ipc-handlers.js      # IPC 处理器（主进程与测试共用）
├── renderer/
│   ├── index.html           # 主界面
│   ├── styles.css           # 样式
│   └── renderer.js          # 渲染进程逻辑
├── docs/
│   └── fish-api.md          # Fish Audio API 参考文档
├── test/
│   ├── smoke-test.js        # 冒烟测试
│   ├── store-test.js        # 配置存储测试
│   ├── api-error-test.js    # API 错误处理测试
│   ├── clone-test.js        # 音色克隆测试（mock）
│   ├── ux-features-test.js  # 自动播放/音色名称/另存为测试
│   └── playback-speed-test.js # 历史内嵌播放/语速记忆测试
└── README.md
```

## ⚠️ 常见问题

| 问题 | 原因 | 解决 |
|------|------|------|
| 提示 401 | API Key 无效 | 到 fish.audio 重新生成并填入设置 |
| 提示 402 | 余额不足 | 切换到免费模型 `s3-pro-free` |
| 合成失败 | 网络不通 | 检查网络，确认能访问 api.fish.audio |
| 没有声音 | 音频文件未生成 | 查看输出目录是否有 tts_*.mp3 文件 |

## 📄 License

MIT
