# Fish Audio API 参考（桌面 TTS 客户端开发用）

> 调研日期：2026-12-05。信息来源：官方文档站 `https://docs.fish.audio`（通过 WebSearch 检索其页面摘要）。
> 标注约定：**【官方】** = 官方文档明确写明；**【推断/待验证】** = 文档未直接说明或不同页面存在版本差异，需要以实测或 `https://api.fish.audio/openapi.json` 为准（该 OpenAPI 地址本身为官方提供）。

## 0. 通用约定

- Base URL：**【官方】** `https://api.fish.audio`；WebSocket：`wss://api.fish.audio`。
- 认证：**【官方】** 所有接口使用 `Authorization: Bearer <API_KEY>`。API Key 在 **fish.audio/app/api-keys** 创建，仅显示一次；有效 Key 以 `sk-fish-` 开头。
- Key 类型与控制台（2027-01 核对）：**【官方】**
  - 两类 API Key：`scoped`（推荐，显式 scope，可设 USD 消费上限，可签发 `ek-fish-` 一次性令牌）与 `classic`（默认除 `tokens:mint`、`audit_log:read` 外全部 scope）；一次性临时令牌 `ek-fish-` 由后端用带 `tokens:mint` 的 scoped key 调 `POST /v1/auth/tokens` 铸造。
  - `fish.audio/app/api-keys` 可提供 Classic 与全部 Scoped scope（含 `tts:write`）；`fish.ai/app/api-keys`（Voice Agents 控制台）只提供 agents/models/billing/audit-log scope，**不含语音 scope**，在此创建的 Key 调 TTS 会返回 403 `insufficient_scope`（`x-fish-required-scope: tts:write`）。
  - 管理 Key / 其他平台 Key（如 `sk-api-` 前缀）不是 Fish Audio API Key，调用 `api.fish.audio` 会返回 401 `invalid_api_key`（`x-fish-error-code: invalid_api_key`），`GET /apikey/self` 返回 `This endpoint requires a Fish Audio API key.`。
  - **校验 Key 请用 `GET /apikey/self`**（无需额外 scope，返回 `key_type`、`effective_scopes` 与消费上限状态）；不要用公开的 `GET /model` 测活，无效 Key 在那里会被当成「未提供 Key」仍返回 200。
- 官方提供机器可读契约 `https://api.fish.audio/openapi.json`，建议实现时以它校验收尾细节。**【官方】**
- 音频生成按输入文本的 UTF-8 字节数计费（TTS）；并发限制按套餐：Starter（付费 < $100）5 并发，Elevated（≥ $100）15，High Volume（≥ $1,000）50。**【官方】**

---

## 1. TTS 接口：POST /v1/tts

**【官方】** 完整端点：`POST https://api.fish.audio/v1/tts`。

### 1.1 请求头

| Header | 值 | 说明 |
| --- | --- | --- |
| `Authorization` | `Bearer <API_KEY>` | 必填 |
| `Content-Type` | `application/json` 或 `application/msgpack` | **【官方】** 该端点只接受这两种；直接内联参考音频（zero-shot）需用 MessagePack 序列化请求体 |
| `model` | 如 `s3-pro`、`s3-pro-free`、`s2.1-pro`、`drama-3` | **【官方】** 选择模型；可用值见下节。**【推断/待验证】** 不同文档页对“缺省时回退到哪个模型”说法不一（TTS API 参考页写回退 `s3-pro`，Models/WSS 页写 `s2.1-pro`），因此务必显式发送 `model` 头 |

### 1.2 请求体参数（JSON）

以下均来自官方 API 参考页 / SDK 文档。**【官方】**

