# 开发计划：产线 API 工具注册与配置驱动接入（Line API Tools）— 2026-12-20

- Status: **已实施（2026-12-20，PR1–PR6；实机验收 A1–A6 待真实产线接口样例）** — 设计 + 开发计划 + 测试验收计划 + 执行记录（见文末「执行记录」）
- Date: 2026-12-20
- Scope: backend（取数引擎 / 工具注册表 / REST / Agent 工具面 / 启动预拉取）、frontend（"API 工具"配置页）、config、docs、tests
- Related: `docs/online-schedules.md`、`docs/native-tool-modules.md`、`docs/api-external.md`、`docs/api-external-plugin-manual.md`、`docs/plans/online-integration-shared-knowledge-plan-2026-12-08.md`、`docs/plans/watchdog-dispatch-plan-2026-12-12.md`

## 0. 一句话目标

人工（配置文件或界面）注册"产线 API 工具"——名称、描述、URL、参数（查询参数 / 表单 / JSON 体）、鉴权引用、返回处理方式；系统据此抓取产线数据，**先落地为文件，再向调用方返回"路径 + 成功/失败标准元数据"**。同一份注册表服务三个入口：Agent 运行中调用、作业启动预拉取、定时调度 / 值守 / 对外 API。

## 1. 现状：产线在线 API 现在是怎么接的

### 1.1 链路

```
config/{default,local}.yaml   integrations.data_sources.<source_id>   (url / method / headers / default_line_id …)
        │   进程启动时加载一次，无热加载                                   config/loader.mjs:265-269
        ▼
data-source.service.mjs   pullDataSource({ user, sourceId, params })            :252
        ├─ resolveSource：只认命名源；仅 GET/POST；仅 format=csv                 :62-100, :258
        ├─ 请求：GET → 查询参数；POST → 扁平 JSON                               :285-291
        ├─ assertPublicHttpUrl：仅 http/https，拒绝 localhost / 私有 / 保留地址   dataset-spec.service.mjs:340-374
        ├─ fetch(redirect:'follow') → 事后比对最终 host                          :299-323
        └─ 字节上限 → UTF-8 解码 → HTML 检测 → normalizeWindow（严格窗口校验）→ 落地   :334-403
        ▼
data/ingest-<source_id>-u<userId>/<file>.csv + .report_context.json + .manifest.json
        （data_folders 行归属调用用户）
        ▼
  ┌────────────────────────────┬──────────────────────────────┬───────────────────────────────┐
  │ Agent 工具 idd_linedata     │ 定时调度 data_schedules        │ 对外 API                       │
  │ list_sources / fetch_window │ schedule.service.mjs:88-101    │ POST /api/external/v1/data/pull │
  │ / stage_to_run              │ tickSchedules → pullDataSource │ POST /v1/analyze {sourceId}    │
  │ tools/modules/line-data.mjs │ watch-policy.service.mjs:169    │ external.routes.mjs:94, :241    │
  └────────────────────────────┴──────────────────────────────┴───────────────────────────────┘
```

### 1.2 逐环事实

| # | 环节 | 现状 | 证据 |
|---|---|---|---|
| 1 | 配置 | 命名源只存在于 YAML；进程启动加载一次，改动需重启；没有界面、没有 CRUD API、没有数据库 | `config/loader.mjs:265-269`；`data-source.service.mjs:28-31`；`config/default.yaml:212-214` |
| 2 | 实际在用的源 | 三个源全部指向公网 gist raw CSV（验收替身）；真实产线内网 API 从未接入 | `config/local.yaml:4-29` |
| 3 | 请求构造 | GET = 查询参数，POST = 扁平 JSON；没有表单编码、路径占位、参数类型 / 必填 / 默认值 / 时间模板；请求头只能写死在 YAML | `data-source.service.mjs:76-77, 102-118, 285-291` |
| 4 | 出站安全 | 仅 http/https；localhost / 环回 / 私有 / 保留地址一律拒绝，没有任何放行机制——厂区内网 API 无法配置 | `dataset-spec.service.mjs:321-374` |
| 5 | 重定向 | `redirect:'follow'` 之后才比对最终 host：跨主机重定向的请求已经发出才被拒（盲 SSRF 窗口） | `data-source.service.mjs:307, 315-323` |
| 6 | 返回处理 | 只收 `text/csv` 类文本；固定按 UTF-8 解码（GBK 中文表头会乱码）；不支持 JSON、压缩包、"返回里带文件地址" | `data-source.service.mjs:258, 326-335` |
| 7 | 校验 | 强制时间序列窗口：必须有时间列、ISO 时间戳严格递增、行数 / 节拍 / 缺失率门槛——批次表、缺陷对齐表等普通表格直接被拒 | `dataset-spec.service.mjs:114-186` |
| 8 | Agent 工具 | `idd_linedata` 三件套（仅 claude / omp，仅绑线 run）；`list_sources` 只回元数据，没有工具描述和参数说明；每次 attempt 最多 3 次拉取 | `line-data.mjs:14, 23-26, 36-69`；`tool-runtime.service.mjs:32, 62` |
| 9 | Agent 失败反馈 | 失败只回 `{code}`：`LINE_DATA_*`、`DATA_SOURCE_*` 都不在 `SAFE_ERROR_CODES` 里，被兜底成 `{code:'LINE_DATA_UNAVAILABLE'}`——没有原因、没有可否重试、没有纠正提示 | `tools/server.mjs:10-33` |
| 10 | 调度 / 值守 / 对外 | 已复用同一引擎；但前端没有任何数据源或调度配置界面 | `schedule.service.mjs:88-101`；`watch-policy.service.mjs:169-184`；`external.routes.mjs:86-112, 241-260` |
| 11 | 审计 | 取数没有审计表（只有日志和增量水位 `source_watermarks`） | `data-source.service.mjs:160-195, 422` |

### 1.3 Agent 现在实际拿到的返回

成功（`fetch_window`，扁平对象，没有成败标志）：

```json
{ "source_id": "acc_line_a", "folder": "ingest-acc_line_a-u2", "filename": "acc_line_a-….csv",
  "data_path": "data/ingest-acc_line_a-u2/….csv", "absolute_path": "D:\\…\\….csv",
  "context_path": "…", "manifest_path": "…", "bytes": 168000, "sha256": "…",
  "content_type": "text/csv", "fetched_at": "…", "validation": { "ok": true, "rows": 560 },
  "default_line_id": "…", "default_intent": "online-diagnosis",
  "line_id": "…", "fetch_number": 1, "max_fetches": 3 }
```

失败（源不属于本线 / 预算用尽 / 上游 500 / 超时，Agent 看到的是同一个东西）：

```json
{ "code": "LINE_DATA_UNAVAILABLE" }
```

### 1.4 与本次需求的差距

| # | 需求 | 差距 |
|---|---|---|
| G1 | 配置文件或前端界面配置；后端有加载 / 设置 API 与业务服务 | 仅 YAML、需重启、无 API / 界面 / 持久层（事实 1） |
| G2 | 工具名、描述、地址、参数（表单或 JSON，自定义） | 没有名称 / 描述；参数无结构；只有查询参数与扁平 JSON（事实 3、8） |
| G3 | 产线 API 直接返回 CSV，系统取回文件并返回路径 | 形态可行，但仅限 UTF-8 文本 CSV；GBK / JSON / 文件地址不支持（事实 6） |
| G4 | 返回成功 / 失败的标准元数据，让 Agent 判断成败 | 没有成败标志；失败原因被兜底掩盖（事实 9、§1.3） |
| G5 | 真正接入产线（内网）API | 守卫一律拒绝内网且无放行（事实 4） |
| G6 | Agent 运行中调用并分析 | 工具已存在，但发现性差、非时间序列数据被拒（事实 7、8） |
| G7 | 可审计 | 没有取数审计表（事实 11） |

## 2. 目标与非目标

**目标**

- O1 配置驱动：YAML 文件层与界面层并存；后端提供加载 / 设置 API 与业务服务；界面改动即时生效。
- O2 工具契约完备：名称、描述、URL（含路径占位）、方法、参数（位置 / 类型 / 必填 / 默认 / 时间模板 / 格式）、请求体编码（JSON / 表单）、鉴权（环境变量引用）、返回处理。
- O3 返回先落地后回执：CSV 直传、JSON 记录、JSON 列式、JSON 含文件地址、原文件五种形态，统一回"路径 + 标准信封"。
- O4 Agent 可发现、可调用、可自纠：目录里列出本线工具的名称 / 描述 / 参数 / 返回；失败带稳定错误码、可重试标记和纠正提示。
- O5 三路接入同一引擎：Agent 运行中调用（claude / omp 绑线 run）、作业启动预拉取（任意意图 / harness）、调度 / 值守 / 对外 API。
- O6 可上产线：内网放行（仅管理员、仅配置文件）、DNS 固定、逐跳重定向复检、凭证不落库不回显、逐线隔离、限额、全量审计。

**非目标**

- 不做写接口：工具只用于读取数据；注册表不提供任何工艺参数下写能力（改善建议"只建议、不下发"的边界不变）。
- 不在服务端执行用户提供的脚本或签名代码（AppKey + Secret + 时间戳的 HMAC 等动态签名）：首批覆盖 bearer / API key / basic / 自定义请求头四类静态鉴权；动态签名接口由产线侧提供固定 token 的网关，或后续单独评审"声明式签名"。
- 不做多文件合并或跨源拼接：一次调用得到一个数据集（与稳定性报告"单主表、不融合多源"的既有约束一致）。
- 不引入前端框架、组件库或路由；沿用现有手写页签 + 原生元素 + 设计令牌。
- zip / xlsx 的内容解析不在首批：原文件模式下直接落地，由预处理 skill 转换。

## 3. 用户故事与验收标准

