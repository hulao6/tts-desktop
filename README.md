# Fish TTS 桌面客户端

基于 Electron 的跨平台语音合成桌面应用，支持 **Fish Audio**、**ElevenLabs** 与 **MOSS** 三平台切换、每平台多 API Key 管理与额度监控。输入文字，一键生成自然语音。

![Electron](https://img.shields.io/badge/Electron-30-478bf9?logo=electron)
![Node.js](https://img.shields.io/badge/Node.js-22-339933?logo=node.js)
![License](https://img.shields.io/badge/license-MIT-green)

## ✨ 功能特性

- 🔀 **三平台切换**：Fish Audio / ElevenLabs / MOSS 一键切换，各自独立保存模型、音色与 Key
- 🔑 **多 API Key 管理**：每个平台可添加多个 Key，备注命名、启用/停用、一键设为当前；额度不足时快速切换
- 📊 **额度管理**：Fish Audio / ElevenLabs 实时查询当前 Key 额度（进度条展示）并批量查看所有 Key；MOSS 无余额查询 API，客户端显示控制台查看入口
- 🎙️ **文字转语音**：支持中文、英文等多语言；ElevenLabs 语速自动映射到官方 0.7~1.2 范围
- 🎭 **音色克隆**：上传参考音频，一键克隆专属音色并永久复用（Fish 支持多次采样、逐字稿；MOSS 单次 1 个音频 ≤10 MB / 30 秒）
- 🎭 **音色选择**：内置音色、公共音色库与「我的音色」（克隆生成）统一选择
- ⚡ **模型切换**：Fish 免费模型 `s3-pro-free`（$0 余额可用）、S3 Pro / Drama 3；ElevenLabs v4 / Multilingual v2；MOSS TTS 2.0 Flash / Pro / 1.5
- 🎚️ **语速调节**：0.5x ~ 2.0x 自由调整（Fish 付费档与 ElevenLabs Multilingual v2 用服务端原生变速；Fish 免费档、ElevenLabs v3/v4 与 MOSS 全系列自动改用本地保音调变速，保持音高不变）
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

### 多平台与多 Key 管理

切换 Fish Audio / ElevenLabs / MOSS，管理多个 API Key 与额度：

![双平台与多Key管理](assets/screenshots/04-双平台与多Key管理.png)

</details>

## 🚀 快速开始

### 1. 获取 API Key

任选一个或多个平台注册并获取 Key：

- **Fish Audio**：访问 [fish.audio/app/api-keys](https://fish.audio/app/api-keys) → Create API Key，选 **Scoped** 并勾选 **Text to Speech**（`tts:write`），生成 `sk-fish-` 开头的 Key；新账号可用 `s3-pro-free` 模型。注意 **fish.ai（Voice Agents 控制台）创建的 Key、管理 Key 与其他平台的 Key 都不能用于 TTS**
- **ElevenLabs**：访问 [elevenlabs.io](https://elevenlabs.io) → 头像菜单 → API Keys 创建
- **MOSS**：访问 [platform.moss.cn/app/api-keys](https://platform.moss.cn/app/api-keys) 创建 API Key；新用户赠 30 积分（30 天有效）。MOSS 不提供余额查询 API，用量与积分请在[控制台用量页](https://platform.moss.cn/app/usage)查看

> 💡 每个平台可添加多个 Key，在设置里备注命名（如「主账号」「备用」），额度不足时一键切换。

### 2. 安装与运行

```bash
# 安装依赖
npm install

# 启动应用
npm start
```

首次启动时，点击右上角 **设置** 按钮：① 选择平台（Fish Audio / ElevenLabs / MOSS）→ ② 粘贴该平台的 API Key 并添加 → ③ 保存设置即可使用。可随时在设置里切换平台或增删 Key。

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

# 多平台服务测试（ElevenLabs 请求/语速映射/额度，mock fetch）
node test/multi-platform-test.js

# 多 Key 存储测试（双平台 CRUD/加密/切换/迁移）
env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe --no-sandbox test/multi-key-store-test.js

# 本地保音调变速测试（时长与音高保持，纯 Node）
node test/audio-tempo-test.js

# IPC 全链路语速测试（免费档本地变速 / 付费档服务端变速 / 拒绝兜底）
env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe --no-sandbox test/ipc-tempo-test.js

# ElevenLabs 音色列表测试（v2 分页 / IVC+PVC 识别 / 权限诊断，纯 Node）
node test/elevenlabs-voices-test.js

# MOSS API 测试（合成参数 / 音色分页 / 注册约束 / 错误码 / 额度限制，纯 Node）
node test/moss-service-test.js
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

1. **配置**：首次使用点击右上角 ⚙️，选择平台并添加该平台的 API Key，选择输出目录
2. **输入文本**：在主输入框中输入想要合成的文字（支持多行）
3. **选择参数**：选择模型、音色（可留空使用默认）、调整语速、选择音频格式
4. **自动播放（可选）**：在设置中勾选「生成完成后自动播放」，生成后会自动试听（默认关闭）
5. **生成**：点击「生成语音」按钮，等待合成完成
6. **另存为**：生成结果区点击「另存为」，可把音频保存到任意位置；「打开文件夹」可查看所有输出
7. **历史**：下方历史记录可点击重新播放

### 🎭 克隆专属音色

1. 点击音色下拉框旁的「**＋ 克隆音色**」
2. 选择参考音频（建议 10~30 秒、干净的单人语音，无背景音乐）：Fish Audio 支持 1~20 个文件；ElevenLabs 支持单文件；MOSS 仅支持 1 个 wav/mp3/m4a/flac 文件（≤10 MB、≤30 秒）
3. 填写音色名称；Fish Audio 可选填描述和逐字稿（每行对应一个音频文件，留空则由服务端自动识别）
4. 点击「开始克隆」，成功后新音色自动加入下拉框并选中
5. 在右上角「设置 → 我的音色」中可查看状态、刷新或删除克隆的音色（MOSS 官方无删除接口，需在 MOSS 控制台管理）

> 💡 Fish 克隆使用 `train_mode=fast` 即时模式，创建后即可用于合成；音色会保存为持久化模型，跨会话复用。

## 🏗️ 项目结构

```
tts-desktop/
├── main.js                  # Electron 主进程（窗口管理、IPC、文件操作）
├── preload.js               # 预加载脚本（安全暴露 API）
├── src/
│   ├── fish-service.js      # Fish Audio API 封装（TTS/模型/音色/克隆）
│   ├── elevenlabs-service.js # ElevenLabs API 封装（TTS/模型/音色/额度）
│   ├── moss-service.js      # MOSS API 封装（TTS/模型/音色/注册）
│   ├── platform-service.js  # 三平台路由（按当前平台+Key 分发）
│   ├── config-store.js      # 配置与多 Key 存储（加密/迁移/额度缓存）
│   ├── audio-tempo.js       # 本地保音调变速（MP3/WAV 解码 + WSOLA + 编码）
│   └── ipc-handlers.js      # IPC 处理器（主进程与测试共用）
├── renderer/
│   ├── index.html           # 主界面
│   ├── styles.css           # 样式
│   └── renderer.js          # 渲染进程逻辑
├── docs/
│   ├── fish-api.md          # Fish Audio API 参考文档
│   ├── elevenlabs-api.md    # ElevenLabs API 参考文档
│   └── moss-api.md          # MOSS API 参考文档
├── test/
│   ├── smoke-test.js        # 冒烟测试
│   ├── store-test.js        # 配置存储测试
│   ├── api-error-test.js    # API 错误处理测试
│   ├── clone-test.js        # 音色克隆测试（mock）
│   ├── ux-features-test.js  # 自动播放/音色名称/另存为测试
│   ├── playback-speed-test.js # 历史内嵌播放/语速记忆测试
│   ├── multi-platform-test.js # 多平台服务测试（mock fetch）
│   ├── multi-key-store-test.js # 多 Key 存储测试
│   ├── fish-speed-test.js   # Fish 语速参数与降级标记测试
│   ├── speed-ui-test.js     # 免费模型语速 UI 联动测试
│   ├── audio-tempo-test.js  # 本地保音调变速测试（时长/音高）
│   ├── ipc-tempo-test.js    # IPC 全链路语速测试
│   ├── elevenlabs-voices-test.js # ElevenLabs 音色分页/克隆识别测试
│   ├── fish-key-validation-test.js # Fish Key 预校验与权限诊断测试
│   ├── fish-timeout-test.js # Fish 自适应超时测试
│   └── moss-service-test.js # MOSS 合成/音色/注册/错误码测试
└── README.md
```

## ⚠️ 常见问题

| 问题 | 原因 | 解决 |
|------|------|------|
| 提示 401 / 非 Fish API Key | 填了管理 Key、其他平台 Key 或已撤销的 Key（Fish 有效 Key 以 `sk-fish-` 开头，且需 `tts:write` 权限） | 在 fish.audio/app/api-keys 创建 Scoped Key 并勾选 Text to Speech；添加时客户端会用 `GET /apikey/self` 预校验并拦截无效 Key |
| 提示 402 / 429 | 额度不足或限流 | 在设置里切换到另一个 Key，或切换平台 |
| 合成失败 | 网络不通 | 检查网络（Fish: api.fish.audio / ElevenLabs: api.elevenlabs.io / MOSS: api.moss.cn） |
| 合成超时 | Fish 免费档 `s3-pro-free` 服务端排队慢（实测 9 字短文本需 75~98 秒），客户端此前固定 120 秒超时会提前中断；或付费档余额不足导致只能用免费档 | 客户端已改为按档位与文本长度自适应超时（免费档 180 秒起、上限 300 秒），并提示等待时长；仍超时可缩短文本、稍后重试，或在 API Billing 充值后切换 `s3-pro` 付费模型 / 使用 ElevenLabs |
| 语速没变化 | 语速仍为 1.0× | Fish 免费档 `s3-pro-free`、ElevenLabs v3/v4 系列与 MOSS 全系列的服务端不支持语速参数，应用会自动用本地保音调变速（WSOLA），音高不变；ElevenLabs 原生变速仅 0.7–1.2，需要原生语速可选 Multilingual v2 / Flash v2.5 |
| 没有声音 | 音频文件未生成 | 查看输出目录是否有 tts_*.mp3 文件 |
| ElevenLabs 网页端克隆的音色没显示 / 额度查询失败 | API Key 权限不足（ElevenLabs 返回 401 `missing_permissions`，缺 `voices_read` / `user_read`），或 Key 与网页不属于同一工作区；PVC 可能仍在训练 | 在 ElevenLabs → API Keys 给该 Key 开启 **User (read)**、**Voices (read)**、**Text to Speech** 权限并保存，确认同一工作区；客户端 Key 列表会直接显示「缺少 xxx 权限」，「我的音色」显示详细报错。IVC（`cloned`）与 PVC（`professional`）均会自动同步 |
| MOSS 显示「积分制（控制台查看）」/ 无法删除音色 | 官方没有余额查询 API 与删除音色端点 | 到 [platform.moss.cn/app/usage](https://platform.moss.cn/app/usage) 查看用量与积分余额；音色在 MOSS 控制台管理。MOSS 的 `voice_id` 必填，未选音色时默认用官方中文音色「暖暖」 |

## 📄 License

MIT