| 字段 | 类型 | 默认值/范围 | 说明 |
| --- | --- | --- | --- |
| `text` | string | 必填 | 待合成文本。多说话人时用 `<\|speaker:0\|>`、`<\|speaker:1\|>` 等标签标记说话人 |
| `reference_id` | string 或 string[] | - | 音色模型 ID（即 Voice Library 中模型的 `_id`）。多说话人传 ID 数组 |
| `references` | array / 二维数组 | - | zero-shot 克隆：`[{audio, text}]`（audio 为音频字节，需 MessagePack）；多说话人时每个说话人一组 |
| `prosody` | object | - | `{speed, volume, normalize_loudness}`。`speed` 0.5–2.0（默认 1.0）；`volume` -20–20 dB（默认 0）；`normalize_loudness` 仅 S2 系列支持。**【实测】** `s3-pro-free` 拒绝 `prosody.speed`（HTTP 400），需本地变速或换付费模型 |
| `temperature` | number | 0.7 | 采样温度 |
| `top_p` | number | 0.7 | 核采样 |
| `format` | enum | `mp3` | `mp3` / `wav` / `pcm` / `opus` |
| `sample_rate` | integer | 按格式 | 见 1.4 |
| `mp3_bitrate` | integer | 128 | kbps，可用 64/128/192 |
| `opus_bitrate` | integer | -1000 | bps：-1000（自动）、24000、32000、48000、64000 |
| `latency` | enum | `balanced` | `normal` / `balanced` / `low`；`low` 在 `s3-pro-free` 上按 `balanced` 运行（不报错） |
| `chunk_length` | integer | 300 | 文本分块长度；**【官方】** s3-pro 上服务会自动管理 chunk_length/temperature/top_p，传值接受但不改变输出 |
| `normalize` | boolean | true | 文本归一化 |
| `language` | string | - | BCP-47 标签（如 `es-MX`），只影响数字/日期/单位的读法，不改变音色；不传则自动检测 |
| `max_new_tokens` | integer | 1024 | - |
| `repetition_penalty` | number | 1.2 | - |
| `min_chunk_length` | integer | 50 | - |
| `condition_on_previous_chunks` | boolean | true | - |
| `early_stop_threshold` | number | 1 | - |
| `features` | array | [] | - |
| `pronunciation_dictionary` | array | [] | `[{id, version}]` |

> **【推断/待验证】** 部分 SDK 文档提到顶层 `speed` 参数（等价于 `prosody.speed`），原始 REST 建议统一用 `prosody.speed`。

### 1.3 curl 示例与响应

```bash
curl --request POST https://api.fish.audio/v1/tts \
  --header "Authorization: Bearer $FISH_API_KEY" \
  --header "Content-Type: application/json" \
  --header "model: s3-pro" \
  --data '{
    "text": "Hello! Welcome to Fish Audio.",
    "reference_id": "9a9cf47702da476aa4629e2506d4a857",
    "format": "mp3",
    "prosody": { "speed": 1.2, "volume": 0 }
  }' \
  --output out.mp3
```

> **【实测】** `s3-pro-free` 发送 `prosody.speed` 会返回 400（`Model s3-pro-free does not support custom prosody speed control`）。免费档如需变速，应在客户端对合成结果做保音调时间伸缩（本项目用 WSOLA 实现），或改用付费模型。

多说话人示例：**【官方】**

```bash
curl --request POST https://api.fish.audio/v1/tts \
  --header "Authorization: Bearer $FISH_API_KEY" \
  --header "Content-Type: application/json" \
  --header "model: s3-pro" \
  --data '{
    "text": "<|speaker:0|>Good morning!<|speaker:1|>Good morning! How are you?",
    "reference_id": ["speaker-0-id", "speaker-1-id"],
    "format": "mp3"
  }' --output dialogue.mp3
```

**成功响应：二进制音频流，不是 JSON。** **【官方】** Content-Type 随 format 变化（如 `audio/mpeg`、`audio/wav`），直接写文件即可。官方 API 参考页展示的 `{ "status": 123, "message": "", "reason": "" }` 是文档生成器的占位示意，**不是真实成功响应**；真实错误 JSON 见第 5 节。

### 1.4 支持的音频格式（官方原文要点）

- `wav` / `pcm`：采样率 8kHz、16kHz、24kHz、32kHz、44.1kHz；默认 44.1kHz、16-bit、单声道。
- `mp3`：采样率 32kHz、44.1kHz（默认 44.1kHz，单声道）；码率 64/128（默认）/192 kbps。
- `opus`：48kHz（默认，单声道）；码率 -1000（自动）/24/32（默认）/48/64 kbps。

