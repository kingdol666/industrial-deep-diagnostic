# R45 全功能实机演示与验收报告（在线接入诊断 / 任务创建 / 继续对话 / 产线隔离 / 连续定时作业与上下文压缩）

- 日期：2026-12-24（UTC+8）
- 验收对象：IDD（Industrial Deep Diagnostic，`D:\codes\myskills\idd-doe-impl` 工作树）
- 模型/引擎：omp 19.8.4 + `ustc/qwen-flash`；watch 连续性测试使用 `mock` 脚本引擎（见 §6 说明）
- 证据根目录：`.runtime/acceptance/round45-full-demo-20261224/`（`scripts/`、`evidence/`、`screens/`、`logs/`、`runtime/`、`report/`）
- 运行服务：
  - 主验收实例：后端 `http://127.0.0.1:3211`、前端 `http://127.0.0.1:5181`（独立验收库 `round44/runtime/diagnostic.db`）
  - 乐凯真实数据回放 API：`http://127.0.0.1:55395`
  - RAG：:8764 外部健康实例（adopted）
  - 值守连续性隔离实例：`http://127.0.0.1:3212`（独立库 `round45/runtime/watch-test.db`，验收后已停用）

---

## 0. 结论总览

| 验收项 | 结果 | 关键事实 |
|---|---|---|
| 启动与系统架构 | **PASS** | 后端/前端/RAG/模拟 API 全部 healthy；`/api/health` ok；前端 5181=200 且代理 `/api/health`=200；UI 12/12 导航页签可打开；架构盘点：27 skills、17 agents、14 engines、8 intents、43 张表 |
| 在线 API 接入诊断 | **PASS** | 乐凯 FW3 真实 SCADA 回放 API → 契约工具 `lekai_fw3_mdo`；UI 勾选在线取数、12h 窗口，服务端预拉取 1441 行×45 列（1,038,409 B）并落 bundle；`test/pull` 与 5 条审计（脱敏）全部正常 |
| 分析任务创建（UI 实机） | **PASS** | 在带界面的 Chrome 中：选产线→选 OMP→选意图“产线稳定性报告”→勾选在线数据源→创建 pending→点击“执行”→运行→**completed**；run `257274b9`，42.1 分 / D 级（不稳定），24 turns / 484.9 s；`report.md` 5,673 B、HTML 549,669 B（自检 pass）、MD 28,616 B、`stability_report.json` 195,225 B；质量门禁 18/18 PASS；改善建议 4 条（3 B + 1 C） |
| 点击对应任务的“继续对话” | **PASS** | UI **History → 点击 `继续对话` 按钮**打开该任务详情，输入追问并点击“发送到会话”：`/api/diagnosis/chat/257274b9` 200，`mode=session, resumed=true`（真正恢复 OMP session 文件，日志含 `--resume=...jsonl`）；19.9 s 返回 460 字中文回复并渲染到界面；run 保持 completed / 42.1 分不变；回复中的三个参数得分/CV/漂移与报告 JSON 逐项核对一致 |
| 不同产线隔离 | **PASS** | **29/29 + 10/10**：用户 B/产线 B（独立成员、工具、数据目录、记忆、结果）；B 访问 A 的产线/工具/调度/值守/运行/snapshot/续聊/结果/记忆管理全部 403/404；外部 API token 按产线过滤工具与结果；A 也不是 B 的成员；B 的结果库/运行列表/记忆为空；两线 ingest 目录分离 |
| 定时任务连续执行 + 自动压缩上下文 | **PASS（8/8）** | 独立值守实例：5 分钟 cadence，**两次自然 tick**（零 run-now）→ cycle1 完成 → 第 2 轮前**自动生成压缩条目**`压缩 #1–#1（1 条 → 341 字符）` → cycle2 问题注入 `[值班会话摘要 v1]`（q 长度 798）→ cycle2 完成；值班会话 `cycle → compaction → cycle`；预算 341/800；完成后已停用 |
| 定时器定时分析（前序实测） | **PASS** | R44 已验证 pull_analyze 调度 3 次自然 tick（`33afae64` / `a3c5e982` / `e82ca767`），第三轮真实 omp stability-report 完成（46.5 / D），调度行 completed |
| UI 实机走查 | **PASS** | 有头 Chrome 逐页截图 16 张：登录、主界面、12 个页签（其中 7 个关键页签留图）、表单、pending、running、History 任务、继续对话前后（`screens/`） |
| 数值真值核对 | **PASS** | 回复中 `F_PS002` 得分 5 / CV 35.0%、`F_PS003` 得分 4 / CV 26.9%、`W1C85` 得分 30 / 相对漂移 5.15%/天 / R1 判异 90 次——均与 `stability_report.json` 一致 |

