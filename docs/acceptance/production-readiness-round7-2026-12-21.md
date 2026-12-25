# 验收报告（第七轮）：配置驱动在线 API 接入 → 工具注入 Agent → 定时作业自然触发 → 全部分析类 skill 设计审查 — 2026-12-21

- **任务**：对 `idd-doe-impl` 工业深度诊断系统（IDD）做一轮实机验收：用户输入配置驱动接入外部产线 API → 注册工具 → 试调/拉数 → 分析作业与参数下发（console / 定时 / 外部 API 三入口）→ 工具自动注入 Agent → 定时任务自然 tick 执行 → 记忆/经验复用、产线分割、context 按需注入核验；并审查 `.claude/skills/` 全部分析类 skill 设计对连续加工生产（薄膜双拉 / BOPET）异常分析诊断业务的适配性。
- **基线**：沿用 R6 工作树（未提交；本轮工作树仅新增 `config/local.yaml` 的 `integrations.line_api.allow_hosts: ["127.0.0.1"]` 一行，见 §1）。
- **环境**：主后端 `http://127.0.0.1:3210`（pid 173504，env `IDD_TRUSTED_KNOWLEDGE_RUNTIME=1`、`HTTPS_PROXY/HTTP_PROXY=http://127.0.0.1:7890`、`NO_PROXY=localhost,127.0.0.1,::1`、`LINE_API_R7_PLANT_TOKEN=r7-plant-secret-20261221`）+ 前端 5180 + 托管 RAG 8764（pid 204756）+ 本轮新增的**模拟 BOPET 产线 API**（`http://127.0.0.1:55374`，pid 181568，Node 脚本 `.runtime/acceptance/round7-20261221/r7-plant-serve.mjs`）。
- **模型网关**：`ustc/qwen-flash`（omp v19.8.4，`--thinking=medium`）。本轮 00:00 后额度刷新，03:39 起实机作业；当夜网关首包延迟约 1–9 分钟、明显慢于 R6，直接导致两轮 35 min 时限的 run 被 `omp_timeout` 中止（见 §4.3、§10），随后以 90 min 时限重跑得证。
- **验收账号**：`e2e_ontology`（user id 21，role=user；会话 token + `idd_` API token 双身份）；隔离负向测试另建非成员账号 `r7_outside_*`。
- **本轮脚本与状态**：全部落在 `.runtime/acceptance/round7-20261221/`（`r7-plant-serve.mjs`、`r7-http.cjs`、`r7-q.cjs`、`r7-tail.cjs`、`r7-isolation.mjs`、`result-isolation.json`、`r7-tool-create.json`、`r7-runA-start.json`、`r7-runC-start.json`、`r7-schedule-create.json`、`r7-schedule-create-v2.json`、`plant.log`、`plant-state.json`、`skill-outline.json`、`local.yaml.bak`、`state.json`）。

## 0. 结果总表

| 能力/环节 | 载体 | 结果 |
|---|---|---|
| 启动与服务健康 | 主实例 3210 | `GET /api/health` → `status: ok`、`database: ok`、`rag ok(managed 8764)`、`scheduler {enabled: 4, due: 0, last_error: null, watch {armed: 2, auto_paused: 1}}`、`lineApi {enabled: true, tools: 6, file_tools: 0}` |
| 配置驱动 API 接入（用户输入契约） | `POST /api/lines/:id/api-tools` `r7_bopet_trend` | 201 创建；`auth_state: [{ref: "env:LINE_API_R7_PLANT_TOKEN", set: true}]`；契约不存明文密钥 |
| 接入负向门 | 同上 | API token 写工具 → 403 `HUMAN_SESSION_REQUIRED`；`token_ref: "env:JWT_SECRET"` → 400 `LINEAPI_CONTRACT_INVALID`（"环境变量 JWT_SECRET 不在放行前缀内（LINE_API_）"） |
| 工具 test（试调用） | `POST .../api-tools/r7_bopet_trend/test`（2h） | 200 OK：121 行 × 9 列、`encoding gb18030`、`delimiter ;`、列名按 `column_map` 归一（`time,preheat_temp_C,stretch_temp_C,tdo_stretch_temp_C,tdo_set_temp_C,md_speed_m_min,td_speed_m_min,die_pressure_bar,thickness_um`）、时间归一并转 ISO UTC、`cadence_ok: true`、`data_path: null`（不落盘），`call_id c_119e394f54e942bc9d74` |
| 工具 pull（拉数落盘） | `POST .../api-tools/r7_bopet_trend/pull`（24h） | 201：1441 行 × 9 列、112 527 B、sha256 `92dfcd7c4ff0625d3e7ebbeaf822480ba982d3e64e8b2cef0cd2fbc4f401f898`、`landing: cache`、bundle（csv + `.manifest.json` + `.report_context.json`）落到 `data/ingest-r7_bopet_trend-u21/…`；本地复核 sha256 一致；数据自身越限 221 行（膜厚 min 49.809 / max 52.2，规格 49–51） |
| 外部 API 面取数 | `GET /v1/data/tools`、`POST /v1/data/pull`（API token） | tools 含 `r7_bopet_trend`；pull 1h → 422 `LINEAPI_DATASET_INVALID`（有效行 61 < 最小 120）；pull 2h → 201（121 行，`call_id c_eb7317b3565042f69ab5`） |
| 外部 API 作业全流程（`POST /v1/analyze` + `sourceId` 自动预拉取，API token） | Run E `633bdde8`（task `TASK-MXWAYLH1-KB4D`） | 202 accepted → prepull `c_57059778d03e4be7ab9d`（1441 行）→ **completed**（20:32:35Z → 20:47:11Z，14.6 min，258 事件）；`verdict: "alert · 130 alerts"`（high 71 / warn 59）；`GET /v1/tasks/TASK-MXWAYLH1-KB4D/result` 200 返回 `verdict` + `report_md`；`memory_propose` 2 条；findings 52→68、proposals 57→59、results 319→320、mined +`633bdde8` |
| 工具自动注入 Agent（omp） | `knowledge_retrievals`、`line_api_calls`、事件流 | ✅ `idd_memory` / `idd_linedata` MCP 工具随 run 自动挂载并被 agent 实际调用：R7 共 **15 次 agent 通道检索**（10×`memory_search` ok，item_count 6–8；4×`memory_get` ok 1；1×`memory_search` no_match；按 run：A 1 + B 2 + C 3 + D 1 + E 8）；`fetch_window`（purpose=`agent`，Run A `c_b008ac88…` 与 Run C `c_6111ee77…`，各 1441 行落到 run `00_input/data/`）、`stage_to_run` → `00_input/watch_window.csv`；Run D `idd_memory.memory_search`/`memory_propose` 直接以 MCP 工具名出现在事件流；Run E 走 `sourceId` 预拉取 bundle（`00_input/data.csv` 112 527 B 由服务端预拉取落盘，agent 不再调 `fetch_window`） |
| 实机 quick-screen（console 入口，timeout 90） | Run C `2fe90533` | **completed**（20:15:52Z → 20:24:38Z，≈8.8 min，158 事件）；`verdict: "alert · 126 alerts"`（`outcome_source: sentinel/alert.json#status`）；产物 `report.md`(11 049 B)、`sentinel/alert.json`(139 747 B)、`quick_screen_report.html`(174 151 B)、`watch_report.md`(25 457 B)、`00_input/context/line_memory.json`(21 933 B)、`01_ontology/*`；agent 通道检索 3 次（search ok 6 / get 1 / get 1）；`line_api_calls` `c_6111ee77…`(agent, 1441 行) → `00_input/data/`；`memory_propose` 2 条；完成后 findings 27→38、proposals 53→55、results 317→318、`state.json` mined 加入 `2fe90533` |
| 定时任务自然 tick（timeout 90） | Schedule `dd5e4a38-…` → Run D `07b293c0` | tick 于 `20:16:00.066Z` 自动 claim → 拉数 `c_ef82a9ed…`（1441 行）→ 建 run D → **completed**（20:29:45Z，13.75 min，194 事件）；`verdict: "alert · 122 alerts"`；`data_schedule_runs` id 1769 **completed**（finished_at 20:29:45.197Z）；`data_schedules.last_status=completed`、`next_run_at=2026-12-21T20:16:00.066Z`；产物 `report.md`(9 817 B)、`quick_screen_report.html`(156 985 B)、`sentinel/{alert.json,watch_baseline.json,watch_config.json,watch_report.md}`、`00_input/context/line_memory.json`；检索 1 次（search ok 8）；`memory_propose` 2 条；findings 38→52、proposals 55→57、results 318→319 |
| 超时保护与对账（35 min 两轮） | Run A `e0e6eb88`、Run B `42736439`（schedule `679a880c-…`） | 两者在 35 min 到点被 `omp_timeout` 中止 → run `failed` + 错误串、事件流 `status failed`/`complete`、`data_schedule_runs` id 1760 `failed`（finished_at 20:15:30.061Z）、`data_schedules.last_status=failed`、`next_run_at` 顺延 24h；失败 run 不触发记忆入库（findings 27、proposals 53、results 317 均未变）✅ |
| 隔离与多租户（非成员账号 / 无认证） | `r7-isolation.mjs` → `result-isolation.json` | **19 / 19 PASS**：线内 11 个面一律 404 `LINE_NOT_FOUND`/`RUN_NOT_FOUND`；无认证 401 `AUTH_REQUIRED`；外部 `data/tools`/`data/pull`/`analyze`/`results` 均不含目标线内容 |
| 记忆 / 经验复用 / 产线分割 / context 注入 | DB + `data/line_memory/` + run 工作区 | 设计核验通过（§6）；实机 memory-first 命中（`knowledge_retrievals` agent 通道 15 行：A 1 + B 2 + C 3 + D 1 + E 8）；完成钩子：findings 27→68（+41）、proposals 53→59（+6）、results 317→320（+3），`state.json` mined runs 6→9；`line_memory.json` 快照落盘（Run C/D 各 21 933 B；Run E 38 533 B、entries 13→24、`injected_text` 683→923 字符）；`review-context` 返回 R6 人工确认 takeaway（human_reviewed 1） |
| 全部分析类 skill 设计审查 | `.claude/skills/` 27 个 skill | 见 §7（结论：**架构适配连续生产**，统计/协议/门禁成熟；领域化（双拉工艺）与"连续性"（rolling baseline、工况切换、换规格）仍需补齐，给出 8 条具体缺口与建议） |