| ID | 故事 | 验收标准 |
|---|---|---|
| US-1 | 配置工程师在界面为本线注册一个 POST + JSON 体 + Bearer 的工具，起止时间用模板 | 保存后 `GET /api/lines/:lineId/api-tools` 立即包含该工具（无需重启）；试调用返回 `ok:true`、行列数、时间范围与前 5 行预览 |
| US-2 | 管理员在 `config/local.yaml` 用新写法声明同一工具并放行内网主机 | YAML 源与界面工具在 `listDataSources()` 合并视图里同时可见；界面里该工具带"文件管理"徽标；PATCH 它 → 409 `LINEAPI_TOOL_FILE_MANAGED` |
| US-3 | Agent 在绑线 run 中调用 `fetch_window` 取数 → `stage_to_run` → 快筛 | 事件流有 `idd_linedata.fetch_window` 工具块；`line_api_calls` 有带 `run_id` 的审计行；报告引用的 `data_path` / `sha256` 与信封一致 |
| US-4 | 产线接口返回 401 | Agent 收到 `LINEAPI_UPSTREAM_AUTH`、`retryable:false` 与提示；不重复重试；在报告中说明 |
| US-5 | 产线接口返回 GBK、分号分隔、首行为说明文字的 CSV | 归一化为 UTF-8、逗号分隔、表头在第 1 行；时间列 ISO 8601；manifest 记录原编码与分隔符 |
| US-6 | 产线接口返回 JSON（记录数组 / 列式 / 带文件地址的信封） | 三种形态各自转成 CSV 落地；列顺序稳定；`file_url` 的二次请求经同一出站策略 |
| US-7 | 工程师在分析工作台选择"来自产线 API 工具"启动任意意图 | 后端先拉取再建 run；run 输入指向落地 bundle（或 run 目录 `00_input/` 里的副本） |
| US-8 | 值守策略 / 定时调度引用注册的工具 id | 每个 tick 拉取并分析；跨线 id → 404 / 409 |
| US-9 | 安全与隔离 | 任何响应 / 日志 / 审计 / 事件流看不到密钥；工具契约只能引用放行前缀的环境变量；别的产线看不到也调不到本线工具，经对外 API 也不行 |

## 4. 总体设计

### 4.1 原则

1. 模型永远不能提供 URL：只能提供 `source_id`（工具 id）和契约里声明过的参数。
2. 先落地、后回执：工具返回的永远是文件路径 + 元数据，不返回表格内容。
3. 一个注册表、一个引擎、三个入口。
4. 只增不改：既有命名源、`idd_linedata` 三个工具名、`fetch_window` 现有返回键全部保留。
5. 注册权、放行权、凭证引用权分离：注册工具 = 产线 `manage`；放行内网地址 = 仅配置文件（部署管理员）；凭证只能引用带放行前缀的环境变量。

### 4.2 架构

```
              ┌──────────────── 配置层（人工） ────────────────┐
 config/*.yaml │ integrations.data_sources.<tool_id>          │  文件管理（只读；重启生效）
 界面 "API 工具"│ LineApiToolsPanel → REST CRUD                │  界面管理（即时生效；存 line_api_tools）
              └──────────────────────┬────────────────────────┘
                                     ▼
                line-api-tool.service（注册表：合并视图 + 契约校验 + 审计）
                                     │  source_id + params + range
                                     ▼
  ┌──────────── 取数引擎 data-source.service.pullDataSource ────────────┐
  │ buildRequest → assertAllowedTarget → requestLineApi → adaptResponse  │
  │   request.mjs     policy.mjs           fetch.mjs       response.mjs  │
  │                         → normalize（dataset-spec）→ landing         │
  └──────────┬──────────────────────────┬──────────────────────┬────────┘
             ▼                          ▼                      ▼
   idd_linedata（Agent）       启动预拉取                调度 / 值守 / /v1/data/pull
   claude：原生 tool_use        POST /diagnosis/start     sourceForLine / resolveWatchSource
   omp：mcp__idd_linedata_*     {sourceId, sourceParams, range}
```

### 4.3 关键决策

**D1 注册工具 = 命名数据源的超集；一个注册表、两种管理来源。**
文件管理（YAML）与界面管理（数据库）在读取时合并成一个视图，`tool_id == source_id`，界面工具在视图里的 `default_line_id` 即其 `line_id`。调度、值守策略、`/v1/data/pull`、`/v1/analyze` 都经 `listDataSources()` 解析（`schedule.service.mjs:92`、`watch-policy.service.mjs:170`），识别界面工具不需要改解析代码；增量模式与一线多工具的隐式源歧义在 PR5 适配，对外 API 的产线鉴权在 PR2 收口（§6.2、§6.4、§7）。
- 否决"独立新模块 + 独立源表"：Agent 面对两套取数入口，弱模型选择成本高，调度与值守还要再适配一遍。
- 否决"YAML 启动时种子写入数据库"：需要定义双向同步与删除语义，必然漂移；读取时合并没有副本。

**D2 Agent 面保持"稳定分发工具 + 注册表索引"，不做"每个工具一个 MCP 工具"。**
`idd_linedata` 的三个工具名不变（值守协议与既有测试依赖：`industrial-watch-dispatch/SKILL.md:40`、`references/protocols/watch.md:19-20`）；工具的名称 / 描述 / 参数 / 返回在每次 attempt 构建注册表时注入目录（`define.mjs` 的 `prompt(ctx)` 钩子，`registry.mjs:111`）。
- 理由：工具集在 spawn 时冻结（`bindToolRuntime`，`tool-runtime.service.mjs:47`；OMP 按模块开 broker），运行中新增的动态工具不可见；目录随工具数线性膨胀；#40（qwen-flash 把 MCP 工具当成函数调用）的教训是弱模型对调用形态极其敏感，稳定的小集合更可靠；预算（3 次 / attempt）与按线过滤只实现一次。
- 代价与对策：工具多时目录变长——目录只放"名称 + 一句话 + 参数名"，完整 schema 由 `list_sources` 按需返回；每条产线最多 30 个工具。

**D3 返回结果：先落地为文件，再回"路径 + 标准元数据"。**
产线 API 直接返回 CSV 是否可行：可行，且是默认形态（`csv_file`）。服务端下载后统一落地，分两种模式：
- `dataset`（默认）：解析成表 → 归一化 CSV（UTF-8、逗号分隔、时间列 ISO 8601）→ 校验 → 生成 `report_context.json` + `manifest.json`，可直接作为 run 输入。
- `file`：原样落盘（xlsx / zip / pdf / 任意类型），只回路径 + 字节数 + sha256，由 Agent 用预处理 skill 转换——即"直接获取对应文件、返回一个路径"。
- 理由：诊断链路只认项目内的文件路径（`validateDataPath`，`diagnosis.service.mjs:235`）；两万行级表格不能进模型上下文；sha256 manifest 是报告数字可溯源的证据链；统一落地后 8 个意图与全部 skill 都能直接消费。
- 硬规则：`dataset` 模式下解析失败（HTML 登录页 / 空 / 格式错）是失败，不静默降级为文件模式，否则登录页会被当成"取数成功"。

**D4 信封只增不改。** 扁平结构，`ok` 是唯一成败判据；现有键（`data_path`、`absolute_path`、`sha256`、`validation` 等）原位保留，新增 `ok / code / message / retryable / hint / call_id / rows / columns / time_range / warnings / next`。

**D5 出站策略：默认仅公网，内网由管理员在配置文件显式放行。**
放行清单 `integrations.line_api.allow_hosts` 只有部署管理员能改，不提供 API 或界面写入；界面只读提示"内网地址需管理员放行"。连接使用 DNS 固定（校验通过的 IP 就是实际连接的 IP）+ 手动逐跳重定向（最多 3 跳，每跳重新校验，跨源不携带凭证）。

**D6 凭证只接受 `env:VAR_NAME` 引用，且变量名必须带放行前缀。** 契约里只存引用名，调用时才解析；所有响应 / 日志 / 审计 / 事件流不回显。两条限制各堵住一个真实风险：
- 配置加载器会对 YAML 里的 `${VAR}` 做插值（`config/loader.mjs:21-30`）。文件层若写 `${VAR}`，加载时就被展开成真实值：变量缺失时无法报错，真实值还会随契约详情接口回显。所以新契约统一用加载器不认识的 `env:VAR`；旧写法 `headers` 里的 `${VAR}` 保持现状（仅管理员可改的文件，且从不经接口返回）。
- 只凭"引用"挡不住泄露：产线 `manage` 用户可以把任意环境变量（数据库口令、JWT 密钥）写进请求头，把工具指向自己的公网地址，再发起试调用。因此变量名必须以 `integrations.line_api.secret_env_prefixes`（默认 `["LINE_API_"]`）里的前缀开头，其余引用由契约校验拒绝。

**D7 三路接入，同一引擎。** Agent 运行中自取（claude / omp 绑线 run）；作业启动预拉取（任意意图、任意 harness——codex / dsh 等没有原生工具的引擎也能用）；调度 / 值守 / 对外 API（已有入口，经合并视图识别新工具；需要适配的三处见 D1）。

**D8 校验分两档 profile。** `window`（现有严格窗口校验，默认，保证与现状一致）/ `table`（普通表：表头非空且唯一、至少 1 行数据、列数一致；不要求时间列），用于批次表、缺陷对齐表、DOE run_table。

**D9 模块错误码按前缀放行。** `defineToolModule` 新增可选 `safeErrorCodes: RegExp`；`server.mjs` 对命中的错误码回传 `ok:false + code + message + retryable + hint`。比逐个往 `SAFE_ERROR_CODES` 里加二十多个码更不易漏。

**D10 传输层用 `undici` 的 `Agent` 做 DNS 固定。** Node 内置 `fetch` 就是 undici；从 `undici` 包同时引入 `fetch` 与 `Agent`（同一版本，不与全局 `fetch` 混用），用 `new Agent({ connect: { lookup } })` 固定解析结果，同时保留现有的 `fetchImpl` 注入缝与 `Response` 语义（解压、流式读取不变）。每次请求新建一个 `Agent`，它的 `connect.lookup` 只返回本次校验通过的地址，请求结束后在 `finally` 里关闭。备选是自写 `node:http` 传输（约 200 行，需要自己处理解压、TLS SNI 与重定向）；见 §13 第 6 项。

## 5. 数据契约

### 5.1 注册表（迁移 v19 `line-api-tools`）

```sql
CREATE TABLE IF NOT EXISTS line_api_tools (
  tool_id TEXT PRIMARY KEY,                 -- == source_id，^[a-z0-9][a-z0-9_-]{1,40}$
  line_id TEXT NOT NULL,                    -- 归属产线（隔离键）
  name TEXT NOT NULL,
  description TEXT NOT NULL,                -- 给 Agent 看的用途说明
  enabled INTEGER NOT NULL DEFAULT 1,
  contract_json TEXT NOT NULL,              -- 请求 / 返回契约（§5.2）
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_line_api_tools_line ON line_api_tools(line_id, enabled);

CREATE TABLE IF NOT EXISTS line_api_calls (   -- 每次调用一行（成功 / 失败 / 试调用）
  call_id TEXT PRIMARY KEY,
  tool_id TEXT NOT NULL,
  line_id TEXT NOT NULL,
  purpose TEXT NOT NULL,                    -- agent | api | schedule | prepull | test
  run_id TEXT,
  actor_user_id INTEGER,
  params_json TEXT NOT NULL,                -- 已脱敏的调用参数（不含凭证）
  ok INTEGER NOT NULL,
  code TEXT,
  http_status INTEGER,
  duration_ms INTEGER,
  bytes INTEGER,
  rows INTEGER,
  data_path TEXT,
  sha256 TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_line_api_calls_tool ON line_api_calls(tool_id, created_at);
CREATE INDEX IF NOT EXISTS idx_line_api_calls_line ON line_api_calls(line_id, created_at);
```

