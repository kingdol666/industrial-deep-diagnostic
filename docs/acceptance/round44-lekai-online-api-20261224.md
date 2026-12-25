# R44 在线 API 接入 → 定时任务 → 自动分析验收报告（乐凯 FW3 真实数据回放）

- 日期：2026-12-24（UTC+8）
- 验收对象：IDD（Industrial Deep Diagnostic，`D:\codes\myskills\idd-doe-impl` 工作树）
- 引擎/模型：omp 19.8.4 + `ustc/qwen-flash`（`--thinking=medium --auto-approve`）
- 证据根目录：`.runtime/acceptance/round44-lekai-online-api-20261224/`（`scripts/`、`evidence/`、`logs/`、`runtime/`、`report/`）
- 当前运行端口：IDD 后端 **3211**、前端 **5181**、乐凯模拟产线 API **55395**（验收库：`runtime/diagnostic.db`，`data/` 仍为仓库默认目录）

---

## 0. 结论总览

| 能力维度 | 结论 | 关键事实 |
|---|---|---|
| 启动与健康 | **PASS** | 从仓库工作树以独立验收库启动；日志确认 `Project root: D:\codes\myskills\idd-doe-impl`；DB 迁移 v19；前端 5181=200 且 `/api/health` 代理=200；RAG 8764 采用（adopt）模式 healthy |
| 在线 API 接入（乐凯真实数据模拟） | **PASS** | 注册产线 `乐凯 FW3 线（MDO 纵拉段）` 与工具 `lekai_fw3_mdo`；test 200（2881 行×45 列，441ms）、pull 201（346ms，2,095,371 B，落盘 cache + raw + sidecars）；错误 token 401；审计 5 次调用全部 ok，Authorization 已脱敏为 `***` |
| 定时任务 | **PASS（含观察项）** | `pull_analyze` 调度 cadence 3600s、`startNow=true`；3 次均由 15s scheduler 自然 tick 触发（未调用 run-now）：`33afae64`（22:10:33）、`a3c5e982`（22:16:50）、`e82ca767`（22:29:13）；第三轮完成后 `data_schedule_runs=completed`、`data_schedules.last_status=completed`；验收后调度已暂停（`enabled=0`） |
| 自动分析（stability-report） | **PASS** | 第三轮 `e82ca767` **completed**（22:47:16）：评分 **46.5 / D 级（不稳定）**、44 参数、20 条 high 发现、11,538 个 SPC 违规剧集、25 项显著漂移；`report.md` 6536 B；HTML 582,139 B（13 项自检 pass）；MD 28,791 B；质量门禁 **18/18 PASS（exit 0）**；改善建议 5 条 C 级动作；结果库 1 行；产线记忆新增 46 条 findings |
| 数值真值与确定性 | **PASS** | 拉取 bundle 与真实 CSV 尾部 2881 行逐值比对 **0 差异**；预处理表与真值最大绝对差 **0**；3 个抽检参数（F_PS002/W1C7E/MD_TH004）mu/cv 与报告完全一致；run1/run2/run3 参数得分逐一完全相同（46.5 / D） |
| 新合并项目能力（三系统合并） | **PASS（沿用既有验收，并复核设计）** | AgentWorkShop 语义本体/RSI/模式治理与硬界限/多 Agent 团队、rag-knowledge GHR v2、IDD 在线 API/调度/值守/记忆/本体自迭代已合并；详见 §2.4 与 R10–R13、R42/R43 报告 |

---

## 1. 环境、启动与端口冲突说明

### 1.1 基线核查

- 当前仓库：`main @ 9fbdd1c`，**落后 `origin/main (a9b3ace)` 4 个提交**（nested upload folder、absolute DATA_DIR、retrieval_result stats、v19 backfill）。
- 关键发现：**在线 API 工具能力（`services/line-api/`、`routes/line-api-tool.routes.mjs`、`line-api-registry.mjs`、`line-api-tool.service.mjs`、`allow_hosts` 配置等）在当前工作树中为未提交/未跟踪状态**；`origin/main` 不包含这些文件。`D:\tmp\r21-idd`（round42/43 工作树）同样没有 `services/line-api/`，因此其定时任务一直报“未配置数据源 / 不允许私有地址”。
- 启动前 3210/5180/8764 运行的是 `D:\tmp\r21-idd` 的 r21 栈（无 line-api 服务）。已停止该实例，从当前仓库重启。