## 1. 验收环境与动作时间线（CST，2026-12-21）

| 时间 | 动作 | 结果/ID |
|---|---|---|
| 03:36 | 备份 `config/local.yaml` → `local.yaml.bak`；在 `integrations:` 下加 `line_api: {allow_hosts: ["127.0.0.1"]}`；重启后端 | 旧 pid 181320 → 新 **pid 173504**；日志 `.runtime/accept-r7-backend.log` |
| 03:37 | 启动模拟 BOPET 产线 API（55374） | `r7-plant-serve.mjs`：`POST /api/v1/trend/query`（bearer 校验；错 token → 401 `token expired`）、`/control/state`、`/control/token`、`/control/empty-next`；GBK 分号 CSV（说明行 + 中文表头 + 每分钟一行 + 合计行）；每天 10:00–14:00 注入异常段（TDO 拉伸区温度 +5.5 °C、模头压力 +0.85 bar、横拉速度 −3.5 m/min、膜厚 +2.1 µm 越过 USL 51.0），40 分钟渐入渐出 |
| 03:38 | 注册工具 `r7_bopet_trend`（`r7-tool-create.json`）→ test → pull | 201 / 200 / 201；call ids `c_119e394f…`(test)、`c_8a2e5058…`(api pull) |
| 03:39:51 | Run A：`POST /api/diagnosis/start`（`r7-runA-start.json`；omp；quick-screen；source `r7_bopet_trend` 24h；`knowledgePolicy on_demand own_line`）→ `POST /api/diagnosis/execute/e0e6eb88` | 预拉取 `c_f9f6dcb80b134e018e95` → run `e0e6eb88` running |
| 03:40:29 | Schedule `679a880c-0346-4028-9c0a-a475529d29c3`（`r7-schedule-create.json`，timeout 35）经 scheduler 自然 tick claim | 拉数 `c_d535d0e1d46b4352b44b` → Run B `42736439`；`data_schedule_runs` id 1760 started；`next_run_at` 推到 2026-12-21T19:40:28.975Z |
| 03:43 | 隔离负向测试 `r7-isolation.mjs` | 19/19 PASS |
| 03:47–04:03 | 外部 API 面复核 | `/v1/data/tools` 含 `r7_bopet_trend`；`/v1/data/pull` 1h→422（61<120）、2h→201（121 行） |
| 03:55–04:14 | Run A 业务执行（见 §3.2） | `memory_search` ok(6)、`fetch_window`(agent)→1441 行、`stage_to_run`→`watch_window.csv`、`build_baseline`、`sentinel watch` 119 alerts、6/6 门禁 PASS … |
| 04:14:56 / 04:15:30 | Run A / Run B 到 35 min 时限 | `failed`：`Query stopped: omp_timeout`；对账落库（§4.3） |
| 04:15:52 | Run C：console 入口重跑（timeout 90，`r7-runC-start.json`），预拉取 `c_14ad87a25f03499794c8` | run `2fe90533` running |
| 04:15:56 | Schedule `dd5e4a38-5391-4f38-b444-48fc2e1bf7be`（timeout 90，`r7-schedule-create-v2.json`，startNow） | 20:16:00.066Z tick → 拉数 `c_ef82a9ed58e14e57b116` → Run D `07b293c0`；`data_schedule_runs` id 1769 started |
| 04:32:35 | 外部 API 入口：`POST /api/external/v1/analyze`（API token，`r7-runE-external.json`；`sourceId r7_bopet_trend`、`sourceRange 24h`、`sourceParams.tagGroup TDO`、`analysisIntent quick-screen`、omp、`knowledgePolicy on_demand own_line`、`timeoutMinutes 60`） | HTTP 202：`task_id TASK-MXWAYLH1-KB4D`、`run_id 633bdde8`；服务端预拉取 `c_57059778d03e4be7ab9d`（1441 行）→ `data/ingest-r7_bopet_trend-u21/c_57059778…/` 作为 run 数据目录 |
| 04:32–04:47 | Run E 业务执行（`r7_external_api_bopet_quick_screen`） | agent 读数据 → 本体/哨兵基线（prior 模式）→ 告警 130 → 记忆检索 8 次 → `memory_propose` 2 条 → `report.md`；**20:47:11Z completed**（14.6 min，258 事件）；`GET /v1/tasks/TASK-MXWAYLH1-KB4D/result` → 200（`verdict: "alert · 130 alerts"`） |

## 2. 配置驱动在线 API 接入（全程走用户可输入的契约，不经代码）✅

### 2.1 契约字段与前端入口

- **契约结构**（`r7-tool-create.json`，完全对应 `docs/plans/line-api-tool-integration-plan-2026-12-20.md` 的 `line-api-tool/1.0`）：`tool_id` / `name` / `description` / `enabled` + `request{method,url,auth{type,token_ref},body.encoding}` + `params[]`（`in: body|query|path`、`type: string|number|datetime|enum`、`template: "{{start}}"/"{{end}}"`、`format`、`default`、`options`）+ `time_range{start_param,end_param,default_hours}` + `response{kind: csv_file, encoding: auto, delimiter: auto, header_row, skip_footer_rows, time_column, time_format, column_map{中文列→英文标准名}}` + `dataset{profile: window, default_intent, sample_interval_s, min_rows, timezone, units{}, spec_limits{thickness_um:{lsl:49.0,usl:51.0}}}`。
- **用户输入面**：前端 `lineapi` 页签（`LineApiToolsPage.vue` + `LineApiToolEditor.vue` + `LineApiTryCard.vue` + `LineApiCacheCard.vue` + `LineApiCallResult.vue`，`App.vue` `currentTab === 'lineapi'`，`api/index.js` 有 `list/get/create/update/delete/test/pull/listLineApiCalls/getLineApiCache/sweepLineApiCache` 全套接口）——即"输入对应 api 连接需要的参数 → 形成契约 → 试调/拉取 → 落成数据源 → 可被作业选用"是产品化路径，不是脚本路径。本轮全部用同一批 REST 接口（`/api/lines/:id/api-tools`）驱动，等价于 UI 表单提交。
- **凭据治理**：`auth.token_ref` 只接受 `env:LINE_API_*` 引用；`auth_state` 只回显 `{ref, set}`（不回显值）；工具表/调用记录/日志均无明文密钥（本轮 grep 复核）。
- **`integrations.line_api.allow_hosts`**：本机 55374 属于环回地址，默认被 SSRF 守卫拦截；通过 `config/local.yaml` 显式放行 `127.0.0.1`。该字段目前**仅文件层可配、无 UI/接口**（见 §10 观察④）。

### 2.2 负向门（契约与权限）

| 测试 | 结果 |
|---|---|
| 用 API token 调 `POST /api/lines/:id/api-tools` | 403 `HUMAN_SESSION_REQUIRED`（接入配置类写操作必须人类会话） |
| `auth.token_ref: "env:JWT_SECRET"`（非 `LINE_API_` 前缀） | 400 `LINEAPI_CONTRACT_INVALID`："环境变量 JWT_SECRET 不在放行前缀内（LINE_API_）" |
| 错 bearer（`/control/token` 改成别值） | 产线侧 401 `{"code":401,"message":"token expired"}` → 工具调用 `ok:0`、`line_api_calls` 记失败 |
| 外部 API 面 `/v1/data/pull` 窗口过短（1h → 61 行） | 422 `LINEAPI_DATASET_INVALID`："有效行数 61 < 最小值 120"（`cadence_ok` 与 `min_rows` 双门） |
| 非成员访问该线任何接口（§6） | 404 `LINE_NOT_FOUND`（不泄露存在性） |

### 2.3 test（试调用，不落盘）

`OK：拉取成功 121 行 × 9 列`；`request.params = {beginTime: "2026-12-21 01:37:21", endTime: "2026-12-21 03:37:21", tagGroup: "TDO"}`（按 `timezone: Asia/Shanghai` 渲染模板、按 `format: YYYY-MM-DD HH:mm:ss` 传参）；`encoding: gb18030`（`auto` 嗅探结果）；`delimiter: ";"`；`column_names` 已用 `column_map` 归一；`time` 列按 `YYYY/MM/DD HH:mm:ss` 解析为 ISO-8601 UTC；`header_row: 2`、`skip_footer_rows: 1`（说明行与合计行被跳过）；`cadence_ok: true`；`data_path: null`（test 不落盘）；call_id `c_119e394f54e942bc9d74`。

### 2.4 pull（拉数落盘 → 数据源 bundle）

`201 拉取成功 1441 行 × 9 列`；`bytes 112527`；`sha256 92dfcd7c…f898`（本地 re-hash 一致）；`landing: cache`；`folder: ingest-r7_bopet_trend-u21`；产物目录含 `*.csv` + `*.manifest.json`（sha256/bytes/rows/columns/source call）+ `*.report_context.json`（`units`/`spec_limits`/`weights`/`window`/`timezone`/`source`，供下游 dataset-spec 归一化：`spec_limits` 直接进 `report_context`，成为 sentinel `--ontology` 的规格来源）；`call_id c_8a2e5058b7514028a0a9`。本地数据核查：1441 行、膜厚 min 49.809 / max 52.2 µm、越 [49,51] 共 221 行。