迁移数组只追加（`migrations.mjs:88`，现到 v18；`migrations.test.mjs:66` 的断言同步改为 19）。所有查询使用参数绑定。

### 5.2 契约 JSON（`contract_json`，也是 REST 请求体与 YAML 新写法的形状）

| 字段 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `request.method` | `GET` \| `POST` | `GET` | 只用于读接口 |
| `request.url` | string | 必填 | http / https；可含 `{param}` 路径占位 |
| `request.auth` | object | `none` | `type: none \| bearer \| api_key \| basic \| header`；`token_ref` / `username_ref` / `password_ref` 只能是 `env:VAR`（变量名须带放行前缀，见 D6）；`api_key` 另需 `name` 与 `in: header \| query`；`header` 另需 `name` |
| `request.headers` | object | `{}` | 固定请求头，值可用 `env:VAR`（同前缀规则） |
| `request.body.encoding` | `none` \| `json` \| `form` | GET → `none`，POST → `json` | `form` = `application/x-www-form-urlencoded` |
| `request.tls_insecure_skip_verify` | boolean | `false` | 自签名证书；仅文件层可设，界面创建的工具拒绝该字段 |
| `params[]` | array（每个工具最多 30 个） | `[]` | 元素见下 |
| `time_range` | `{ start_param, end_param, default_hours }` | — | 声明哪两个参数是窗口起止；也决定增量模式下的默认窗口（§6.4） |
| `response.mode` | `dataset` \| `file` | `dataset` | 落地模式 |
| `response.kind` | `csv_file` \| `json_records` \| `json_columns` \| `file_url` \| `raw` | `csv_file` | `file` 模式固定为 `raw` |
| `response.encoding` | `auto` \| `utf-8` \| `gbk` \| `gb18030` | `auto` | |
| `response.delimiter` | `auto` 或 `,` `;` `\t` `\|` | `auto` | |
| `response.header_row` / `skip_footer_rows` | int | `1` / `0` | 首部说明行、尾部合计行 |
| `response.success_path` / `message_path` | string（点路径） | — | JSON 信封的成败判定 |
| `response.records_path` / `url_path` | string（点路径） | — | `json_records` / `file_url` 的取数位置 |
| `response.time_column` / `time_format` | string | `auto` | 时间列归一化 |
| `response.column_map` | object | `{}` | 列重命名 |
| `response.max_bytes` / `timeout_ms` | int | 20 MiB / 30000 | |
| `response.allowed_content_types` | string[] | §7 | 仅 `file` 模式 |
| `dataset.profile` | `window` \| `table` | `window` | 校验档 |
| `dataset.stale_after_s` | int | — | 最新行早于该秒数时信封置 `stale:true` |
| `dataset.*` | object | — | 现有字段全部可用：`default_intent` `sample_interval_s` `resample_to_s` `resample_method` `strict_cadence` `min_rows` `max_missing_ratio` `units` `spec_limits` `weights` `timezone` `product` |

`params[]` 元素：`name`（`^[A-Za-z0-9_.-]{1,40}$`）、`in`（`query | body | path | header`）、`type`（`string | number | boolean | datetime | enum`）、`required`、`default`、`template`、`format`、`options[]`、`max_length`、`description`。

时间模板语法只有四种，白名单解析，不做表达式求值：`{{start}}`、`{{end}}`、`{{now}}`、`{{now±<n><s|m|h|d>}}`；输出按参数的 `format`（`YYYY-MM-DD HH:mm:ss` 类记号、`unix_s`、`unix_ms`、`iso`）和 `dataset.timezone` 渲染。`dataset.timezone` 缺省时：legacy 源沿用 `UTC`（现状，`data-source.service.mjs:98`），新契约工具取 `integrations.line_api.default_timezone`。

窗口解析顺序：调用方显式 `params` 中起止参数的值 → 调用方 `range` → 工具的 `time_range.default_hours`；仍无法确定 → `LINEAPI_PARAM_REQUIRED`。增量模式下未给 `range` 时请求工具默认窗口 `[now − default_hours, now]`，水位不进入请求（§6.4）。

单位只来自人工声明的 `dataset.units`，系统不推断、不补全（与"不得发明单位"的既有约束一致）。

### 5.3 YAML 文件层（向后兼容）

```yaml
integrations:
  ingest_root: "data"
  line_api:                      # 新增：出站策略与默认值（仅文件可改）
    allow_hosts: []              # 例: ["10.20.30.40", "10.20.30.0/24", "*.plant.local"]
    secret_env_prefixes: ["LINE_API_"]   # 工具契约可引用的环境变量名前缀
    raw_retention: 10                    # 每个工具保留的原始响应份数
    window_retention_days: 7             # 落地窗口文件保留天数
    audit_retention_days: 90             # line_api_calls 审计行保留天数
    default_timezone: "Asia/Shanghai"
  data_sources:
    acc_line_a:                  # 旧写法原样兼容（文件管理，行为不变）
      url: "https://…/window-1.csv"
      method: GET
      default_line_id: "<uuid>"
    lekai_mdo_trend:             # 新写法：带 request 键即按完整契约解析
      name: "乐凯 FW3 MDO 工艺趋势"
      description: "乐凯 FW3 纵拉段 30 秒工艺趋势（44 通道），用于在线快筛与稳定性分析。"
      line_id: "<uuid>"
      request:
        method: POST
        url: "http://10.20.30.40:8080/api/v1/trend/query"
        auth: { type: bearer, token_ref: "env:LINE_API_LEKAI_MDO_TOKEN" }
        body: { encoding: json }
      params:
        - { name: beginTime, in: body, type: datetime, required: true, template: "{{start}}", format: "YYYY-MM-DD HH:mm:ss", description: "窗口起点" }
        - { name: endTime,   in: body, type: datetime, required: true, template: "{{end}}",   format: "YYYY-MM-DD HH:mm:ss", description: "窗口终点" }
        - { name: tagGroup,  in: body, type: string, default: "MDO", description: "测点组" }
      time_range: { start_param: beginTime, end_param: endTime, default_hours: 24 }
      response: { kind: csv_file, encoding: auto, time_column: time }
      dataset: { default_intent: online-diagnosis, sample_interval_s: 30, min_rows: 120 }
```

规则：

- 旧写法（没有 `request` 键）合成一个 legacy 契约（扁平参数 → 查询参数 / JSON、CSV / UTF-8），走同一引擎，可观测行为不变；legacy 源不声明参数，沿用现状的"任意扁平参数"。
- 新写法里的凭证引用一律 `env:VAR`，变量名须以放行前缀开头；写成 `${VAR}` 会在配置加载时被展开成真实值（`config/loader.mjs:21-30`），契约校验直接拒绝。
- `tool_id` 冲突时文件源优先；文件源在界面只读（"文件管理"徽标）。
- YAML 改动首批仍需重启生效（现状）；`POST /api/lines/:lineId/api-tools/reload`（仅 admin，只重读 `integrations` 子树）列入后续批次。
- `deepMerge` 对数组整体替换（`loader.mjs:45-55`）：`allow_hosts` 只在 `local.yaml` 里定义一次，不要在两个文件里分写。

### 5.4 落地目录

```
<ingest_root>/ingest-<tool_id>-u<ownerId>/          # 现有约定；data_folders 行归属调用用户
  <tool_id>-<start>_<end>.csv                       # 归一化数据集（window profile，自动命名，同现状）
  <同名>.report_context.json                        # 仅 window profile
  <同名>.manifest.json                              # 扩展字段：tool_id / call_id / kind / encoding / delimiter / http_status / raw_path
  raw/<call_id>_<原始文件名>                         # 原始字节：证据留存，换配置后可重新归一化；每个工具保留最近 10 份
```

`file` 模式落 `<tool_id>-<call_id>.<ext>`，只附 manifest。

磁盘：15 分钟值守下每个工具每天落约 96 份全窗口文件。落地窗口文件保留 `integrations.line_api.window_retention_days`（默认 7）天，`raw/` 保留 `integrations.line_api.raw_retention`（默认 10）份，审计表 `line_api_calls` 保留 `integrations.line_api.audit_retention_days`（默认 90）天，都由 `retention.service.mjs` 的 `applyRetentionPolicies`（`retention.service.mjs:42`）清理。清理规则决定磁盘上限能不能封住：

- 窗口文件到期即删，只豁免存活 run（pending / running / awaiting_input，同 `retention.service.mjs:16` 的 `LIVE`）正在引用的文件。不能按"被 `diagnostic_runs` 引用过"豁免：值守每一轮都把落地文件记成 run 的 `data_path`（`schedule.service.mjs:326-327`，该列非空，`migrations.mjs:100`），而 run 工作区到期清理后数据库行仍在（`retention.service.mjs:4-6`），那样被分析过的窗口永远不会删。窗口文件删掉后 run 行和报告不受影响，只是输入文件不在了：续聊时由 Agent 按信封里记录的 `range` 用 `fetch_window` 重新拉取，从历史重新诊断则在工作台按同一 `range` 重新发起。这个保留期独立于 run 工作区的保留期（`data.retention_days`，默认 90 天），需要更长的可回溯期就调大它。
- run 不直接引用 `raw/`。启动预拉取与 `stage_to_run` 都先把 `table` / `file` 结果复制进 run 的 `00_input/`，run 的 `data_path` 指向副本；`raw/` 只按份数保留，正在写入的文件不删。

### 5.5 标准信封

成功：

```json
{
  "ok": true, "code": "OK", "message": "拉取成功：2880 行 × 45 列",
  "tool_id": "lekai_mdo_trend", "line_id": "<uuid>", "call_id": "c_01…",
  "request": { "params": { "tagGroup": "MDO" }, "range": { "start": "2026-12-19T10:00:00+08:00", "end": "2026-12-20T10:00:00+08:00" } },
  "folder": "ingest-lekai_mdo_trend-u2", "filename": "lekai_mdo_trend-20261219T020000Z_20261220T020000Z.csv",
  "data_path": "data/ingest-lekai_mdo_trend-u2/lekai_mdo_trend-20261219T020000Z_20261220T020000Z.csv",
  "absolute_path": "D:/…/lekai_mdo_trend-20261219T020000Z_20261220T020000Z.csv",
  "format": "csv", "bytes": 1213056, "sha256": "…",
  "rows": 2880, "columns": 45, "column_names": ["time", "MD_TH001@PV"],
  "time_range": { "start": "2026-12-19T02:00:00.000Z", "end": "2026-12-20T02:00:00.000Z" },
  "sample_interval_s": 30,
  "context_path": "…report_context.json", "manifest_path": "…manifest.json", "raw_path": "…raw/c_01…_trend.csv",
  "validation": { "ok": true, "rows": 2880, "cadence_ok": true, "warnings": [] },
  "warnings": [], "stale": false,
  "fetch_number": 1, "max_fetches": 3,
  "next": "用 stage_to_run 把 data_path 放入 00_input，再执行快筛协议"
}
```