### 1.2 启动与并发冲突处理

| 时间（CST） | 事件 |
|---|---|
| 22:07:17 | 从本仓库启动后端 3210（独立验收 DB：`runtime/diagnostic.db`，全新迁移 v1→v19）+ 前端 5180 + 托管 RAG 8764；日志确认 Project root 正确 |
| 22:09:58–59 | 注册验收账号 `r44_lekai_accept`（首用户 admin）、创建乐凯产线、创建工具、test/pull 成功 |
| 22:10:33 | 第 1 次自然 tick → run `33afae64` |
| 22:16:50 | 第 2 次自然 tick → run `a3c5e982`（`report.md` 指令加强后） |
| 22:24:38 | **外部自动化进程重新拉起 r21-idd 三系统栈**（AWS、RAG、OpenPLC、r21-idd IDD），抢占 3210/5180/8764；本仓库后端进程被终止，run2 停在 running（其确定性产物已生成、门禁已 PASS） |
| 22:28:43 | 本仓库后端以同一验收库在 **3211** 启动（前端 **5181**）；启动恢复逻辑把中断 run2 标记为 `failed: Server restarted — diagnosis interrupted`（未伪造成功） |
| 22:29:13 | 第 3 次自然 tick → run `e82ca767` |
| 22:47:16 | run3 **completed**，score 46.5 / verdict `D · 不稳定` |
| 22:47–22:53 | 全量核对（REQ/真值/门禁/结果库/记忆/API/前端代理）与证据落盘 |

> 端口冲突属于本机并发验收环境事件，不是产品缺陷；处理方式是用独立 DB 与独立端口继续，且启动恢复正确收敛了中断 run。当前 3210/5180 属于 r21-idd 外部栈，**本次验收实例是 3211/5181**。

---

## 2. 最新系统设计情况（怎么做的 / 支持什么）

### 2.1 总体架构

- **应用层**：Express.js 后端（SQLite WAL、WebSocket/SSE、事件总线）+ Vue 3 / Vite 前端（数据/诊断/报告/结果/历史/值守/API 工具/Memory 等页签）。
- **Skill 层**：`.claude/skills/` 27 个 skill + `.omp/agents/` 17 个 agent（`industrial-analysis-auto` 为 9 阶段深诊编排入口；`.agents/skills`、`.hermes/skills` 为同步镜像）。
- **执行引擎层**：14 个可切换 harness（claude/omp/mock/codex/dsh/opencode/gemini/copilot/cursor/crush/goose/qwen/pi/hermes），统一事件流与能力矩阵；`diagnose + chat` 能力由 `HARNESS_DEFS`/`ENGINES` 单一来源定义。
- **检索层**：托管 RAG 引擎（:8764，ChromaDB + FastAPI），后端自动拉起/纳管；不可用时降级。
- **数据与产物层**：`data/`（输入、落盘窗口、记忆、本体资产、DB）、`workspace/diagnostic-runs/`（每次 run 的完整证据目录）、`results` 结果库。

### 2.2 在线 API 接入（本次实测重点）

- **契约驱动**：`tool_id` + `request`（GET/POST、auth none/bearer/api_key/basic/header，密钥只能是 `env:LINE_API_*` 引用）+ `params`（query/body/path/header，string/number/boolean/datetime/enum，时间模板 `{{start}}/{{end}}/{{now}}`）+ `time_range` + `response`（csv_file/json_records/json_columns/file_url/raw/file，自动编码/分隔符/表头行/时间列与列映射）+ `dataset`（window/table、采样周期、最小行数、缺失率、单位、规格限、时区、默认意图）。
- **注册入口**：前端“API 工具”页或 `POST /api/lines/:lineId/api-tools`（写入要求登录会话，API token 403 `HUMAN_SESSION_REQUIRED`）；也支持 YAML `integrations.data_sources.<id>` 的 `request` 新语法。
- **安全与治理**：默认只允许公网地址；私有/回环需 `integrations.line_api.allow_hosts`（仅文件层可配）；`169.254.169.254` 永远拒绝；DNS pinning + 手动重定向逐跳校验 + 跨源剥离凭证；HTML 永不作为数据；审计表 `line_api_calls` 不存明文密钥；缓存清理策略（`window_retention_days`/`raw_retention`/`audit_retention_days`）。
- **落盘语义**：`test` 不落盘；`pull` 落 cache（`data/ingest-<tool>-u<uid>/` + raw）；`schedule`/预拉取落 bundle 单数据集目录（CSV + `.report_context.json` + `.manifest.json`）；in-run 拉取落 `00_input/data/`。
- **Agent 面**：原生工具模块 `idd_linedata`（list_sources / fetch_window / stage_to_run）、`idd_memory`、`idd_ontology`；omp 通过独立 MCP broker 暴露。