### 2.5 外部 API 面（同一工具的对外出口）

- `GET /api/external/v1/data/tools`（API token）→ 200，6 个工具，含 `r7_bopet_trend`（`params` 三项：`beginTime`/`endTime`/`tagGroup`，`time_range.default_hours: 24`，`default_intent: quick-screen`，`managed: ui`，`enabled: true`）。
- `POST /api/external/v1/data/pull`（API token）→ 1h：422 `LINEAPI_DATASET_INVALID`；2h：201（121 行、9 列、`call_id c_eb7317b3565042f69ab5`、`in_run:false`、`landing: cache`）。

## 3. 工具注入 Agent 与业务执行

### 3.1 注入机制（静态走查 + 运行期实证）

- **按 attempt 隔离的 MCP 挂载**（`app/backend/src/engine/omp-client.mjs` `prepareToolAttempt`）：每次 spawn 生成临时 `PI_CODING_AGENT_DIR`，写入 `mcp.json`（`idd_ontology`、`idd_memory`、`idd_linedata` 三个 loopback MCP server；Authorization 头值写环境变量**名** `IDD_TOOL_AUTH_<SERVER>`，真实 bearer 只进子进程 env），`--only-mcp=idd_ontology,idd_memory,idd_linedata`、`--no-prewalk --no-title --no-extensions`；用户 `models.yml`/`config.yml` 只读拷贝，不拷 `auth/session` 库。
- **工具目录注入 prompt**：`toolCatalog`（由 broker 生成）在每个 attempt（含 resume）拼进 system prompt 尾部；`buildMemoryToolDirective` 在 `on_demand` 策略下追加"先查记忆"指令；`buildLineMemoryDirective()` 返回空串（不预填历史结论，强制按需调用 `idd_memory` 才注入）。
- **启动握手校验**：omp `ready` → `get_state` 校验 model/baseUrl 与工具命令确实出现在 systemPrompt/dumpTools，缺任一 → `failStartup`（本轮运行未见失败，run `2fe90533` 会话 JSONL 中 `idd_memory`/`idd_linedata`/`idd_ontology` 出现计数 15/14/9）。
- **会话内工具命名**：`mcp__idd_memory_memory_search` / `mcp__idd_memory_memory_get` / `mcp__idd_memory_memory_propose`；`mcp__idd_linedata_list_sources` / `fetch_window` / `stage_to_run`（每 attempt 预算 3 次，仅 line-bound run 挂载）。
- **知识运行时门**：`knowledgePolicy on_demand` 要求 `IDD_TRUSTED_KNOWLEDGE_RUNTIME=1` + runner 足量，否则 jobs 启动期直接拒绝（`assertKnowledgeExecutionPolicy`）。

### 3.2 Run A（`e0e6eb88`，console 入口，35 min 截断前）已实证的注入与调用

| 证据 | 内容 |
|---|---|
| `knowledge_retrievals` | `…53bfb47c`：`run_id e0e6eb88`、`attempt_id bc366bbc…`（非 NULL＝agent 通道）、`action search`、`outcome ok`、`item_count 6`，03:55:03 |
| 事件流 seq 51–53 | `mcp__idd_linedata` `fetch_window` → `{"ok":true,"message":"拉取成功：1441 行 × 9 列","tool_id":"r7_bopet_trend",…}`；`stage_to_run` → `{"staged_csv":"00_input/watch_window.csv","staged_context":"00_input/report_context.json","in_run":true}` |
| `line_api_calls` | `c_b008ac889b614d4a9e39`：`purpose=agent`、`run_id=e0e6eb88`、`ok=1`、`http_status=200`、`rows=1441`、`bytes=112527`、`data_path=workspace/diagnostic-runs/202612201951019_iddline_e0e6eb88/00_input/data/…` |
| 工作区产物 | `00_input/data/r7_bopet_trend-…csv(+.manifest.json/.report_context.json)`、`00_input/watch_window.csv`、`01_ontology/{ontology_brief.json,ontology_brief.md,ontology_coverage.json,ontology_reuse.json,ontology.json}`、`sentinel/{alert.json(147 KB, 119 alerts),watch_baseline.json,watch_report.md(25 KB)}` |
| 门禁 | S1–S5 哨兵快筛自检 **6/6 PASS**（枚举字面量、schema 校验、strict extra keys、storm self-check、zero-LLM source、zero-LLM flag） |
| 运行时环境 | 该 run 因 35 min 到点 `omp_timeout` 中止（见 §4.3）；行为本身证明：工具注入→按需检索记忆→按需拉数→落到 run 目录→复用本体→哨兵基线/快筛→门禁自检 的真实链路 |

> 说明：Run A 的 `idd_memory` 检索命中 6 条（历史线级 findings 27 条中按 query 匹配到 6 条候选）；`ontology_reuse.json` 显示 `sentinel_ontology_prepare.py` 命中并复用了已有本体（`scene "offline-data_diag"`，0 列先验知识 → 后续由数据探测补全），说明本体复用路径真实走通（细节见 §6）。另：Run A 的 `fetch_window` 由 agent 经 `mcp__idd_linedata` MCP CLI 发起（事件流 seq 51–53），`stage_to_run` 把窗口落到 `00_input/watch_window.csv`。

### 3.3 Run C（`2fe90533`，console 入口，timeout 90）✅ completed

- **终态**：`completed`（created 20:15:52Z → updated 20:24:38Z，≈8.8 min；158 事件：status / user_message / thinking / tool_use / tool_result / message / stats / complete）。`complete.data`：`verdict: "alert · 126 alerts"`、`outcome_source: "sentinel/alert.json#status"`、`workspacePath: workspace/diagnostic-runs/202612202017535_iddline_2fe90533`、`reportPath: …/report.md`。
- **业务结论**（`report.md` 11 049 B）：status alert（high 65 / warn 61），膜厚 `thickness_um` row 361–601 连续越上规格限 51 µm（222 行，峰值 52.201 µm @ 03:48:58 本地时段），与 `die_pressure_bar`（r=0.996）、`tdo_stretch_temp_C`（r=0.990）、`td_speed_m_min`（r=−0.964）同窗强耦合；C3 检出 1 个 `REGIME_CHANGE_NEW`（row≈365）与越限起点吻合；`memory-first` 命中 L5 记忆（`pressure_bar` 10.77%/天 漂移先验，方向核验一致）。
- **产物**：`report.md`（11 049 B）、`sentinel/alert.json`（139 747 B，gate 6/6 PASS）、`sentinel/quick_screen_report.html`（174 151 B）、`sentinel/watch_report.md`（25 457 B）、`00_input/context/line_memory.json`（21 933 B，`contract_version: line-memory-brief/1.0`、`entries 13`、`human_reviewed 1`、`injected_text` 683 字符）、`01_ontology/{ontology.json 1 575 B, ontology_brief.json, ontology_coverage.json, ontology_reuse.json}`、`00_input/data/r7_bopet_trend-…csv`（agent 拉取）+ `00_input/watch_window.csv`（staged）。
- **工具调用**：`knowledge_retrievals` 3 行（agent 通道，`attempt_id` 非空）：`search ok 6`、`get ok 1`、`get ok 1`；`line_api_calls` `c_6111ee77df74486e9e59`（purpose=`agent`、ok、1441 行、112 527 B、落 `…/202612202017535_iddline_2fe90533/00_input/data/…`）；`mcp__idd_linedata_list_sources` 核对 + `fetch_window` + `stage_to_run`。
- **记忆写入**：`memory_propose` 2 条（pending）：
  - `MP-70053394-4394-42e4-993d-32cc7ccd2b1b`（observation）"BOPET 双拉产线膜厚越上规格与模头压力/TDO拉伸温/横拉速度的同窗强耦合漂移"；
  - `MP-fdda4372-052f-4d6e-9ded-a0c6e7ad9ce6`（observation）"本线快筛基线缺 operating_windows 导致 C2 漂移投影长期不可用"。
- **完成钩子**：`data/line_memory/06e8ee95…/findings.jsonl` 27 → **38**（+11）；`state.json.mined_run_ids` 加入 `2fe90533`、`last_consolidated` 20:24:38.868Z；`consensus.json` 重算（entries 20）；`analysis_results` 新增行 `result_id 2fe90533`（intent quick-screen、`user_id 21`、summary"快筛状态 alert，126 条告警，SPC 判异 124，多变量离群 0，告警最多参数 stretch_temp_C…"）；`analysis_results` 总数 317 → 318。

### 3.4 Run E（`633bdde8`，外部 API `POST /api/external/v1/analyze` + `sourceId` 自动预拉取，API token）✅ completed

