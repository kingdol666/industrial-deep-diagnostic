# IDD 对外集成 API 完整接口文档（/api/external/v1）

> 版本 v1.6（2026-12-25：新增**原生 HIL 人机交互**——`GET /v1/analyze/:runId`、`/v1/tasks/:taskId` 在等待人工时返回 `pending_hil`，`POST /v1/analyze/:runId/hil` 提交回答/审批；v1.5：新增**产线默认在线 API 自动注入**——`lineId` 且未给数据/源时自动预拉取该产线绑定的 `auto_default` API 工具（单源 bundle / 多源组合 `c_<hex>`），响应带 `source_default` / `source_default_ids`；`/v1/data/sources` 与工具列表新增 `auto_default`；v1.4：`auto` 第 9 意图（`industrial-auto-router`）与多源预取 `sourceIds`/`sources`；v1.3：wait 同步模式、提示词注入协议、产线记忆自动注入；§16 Results Library 不变）· Base URL：`http://<host>:3210/api/external/v1`（下文省写为 `{base}`）
> 通用响应信封：成功 `{"success": true, "data": …}`；失败 `{"success": false, "code": "…", "error": "…"}`
> 本文档逐端点给出**每个字段的类型、必填性、默认值、支持取值**。最后附错误码总表与接入配方。

---

## 1. 认证

所有 `/api/external/v1/*` 端点要求请求头：

```
Authorization: Bearer <token>
```

`<token>` 两种取值：

| token 类型 | 获取方式 | 有效期 | 适用 |
|---|---|---|---|
| 会话 JWT | `POST /api/auth/login` → `data.session_token` | 24 小时（env `AUTH_SESSION_TTL_HOURS` 可调） | 交互调试 |
| **API Token**（推荐） | `POST /api/auth/tokens` → `data.token` | 默认 30 天；可传 `expires_in_days`（1–365 整数）或 `null`（永久） | 外部系统长期接入 |

**签发 API Token**：

```
POST /api/auth/tokens        （需要 Bearer 会话 JWT）
 body: { "name": "my-integration",        // 必填，≤64 字符
         "expires_in_days": 90 }          // 可选：1-365 整数；null=永不过期；缺省=30
 response.data: { "id", "token": "idd_xxxx…",   // 明文仅此一次，请保存
                  "token_prefix": "idd_xxxx", "expires_at": "…" }
```

管理：`GET /api/auth/tokens`（列表，脱敏）、`DELETE /api/auth/tokens/:id`（吊销）、
`GET /api/auth/me`（验证当前 token，返回 `auth_type: "api_token"`）。
登录失败/无 token → **401 `AUTH_REQUIRED`**。

---

## 2. GET /capabilities — 能力发现

**Request**：无参数。

**Response `data` 字段**：

| 字段 | 类型 | 说明 |
|---|---|---|
| intents[].intent | string | 分析模式名，可直接填入 `/analyze` 的 `analysisIntent` |
| intents[].skill | string | 该模式内部执行的 skill |
| intents[].default | bool | 是否默认模式（deep-diagnosis） |
| harnesses[].id | string | 引擎名，可直接填入 `/analyze` 的 `harness` |
| harnesses[].label / runs_capable | string/bool | 展示名 / 是否支持 run 执行 |
| harnesses[].session_resume | bool | 是否能跨进程恢复会话（true 仅 claude / omp / goose / mock；其余引擎的「继续」走同引擎受控重建） |
| harnesses[].supported_intents | string[] | 该引擎可执行的 intent 列表（当前 14 引擎 × 9 intent 全支持） |
| results_index | bool | 是否提供分析结果库两级接口（恒为 true；见 §16） |
| results_endpoints | string[] | 结果库端点清单（索引 / 详情 / PATCH / 分类） |

**analysisIntent 支持值（9 个）**：

| 值 | 执行 skill | 产出 |
|---|---|---|
| `auto` | industrial-auto-router | Auto 自动路由：确定性选择最合适 specialist skill → `auto_route_decision.json` → 按选中 skill 协议执行并产出其工件 |
| `deep-diagnosis`（默认） | industrial-analysis-auto | 9 阶段根因诊断：竞争假设+证据链+`diagnostic-report.html` |
| `quick-screen` | industrial-sentinel | 哨兵快筛：`alert.json` + `sentinel/watch_report.md` + `quick_screen_report.html`（本体集成后另有 `01_ontology/` 四件套，见 §3.1 ontology 字段） |
| `online-diagnosis` | industrial-sentinel | 在线快筛（thin alias，与 quick-screen 同产出）：配合 `sourceId`/`sourceParams` 服务端预取或 Agent 的 `idd_linedata.fetch_window` 自取数 |
| `stability-report` | industrial-line-stability-report | 稳定性评分（0-100/A-D）+ `line_stability_report.html` + `line_stability_report.md`（本体集成后另有 `01_ontology/` 四件套；**内置改善建议步骤**：`advisory/` 三件套自动产出并嵌入报告第三章） |
| `doe-analysis` | industrial-doe-analyzer | DOE/工况分析 + 操作窗 `recommendations.json`（**内置改善建议步骤**：报告 §12 自动集成） |
| `experience-mining` | industrial-tuning-memory | 调优动作归因 + 经验条目 |
| `optimizer-campaign` | industrial-optimizer-loop | 布点寻优（只设计不下发参数） |
| `improvement-advisory` | industrial-improvement-advisor | **三重门分级建议**（数据/物理/归因门 → A/B/C 级）：`advisory/advisory_actions.json`（全部动作带 95%CI、验证/回滚条款）+ `chapter.md` + `improvement_advisory.html`（A 证据账簿版式）+ `optimizer_seed.json`（B 级 top-1 自动序列化，供 optimizer-campaign 消费）。数据撑不起建议时诚实输出 `not_actionable` + 处方清单（`prescriptions`），不编造建议 |

**harness 支持值（14 个）**：`claude`（推荐，真实 agent）· `omp`（推荐）· `mock`（集成测试，非真实分析）· `codex` · `dsh` · `opencode` · `gemini` · `copilot` · `cursor` · `crush` · `goose` · `hermes` —— 以上需本机已安装对应 CLI；未安装的引擎选中返回 409 `HARNESS_UNAVAILABLE`（**以 `GET /api/harness/availability` 的实时探测为准**，安装状态随机器变化）。

> **引擎两级能力（2026-11-18 实测澄清）**：`capabilities[].runs_capable` 标记引擎是否支持 run 执行。**只具备 `live` 会话能力的引擎（如 qwen）**：提交会被接受（202），但执行会诚实失败——请先看 `runs_capable` 再选 harness。`oneshot` 型引擎（pi 等）执行单次 CLI 调用，行为与驻留型不同。

> **专项 intent 的引擎支持面**：specialist intents（非 deep-diagnosis）的 intent 指令由 `buildIntentDirective` 注入，14 个引擎全部覆盖（claude / omp / acp 族 dsh·qwen·hermes / one-shot 族 gemini·copilot·cursor·crush·goose·pi / codex / opencode / mock），并把技能引用重定向到 intent 对应的 skill。若某引擎显式声明不支持某 intent，`/analyze` 返回 400 `INTENT_UNSUPPORTED_ON_HARNESS`（附 supported 列表），绝不静默跑错技能。deep-diagnosis 主链路不受影响。