### 2.3 定时任务、值守与自动分析

- **Per-line schedules**：`data_schedules` + 90s DB lease + 15s tick（可配）；按 `enabled=1 AND next_run_at<=now` 认领；成功 `next_run_at=started+cadence`，失败退避 `min(max(cadence,300)*2,3600)`；调度只走 `pullDataSource → createDiagnosisRun → triggerDiagnosis` 同一条正常链路。
- **watch 值守**：`watch_policies` → 物化 `kind='watch'` 调度；增量水位 `source_watermarks`（空窗/重复窗跳过，不耗预算）；pre-cycle 值班会话确定性压缩；完成后评估 incident/决策（R1–R6 路由、静默窗、24h 同签名上限、执行上限、失败重放）；3 次连续失败 auto-pause；webhook 通知 HMAC 签名重试。
- **8 个分析意图**：`deep-diagnosis`（默认，9 阶段竞争假设深诊）、`stability-report`（确定性 0–100/A–D + HTML/MD + 内嵌改善建议）、`quick-screen`/`online-diagnosis`（industrial-sentinel 快筛 + 告警/HTML）、`doe-analysis`、`experience-mining`、`optimizer-campaign`、`improvement-advisory`（三闸门 A/B/C 分级、纯建议不下发）。
- **知识与沉淀**：结果库 `analysis_results`（完成时确定性摘要 + 关键数字 sources）；产线记忆 `line_memory`（完成钩子抽取 + ≥3 独立观测共识 + 90 天衰减，按需检索而非启动注入）；本体资产库（同场景复用/增量扩展，版本链 + 提案分级应用）；HITL 记忆提案审核。
- **自动分析链路**：定时拉取 → 预处理（stability 单主表）/本体制备 → 确定性脚本计算（LLM 只解释、不改数值）→ HTML/MD/报告 → 质量门禁 → 结果库/产线记忆回写。

### 2.4 新合并项目支持的新功能（三系统合并与后续）

- **AgentWorkShop（v0.34.3 → v0.36.0）**：
  - 产线语义本体：DCW/DAQ 节点语义卡（物理量、单位、安全量程、单步上限、执行点）、`line-recipe` 管理权全链路、参数经验证据回填；
  - RSI 经验闭环：任务沉淀 → 经验 candidate → 独立操作证据/回读/HITL 评审 → validated → Profile shadow/active/rollback；红线静态检查 0 设备写；
  - 模式治理与写防线（R42）：`observe > manual > auto` 有效模式合成、硬界限（绝对范围/寄存器范围/缩放/软层）、真实 live gate、人类例外单次 token 审批与独立新鲜回读 ACK、mode_audit；
  - 多 Agent/团队协同（R43 审计）：lead + workers 名册、任务树/assignee/租约、per-agent 信箱与共享记忆、Session 隔离克隆、Project 交付契约；审计定性为“受限的角色化多 Agent 团队（B）”；
  - diag-bridge 联动：`line_context → kb_doc_search → diag_run（快照节点名+sidecar）→ diag_status → diag_stop → kb_agent`，自动建上传目录与产线映射；7 个 `schedule_*` 工具仅限人类请求。
- **rag-knowledge 2.3.1**：GHR v2（低置信 abstain 门槛）、默认 harness 切 omp、harness 探测缓存/并行、健康统计非阻塞化、跨库检索修复。
- **IDD 侧新合并/新增**：在线 API 工具注册与契约引擎、Per-line 定时调度、watch 值守与自动派单、共享知识分区/产线隔离、结果库、记忆提案闭环、原生工具模块、在线取数 self-fetch（`idd_linedata`）、改善建议三流程集成。
- **边界（既有报告如实记录）**：live R73 的 RSI 操作证据当前无样本（`effect=null`、无 active profile），机制由隔离 E2E 32/32 证明；R42 发布物内嵌版本仍为 0.35.3（P1）；三系统源码/工作树位于不同目录，IDD 当前 `main` 落后 `origin/main` 且在线 API 代码未提交。

---