---

## 2. 模型接口与模型选择

### 2.1 模型列表的实际情况

**【官方】** 官方 API 参考中没有名为 `GET /v1/models` 的“TTS 模型列表”端点。官方的 `List Models` 端点是 `GET /model`，返回的是**音色模型（voice model）**列表（见第 3 节）。TTS 后端模型（s3-pro 等）通过 `model` 请求头选择，列表以文档形式给出；机器可读清单可从 `https://api.fish.audio/openapi.json` 获取。**【推断/待验证】** 若代码里调用 `/v1/models`，很可能得到 404，不要依赖它。

### 2.2 可选 TTS 模型（官方）

| 模型 ID | 状态与用途 |
| --- | --- |
| `s3-pro` | 推荐，最新一代，68 种语言，支持多说话人；$15.00 / M UTF-8 字节 |
| `s3-pro-free` | 与 s3-pro 同模型，$0（fair-use 限制），用于测试/原型/开发；无 TTFA/DPA/ZDR 保证；**【实测】** 拒绝 `prosody.speed`（400），`latency: "low"` 按 `balanced` 运行 |
| `drama-3` | 表现力导演型，支持声音/停顿/成对作用域标签；$50.00 / M UTF-8 字节（2026-12-14 前促销 $10） |
| `s2.1-pro` | Legacy，$15.00 / M UTF-8 字节，83 种语言 |
| `s2.1-pro-free` | **已弃用**，请求会被路由到 `s3-pro-free` 且仍免费；应改用 `s3-pro-free` |
| `s2-pro` | Legacy 开源 S2 模型，$15.00 / M UTF-8 字节 |
| `s1` | 已弃用，2026-12-31 退役，之后请求由 `s3-pro` 承接 |

`s3-pro-free` 与 `s2.1-pro-free` 的区别（官方 Changelog）：前者是 S3 Pro 的免费层（2026-12-02 起取代后者）；后者是旧名，仅被兼容路由，功能/端点相同但应视为过时。**【官方】**

---

## 3. 音色/声音列表接口

### 3.1 列表：GET /model

**【官方】**

```bash
curl --request GET 'https://api.fish.audio/model?page_size=10&page_number=1&sort_by=score' \
  --header "Authorization: Bearer $FISH_API_KEY"
```

查询参数（官方）：`page_size`（默认 10）、`page_number`、`title`、`tag`、`self`（默认 false，true 表示只返回当前工作空间拥有的模型）、`author_id`、`language`、`title_language`、`visibility`（public/unlist/private，仅 self=true 时有效）、`licensed`、`sort_by`（score/task_count/created_at）。

返回示例（字段取自官方 response schema，示例值为占位）：

```json
{
  "total": 123,
  "items": [
    {
      "_id": "9a9cf47702da476aa4629e2506d4a857",
      "type": "tts",
      "title": "Voice:Sarah",
      "state": "created",
      "visibility": "public",
      "tags": ["female", "english"],
      "created_at": "2023-11-07T05:31:56Z",
      "updated_at": "2023-11-07T05:31:56Z",
      "author": { "_id": "", "nickname": "Sarah", "avatar": "" },
      "description": "",
      "cover_image": "",
      "train_mode": "full",
      "samples": [],
      "languages": ["en"],
      "like_count": 123,
      "task_count": 123,
      "liked": false,
      "marked": false
    }
  ],
  "max_offset": 123,
  "accessible_upper_bound": 123,
  "window_limited": false,
  "total_is_exact": true,
  "has_more": true
}
```

> 官方完整 schema 还包含 `quality`、`licensed`、`pvc_*`、`dmca_taken_down` 等字段；此处为精简示例。**【官方】**

### 3.2 详情：GET /model/{id}

**【官方】**

```bash
curl --request GET https://api.fish.audio/model/9a9cf47702da476aa4629e2506d4a857 \
  --header "Authorization: Bearer $FISH_API_KEY"
```