---

## 1. 整个诊断系统架构设计

```
                      ┌──────────────────────────────────────────────┐
  Browser (Vue3/Vite) │  Frontend :5181  Data/Diagnose/Chat/Reports/  │
  headed Chrome       │  Results/Lines/Watch/Memory/API工具/History   │
                      └──────────────────────┬───────────────────────┘
                                             │ HTTP + WebSocket (Vite proxy)
                      ┌──────────────────────▼───────────────────────┐
                      │  Backend :3211 (Express + SQLite WAL + WS)   │
                      │  Auth/RBAC/租户 · CSRF 同源守卫 · 审计       │
                      ├───────────────┬──────────────┬───────────────┤
                      │ 诊断服务       │ 在线数据接入  │ 调度/值守      │
                      │ create/execute│ line_api_tools│ data_schedules │
                      │ continue/chat │ contract 引擎  │ watch policy   │
                      │ 8 intents     │ pull/landing  │ session/压缩   │
                      │ 14 引擎适配器  │ SSRF/allowlist│ incident/派单  │
                      └───────┬───────┴───────┬──────┴───────┬───────┘
                              │               │              │
          ┌───────────────────▼────┐  ┌───────▼────────┐  ┌──▼──────────────────┐
          │ Skill 层 .claude/skills│  │ MCP 原生工具面  │  │ 数据与产物           │
          │ 27 skills / 17 agents  │  │ idd_ontology   │  │ workspace/runs/<run>/│
          │ 确定性脚本 + 门禁       │  │ idd_memory     │  │ data/line_memory     │
          │ (零 LLM 数值)           │  │ idd_linedata   │  │ data/ontology_store  │
          └────────────────────────┘  └────────────────┘  │ analysis_results     │
                              │                            │ line_api_calls/审计  │
                      ┌───────▼────────┐                   └──────────────────────┘
                      │ RAG Engine :8764│  (ChromaDB/FastAPI；可降级)
                      └────────────────┘
```

**核心数据流**
1. **在线接入**：注册线级工具契约 → 调度/UI/外部 API 触发 `pull` → 响应归一化（CSV/JSON/文件）→ 窗口校验（行数/采样周期/缺失率/时区）→ 落 cache 或 bundle（CSV + `.report_context.json` + `.manifest.json`）→ `line_api_calls` 审计（密钥仅 `env:` 引用，日志脱敏）。
2. **任务执行**：`POST /api/diagnosis/start` 建 pending run（可带 `sourceId` 自动预拉取）→ `POST /api/diagnosis/execute/:runId` 进入执行/FIFO 队列 → 按 intent 注入 skill 指令 → 引擎（omp/claude/mock 等）运行 → 确定性脚本产出工件 → LLM 仅解释 → 质量门禁 → 完成钩子写结果库/记忆/本体/调度对账。
3. **续聊**：`POST /api/diagnosis/chat/:runId`（UI History → 继续对话 → ChatInput）；omp/claude 走 session resume（本任务 `mode=session`），其他引擎明确走同 harness/intent/数据 rebuild，不换引擎。
4. **定时/值守**：15 s tick 认领到期调度（90s lease）→ 拉取（增量水位/空窗/重复窗跳过）→ 创建正常 run → 完成对账；watch 额外执行值班会话压缩、incident/路由/派单、通知。
5. **产线隔离**：`production_lines` + `production_line_members(read/run/manage)` 为授权根；工具/调度/值守/运行/结果/记忆/文件目录全部按 line_id 或 owner 绑定；非成员对外一律 404，避免存在性泄露。