## 3. 乐凯真实数据模拟在线 API

### 3.1 数据源（真实）

- 文件：`data/lekai-stability-job/merged_process_data_full.csv`（乐凯 FW3 线 SCADA 导出，经 `align_multidefect.py` 对齐）
- 规模：25,921 行 × 45 列，30 s 等间隔，时间范围 `2026-05-04 15:00:00` ~ `2026-05-13 15:00:00`，无缺失
- 测点：`time` + 44 个数值参数（18 路 MD 加热辊温 `MD_TH001~018@PV`、`W1C*@PV1` 张力/速度/扭矩/泵频、`F_PS*@PV1` 压力、`W1C00/W1C01` 挤出机转速等）

### 3.2 模拟在线 API

- 服务：`scripts/lekai-plant-serve.mjs`，监听 `http://127.0.0.1:55395`
- 接口：`POST /api/v1/mdo/trend/query`，`Authorization: Bearer <token>`，body `{beginTime, endTime}`（北京时间 `YYYY-MM-DD HH:mm:ss`）
- 回放语义：取真实 CSV **尾部 N 行**（N = 请求窗跨度/30s+1，上限 25,921），将其时间戳线性映射到请求窗口（末行=endTime），**数值原样保留**；错 token → 401；`/health`、`/control/stats`、`/control/empty-next` 用于检查/空窗测试
- 这是“真实数据 + 时间平移回放”的模拟在线 API：既保持真实工艺数值与 30s 节奏，又让在线调度拿到当前时间窗

### 3.3 注册的契约工具

- 产线：`bd9f3f79-b5ae-486a-a9b9-19186fed7452`（`乐凯 FW3 线（MDO 纵拉段）`）
- 工具：`lekai_fw3_mdo`（UI managed，POST，bearer `env:LINE_API_LEKAI_TOKEN`）
- 关键契约：`time_range{beginTime,endTime,default_hours:24}`；响应 `csv_file`/utf-8/comma/header_row=1/`time_column: time`/`time_format: YYYY-MM-DD HH:mm:ss`；dataset `profile=window, default_intent=stability-report, sample_interval_s=30, min_rows=120, timezone=Asia/Shanghai, max_missing_ratio=0.05`
- 接入结果（证据 `evidence/setup.json`）：
  - test：**200**，2881 行 × 45 列，441 ms，`data_path: null`（不落盘）
  - pull：**201**，2881 行 × 45 列，2,095,371 B，346 ms，`landing: cache`，`sha256 936b644e…`，落盘 `data/ingest-lekai_fw3_mdo-u1/`（CSV + `.report_context.json` + `.manifest.json` + `raw/`）
  - 审计：`purpose=test/api/schedule` 共 5 条全部 ok；请求体 `Authorization:"***"` 无明文密钥
  - `/api/external/v1/data/tools` 已可见该工具（default_intent=stability-report，时区/采样/默认窗口齐全）

---

## 4. 定时任务与自动分析执行记录

### 4.1 调度配置

- 调度 ID：`b8b65287-4a93-4ced-a379-0ec98e36a2e9`
- 参数：`sourceId=lekai_fw3_mdo`，`intent=stability-report`，`harness=omp`，`cadence_seconds=3600`，`timeoutMinutes=45`，`knowledgePolicy={mode:on_demand, own_line:true}`，`startNow=true`
- 调度问题：按 `industrial-line-stability-report` 协议要求评分/分级/发现/HTML/MD/门禁，并明确要求“分析完成后必须在 run 根目录写入 `report.md`（不能只在对话回答）”

### 4.2 三次自然 tick

| 轮次 | 触发方式 | run id | 起止（CST） | 结果 | 说明 |
|---|---|---|---|---|---|
| 1 | scheduler tick（创建后 <1s） | `33afae64` | 22:10:33 → 22:15:58 | **failed** | 确定性产物全部生成（46.5/D、HTML 582KB、门禁 18/18 PASS），但 qwen-flash 只在对话总结、未写根 `report.md`；系统按“禁止假成功”判 failed |
| 2 | scheduler tick（加强问题后 resume） | `a3c5e982` | 22:16:50 → 22:24:38 | **failed（外部中断）** | 确定性产物与门禁均完成；22:24:38 外部 r21-idd 栈重启抢占端口，后端进程被杀；22:28 重启后启动恢复标记 `Server restarted — diagnosis interrupted` |
| 3 | scheduler tick（3211 实例 resume 后约 14s） | `e82ca767` | 22:29:13 → 22:47:16 | **completed** | `report.md` 6,536 B、`score=46.5`、`verdict=D · 不稳定`；调度行对账 completed；耗时约 18 分钟（宿主机并发负载下 analyzer 约 10 分钟） |

