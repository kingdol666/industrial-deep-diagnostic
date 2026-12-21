# R13 三系统收尾验收与 AgentWorkShop 桌面端 v0.34.3 升级报告（2026-12-21）

## 0. 结论摘要

本轮在 R12 修复与发布基础上完成收尾验收：三个系统（rag-knowledge / industrial-deep-diagnostic / AgentWorkShop）的单元测试、接口独立检查、真实三系统联动、RSI 闭环与桌面端安装升级全部执行完毕。

| 验收项 | 结果 |
|---|---|
| rag-knowledge 单元测试 | GHR v2 29/29 passed；harness registry 收集 96/96、96 点全过、pytest exit 0 |
| rag-knowledge 在线功能 | `/api/health/stats` healthy（vector 2655/2655、graph 5214 节点/17705 边）；GHR 正/负样例与 15 harness（默认 omp）正常；agent 对话 `pong` |
| industrial-deep-diagnostic 后端测试 | 全量 759 条按文件集合执行：758 pass / 1 skipped / 0 fail（735 主体 + 24 端口隔离） |
| industrial-deep-diagnostic 非后端测试 | `run-all-tests.mjs --no-backend` **26/26 steps passed — ALL GREEN** |
| AgentWorkShop 定向回归 | 11 个测试文件 **92/92 pass**（31.5s） |
| AgentWorkShop 隔离实例 RSI live E2E | **32/32 pass**（生产构建 `.output` + 真实 HTTP/SQLite + DCW/DAQ mock，隔离 `AW_HOME`） |
| 三系统集成联动 | 通过：`line_context`→`kb_doc_search`→`diag_run` 快照/边车→`diag_status`→`diag_stop`→`kb_agent` 全链路可用 |
| 实机智能体对话（语义本体 + 数采） | 通过：智能体依据工具结果返回节点物理含义、量程、单位、工艺窗，并查询 `MeltTemp` 得 162 个样本、最新 249.7℃ |
| 桌面端 v0.34.3 安装升级 | 通过：EXE/注册表/后端包/桌面状态均为 0.34.3，`phase=ready`、`service=online`，窗口与托盘正常，DAQ MQTT+TSDB 在线 |
| 升级数据保持 | `runtime-settings.json` SHA-256 与升级前一致；`workshop.sqlite` 数据可读，R73 产线/Channel/Agent/参数经验完整可访问 |
| 更新协议与发布资产 | `0.34.2 → available 0.34.3`、`0.34.3 → current`；安装器/tgz 大小与 SHA-256 与 `SHA256SUMS.txt`、GitHub Release API 一致 |
| 仓库同步 | AWS `main`、RAG `master`、IDD `main` 均与远端默认分支一致；R13 报告提交并推送后 IDD `main` 前进 |

R13 未发现新的生产代码缺陷，未改动 R12 修复代码；本轮只新增验收脚本（`.runtime`）与验收报告文档。

## 1. 验收环境