返回单个 `ModelEntity` JSON 对象，字段同上（去掉分页外层）。一个未知 ID 返回 404；但在 `/v1/tts` 中把未知 `reference_id` 传给 TTS 会返回 **400**。**【官方】**

### 3.3 reference_id 获取方式

**【官方】** `reference_id` 就是音色模型的 `_id`：从 `GET /model`（不加 `self` 搜公共音色库，加 `self=true` 只看自己的）或 `GET /model/{id}` 拿到 `items[]._id`，直接填入 TTS 请求。也可通过 `POST /model` 克隆音色后获取新模型 ID。**【官方】**

---

## 4. 账户信息接口

**【官方】** 官方 API 参考中有 `Get API Credit`：`GET https://api.fish.audio/wallet/self/api-credit`（路径参数 `user_id` 默认 `self`；可选查询参数 `check_free_credit`、`team_id`）。

```bash
curl --request GET https://api.fish.audio/wallet/self/api-credit \
  --header "Authorization: Bearer $FISH_API_KEY"
```

返回示例（字段来自官方 schema）：

```json
{
  "_id": "",
  "user_id": "",
  "credit": "12.50",
  "cumulative_top_up": "20.00",
  "created_at": "2023-11-07T05:31:56Z",
  "updated_at": "2023-11-07T05:31:56Z",
  "has_phone_sha256": true,
  "has_free_credit": true
}
```

> **【推断/待验证】** 任务中提到的 `/v1/me` 在官方文档检索中未找到对应端点；不要假设它存在。校验 API Key 是否有效的官方推荐做法就是调用上述余额接口（SDK 中 `account.get_credits()` / `user.get_api_credit()`）。**【官方】**

---

## 5. 错误码与错误处理

错误响应 JSON 形态：**【官方】**

```json
{ "message": "Invalid Token", "status": 401 }
```

| 状态码 | 含义与处理 |
| --- | --- |
| 400 | 请求参数无效，或 `reference_id`/音色不存在；修正请求（TTS 未知音色是 400，而非 404） |
| 401 | API Key 无效或缺失；检查 `Authorization: Bearer ...` |
| 402 | 调用的模型无可用余额；余额为 0 时改用 `s3-pro-free` |
| 403 | Key 无权访问该资源 |
| 404 | 资源不存在，如 `GET /model/{id}` 的 ID 错误 |
| 413 | 请求体过大 |
| 415 | Content-Type 不支持（TTS 需 JSON/MessagePack；`/model` 上传需 multipart/form-data） |
| 422 | 查询参数/表单字段无效（如 `GET /model?page_size=0`）；可能附带 `errors: [{field, in, code, message}]` |
| 429 | 请求过多/达到并发上限（无 Retry-After 头），指数退避重试 |
| 5xx | 服务端错误，指数退避重试；持续失败联系支持 |

**【官方】** 只有 429 和 5xx 建议重试；其他 4xx 不重试。网络边缘层返回的 413/5xx、部分 415 可能是纯文本，解析前先检查 `Content-Type`。

---

## 6. WebSocket / SSE 流式接口

### 6.1 端点

**【官方】**

- `wss://api.fish.audio/v1/tts/live`：文本流式输入、音频流式输出，无时间戳。
- `wss://api.fish.audio/v1/tts/live/with-timestamp`：同上，附带词级时间戳。
- `POST https://api.fish.audio/v1/tts/stream/with-timestamp`：一次性提交全文， SSE 流式返回音频+时间戳。

WS 使用 **MessagePack 二进制帧**，握手需 `Authorization: Bearer <API_KEY>` 和 `model` 头（浏览器无法自定义 WS 头时，可用一次性 `ek-fish-` token 并传子协议 `["bearer", token]`；桌面客户端可直连并设置头）。**【官方】**

### 6.2 消息流（官方）

发送：

```json
{"event": "start", "request": {"text": "", "format": "mp3", "chunk_length": 300, "reference_id": "9a9cf47702da476aa4629e2506d4a857", "latency": "normal"}}
{"event": "text", "text": "Hello, this is streaming text. "}
{"event": "flush"}
{"event": "stop"}
```

接收：