---

## 3. POST /analyze — 发起分析

### 3.1 Request body 字段

| 字段 | 类型 | 必填 | 默认 | 支持值/约束 | 说明 |
|---|---|---|---|---|---|
| folderPath | string | ✓(与 dataPath/dataPaths 三选一) | — | 相对 `data/` 的文件夹名，如 `"bopet_demo"`；文件夹内至少 1 个可解析数据表 | 数据来源 |
| dataPath | string | 三选一 | — | 相对 `data/` 的单文件路径 | 单文件模式 |
| dataPaths | string[] | 三选一 | — | 多个相对文件路径 | 多文件模式 |
| analysisIntent | string | - | `deep-diagnosis`（sourceId/sourceIds 预取时默认 `online-diagnosis`） | §2 表中 9 值之一（含 `auto`）；其他值 → 400 `EXTERNAL_INTENT_UNKNOWN`（响应附 supported） | 分析模式 |
| preprocessingMode | string | - | `single_primary` | `single_primary` / `integrate_merge`；**仅 `stability-report`**（其他 intent 传 → 400 `PREPROCESSING_MODE_UNSUPPORTED_INTENT`）；integrate_merge = 受控时间轴融合（cadence 门 + 列审计） | 文件夹输入预处理策略 |
| harness | string | - | `claude` | §2 表中 14 值之一；未安装 → 409；未知 → 400 `HARNESS_UNKNOWN` | 执行引擎 |
| sceneName | string | - | 文件夹名 | 任意字符串（用于 run 命名与场景识别） | 场景名 |
| question | string | - | "" | 自由文本 | **分析目标**：进入报告 objective 与 agent 指令，越具体越好 |
| reportLanguage | string | - | `zh` | `zh` / `en` | 报告语言 |
| wait | bool | - | `false` | true/false | `true`=阻塞直到完成，响应即最终任务条目 |
| wait_timeout_minutes | number | - | 30 | ≥1 整数 | wait 模式阻塞上限 |
| lineId | string | - | — | 产线 UUID | 提供后 run 绑定产线：本体按场景复用、按需记忆工具按该产线授权 |
| knowledgePolicy | object | - | 产线作业默认 `{mode:"on_demand", own_line:true, references:[]}` | `mode`: `on_demand`/`disabled`；`own_line`: bool；`references`: ≤8 个 `{asset_id, version}` | 记忆策略；`on_demand` 需后端 `IDD_TRUSTED_KNOWLEDGE_RUNTIME=1` 且引擎为 claude/omp/codex/opencode |
| datasetRefs | array | - | `[]` | ≤8 个 `{asset_id, version}` | 受控物化的对照数据集引用 |
| maxTurns | number | - | 200 | 正整数 | agent 最大轮次 |
| timeoutMinutes | number | - | 引擎默认 | 正整数 | 单次执行超时 |
| ontologyMode | string | - | `auto` | `auto` / `full` / `reuse` / `extend`（`off` 仅 doe + dev override） | 本体策略；**`deep-diagnosis` / `doe-analysis` / `stability-report` / `quick-screen` 支持**（watch 两 intent 的确定性 prepare 阶段消费） |
| ontologyScene | string | - | 从数据推导 | 场景 key | 复用/扩展的本体场景；仅上述四个 intent |
| ontologySource | string | - | store 查找 | 本体资产路径 | 显式复用/扩展来源；仅上述四个 intent |
| ontologyDataStage | string | - | 从响应推导 | `design_only` / `collected` | DOE 本体阶段；仅 `doe-analysis` 消费 |
| ontologyDevOverride | bool | - | `false` | true/false | 仅调试时允许 DOE `mode=off`；仅 `doe-analysis` 消费 |
| sourceId | string | - | — | 已配置的数据源 id 或「API 工具」登记的 `tool_id` | 单源服务端预取：先拉取该命名源，再以落地结果启动 run（**不需要**同时给 folderPath/dataPath）；失败返回类型化错误（如 400 `LINEAPI_PARAM_REQUIRED`、404 `DATA_SOURCE_UNKNOWN`）且不建 run。若只给 `lineId` 且无任何数据/源字段，则自动使用该产线绑定的 `auto_default` API 工具（见 §3.2 说明） |
| sourceIds | string[] | - | — | 2–8 个同产线 contract 工具的 `tool_id`（不可重复） | 多源预取：依次拉取到各自 bundle，再组装为一个组合文件夹（`<ingest_root>/ingest-<primary>-u<uid>/c_<hex>/`：`<toolId>__*.csv` + 旁路文件 + `sources.json` + 合并 `report_context.json`）；run 以该文件夹为输入；非法/跨线 → 400 `LINEAPI_SOURCES_INVALID` / `LINEAPI_SOURCE_LINE_MISMATCH`。**多源 + `stability-report` 未显式给 `preprocessingMode` 时自动取 `integrate_merge`**；响应 `source_pull`（首源）+ `source_pulls`（全部） |
| sources | array | - | — | `[{ sourceId, params?, range?, filename? }]`（2–8 项） | 多源预取并允许每源独立参数/窗口/文件名（与 `sourceIds` 二选一） |
| sourceParams | object | - | `{}` | 工具声明的参数（见 `/data/tools`） | 预取参数（单源；多源用 `sources[].params`） |
| sourceRange | object | - | 工具默认窗口 | `{ hours }`（0.1–720）或 `{ start, end }` | 预取时间窗口（单源；多源用 `sources[].range`） |
| sourceFilename | string | - | 自动命名 | 纯 `*.csv` 文件名 | 预取落地文件名（单源；多源用 `sources[].filename`） |

> 对其余 analysisIntent（`experience-mining` / `optimizer-campaign`）传 ontology 字段会返回 **400 `ONTOLOGY_UNSUPPORTED_INTENT`**（不再静默忽略）。

### 3.2 Response

**默认（wait=false）→ 202**：

| 字段 | 类型 | 说明 |
|---|---|---|
| data.task_id | string | **任务 ID（`TASK-XXXX…`），非 wait 模式的跟踪凭据** |
| data.run_id | string | 内部运行 ID（stream/stop/chat 用） |
| data.status | string | 初始 `accepted` |
| data.links.task | string | 进度轮询地址（§5） |
| data.links.result | string | 结果读取地址（§6） |
| data.links.stream | string | SSE 流地址（§8） |
| data.links.status | string | run 视图地址（§7） |

**wait=true → 200**（完成时）：响应体 = `GET /tasks/:taskId` 的任务条目（含已入库 `result`，见 §6）。
**wait=true → 202**（超时仍运行）：同上条目 + `"wait": "timeout_still_running"`，继续轮询即可。

错误：400 `EXTERNAL_DATA_REQUIRED` / `EXTERNAL_INTENT_UNKNOWN` / `HARNESS_UNKNOWN`；409 `HARNESS_UNAVAILABLE`；401 `AUTH_REQUIRED`。

---


## 3A. 在线产线数据拉取（POST /data/pull）— 在线作业前置步骤

在线作业不需要调用方先把数据下载下来：服务端可按**预配置数据源**拉取，落盘为托管 CSV，再交给 `/analyze`。

### 3A.1 配置（`config/local.yaml`，已被 gitignore）