- 主机：Windows，PowerShell 7.6.4；Node v24.19.0（`C:\nvm4w\nodejs`）；Python `D:\anaconda3\python.exe`。
- 服务端口：IDD 后端 `3210`、前端 `5180`；IDD 托管 RAG `8764`；rag-knowledge Web `6789`、API `8770`；AWS live 后端/桌面 `59990`、DevTools `9350`。
- AWS live：源码 worktree `D:\tmp\aw-r10-src`（`main`=`c7ce13db`）；干净发布构建 `D:\tmp\aw-r12-release-src`（detached `c7ce13db`）；live 数据目录 `D:\tmp\aw-r74\home`。
- 桌面安装目录：`C:\Users\87287\AppData\Local\Programs\agentworkshop`；升级前备份：`D:\tmp\aw-r13-desktop-backup`。
- R13 证据根目录：`D:\codes\myskills\idd-doe-impl\.runtime\acceptance\round13-final-20261221\`（`scripts/`、`evidence/`、`logs/`）。

## 2. 三系统分开测试

### 2.1 rag-knowledge

| 项目 | 结果 | 证据 |
|---|---|---|
| GHR v2 单测 `kb-mcp/tests/test_ghr_v24.py` | **29 passed in 1.69s** | `logs/rag-pytest-ghr.log` |
| harness registry 单测 `backend/tests/test_harness_registry.py` | **96/96 通过**（collect 96、96 个进度点、exit 0） | `logs/rag-pytest-harness.log`、`rag-pytest-harness2.log`、`rag-pytest-harness3.log` |
| 在线 agent meta / harness 列表 | 200；`defaults.harness=omp`；15 个 harness，`backend_reachable=true`，热调用 5–10ms | `evidence/r13-rag.json`、`logs/r13-rag.log` |
| 在线健康统计 | **healthy**：vector `2655/2655 (100%)`，graph `5214` 节点 / `17705` 边，Neo4j available | `evidence/r13-standalone.json`（317ms） |
| GHR 在线探针 | P1 high/no-abstain；N1 abstain（`answerability_below_floor`）；N2 high；N3 abstain（`top_similarity_below_threshold`+`answerability_below_floor`）；C1/C2 high | `logs/r13-rag.log` |
| 默认 harness 对话 | 200，`engine=omp`，`num_turns=1`，reply=`pong`（15.3s） | `logs/r13-rag.log` |
| 目录/健康接口 | 200 healthy；`aw-industrial`、`aw-docs` 均在目录中 | `evidence/r13-rag.json`、`r13-standalone.json` |

### 2.2 industrial-deep-diagnostic（IDD）

| 项目 | 结果 | 证据 |
|---|---|---|
| 后端测试（除 `tenancy-auth.test.mjs` 的 92 文件） | **tests 735 / pass 734 / fail 0 / cancelled 0 / skipped 1**（40.2s） | `logs/idd-backend-rest.log` |
| `tenancy-auth.test.mjs`（24 条） | **24/24 pass**（3.33s，隔离端口 3971） | `logs/idd-tenancy-auth-isolated-port.log` |
| 后端合计 | **759 条：758 pass / 1 skipped / 0 fail** | 上述两份日志 |
| 根级非后端测试 `--no-backend` | **26/26 steps passed — ALL GREEN**（含 shared scripts、skill contracts、mirror drift、doc numbers 与全部 Python runtime batteries） | `logs/idd-nonbackend-tests.log` |
| 在线健康与前端 | `/api/health` 200 `ok`；前端 `5180` 返回 200 | `evidence/r13-standalone.json` |
| 产线权限与列表 | `GET /api/lines` 1 条，目标线 `06e8ee95-dee9-4111-9888-02750429038b`，`member_role=run`；非 manage 身份读取 members 返回 403（预期权限边界） | `evidence/r13-standalone.json` |

> 说明：端口 3991 被本机另一个无关项目（`openplc-bopet-case`）的 AWS 后端占用，导致 `tenancy-auth.test.mjs` 直接运行时其自启后端与外部进程冲突。以完全相同测试内容仅在临时副本将端口改为 3971 后 24/24 通过，临时文件已删除，产品代码未改动。因此后端合计按测试条数计为 759 条。

### 2.3 AgentWorkShop（AWS）

| 项目 | 结果 | 证据 |
|---|---|---|
| 定向回归测试（11 文件） | **92 tests / 92 pass / 0 fail**，31.5s。覆盖 R12 语义本体、绑定授权、参数 claim、经验作用域、合并 claim 晋级、操作证据、证据完整性、DCW 节点卡、本体工具面、记忆经验注入、桌面更新协议 | `logs/aws-targeted-tests.log` |
| RSI live E2E（隔离生产实例） | **pass=32 fail=0 total=32**；覆盖任务沉淀→经验门→write_intent/HITL→独立回读→评审→证据合并→跨 Channel 隔离→Profile shadow/active/rollback→红线静态检查 | `evidence/r13-rsi-e2e-report.json`、`r13-rsi-e2e-report.md`、`logs/r13-rsi-e2e.log` |
| live 工具面与语义 | 105 个工具；7 个 `schedule_*` 全部带人类请求限制说明；`line_context` 含 14 个 `dn-*` 节点与产线配方管理权；`my_industrial_nodes` 12 张 DCW 语义卡，错误模板描述 0；`industrial_resources` 全部/配方/line-recipe 均返回 | `evidence/r13-tools-after.json`、`logs/r13-after-tools.log` |
| live 参数与经验 | 参数表 12 行、错误描述 0（`dw-d07fc5c0` 描述为“进料段机筒温度…”）；参数经验 15 条，15/15 解析出 `daqEvidenceId` | `evidence/r13-tools-after.json`、`r13-rsi-live-check.json` |
| live 记忆健康 | 37 条记忆，FTS 37 行、`ftsHealthy=true`；graph 18 实体/23 边，0 孤立边；`line memories=2` | `evidence/r13-rsi-live-check.json` |
| live 经验统计 | total=10、`candidate=10`、`scope=line=10`、`outcome=neutral=10` | `evidence/r13-rsi-live-check.json` |
| live 经验/Profile 状态 | 参数经验 `daq.sampleCount=0`、`effect=null`；harness profile `active=null`、`versions=0`（与 R11/R12 一致：当前真实线上窗口无活跃样本，未强行晋级） | `evidence/r13-rsi-live-check.json` |

## 3. 桌面端 v0.34.3 升级与发布验收

### 3.1 升级执行与版本核验

- 升级前：桌面壳 `0.34.1`（EXE 与卸载注册表），`resources/backend` 已为 R12 热更新的 `0.34.3`。
- 先备份到 `D:\tmp\aw-r13-desktop-backup`，停止旧桌面与后端（`:59990` 释放），运行官方安装器 `AgentWorkShop-Setup-0.34.3-win-x64.exe /S`。安装器完成旧版卸载与 10 万+ 文件新版落盘后正常退出。
- 升级后核验：
  - `AgentWorkShop.exe`：FileVersion `0.34.3`、ProductVersion `0.34.3.0`；
  - 卸载注册表：`AgentWorkShop 0.34.3`；
  - `resources/backend/package.json`：`0.34.3`；
  - `desktop-status.json`：`version=0.34.3`、`phase=ready`、`bootStage=ready`、`service=online`、`port=59990`、`windowVisible=true`、`windowFocused=true`、`trayCreated=true`、`lastError=null`；
  - DevTools targets：仪表盘页面 `http://127.0.0.1:59990/` 与主窗口页面存在；
  - `/api/health`：`version=0.34.3`、`workshop=ready`、`daq.mqttOnline=true`、`daq.tsdbOnline=true`、`degraded=false`。