- **提交**：`r7-runE-external.json`（`lineId`、`sourceId: "r7_bopet_trend"`、`sourceRange: {hours: 24}`、`sourceParams: {tagGroup: "TDO"}`、`analysisIntent: "quick-screen"`、`harness: "omp"`、`sceneName: "r7_external_api_bopet_quick_screen"`、`knowledgePolicy: {mode: "on_demand", own_line: true, references: []}`、`timeoutMinutes: 60`、`question`：按 industrial-sentinel 协议快筛 + memory-first + memory_propose）。`POST /api/external/v1/analyze`（`idd_` API token）→ **202**：`task_id TASK-MXWAYLH1-KB4D`、`run_id 633bdde8`、`links{task,result,stream,status}`。
- **服务端预拉取**（`external.routes.mjs:264 prepullForRun`）：`line_api_calls` `c_57059778d03e4be7ab9d`（purpose=`prepull`、ok、1441 行、`data/ingest-r7_bopet_trend-u21/c_57059778…/`）；`diagnostic_runs` 行 `data_path: data/ingest-r7_bopet_trend-u21/c_57059778d03e4be7ab9d`、`timeout_minutes 60`、`line_id 06e8ee95…`、`scene_name r7_external_api_bopet_quick_screen`。
- **终态**：**completed**（20:32:35Z → 20:47:11Z，14.6 min，258 事件；124 次 `tool_use`：`bash` 72 / `eval` 40 / `read` 10 / `write` 2）。任务态：`GET /api/external/v1/tasks/TASK-MXWAYLH1-KB4D` → `status: completed`、`progress.phase` 终态；`GET /api/external/v1/tasks/TASK-MXWAYLH1-KB4D/result` → **200**：`result.verdict: "alert · 130 alerts"`、`result.report_md`（11 055 B 全文）、`result.score: null`；`GET /api/external/v1/analyze/633bdde8` → 200 completed。
- **产物**（`workspace/diagnostic-runs/202612202035255_iddline_633bdde8/`）：`report.md` 11 055 B、`sentinel/alert.json` 150 445 B（`status: alert`、alerts 130、high 71 / warn 59）、`sentinel/quick_screen_report.html` 176 106 B、`sentinel/watch_report.md` 26 192 B、`sentinel/watch_baseline.json` 8 325 B、`watch_baseline_ontology.json` 9 716 B、`00_input/{data.csv, watch_window.csv}`（各 112 527 B，`sha256 4524108d…`）、`00_input/context/line_memory.json` 38 533 B（`line-memory-brief/1.0`，entries 24、human_reviewed 1、`injected_text` 923 字符、`stats.findings 52`）、`01_ontology/{ontology.json 7 754 B, ontology_brief.json 9 019 B, ontology_coverage.json 5 062 B, …}`、`run_manifest.json` 4 561 B。
- **业务结论**（`report.md`）：膜厚 `thickness_um` 单点越上限 `52.201 µm`（index 436，稳健 z=14.56，超 USL 51 约 1.2 µm）+ 542–564 段 SPC 判异（峰值 `51.434 µm`）；`tdo_stretch_temp_C` 单点 `190.53 °C`（z=8.69）；`die_pressure_bar` 单点 `5.47 bar`（z=18.17，全窗最强单参数离群）；`td_speed_m_min` 单点 `164.01 m/min`（z=−8.19）；C4 多变量离群 **243** 行（最大 d²≈29996）；C3 1 个 `REGIME_CHANGE_NEW`（index 1109）；C2 膜厚投影 50.05 µm、斜率 −0.000109/h、距边界 9622 h（info）；稳态映射 abnormal 35 / marginal 15 / steady 1303 / transition 88。报告明示"纯分析（PURE ANALYSIS），只给告警与核查建议，不下发任何参数"。
- **工具与记忆**：`knowledge_retrievals` **8 行**（agent 通道，20:43:37–20:44:35Z）：`search ok` ×5（item_count 8/6/8/8/7）、`get ok 1` ×2、`search no_match` ×1；`memory_propose` 2 条（pending）：`MP-ee615bf2-5337-4080-9bd5-3f13cfee63b9`（observation：膜厚越限与 TDO 拉伸区温度/模头压力/横拉速度漂移快筛结论）、`MP-21dd7253-214d-4059-b3e6-a722b5342fcd`（observation：多参数联合漂移与 C3/C4 工况变化点快筛经验）。**注意时序**：E 的检索发生在 sentinel 脚本产出 alert.json 之后（run 启动后 ~11 min），不是 prompt 字面要求的"先查记忆"——`memory-first` 是 prompt 级指令，执行顺序受 agent 随机性影响；但"按需检索不预填 prompt"的机制本身生效（`line_memory.json` 快照 + `idd_memory` 调用记录均在）。
- **完成钩子**：`findings.jsonl` 52 → **68**（+16，Run E 16 条）；`consensus.json` entries 25；`state.json.mined_run_ids` 加入 `633bdde8`（共 9 条，`last_consolidated` 20:47:11.245Z）；`memory_proposals` 57 → 59；`analysis_results` 新增 `result_id 633bdde8`（quick-screen、`user_id 21`、summary"快筛状态 alert，130 条告警，SPC 判异 121，多变量离群 243，告警最多参数 stretch_temp_C…"），总数 319 → 320。
- **三入口一致的旁证与差异**：同一 24 h 窗口、同一工具的 3 次 completed run（C 126 alerts / D 122 / E 130）告警数与"膜厚越限"口径不同（C 报 222 行越上规格限、D 报 221 行越 [49,51]、E 报单点越限 + SPC 判异段），源于各轮 agent 对 sentinel 基线模式（self baseline vs prior / `ontology_declared` 声明窗口、越界严重度封顶）的选择不同——属 agent 编排随机性，记入 §9 观察⑩。

## 4. 定时任务与参数下发

### 4.1 作业/分析参数的下发面（三入口）

- **console**（`POST /api/diagnosis/start` + `/execute/:runId`）：`harness`、`sceneName`、`analysisIntent`、`lineId`、`sourceId`、`sourceParams{tagGroup:"TDO"}`、`sourceRange{hours:24}`、`knowledgePolicy{mode:"on_demand",own_line:true,references:[]}`、`userQuestion`、`timeoutMinutes`、`reportLanguage` —— 即"用户配置"进入 run 的全部字段，均落在 `diagnostic_runs` 行上并可回放（本轮 Run A/C 均按此下发并生效）。
- **定时任务**（`POST /api/schedules`）：`lineId/sourceId/intent/harness/cadence_seconds/params/knowledgePolicy/question/reportLanguage/timeoutMinutes/startNow` —— `createSchedule` 校验必填参数（工具参数模板除外）、知识策略只收 `mode/own_line`、`on_demand` 要有可信运行时；tick 时按 `target: {kind:'bundle'}`、无 range 用工具 `default_hours=24` 拉数 → 自动建 run（scene `online_<lineId 无横线>`）。
- **外部 API**（`POST /api/external/v1/analyze`，`idd_` API token）：同一组字段（`lineId/sourceId/sourceRange/sourceParams/analysisIntent/harness/sceneName/question/knowledgePolicy/timeoutMinutes/reportLanguage`）——R6 以 `folderPath` 实机验证；**本轮 R7 以 `sourceId` 实机 Run E `633bdde8`**（服务端 `prepullForRun` 自动拉数成 bundle → 以 bundle 目录为输入 → completed；返回 202 + `task_id/run_id/links`，`/v1/tasks/:id/result` 取回 `verdict + report_md`，见 §3.4）。

### 4.2 定时任务自然 tick（schedule `dd5e4a38-…` → Run D `07b293c0`）

- 20:15:55.990Z 创建（`startNow:true`）→ 未做任何手工触发；**20:16:00.066Z** scheduler（15 s 节拍）自动 claim：`data_schedule_runs` id 1769 `started`（`run_id: 07b293c0`）、`line_api_calls` `c_ef82a9ed58e14e57b116` purpose=`schedule` ok 1441 行、`diagnostic_runs` 新行 `scene_name online_06e8ee95dee94111988802750429038b`、`timeout_minutes 90`、`next_run_at` 顺延 24h。
- 拉数落地 bundle：`data/ingest-r7_bopet_trend-u21/c_ef82a9ed58e14e57b116/…`（1441 行）。
- **终态**：Run D `07b293c0` **completed**（20:16:00 → 20:29:45Z，13.75 min，194 事件；`verdict: "alert · 122 alerts"`，`outcome_source: sentinel/alert.json#status`；工作区 `workspace/diagnostic-runs/202612202017547_iddline_07b293c0/`）。
- **对账**：`data_schedule_runs` id 1769 → `status completed`、`finished_at 20:29:45.197Z`、`error ''`；`data_schedules dd5e4a38…` → `last_run_id 07b293c0`、`last_status completed`、`last_error ''`、`next_run_at 2026-12-21T20:16:00.066Z`（下一周期 24h 后）；`enabled 1`。
- **产物**：`report.md`（9 817 B）、`sentinel/alert.json`（139 200 B）、`sentinel/quick_screen_report.html`（156 985 B）、`sentinel/watch_report.md`（24 976 B）、`sentinel/watch_baseline.json`（8 341 B）、`sentinel/watch_config.json`（370 B）、`00_input/context/line_memory.json`（21 933 B）、`00_input/{data.csv,watch_window.csv,source_manifest.json,report_context.json,run_config.json}`、`01_ontology/{ontology.json 7 754 B, ontology_brief.json 9 061 B, ontology_coverage.json 5 067 B, ontology_reuse.json 310 B}`。
- **业务结论**（`report.md`）：膜厚 221 行越 [49,51]（02:20–06:20 UTC，峰值 52.200 µm），事件窗内 `tdo_stretch_temp_C` 均值 189.51 vs quiet 段 185.10、`die_pressure_bar` 5.331 vs 4.609、`td_speed_m_min` 164.81 vs 168.0；剔除事件窗后 Theil–Sen 慢漂移：`tdo_stretch_temp_C` +0.0164 °C/h（CI [0.0133,0.0197]，p=7.6e-07）、`tdo_set_temp_C` +0.0174 °C/h；`die_pressure_bar`（p=0.45）与 `td_speed_m_min`（p=0.078）无显著慢漂移；C3 检出 2 个变化点（idx 550、idx 1014）；**与历史记忆（L5 先验）核验**：`pressure_bar` 10.77%/天、`line_speed` 0.2%/天、`thickness_um` 0.53%/天 的日尺度漂移先验本窗未复现（如实报告）。
- **检索与记忆**：`knowledge_retrievals` 1 行（agent 通道 `search ok 8`，20:18:33Z）；`memory_propose` 2 条（pending）：`MP-59efb81e-f1f2-41ce-8f93-0e88c2854d3e`（experience：膜厚上越限事件模式）与 `MP-4fc41625-2cdc-4d5f-93a3-d99a383ecca1`（observation：TDO 设定/拉伸区温度 +0.017 °C/h 慢漂移，压力/速度日尺度漂移先验未复现）。
- **完成钩子**：findings 38 → **52**（+14）；`state.json.mined_run_ids` 加入 `07b293c0`（`last_consolidated` 20:29:45.192Z）；`analysis_results` 新增 `07b293c0` 行（summary"快筛状态 alert，122 条告警，SPC 判异 113，多变量离群 239…"）；`memory_proposals` 55 → 57。