**关键表（43 张）**：`production_lines`、`production_line_members`、`line_api_tools`、`line_api_calls`、`data_schedules`、`data_schedule_runs`、`source_watermarks`、`watch_policies`、`watch_session_entries`、`incidents`、`dispatch_decisions`、`diagnostic_runs`、`diagnosis_event_stream`、`diagnosis_logs`、`analysis_results`、`memory_proposals`、`knowledge_retrievals` 等。

**8 个意图**：deep-diagnosis、stability-report、quick-screen、online-diagnosis、doe-analysis、experience-mining、optimizer-campaign、improvement-advisory。
**14 个引擎**：claude/omp/mock/codex/dsh/opencode/gemini/copilot/cursor/crush/goose/qwen/pi/hermes（能力矩阵暴露 session_resume / supported_intents）。

---

## 2. 启动、架构与 UI 走查

- 启动后端 3211（独立验收 DB，schema v19）+ 前端 5181 + 乐凯模拟 API 55395；RAG 8764 采用外部健康实例（`mode=external`）；`GET /api/health` = ok。
- **CORS/CSRF 注意**：前端跑在非默认 5181 时需给后端 `CORS_ORIGINS` 加 `http://127.0.0.1:5181`（默认仅 5180）；否则 Cookie 会话的写请求会 403 `CSRF_BLOCKED`（读请求正常）。本轮已按此配置并复验通过。
- 有头 Chrome 实机走查（`scripts/r45_ui_walk.py`，`headless=False, slow_mo=80`）：
  - `01-login.png`：真实登录页；填写 `r44_lekai_accept` 登录成功。
  - `02-main.png` 与 `03-data/diagnose/chat/reports/results/lines/watch/memory/lineapi/ontology/history/settings.png`：**12/12 页签全部正常打开**。
  - 用户 A 的产线列表仅含自己的乐凯 FW3 线（B 线不可见：`line_b_visible_to_a=false`）。
  - `10-diagnose-form.png`：在线取数表单（产线、意图、在线源、12h、场景名、问题）。
  - `11-pending.png` / `12-running.png`：创建后 pending 与执行中界面。
  - `20-history-task.png` / `21-run-open-from-history.png` / `22-chat-sent.png` / `23-chat-reply.png`：History 任务、点击继续对话打开任务、发送追问、收到回复。

---

## 3. 在线 API 接入 + 分析任务创建（UI 实机）