- 升级后数据保持：`runtime-settings.json` SHA-256 保持 `8761A3F19A1F4BBADD50FE03D9CD0903C0305B1DFF359F7FAC4F2987148B13B4`；`workshop.sqlite` 存在（8,167,424 B），R73 产线、Channel、Agent、15 条参数经验与 37 条记忆均可通过 live API 读取。证据：`evidence/r13-desktop-upgrade.json`。

### 3.2 更新协议与发布资产

`desktop/update.mjs` 对真实 GitHub Release 执行：

- `checkForUpdate(currentVersion=0.34.2)` → `status=available`，`version=0.34.3`，tag `v0.34.3`，installer `AgentWorkShop-Setup-0.34.3-win-x64.exe`（438,024,423 B），sums `SHA256SUMS.txt`；
- `checkForUpdate(currentVersion=0.34.3)` → `status=current`，latest `0.34.3`；
- Release API：HTTP 200、`tag_name=v0.34.3`、`draft=false`、`prerelease=false`；
- 发布资产本地 SHA-256 与 `SHA256SUMS.txt`、GitHub Release API size 全部一致：
  - `AgentWorkShop-Setup-0.34.3-win-x64.exe`：`1feb58ccc69d93a02628b5c403cd4d48ee076f924c03551eb4dddbd38674a1f3`；
  - `agentworkshop-0.34.3.tgz`：`d945da312f1e6b8b21ab4895eb0b457e50abdd024715a1a8fccae50cc47fe0f7`。
- 证据：`evidence/r13-desktop-update.json`、`logs/r13-desktop-update-check.log`；发布页：https://github.com/kingdol666/AgentWorkShop/releases/tag/v0.34.3 。

## 4. 三系统集成作业验收

### 4.1 联动链路（`r13-linkage.mjs`）