### 4.3 超时保护与对账实测（35 min 时限的两轮）

- `--max-time=2100`（＝`timeout_minutes*60`）与后端 `watchTimeoutMinutes()` 双保险；到点 omp 退出 → run 落 `failed`，`error_message: "Query stopped: omp_timeout"`，事件流追加 `status failed` + `complete`（seq 217/218、213/214）。
- **对账**：`data_schedule_runs` id 1760 → `failed`（finished_at 20:15:30.061Z，error 同串）；`data_schedules` `last_status=failed`、`last_error` 回填、`last_run_id=42736439`、`next_run_at` 顺延 24h（不自动重试，等待下一周期）。
- **失败不外溢**：两 run 部分产物（`sentinel/alert.json`、`watch_report.md`、`watch_baseline.json`、`01_ontology`）留在各自工作区，但 `ingestCompletedRun` 不触发 → `data/line_memory/06e8ee95…/findings.jsonl` 仍 27 条、`memory_proposals` 仍 53、`analysis_results` 仍 317。
- **结论（设计观察③）**：超时保护、失败对账、防虚假成功都正确；但**默认 35 min 对 `omp + 当前网关延迟` 偏紧**（两轮都在约 75–85% 进度处被切），建议把 quick-screen/omp 的默认 `timeoutMinutes` 提至 60–90（或按 intent 设默认），并把 `--max-time` 的余量对齐。

### 4.4 "诊断分析参数下发"的边界核验（重要）

- 逐字检索 backend 源码与 `.claude/skills/` 中"下发/写入/写回/control/writeback/setpoint 下发"：**无任何向产线设备/AWS 写参数的实现**。IDD 是**纯分析系统**：所有建议都以 advisory 工件输出——
  - `advisory/advisory_actions.json`（R6 产物 `workspace/diagnostic-runs/202612201710364_iddline_4e2d79dd/advisory/advisory_actions.json`）：`mode: "advisory"`、`advisory: true`、1 条 C 级处方（含 evidence chain 与验证/回滚条件）；
  - `conclusions/optimization_guidance.json`（`…202612201818311_iddline_d836d14b/`）：`recipe_patch: []`、`node_setpoints: []`、`platform_ref_missing`（需补 7 次 run 才出 `augment_star` 设计）、`next_design.json`、`recommendations.json`；
  - optimizer 轮次产物：`trial_design.json` / `recipe.json`（DMTA 小试配方建议）；
  - sentinel：`sentinel/alert.json`、`quick_screen_report.html`、`watch_report.md`（告警/报告，带 `suggested_next_skill`/`suggested_check` 字段）。
- 因此本轮"诊断分析参数下发"= **分析作业参数下发**（§4.1，已验证）+ **参数建议产物生成**（以上 advisory 工件）；真实写回设备参数属于系统边界外（应由 AWS/人工审批侧承接）。本轮未发现任何越界写操作（含定时任务、外部 API、dispatch 子 run）。

## 5. 隔离与多租户（19 / 19 PASS）

`r7-isolation.mjs`（`result-isolation.json`，19:43:03Z）新建非成员账号 `r7_outside_mxw962za` 并签发 API token，逐面探测：

- 线内 11 个面（`GET /api/lines`、`api-tools`、`schedules?lineId`、`watch incidents`、`ontology scenes`、`ontology copy`、`snapshot`、`review-context`、`tool calls`、`tool detail`、`tool test`、`diagnosis start`）→ 全部 404 `LINE_NOT_FOUND` / `RUN_NOT_FOUND`（不泄露存在性）。
- 无认证 → 401 `AUTH_REQUIRED`（`api-tools`、`watch incidents`）。
- 外部 API 面：`/v1/data/tools` 不含 `r7_bopet_trend`；`/v1/data/pull`（含带 lineId 变体）→ 404 `LINE_NOT_FOUND`；`/v1/analyze` 指定外部 lineId → 404；`/v1/results?limit=100` → 不含该线当时已有的 4 个 run（隔离测试在 03:43；此后该线新增的 Run E `633bdde8` 同属该线，归属一致）。
- 设计观察（沿用 R6）：`analysis_results` 中仍有 **100 条历史 `user_id IS NULL` 行**对任意登录用户可见（`listResults` 的 `isAdmin = role==='admin' || !user?.id` + `WHERE user_id = ? OR user_id IS NULL`）；多租户上线前需回填 owner 或收紧。

## 6. 记忆 / 经验复用 / 产线分割 / context 自动注入

### 6.1 产线分割（数据面与检索面均按线隔离）

- `data/line_memory/` 下每家线（或场景别名）独立目录：`06e8ee95-…`（本线）以及 `3fc95a5d…`、`7d8ae867…`、`526d5a78…`、`lekai-fw3-mdo`、`lekai-mixed-defects-diag`、`paper-machine-observational`、`offline-data_diag` 等共 **19 个 store 目录**，各自 `findings.jsonl` / `consensus.json` / `state.json`；`lines.json` 维护 `lineKey→aliases`（本线别名含 `R6验收线-20261220151101`、`r6-20261220151101`）。本轮 R7 的 run 以 line_id `06e8ee95` 归属同一 store，未串线。
- 别名解析优先级：`line_id → scene_name → ontology.scene_key → 本体 scene.name`（`buildStartMemory`）；同一 scene 的 run 不会读到别线 findings（R6 已有隔离测试）。
- `mergeLine(fromKey, intoKey)`、`consolidateLine`（共性重算，阈值进入 `consensus.json`）、`refuteEntry`、`ontologyVersionsForLine` 提供人工维护口。

### 6.2 context 自动注入（三份快照 + 一条按需通道）

| 注入载体 | 触发时机 | 消费方 |
|---|---|---|
| `00_input/context/line_memory.json`（`line-memory-brief/1.0`：`stats`、`latest_state`、`entries`、`human_reviewed`、`injected_text`） | run 完成时（`ingestCompletedRun` → `writeMemoryContext`；启动时 `buildStartMemory` 先存入内存 `briefByRun`） | 审计快照 / 下游确定性消费 |
| `00_input/context/incident_context.json`（`incident-context/1.0`：签名、路由轨迹、历史决策、关联 run） | 派单子 run 启动前由 `dispatch-executor.service.mjs` 直接写盘 + prompt 要求原样落盘 | 复诊子 run |
| `00_input/context/watch_session_digest.json` | 值守周期（watch session） | watch 轮次摘要 |
| `idd_memory` MCP 工具（`memory_search`/`memory_get`/`memory_propose`） | `on_demand` 策略随 run 挂载；prompt 指示 memory-first；**`buildLineMemoryDirective()` 返回空串**（不把历史写死进 prompt） | agent 按需注入 |

- `knowledge_retrievals.attempt_id`：`NULL`＝控制台 preview，非 NULL＝agent 通道。本轮 R7 新增 **15 条** agent 通道检索：Run A 1（`search ok 6`）；Run B 2（`search ok 6`、`search ok 7`）；Run C 3（`search ok 6`、`get ok 1`、`get ok 1`）；Run D 1（`search ok 8`）；Run E 8（`search ok 8/6/8/8/7`、`get ok 1` ×2、`search no_match` ×1）。除 E 的 1 条 no_match 外均 `outcome ok`。

### 6.3 人类修改持久记忆层（R6 已实机 8/8 + 7/7，本轮复核接口与数据仍在）

- 人类会话可写：`memory_proposals` 决策（promote → publish 成 `line_memory` entry）、`refuteEntry`、`mergeLine`、复核上下文 `getRunReviewContext`（`human_reviewed` 进入 `line_memory.json`）；API token 调这些写面仍是 403 `HUMAN_SESSION_REQUIRED`。
- 本轮作业前（R6 末）现状：本线 `findings.jsonl` 27 条、`consensus.json` 13 entries / 0 consensus / 13 singleton、`state.json` mined runs 6 条；`memory_proposals` 53 条；本轮作业后见 §6.4。

### 6.4 本轮完成钩子实证（Run C `2fe90533`、Run D `07b293c0`、Run E `633bdde8` 均 completed）