```yaml
integrations:
  data_sources:
    line_a_dcs:
      url: "https://line-a.example.internal/api/export"
      method: GET                # GET: params → query string；POST: params → JSON body
      format: csv
      headers: { Authorization: "Bearer ${LINE_A_TOKEN}" }   # ${VAR} 由配置加载器从环境变量展开
      timeout_ms: 30000
      max_bytes: 20971520
      default_line_id: "<line uuid>"   # 仅回显，便于调用方透传给 /analyze
      default_intent: quick-screen
security:
  data_pull_rate_limit: { window_ms: 60000, max: 30 }
```

### 3A.2 GET /data/sources

返回 `{ "sources": [{ "source_id": "line_a_dcs", "format": "csv", "max_bytes": 20971520, "default_line_id": "...", "default_intent": "quick-screen", "enabled": true, "profile": "window", "has_contract": true, "auto_default": false }] }`。
`auto_default: true` 表示「已启用 + 绑定该产线 + 窗口类契约工具 + 无必填手填参数」——该工具会进入产线默认自动注入集合（见 §3A.4 末尾）。
**只返回元数据**，不返回 URL、headers 或任何密钥。

> 返回的 sources 已按调用者的产线成员关系过滤：未绑线的 legacy 源对本线成员可见；绑定产线的工具/源只对该线成员可见。

### 3A.2a GET /data/tools — 已登记的产线 API 工具

返回当前调用者可见的 contract 工具（界面「API 工具」页与 YAML `request` 语法同源）：

```json
{"success":true,"data":{"tools":[{
  "source_id":"line_a_trend","name":"A 线纵拉趋势","description":"纵拉段趋势",
  "params":[{"name":"beginTime","in":"body","type":"datetime","required":false},
            {"name":"tag","in":"query","type":"string","required":true}],
  "time_range":{"start_param":"beginTime","end_param":"endTime","default_hours":24},
  "returns":"CSV 时间序列窗口","profile":"window","response_mode":"dataset","response_kind":"auto",
  "auto_default": false
}]}}
```

工具 id 即 `sourceId`。管理接口在控制台面（`GET/POST/PATCH/DELETE /api/lines/:lineId/api-tools`，需登录会话；API Token 只读与拉取）。

### 3A.3 POST /data/pull

```bash
curl -X POST "$BASE/data/pull" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{
  "sourceId": "line_a_dcs",
  "params": { "from": "2026-12-01T00:00:00Z", "to": "2026-12-01T02:00:00Z" },
  "filename": "linea-20261201-0200.csv"
}'
```

Contract 工具还接受 `range`（`{ "hours": 2 }` 或 `{ "start": "...", "end": "..." }`）与按 `param_specs` 的类型化 `params`；响应自动识别 CSV / JSON 记录 / JSON 列式 / 文件地址 / 原始文件（`format:"file"`）。成功信封含 `data_path`、`rows`、`time_range`、`sha256`、`warnings`；失败为 `{ ok:false, code, message, retryable, hint }`（见 `docs/plans/line-api-tool-integration-plan-2026-12-20.md` 错误目录）。

201 响应：

```json
{"success":true,"data":{
  "source_id":"line_a_dcs","folder":"ingest-line_a_dcs-u42","filename":"linea-20261201-0200.csv",
  "data_path":"data/ingest-line_a_dcs-u42/linea-20261201-0200.csv",
  "absolute_path":"D:/…/data/ingest-line_a_dcs-u42/linea-20261201-0200.csv",
  "context_path":"…/linea-20261201-0200.report_context.json",
  "manifest_path":"…/linea-20261201-0200.manifest.json",
  "bytes":18432,"sha256":"…","content_type":"text/csv; charset=utf-8",
  "validation":{"ok":true,"rows":240,"sample_interval_s":60,"cadence_ok":true,"warnings":[]},
  "fetched_at":"…","default_line_id":"…","default_intent":"quick-screen"
}}
```

安全边界（全部强制）：

- 调用方只能传 **`sourceId`**，不能传 URL（配置里的命名源 = 唯一可达目标，无 SSRF 面）；
- 仅 `http/https`；目标域名必须解析到公网地址，**拒绝 localhost、回环、私有、保留地址**；跨主机重定向直接拒绝；超时；流式字节上限（默认 20MB）；
- 仅接受 CSV/纯文本/octet-stream，HTML 登录页会 415；
- 文件名强制为纯 `*.csv`（无目录、无 `..`）；文件写入 `ingest_root/ingest-<sourceId>-u<userId>/`，目录行归属调用者；
- 凭据只来自环境变量/密钥服务；源码、示例和测试不得包含可用凭据字面量；
- 拉取有独立限流（`security.data_pull_rate_limit`）。

### 3A.5 数据契约（服务端校验）

拉取后由 `dataset-spec.service` 校验并生成旁路文件：

- 时间列 `timestamp/time/ts/时间`，ISO 8601 带时区；严格递增、无重复；cadence 由相邻差中位数估计，可用 `sample_interval_s` 约束；
- 信号列必须数值化；缺失率默认 ≤20%；最小行数按意图（quick-screen 120，stability/deep 50），可用 `min_rows` 覆盖；
- 列名单位后缀（`pressure_bar`）或 `report_context.units` 声明；不发明单位；
- 高频导出可用 `resample_to_s` 下采样（`mean`/`last`），禁止上采样；方法写入 `report_context.resample`；
- 每次拉取写 `<name>.report_context.json`（line_id/window/units/spec_limits/resample）与 `<name>.manifest.json`（sha256/rows/columns/cadence），供 stability/sentinel 读取。

### 3A.4 拉取 → 分析 → 复用

```bash
curl -X POST "$BASE/analyze" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{
  "dataPath": "data/ingest-line_a_dcs-u42/linea-20261201-0200.csv",
  "lineId": "<line uuid>",
  "knowledgePolicy": {"mode":"on_demand","own_line":true,"references":[]},
  "analysisIntent": "stability-report",
  "harness": "omp",
  "question": "这条产线过去 2 小时是否稳定？重点关注温度与厚度漂移。"
}'
```

`data_path` 就是普通 `data/` 路径，`/analyze` 的 `dataPath` 直接消费；`lineId` 让本体按场景复用、让完成后的发现回流该产线，下一次 run 可用 `idd_memory` 工具检索。

也可以一步预取：`/analyze` 传 `sourceId`（+ 可选 `sourceParams` / `sourceRange`），服务端先拉取，再把落地结果作为输入——contract 工具落入独立数据集文件夹（`<ingest_root>/ingest-<tool>-u<uid>/c_<id>/`，CSV + 旁路文件），run 以该文件夹为输入；`format:"file"` 的原始文件以单文件为输入。拉取失败返回类型化错误且不创建 run。

```bash
curl -X POST "$BASE/analyze" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{
  "sourceId": "line_a_trend", "sourceRange": { "hours": 24 },
  "lineId": "<line uuid>", "harness": "omp", "analysisIntent": "stability-report",
  "knowledgePolicy": {"mode":"disabled"},
  "question": "这条产线过去 24 小时是否稳定？"
}'
```