- **在线源**：`lekai_fw3_mdo`（契约工具，POST `127.0.0.1:55395/api/v1/mdo/trend/query`，Bearer `env:LINE_API_LEKAI_TOKEN`，`csv_file`/utf-8/`,`/30s/Asia/Shanghai，默认 24h）。
- **UI 操作**：`Analyze` → 选中 `乐凯 FW3 线（MDO 纵拉段）` → 选 `产线稳定性报告` → 勾选“在线取数” → 选 `lekai_fw3_mdo` → 窗口 12h → 填场景 `R45在线稳定性实机演示` 与任务说明 → 点击“创建 pending”→ 点击“执行”。
- **结果**（`evidence/ui-create.json`、`evidence/verify.json`）：
  - start 200 → `runId=257274b9`，status=pending，mode=folder，harness=omp，intent=stability-report；服务端预拉取 `source_pull.rows=1441`、`bytes=1,038,409`、bundle 目录 `data/ingest-lekai_fw3_mdo-u1/c_6b7a6d0eb6b14209a802/`。
  - execute 200 → 引擎 `omp --mode=rpc --model=ustc/qwen-flash --max-time=7200`，24 turns，484.9 s，**completed**。
  - 评分：**42.1 / 100，D 级（不稳定）**；44 参数、20 条 high SPC 发现、4,019 SPC 违规剧集、32 项显著漂移、10 个工况变点；最需关注 MD_TH002/003/004。
  - 工件：`report.md` 5,673 B、`line_report/stability_report.json` 195,225 B、`line_stability_report.html` 549,669 B（`html_selfcheck.pass=true`）、`line_stability_report.md` 28,616 B；`quality_gate.mjs` 独立复跑 **PASS（18 checks，exit 0）**。
  - 改善建议（stability 内嵌）：`status=actionable`，4 条动作（3 B + 1 C），`max_achievable_grade=B`。
  - 结果库新增第 2 行 `257274b9`（summary/key_numbers 来自工件，score 42.1 / `D · 不稳定`）；产线记忆完成钩子记录 `line=lekai-fw3-mdo added=53`（详细见 §7 观察项）。

---

## 4. 点击任务“继续对话”实机验证

- **UI 路径**：登录 → `History` → 定位 `history-row-257274b9` → 点击 `history-continue-257274b9`（“继续对话”按钮）→ 自动切到 `Analyze` 并打开该任务详情（`21-run-open-from-history.png`）→ 在底部 `run-chat-input` 输入追问 → 点击 `run-chat-send`。
- **请求/结果**（`evidence/ui-continue.json`、`screens/23-chat-reply.png`）：
  - `POST /api/diagnosis/chat/257274b9` → **200** `{ mode: "session", resumed: true, reason: null }`。
  - 后端日志：`Spawning omp-chat:257274b9 ... --resume=workspace\.omp-sessions\257274b9\2026-12-24T15-23-14-187Z_....jsonl`（真实恢复同一 OMP session 文件）。
  - 事件流：`user_message`（source=chat）→ `message`（assistant）→ `stats{ subtype: session_chat, durationMs: 9937, numTurns: 1, stopReason: success }`。
  - 19.9 s 返回 460 字中文回复并渲染在消息流；任务仍为 `completed`、score 42.1、report_path 未变。
  - **回复数值核对**：F_PS002 得分 5 / CV 35.0%（报告 5 / 0.35017）、F_PS003 得分 4 / CV 26.9%（报告 4 / 0.269426）、W1C85 得分 30 / 相对漂移 5.15%/天 / R1 判异 90 次（报告 30 / 5.149749 / 90）——全部一致，未编造。

---

## 5. 产线隔离测试（29/29 + 10/10）

**测试准备**：新增普通用户 `r45_line_b`（非 admin）→ 创建产线 B `乐凯 FW3 线 B（隔离演示线）`（`bb55c9c5-...`）→ 创建 B 的工具 `lekai_fw3_mdo_b`（同模拟 API，仅绑定 B）→ 各自签 API token。

**权限矩阵（`evidence/isolation.json`，29/29 PASS）**
- B `GET /api/lines` 仅返回 B（不含 A）。
- B 访问 A：api-tools、tool detail、test、calls、schedules、watch overview/session、run snapshot/session/chat/continue、start on line A → 全部 **404**（`LINE_NOT_FOUND`/`RUN_NOT_FOUND`）。
- B 用 A 的源创建调度 → **409 `DATA_SOURCE_LINE_MISMATCH`**。
- A（非 B 成员）访问 B 的 api-tools / schedules → **404**。
- 未认证访问 → **401**。
- B 结果库不含 `e82ca767`，`GET /api/results/e82ca767` → 404；B 访问 line-memory 治理 API → 403。
- 外部 API（B token）：`data/tools` 仅 B 工具；pull/analyze A 资源 → 404；`external results` 不含 A 结果；A token 仅见 A 工具。

