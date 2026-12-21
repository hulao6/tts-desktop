# ElevenLabs API 参考（桌面 TTS 客户端开发用）

> 调研日期：2026-12-21。信息来源：ElevenLabs 官方文档站 `https://elevenlabs.io/docs`（API Reference 与 Guides）。
> 标注约定：**【官方】** = 官方文档明确写明；**【实测/约束】** = 本项目实现时采用的适配策略。

## 0. 通用约定

- Base URL：**【官方】** `https://api.elevenlabs.io`。
- 认证：**【官方】** 所有接口用请求头 `xi-api-key: <API_KEY>`（不是 Bearer）。
- 响应：TTS 成功时返回**二进制音频流**（默认 MP3），不是 JSON。
- 账户额度：**【官方】** 按字符数计费，`subscription.character_count` / `character_limit`。

---

## 1. TTS 接口：POST /v1/text-to-speech/{voice_id}

**【官方】** 完整端点：`POST https://api.elevenlabs.io/v1/text-to-speech/{voice_id}?output_format=mp3_44100_128`

### 1.1 请求头与查询参数

| 位置 | 名称 | 值 | 说明 |
| --- | --- | --- | --- |
| Header | `xi-api-key` | API Key | 必填 |
| Header | `Content-Type` | `application/json` | 必填 |
| Query | `output_format` | `mp3_44100_128` | 默认即是；`wav`/`pcm` 需 Pro 订阅 |

### 1.2 请求体（JSON）

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `text` | string | **必填**，待合成文本 |
| `model_id` | string | 默认 `eleven_multilingual_v2` |
| `voice_settings` | object | 可选，本项目只用 `speed` |

**【官方】语速范围 0.7~1.2，默认 1.0。** 超出范围会被拒绝或忽略。
**【官方】Eleven v3 / v4 / v4 Turbo 不支持语速控制**，需改用 Flash v2.5 / Turbo v2.5。

**【实测/约束】** 本项目 UI 滑块沿用 0.5~2.0 语义，服务层做 clamp 映射到 0.7~1.2；对不支持的模型不发 `voice_settings`。

### 1.3 curl 示例

```bash
curl -X POST "https://api.elevenlabs.io/v1/text-to-speech/JBFqnCBsd6RMkjVDRZzb?output_format=mp3_44100_128" \
  -H "xi-api-key: $ELEVENLABS_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"text":"你好世界","model_id":"eleven_multilingual_v2","voice_settings":{"speed":1.1}}'
```

---

## 2. 模型列表：GET /v1/models

**【官方】** `GET https://api.elevenlabs.io/v1/models`，响应 `{ models: [...] }`。
关键字段：`model_id`、`name`、`can_do_text_to_speech`、`token_cost_factor`、`languages`。

本项目过滤 `can_do_text_to_speech !== false` 的模型展示在下拉框；API 不可用时用内置兜底清单（Multilingual v2 / Flash v2.5 / Turbo v2.5 / Eleven v3）。

---

## 3. 音色列表：GET /v1/voices

**【官方】** `GET https://api.elevenlabs.io/v1/voices`，响应 `{ voices: [{ voice_id, name, category, labels, preview_url }] }`。

**【官方】** `category === 'cloned'` 表示克隆音色。本项目用它映射「我的音色」列表，与 Fish 的 `state` 字段语义对齐为 `ready`。

---

## 4. 音色克隆

### 4.1 即时克隆：POST /v1/voices/add

**【官方】** `POST https://api.elevenlabs.io/v1/voices/add`，`multipart/form-data`：
- `name`：音色名称（必填）
- `files`：1 个或多个音频文件（建议使用 10~30 秒干净单声道语音）
- `description`：可选

响应 `{ voice_id }`。**【实测/约束】** 与 Fish 一样不手动设置 Content-Type，交给 fetch 自动补 boundary。

### 4.2 删除：DELETE /v1/voices/{voice_id}

**【官方】** 删除指定音色。

---

## 5. 账户额度：GET /v1/user

**【官方】** `GET https://api.elevenlabs.io/v1/user`，响应中 `subscription` 含：
- `character_count`：已用字符数
- `character_limit`：额度上限
- `tier`：套餐等级

本项目规范化为 `{ used, limit, remaining, unit: 'characters', tier }`，与 Fish 的额度结构统一，供 UI 进度条展示。

---

## 6. 错误码

| 状态码 | 含义 | 本项目提示 |
| --- | --- | --- |
| 401 | Key 无效 | API Key 无效或已过期 |
| 403 | 权限不足（如免费账户请求 wav） | 没有权限访问该资源 |
| 404 | 音色/模型不存在 | 音色或模型不存在 |
| 422 | 参数不合法（文本过长/语速超范围） | 请求参数不合法 |
| 429 | 限流或额度用尽 | 请求过于频繁或额度已用尽，建议切换 Key |
| 5xx | 服务端错误 | 服务暂时不可用 |

---

## 7. 与 Fish Audio 的差异对照

| 维度 | Fish Audio | ElevenLabs |
| --- | --- | --- |
| 认证头 | `Authorization: Bearer` | `xi-api-key` |
| TTS 端点 | `POST /v1/tts`（model 在 header） | `POST /v1/text-to-speech/{voice_id}`（model 在 body） |
| 语速 | `prosody.speed` 0.5~2.0 | `voice_settings.speed` 0.7~1.2 |
| 音色 ID | `reference_id` | path 参数 `voice_id` |
| 我的音色 | `GET /model?self=true` | `GET /v1/voices` 里筛 `category=cloned` |
| 额度 | `GET /wallet/self/api-credit` | `GET /v1/user` → `subscription` |
| 克隆 | `POST /model`（train_mode=fast） | `POST /v1/voices/add`（即时） |

本项目通过 `src/platform-service.js` 统一屏蔽上述差异，上层 IPC 与 UI 无需感知平台。