| 观察量 | 作业前基线 | Run C 后 | Run D 后 | Run E 后 | 说明 |
|---|---|---|---|---|---|
| `data/line_memory/06e8ee95…/findings.jsonl` | 27 | 38（+11） | 52（+14） | **68（+16）** | `ingestCompletedRun` 入库（仅 completed 触发；两轮 failed 的 Run A/B 未触发） |
| `state.json.mined_run_ids` | 6（fead9569…7af275d8） | +`2fe90533` | +`07b293c0` | +`633bdde8`（共 9） | 去重 mining 标记，`last_consolidated` 随每次完成刷新（20:47:11.245Z） |
| `consensus.json` | entries 13 | 重算 entries 20 | 重算 | 重算 entries 25 | 共性重算（consolidate） |
| `memory_proposals` | 53 | 55（+2 pending） | 57（+2 pending） | **59（+2 pending：`MP-ee615bf2…`、`MP-21dd7253…`；合计 approved 13 / pending 44 / rejected 2）** | `idd_memory.memory_propose` 2 条/轮，人工会话再审批（promote → publish / refute） |
| `analysis_results` | 317（NULL user_id 100） | 318（+`2fe90533`，user_id 21） | 319（+`07b293c0`，user_id 21） | **320（+`633bdde8`，user_id 21）** | 结果库新增，owner 正确 |
| `knowledge_retrievals`（R7 全部 agent 通道） | —（A 1 + B 2 已发生） | 6 行（A1+B2+C3） | 7 行（+D1） | **15 行**（+E8） | C: search ok 6 + get 1 ×2；D: search ok 8；E: search ok 8/6/8/8/7 + get 1 ×2 + no_match ×1 |
| `00_input/context/line_memory.json` | — | 21 933 B | 21 933 B | **38 533 B** | C/D：`stats{findings:27,entries:13}`、entries 13、`injected_text` 683 字符；E：`stats{findings:52,entries:25}`、entries 24、human_reviewed 1、`injected_text` 923 字符（= run 启动时"看到"的既往记忆审计快照；E 的 brief 因 C/D 两轮入库而变长） |
| `GET /api/diagnosis/review-context/2fe90533` | — | 200：1 条 confirmed takeaway（R6 run `91c36729` 的人工结论） | — | — | 人类复核结论随线注入后续 run 的 review context；E 的 `line_memory.json` 中 `human_reviewed` 同样带出该条（human_reviewed 1） |

## 7. 全部分析类 skill 设计审查（27 个 skill）

审查范围：`.claude/skills/` 全部 27 个 skill 的 `SKILL.md` 协议、`scripts/`、`schemas/`、`references/`（清单见`.runtime/acceptance/round7-20261221/skill-outline.json`）；重点判断"是否满足连续加工生产（薄膜双拉 / BOPET）的异常巡检与数据分析诊断"。

### 7.1 清单与定位（按职责分组）

| 组 | skill（SKILL.md 行数；脚本/总文件） | 定位与核心契约 |
|---|---|---|
| 编排/协议 | `industrial-analysis-auto`（756；1 py+8 js / 45 文件） | 9 步深度诊断总编排（Step 0.5→8.5），CP-2…CP-9 检查点、`fast`/`full` 双模式（同 80 行场测：full≈115 min，fast≈35–45 min）；内置 `bopet_film_thickness` 样例（含 `sample_ontology.json`） |
| | `industrial-analysis-enhance-auto`（222；3 py+4 js） | 增强管线（在标准管线之上挂增强步骤） |
| | `industrial-doe-orchestrator`（226） | DOE 分析的薄编排契约（固定"本体优先"顺序，不引入新引擎） |
| | `industrial-watch-dispatch`（106；纯契约） | 协议 W（无人值守：memory-first→数据→sentinel→固定 4 段报告→1-2 条 `memory_propose`，禁 AskUserQuestion）与协议 D（派单复诊：先读 `00_input/context/incident_context.json`） |
| 预处理 | `industrial-data-preprocessor`（156；E-1） | 格式/编码/多表归一到规范表（时间列归一、多 sheet、目录扫描） |
| | `industrial-hetero-preprocessor`（90；24 py / 54 文件；E-1H） | 四类非标量→确定性标量：**PROF 剖面（时间×位置 film-thickness TD profiles：MEAN/STD/P05/P95/SLOPE-LSQ-PER100/CURV-LSQ/ZONE-means/EDGE-L-R-DEV/ARGDEV-NBR/SHIFT-EST）**、MAP 二维场、IMG 图像流（WAXS/SAXS/CCD/热成像）、TXT 时间锚定文本（交接班/备注→事件窗列 + shift 协变量）；`HX-<SHAPE>-<SRC>-<FEATURE>` 命名；`column_contract.json` 带 formula/physics_basis/evidence_level/source_sha256；禁插值禁外推；always-marker manifest + H1–H8 质量门 |
| 统计/诊断 | `industrial-data-processor`（317；16 py；E-2） | 本体引导的统计层：Simpson 悖论检测、去趋势、分布/相关/滞后 CCF、图表与工件完整性恢复 |
| | `industrial-deep-analysis`（178；10 py） | 深度统计分析（数据侧） |
| | `industrial-diagnostician`（196） | 物理约束的竞争假设根因诊断引擎（融合数据分析结论 + 本体 + 物理机理） |
| | `industrial-physical-auditor`（204） | 物理真值审计（PRE_REPORT 并行 + 终审 CP-8） |
| | `industrial-judge`（191） | 10 项评分质量门 + 交叉核验 |
| | `industrial-physics-bridge`（136） | 统计结论→物理量/机理的桥接 |
| | `industrial-reporter`（198） | 10 段金字塔中文诊断报告 `report.md` + `run_summary.json` |
| 哨兵/值守 | `industrial-sentinel`（128；15 py / 121 文件） | watch（1k–100k 行批筛：C1 SPC Nelson R1/R2/R3/R5/R6、C2 窗口漂移投影 hours_to_edge、C3 工况/变点映射、C4 稳健 z + Mahalanobis 四级降级；防风暴三件套；冷启动 self baseline≥100 稳态行 48h TTL）与 fast-screen（1–500 行 ≤5 s，环形缓冲状态）；冻结 schema（alert/watch_baseline/watch_config/fast_state）+ `quality_gate.mjs`；**零 LLM/零网络热路径、纯分析** |
| 专项分析 | `industrial-line-stability-report`（127；16 py） | 产线运行稳定性报告：0–100 评分 A/B/C/D、Cpk、Theil-Sen，诚实降级 `not_assessable`，协同 sentinel / tuning-memory / doe-analyzer |
| | `industrial-improvement-advisor`（128；15 py） | 改善行动清单：三重门（数据/物理/归因）+ A/B/C 分级 + 95% CI 预期收益 + 验证方案 + 回滚条件；不写 optimizer_state |
| | `industrial-doe-analyzer`（143；31 py / 133 文件） | DOE 分析：designed / observational 双模，11 类输出，G1–G11 门；observational 强制 `confirmation_needed:true` |
| | `industrial-optimizer-loop`（110；11 py） | DMTA 轮次状态机（GP/RSM 决策树、O-G1…O-G8 护栏），只产 `trial_design`/`recipe`（纯分析） |
| | `industrial-tuning-memory`（108；4 py / 76 文件） | 调优经验库：动作→效果归因状态机、E0–E3 证据分级、playbook 匹配阈值 0.55、四级降级链 |
| 本体/检索 | `industrial-ontology-builder`（237） | 本体构建：RAG 检索 + web + 数据自描述，产出 `ontology.json`/`ontology_brief`/`ontology_coverage`/`ontology_reuse` |
| | `rag-knowledge-builder`（471） | 本地知识库（ChromaDB）→ 领域本体（LLM） |
| 可视化/复核 | `industrial-html-visualizer`（191）、`industrial-html-reviewer`（197）、`industrial-enhanced-html-visualizer`（98）、`industrial-enhanced-html-reviewer`（97）、`diagnostic-html-visualizer`（725） | Step 8 自包含诊断 HTML + 独立复核（六项客观审查）；增强版可视化/复核 |
| 元工具 | `darwin-skill`（99） | 技能质量评分与演化追踪（非业务） |

### 7.2 面向连续生产（薄膜双拉）的适配性：强项

1. **热路径确定性、可无人值守**：`industrial-sentinel` 的 watch / fast-screen 全数值由 numpy/scipy/pandas 脚本产出（1 万行 ≤120 s，实测 ~1 s；fast ~10 ms），零 LLM、零网络、无子进程；schema 冻结 + `quality_gate.mjs` 退出码 0/1/2/3 语义（ok / findings / undetermined / gate-fail）——满足连续产线"分钟级巡检、可复算、可门禁"的底座要求。本轮实机 run 的脚本输出（119 alerts、6/6 门禁 PASS、watch 671 ms）与之一致。
2. **双拉/薄膜的领域接口已预留**：`industrial-hetero-preprocessor` 直接把"时间×位置 film-thickness TD profiles"列为第一类输入，PROF 特征（EDGE-L/R-DEV、ARGDEV-NBR、CURV-LSQ、ZONE-means、SHIFT-EST、SLOPE-LSQ-PER100）正对膜厚横向剖面（模头螺栓/唇口调整）的读数；TXT 事件列里含 `HX-TXT-*-EVT-RECIPE-CHANGE / CALIBRATION / CLEANING / ALARM-CLEAR` 与 `SHIFT-BUCKET-ID` 协变量（换规格/清洗/校准是双拉连续生产的关键工况标记）；IMG 路径注释里明确写了 WAXS/SAXS/CCD/热成像（薄膜取向与缺陷表征的常用手段）。`industrial-analysis-auto` 的样例场景就是 `bopet_film_thickness`。
3. **漂移/工况/越限的语义完整**：C2 窗口漂移投影（hours_to_edge，confirmation_needed 窗封顶 warn+advisory）、C3 regime/change-point（`REGIME_CHANGE_NEW`、异常占比 >0.15→high、>0.3→critical）、C4 稳健 z + Mahalanobis 四级降级；severity 四级（info/warn/high/critical）+ urgency（immediate/same_shift/routine）+ `suggested_next_skill`（根因→diagnostician，窗口/工况→doe-analyzer）——直接对得上"缓漂→越限"的连续工艺异常与后续动作语义。
4. **持续改进闭环完整**：`tuning-memory`（动作→效果归因、E0–E3 分级、playbook 0.55 阈值、四级降级链）＋ `optimizer-loop`（DMTA 轮次、O-G1…O-G8 护栏、只产 trial_design/recipe）＋ `doe-analyzer`（designed/observational 双模、observational 强制 confirmation_needed）＋ `improvement-advisor`（三重门、A/B/C 分级、95% CI、回滚条件）——覆盖"小试配方寻优 / 量产参数微调 → 效果验证 → 经验固化"的闭环。
5. **稳定性报告与质量门**：`line-stability-report`（0–100 分 A–D、Cpk、Theil-Sen、`not_assessable` 诚实降级）适合月度/批次稳定性评估；`judge` 10 项标准、`physical-auditor` CP-8 预审/终审、`analysis-auto` CP-2…CP-9 检查点与 `.pipeline_events.jsonl` 逐步留痕，判定链可审计。
6. **值守与派单协议**：`watch-dispatch` 的 Protocol W（无人值守、固定 4 段报告、1-2 条 memory_propose、禁 AskUserQuestion）与 Protocol D（先读 `incident_context.json` 的复诊）把"周期巡检 → 事件 → 复诊 → 决策台账"串成闭环，本轮 schedule → run D 的路径即 Protocol W。