**数据/记忆隔离（`evidence/extra-isolation.json`，10/10 PASS）**
- 产线 A 记忆文件 46 条（UUID key）；产线 B 无记忆目录；`/api/line-memory/lines` 不出现 B；B 的 reviewed-memory 为空。
- 结果库：A 含 `e82ca767`（及后续 `257274b9`），B=0；外部 B 结果=0。
- 运行列表：B=0，不含 A 的运行。
- 数据落盘：A `ingest-lekai_fw3_mdo-u1`（9 项）与 B `ingest-lekai_fw3_mdo_b-u2`（7 项）分离；审计行按 line_id/tool_id 分离（A 7 / B 3）。
- 主实例 watch session 无跨线条目。

---

## 6. 定时任务连续执行 + 自动压缩上下文（8/8）

> 说明：为在可控时间内观察“两个自然周期 + 自动压缩”，本项在隔离实例 `:3212`（独立 DB、**未启用** `IDD_TRUSTED_KNOWLEDGE_RUNTIME`）上运行，使用 `harness=mock`（真实调度器/真实拉取/真实 run/真实压缩器；mock 引擎保证秒级完成）；真实 omp 定时 stability-report 已在 R44 完成（3 次自然 tick，`e82ca767` 46.5/D）。

- 配置：产线 `值守连续性演示线（乐凯 FW3 B 副本）`（`2d81a9b1-...`）、工具 `lekai_watch_demo`、watch policy `cadence_minutes=5`、`session_digest_max_chars=800`；启用后生成 `kind=watch` 调度 `4b57e29b-...`，知识策略为 `disabled`。
- **自然 tick 记录**（`evidence/watch-flow.json`）：
  - Cycle 1：启用后 ~10 s 自然 tick → run `6584bf96` **completed**（拉取 2881 行进 `ingest-lekai_watch_demo-u1`）；会话追加 `seq=1 cycle 第 1 轮快筛（6584bf96）`。
  - 等待 300 s 后 Cycle 2：自然 tick（15 s 粒度）→ 下一轮前自动执行 `compactBeforeCycle` → 追加 **`seq=2 compaction 压缩 #1–#1（1 条 → 341 字符）`** → run `dea2fb9f` **completed**。
  - 第 2 轮 run 的 `user_question` 包含 `[值班会话摘要 v1]`（长度 798）；摘要文本含 `共 1 条（cycle 1 …）… 最近动态 #1 cycle …`；预算 `used_chars=341 / max_chars=800`，`trimmed=[]`。
  - 会话序列：`cycle → compaction → cycle`；完成后 `POST watch/disable`，policy/schedule 均 `enabled=false`。
- 检查项 8/8：两轮完成、两次自然周期、自动压缩生成、压缩先于 cycle2、cycle2 注入摘要、预算达标、watch 已停用等。
- 隔离实例 `:3212` 在验收完成后已停止；主实例 3211 的产线 A 值守策略保持原状态（已配置未启用）。

---

## 7. 验收发现与观察项（如实记录）

