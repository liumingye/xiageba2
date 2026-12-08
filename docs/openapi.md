# 开放 API 文档（/api/open/**）

> 本文件是开放 API 的**自包含**说明，AI / 脚本无需读源码即可调用。
> 机器可读版本见 [`openapi.json`](./openapi.json)（OpenAPI 3.1）。

---

## 0. 速览

| # | 方法 | 路径 | 用途 | 响应类型 |
|---|---|---|---|---|
| 1 | `POST` | `/api/open/source` | 批量新增资源 | JSON |
| 2 | `GET` | `/api/open/source/search` | 搜索资源 | JSON（分页信封） |
| 3 | `POST` | `/api/open/music` | 新增音乐 | JSON |
| 4 | `GET` | `/api/open/music/search` | 搜索音乐 | JSON（分页信封） |
| 5 | `GET` | `/api/open/web-search` | 聚合全网搜索 | **SSE 流** |
| 6 | `POST` | `/api/open/source/geturl` | 分享链接 → 可下载直链 | JSON |
| 7 | `GET` | `/api/open/source/tree` | 分享链接 → 目录树文本 | JSON |
| 8 | `POST` | `/api/open/source/check` | 批量检测链接有效性 | JSON |
| 9 | `POST` | `/api/open/rebuild-search` | 触发全文索引重建 | JSON |
| 10 | `GET` | `/api/open/rebuild-status` | 查询重建进度 | JSON |

---

## 1. 鉴权

所有 `/api/open/**` 请求必须带 API Token：

```http
Authorization: Bearer <API_TOKEN>
```

- `Bearer` **大小写不敏感**（`bearer` / `BEARER` 均可），前后允许空白。
- Token 由站长在后台「安全配置 → 开放 API」生成，存于 `Config` 表 `api_token` 键。
- **Token 留空 = 开放 API 整体关闭**，所有请求返回 `403`。

| 情况 | 状态码 | `message` | 额外响应头 |
|---|---|---|---|
| 站点未配置 Token | `403` | 开放 API 未启用：请先在后台「安全配置」中生成 API Token | — |
| 未带 `Authorization` | `401` | 缺少 API Token | `WWW-Authenticate: Bearer` |
| Token 不匹配 | `401` | API Token 无效 | `WWW-Authenticate: Bearer` |

### 重要限制

- **无速率限制**。`/api/open/**` 未登记任何限流规则，调用方自行控制频率。
- **无人机验证**。Token 本身就是准入凭证。
- Token 等价于「全站数据读写 + 不限次网盘转存」。**泄露后请立即在后台重新生成**。禁止放进前端代码或公开仓库。

---

## 2. 通用约定

### 2.1 错误响应体

所有非 2xx 响应为 h3 标准错误体（JSON）：

```json
{
  "statusCode": 404,
  "statusMessage": "Not Found",
  "message": "文件不存在或已被删除",
  "data": { "…": "部分接口在 data 里带结构化补充信息，见各接口说明" }
}
```

**判定成功请以 HTTP 状态码为准**，不要只看 `message`。`message` 是中文人类可读文案，可能调整。

### 2.2 分页信封

接口 #2、#4 返回统一分页结构：

```json
{
  "data": [ /* 当前页数据 */ ],
  "total": 137,        // 总条数
  "page": 2,           // 当前页码，从 1 开始
  "pageSize": 20,      // 每页条数
  "totalPages": 7      // Math.ceil(total / pageSize)
}
```

分页查询参数（两个搜索接口通用）：

| 参数 | 类型 | 默认 | 约束 |
|---|---|---|---|
| `page` | int | `1` | ≥ 1，非法值回退到 1 |
| `pageSize` | int | `20` | `[1, 50]`，超出 50 静默截到 50 |

### 2.3 数据模型

**Source（资源）** — 搜索结果 / 新增后的记录形态：

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | cuid(2)，24 位字母数字 |
| `cid` | int \| null | 分类 ID |
| `title` | string | 资源名称 |
| `url` | string | 分享链接（**明文**） |
| `description` | string | 描述，无则 `""` |
| `menu` | string | 目录树文本（换行分隔），无则 `""` |
| `isSelf` | boolean | 是否自有文件（`true` 时 `geturl` 直接返回原链接，不转存） |
| `status` | int | `1` 启用 / `0` 停用 |
| `createdAt` | string | ISO 8601 时间戳 |