### 7.3 面向连续生产（薄膜双拉）的缺口与建议（按影响排序）

1. **没有内置"薄膜双拉"领域知识包（本体/机理边靠冷启动检索）**：全库 `BOPET/TDO/MDO/双拉/膜厚` 仅出现在示例（analysis-auto 的 `bopet_film_thickness` + `sample_ontology.json`、hetero 的厚度剖面）与少量说明。`ontology-builder` 靠 RAG + web + 数据自描述，知识库为空/离线时本体质量不可控，`physical-auditor`/`physics-bridge` 的机理链会退化。本轮 Run A 的 `ontology_reuse.json` 命中即 `offline-data_diag` 的 0 列先验（后由数据自描述补全）。**建议**：沉淀领域包——工艺段/设备/测点词典（预热辊、拉伸辊、TDO 拉伸区/定型区、模头、纵拉/横拉、测厚仪…）+ 机理边（TDO 拉伸区温度→拉伸粘度→厚度/结晶；模头压力→模唇流量→横向厚度；MDO 辊速比→MD 厚度；横拉速度→取向/收缩；膜厚→规格 USL/LSL）+ 典型异常（横向厚度偏斜/边部偏差/热皱/条纹/晶点）→ 哨兵特征与 `suggested_check` 的映射。
2. **连续基线策略不足（冷启动会刷屏）**：watch 冷启动用窗口自身建 self baseline（本轮 1441 行 24 h 自基线 → `status=alert` 119 条，`n_triggered=118`，全部 NELSON R1/R2/R3/R5/R6；agent 在思考中也称之为 "warn 刷屏" 复发案例）；虽有风暴三件套（60 min 同键合并、5 点滞回降级、30 行变点后静默区），首窗仍会高分贝输出；缺 `warm-up pass`（首窗仅建基线不出告警）、**rolling/sliding 基线**（按时间窗口滑动重建/有效期）与**按规格/牌号/班次分组**的基线（`group_col` 能力在，但需要业务提供分组列）。**建议**：冷启动默认静默建基线；`build_baseline` 支持 rolling 窗口与 TTL 自动重构；把 recipe/spec 维度纳入标准 group 键。
3. **时间域契约，缺"长度域/卷号域"**：全部 skill 以 `time_col` 为主键；双拉实际更喜欢按"卷号/卷长/米数/位置"对齐缺陷与质量（横向剖面也是 pos 维）。hetero 的 SHIFT-EST/ARGDEV-NBR 是位置维的初步支持，但没有"卷号 ↔ 时间 ↔ 长度"的主数据对齐。**建议**：支持第二时间域（`length_col`/`roll_id`），缺陷/抽检以卷号关联后折算时间再入管线。
4. **测点字典与标签模板缺位**：本轮 9 列全靠契约里的 `column_map` 手工映射；双拉线数百测点逐列手写不可持续，`list_sources` 只有"已注册工具"粒度。**建议**：点表批量导入（DCS 点表 CSV → 自动生成 `column_map`/`units`/`spec_limits`）、位号别名归一（同义/中英/位号后缀）。
5. **平台点表未接（建议无法落到 node_setpoints）**：R6/R7 的 `optimization_guidance.json` 均出现 `platform_ref_missing`（`recipe_patch: []`、`node_setpoints: []`）；分析只能给方向，缺 AWS/中控点表把建议映射为可执行点位。**建议**：接入平台点表 + 审批通道（IDD 保持只读分析，写回由外部审批侧承接）。
6. **默认时限、并发与分层 SLA**：omp 默认 35 min 在慢网关下两轮被 `omp_timeout` 截断（§4.3），对"连续生产要快"的预期也不匹配。**建议**：明确"热路径（sentinel 确定性脚本，秒级）+ 慢路径（agent 归纳/报告，分钟级）"的分层 SLA；quick-screen/omp 默认 `timeoutMinutes` 提到 60–90 与 `--max-time` 对齐；并发上限 2 按线进行配额/排队，避免多线巡检互相挤占。
7. **调度/值守运维面薄**：schedule 管理只有 REST、无 UI 管理页；watch 3 连败自动暂停（`auto_paused: 1`）需要显式提醒；`health` 里 `failed_24h: 7` 没有归因面板。**建议**：补调度管理页 + 失败归因 + 自动暂停通知。
8. **规格主数据（多规格/多牌号）**：`spec_limits` 现在由契约 `dataset.spec_limits`/`report_context` 静态带入（本轮 49–51 µm 是写进契约的）；换牌号/换厚度规格就要改契约。**建议**：线级规格表（规格-生效时间区间-牌号）作为主数据，由 dataset spec 按窗口时间自动带入。

### 7.4 结论

- **能支撑的部分**：异常巡检（确定性、秒级、可门禁）、统计分析（SPC/趋势/滞后/工况/剖面）、根因诊断（竞争假设 + 物理审计 + judge）、调优闭环（doe / optimizer / tuning-memory）、稳定性报告、值守派单与经验沉淀——整套设计以"纯分析 + 证据分级 + 可复算门禁"为原则，方向正确，**可以支撑薄膜双拉的"异常巡检 + 数据分析诊断 + 改进建议"业务**；本轮实机 run 中对 sentinel、ontology 复用、门槛自检、memory 检索的实际调用进一步验证了协议可执行。
- **进入连续生产日常值守前需补齐**：① 双拉领域知识包（本体/机理边/异常特征映射）；② 连续基线策略（warm-up + rolling + 规格/班号分组）；③ 长度域/卷号对齐；④ 测点模板与批量导入；⑤ 平台点表与审批写回通道；⑥ 超时/并发分层 SLA；⑦ 调度运维 UI；⑧ 规格主数据。补齐后可进入"连续生产日常值守"试运行。

## 8. 门禁与测试

| 项 | 命令/载体 | 结果 |
|---|---|---|
| 后端定向回归（line-api / schedule / watch / memory / knowledge / dispatch / dataset-spec / watchdog） | `node --test "test/line-api-*.test.mjs" "test/schedule.test.mjs" "test/watch-*.test.mjs" "test/line-memory.test.mjs" "test/memory-*.test.mjs" "test/knowledge-*.test.mjs" "test/dispatch-*.test.mjs" "test/dataset-spec.test.mjs" "test/shared-knowledge.test.mjs" "test/watchdog-e2e.test.mjs" "test/engine-stall-watchdog.test.mjs"` | **198 tests / 198 pass / 0 fail**（TAP 计数） |
| 隔离负向实机 | `.runtime/acceptance/round7-20261221/r7-isolation.mjs` | 19 / 19 PASS（§5） |
| 契约负向 | 403 / 400 / 401（§2.2） | 全部按预期 |
| 数据规格门 | `/v1/data/pull` 1h | 422 `LINEAPI_DATASET_INVALID`（61 < 120） |
| 哨兵门禁 | Run A 内 `sentinel` quality gate（S1–S5） | 6 / 6 PASS |
| 超时/失败对账 | §4.3 | run `failed`、事件流 `complete`、`data_schedule_runs.failed`、schedule `last_status=failed` |
| 外部 API 作业（`/v1/analyze` + `sourceId`） | Run E `633bdde8` / task `TASK-MXWAYLH1-KB4D`（§3.4） | 202 accepted → prepull `c_57059778…`（1441 行）→ completed（14.6 min）；`/v1/tasks/:id/result` 200 返回 `verdict: "alert · 130 alerts"` + `report_md` |

## 9. 设计观察与改进建议（本轮新增，按优先级）