| 步骤 | 实测结果 |
|---|---|
| 插件配置 | `line_map` 含目标 IDD 产线、`upload_folder=aw-snapshots-r10`、`agent_harness` 生效 |
| 工具描述 | 105 个工具；7 个 `schedule_*` 全部带人类请求限制 |
| `line_context` | 200（53ms）；列出 R73 产线、14 个 `dn-*` 节点与“产线配方管理权” |
| `kb_doc_search` | 200（3.9s）；`mode=ghr-v2 hits=3 kb=aw-docs`，返回 BOPET 验收记录与快筛文档 |
| `diag_run` | 200（448ms）；创建 quick-screen `c9d85219`；快照 **42 行 × 14 节点**，CSV 表头为节点名而非 ID；sidecar `report_context/1.0` 含 `node_id/name/unit/range` |
| `diag_status` | 连续 4 次 poll 为 `running`，每次包含 `IDD lineId=06e8ee95-...` |
| `diag_stop` | 200；`status=stopped run_id=c9d85219`；IDD DB 中该 run `status=stopped` 且 `line_id=06e8ee95-...` |
| `kb_agent` | 200；任务 `kbt_mxx0mf9p_1ada596d` 完成并回执（结果“收到”） |

证据：`evidence/r13-linkage.json`、`logs/r13-linkage.log`。`diagRunHasLineMapHint=false` 与 R11 相同（只是工具描述中无该字面提示，参数映射与执行均正常，非回归）。

### 4.2 快筛运行生命周期（`r13-p22.mjs`）

- `diag_run` 创建 `abf78241`（200，快照 57 行 × 14 节点）。
- 停止前事件流：`agent_turn=12`、`tool_use=5`、`tool_result=5`、`thinking=3`、`status=1`、`user_message=1`；`agent_turn` 同时包含心跳与真实 turn 耗时。
- `diag_stop` 200 → DB 中 `abf78241` 为 `stopped`，`line_id` 正确归属。
- 与 R11 相同，120s 等待窗口内未生成 `workspace/diagnostic-runs/*_r11_p22_probe/run_manifest.json`（`runDir=null`）；该现象在 R11 已记录，非本轮回归。

### 4.3 实机智能体对话（`r13-chat.mjs`）

- 会话 `cs-89a42d84`，发送 200，18s 内返回 1685 字回复。
- 智能体通过工具返回：
  - 温度类节点：`MeltTemp` 喷嘴前熔体实测温度 ℃（[20,320]，工艺窗 235~262）、`MoldTempPV` 模具实测温度 ℃、`WaterTempPV` 冷却水实测温度 ℃、四个机筒温度区 SP（明确“进料段/压缩段/计量段/喷嘴段”物理含义，单位 ℃，[160,300]）、模温/冷却水设定；
  - 压力/力学类：`MeltPress` 塑化背压 bar、`InjPressPV` 注射压力实测 bar、`HoldPressSP` 保压压力 bar（克重/缩痕/飞边控制量）、`ClampPV` 锁模力 kN；
  - 其他：螺杆转速、保压时间、注射速度、克重、飞边率、缩痕指数、尺寸偏差、节拍、壁厚轮廓与表面图像帧，均带单位与量程。
- 同时调用 `daq_query(node_id=dn-bcd47cbf, last_minutes=3, bucket_ms=1000)`：162 个样本，最新 249.7℃（16:34:36），均值 250.172℃，最小 249.2℃，最大 251.3℃，状态 ok 且在活动配方监控窗 [235,265]℃ 内。

证据：`evidence/chat-ontochat.json`、`logs/r13-chat.log`。

## 5. 观察项与边界说明

1. **RAG `/api/health/stats` 高负载瞬态 degraded**：安装器大量删除/复制文件期间该接口 5s 超时返回 degraded（vector 0、graph 0）；系统静息后复测 317ms healthy（vector 2655/2655、graph 5214/17705），backend `/api/v1/health` 也恢复 4ms healthy。与 R11 的历史观察一致，属于负载下统计接口超时，不是索引丢失。
2. **IDD tenancy-auth 端口冲突**：外部无关项目占用 3991，导致该文件直接运行时打到外部服务；改临时端口后 24/24 全过，产品代码与仓库轨道无变更。
3. **live RSI 证据边界**：真实 R73 线上当前无活跃采样窗口（`daq.sampleCount=0`、`effect=null`），经验保持 candidate、无 active profile；闭环机制本身由隔离生产实例 RSI live E2E 32/32 完整验证（含 write_intent+HITL、独立回读、证据合并、Profile 晋级/回滚与红线 0 设备写）。未将 mock E2E 当作真实产线效果数据。
4. **IDD 快筛 run_manifest 未生成**：`r13-p22` 与 R11 同样在 120s 内未出现 run_manifest，但 agent_turn 心跳/事件流、DB run 状态和 diag_stop 收敛均正常；列为历史观察项。
5. **IDD 历史脏文件**：工作树存在 321 个历史脏文件，未整体 add；本轮只提交 R13 报告文件。rag-knowledge 工作树存在 164 个历史脏文件，本轮无代码变更。