多源一步预取（同一产线上登记了多个子系统工具，例如温控 + 传动）：把 `sourceId` 换成 `sourceIds`（或带独立参数的 `sources`）。服务端按顺序预拉取，每源落到自己的 bundle，然后把所有数据表与旁路文件复制进主源缓存下的一个组合目录 `c_<hex>/`，写 `sources.json`（`run-multi-sources/1.0`）与合并 `report_context.json`；run 的 `data_path` 指向该组合目录。组合目录同样受数据缓存过期清理管理（被活跃 run 引用时保留），每条预拉取审计的 `run_id` 在 run 创建后回填。

```bash
curl -X POST "$BASE/analyze" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{
  "sourceIds": ["line_a_md_temp", "line_a_md_drive"], "sourceRange": { "hours": 12 },
  "lineId": "<line uuid>", "harness": "omp", "analysisIntent": "stability-report",
  "knowledgePolicy": {"mode":"disabled"},
  "question": "这条线过去 12 小时运行是否稳定？"
}'
```

多源 + `stability-report` 未传 `preprocessingMode` 时服务端默认 `integrate_merge`（受控时间轴融合：检查各表采样节奏一致后按 `time` 外连接合并，保留全部列并逐文件审计）；`auto` 意图则由路由决策里的 `suggested_preprocessing_mode` 指导选中 skill。**定时任务/值守每个 schedule 仍绑定单一 `sourceId`**（一条产线可登记多个工具并建多个 schedule），多源定时预取留待后续阶段。

**产线默认在线 API 自动注入（v1.5）**：在「API 工具」页为产线登记并启用窗口类工具（无必填手填参数）后，它们会被标记 `auto_default: true`（见 `/data/sources` 与 `/api/lines/:lineId/api-tools`）。调用 `POST /analyze` 时若只传 `lineId`，且未传 `folderPath/dataPath/dataPaths` 也未传 `sourceId/sourceIds/sources`，服务端自动预拉取该产线所有 `auto_default` 工具：
- 1 个工具 → 单源 bundle 输入（响应 `source_pull`）；
- 多个工具 → 组合输入文件夹（响应 `source_pull` + `source_pulls`，`stability-report` 默认 `integrate_merge`）；
- 未显式给 `analysisIntent` 时默认取 `online-diagnosis`；
- 响应附加 `source_default: true` 与 `source_default_ids: [...]`；异步 202、wait 完成与超时响应均带该标记。

```bash
# 只需 lineId：自动使用该产线绑定的全部默认 API 工具
curl -X POST "$BASE/analyze" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{
  "lineId": "<line uuid>", "harness": "omp", "analysisIntent": "stability-report",
  "sourceRange": { "hours": 12 }, "question": "这条线过去 12 小时是否稳定？"
}'
```

**单任务开关**：要关闭某个/某些默认工具，只需显式传 `sourceIds`/`sources` 的**子集**（如只传 `["line_a_md_temp"]`）；要改用本地数据，传 `folderPath`/`dataPath`/`dataPaths` 即可（显式数据优先于默认注入）。文件类/表类工具、需要必填参数的工具不会进入自动默认集合，必须显式指定。控制台工作台在同一语义下自动勾选产线默认工具并支持逐项取消勾选 / 恢复默认。


## 3B. 值守监控（Watchdog）— 定时快筛与自动派单

无人值守闭环的外部入口。策略/调度/事故/会话全部按产线隔离；权限与 Console 同语义（read/manage）。

| 方法/路径 | 说明 |
|---|---|
| `PUT /api/external/v1/watch/policies` | 保存值守策略。body 示例见下；缺 `task_brief`→400；返回 `{policy}`（含 `validation_hints[]` 未知模板变量提示） |
| `GET /api/external/v1/watch/policies?lineId=` | 读策略（未配置返回 `{policy:null}`） |
| `GET /api/external/v1/watch/overview?lineId=` | 策略 + schedule（next_run_at/last_status/last_error）+ health（armed/auto_paused） |
| `GET /api/external/v1/watch/session?lineId=&page=&page_size=&kind=` | 值班会话条目（新→旧）；`kind` ∈ cycle/dispatch/incident/system/compaction |
| `POST /api/external/v1/watch/run-now` | body `{lineId}` → 202 `{schedule_id, run_id, status, window, next_run_at}`（与 ticker 同一执行器） |

策略 body 关键字段（camelCase 别名同样接受：`taskBrief`/`cadenceMinutes`/…）：

```json
{
  "lineId": "<uuid>",
  "task_brief": "产线 {{line_name}} 窗口 {{window_from}}..{{window_to}} 快筛；既往经验：{{session_digest}}",
  "cadence_minutes": 15,
  "window_rows": 240,
  "auto_resolve_windows": 3,
  "session_digest_max_chars": 1600,
  "session_tail_entries": 8,
  "quiet_hours": { "start": "23:00", "end": "06:00" },
  "escalation": { "same_signature_window_h": 24, "max_dispatches": 1, "escalate_to": "improvement-advisory" },
  "route_overrides": [{ "match": { "rule_name": "MAHALANOBIS_OUTLIER" }, "intent": "deep-diagnosis", "priority": 80 }]
}
```

模板变量白名单：`{{line_name}}` `{{window_from}}` `{{window_to}}` `{{window_rows}}` `{{session_digest}}` `{{date}}`；
未知变量原样保留并在 `validation_hints` 提示。

`GET /capabilities` 的 `watch` 段声明字段/端点/事件（`incident_update`/`dispatch_update`/`watch_cycle`/`watch_health`）。
启用（arm）走 Console 的 `POST /api/lines/:id/watch/enable`（同一策略，外部视角可先 PUT 策略再由管理员启用）。

## 4. GET /tasks/:taskId — 实时进度轮询

**Request**：路径参数 `taskId`（`POST /analyze` 返回的 `task_id`；传 run_id 也会被自动识别）。

**Response `data` 字段**：

| 字段 | 类型 | 说明 |
|---|---|---|
| task_id / run_id | string | 双 ID |
| intent / harness / scene / objective | string\|null | 发起时的参数回显 |
| analysis_mode | string | `real` / `mock`——mock 引擎是集成测试替身，不执行真实分析、不承诺产物契约 |
| status | string | 任务生命周期：`accepted → running → completed | failed | stopped | interrupted` |
| created_at / started_at / finished_at | string\|null | ISO 时间戳（finished 仅终态有） |
| progress.events | number | 事件流累计事件数（实时增长 = agent 活跃） |
| progress.tools | number | 其中工具调用类事件数 |
| progress.phase | string | `queued` / `executing` / `awaiting` |
| progress.last_event | string | 最近一条事件类型 |
| links | object | task/result/stream/status 四个地址 |
| result | object\|null | **终态后入库的统一结果**（完成前为 null；结构见 §6） |
| error | string\|null | 失败原因（仅 failed） |

---

## 5. GET /tasks — 任务列表

**Response `data`**：任务条目数组（每项含 task_id/run_id/intent/harness/status/created_at）。
注意：任务注册表在后端内存中，**后端重启后清空**；run 本体不受影响（用 §7 run 视图继续取结果）。

---

## 6. GET /tasks/:taskId/result — 专属结果 API（终态后稳定可读）

**Request**：路径参数 `taskId`。

**Response 409**（未完成）：`code: "EXTERNAL_TASK_RUNNING"`，`data` 携带当前 status/progress——继续轮询即可。