```json
{"event": "audio", "audio": "<base64 表示的二进制音频>"}
{"event": "finish", "reason": "stop", "time": 5460}
```

错误：`{"event": "error", "error": "Reference not found"}`；带时间戳版本 audio 事件还含 `content`、`alignment.segments`、`chunk_seq`、`chunk_audio_offset_sec` 等。只有 `finish.reason == "stop"` 表示成功；会话结束后可在同一 socket 发新的 `start`，不再用时用 close code 1000。**【官方】**

### 6.3 SSE curl 示例（带时间戳）

**【官方】** 原生 WS + MessagePack 无法用简单 curl 演示，下面给出同类 SSE 端点的真实 curl；WS 需用 WebSocket 客户端（Python `websockets` + `ormsgpack`）：

```bash
curl --no-buffer --request POST https://api.fish.audio/v1/tts/stream/with-timestamp \
  --header "Authorization: Bearer $FISH_API_KEY" \
  --header "Content-Type: application/json" \
  --header "model: s3-pro-free" \
  --data '{"text":"Hello! Welcome to Fish Audio.","format":"opus","latency":"balanced"}'
```

SSE `data:` 行的 JSON 示例：**【官方】**

```json
{
  "audio_base64": "SUQzBAAAAAAA...",
  "content": "Hello world",
  "chunk_seq": 0,
  "chunk_audio_offset_sec": 0.0,
  "alignment": {
    "audio_duration": 0.86,
    "segments": [
      {"text": "Hello", "start": 0, "end": 0.42},
      {"text": "world", "start": 0.42, "end": 0.86}
    ]
  }
}
```

同一 `chunk_seq` 的 `alignment` 是“最新快照”，需替换而非追加；`audio_base64` 按到达顺序拼接。**【官方】**

### 6.4 桌面客户端是否值得支持

**【推断/建议，非官方结论】**

- 普通“输入文本 → 播放/导出音频”场景：优先 `POST /v1/tts`，实现最简单，避免 WS 会话状态管理。
- 长文本快速起播：`POST /v1/tts` 配合 HTTP 流式读取即可（curl `--no-buffer` 所示），无需 WS；需要字幕/对齐时改用 SSE 端点。
- 只有“LLM token 逐字产出并即时朗读”的语音助手场景才值得上 WS：它支持边发文本边收音频，延迟最低（官方给出的 latency 参考：normal ≈ 500ms、balanced ≈ 300ms，低延迟模式服务端 TTFA 约 40ms）。
- 成本：WS 需要 MessagePack 编解码、事件状态机和断线重连处理；桌面端可设置自定义头，比浏览器少一层限制，但复杂度仍明显高于 HTTP。建议二期迭代再做。

---

## 7. 给实现者的最小落地建议

1. 默认 `model: s3-pro-free`（免费）并允许用户在设置里切到 `s3-pro`；发请求时始终显式带 `model` 头。
2. 音色列表用 `GET /model?self=true&page_size=50`，把 `items[]._id` 作为 `reference_id` 缓存。
3. 启动/设置页用 `GET /wallet/self/api-credit` 验证 Key 和余额；402 时提示切换免费模型。
4. 错误处理按第 5 节；429/5xx 做指数退避，其余 4xx 直接提示用户修正。
5. 音频写文件/播放前检查 `Content-Type`；错误响应是 JSON，成功响应是二进制音频，不要混用解析逻辑。

---

## 8. 音色克隆（Voice Cloning）

> 补充调研日期：2026-12-05。来源：官方 `Voice Cloning`、`Create Model`、`Manage Voices` 页面。

### 8.1 两种克隆路径的取舍

| 路径 | 做法 | 适用 | 本项目选择 |
| --- | --- | --- | --- |
| One-shot（即时） | TTS 请求里带 `references`（原始音频字节 + 精确逐字稿），需 MessagePack 编码内联音频 | 一次性/实验性克隆，不留存 | ❌ 需额外依赖，每次合成都重传音频 |
| Persistent（持久化） | `POST /model` 上传音频创建音色模型，拿到 `_id` 作为 `reference_id` 复用 | 反复使用的专属音色 | ✅ 用 `multipart/form-data`，Node 原生 FormData/Blob 即可 |