失败：

```json
{
  "ok": false, "code": "LINEAPI_UPSTREAM_AUTH", "message": "产线接口拒绝访问（HTTP 401）",
  "retryable": false, "hint": "凭证无效或已过期：请联系管理员核对环境变量 LINE_API_LEKAI_MDO_TOKEN；不要重试。",
  "tool_id": "lekai_mdo_trend", "line_id": "<uuid>", "call_id": "c_01…",
  "request": { "params": { "tagGroup": "MDO" }, "range": { "start": "…", "end": "…" } },
  "upstream": { "http_status": 401 }
}
```

| 字段 | 出现 | 说明 |
|---|---|---|
| `ok` | 总是 | 唯一成败判据 |
| `code` | 总是 | `OK` 或 §5.6 的错误码 |
| `message` | 总是 | 人读摘要，不含内部路径与凭证 |
| `retryable` / `hint` | 失败 | 是否允许重试；给 Agent 的纠正建议 |
| `details` | 失败（参数类） | `{ param, expected }` |
| `tool_id` / `line_id` / `call_id` | 总是 | `call_id` 对应 `line_api_calls` 一行 |
| `request` | 总是 | 已脱敏：参数值 + 解析后发给产线接口的窗口（工具声明的时区） |
| `data_path` / `absolute_path` | 成功 | 项目相对路径 / 绝对路径 |
| `folder` / `filename` | 成功 | 落地目录名与文件名（现有键） |
| `source_id` / `content_type` / `fetched_at` / `default_line_id` / `default_intent` / `incremental` | 成功 | 其余现有键，原样保留（`incremental` 仅增量模式） |
| `format` / `bytes` / `sha256` | 成功 | |
| `rows` / `columns` / `column_names` / `sample_interval_s` / `validation` | 成功（dataset） | `column_names` 最多 20 个 |
| `time_range` | 成功（dataset） | 数据实际覆盖的范围（UTC ISO 8601），可能与请求窗口不同 |
| `context_path` / `manifest_path` / `raw_path` | 成功（dataset） | |
| `warnings` / `stale` | 成功 | |
| `upstream.http_status` | 失败（HTTP 类） | |
| `fetch_number` / `max_fetches` / `next` | 仅 Agent 工具调用 | REST 不返回 |

### 5.6 错误码

| code | HTTP | retryable | 触发 | hint（给 Agent） |
|---|---|---|---|---|
| `LINEAPI_PARAM_UNKNOWN` | 400 | 否 | 传了契约外的参数 | 只能传 list_sources 列出的参数：{allowed} |
| `LINEAPI_PARAM_REQUIRED` | 400 | 否 | 缺必填参数 | 补充 {param}，或提供 range |
| `LINEAPI_PARAM_INVALID` | 400 | 否 | 类型 / 格式 / 枚举不符 | {param} 应为 {expected} |
| `LINEAPI_RANGE_INVALID` | 400 | 否 | 窗口非法（起点不早于终点、超出上限） | range.hours 取 0.1–720，或给出 start / end |
| `LINEAPI_TOOL_UNKNOWN` | 404 | 否 | 工具不存在或不属于本线 | 先 list_sources，不要猜测 id |
| `LINEAPI_TOOL_DISABLED` | 409 | 否 | 工具已停用 | 改用其他工具，或报告"数据源已停用" |
| `LINEAPI_UNAUTHORIZED` | 403 | 否 | run 未绑线或无 run 权限 | 说明本次作业无法自取数 |
| `LINEAPI_BUDGET_EXCEEDED` | 429 | 否 | 本次 attempt 已用满 3 次 | 基于已落地数据继续 |
| `LINEAPI_AUTH_UNRESOLVED` | 500 | 否 | 凭证环境变量未设置 | 配置问题，联系管理员；不要重试 |
| `LINEAPI_URL_BLOCKED` | 400 | 否 | 目标地址未被出站策略允许 | 配置问题（内网地址需管理员放行）；不要重试 |
| `LINEAPI_REDIRECT_BLOCKED` | 502 | 否 | 重定向到未允许的地址 | 配置问题；不要重试 |
| `LINEAPI_DNS_FAILED` | 502 | 是 | 域名解析失败 | 稍后重试一次 |
| `LINEAPI_TIMEOUT` | 504 | 是 | 连接或总时长超时 | 缩小 range 后重试一次 |
| `LINEAPI_UPSTREAM_AUTH` | 502 | 否 | 产线接口 401 / 403 | 凭证问题，联系管理员；不要重试 |
| `LINEAPI_UPSTREAM_4XX` | 502 | 否 | 产线接口其他 4xx | 核对参数；不要原样重试 |
| `LINEAPI_RATE_LIMITED` | 502 | 是 | 产线接口 429 | 等待后重试一次 |
| `LINEAPI_UPSTREAM_5XX` | 502 | 是 | 产线接口 5xx | 稍后重试一次 |
| `LINEAPI_UPSTREAM_ERROR` | 502 | 否 | JSON 信封 `success=false` | 按接口返回的 message 核对请求 |
| `LINEAPI_TOO_LARGE` | 413 | 否 | 超过 max_bytes | 缩小 range |
| `LINEAPI_CONTENT_INVALID` | 422 | 否 | HTML 登录页 / 非表格 / 解析失败 | 配置的返回类型可能与实际不符 |
| `LINEAPI_EMPTY` | 422 | 否 | 有表头、无数据行（非增量模式；或增量模式下尚无水位：第 1 轮，或水位被重置后的第一轮） | 扩大 range，或确认产线是否有数据 |
| `LINEAPI_DATASET_INVALID` | 422 | 否 | 未通过 profile 校验 | details 给出具体列 / 行原因 |
| `LINEAPI_WRITE_FAILED` | 500 | 是 | 落盘失败 | 稍后重试一次 |
| `LINEAPI_CONTRACT_INVALID` | 400 | 否 | 契约不合法（字段缺失、类型错、凭证引用不合规） | 按 details.path 修正 |
| `LINEAPI_TOOL_FILE_MANAGED` | 409 | 否 | 试图修改文件管理的工具 | 改配置文件，或另建界面工具 |
| `LINEAPI_TOOL_IN_USE` | 409 | 否 | 删除被启用的调度或值守引用的工具；或修改工具时新的 `default_hours` 小于引用它的启用中调度 / 策略的周期 | 先停用，或改指其他工具；周期冲突时调大 `default_hours`，或先改短引用它的调度周期 |
| `LINEAPI_INCREMENTAL_UNSUPPORTED` | 400 | 否 | 对 `table` profile 工具做增量拉取 | 去掉 incremental，或改用 window profile 工具 |
| `LINEAPI_CADENCE_TOO_LARGE` | 400 | 否 | 为契约工具创建或修改调度 / 值守策略时，值守周期大于 `time_range.default_hours` | 调大 `default_hours` 或缩短周期；否则两轮之间会留下没被分析的空档 |

REST 层用同一张表决定 HTTP 状态。既有 `DATA_SOURCE_*` 码在 legacy 源的 REST 响应里保留（兼容现有测试与插件手册）；Agent 工具面统一映射为 `LINEAPI_*`。

## 6. 接口契约

### 6.1 管理与调用（console）

前缀 `/api/lines/:lineId/api-tools`，权限经 `requireLineAction`（`production-line.service.mjs:76`）。

| 方法 | 路径 | 权限 | 用途 |
|---|---|---|---|
| GET | `/` | read | 本线工具列表：名称、描述、方法、URL、返回类型、来源、最近一次调用状态；不含凭证值 |
| POST | `/` | manage + 登录会话 | 新建；201 |
| GET | `/:toolId` | read | 详情（含契约；凭证只以 `env:VAR` 引用出现） |
| PATCH | `/:toolId` | manage + 登录会话 | 修改契约 / 启停；文件管理的工具 → 409 `LINEAPI_TOOL_FILE_MANAGED` |
| DELETE | `/:toolId` | manage + 登录会话 | 删除；被启用的调度或值守引用 → 409 `LINEAPI_TOOL_IN_USE` |
| POST | `/:toolId/test` | manage | 试调用：真实请求，返回信封摘要 + 前 5 行 × 前 20 列预览 + 耗时 + 解码信息；审计 purpose=test；不落地为数据集 |
| POST | `/:toolId/pull` | run | 正式拉取并落地；201 + 信封 |
| GET | `/:toolId/calls` | read | 最近 50 条调用记录 |

写操作要求登录会话：API token → 403 `HUMAN_SESSION_REQUIRED`（复用 `memory-proposal.routes.mjs:33-39` 的 `requireSession`）。Agent 侧 `list_sources` 维持"不返回 URL"（`line-data-tool.test.mjs:49`）。

### 6.2 对外 API（`/api/external/v1`）

| 方法 | 路径 | 变化 |
|---|---|---|
| GET | `/data/sources`、`/data/tools` | 既有与新增的列表端点：只列出未绑线的 legacy 源，以及调用者有 `read` 权限的产线下的工具 |
| POST | `/data/pull` | 既有；`sourceId` 可为任意工具 id，调用者须对该工具所属产线有 `run` 权限（§7 隔离）；新增可选 `range: { hours }` 或 `{ start, end }` |
| POST | `/analyze` | 既有 `sourceId` + `sourceParams`；新增 `sourceRange`；同样的产线权限校验 |

这是一处有意的兼容性收口：这两个端点现在对已绑线的命名源不做产线成员校验。合并界面工具后若不补上，任何 API token 都能拉到别的产线（含内网凭证才能访问）的数据。

`/v1/data/pull` 同时带 `range` 与 `incremental: true` 时 `range` 优先，增量只做重复检测；增量模式下空窗口的成功响应没有 `data_path`。

### 6.3 Agent 工具面（`idd_linedata`，claude / omp 绑线 run）

目录（每次 attempt 注入系统提示词，`registry.mjs:82-117`）：

```
### idd_linedata — 产线数据接入
- `list_sources` (no arguments) — 列出本线已注册的产线 API 工具（含参数说明）
- `fetch_window` (source_id: string, params?: object, range?: object) — 调用工具取数，返回 ok / code / data_path / rows / sha256，或带 hint 的失败信封
- `stage_to_run` (data_path: string) — 把取回的数据放进 00_input
Line API tools for THIS line (call list_sources for full parameter schemas):
- `lekai_mdo_trend` 乐凯 FW3 MDO 工艺趋势（30s）— params: tagGroup — range → beginTime / endTime — returns CSV 时间序列窗口
- `lekai_defect_batches` 膜面缺陷批次对齐表 — params: date（必填）— returns 普通数据表
```