**Response 200**（终态；**内容为任务管理对象入库副本，重复读取稳定不变**）：

| 字段路径 | 类型 | 说明 |
|---|---|---|
| data.task_id / run_id | string | 双 ID |
| data.status | string | 终态（completed/failed/stopped/interrupted） |
| data.finished_at | string | 完成时间 |
| data.error | string\|null | 失败原因（仅 failed） |
| data.result.summary | string | 结论摘要（≤1500 字符，取自报告结论节） |
| data.result.verdict | string\|null | 与该 run 工件一致的结论：deep-diagnosis 取 `Judge Score` 的判定（如 `ENDORSED`）；稳定性 `C · 波动`；哨兵 `alert · 742 alerts`；DOE `A · rsm_ccd`；经验 `playbook_hit · 1 playbook`；寻优 `exploiting · round 2`。历史 run 也会在读取时从工件派生 |
| data.result.score | number\|null | deep-diagnosis 为 Judge 分数；stability-report 为 0-100 稳定性评分（可含小数，如 `65.8`）；其余 specialist 模式不伪造分数，为 null |
| data.result.report_md | string | **完整分析报告 Markdown 全文** |
| data.result.report_md_url | string | md 的 API 读取地址 |
| data.result.files.workspace_path | string\|null | run 工作区路径 |
| data.result.files.report_md_path | string | report.md 的**磁盘绝对路径**（可直接读取） |
| data.result.files.html[].path | string | HTML 报告相对 run 目录的路径 |
| data.result.files.html[].abs_path | string | HTML 报告的**磁盘绝对路径** |
| data.result.files.html[].url | string | 带 token 即可在浏览器打开的 API 地址 |

**各 skill 的 HTML 产物约定**（出现在 `files.html` 里）：

| intent | HTML 产物（run 相对路径） |
|---|---|
| quick-screen | `sentinel/quick_screen_report.html` |
| stability-report | `line_report/line_stability_report.html`（含 `--doe-auto` 时另有 `line_report/doe_auto_run/report.html`） |
| deep-diagnosis | `diagnostic-report.html` |
| doe-analysis | `report.html` |
| experience-mining / optimizer-campaign | 暂无 HTML（`html: []`；md 报告正常返回） |

`report_md_path` / `abs_path` 直接指向磁盘真实文件（已验收存在）；`url` 需带
`?token=<API Token>` 在浏览器打开（HTML 内图片已自动注入 token）。

---

## 7. GET /analyze/:runId — run 维度统一视图（兼容保留）

**Request**：路径参数 `run_id`。**Response `data`**：§6 任务条目的同构视图 + `html_reports`
（相对路径字符串数组）。适合只拿到 run_id 的调用方（如从 `/api/history/runs` 过来的集成）。

---

## 8. GET /analyze/:runId/stream — SSE 流式

**Request**：路径参数 `runId`；`Accept: text/event-stream`。

**事件类型（`event:` 字段全部取值）**：
`status` · `message` · `tool_use` · `tool_result` · `thinking` · `system` · `stats` ·
`log` · `question`（HITL 提问）· `hitl_request` / `hitl_result` · `complete` · `error` ·
`task_progress` · `question_result` · `stream_event` · `unknown` ·
**`result`（收尾事件：统一结果，结构同 §6，之后流关闭）**。

---

## 9. POST /chat — 对话

**Request body**：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| run_id | string | ✓ | 目标运行 ID |
| message | string | ✓ | 发送给分析 agent 的消息（中文即可） |

**Response 200**：

```json
{ "success": true,
  "data": { "run_id": "…", "delivered": true,
            "mode": "session",          // session = 原会话续聊；rebuild = 同引擎受控重建
            "resumed": true,            // mode === "session"
            "reason": null } }          // rebuild 原因：engine_no_resume / no_session / resume_failed
```

**语义（任意 harness 都能「继续」）**：

- `mode: "session"`：引擎能跨进程恢复（claude / omp / goose / mock），消息**原样**发给该 run 的
  原 `session_id`，不注入任何额外提示词；agent 回复经该 run 的 SSE 流返回。
- `mode: "rebuild"`：引擎不支持会话恢复（codex / opencode / gemini / …），或该 run 没有可用
  `session_id`，服务端用**同一 harness / 同一 intent / 同一数据**重建分析，并把本条消息作为
  follow-up；事件流中先出现一条 `system(session_chat, mode=rebuild)` 说明条。
- 已完成 / 失败 / 停止的 run 都可以继续；soft-deleted run → 410 `RUN_DELETED`；pending run → 400 `RUN_PENDING`。

**Response 404**：`RUN_NOT_FOUND`（run 不存在——不再用它冒充「会话不可恢复」）。
**Response 409**：`RESUME_UNSUPPORTED`（既无可用会话、又无数据上下文可重建，附 `harness` / `run_id`）；
`RUN_HARNESS_MISMATCH`（记录的引擎与 session 归属冲突，拒绝静默换引擎）；`CHAT_TURN_BUSY`（同一 run 已有进行中的聊天回合）。

---

## 10. POST /analyze/:runId/stop — 停止

**Response 200**：`{ "success": true, "data": { "run_id": "…", "status": "stopped" } }`

---

## 11. GET /analyze/:runId — run 维度统一视图（兼容保留）

路径参数为 `run_id`。**Response `data`**：§6 任务条目的同构视图 + `html_reports`
（相对路径字符串数组）。适合只拿到 run_id 的调用方（如从 `/api/history/runs` 过来的集成）。

---

## 12. 数据文件夹要求（folderPath 指向的文件夹里放什么）

`folderPath` 相对于服务器 `data/` 目录（前端 Data 页上传/建的文件夹即在此）。文件夹内：

| 内容 | 必要性 | 说明 |
|---|---|---|
| 数据表 ≥1 份 | ✅ | `data/` 系统支持的格式：CSV（utf-8；line-stability-report 另支持 GBK 回退）、TSV、XLSX/XLS、Parquet、JSON（行对象数组）。首行列名，一行一时刻/记录，含一个时间列 + 数值参数列 |
| `ontology.json` | 可选 | 挂本体后机制校验/语义加权生效（line-stability-report） |
| `report_context.json` | 可选 | line-stability-report 上下文：scenario/objective/group_col/group_filter/inspection_cols/spec_limits/weights |
| 历史段 + 监视窗两段数据 | sentinel 建议 | quick-screen 的 agent 会按哨兵协议自行拆分，或接受单表冷启动 |
| 参考工艺文档 | 可选 | analysis-auto 会作为 L2 证据读取 |

数据量下限：line-report ≥50 行；sentinel watch ≥60 行（建基线 ≥100 稳态行/组）；
analysis-auto 建议 ≥100 行（>10 万行自动抽样）。上传入口：`POST /api/files/upload/...`
（或前端 Data 页拖拽）。

---

## 13. 错误码总表