> 三次拉取均产生独立 bundle 与审计记录（purpose=schedule，2881 行），未使用 `run-now`。

### 4.3 第三轮自动分析产物（`workspace/diagnostic-runs/202612241430156_iddline_e82ca767/`）

| 产物 | 大小 | 说明 |
|---|---|---|
| `report.md` | 6,536 B | 中文总结报告（含评分/发现/流程/记忆核对/降级说明） |
| `line_report/stability_report.json` | 374,318 B | line-stability-report/1.0；conclusion 46.5 / D；44 参数；20 findings（均 high，SPC 违规） |
| `line_report/line_stability_report.html` | 582,139 B | 中文落地页；`html_selfcheck.pass=true`（13 项）；含 46.5 / D 级 |
| `line_report/line_stability_report.md` | 28,791 B | 中文 Markdown 伴随报告 |
| `line_report/charts.json` | 874,529 B | 图表数据束 |
| `01_ontology/*` | — | 本体复用 `data/ontology_store/lekai-fw3-mdo-stability/stability/v6`（reused，rag_used=false） |
| `advisory/*` | — | `advisory_actions.json` 54 KB、`improvement_advisory.html` 57.9 KB、`chapter.md`、`step_status.json`（status=used，5 条 C 级动作，0 A/B） |
| `00_input/preprocessed_data.csv` | 2,083,851 B | 2881 行 × 45 列；时间 `2026-12-23 14:29:13` ~ `2026-12-24 14:29:13`；与真实源值 max abs diff=0 |

### 4.4 独立核对（`evidence/verify.json`）

- **数据真值**：bundle CSV 2881×45，sha256 `26286b6b…3b416`；与真实 CSV 尾部 2881 行逐值比较 **0 差异**；预处理表与真实值最大绝对差 **0**（超过 1e-6 的单元 0 个）
- **数值复算**：F_PS002@PV1（mu 12.249205 / cv 0.243545 / score 0）、W1C7E@PV1（mu -8.282055 / cv 3.608416 / score 36）、MD_TH004@PV（mu 75.980508 / cv 0.012705 / score 49）与报告完全一致；44 参数平均分 46.5227 → 展示 46.5
- **确定性**：run1 / run2 / run3 的参数得分串完全相同，均 46.5 / D（仅时间窗与 agent 文字 interpretation 不同）
- **质量门禁**：独立复跑 `quality_gate.mjs` → **PASS（18 checks，exit 0）**
- **结果库**：`analysis_results` 新增 1 行（result_id=e82ca767），summary 含 46.5/D、44 参数、20 发现、关键数字与 artifacts/sources
- **产线记忆**：`data/line_memory/bd9f3f79-…/findings.jsonl` 新增 46 条，`state.mined_run_ids=[e82ca767]`
- **API/前端**：`GET /api/health` ok；`/api/lines` 1 条；`/api/schedules/:id` completed/enabled=false；`/api/schedules/:id/runs` 3 条；`/api/diagnosis/snapshot/e82ca767` completed；前端 5181=200 且 `/api/health` 代理 200
- **watch 策略**：对乐凯线 PUT watch policy（30 min、window 240、escalation 24h/1→improvement-advisory）返回 200，overview 显示 policy 已配置且 `enabled=false`、未物化调度（不触发额外 run）；完整 watch 周期沿用 R18 验收结论

---

## 5. 验收发现的缺陷与观察项