调用形态：OMP `mcp__idd_linedata_fetch_window -j '{"source_id":"lekai_mdo_trend","range":{"hours":24}}'`；claude 原生 `mcp__idd_linedata__fetch_window`。

`fetch_window` 入参：`source_id`；`params`（契约内参数）；`range`（`{ hours }` 或 `{ start, end }`，供时间模板解析；`params` 里显式给出的起止值优先于模板）。出参即 §5.5 信封。预算 3 次 / attempt（现状）。

`stage_to_run`：`window` profile 仍落 `00_input/watch_window.csv` + `report_context.json`（现状）；`table` / `file` 结果按 `<tool_id>_<原文件名>`（服务端清洗）落到 `00_input/`，不带 context。

### 6.4 启动预拉取与调度

- `POST /api/diagnosis/start` 新增可选 `sourceId` + `sourceParams` + `range`：未给 `dataPath` / `folderPath` 时由后端以 run 归属用户身份拉取；`window` profile 用 bundle 目录作 `folderPath`；`table` / `file` 结果先复制进 run 的 `00_input/`（规则同 `stage_to_run`），`data_path` 指向副本，run 不依赖 `raw/` 里的原文件。实现点：`diagnosis.routes.mjs` 的 start 处理器，照搬 `external.routes.mjs:241-260`。
- 调度与值守：`sourceForLine`（`schedule.service.mjs:88`）和 `resolveWatchSource`（`watch-policy.service.mjs:169`）经合并视图解析界面工具；带时间模板的工具未给 range 时用 `time_range.default_hours`。
- 增量水位不能照搬现状。值守调度（`schedule.service.mjs:289-295`）与 `/v1/data/pull { incremental: true }` 走增量模式，现有实现会往请求里注入一个 `from` 参数（`data-source.service.mjs:272-273`）；对声明了参数的工具这就是 `LINEAPI_PARAM_UNKNOWN`——从第 2 个 tick 起每轮都失败，值守策略随即自动暂停。契约工具的增量规则：
  - 水位不进入请求。未给 `range` 时请求工具的默认窗口 `[now − time_range.default_hours, now]`，经 `time_range` 两个参数的模板与格式渲染；给了 `range` 就按 `range`。每轮请求的都是完整窗口，行数只取决于 `default_hours`（`quick-screen` / `online-diagnosis` 要 120 行，`dataset-spec.service.mjs:13-18`；值守周期默认 15 分钟，`watch-policy.service.mjs:261`）。工具的 `default_hours` 要覆盖 `min_rows` 所需时长，配置时用试调用确认；创建或修改调度 / 策略时校验值守周期不大于 `default_hours`，不满足返回 `LINEAPI_CADENCE_TOO_LARGE`；修改工具时新的 `default_hours` 不得小于引用它的启用中调度 / 策略的周期，不满足返回 409 `LINEAPI_TOOL_IN_USE`。否则两轮之间会留下没被分析的空档。
  - 水位只用于重复检测与新增行数统计，与现状的 `incremental.duplicate` / `new_rows` 语义一致：落地窗口的末行不晚于水位即判为重复窗口，值守按现状跳过（`schedule.service.mjs:302-317`）。
  - 两种跳过要区分。产线没有新数据时，接口通常仍返回窗口内的旧数据，走上面的重复窗口。接口对无数据区间返回"有表头、无数据行"的表且已有水位时是空窗口：同样跳过，但原因记为 `empty_window`（`incremental.duplicate=true`、`incremental.empty=true`，`incremental.window` 取请求窗口，不落数据集）。没有水位时返回 0 行是失败（`LINEAPI_EMPTY`）——第 1 轮如此，水位被重置后的第一轮也如此——让配错的工具立刻暴露；空响应体、解析失败、HTML 页面一律是失败，不被空窗口规则掩盖。
  - 运维上要知道的两件事：值守刚布防时产线已停料超过默认窗口，第 1 轮就是 0 行，连续 3 次失败后策略自动暂停（现状机制，`schedule.service.mjs:359-372`），开线后在策略里恢复；工具成功过之后才开始返回空表，会一直按空窗口跳过而策略仍显示已布防，所以值守健康要显示连续空窗口的次数，工具契约变更时重置水位（新契约的窗口语义可能变了，旧水位不可信）。
  - 没有声明 `time_range` 的工具只有在所有必填参数都有默认值时才能增量拉取（无窗口可渲染），此时只做重复检测；`table` profile 没有时间列、算不出水位，创建或修改调度 / 策略时即拒绝增量（`LINEAPI_INCREMENTAL_UNSUPPORTED`）。
  - legacy 源的 `from` 注入保持不变。
- 一条产线挂多个工具后，值守策略若不显式指定 `source_id` 会得到现有的 409 `WATCH_SOURCE_AMBIGUOUS`；PR5 在策略界面里提供显式选择。

## 7. 安全设计

| 面 | 措施 |
|---|---|
| SSRF | 仅 http / https；默认只允许公网地址。放行判定：URL 主机是字面 IP 时，公网地址或命中 IP / CIDR 条目才放行；是域名时先解析，每个地址都须是公网或命中 IP / CIDR 条目，除非主机名本身命中精确主机名或 `*.suffix` 条目（管理员授权了这个名字，它的全部解析地址放行）。`169.254.169.254` 永久拒绝。DNS 固定——校验通过的 IP 即连接使用的 IP |
| 重定向 | 手动跟随最多 3 跳，每跳重新校验；跨源（协议、主机或端口任一不同）不携带任何凭证——`Authorization`、API key、`auth.type: header` 的凭证头、经 `env:` 解析出的请求头；`file_url` 的二次请求同理；307 / 308 保持方法与请求体，301 / 302 / 303 把 POST 变为 GET 并丢弃请求体 |
| 凭证 | 只存 `env:VAR` 引用，变量名须带放行前缀（D6）；调用时才从 `process.env` 解析，未设置即 `LINEAPI_AUTH_UNRESOLVED`；请求构造结果先过 `redactRequest()` 再进日志与审计；界面只显示"已设置 / 未设置"；任何接口都不返回已解析的值 |
| 输入 | URL 与参数只来自契约；Agent 只能给 `source_id` 和契约内参数；参数值做长度 / 类型 / 枚举校验；禁止的请求头（`Host`、`Content-Length`、`Transfer-Encoding`、`Connection`）剔除 |
| 隔离 | 工具按 `line_id` 归属，非本线 → 404；Agent 工具仅挂载到绑线 run，且归属用户对该线有 `run` 权限（`resolveLineDataActor`，`diagnosis.service.mjs:292`）；落地目录归属调用用户，run 输入继续受 `authorizeBoundInputs` 约束（`line-input.service.mjs:11`）；对外 API 同样校验——`pullDataSource` 内部按工具所属产线执行 `requireLineAction(actor, line_id, 'run')`（`production-line.service.mjs:76`，非成员一律 404），列表端点按成员关系过滤；未绑线的 legacy 源没有产线可校验，保持现状不校验 |
| 限额 | 每工具 `timeout_ms` / `max_bytes`；流式计数，超限即断开；3 次 / attempt；REST 拉取沿用 `dataPullRateLimit`；`file` 模式内容类型白名单（默认 csv / json / xml / txt / octet-stream / zip / xlsx / pdf），HTML 一律拒绝 |
| 审计 | `line_api_calls` 记录每次调用（含失败与试调用）；经 `retention.service.mjs` 按 `audit_retention_days`（默认 90 天）清理 |
| SQL | 全部参数绑定 |

## 8. 前端设计

页签 `lineapi`（"API 工具" / "API Tools"），照 `watch` 页签模板接入（`App.vue:414-426` 页签项、`:148-220` 模板分支、`:254-267` 异步引入；`src/i18n/{zh,en}.js` 的 `tabs.<key>`）：

- `LineApiToolsPage.vue`：左产线列表 + 右 `LineApiToolsPanel`（同 `WatchPage.vue` 的两栏结构，面板随 `lineId` 重载）。
- `LineApiToolsPanel.vue`：工具列表（名称 / 方法 / 返回类型 / 来源徽标 / 最近调用状态 / 启停 / 试调用 / 编辑）与"新建工具"。
- `LineApiToolEditor.vue`：四段表单——基本信息（名称、工具 id、给 Agent 的描述）；请求（方法、URL、鉴权类型与 `env:VAR` 引用、请求头、请求体编码）；参数（逐行增删：名称 / 位置 / 类型 / 必填 / 默认 / 模板 / 说明）；返回处理（模式 / 类型 / 编码 / 分隔符 / profile / 时间列）。
- `LineApiCallResult.vue`：信封摘要 + 前 5 行预览；失败显示 code / message / hint。
- 接口层 `src/api/index.js` 新增 8 个方法，沿用现有信封与 `ApiError`（`:28`、`:45`、`:77`）。
- 约束：没有组件库（原生元素 + `global.css` 令牌）；禁止字面 `{{`（守卫 `watch-frontend-contract.test.mjs:84`）；组合式 API 必须从 vue 导入（`:101`）；所有引用键在 zh / en 可解析（`i18n-resolvable.test.mjs`）。
- 分析工作台的"数据来源 = 产线 API 工具"选择器放在 `DiagnosisView.vue`（PR5）。

## 9. 开发计划

**前置条件**

1. 先把当前工作树的未提交改动落成基线提交，再开 `feat/line-api-tools` 分支开发。本轮核查时工作树有 250 余项未提交改动，混在一起会让回归无法归因。
2. PR1–PR5 用假产线 API 服务开发；PR6 实机验收需要至少一份真实产线接口样例（URL、鉴权方式、参数、一段真实返回）。
3. 测试库要分开。后端电池共 84 个测试文件，只有 30 个设置了 `DATABASE_PATH`；本轮电池日志里有 30 个进程打开的是仓库的开发库 `data/diagnostic.db`（`src/db/database.mjs:8` 按仓库根解析 `config.database.path`），靠假产线 ID 和用例结束时的清理保持干净。本计划新增的测试一律指到临时库，写法照 `test/production-line.test.mjs:13-19`：先设 `process.env.DATABASE_PATH`，再 `await import()` 配置与数据库模块。静态 `import` 会被提升到赋值之前执行，那样写仍会静默打开开发库。电池只在开发机上跑，不要在装着生产数据的部署目录里执行。