| HTTP | code | 场景 | 处理 |
|---|---|---|---|
| 401 | AUTH_REQUIRED | 缺/错 token | 重新登录或换 API Token |
| 400 | EXTERNAL_INTENT_UNKNOWN | 未知 analysisIntent | 按 supported 列表修正 |
| 400 | EXTERNAL_DATA_REQUIRED | 未提供数据来源 | 补 folderPath/dataPath |
| 400 | HARNESS_UNKNOWN | 未知 harness | 按 capabilities 修正 |
| 400 | ONTOLOGY_UNSUPPORTED_INTENT | 对不支持的 intent 传了 ontology 字段 | 只用 deep-diagnosis / doe-analysis / stability-report / quick-screen，或去掉字段 |
| 400 | PREPROCESSING_MODE_UNKNOWN / PREPROCESSING_MODE_UNSUPPORTED_INTENT | preprocessingMode 值非法 / 用于非 stability-report intent | 修正值或去掉字段（仅 stability-report 支持） |
| 400 | VALIDATION_ERROR | token 参数不合法 | 见 error 信息 |
| 400 | INTENT_UNSUPPORTED_ON_HARNESS | 该引擎显式声明不支持此 intent | 按 supported 列表换 intent 或引擎 |
| 400 | RUN_PENDING | 对尚未执行的 pending run 发聊天 | 先 `POST /diagnosis/execute/:runId` |
| 404 | RUN_NOT_FOUND | run 不存在 | 检查 ID |
| 409 | HARNESS_UNAVAILABLE | 引擎未安装 | 换已安装引擎 |
| 409 | EXTERNAL_TASK_RUNNING | 结果未就绪 | 继续轮询 |
| 409 | RESUME_UNSUPPORTED | 会话不可恢复且无数据上下文可重建 | 重新发起分析 |
| 409 | CHAT_TURN_BUSY | 同一 run 已有进行中的聊天回合 | 等待该回合结束 |
| 409 | RUN_TERMINAL | stop 一个已终态 run | 读取当前状态，不要重复 stop |
| 400 | RESULTS_QUERY_INVALID / RESULT_PATCH_INVALID / SUMMARY_READONLY | 结果库查询/编辑校验（§16） | 见 §16.4 |
| 403 | RESULT_FORBIDDEN | 编辑非属主结果 | 换属主或管理员凭据 |
| 404 | RESULT_NOT_FOUND | 结果 id 不存在/软删/未完成 | 检查 result_id |
| 202 | — | wait 超时仍运行 | 继续 GET /tasks/:taskId |

---

## 14. 接入配方

### 14.1 异步 + 轮询（推荐，适配真实引擎）

```python
import requests, time

BASE = "http://localhost:3210/api/external/v1"
HDR = {"Authorization": "Bearer <idd_xxxx API Token>"}

# 1) 发起（非 wait → 拿 task_id）
r = requests.post(f"{BASE}/analyze", headers=HDR, json={
    "folderPath": "bopet_demo", "analysisIntent": "stability-report",
    "harness": "claude", "sceneName": "my-analysis",
    "question": "重点关注熔体压力与薄膜厚度"}).json()
task_id = r["data"]["task_id"]

# 2) 轮询进度
while True:
    t = requests.get(f"{BASE}/tasks/{task_id}", headers=HDR).json()["data"]
    print(t["status"], t["progress"])
    if t["status"] in ("completed", "failed", "stopped"):
        break
    time.sleep(15)

# 3) 取入库结果（含 md 全文与文件路径）
res = requests.get(f"{BASE}/tasks/{task_id}/result", headers=HDR).json()["data"]
print(res["result"]["summary"], res["result"]["files"]["report_md_path"])
for h in res["result"]["files"]["html"]:
    print("HTML:", h["abs_path"])
```

### 14.2 SSE 流式

```python
import requests, json
with requests.get(f"{BASE}/analyze/<run_id>/stream",
                  headers=HDR, stream=True, timeout=1800) as resp:
    event, data = None, None
    for line in resp.iter_lines(decode_unicode=True):
        if line.startswith("event:"): event = line[6:].strip()
        elif line.startswith("data:"):
            data = json.loads(line[5:])
            if event == "result":           # 统一结果收尾
                print(data["result"]["report_md"][:500]); break
```

---

## 15. 行为与状态说明

- 任务状态机：`accepted → running → completed | failed | stopped | interrupted`；
  `running` 期间 `progress.events` 持续增长（claude 引擎为流式分片计数，数值偏大属正常）。
- 任务注册表在后端**内存**中：后端重启后 `GET /tasks` 清空，但 run 永久保存在
  `data/diagnostic.db`，用 `GET /analyze/:runId`（run 视图）仍可取全部结果。
- specialist 模式（quick-screen/stability-report 等）不走 9 阶段 judge 门，因此
  `result.score/verdict` 为 null——质量结论在报告与 HTML 内（稳定性报告自带 81 分制评分）。
- 纯分析边界：所有模式只产报告与告警，绝不向产线下发参数。

---

## 16. Results Library — 分析结果库（摘要索引 → id → 详情）

每个**已完成**的分析在 `analysis_results` 表中有一条扁平记录（`result_id = run_id`）。
摘要由确定性提取器在完成时自动生成（零 LLM，数字可溯源到 `sources` 中的工件字段）；
`description`（≤2000 字符）与 `tags`（≤16 项）可由用户/Agent 通过 PATCH 编辑；
索引卡片返回 `display_text = description || summary`。控制台同源镜像路由
`GET|PATCH /api/results(…)` 与外部路由同实现。启动时幂等回填历史完成 run（只增不改）；
行缺失时详情接口即时派生并标注 `"derived": true`。

> **可整合性保证（2026-10-25 实测）**：`idd_` API Token 全链路可用（索引 → 详情 → 直读
> report.md / 全部 HTML / 全部工件 JSON → 关键数字回溯 `sources`）；六个意图共 35 个工件
> 文件经 API 全部可读可解析。验收脚本：`results-requirements-check`（42/42）、
> `results-api-acceptance`（37/37）、`results-aws-integration`（87/87）、
> `results-ui-check`（19/19，原生输入）。

### 16.1 GET /results — 摘要索引（Agent 先看这个）

| Query | 默认 | 说明 |
|---|---|---|
| `q` | — | 匹配 title/description/summary/scene/tags（大小写不敏感） |
| `intent` | — | 6 值之一 |
| `category_id` | — | run_categories.id |
| `tag` | — | 单标签精确匹配 |
| `scene` / `harness` | — | 精确匹配 |
| `min_score` | — | `score >= min_score` |
| `sort` | `created_desc` | `created_desc` / `created_asc` / `score_desc` |
| `limit` / `offset` | 50 / 0 | limit 上限 200 |
| `brief` | false | true = 省 token 模式（无 key_numbers，display_text 截 160 字符，单卡 ≤ ~600 字符） |

**Response `data`**：`{ total, limit, offset, results: 卡片数组 }`，卡片不含 report.md 全文：

```json
{
  "result_id": "837404b0", "title": "accept_api_837404b0",
  "description": null,
  "display_text": "该产线在本时段总体运行波动（65.8 分，C 级）…最需关注：yield_pct。 数据 864 行…",
  "intent": "stability-report", "scene": "accept_api", "harness": "claude",
  "score": 65.8, "verdict": "C · 波动",
  "category_id": null, "tags": [],
  "key_numbers": { "score": 65.8, "grade": "C", "label": "波动", "top_concern": "yield_pct" },
  "has_report": true, "has_html": true,
  "created_at": "2026-10-22 14:15:05", "completed_at": "2026-10-22 14:33:12"
}
```