1. **【高】omp 默认 `timeoutMinutes` 与当前网关时延不匹配**：本轮 35 min 的两轮（Run A、Run B）都在约 75–85% 进度处被 `omp_timeout` 截断；提到 90 min 后同流程顺利完成（§3.3/§4.2）。建议：`quick-screen/omp` 默认 60–90；`--max-time` 与 `timeout_minutes` 同源；任务队列与并发上限（2）支持按线配额，避免多线值守互相挤占。
2. **【高】冷启动自基线刷屏**：1441 行 24 h 窗口 self baseline → 119 alerts（NELSON 规则全触发），虽被防风暴三件套压缩仍有"首窗高噪音"；建议 `warm-up pass`（首窗只建基线与报告"基线已建/未建告警"）或 `build_baseline` 支持 rolling/预热阈值。
3. **【中】`analysis_results` 历史 100 条 `user_id IS NULL` 行对所有登录用户可见**（`listResults` 的 `isAdmin = role==='admin' || !user?.id` 与 `user_id = ? OR user_id IS NULL`）；多租户上线前回填 owner 或收紧可见性。
4. **【中】结果库过滤白名单仍缺 `online-diagnosis`**（R6 已提，未改）：统一结果视图按 intent 过滤时 `online-diagnosis` 行不出现。
5. **【中】调度管理只有 REST，无 UI 管理页**；`watch auto_paused`（3 连败自动暂停）与 `health.failed_24h` 无显式通知/归因；建议补调度/值守管理页与失败归因。
6. **【中】工具凭据只支持 `env:LINE_API_*` 引用**（没有密钥库/录入界面）；`integrations.line_api.allow_hosts` 仅文件层可配（无 UI/API），每次加一条内网产线主机都要改配置文件并重启。
7. **【低】`line_api_tools` 的 `test` 不落盘但计入 `line_api_calls`（purpose=`test`）**，`calls_24h` 统计会含试调——可接受，但报表口径应注明。
8. **【低】agent 对 `idd_linedata` 工具的叫法依赖 prompt 里的 CLI 形态（`mcp__idd_linedata_*` 经 bash 调）**：本轮 Run A 一次 `fetch_window` 失败重试后成功，agent 在 `eval` 子进程调用 MCP CLI 有环境差异（`handle invalid` 类报错），建议在 toolCatalog 里直接给出可复制的调用样例与错误提示。
9. **【低】完成钩子只对 `completed` 生效**（失败/中止 run 不入记忆、不出结果行）——本轮实测符合设计（§4.3），但部分产物（`sentinel/alert.json` 等）留在工作区，需在 UI 上区分"未完成产物"。
10. **【中】同一窗口多次 run 的结果口径受 agent 编排随机性影响**：同一 24 h 窗口、同一工具，Run C/D/E 的告警总数 126 / 122 / 130，膜厚越限口径三种说法（222 行 / 221 行 / 单点越限+SPC 判异段），源于 agent 自选 sentinel 基线模式（self vs prior/`ontology_declared`）与越界严重度封顶策略；Run E 的 `memory_first` 检索也发生在 sentinel 脚本之后（非"先查记忆"）。建议：在 `run_config`/`watch_config` 中固定 sentinel 模式、基线来源与严重度封顶规则（由 `dataset.profile`/`default_intent` 或调度参数显式给出，而非留给 agent 选择），使同窗结果可复算、可对比。

## 10. 结论

- **配置驱动在线 API 接入**：✅ 走通。用户给契约（URL/method/auth ref/params/time_range/response 映射/dataset 规格）→ 注册 → test → pull → 落成数据源 → console / schedule / 外部 API 三入口可选用；凭据走 env 引用不落盘；负向门齐全（403/400/422）；外部 API 面同源可见。
- **工具注入 Agent**：✅ 走通。`idd_ontology` + `idd_memory` + `idd_linedata` 三个 loopback MCP server 每次 attempt 自动挂载（per-attempt `mcp.json` + `--only-mcp`），token 只进 env 不写文件/不进 prompt；on_demand 记忆通过 `idd_memory.memory_search` 被实际调用（`knowledge_retrievals` 记录，attempt_id 非空），`idd_linedata.fetch_window/stage_to_run` 被实际调用并落 `00_input/data/` 与 `00_input/watch_window.csv`。
- **定时任务自然 tick**：✅ 走通（实机 completed）。`POST /api/schedules` 后无需人工干预，15 s 节拍 tick 自动 claim → 拉数（purpose=`schedule`）→ 建 run（`07b293c0`）→ 13.75 min 跑完（`alert · 122 alerts`）→ 对账回写 `data_schedule_runs.status=completed`、`data_schedules.last_status=completed`、`next_run_at` 顺延 24h；另有 35 min 超时轮（`42736439`）实测了失败对账路径（`failed` + `last_error` + 顺延）。
- **分析作业/参数下发**：✅ 分析参数（question/sourceParams/sourceRange/knowledgePolicy/timeoutMinutes/reportLanguage/sceneName/lineId/sourceId/intent/harness）**三入口全部实机完成**——console（Run A/C）、schedule 自然 tick（Run B/D）、外部 API `POST /api/external/v1/analyze` + `sourceId` 自动预拉取（Run E `633bdde8`，202 → completed → `/v1/tasks/:id/result` 200）；⚠️ "参数写回产线" 无从实现——IDD 是纯分析系统，只产 advisory/guidance/trial_design/recipe 建议工件（已复核）；如需闭环写回应在外部审批侧承接。
- **记忆/经验复用、产线分割、context 自动注入**：✅ 设计与实现一致——19 个 line store 分线存储 + 别名解析 + 三份快照（`line_memory.json`/`incident_context.json`/`watch_session_digest.json`）+ `idd_memory` 按需通道（不预填 prompt）；实机 memory-first 检索 15 次（A1+B2+C3+D1+E8）、完成钩子 findings 27→68 / proposals 53→59 / results 317→320 / mined runs 6→9；人类修订（promote/refute/merge）走人类会话，API token 403。
- **全部分析类 skill 设计**：🟡 **架构与统计/门禁体系成熟、方向正确，可支撑薄膜双拉的异常巡检与数据分析诊断**；进入连续生产日常值守前需补 8 项（领域知识包、连续基线策略、长度域、测点模板、平台点表、超时/并发 SLA、调度运维、规格主数据），详见 §7。
- **系统整体**：✅ 启动正常、设计无误、全功能跑通；隔离与负向门未发现漏洞；本轮修复/未发现阻断性缺陷；新增 10 条设计观察（§9），其中最高优先级两条：① omp 默认 `timeoutMinutes` 35 对慢网关偏紧；② 同窗多次 run 的告警口径受 agent 自选 sentinel 模式影响（观察⑩），建议将基线与严重度策略固定进 `run_config`。

## 11. 证据索引

| 类别 | 位置 |
|---|---|
| 本轮脚本/状态 | `.runtime/acceptance/round7-20261221/`（`r7-plant-serve.mjs`、`plant.log`、`plant-state.json`、`r7-tool-create.json`、`r7-runA-start.json`、`r7-runC-start.json`、`r7-runE-external.json`、`r7-schedule-create.json`、`r7-schedule-create-v2.json`、`r7-isolation.mjs`、`result-isolation.json`、`skill-outline.json`、`local.yaml.bak`、`state.json`、`last-http.json`） |
| 后端日志 | `.runtime/accept-r7-backend.log` / `.runtime/accept-r7-backend.err` |
| 模拟产线 API | `http://127.0.0.1:55374`（`/api/v1/trend/query`、`/control/state`、`/control/token`、`/control/empty-next`） |
| 工具与调用 | `line_api_tools`：`r7_bopet_trend`；`line_api_calls`：`c_119e394f…`(test)、`c_8a2e5058…`(api pull)、`c_eb7317b3…`(api pull 2h)、`c_f9f6dcb8…`(prepull A)、`c_b008ac88…`(agent fetch_window A)、`c_d535d0e1…`(schedule B)、`c_14ad87a2…`(prepull C)、`c_6111ee77…`(agent fetch_window C)、`c_ef82a9ed…`(schedule D)、`c_57059778…`(prepull E)；累计 34 条 |
| 数据落地 | `data/ingest-r7_bopet_trend-u21/`（各 call_id 子目录 + 顶层 24h bundle） |
| 作业 run | Run A `e0e6eb88`（failed/omp_timeout）、Run B `42736439`（failed/omp_timeout，schedule `679a880c…`）、Run C `2fe90533`（completed，`workspace/diagnostic-runs/202612202017535_iddline_2fe90533/`）、Run D `07b293c0`（completed，`workspace/diagnostic-runs/202612202017547_iddline_07b293c0/`，schedule `dd5e4a38…`）、Run E `633bdde8`（completed，外部 API `/v1/analyze`，task `TASK-MXWAYLH1-KB4D`，`workspace/diagnostic-runs/202612202035255_iddline_633bdde8/`） |
| 外部 API 作业 | `POST /api/external/v1/analyze`（`r7-runE-external.json`）→ 202 `{task_id: TASK-MXWAYLH1-KB4D, run_id: 633bdde8}`；`GET /api/external/v1/tasks/TASK-MXWAYLH1-KB4D`、`…/result`（200，`verdict: "alert · 130 alerts"`、`report_md`）、`GET /api/external/v1/analyze/633bdde8` |
| 定时任务 | `data_schedules` `679a880c-0346-4028-9c0a-a475529d29c3`、`dd5e4a38-5391-4f38-b444-48fc2e1bf7be`；`data_schedule_runs` id 1760（failed）/ 1769（completed） |
| 记忆/检索 | `knowledge_retrievals`（R7 15 行 agent 通道：A1+B2+C3+D1+E8）、`memory_proposals`（`MP-70053394…`、`MP-fdda4372…`、`MP-59efb81e…`、`MP-4fc41625…`、`MP-ee615bf2…`、`MP-21dd7253…`；合计 59 条：approved 13 / pending 44 / rejected 2）、`data/line_memory/06e8ee95-…/`（`findings.jsonl` 68 条、`consensus.json` entries 25、`state.json` mined 9 条，`last_consolidated 2026-12-20T20:47:11.245Z`）、`data/line_memory/lines.json` |
| 工作区产物 | `workspace/diagnostic-runs/202612201951019_iddline_e0e6eb88/`、`…202612201954499_iddline_42736439/`、`…202612202017535_iddline_2fe90533/`、`…202612202017547_iddline_07b293c0/`、`…202612202035255_iddline_633bdde8/` |
| 基线对照 | `docs/acceptance/production-readiness-round6-2026-12-20.md`；计划 `docs/plans/line-api-tool-integration-plan-2026-12-20.md` |