| PR | 内容 | 估时 | 依赖 | 退出标准 |
|---|---|---|---|---|
| PR1 | 取数引擎内核（纯函数 + 出站安全） | 3.0 d | — | 新模块单测全绿；`data-source.test.mjs`、`data-source-watermarks.test.mjs`、`dataset-spec.test.mjs` 不改即过 |
| PR2 | 注册表、迁移 v19、管理与调用 REST、审计、对外 API 产线隔离、保留期清理 | 4.0 d | PR1 | CRUD / 权限 / 隔离 / 保留期测试全绿（含对外 API 与 `updateTool` 两条用例）；`listDataSources()` 返回合并视图 |
| PR3 | Agent 工具面：信封、错误码放行、目录索引、range | 2.0 d | PR2 | 工具面契约测试全绿；`line-data-tool` / `tool-server` 测试更新为新契约后全绿 |
| PR4 | 前端"API 工具"页 | 4.0 d | PR2 | 静态守卫全绿；`vite build` 通过；有头浏览器冒烟通过 |
| PR5 | 启动预拉取、调度 / 值守 / 对外 API 打通、工作台来源选择器 | 2.5 d | PR2、PR3 | 任意意图以工具为数据源启动成功；调度引用工具 id 成功 |
| PR6 | E2E、实机验收、文档、门禁 | 3.0 d | PR1–PR5 | §10 验收矩阵全部有证据；文档更新；Mimosa 深扫 0 findings |

合计 18.5 人日，加 20% 缓冲约 22 人日。里程碑：M1 = PR1 + PR2（API 驱动可用，第 7 天）；M2 = PR3（Agent 可调用，第 9 天）；M3 = PR4（界面配置，第 13 天）；M4 = PR5 + PR6（全链路 + 实机验收，第 18.5 天）。

### PR1 取数引擎内核

新增 `app/backend/src/services/line-api/`：

- `errors.mjs` — `LineApiError`、错误目录（code → status / retryable / hint）、`fail(code, message, details)`。
- `contract.mjs` — `validateContract(spec)`（zod，已是后端依赖）→ 归一化契约，含凭证引用的 `env:` 语法与放行前缀校验；`legacyContract(source)`（旧写法合成）；`describeTool(contract)`（给目录与 `list_sources` 的精简描述）。
- `request.mjs` — `resolveRange()`、`renderTemplate()`、`coerceParams()`、`buildRequest(contract, { params, range, now, env })` → `{ url, method, headers, body }`；`redactRequest()`。
- `policy.mjs` — `assertAllowedTarget(url, { allowHosts })`，复用 `isPrivateAddress`（`dataset-spec.service.mjs:321`）；`pinnedLookup()`。
- `fetch.mjs` — `requestLineApi()`：`redirect:'manual'` + 逐跳校验、undici `Agent` DNS 固定、流式字节上限（作用于解压后的字节）、超时。
- `response.mjs` — `decodeBytes()`（BOM → 严格 UTF-8 → GB18030 回退）、`sniffDelimiter()`、`adaptResponse()`（四种 kind）、`toCsv()`；`dataset-spec.service.mjs` 的 `parseCsv` 增加可选 `delimiter`（默认逗号，向后兼容）。
- `landing.mjs` — 落地目录、raw 保留策略、manifest 扩展字段。

改动：`data-source.service.mjs` 的 `pullDataSource()` 改为串联上述步骤，legacy 源走 `legacyContract`。新增依赖 `undici`。

测试：`test/line-api-request.test.mjs`、`line-api-response.test.mjs`、`line-api-fetch.test.mjs`、`line-api-policy.test.mjs`，以及 `dataset-spec` 的分隔符用例。

### PR2 注册表与 REST

- `db/migrations.mjs`：v19（§5.1）；`test/migrations.test.mjs:66` 改为 19。
- `services/line-api-tool.service.mjs`：`listTools`、`getTool`、`createTool`、`updateTool`、`deleteTool`、`testTool`、`pullTool`、`listCalls`、`fileTools()`（YAML → 契约）、`mergedSources()`、`recordCall()`；开关 `integrations.line_api.enabled`。`updateTool` 在契约变更时重置该工具的 `source_watermarks`，并复核引用它的启用中调度与策略的周期不大于新的 `default_hours`，不满足时整个修改请求被拒（409 `LINEAPI_TOOL_IN_USE`）。
- `data-source.service.mjs`：`sourcesConfig()` / `listDataSources()` / `resolveSource()` 改为委托合并视图；保留原导出与返回键，新增 `name / description / source / params / response_kind`；`resolveSource` 增加调用者参数并做产线 `run` 权限校验，`listDataSources()` 支持按调用者过滤。
- 现有 `data-source.test.mjs`、`data-source-watermarks.test.mjs` 里有用测试用户拉取绑线源的用例（`data-source.test.mjs:64`、`data-source-watermarks.test.mjs:75`）：产线校验落地后要给测试用户补成员关系，这是 PR2 中唯一需要改动的既有测试（PR3 另有四处，见下）。
- `routes/line-api-tool.routes.mjs`（与 `index.mjs:425` 的 `/api/lines` 同前缀挂载）；`external.routes.mjs` 新增 `/v1/data/tools`，`/v1/data/pull` 接受 `range`，两个列表端点按成员关系过滤。
- `GET /api/health` 增加 `checks.lineApi`（`enabled / tools / failing_24h`）；`retention.service.mjs` 的 `applyRetentionPolicies` 纳入 `line_api_calls`、落地窗口文件与 `raw/` 的保留期清理（§5.4）。
- 测试：`test/line-api-tool-service.test.mjs`、`line-api-tool-routes.test.mjs`（临时数据库 + 子进程服务）、权限矩阵、隔离、文件管理只读、迁移；`updateTool` 的两条用例（契约变更后水位被清空；`default_hours` 小于启用中引用调度的周期 → 409）；保留期清理用例（§10.1「I 保留期」）。

### PR3 Agent 工具面

- `tools/define.mjs`：模块可选 `safeErrorCodes: RegExp`；`registry.mjs` 透传；`server.mjs` 的 `publicError` 命中时返回失败信封字段。
- `tools/modules/line-data.mjs`：`prompt(ctx)` 输出本线工具索引；`list_sources` 返回 `name / description / params / returns / last_call`；`fetch_window` 增加 `range`、按契约校验参数、返回信封；审计 purpose=agent 并带 `run_id`。
- 测试：更新 `line-data-tool.test.mjs`（`:61` 的 `pull` 调用参数断言）、`tool-server.test.mjs`、`tool-registry.test.mjs`、`tool-runtime.test.mjs`；新增 `line-data-envelope.test.mjs`。
- `industrial-watch-dispatch` 协议补一句 range 用法；改动 `.claude/skills/` 后执行 `node scripts/sync-harness-skills.mjs` 再生成镜像。

### PR4 前端"API 工具"页

- `src/api/index.js` 新增 8 个方法；`src/components/lineapi/` 下四个组件（§8）；`App.vue` 页签；`src/i18n/{zh,en}.js` 的 `tabs.lineapi.*` 与 `lineapi.*`。
- 测试：`test/line-api-frontend-contract.test.mjs`（页签接线、api 方法名、zh / en 键一致、无字面双括号）；`scripts/e2e/ui-smoke-native.mjs` 增加带 `data-testid` 的冒烟步骤。

### PR5 启动预拉取与调度

- `routes/diagnosis.routes.mjs` 的 start：`sourceId` / `sourceParams` / `range`；预拉取结果（`tool_id / call_id / data_path / sha256`）写入 run 元数据，供结果库摘要引用；`table` / `file` 结果先复制进 run 的 `00_input/`，`data_path` 指向副本（§6.4）。
- `data-source.service.mjs` 的增量模式：契约工具不再注入 `from`，改为请求默认窗口，水位只做重复检测，空窗口按跳过处理（§6.4）；`table` profile 工具拒绝增量。`schedule.service.mjs`、`watch-policy.service.mjs`：值守执行器把空窗口记为 `empty_window`，跳过分支的原因字面量（`schedule.service.mjs:306-316`）收拢为一个变量；值守健康显示连续空窗口次数；创建或修改时校验值守周期不大于 `default_hours`（`LINEAPI_CADENCE_TOO_LARGE`）与增量可用性；一线多工具时策略必须显式 `source_id`。
- `external.routes.mjs` 的 `/v1/analyze` 接受 `sourceRange`。
- `DiagnosisView.vue`："数据来源 = 产线 API 工具"选择器（工具 + range + 意图）。

### PR6 验收与文档

- `test/fixtures/fake-plant-api.mjs`（假产线 API）；E2E 脚本；实机验收。
- 文档：`docs/native-tool-modules.md`、`docs/online-schedules.md`、`docs/api-external.md`、`docs/api-external-plugin-manual.md`、`AGENTS.md`、`config/default.yaml` 模板注释。
- 门禁（§10.6）。

**后续批次（不在本计划估时内）**

- YAML 文件变更的 reload 端点与自动热加载。
- zip / xlsx 的内容解析（`response.kind: zip | xlsx`）。
- 声明式签名鉴权（HMAC 等）的可行性评审。
- 界面录入加密存储的密钥（密钥库）。
- 每工具调用结果缓存（`ttl_seconds`）。
- 每工具自动重试（`request.retry`）与对外试调用端点。

## 10. 测试与验收计划

### 10.1 分层用例矩阵