### 16.2 GET /results/:resultId — 完整详情

Query：`include_md`（默认 true 携带 report.md 全文；false 只给 `report_md_url`）。

**Response `data`**（节选）：`result_id` / `title` / `description` / `summary` / `summary_json`
（`{conclusion, key_numbers, data_profile, artifacts, sources}`，sources 把每个数字钉到
`工件路径#json字段`）/ `metadata`（`report_md{path,bytes}`、`html[]`、`artifacts[]`、
`duration_ms`、`engine`、`model`、`data_fingerprint`、`ontology_hit`）/ `report_md` 全文 /
`files.html[]`（含 `abs_path` 与 `/api/files/workspace/asset/…` URL）/ `run{run_id,status,
session_resumable}` / `derived`。软删除的 run → 404。

### 16.3 PATCH /results/:resultId — 编辑（description/tags/title/category_id）

Body 至少一项：`{ "description"?: string|null ≤2000, "tags"?: string[] ≤16 项单项 ≤40 字符,
"title"?: string ≤200, "category_id"?: string|null }`。`title`/`category_id` 委托给 run 行
（与 History 同一套校验/归属规则）。响应 200 + 更新后的详情。

### 16.3a 分类管理（结果面，与 /api/history/categories 同一实现）

| 端点 | 方法 | 说明 |
|---|:--:|---|
| `/results/categories` | GET | 调用方可见的分类，各带 `result_count`（按索引可见性口径：本人 + 遗留 NULL 归属行） |
| `/results/categories` | POST | `{name ≤60}` 创建 → 201；重名 409 `CATEGORY_EXISTS`；空名 400 |
| `/results/categories/:id` | PATCH | `{name}` 重命名（属主校验，403/404 同 History） |
| `/results/categories/:id` | DELETE | 删除分类；结果的 category 引用被清空（绝不删结果） |
| `/results/categories/:id/results` | GET | **分类描述视图**：该分类下全部结果，每条含 `description` 与 `display_text`（未编辑的回落自动摘要）；`limit/offset` 同索引 |

描述视图响应 `data`：`{ category{id,name,result_count}, total, limit, offset,
results:[{result_id,title,description,display_text,intent,score,verdict,tags,created_at,completed_at}] }`。
他人分类一律 404 `CATEGORY_NOT_FOUND`（不确认存在性）。控制台 `/api/results/categories*` 与外部
`/api/external/v1/results/categories*` 同实现同语义。

### 16.4 错误码（结果库新增）

| HTTP | code | 场景 |
|---|---|---|
| 400 | RESULTS_QUERY_INVALID | intent/sort/min_score/limit 非法 |
| 400 | RESULT_PATCH_INVALID | PATCH body 校验失败（空 body、超长、类型错） |
| 400 | SUMMARY_READONLY | 试图改 summary（改 description） |
| 403 | RESULT_FORBIDDEN | 非属主编辑 |
| 404 | RESULT_NOT_FOUND | id 不存在 / run 软删除 / run 未完成 |
| 409 | CATEGORY_EXISTS | 分类重名（同名创建） |
| 404 | CATEGORY_NOT_FOUND | 分类不存在 / 非本人分类（不确认存在性） |

### 16.5 Agent 接入配方（索引 → 详情 → 分类 → 分类描述视图）

```python
# 1) 摘要索引（省 token）：list → 挑 id
cards = requests.get(f"{BASE}/results", headers=HDR,
                     params={"brief": "true", "q": "yield"}).json()["data"]["results"]
picked = cards[0]["result_id"]
# 2) 详情（引用 summary_json.key_numbers，数字可溯源）
detail = requests.get(f"{BASE}/results/{picked}", headers=HDR).json()["data"]
print(detail["score"], detail["summary_json"]["key_numbers"], detail["metadata"]["report_md"]["bytes"])
# 3) 需要时给结果补一段描述/标签
requests.patch(f"{BASE}/results/{picked}", headers=HDR,
               json={"description": "收率波动的基准分析，复用于对比", "tags": ["yield", "baseline"]})
# 4) 建分类 → 归档（category_id 落在 run 行，索引卡片即时回显）
cat = requests.post(f"{BASE}/results/categories", headers=HDR,
                    json={"name": "收率异常"}).json()["data"]
requests.patch(f"{BASE}/results/{picked}", headers=HDR, json={"category_id": cat["id"]})
# 5) 从分类查看全部结果的 description（未编辑的回落 display_text）
view = requests.get(f"{BASE}/results/categories/{cat['id']}/results", headers=HDR).json()["data"]
for row in view["results"]:
    print(row["result_id"], row["description"] or row["display_text"])
# 6) 删除分类只清引用、不删结果；结果详情仍可读
requests.delete(f"{BASE}/results/categories/{cat['id']}", headers=HDR)
```

---

## 17. 执行提示词注入协议（外部调用者需要知道的）

外部调用**不需要**自己拼分析提示词。`POST /analyze` 在 spawn 引擎时由后端确定性组装完整
prompt（claude / omp / codex / opencode / acp 族 / one-shot 族全部引擎同一契约），注入以下
分段（按序拼接；组装证据可复现，见本节末"实测锚点"）：

| 分段 | 作用 | 何时注入 |
|---|---|---|
| Runtime Protocol | 管道纪律：skill 协议绑定、子 agent 委派、本体接地、竞争假设、禁止跳步、产物校验、语言规则 | 全部 intent（resume 时不注入） |
| Skill 预摘录 | `SKILL.md` 前 8000 字符作为权威参考 | deep-diagnosis（systemPrompt） |
| **Analysis Intent Directive** | 专项意图改派：声明本 run **不跑** 9 阶段管线；`Executing skill: <skill>. FIRST read .claude/skills/<skill>/SKILL.md in full`；强制先跑 setup.mjs 建工作区；`preprocessStep`（stability 数据预处理）/`htmlStep`（quick-screen、improvement-advisory 的确定性 HTML 步骤）；unit 规则（单位缺失写"单位未声明"，禁止从品名推断）；最后必须写 report.md | 非 deep-diagnosis 的全部 intent |
| **Ontology Directive** | 本体阶段硬门：profile 感知（doe / stability / sentinel / improvement 各有确定性 prepare 命令与 `ONTOLOGY_BRIEF_REQUIRED` 门），reuse 模式给出 ≤60s 快路径，CP-2 校验 + 发布回 store | 按intent 白名单（§3.1 ontology 字段） |
| Enhancement Directive | E0–E8 增强管线开关 | 仅 deep-diagnosis |
| **Line Memory Directive** | 跨 run 产线记忆（L5 级先验）：共识/候选/线索 + 纪律声明（"必须用本次数据重新验证；与本次数据冲突时以本次为准；禁止直接复制旧结论"） | 该产线已有记忆时自动注入（fresh spawn；resume 不注入） |

**对调用方的含义**：你只需要传 `analysisIntent` + 数据路径 + 可选的 ontology/line-memory 策略字段，
引擎收到的就是"按对应 skill 规范作业"的完整约束 prompt——skill 规范（SKILL.md + agent-protocol.md）
是绑定契约，agent 不得跳步、不得编数（"Every number you report must come from a tool executed
during this run — never fabricate"）。