| 级别 | 发现 | 证据/建议 |
|---|---|---|
| **P1** | **在线 API 工具实现未提交**：`services/line-api/` 等为未跟踪文件，`origin/main` 缺少这些能力；`main` 落后 `origin/main` 4 个提交；r21-idd 栈无 line-api 服务导致其调度全失败 | `git status --short`、`git log main..origin/main`；建议将在线 API 功能与本轮 4 个修复提交合入并推送，避免部署分支缺能力 |
| **P2** | **弱模型不写 report.md**：run1 在确定性产物齐全、门禁 PASS 后只在对话总结，系统判 failed（守卫本身是正确设计） | run1 `error_message`；run3 在问题中显式要求后成功。建议在 stability intent 的系统提示/末尾检查中强化“根目录 report.md 是交付物，不写即失败”，或增加完成前自动校验提示 |
| **P3** | **调度审计 `run_id` 为空**：`line_api_calls` 3 条 purpose=schedule 记录 run_id 均为 NULL（文档称 run 创建后回填） | `evidence/verify.json` audit；建议 pull 后按 call_id 回填 run_id |
| **P3** | **中断 run 的 schedule_run 行未对账**：run2 启动恢复把 run 标 failed，但 `data_schedule_runs` id=2 仍为 `started`、`finished_at=null`（run3 后 last_status 被覆盖为 completed） | 建议启动恢复同时调用 `reconcileRunOutcome` |
| **P3** | **本体复用带旧窗口语义**：复用 `lekai-fw3-mdo-stability/stability/v6`，其 scene.production_goal 仍写 2026-05-04..13 九天窗，而本轮窗口为 12-23..24 回放窗 | 不影响确定性评分；建议场景指纹纳入窗口语义或更新目标描述 |
| **观察** | 宿主机并发负载使 run3 analyzer 约 10 分钟（run1/2 约 1.5–2 分钟）；omp `--think` 回合偶有 2–3 分钟慢响应 | 无失败；建议验收/生产避免与其它重栈并发占 CPU |
| **观察** | 宿主机 22:24 外部 r21-idd 栈重启抢占 3210/5180/8764；验收改用 3211/5181 | 非产品缺陷；多栈并行时建议固定端口/目录隔离 |
| **观察** | 新库首个注册用户自动为 admin | 本地验收可接受；生产应走初始化/邀请流程 |
| **观察** | 本轮未重新触发完整 watch 快筛 run（仅验证 watch policy/overview 配置）；watch 端到端以 R18 报告为准 | 本轮主链路是 pull_analyze 自然调度 + 自动分析 |

---

## 6. 结论与建议

1. **在线接入 + 定时任务 + 自动分析三项能力均真实可用**：用乐凯 FW3 真实 SCADA 数据搭建回放 API，完成契约注册 → test/pull → 自然 tick 调度 → 自动 stability-report 分析 → 门禁 PASS → 结果库/产线记忆沉淀，数值与真实源 0 差异且跨轮次确定。
2. **系统设计合理**：统一数据源引擎（legacy/contract）、统一调度与正常分析链路、确定性脚本算数值 + Agent 只做解释、多道门禁 + 防假成功守卫、结果库与记忆闭环；三系统合并带来语义本体、RSI、HITL 写防线、模式治理与多 Agent 团队能力。
3. **优先处理事项**：
   - 把未提交的在线 API 工具实现与 `origin/main` 的 4 个修复提交整理合入并推送；
   - 提升 `stability-report` 交付完整性（report.md 必须落盘）与调度审计 run_id/中断对账两个小缺口；
   - 多栈并行验收使用独立端口/数据目录；生产环境固定数据库/端口与初始化管理员流程。

---

## 7. 证据与访问入口

- 证据目录：`.runtime/acceptance/round44-lekai-online-api-20261224/`
  - `evidence/setup.json`（产线/工具/test/pull/审计）
  - `evidence/schedule.json`、`schedule-run2.json`、`schedule-run3.json`（三次自然 tick）
  - `evidence/watch-policy.json`（watch 策略配置/overview）
  - `evidence/verify.json`（全量核对：DB/产物/真值/确定性/门禁）
  - `scripts/`（`lekai-plant-serve.mjs`、`r44_setup.mjs`、`r44_schedule.mjs`、`r44_run2.mjs`、`r44_run3.mjs`、`r44_watch_policy.mjs`、`r44_verify.mjs`、`start_services_3211.mjs`）
  - `logs/`（backend/frontend/plant 与 3211 后端日志）
  - `runtime/state.json`、`runtime/diagnostic.db`、`runtime/plant-state.json`
- 第三轮运行目录：`workspace/diagnostic-runs/202612241430156_iddline_e82ca767/`
- 服务（验收后保持运行）：后端 http://127.0.0.1:3211、前端 http://127.0.0.1:5181、乐凯模拟 API http://127.0.0.1:55395/health
- 调度/值守状态：调度 `b8b65287-…` 已暂停（enabled=0，可 resume 后每小时再跑）；watch policy 已配置未启用；产线 `bd9f3f79-…` 可随时开启