| 级别 | 发现 | 证据 / 建议 |
|---|---|---|
| **P3** | **同一产线的记忆 key 分裂**：R44 run3（UUID 绑定）写入 `data/line_memory/<UUID>/` 46 条；本轮 UI run `257274b9` 因 `stability_report.line.line_id` 命中历史别名 `lekai-fw3-mdo`，写入 `data/line_memory/lekai-fw3-mdo/`（+53，总 414），两条同名记录同时出现在 `/api/line-memory/lines` | `evidence/verify.json` memory、`lines.json`；跨线隔离不受影响，但同一产线记忆被拆分；建议 `resolveLineIdentity` 以 run.line_id 为唯一权威或合并别名时归并目录 |
| **P3** | **trusted runtime + mock 引擎的 watch 失败**：主实例（`IDD_TRUSTED_KNOWLEDGE_RUNTIME=1`）上 line B 用 `harness=mock` 启用 watch，调度报 `该引擎未配置按需记忆适配器；请选择支持的引擎或明确关闭记忆`；因 `ensureWatchSchedule` 在 trusted 下硬编码 `knowledgePolicy=on_demand`，而 mock 不支持记忆工具 | 主库 `data_schedules.last_error`；建议 `ensureWatchSchedule` 对不支持记忆的引擎自动降级为 `disabled`（与 untrusted 路径一致） |
| 配置 | 前端使用非默认端口 5181 时，Cookie 会话写请求 403 `CSRF_BLOCKED`；需后端设 `CORS_ORIGINS` 含该来源（默认仅 5180） | 已通过环境变量修复并复验；生产若前后端不同源需显式配置 |
| 环境 | 并行运行的 sibling r21-idd 三系统栈周期性占用 3210/5180/8764，导致我们的托管 RAG 被挤掉；本验收实例固定在 3211/5181 并 adopt 外部 8764 健康实例 | 记录在 `logs/`；建议多栈验收固定独立端口/目录与 RAG 端口 |
| 观察 | UI 创建任务时 `knowledgePolicy` 为默认 `disabled`（未挂 `idd_memory`），与 R44 调度 run 的 `on_demand` 不同；结果库/本地观测写回仍生效 | 若需按需记忆，在 UI 产线范围里选择 `on_demand` 并开启 own_line |
| 观察 | 本轮 watch 连续两周期使用 mock 引擎；真实 omp watch 快筛的端到端（告警/incident/派单）沿用 R18/R7 实测结论 | 需要真实模型值守周期时在可信实例上选 omp/claude（会挂 idd_memory） |
| 观察 | 首次创建隔离线时因脚本异常退出重试产生 1 条同名冗余线，已重命名为 `隔离测试冗余线（重试产物，未使用）` | 非产品缺陷；验收脚本已做幂等保护 |

---

## 8. 证据索引

- `.runtime/acceptance/round45-full-demo-20261224/evidence/`
  - `inventory.json`：架构/能力/健康/DB 盘点
  - `isolation.json`：产线隔离 29 项
  - `extra-isolation.json`：记忆/结果/数据目录隔离 10 项
  - `watch-flow.json`：连续两周期 + 自动压缩 8 项（含压缩条目、摘要、run 问题、预算）
  - `ui-walk.json`：12 页签走查 + 产线可见性
  - `ui-create.json`：UI 创建任务请求/响应、预拉取、runId
  - `ui-continue.json`：History 继续对话、session resume 响应、回复内容
  - `verify.json`：总核对（run 结果、工件、门禁、回复真值、服务状态、记忆）
- 截图：`.runtime/acceptance/round45-full-demo-20261224/screens/`（16 张）
- 脚本：`scripts/r45_inventory.mjs`、`r45_isolation_setup.mjs`、`r45_extra_checks.mjs`、`r45_watch_flow2.mjs`、`r45_ui_walk.py`、`r45_verify.mjs`、`start_backend.mjs`、`start_watch_instance.mjs`
- 日志：`logs/backend-3211.out.log`、`backend-3212.out.log`、`watch-flow2.log`
- 运行工件：`workspace/diagnostic-runs/202612241524003_iddline_257274b9/`（`report.md`、`line_report/`、`advisory/`、`01_ontology/`、`00_input/`）

---

## 9. 结论

本次实机验收覆盖用户要求的全部环节：**系统启动与架构走查、在线 API 接入与诊断、UI 创建分析任务、History 点击任务继续对话（真实 OMP session resume）、不同产线隔离、定时任务连续执行与值班会话自动压缩上下文**，均通过实机验证。核心链路（任务创建 → 确定性分析 → 门禁 → 结果库/记忆 → 续聊）端到端可用，数值可复算、回复有据可查；同时如实记录了两项 P3 级改进点和端口/CORS 等环境注意事项。
