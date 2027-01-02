# MOSS API 参考（桌面 TTS 客户端开发用）

> 调研日期：2027-01-02。信息来源：MOSS 官方文档站 `https://platform.moss.cn/docs`（场景指南、接口参考、错误码）。
> 标注约定：**【官方】** = 官方文档明确写明；**【实测/约束】** = 本项目实现时采用的适配策略。

## 0. 通用约定

- Base URL：**【官方】** `https://api.moss.cn`（旧地址在兼容期内仍可用，建议新接入一律用该地址）
- 认证：**【官方】** `Authorization: Bearer <MOSS_API_KEY>`；Key 在 `https://platform.moss.cn/app/api-keys` 创建
- 错误结构：**【官方】** `{"error":{"message","type","param","code"}}`
- 账户余额：**【官方】** 接口参考中**没有**账户余额/用量/额度查询 API，只能在控制台 `https://platform.moss.cn/app/usage` 查看用量与积分余额
- 计费：**【官方】** `moss-tts-2.0-flash-preview` 按输入字符 `¥0.20 / 万字符`（4 积分 / 万字符）；新用户注册赠 30 积分（30 天有效）

---

## 1. 单人语音生成：POST /v1/audio/speech

**【官方】** 完整端点：`POST https://api.moss.cn/v1/audio/speech`

### 1.1 请求体（JSON）

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `model` | string | 是 | 模型 ID，如 `moss-tts-2.0-flash-preview`、`moss-tts-2.0-pro-preview`、`moss-tts-1.5-flash`、`moss-tts-1.0-pro`，也支持日期快照 ID |
| `input` | string | 是 | 待合成文本；支持 `[pause Ns]` 停顿标记（0.1–10.0 秒）与拼音 / IPA 指定读音 |
| `voice_id` | string | 是 | 音色 ID，来自公开音色、私有音色或音色注册接口；**不接受** `voice_url` / `voice_data` / 参考音频 |
| `response_format` | string | 否 | `mp3`（推荐）、`wav`、`flac`、`aac`、`opus`、`pcm`（流式必须） |
| `delivery_method` | string | 否 | `audio`（默认，直接返回音频二进制）或 `url`（返回 JSON 与结果 URL） |
| `language` | string | 否 | 目标发音语言，用英文全称如 `Chinese`、`English`（不支持 `zh`）；`moss-tts-1.0-pro` 不支持；`2.0-pro-preview` 建议显式填写 |
| `stream` | boolean | 否 | 流式开关，本项目未使用 |

**【官方】请求参数表没有 `speed` 字段。** 语气/节奏控制手段为 `[pause Ns]` 停顿标记与 `expected_duration_sec`（`2.0-pro-preview` 不支持后者）。

**【实测/约束】** 本项目 `delivery_method=audio` 直接取二进制；若返回 JSON 则读取 `.url` 二次下载。中文文本且模型支持 `language` 时发送 `language: 'Chinese'`；语速一律由 IPC 层用本地 WSOLA 保音调变速（`src/audio-tempo.js`），UI 显示「MOSS 不支持服务端语速，将用本地保音调变速（音高不变）」。

### 1.2 curl 示例

```bash
curl -X POST "https://api.moss.cn/v1/audio/speech" \
  -H "Authorization: Bearer $MOSS_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "moss-tts-2.0-flash-preview",
    "input": "欢迎使用 MOSS API。[pause 0.8s]现在开始生成语音。",
    "voice_id": "94aa4989-c7e9-5007-ae42-ab401823e6c9",
    "response_format": "mp3",
    "delivery_method": "audio"
  }'
```

`delivery_method=url` 时响应示例：

```json
{
  "id": "...", "object": "audio.speech", "status": "SUCCESS",
  "url": "https://cdn.example.com/out.mp3",
  "response_format": "mp3", "content_type": "audio/mpeg",
  "usage": { "input_characters": 12 }
}
```

### 1.3 默认音色

**【官方】** 文档公开音色示例「暖暖」（中文普通话女声）`6c3152b1-1d4f-4e49-ade3-09f447712fec`；场景页示例音色 `94aa4989-c7e9-5007-ae42-ab401823e6c9`。本项目默认使用「暖暖」，用户可在「音色」下拉框选择公开/私有音色或在「我的音色」选用注册的音色。

---

## 2. 模型列表：GET /v1/models

**【官方】** 返回 `{"object":"list","data":[{"id":"...","object":"model","created":...,"owned_by":"MOSS"}]}`。客户端过滤 `moss-tts-` 前缀作为语音模型，其他失败（非 401/403）时降级内置列表。

---

## 3. 音色管理

### 3.1 查询公开音色：GET /v1/audio/voices/public

**【官方】** `limit`（最大 150，默认 20）、`keyword`、`after`（游标）、以及 `language` 等 7 个维度筛选。响应 `{"object":"list","data":[...],"has_more":bool,"next_cursor":"..."}`。

### 3.2 查询私有音色：GET /v1/audio/voices/private

**【官方】** 只支持 `limit`、`keyword`、`after`。音色字段含 `id` / `voice_id`、`name` / `voice_name`、`status`、`visibility`、`review_status`。本项目用它映射「我的音色」，`status` 为 `active`/`ready`/`trained`/`created` 视为就绪。

**【实测/约束】** 两个接口均按 `has_more` + `next_cursor` 分页拉全（上限 5 页）；遇到 `cursor_invalid` 保留已取数据，401/403 不做静默空列表，而是把错误显示到「我的音色」。

### 3.3 音色注册：POST /v1/audio/voices

**【官方】** multipart/form-data：`audio_sample`（必填，wav/mp3/m4a/flac，≤10 MB、≤30 秒）+ `name`（可选）。不接受 JSON、文件 ID、音频 URL 或 base64。返回 `{"id":"...","object":"audio.voice","name":"...","created_at":...}`。

**【实测/约束】** 客户端一次只接受 1 个参考音频，多选时明确提示；注册成功即返回 `voice_id`，状态记为 `ready`。

### 3.4 删除音色

**【官方】** 当前接口参考**没有删除音色端点**。客户端对 MOSS 隐藏「我的音色」的删除按钮，并在服务层给出到 MOSS 控制台管理的提示。

---

## 4. 额度与错误码

**【官方】** 无账户余额查询接口；`getAccount()` 用 `GET /v1/models` 做 Key 连通性校验，返回 `quotaUnsupported: true` 与控制台查看指引，客户端显示「积分制（控制台查看）」而非报错或 0 额度。

| HTTP | error.code | 客户端提示 |
| --- | --- | --- |
| 400 | `invalid_request_error` / `unsupported_response_format` / `unsupported_feature_for_model` | 请求参数有误 |
| 401 | `authentication_error` | API Key 无效，提示到 `platform.moss.cn/app/api-keys` 重新获取 |
| 402 | `billing_error` / `insufficient_credits` | 积分余额不足，提示到控制台查看充值 |
| 403 | `permission_error` / `safety_guardrail_blocked` | 权限不足或安全策略拦截 |
| 404 | `voice_not_found` | 音色不存在，提示刷新「我的音色」重新选择 |
| 429 | `rate_limit_exceeded` / `concurrency_limit_exceeded` | 请求频率或并发超限（官方限制：RPM 70、RPD 30,000、并发 4） |
| 500/502/503/504 | `internal` / `upstream` / `service` / `timeout` | 服务端暂时不可用或超时 |

请求限制：**【官方】** 除 MOSS-Live-1.0 和 Nex-N2.6 外，同一用户的模型接口共享 RPM 70、RPD 30,000；`moss-tts-2.0-flash-preview` 单用户并发上限 4。