| 组 | 用例 | 通过判据 |
|---|---|---|
| U 请求构造 | GET 合并静态查询串；POST JSON；POST 表单（中文 URL 编码）；路径占位编码；header 参数；禁止头被剔除 | 请求与预期逐字段相等 |
| U 参数校验 | 未知参数 / 缺必填 / 类型错 / 枚举外 / 时间格式错 | 对应 `LINEAPI_PARAM_*`，`details.param` 正确 |
| U 时间模板 | `{{start}}` `{{end}}` `{{now}}` `{{now-24h}}`；时区 Asia/Shanghai；格式记号；epoch | 固定时钟下渲染值与期望一致 |
| U 鉴权 | bearer / api_key（header、query）/ basic / header；引用的变量未设置；变量名前缀不在放行名单；写成 `${VAR}` | 请求头正确；未设置 → `LINEAPI_AUTH_UNRESOLVED`；引用不合规 → `LINEAPI_CONTRACT_INVALID`；`redactRequest()` 不含密钥 |
| R 返回解码 | UTF-8 BOM；GBK；分号 / 制表符；`header_row=2`；尾部合计行；`column_map`；时间列三种格式 | 归一化 CSV 与期望一致 |
| R 返回类型 | `json_records`（含 `records_path`）；`json_columns`；`file_url` 二次请求；信封 `success=false` | 转 CSV 后列序稳定；失败 → `LINEAPI_UPSTREAM_ERROR` |
| R 失败内容 | HTML 登录页；空响应体（0 字节）；非增量拉取得到有表头无数据行的表；列数不一致 | 依次为 `LINEAPI_CONTENT_INVALID` / `LINEAPI_CONTENT_INVALID` / `LINEAPI_EMPTY` / `LINEAPI_DATASET_INVALID`；不降级为文件模式 |
| F 抓取 | 同源重定向；跨源到已放行地址（不带凭证头）；跨源到未放行地址；POST 遇 302 变为 GET；超时；超限断开 | 被拒目标收到 0 个请求；其余与预期一致 |
| S 出站策略 | 公网放行；私网默认拒绝；精确主机 / IP / CIDR / 通配放行；localhost 需显式列出；`169.254.169.254` 永拒；混合解析（公网 + 私网）拒绝；DNS 重绑定（校验时公网、连接时私网）时连接的是已校验 IP；主机名通配放行时其私网解析地址可用，只有 IP / CIDR 条目时其他私网地址仍拒绝 | 逐条断言 |
| I 注册表 | CRUD；契约校验错误；文件管理工具只读；删除被引用工具 → 409 | 状态码与错误码 |
| I 权限 | read / run / manage / admin / API token × 列表 / 试调用 / 拉取 / 写 | 与 §6.1 权限表逐格一致 |
| I 隔离 | B 线用户读写 A 线工具；B 线 run 调 A 线工具；`list_sources` 不含他线工具；B 线 API token 经 `/v1/data/pull`、`/v1/analyze` 拉 A 线工具；`/v1/data/sources` 的可见范围 | 404；列表为空；只列未绑线 legacy 源与本线工具 |
| I 审计 | 每次调用一行；失败也记；`params_json` 不含凭证 | 行数 = 调用数 |
| I 保留期 | 窗口文件超过 `window_retention_days`：被终态 run 引用过、被存活 run 引用、未被引用三种；`raw/` 超过 `raw_retention` 份；正在写入的文件；`line_api_calls` 超过 `audit_retention_days` | 被终态 run 引用过和未被引用的文件被删，存活 run 引用的保留；`raw/` 只剩最近 N 份；写入中的文件不删；超期审计行被清 |
| I 增量 | 值守调度连续 3 个 tick：每轮请求的都是完整默认窗口 `[now − default_hours, now]`（请求里没有 `from`），第 1 轮建立水位；第 3 轮产线无新数据、接口仍返回窗口内旧数据 | 前两轮成功且请求体与预期一致；第 3 轮记为 skipped（`duplicate_window`） |
| I 空窗口 | 接口返回有表头无数据行（已有水位）；没有水位时得到 0 行（第 1 轮，或水位重置后的第一轮）；空响应体；值守周期大于 `default_hours`（创建或修改调度 / 策略时；修改工具时）；修改工具契约后水位被重置；对 `table` 工具创建增量调度 | 记为 skipped（`empty_window`）；没有水位的 0 行与空响应体都是失败（`LINEAPI_EMPTY`）；周期校验都被拒（400 `LINEAPI_CADENCE_TOO_LARGE`、409 `LINEAPI_TOOL_IN_USE`）；水位清空；`LINEAPI_INCREMENTAL_UNSUPPORTED` |
| C 契约 | 信封字段；错误目录每个码都有 status / retryable / hint；目录文本含本线工具、不含他线；OMP 目录含 shell 调用形态说明；文件层工具的契约对象里没有任何已解析的密钥 | 断言 |
| C 兼容 | legacy 源 REST 错误码不变；`fetch_window` 现有键仍在；`window` profile 的 `stage_to_run` 行为不变 | 除 §9 PR2 点名的两处（测试用户补产线成员关系）外，现有测试不改即过 |

### 10.2 假产线 API 服务

`test/fixtures/fake-plant-api.mjs` 监听 127.0.0.1 随机端口，按路径提供：UTF-8 CSV、GBK CSV（标题行 + 分号分隔）、JSON 记录、JSON 列式、信封 + 文件地址、401、429、500、慢响应、超大响应、重定向到另一个"内网"端口，并能按测试指令让下一次请求返回"有表头、无数据行"的表。测试通过注入 `lookup` 与 `allowHosts` 放行夹具端口；生产代码不因此允许回环。

### 10.3 E2E（真实 harness）

| 场景 | 步骤 | 证据 |
|---|---|---|
| E1 成功路径 | 绑线 omp run（online-diagnosis）：`list_sources` → `fetch_window(range 24h)` → `stage_to_run` → 快筛 → 报告 | 事件流工具块；`line_api_calls`（purpose=agent，带 run_id）；报告的 `data_path` / sha256 与信封一致 |
| E2 失败路径 | 工具凭证错误：Agent 收到 `LINEAPI_UPSTREAM_AUTH`，不重复重试，在报告中说明 | 事件流中该工具调用次数 ≤ 2；报告含"数据源不可用"的说明 |
| E3 预拉取 | 以工具为数据源启动 `stability-report`；另测一个 table profile 工具 | run completed；输入指向落地 bundle，或 run 目录 `00_input/` 里的副本 |
| E4 调度 | 5 分钟值守调度引用界面工具 id，连续 3 个自然 tick，第 3 个让假产线接口返回空表 | `data_schedule_runs` 三轮记录（started / started / skipped，原因为 `empty_window`）；审计 purpose=schedule；每轮请求都是完整的默认窗口且不含 `from` |
| E5 界面 | 有头浏览器：新建 → 试调用 → 启停 → 从工具启动分析 | 截图 + `data-testid` 断言 |
| E6 claude | claude harness 以原生 tool_use 调 `fetch_window`（有预算时） | 同 E1 |

### 10.4 实机验收（真实产线 API）

| # | 项 | 判据 |
|---|---|---|
| A1 | 管理员放行产线主机 | 未放行 → `LINEAPI_URL_BLOCKED`；放行后成功 |
| A2 | 真实鉴权 | 采用产线侧给定的鉴权类型；密钥只存在于环境变量 |
| A3 | 真实返回解析 | 行数与产线侧系统一致（抽样一天）；中文列名无乱码；时间与时区正确 |
| A4 | 大窗口 | 7 天窗口在 `max_bytes` / `timeout_ms` 内完成，或给出明确可读的超限错误 |
| A5 | Agent 全链路 | E1 在真实接口上复现 |
| A6 | 调度值守 | 值守策略指向真实工具，连续 3 个自然 tick 成功 |

### 10.5 验收 ID 追溯

| 验收 ID | 对应 | 自动化 | 证据 |
|---|---|---|---|
| AC-01 配置即时生效 | US-1 | `line-api-tool-routes.test.mjs` | 测试输出 |
| AC-02 文件层兼容与只读 | US-2 | `line-api-tool-service.test.mjs` | 测试输出 |
| AC-03 Agent 调用成功路径 | US-3、E1 | E2E 脚本 | 事件流 + 审计 + 报告 |
| AC-04 失败信封与自纠 | US-4、E2 | `line-data-envelope.test.mjs` + E2E | 测试输出 + 事件流 |
| AC-05 GBK / 分隔符 / 说明行 | US-5 | `line-api-response.test.mjs` | 测试输出 |
| AC-06 JSON 三形态 | US-6 | `line-api-response.test.mjs` | 测试输出 |
| AC-07 启动预拉取 | US-7、E3 | 路由测试 + E2E | run 记录 |
| AC-08 调度 / 值守复用 | US-8、E4 | `schedule` / `watch-policy` 测试 | `data_schedule_runs` |
| AC-09 安全与隔离 | US-9 | S 组、I 组 | 测试输出 |
| AC-10 凭证引用白名单 | US-9 | U 鉴权、C 契约 | 测试输出 |
| AC-11 对外 API 产线隔离 | US-9 | I 隔离 | 测试输出 |
| AC-12 增量窗口与重复跳过 | US-8 | I 增量、I 空窗口 + E4 | 测试输出 + `data_schedule_runs` |
| AC-14 磁盘保留期 | US-8 | I 保留期 | 测试输出 |
| AC-13 实机 | §10.4 | 人工 | 验收记录，回填于本文末尾的执行记录 |

### 10.6 回归门禁（每个 PR 合并前）

1. `cd app/backend && npm test`（单实例运行）。
2. 根目录 `node scripts/run-all-tests.mjs`（node 电池 + skill 电池）。
3. `node scripts/sync-harness-skills.mjs --check`（改过 `.claude/skills/` 时）。
4. `cd app/frontend && npx vite build`，并把前端构建与静态守卫并入根电池（CI 目前没有前端 job）。
5. Mimosa 深扫 0 findings（pre-commit 钩子的"未得到完整结论"告警是已知怪癖，以 MCP 深扫 seal 为准）。

## 11. 风险与应对

| 风险 | 应对 |
|---|---|
| 产线接口使用自定义签名（AppKey + Secret + 时间戳 HMAC） | 不在服务端执行签名脚本；按实际接口单独评审"声明式签名"；否则由产线侧提供固定 token 的网关 |
| 弱模型误用工具 | 目录含名称 / 描述 / 参数名；参数按契约校验并回纠正提示；3 次 / attempt 预算；`next` 字段给出下一步 |
| 内网放行被滥用 | 仅配置文件可改；启动日志打印放行条数；界面只读提示；云元数据地址永久拒绝 |
| 注册者滥用服务端出站：请求任意公网地址，或把别的环境变量写进请求头带出去 | 凭证引用只允许放行前缀的环境变量（D6），其余引用在契约校验时拒绝；公网请求在单租户部署下可接受，多租户需启用管理员审批（决策 1 的 `approval: admin`）或出站域名白名单 |
| GBK 与时区导致数据错位 | 严格 UTF-8 解码失败回退 GB18030；时区只来自声明；用例矩阵覆盖 |
| 大文件拖垮进程 | 流式计数、超限断开；raw 保留份数上限；预览截断 |
| 值守每轮落一份全窗口文件，磁盘持续增长 | 窗口文件按天保留，只豁免存活 run 引用的文件；`raw/` 按份数保留，run 不直接引用（§5.4） |
| 长作业 OMP 稳定性（曾出现 `omp_process_exit:1`） | E2E 用短意图（online-diagnosis / quick-screen）；预拉取不依赖模型 |
| 工作树大量未提交改动 | 前置条件 1 |
| 没有前端 CI | §10.6 第 4 项 |

## 12. 上线与回滚

- 开关 `integrations.line_api.enabled`（默认 true）：关闭后页签隐藏，界面工具不出现在合并视图；legacy YAML 源不受影响。
- 迁移 v19 只新增表；回滚 = 关开关或回退代码，表保留无害。
- 兼容性变更：对外 API 对已绑线的数据源新增产线 `run` 权限校验（§6.2）。用非成员 token 拉取绑线源的外部调用方会从成功变为 404，上线前需通知。
- 分阶段：开发环境（假产线 API）→ 单条产线试点（放行一台主机）→ 全面推广。
- 实施时在本文件末尾追加"执行记录"一节（每个 PR：提交号 / 测试结果 / 证据路径）。