实测锚点（2026-11-18）：mock 引擎同步/异步两模式均跑通（§14 配方）；注入分段长度
runtime 2161 / intent 1962 / ontology 1138 / lineMemory 动态 chars，绑定行
`ANALYSIS_INTENT: stability-report` + `Executing skill: industrial-line-stability-report. FIRST
read …` 均真实出现在组装后的 prompt 中（存证 `.runtime/acceptance/injection-proof-prompt.md`）。

## 18. 产线记忆与本体复用（越用越懂产线）

当前实现是**按需工具**，不是启动时整段预注入：

1. **记忆（读）**：run 绑定 `lineId` + `knowledgePolicy.mode=on_demand` + 后端 `IDD_TRUSTED_KNOWLEDGE_RUNTIME=1` 时，Agent 获得 `idd_memory` 工具：
   - claude：原生 `tool_use`（`mcp__idd_memory__memory_search` / `memory_get`）；
   - omp：`mcp__idd_memory_memory_search` 等命令（由适配器归一为同一 canonical 块）。
   结果固定为 **L5 历史先验**，每次调用写入 `knowledge_retrievals` 审计；事件流对输入/结果脱敏。`on_demand` 支持续聊/继续（resume）：每轮会话在恢复前重新执行 preflight 授权（产线成员权限、run 归属、引用版本、受信运行时与 runner 门禁），任一条件失效即拒绝。
2. **本体（读）**：`idd_ontology` 的 `ontology_overview/lookup/impact/diff` 在 claude/omp 的每次 run（含 resume）可用；先读本次 run 目录的 `01_ontology/ontology.json`，再回落 store 中该场景最新发布版本。场景由宿主解析，调用方不能把工具指向别的场景。
3. **回流（写）**：run 到达 `completed` 时，完成钩子从允许清单工件抽取 findings（稳定性发现/漂移、快筛告警、诊断结论、DOE 效应、调优归因、campaign 状态、改善动作/目标冲突），追加到产线 findings 并重算共识。`mock` 引擎不计入，且 mock 不支持 `on_demand`——验收请用 claude/omp。
4. **Agent 主动提案（人工门）**：Agent 可调用 `memory_propose`（同 `idd_memory` 模块）提交 `{subject, detail, evidence_refs[], kind}`；证据必须是本次 run 目录内真实存在的相对路径（1–5 个），每 run ≤5 条。提案默认 `pending`，**不进入检索/共识**；人工在复核面板（`GET /api/memory-proposals?run_id=`、`PATCH /:id`、`POST /:id/approve|reject`，需登录会话 + 产线权限）确认后才写入 `diagnosis_review_revisions`，`memory_search` 才以 `local_review` 返回。拒绝永不检索；状态变化进 `memory_proposal_audit`。
5. **共识规则不变：≥3 次独立观察（不同 run、数据窗重叠 ≤50% 或间隔 ≥7 天）且方向无冲突 → consensus；同一数据窗重复跑不虚增。治理 API 在 console 面 `/api/line-memory/*`；外部 v1 暂不开放写操作。
6. **本体自迭代**：Agent 可写 `05_review/ontology_proposals.json`，确定性校验后按“增补自动 / 修正需双佐证 / 删除待人工”分级应用，版本链可追溯。

**含义**：同一产线跑得越多，后续分析越“懂”这条线；但工具返回始终是可反驳的 L5 先验，不是事实，Agent 必须用本次数据核验。

### 18.1 快速验证配方（真实引擎）

```bash
# 1) 拉取一段产线数据（见 §3A）
curl -X POST "$BASE/data/pull" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json"   -d '{"sourceId":"line_a_dcs","params":{"from":"2026-12-01T00:00:00Z","to":"2026-12-01T02:00:00Z"}}'

# 2) 第一次真实分析（omp/claude），绑定产线并按需记忆
curl -X POST "$BASE/analyze" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{
  "dataPath":"data/ingest-line_a_dcs-u42/<file>.csv","lineId":"<uuid>",
  "knowledgePolicy":{"mode":"on_demand","own_line":true,"references":[]},
  "analysisIntent":"quick-screen","harness":"omp","question":"跑哨兵快筛并生成告警与 HTML"}'

# 3) 完成后查看产线记忆沉淀（console 面）
curl "http://<host>:3210/api/line-memory/lines" -H "Authorization: Bearer $TOKEN"

# 4) 第二次 run 让 Agent 调 memory_search（同一 lineId/策略）：
#    "先调用 idd_memory.memory_search 检索 temp_c，再开始分析"
```


## 19. 原生 HIL（Human-in-the-loop）交互

当运行中的引擎发起原生人工交互时（OMP `ask` 工具 / `extension_ui_request` 的 `ask|form|confirm|select|input|editor`，Claude `AskUserQuestion` / 权限审批，ACP/Codex/OpenCode 权限或 OpenCode `question.asked`），run 暂停为 `awaiting_input`，等待调用方回答后在同一引擎进程内继续：

```json
// GET /v1/analyze/{runId} 或 GET /v1/tasks/{taskId} 的响应中:
"pending_hil": {
  "hilId": "hil_run_<runId>_...",
  "kind": "form",                 // question | form | confirm | select | input | editor | approval
  "harness": "omp",
  "nativeMethod": "form",
  "title": "...", "message": "...",         // 视 kind 而定
  "questions": [ ... ],                     // kind=question
  "fields": [ ... ], "cards": [ ... ],      // kind=form（OMP 表单 HTML 已被安全解析为结构化字段）
  "options": [ ... ],                       // kind=select / approval
  "toolName": "Bash", "input": { ... }      // kind=approval
}
```

作答端点：

```
POST /v1/analyze/{runId}/hil
 body: { "hilId": "hil_run_...", "response": { ... } }
```

`response` 按 kind 传递（也可省略 `hilId` 取该 run 最新待答项）：

| kind | response |
|---|---|
| `question` | `{ "answers": { "<questionId 或题面>": { "selectedOptions": ["标签"], "customInput": "补充" } } }`（兼容旧式 `{ "<题面>": "答案" }`） |
| `form` | `{ "data": { "<字段name>": "值" | ["多选值"] | true/false | 数值 } }`（hidden 字段由服务端合并；booldeck 卡片为布尔值） |
| `confirm` | `{ "confirmed": true }` |
| `select` | `{ "value": "选项文本" }` |
| `input` / `editor` | `{ "value": "文本" }` |
| `approval` | `{ "approved": true }`（或 `{ "optionId": "..." }`；可带 `message`） |
| 取消任意请求 | `{ "cancelled": true }` |

- 成功 `200 { success:true, data:{ run_id, hilId, status:"answered", answered:true } }`；无待答项或不属于该 token 的 run → `404 HIL_NOT_FOUND`。
- 未作答时 `GET /v1/analyze/{runId}` 的 `status` 保持 `awaiting_input`（`wait:true` 的 `/v1/analyze` 也会在该状态返回，调用方轮询 `pending_hil` → POST 回答 → 继续轮询/SSE）；SSE `/v1/analyze/{runId}/stream` 同时推送 `hil_request` / `hil_result` 事件。
- 无人值守 run（watch / 调度 / 派单）不会停泊：事件中记录 `hil_request`（`unattended:true`）与 `hil_result`（`status:"cancelled"`, `response.reason:"unattended"`），引擎自动继续/失败。