**Music（音乐）** — `POST /api/open/music` 返回完整记录；`GET /api/open/music/search` 返回下列字段：

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | cuid(2)，24 位 |
| `title` | string | 歌名 |
| `artist` | string | 歌手 |
| `album` | string | 专辑，无则 `""` |
| `cover` | string | 封面图 URL，无则 `""` |
| `lyrics` | string \| null | 歌词全文 |
| `playUrl` | string | 播放地址，无则 `""` |
| `downloads` | array | 下载项数组，默认 `[]` |
| `viewCount` | int | 浏览量 |
| `status` | int | `1` 启用 / `0` 停用 |
| `createdAt` | string | ISO 8601 时间戳 |
| `updatedAt` | string \| null | 仅 `POST /api/open/music` 的返回包含 |

> 开放 API 的两个搜索接口**只返回 `status = 1`（启用）的数据**。后台接口不过滤，开放接口过滤。

### 2.4 支持的网盘类型

`quark`（夸克）、`uc`、`baidu`（百度）、`xunlei`（迅雷）、`guangya`（光鸭）、`c139`（139 云盘）、`unknown`（无法识别）。

链接无法识别为上述任一类型时，接口返回 `400 不支持的该网盘类型`。

### 2.5 URL 参数一律明文

`geturl` / `tree` / `check` 三个接口的 `url` **必须传明文分享链接**：

```
✅ https://pan.quark.cn/s/abc123def?pwd=xyzw
❌ <AES 密文串>   → 400 url 必须是 http(s) 开头的明文分享链接
```

站内前端传的是站点 AES 密文，开放 API 不接受 —— 调用方拿不到站点密钥。

---

## 3. 接口详情

### 3.1 `POST /api/open/source` — 批量新增资源

请求体（`application/json`）：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `title` | string | ✅ | 资源名称，去首尾空白后不能为空 |
| `urls` | string[] | ✅ | 分享链接数组。自动 `trim`、去空、**去重**；去重后为空则 400 |
| `cid` | int | — | 分类 ID，非数字按 `null` 处理 |
| `description` | string | — | 默认 `""` |
| `menu` | string | — | 目录树文本，默认 `""` |
| `isSelf` | boolean | — | 默认 `false` |
| `force` | boolean | — | 重复时**强制插入新记录**（允许同 URL 多条） |
| `updateExisting` | boolean | — | 重复时**覆盖已有记录**的 title/cid/description/menu/isSelf |
| `skipDuplicates` | boolean | — | 重复时**跳过**，计入 `duplicate` |

**重复处理三选一**（`force` / `updateExisting` / `skipDuplicates` 都不传且存在重复时 → `409`）：

```json
{
  "statusCode": 409,
  "message": "2 个资源地址已存在",
  "data": {
    "duplicates": [
      { "id": "clx…", "title": "已有资源", "url": "https://pan.quark.cn/s/abc" }
    ]
  }
}
```

收到 409 后，带上 `updateExisting` 或 `skipDuplicates` 重发即可。

成功响应 `200`：

```json
{
  "success": true,
  "inserted": 3,
  "updated": 1,
  "duplicate": 0,
  "failed": 0,
  "errors": []
}
```

| 字段 | 说明 |
|---|---|
| `inserted` | 新插入条数 |
| `updated` | 被 `updateExisting` 覆盖的条数 |
| `duplicate` | 被跳过的重复条数 |
| `failed` | 写入失败条数，**与 `errors.length` 一致** |
| `errors` | `[{ "url": "…", "reason": "…" }]`，`reason` 是可直接展示的中文原因，不含连接信息与堆栈 |

> ⚠️ 这是**部分成功**语义：`failed > 0` 时 HTTP 仍是 `200`，必须检查 `failed` / `errors`。

```bash
curl -X POST "$BASE/api/open/source" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "title": "周杰伦精选 FLAC",
    "cid": 3,
    "urls": [
      "https://pan.quark.cn/s/abc123?pwd=xyzw",
      "https://pan.baidu.com/s/1def456?pwd=9876"
    ],
    "skipDuplicates": true
  }'
```

错误：`400 资源名称不能为空` / `400 资源地址不能为空` / `409`（见上）。

---

### 3.2 `GET /api/open/source/search` — 搜索资源