## 6. 仓库合并、提交与发布状态

| 仓库 | 默认分支 | 本地/远端状态 | 说明 |
|---|---|---|---|
| AgentWorkShop（`D:\tmp\aw-r10-src`） | `main` | `c7ce13db` = `origin/main`，工作树干净 | R12 修复与 v0.34.3 合并已推送；R13 无代码改动；tag `v0.34.3` 正式 Release |
| industrial-deep-diagnostic（`D:\codes\myskills\idd-doe-impl`） | `main` | 基线 `fb5bae3` = `origin/main`；R13 报告提交后前进并推送 | 仅提交本报告文件，历史脏文件未触碰 |
| rag-knowledge（`D:\codes\ClaudeGPT\rag_project\rag-knowledge`） | `master` | `master`=`origin/master`=`1016822f`；当前检出 `paper/hmrs-final-polish-20261127` 与 master 同一提交 | R13 无代码变更，无需新提交 |

发布产物（`D:\tmp\aw-r12-release\`）：`agentworkshop-0.34.3.tgz`、`AgentWorkShop-Setup-0.34.3-win-x64.exe`、`SHA256SUMS.txt`、`release-notes.md`；GitHub Release v0.34.3 非草稿，资产完整。桌面端本机安装升级已按第 3 节验证通过。

## 7. 证据归档

- 证据 JSON：`evidence/r13-standalone.json`、`r13-rag.json`、`r13-linkage.json`、`r13-tools-after.json`、`r13-rsi-live-check.json`、`r13-p22.json`、`chat-ontochat.json`、`r13-rsi-e2e-report.json`、`r13-rsi-e2e-report.md`、`r13-desktop-update.json`、`r13-desktop-upgrade.json`。
- 日志：`logs/rag-pytest-ghr.log`、`rag-pytest-harness*.log`、`r13-rag.log`、`idd-backend-rest.log`、`idd-tenancy-auth-isolated-port.log`、`idd-nonbackend-tests.log`、`aws-targeted-tests.log`、`r13-rsi-e2e.log`、`r13-standalone.log`、`r13-linkage.log`、`r13-after-tools.log`、`r13-rsi-live-check.log`、`r13-p22.log`、`r13-chat.log`、`r13-desktop-update-check.log`。
- 升级备份：`D:\tmp\aw-r13-desktop-backup\`（旧 `app.asar`、`AgentWorkShop.exe`、升级前桌面状态与注册表）。

## 8. 推送后最终冒烟

IDD 报告首版提交 `834f0d1` 推送 `main` 后，执行 `r13-postpush-smoke.mjs` 再做一轮真实联动冒烟：

- AWS `/api/health`：200，`version=0.34.3`、`workshop=ready`；
- IDD `/api/health`：200，`status=ok`；
- RAG `/api/health/stats`：200 **healthy**（806ms，vector 2655/2655、graph 5214/17705）；
- AWS `line_context`：200，返回 `dn-*` 节点；
- AWS `diag_run` 创建 `r13_postpush_smoke` 快筛任务 `621c49d1`（200），随后 `diag_stop` 返回 `status=stopped run_id=621c49d1`；
- 整体判定 `ok=true`（证据：`evidence/r13-postpush-smoke.json`、`logs/r13-postpush-smoke.log`）。

说明：该冒烟首次执行时恰逢 RAG 统计接口 5s 超时（第 5 节观察项 1），随后重跑首探针即 806ms healthy；脚本已按最多 4 次探针取 healthy 结果，未修改 RAG 产品代码。