## 13. 待确认的决策（已选默认值）

| # | 决策 | 默认 |
|---|---|---|
| 1 | 谁能注册工具 | 产线 `manage` 成员与管理员；不设管理员审批（如需要再加 `approval: admin` 开关） |
| 2 | 凭证录入方式 | 仅 `env:VAR` 引用，变量名须以放行前缀开头（默认 `LINE_API_`）；不在界面录入明文密钥 |
| 3 | 首批返回类型 | CSV 直传、JSON 记录、JSON 列式、JSON 含文件地址、原文件；zip / xlsx 内容解析延后 |
| 4 | 内网放行方式 | `config/local.yaml` 的 `integrations.line_api.allow_hosts` |
| 5 | 真实接口样例 | 需要一份产线接口文档与样例返回，用于 PR6 实机验收 |
| 6 | 新增后端依赖 `undici` | 接受（备选：自写 `node:http` 传输，约 200 行，且需要重写现有的注入式测试缝） |
| 7 | 对外 API 的产线隔离收口 | 已绑线的数据源一律校验调用者的产线 `run` 权限；现有用非成员 token 拉取绑线源的调用方会受影响 |

---

## 执行记录（2026-12-20 实施）

状态：PR1–PR6 已完成；**实机验收 A1–A6（真实产线接口）待用户提供接口样例**。按约定未提交（改动全部留在工作树）。

### 交付物（按 PR）

| PR | 内容 | 主要文件 |
|---|---|---|
| PR1 | 契约取数内核（契约校验 / 请求构造 / 出站策略 / 传输 / 响应识别 / 落地 / 错误目录 / 设置）；合并数据源视图（legacy YAML + 契约 YAML + 界面工具）；引擎改造（legacy 行为冻结 + contract 路径 + 增量 + 审计 + 落地目标 + 缓存清理） | `app/backend/src/services/line-api/{contract,request,policy,fetch,response,landing,errors,settings}.mjs`、`services/line-api-registry.mjs`、`services/data-source.service.mjs`（重写）、`package.json`（+ `undici@^7`） |
| PR2 | 迁移 v19（`line_api_tools` / `line_api_calls`）；管理服务（CRUD / 试调用 / 正式拉取 / 调用记录 / 缓存汇总与清理 / 定时清理 / 健康）；REST 路由（会话写闸门）；`index.mjs` 接线（启动清理器 + 健康检查）；对外 API 产线隔离与 `/data/tools` | `db/migrations.mjs`、`services/line-api-tool.service.mjs`、`routes/line-api-tool.routes.mjs`、`index.mjs`、`routes/external.routes.mjs` |
| PR3 | Agent 工具面：`idd_linedata` 三工具（类型化参数、提示词索引、run 内落地、路径受限的 `stage_to_run`）；模块 `safeErrorCodes` 让类型化错误过工具边界；协议 W 更新 + 镜像同步 | `tools/modules/line-data.mjs`、`tools/{define,registry,server}.mjs`、`.claude/skills/industrial-watch-dispatch/{SKILL.md,references/protocols/watch.md}`、`.agents/skills` + `.hermes/skills` 镜像 |
| PR4 | 前端「API 工具」页（产线两栏 + 工具列表 / 编辑器 / 试调用卡 / 调用结果 / 缓存清理卡）；10 个 API 客户端方法；zh/en 文案；App 页签 | `app/frontend/src/components/lineapi/*.vue`、`api/index.js`、`App.vue`、`i18n/{zh,en}.js` |
| PR5 | 启动预拉取（控制台 `/start`、`/tasks`、对外 `/v1/analyze`）；调度复用（bundle / 必填参数校验）；值守复用（仅窗口型工具、周期 ≤ `default_hours`、空窗口 `empty_window` 中性跳过、健康 `empty_windows` / `data_stale`）；工作台在线取数选择器 | `routes/diagnosis.routes.mjs`、`routes/external.routes.mjs`、`services/data-source.service.mjs`（`prepullForRun` / `landedFolder`）、`services/schedule.service.mjs`、`services/watch-policy.service.mjs`、`engine/claude-client.mjs`、`DiagnosisView.vue`、`WatchPanel.vue` |
| PR6 | 假产线 API 夹具；E2E 脚本（真实第二后端实例）；文档；配置模板注释；计划状态与执行记录 | `app/backend/test/fixtures/fake-plant-api.mjs`、`scripts/e2e/line-api-e2e.mjs`、`scripts/e2e/line-api-e2e-entry.mjs`、`docs/{native-tool-modules,online-schedules,api-external,api-external-plugin-manual}.md`、`AGENTS.md`、`config/default.yaml` |

### 与计划的偏差（按实际实现落档）

1. **预拉取落点**：预取发生在 run 目录创建之前，所以 contract 工具落在**单数据集 bundle 子目录** `<ingest_root>/ingest-<tool_id>-u<uid>/<call_id>/`（CSV + `report_context.json` + `manifest.json`），run 以该文件夹为输入（`folderPath`）；文件型工具以落地单文件为输入。run 目录已存在时（Agent 运行中 `fetch_window`）直接落 `<runDir>/00_input/data/`，信封 `in_run:true`、`run_path:'00_input/data/<file>.csv'`。
2. **错误码与返回类型**：新增 `LINEAPI_UPSTREAM_UNREACHABLE`（网络错误，502，可重试）；`response.kind` 默认 `auto`（JSON→`file_url`/`json`，二进制→`raw`，其余→`csv_file`；HTML 一律 `LINEAPI_CONTENT_INVALID`）；表头无数据行且无水位 → `LINEAPI_EMPTY`，有水位 → 空窗口成功信封（`ok:true, empty:true`）。
3. **unknown source id**：引擎层保持 legacy 兼容码 `DATA_SOURCE_UNKNOWN`（404）；Agent 工具层（`idd_linedata.fetch_window`）对未知/他线工具返回 `LINEAPI_TOOL_UNKNOWN`（含 hint）。
4. **文件型工具**：落地前也在 `data_folders` 登记目录归属（与数据集一致），使运行可从落地文件启动。
5. **缓存清理语义**：`window_retention_days`（默认 7）按文件 mtime 清理已落地缓存单元（主文件 + 旁路文件；bundle 目录按单元处理），**只豁免存活 run**（`pending/running/awaiting_input` 的 `data_path` 及其子路径）；`0` 表示关闭自动清理（此时手动清理需显式 `before_days=0` 才清全部）；`raw/` 按 `raw_retention`（10）份数保留；审计 `audit_retention_days`（90）。启动时清理一次 + 每 `cache_sweep_interval_hours`（24）一次 + 手动 REST（`dry_run` / `before_days`），界面需"预览后才可确认"。
6. **值守**：`empty_window` 与 `duplicate_window` 均为 skip，不参与连续失败自动暂停；`health.empty_windows` 统计尾部连续空窗口（重复跳过不打断），`>= 3` 标记 `data_stale`。功能在策略保存与启用时都校验（仅窗口型、启用、周期 ≤ `default_hours`）；契约变更重置该工具水位。
7. **调度**：创建时校验工具必填参数（`SCHEDULE_PARAMS_REQUIRED`）；contract 工具按 bundle 目录作为 `folderPath` 输入（legacy 源保持单文件 `dataPath`）。
8. **前端**：组件拆为 6 个（比计划的 4 个多出 `LineApiTryCard` 与 `LineApiCacheCard`）；工作台（`DiagnosisView.vue`）增加"在线取数"开关与工具/窗口选择；`WatchPanel.vue` 展示空窗口健康提示与跳过原因翻译。
9. **兼容性小改**：`listDataSources({ user })` 增加产线可见性过滤（对外 `/v1/data/sources` 与工作台共用）；`claude-client.mjs` 的 `discoverDataFiles` 排除 `.report_context.json` / `.manifest.json` 旁路文件（否则文件夹输入会把旁路文件当数据文件）。
10. **测试文件组织**：路由测试并入 `line-api-tool-service.test.mjs`（路由用例）与 `line-api-prepull.test.mjs`，未单独建 `line-api-tool-routes.test.mjs`。

### 验收证据

- **单元 / 服务 / 集成**（临时库 + 临时数据目录）：
  `line-api-contract` 16/16、`line-api-policy` 5/5、`line-api-response` 7/7、`line-api-engine` 12/12、`line-api-tool-service` 10/10、`line-api-agent-tools` 4/4、`line-api-prepull` 7/7、`line-api-frontend-contract` 7/7、`line-data-tool` 11/11、`tool-server` 6/6、`data-source` 6/6、`data-source-watermarks` 8/8。
  邻近回归（分组）：`schedule` / `watch-*` / `dispatch-*` / `incident-*` / `production-line` / `knowledge-retrieval` / `memory-proposals` / `tool-*` 102/102。
- **E2E（真实第二后端实例）**：`node scripts/e2e/line-api-e2e.mjs` → **23/23 PASS**。覆盖：启动接线与 `/api/health.checks.lineApi`；会话 vs API token 权限；建工具 → 试调用（真请求不落地）→ 正式拉取（缓存 + 旁路文件 + 归一化 CSV）→ 缓存汇总与 dry-run 清理；控制台 `/start` 预拉取 + mock run 以 bundle 文件夹为输入跑至 completed；未知源 404 不建 run；对外 `/v1/data/tools`、`/v1/data/pull`、`/v1/data/sources` 与 API token 写拒绝（403 `HUMAN_SESSION_REQUIRED`）。
- **前端构建**：`cd app/frontend && npx vite build` 通过（新增 `LineApiToolsPage` 异步 chunk）。
- **全量后端电池**：`node --test --test-timeout=120000 --test-concurrency=4 test/*.test.mjs` → **756 tests / 756 pass / 0 fail**（92 个测试文件，EXIT=0，约 64 秒）。注：默认 `npm test`（并发 = CPU 核数、单测超时 40s）在本机并行负载下曾把既有 `engine-timeout` 的 ACP 用例与 `enhance-trigger` 套件挤到 40s 超时（两者单独复跑均通过：12/12、2/2），并可能因超时被杀而留下孤儿 `fake-hang.mjs` 子进程挂住输出管道；与本次改动无关，建议 CI/本机用上面的并发参数或单独复跑。
- **尚未完成**：§10.4 实机验收 A1–A6（需真实产线接口样例）；E1/E2/E6 的真实模型 run（`omp`/`claude`）受模型网关预算限制未在本轮执行（工具面已由 `line-api-agent-tools.test.mjs` 用真实 `bindToolRuntime` + MCP 传输验证）。
- **上线注意**：本轮未重启用户正在运行的后端（3210）；重启后首次启动清理器会按 `window_retention_days`（7 天）清理 `data/ingest-*` 下过期的缓存数据（run 的 `00_input/data/` 不受影响）。