查询参数：

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `q` | string | ✅ | 关键词，**上限 200 字符**（支持整条 URL / 24 位 ID 精准匹配） |
| `page` | int | — | 默认 1 |
| `pageSize` | int | — | 默认 20，上限 50 |
| `cid` | int | — | 按分类过滤；`0` / 非法值视为不过滤 |

**三种检索路径自动判定**（无需指定）：

1. `q` 以 `http(s)://` 开头 → **URL 精准匹配**（`url = q`）
2. `q` 是 24 位字母数字 → **ID 精准匹配**
3. 其余 → **分词 + PostgreSQL 全文检索**（jieba 分词，`simple` 词典）

排序：精准匹配按 `createdAt DESC, id ASC`；全文检索按 `ts_rank_cd` 相关度。

响应：`200` + 分页信封，`data[]` 为 [Source](#23-数据模型) 结构。

```bash
curl -G "$BASE/api/open/source/search" \
  -H "Authorization: Bearer $TOKEN" \
  --data-urlencode "q=周杰伦 无损" \
  --data-urlencode "page=1" \
  --data-urlencode "pageSize=10" \
  --data-urlencode "cid=3"
```

错误：`400 缺少搜索关键词 q` / `400 搜索关键词最多 200 个字符`。

---

### 3.3 `POST /api/open/music` — 新增音乐

请求体：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `title` | string | ✅ | 歌名，必须是 string 且去空白后非空 |
| `artist` | string | ✅ | 歌手，同上 |
| `album` | string | — | 默认 `""` |
| `cover` | string | — | 封面 URL，默认 `""` |
| `lyrics` | string | — | 歌词，默认 `""` |
| `playUrl` | string | — | 播放地址，默认 `""` |
| `downloads` | array | — | 下载项数组，默认 `[]`；**传了但不是数组 → 400** |

成功响应 `200`：完整 Music 记录（含 `id`、`viewCount: 0`、`status: 1`、`createdAt`、`updatedAt`）。

记录与全文索引在**同一事务**写入，不会出现「详情能查到但搜不到」的半成品。

```bash
curl -X POST "$BASE/api/open/music" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "title": "七里香",
    "artist": "周杰伦",
    "album": "叶惠美",
    "cover": "https://example.com/cover.jpg",
    "playUrl": "https://example.com/play.mp3",
    "downloads": [{ "name": "七里香.flac", "url": "https://example.com/1.flac" }]
  }'
```

错误：`400 歌名不能为空` / `400 歌手不能为空` / `400 下载列表格式错误`。

---

### 3.4 `GET /api/open/music/search` — 搜索音乐

查询参数：

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `q` | string | ✅ | 关键词，**上限 64 字符** |
| `page` | int | — | 默认 1 |
| `pageSize` | int | — | 默认 20，上限 50 |

检索：jieba 分词后用 `|`（OR）拼成 `to_tsquery('simple', …)` 宽泛匹配，按 `ts_rank_cd DESC, createdAt DESC` 排序。
**分词结果为空时直接返回空集**（`{ data: [], total: 0, page, pageSize, totalPages: 0 }`），不是错误。

响应：`200` + 分页信封，`data[]` 为 [Music](#23-数据模型) 结构（含 `lyrics`、`playUrl`、`downloads` 等宽列）。

```bash
curl -G "$BASE/api/open/music/search" \
  -H "Authorization: Bearer $TOKEN" \
  --data-urlencode "q=七里香" \
  --data-urlencode "pageSize=5"
```

错误：`400 缺少搜索关键词 q` / `400 搜索关键词最多 64 个字符`。

---

### 3.5 `GET /api/open/web-search` — 聚合全网搜索（SSE）

聚合多个第三方搜索源，**边搜边推**。响应是 `text/event-stream`，不是 JSON。

查询参数：

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `q` | string | ✅ | 关键词。内部会**剔除所有双引号**后使用（防止破坏上游查询语法），实际关键词以 `start` 帧为准 |

响应头：`Content-Type: text/event-stream`、`Cache-Control: no-cache`、`Connection: keep-alive`，状态码恒为 `200`。

**帧格式**（每帧一行 `data: <JSON>`，后跟空行）：

| `type` | 载荷 | 含义 |
|---|---|---|
| `start` | `{ "type": "start", "keyword": "实际关键词" }` | 流开始，**总是第一帧** |
| `result` | `{ "type": "result", "data": { … } }` | 单条结果，**每条一帧**，多帧连续到达 |
| `done` | `{ "type": "done", "count": 42 }` | 全部完成，`count` 为搜索源返回的总数 |
| `error` | `{ "type": "error", "message": "…" }` | 出错，**之后流立即关闭** |

`data` 字段（`result` 帧）：

| 字段 | 类型 | 说明 |
|---|---|---|
| `title` | string | 结果标题 |
| `url` | string | 分享链接，**已解密为明文** |
| `image` | string? | 封面图，可能缺省 |
| `source` | string | 来源标识 |
| `type` | string | 结果类型 / 网盘类型 |

**关键行为**：

- `q` 缺失 / 空白 → `400`（此时还没开始流式，标准 JSON 错误体）。
- 关键词超 **100 字符** → **HTTP 仍是 200**，先发 `start` 帧，再发 `error` 帧后关闭流。
  原因：SSE 客户端拿不到非 200 的错误详情，所以超长错误必须走流内 `error` 帧。
- 标题命中站点配置的过滤词的结果会被**静默丢弃**，不产生 `result` 帧。
- `done` 保证在所有 `result` 帧之后（服务端会等异步后处理全部收齐再发）。

```bash
# 流式读取
curl -N -G "$BASE/api/open/web-search" \
  -H "Authorization: Bearer $TOKEN" \
  --data-urlencode "q=周杰伦 无损"
```

```
data: {"type":"start","keyword":"周杰伦 无损"}

data: {"type":"result","data":{"title":"周杰伦全集 FLAC","url":"https://pan.quark.cn/s/abc","image":"https://…","source":"quark","type":"quark"}}

data: {"type":"done","count":37}
```

Node.js 消费示例：

```js
const res = await fetch(`${BASE}/api/open/web-search?q=${encodeURIComponent(q)}`, {
  headers: { Authorization: `Bearer ${TOKEN}` },
});
const reader = res.body.getReader();
const decoder = new TextDecoder();
let buffer = "";

while (true) {
  const { value, done } = await reader.read();
  if (done) break;
  buffer += decoder.decode(value, { stream: true });
  // SSE 帧以空行分隔
  const frames = buffer.split("\n\n");
  buffer = frames.pop() ?? "";
  for (const frame of frames) {
    const line = frame.replace(/^data:\s*/, "");
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.type === "result") console.log(msg.data.url);
    if (msg.type === "error") throw new Error(msg.message);
  }
}
```

---

### 3.6 `POST /api/open/source/geturl` — 转存并取下载直链

把分享链接转存到站点网盘账号，返回可直接下载的直链。

请求体：`url` 与 `id` **二选一**（都缺或都传 → `400`）。

| 字段 | 类型 | 说明 |
|---|---|---|
| `url` | string | **明文**分享链接。必须 `http(s)://` 开头，长度 ≤ **500** |
| `id` | string | 资源 ID，长度 ≤ **64**（站内 ID 为 24 位） |

成功响应 `200`：

```json
{ "url": "https://dl.example.com/download/xxxx", "cache": "redis" }
```

| 字段 | 说明 |
|---|---|
| `url` | 下载直链。`isSelf=true` 的资源直接返回原始链接（无 `cache` 字段） |
| `cache` | 可选。`"redis"` 命中缓存 / `"inflight"` 复用了同链接的并发请求 / 缺省表示本次实际执行了转存 |

**不限流、不做人机验证**（站内接口为每 IP 每网盘类型每天 10 次）。转存链路与单飞锁和站内共用 —— 同一条链接被站内与开放 API 并发请求时**只转存一次**。

```bash
curl -X POST "$BASE/api/open/source/geturl" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{ "url": "https://pan.quark.cn/s/abc123?pwd=xyzw" }'
```

错误：

| 状态码 | `message` | 触发 |
|---|---|---|
| `400` | 缺少参数 url 或 id | 两者都缺 |
| `400` | url 与 id 只能传一个 | 两者都传 |
| `400` | 链接长度不能超过 500 个字符 | `url` 超长 |
| `400` | url 必须是 http(s) 开头的明文分享链接 | 传了密文 / 非 http(s) |
| `400` | id 长度不能超过 64 个字符 | `id` 超长 |
| `400` | 链接为空 | — |
| `404` | 文件不存在或已被删除 | `id` 查不到或 `status = 0` |
| `500` | 没有可用的网盘账号 | 站点未配置对应网盘账号 |
| `400` | 不支持的该网盘类型 | 链接不属于已知网盘 |

---

### 3.7 `GET /api/open/source/tree` — 目录树

查询参数：`url` 与 `id` **二选一**，语义与 [3.6](#36-post-apiopensourcegeturl--转存并取下载直链) 完全一致（明文链接、长度上限、错误文案）。

成功响应 `200`：

```json
{
  "tree": "周杰伦全集\n├─ 01 - 七里香.flac\n├─ 02 - 晴天.flac\n└─ 03 - 稻香.flac",
  "success": true,
  "cache": "redis"
}
```

| 字段 | 说明 |
|---|---|
| `tree` | 缩进式目录树**纯文本**。顶层无缩进；非末项前缀 `├─ `，末项 `└─ ` |
| `success` | 恒为 `true` |
| `cache` | 可选。`"redis"` / `"inflight"` / `"db"`（数据库已有足够长的 `menu`，未重新拉取） |

**行数上限 150**：超出时截断并在末尾追加一行 `(文件过多，已截断显示)`。

目录树缓存 6 小时。递归拉取与单飞锁和站内共用 —— 同一目录并发请求只拉取一次。

```bash
curl -G "$BASE/api/open/source/tree" \
  -H "Authorization: Bearer $TOKEN" \
  --data-urlencode "url=https://pan.quark.cn/s/abc123?pwd=xyzw"
```

错误：与 3.6 相同，另加 `400 不支持的该网盘类型`、`500 没有可用的网盘账号`；`id` 分支为 `404 资源不存在或已被删除`。

---

### 3.8 `POST /api/open/source/check` — 批量检测链接有效性

请求体：`ids` 与 `urls` **二选一**（都缺或都传 → `400`）。

| 字段 | 类型 | 说明 |
|---|---|---|
| `ids` | string[] | 资源 ID 列表，单次 ≤ **20** 条，每项长度 ≤ 500 |
| `urls` | string[] | **明文**分享链接列表，单次 ≤ **20** 条，每项长度 ≤ 500 |

约束（**超限直接 400，不做静默截断**）：

- 数组元素必须是非空字符串，否则 `400 <id|url>s 中存在空值或非字符串项`
- 非数组 → `400 <id|url>s 必须是数组`
- 超 20 条 → `400 请求检测链接过多，单次最多 20 个`
- 单项超 500 字符 → `400 <id|url> 长度不能超过 500 个字符`
- 请求体不是 JSON 对象 → `400 请求体须为 JSON 对象`

成功响应 `200`（响应头带 `Cache-Control: no-cache`）：

```json
{
  "success": true,
  "statuses": {
    "clx1234567890abcdefghij": "valid",
    "https://pan.quark.cn/s/dead": "invalid"
  },
  "server_id": 3
}
```

| 字段 | 说明 |
|---|---|
| `success` | `true` 表示至少部分检测完成 |
| `statuses` | **key 是你传入的原始标识**（id 或 url 原样），value 见下表 |
| `server_id` | PanCheck 服务节点 ID，可能缺省 |
| `message` | 部分失败时的说明文字 |

状态值（`PanCheckLinkStatus`）：

| 值 | 含义 |
|---|---|
| `valid` | 链接有效（**只有这个状态会被缓存 2 小时**） |
| `invalid` | 链接已失效（上游返回 `invalid` / `not_found` / `deleted` / `expired`） |
| `pending` | 检测中 |
| `unknown` | 无法判定 |

`success: false` 的情形（HTTP 仍为 `200`）：

| `message` | 触发 |
|---|---|
| 检测失败或未配置 PanCheck 服务 | 有待检测链接且 PanCheck 不可用，且无任何缓存命中 |
| 没有有效的链接 | 传入的 id 在库里都查不到 / 无有效输入 |

部分命中缓存、部分检测失败时返回 `success: true` + `message: "部分链接检测失败或未配置 PanCheck 服务"`。

**失效链接不缓存**，下次请求会重新检测。缓存键使用独立命名空间（`pancheck:open:status:url:`），与站内密文键互不干扰。

```bash
curl -X POST "$BASE/api/open/source/check" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{ "urls": ["https://pan.quark.cn/s/abc123?pwd=xyzw", "https://pan.baidu.com/s/1def"] }'
```

---

### 3.9 `POST /api/open/rebuild-search` — 触发全文索引重建

重建 `Music` / `Source` 的 PostgreSQL 全文索引。**异步执行**，立即返回。

请求体（可省略或传 `{}`）：

| 字段 | 类型 | 说明 |
|---|---|---|
| `target` | `"music"` \| `"source"` | 只重建一个目标；**省略 / 空串 / null = 两个都重建** |
| `all` | boolean | `true` = 全量重建；否则增量。**只认布尔 `true`**，`"true"` / `1` 一律按增量处理 |

成功响应 `200`：

```json
{
  "success": true,
  "targets": ["music", "source"],
  "mode": "inc",
  "message": "全文索引重建任务已在后台异步启动，请轮询 GET /api/open/rebuild-status 获取进度。"
}
```

`mode`：`"all"`（`all: true`）或 `"inc"`（增量）。`targets` 是实际启动的目标数组。

**重复触发 → `423 Locked`**：

```json
{
  "statusCode": 423,
  "message": "当前已有音乐全文索引重建任务在后台运行中，请勿重复触发",
  "data": { "target": "music", "status": "running", "current": 1200, "type": "all" }
}
```

运行锁是**进程内**的：多副本部署时每个副本各自一把锁。

```bash
curl -X POST "$BASE/api/open/rebuild-search" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{ "target": "source", "all": true }'
```

错误：`400 请求体须为 JSON 对象` / `400 target 仅支持 music 或 source` / `423`（见上）。

---

### 3.10 `GET /api/open/rebuild-status` — 查询重建进度

查询参数：

| 参数 | 类型 | 说明 |
|---|---|---|
| `target` | `"music"` \| `"source"` | 省略 / 空串 = **同时返回两个目标** |

**指定 target** → `200` 返回单个状态对象：

```json
{ "status": "running", "current": 1200, "type": "all", "updatedAt": 1733660000000 }
```

**省略 target** → `200` 返回两个目标：

```json
{
  "music":  { "status": "idle", "current": 0 },
  "source": { "status": "running", "current": 1200, "type": "all" }
}
```

状态对象字段：

| 字段 | 类型 | 说明 |
|---|---|---|
| `status` | `"idle"` \| `"running"` \| `"done"` \| `"error"` | 任务状态。**无缓存记录时返回 `{ status: "idle", current: 0 }`** |
| `current` | int | 已处理条数 |
| `type` | `"all"` \| `"inc"` | 可选，任务类型 |
| `message` | string | 可选，`error` 时的错误信息 |
| `updatedAt` | int | 可选，Unix 毫秒时间戳 |

读取完全走 Redis，不碰数据库。

```bash
curl -G "$BASE/api/open/rebuild-status" \
  -H "Authorization: Bearer $TOKEN" \
  --data-urlencode "target=source"
```

错误：`400 target 仅支持 music 或 source`。

---

## 4. 典型工作流

```
① 搜索       GET  /api/open/source/search?q=关键词
                    ↓ 拿到 Source.id 或 Source.url
② 检测有效性  POST /api/open/source/check   { "ids": [...] }     ← 可选，先过滤失效
③ 看目录     GET  /api/open/source/tree    ?id=xxx              ← 可选
④ 取下载直链  POST /api/open/source/geturl  { "id": "xxx" }
```

- 批量导入后建议调一次 `POST /api/open/rebuild-search`（`all: true`）重建索引 —— 新增记录已带索引，全量重建只在批量改库后需要。
- `geturl` 的结果缓存与站内共享，重复调用同一链接几乎零成本。

## 5. 状态码汇总

| 码 | 含义 |
|---|---|
| `200` | 成功。**注意 `check` / `source` 新增可能部分失败，需看响应体字段** |
| `400` | 参数错误（缺参、格式错、超长、超量、密文当明文传） |
| `401` | 缺 Token 或 Token 无效 |
| `403` | 站点未启用开放 API |
| `404` | 资源 ID 不存在或已停用 |
| `409` | 资源 URL 已存在且未指定重复处理方式（`data.duplicates` 给出冲突项） |
| `423` | 索引重建任务已在运行（`data` 带当前进度） |
| `500` | 服务端问题，如没有可用的网盘账号 |