### 8.2 创建音色模型：POST /model

**【官方】** `train_mode=fast` 的含义是 "model instantly available after creation"（创建后立即可用），所以无需等待异步训练即可合成。

```bash
curl --request POST https://api.fish.audio/model \
  --header "Authorization: Bearer $FISH_API_KEY" \
  --form type=tts \
  --form title="My Voice" \
  --form train_mode=fast \
  --form visibility=private \
  --form "description=中文男声，沉稳清晰" \
  --form "texts=这是参考音频的逐字稿内容" \
  --form voices=@sample.wav
```

**注意**：该端点上传文件，必须用 `multipart/form-data`，让 HTTP 客户端自动生成 boundary，**不要手动设置 Content-Type**。

表单字段（【官方】Create Model）：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `type` | string | ✅ | 固定 `tts`（语音合成音色） |
| `title` | string | ✅ | 音色名称 |
| `train_mode` | string | ✅ | `fast` = 即时可用 |
| `voices` | file[] | ✅ | 参考音频，1~20 个文件 |
| `visibility` | enum | - | `private`（默认）/ `unlist` / `public`；public 请求会被降级为 private，需走 web 发布流程 |
| `description` | string | - | 描述 |
| `texts` | string[] | - | 与 voices 一一对应的逐字稿；**不传则服务端自动 ASR**；最多 20 条 |
| `cover_image` | file | - | 封面图，public 时必填 |
| `enhance_audio_quality` | bool | - | 默认 true |
| `generate_sample` | bool | - | 是否生成试听样本，默认 false |

成功响应（201）关键字段：`{ "_id": "...", "title": "...", "state": "created", "train_mode": "fast", ... }`。`_id` 就是后续 TTS 用的 `reference_id`。

### 8.3 音频样本质量要求

**【官方】** 干净、单声道、单说话人效果最佳；短片段可用于快速克隆。cookbook 建议给 10–30 秒清晰语音，逐字稿要与音频完全一致（含标点）以获得最佳韵律。

### 8.4 管理音色

```bash
# 列出我的音色（含克隆生成的）
curl "https://api.fish.audio/model?self=true&page_size=50&page_number=1" \
  --header "Authorization: Bearer $FISH_API_KEY"

# 查询单个音色状态
curl https://api.fish.audio/model/YOUR_VOICE_ID \
  --header "Authorization: Bearer $FISH_API_KEY"

# 删除音色
curl --request DELETE https://api.fish.audio/model/YOUR_VOICE_ID \
  --header "Authorization: Bearer $FISH_API_KEY"
```

返回列表结构：`{ "total": 42, "items": [ { "_id", "title", "state", "visibility", ... } ], "has_more": true }`。

`state` 取值（**【推断/待验证】** 不同页面措辞不一）：`created` / `training` / `trained` / `ready` / `failed`。本项目将 `created`、`trained`、`ready` 都视为「就绪」。

### 8.5 错误码补充

| 状态码 | 克隆场景含义 |
| --- | --- |
| 400 | 缺少必填字段（type/title/train_mode/voices），或 `texts` 数量不匹配 |
| 413 | 上传文件过大 |
| 415 | Content-Type 不支持 |
| 422 | 音频参数不合法（如 `page_size=0` 这类校验错误） |

### 8.6 本项目实现要点

- 文件在**渲染进程通过 Electron dialog 选择**，路径传主进程；音频字节由主进程用 `fs.readFileSync` 读入 FormData，避免渲染进程接触文件系统。
- 本地预校验：扩展名白名单（wav/mp3/m4a/ogg/flac/aac）、单文件 ≤ 50MB、最多 20 个，减少无谓上传。
- `texts` 由 UI 的多行文本框按行拆分，一行对应一个音频文件；留空则由服务端 ASR。
- 创建后调用 `GET /model/{id}` 做一次轻量状态确认，但**查询失败不影响克隆结果**（不阻塞用户）。
- 克隆成功后自动刷新音色下拉框并选中新音色；设置抽屉「我的音色」可查看状态与删除。
