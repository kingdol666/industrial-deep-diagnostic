# Round 47 实机演示与全功能验收报告（含 R46 新增功能复测）

- 执行日期：2026-12-25（北京时间；后端时钟 2026-12-24 16:40–17:10 UTC）
- 目标：启动真实项目做实机演示；覆盖 **API 在线接入诊断、定时器定时分析、系统架构、分析任务创建、点击「继续对话」、产线隔离、定时任务连续执行与自动上下文压缩**；并对 R46 新增的 **多 API 多源接入 + Auto 自动路由** 做完整验收
- 结论：**全部功能实机通过**；本轮另发现并修复 1 个后端缺陷（watch digest 快照延迟落盘）与 1 个运行环境问题（Vite 长驻进程依赖预打包失配导致 ECharts 初始化报错，重启前端恢复）
- 实机证据目录：`.runtime/acceptance/round47-full-demo-20261225/`
- 相关设计/上一轮报告：`.runtime/acceptance/round46-multi-api-auto-20261224/plan/design.md`、`docs/acceptance/round46-multi-api-auto-20261224.md`

---

## 1. 实机环境与运行作业

| 组件 | 现场配置 |
|---|---|
| 后端 | `http://127.0.0.1:3211`（仓库新代码 pid 164080；`IDD_TRUSTED_KNOWLEDGE_RUNTIME=1`、`MAX_CONCURRENT_RUNS=1`、`FRONTEND_PORT=5181`、未设 `CORS_ORIGINS`）；DB = Round 44 延续实机库 |
| 前端 | `http://127.0.0.1:5181`（Vite dev，重启后新 pid 206352；Playwright headed Chrome 实测） |
| RAG | `:8764` external adopt（健康） |
| 模拟乐凯真实产线 API | `http://127.0.0.1:55395`（`lekai-plant-serve-v2.mjs`，25,921 行 × 45 列真实乐凯 FW3 SCADA 数据；trend/temp/drive 三端点） |
| 演示用户/产线 | A（admin）：线 A `bd9f3f79…`（单工具 `lekai_fw3_mdo`）、线 C `271f19c9…`（双工具 `lekai_fw3_md_temp` + `lekai_fw3_md_drive`）；B（user）：线 B `bb55c9c5…`（隔离线，`lekai_fw3_mdo_b`） |

本轮实机产生的作业：

| 作业 | 触发方式 | run_id | 引擎 | 结果 |
|---|---|---|---|---|
| 定时 pull_analyze 在线快筛 | 线 A schedule `67456c15…`，定时器自然 tick（6.1s 后触发） | `5345d250` | mock | completed，score 96 / ENDORSED；audit `purpose=schedule` 带 `run_id` |
| 值守连续两轮 + 自动压缩 | 线 B watch policy（5 分钟 cadence，自然 tick） | `d8a09ba9` → `8609c94c` | mock | 两轮均 completed；轮间自动压缩（seq 6，712/800 字符）；间隔 301s |
| 外部 API 多源快速链路 | `POST /api/external/v1/analyze`（`sourceIds` × 2，`wait:true`） | `bf5df908` | mock | completed；组合目录 `c_015b8841…`；2 条 prepull audit 带 run_id |
| **Auto 多源在线真实任务** | **UI 工作台创建（Auto + 勾选两工具 + 12h）→ 待执行 → 执行** | **`f4211e99`** | **omp（真实）** | **completed，10 分 39 秒，42.1 / D 级；45 列融合；report.md 8,379 B** |
| 继续对话（UI 点击） | History 行 `继续` 按钮 → UI 聊天输入 | `f4211e99` | omp 会话 resume | `mode=session, resumed=true`；18.5s 后收到会话回复 |

---

## 2. 系统架构实机检查（9/9）

- 后端 `/api/health`：`ok`（DB ok、RAG external ok、lineApi ok 4 工具、scheduler ok）。
- 外部 `/api/external/v1/capabilities`：**9 个 intent**（含 `auto → industrial-auto-router`）、**14 个引擎**（OMP `runs_capable=true` 支持全部 9 intent）。
- 仓库架构：**28 skills × 17 agents × 14 引擎 × 9 intents**（`check-doc-numbers` 校验通过）。
- UI 架构走查（12 个页签全部可见）：Data / Diagnose / Chat / Reports / Results / Lines / Watch / Memory / API 工具 / Ontology / History / Settings。
  - 工作台 **8 张意图卡**（Auto 默认选中 + 深诊 / 稳定性 / 快筛 / DOE / 经验挖掘 / 闭环寻优 / 改善建议）；后端第 9 个 intent `online-diagnosis` 是在线快筛的专用别名（结果库筛选器完整列出 9 个意图 + 全部意图）。
  - 引擎选择器选中 OMP；线选择器仅显示 A 自有 线 A + 线 C（不出现线 B）。
  - 线 C 在线数据源复选列表显示两工具，多选后提示「已选择 2 个数据源：…多源稳定性报告会自动启用受控时间轴融合（integrate_merge）」。
  - API 工具页切到线 C 可见 `lekai_fw3_md_temp` 与 `lekai_fw3_md_drive` 两个工具。
  - Ontology 页图视图 ECharts 正常渲染（本轮修复 Vite 依赖失配后 fatal=0、canvas=1）。
- Auto 路由器确定性矩阵（CLI 实跑 6 类问题）：稳定性→`stability-report`、在线快筛（`--online-source`）→`online-diagnosis`、DOE→`doe-analysis`、根因→`deep-diagnosis`、改善→`improvement-advisory`、经验挖掘→`experience-mining`，全部 high，6/6。

---

## 3. API 在线接入诊断 + Auto 模式实机作业（run `f4211e99`）

### 3.1 任务创建（UI 两步制）

1. Diagnose 页选线 C → 激活 Auto 卡（默认）→ 勾选在线取数 → 勾选 `lekai_fw3_md_temp` + `lekai_fw3_md_drive` → 窗口 12h → 填问题：
   > 「请用 Auto 模式分析乐凯 FW3 多API演示线这 12 小时的真实运行数据：这条线运行稳不稳定？请按最合适的分析逻辑完成分析并给出结论，最后在本次 run 目录根写入 report.md…」
2. 点击启动 → `POST /api/diagnosis/start` **200** 创建 pending run `f4211e99`（`analysisIntent=auto`、`harness=omp`、`line_id=线 C`，响应含 `source_pulls` 2 项）→ 点击「执行」→ `POST /api/diagnosis/execute/f4211e99` **200**。
3. 服务端预拉取两工具各 1441 行（temp 19 列、drive 27 列），组装组合目录 `data/ingest-lekai_fw3_md_temp-u1/c_ad2af4613d4e42d5827a/`（2 个 `<toolId>__*.csv` + 旁路文件 + `sources.json` + 合并 `report_context.json`）。

### 3.2 Auto 路由与真实执行

- `auto_route_decision.json`（AR-3d2698c2e7b4）：`selected_intent=stability-report`、`selected_skill=industrial-line-stability-report`、`confidence=high`、`score=12`、`suggested_preprocessing_mode=integrate_merge`；
- **数据画像已是修复后干净形态**：`file_count=2`（仅两个 CSV，无 `report_context.json` 旁路）、`time_series_files=2`、`multi_source=true`、`source_ids=[lekai_fw3_md_drive, lekai_fw3_md_temp]`；
- Agent 按选中稳定性 skill 协议在同一 run 目录执行完整 Phase 0→4，预处理融合后 `00_input/preprocessed_data.csv` = **1441 行 × 45 列**（time + 18 路 `MD_TH*` + 26 路 `W1C*/F_PS*`）；
- 真实 OMP 执行耗时 **10 分 39 秒**（16:55:19→17:05:58），完成 241 个事件（含心跳/步骤）；
- 稳定性结果：**44 参数入评，42.1 / 100，D 级（不稳定）**，20 条 high 发现、4019 个 SPC 违规剧集、32 项显著漂移、10 个显著变点，最需关注 `W1C40@PV1`、`W1C7C@PV1`、`W1C7D@PV1`；
- 产物：`line_report/stability_report.json`、`line_stability_report.html`（自检 **13/13 PASS**）、`line_stability_report.md`、`advisory/` 改善建议工件、run 根 `report.md`（5,226 字符 / 8,379 字节，含自动路由 provenance、关键数值与产物引用）。

### 3.3 结果回流与审计

- run 行：`analysis_intent=auto`、`score=42.1`、`judge_verdict=D · 不稳定`；
- 结果库：`result_id=f4211e99`、`intent=auto`、score 42.1、verdict `D · 不稳定`，摘要为「该系统在本时段总体运行不稳定（42.1 分，D 级）…」；
- 产线记忆：线 C 权威键 findings 53 → **106**（本次新增 53 条，按 Auto 路由后的 `stability-report` 抽取；无 `iddline_*` 碎目录）；
- 审计：2 条 `purpose=prepull` 的 `line_api_calls` 均回填 `run_id=f4211e99`；
- 产线 API 统计累计：trend 5 / temp 7 / drive 7 次调用。

---

## 4. 分析任务创建与「继续对话」（UI 点击实测）

- History 页显示 `R47 Auto 多源在线实机演示_f4211e99`（已完成、42.1、`D · 不稳定`、OMP）；Results 页显示 10 条结果，含本 run（自动路由、42.1、D · 不稳定）。
- 点击该行 **继续** 按钮 → 打开 run 对话视图 → 在 UI 聊天框发送：
  > 「请用三句话总结本次 Auto 多源分析：路由选中的 skill、核心评分与最需要关注的参数，并说明报告文件位置。」
- `POST /api/diagnosis/chat/f4211e99` 返回 **200**，`{runId:'f4211e99', mode:'session', resumed:true}`；约 **18.5 秒**后收到 OMP 会话回复，正确总结：
  - 路由选中 `industrial-line-stability-report`（`stability-report`，high，`integrate_merge` 融合 drive+temp 两个 30s 时间源 1441×45）；
  - 核心结论 42.1 / D 级，44 参数，20 条 high SPC 判异、32 漂移、10 变点；
  - 最需关注 W1C40@PV1、W1C7C@PV1、W1C7D@PV1，报告位于 run 根目录。
- 截图：`screens/r47-09-history-r47-run.png`、`r47-10-run-open-from-history.png`、`r47-11-chat-sent.png`、`r47-12-chat-reply.png`；证据 `evidence/ui-continue.json`。

---

## 5. 定时器定时分析（pull_analyze schedule）

- 线 A 新建 schedule（`67456c15-27ef-47cc-84ac-c2e3a251cb91`：`sourceId=lekai_fw3_mdo`、`intent=online-diagnosis`、`harness=mock`、`cadence_seconds=3600`、`startNow=true`、`knowledgePolicy={mode:disabled, own_line:false, references:[]}`）。
- 调度器 tick（15s）在 **6.1 秒**内自然触发 → 真实取数 2881 行 → 创建并执行 run `5345d250` → **completed**（score 96 / ENDORSED）。
- `line_api_calls` 产生 1 条 `purpose=schedule`、`ok=1`、`rows=2881`、`run_id=5345d250` 的审计；`data_schedules.last_run_id=5345d250`、`last_status=completed`。
- 演示结束删除该测试 schedule（200），History 页可见该调度产生的 run（UI walk `history_has_schedule_run=true`）。

---

## 6. 定时任务连续执行 + 自动上下文压缩（watch 实机）

- 线 B（隔离用户 B）保存 watch 策略：`harness=mock`、`source_id=lekai_fw3_mdo_b`、`cadence_minutes=5`、`window_rows=240`，任务简报含 `{{window_from}}/{{window_to}}/{{session_digest}}` 等模板变量；
- trusted 运行时（`IDD_TRUSTED_KNOWLEDGE_RUNTIME=1`）下自动降级 `knowledge_policy_json={"mode":"disabled","own_line":true,"references":[]}`（mock 无记忆适配器，不再报错）；启用后调度器 armed。
- **自然 tick 连续两轮**（实跑约 5 分 9 秒）：
  - 第 1 轮 `d8a09ba9`：启用后 7.6s 触发 → completed；watch session 记录 cycle（seq 5）。
  - 第 2 轮 `8609c94c`：第 1 轮后 **301s** 自然触发 → completed；问题长 1181 字符，包含 `[值班会话摘要 v1]` 头与上一轮引用。
- **自动上下文压缩**：第 2 轮开始前 `compactBeforeCycle` 自动生成 compaction 条目 **seq 6：`压缩 #1–#5（5 条 → 712 字符）`**，位于 cycle1 与 cycle2 之间；预算 `max_chars=800, used_chars=712, tail_entries=8, trimmed=[tail_drop, tail_drop]`，压缩后的摘要注入第 2 轮问题。
- 两轮审计：`line_api_calls purpose=watch` 两条均回填 `run_id`（d8a09ba9 / 8609c94c）；两轮 run 的 digest 快照文件 `00_input/context/watch_session_digest.json` 均真实存在（见 §8 修复）。
- 隔离：线 A watch session total=0；演示后 disable，policy/schedule 均 enabled=false。
- 证据：`evidence/watch-flow.json`（**16/16 PASS**）、`logs/watch-flow.log`。

---

## 7. 产线隔离实机验收（12/12）

| 检查 | 结果 |
|---|---|
| 用户 B 读取线 C / 线 A 的 API 工具 | 404 |
| 用户 B 对线 C 工具发起 test/pull | 404 |
| 用户 B 读取线 C watch overview / schedules | 404 |
| 用户 B 读取线 C Auto run snapshot `f4211e99` | 404 |
| 用户 B 结果库（4 条）全部属于线 B（无 A/C run） | PASS |
| 用户 B 外部结果库（4 条）不含线 C Auto run | PASS |
| 用户 B 外部 `/v1/data/tools` 仅返回 `lekai_fw3_mdo_b` | PASS |
| 用户 B 外部 `/v1/analyze` 指定线 C 源 → 404 `LINE_NOT_FOUND`，且线 C run 数增量 0 | PASS |
| 记忆与取数目录按产线/属主隔离（line C 记忆存在；line B 无记忆目录；ingest 分 u1/u2 目录） | PASS |
| 本轮全部 run 归属正确（线 A/u1、线 B/u2、线 C/u1） | PASS |
| UI 线选择器仅见 A 自有 2 线（不含线 B）；Lines 页不显示线 B | PASS |
| 值守会话隔离（线 A session total=0） | PASS |

证据：`evidence/isolation.json`、`evidence/ui-walk.json`。

---

## 8. 本轮发现与修复

### 8.1 后端缺陷：watch run 的 digest 快照从未写入 workspace

- **现象**：`watch-session.service.mjs` 的 `snapshotDigestForRun(runId, digest)` 在 `schedule.service.mjs` 创建 run 后立即调用，此时 `diagnostic_runs.workspace_path` 尚未生成（引擎还未启动），函数直接 `return null`，导致 `00_input/context/watch_session_digest.json` 审计快照在真实运行中从未落盘（Round 45 证据中也曾为 false，当时未被注意；本轮准备演示时复查发现）。
- **修复**：加入 `pendingDigests` 延迟队列——创建时若 workspace 未知则暂存摘要，完成钩子 `appendCycleFromRun(runId)` 在 run 终态、workspace 已知时写入快照并清理；若创建时 workspace 已存在（单测/同步场景）则直接写入。
- **回归**：新增测试 `digest snapshot is deferred until the run workspace exists (completion hook flushes it)`（`test/watch-session.test.mjs`，7/7 通过）；本轮 watch 实机两轮 run 快照文件均为 `true`（修复前 R45 为 false）。
- 相关全量回归：后端全套 **743/743**、tenancy **24/24**、watch/prepull 定向 **32/32**。

### 8.2 运行环境问题：长驻 Vite dev 进程依赖预打包失配导致 ECharts 初始化 fatal

- **现象**：实测进入 Ontology 页（以及任意挂载 `v-chart` 的视图）触发前端 fatal 覆盖层：`mounted hook Error: Initialize failed: invalid dom`（vue-echarts `chartHost` 未获取到 DOM）。
- **根因**：运行中的 Vite dev 进程（昨夜启动）内存中的依赖优化图与磁盘 `.vite/deps` 不一致：`vue.js?v=26d547db` 引用了 `chunk-B665PHYY.js`，而 `vue-echarts.js?v=03297d27` 引用了 `chunk-ZPQ2SKT6.js`，形成**两份 Vue 运行时**，导致跨副本组件 ref/onMounted 失效。属于长驻 dev server 缓存失配，非业务组件代码缺陷。
- **处置**：重启 Vite dev（新 dep hash：`vue.js?v=6db24ecc` / `vue-echarts.js?v=a4e0d086` 共用同一 runtime chunk），复测 Ontology 页 `fatal=0`、`canvas=1`、UI 走查 12 页签无 render error；全流程 UI 演示正常。
- **建议**：依赖/锁文件变化或长时间运行后，重启前端 dev server（或清 `node_modules/.vite`）；生产构建页面不受影响。

### 8.3 说明：UI 意图卡数量

- 后端/外部 API 共 9 个 intent；工作台展示 8 张意图卡（`online-diagnosis` 是 `quick-screen` 的在线别名，不单独占卡片），结果库意图筛选器完整列出 9 个 intent。

---

## 9. 自动化回归与门禁

| 门禁 | 结果 |
|---|---|
| 后端全套（除端口 3991 外部占用项）：`node --test test/*.test.mjs` | **743/743 pass** |
| `tenancy-auth.test.mjs`（临时端口 3971） | **24/24 pass** |
| watch/prepull 定向套件（含新增 digest 延迟快照测试） | **32/32 pass** |
| `industrial-auto-router` skill tests | **61/61 pass** |
| 全 skill 测试 `scripts/test-skills.mjs` | **28 skills / 0 failure** |
| skill 镜像一致性 `sync-harness-skills --check` | 一致 |
| `scripts/audit/skill-design.mjs` | failures=0 |
| `scripts/check-doc-numbers.mjs` | OK（28 skills · 17 agents · 14 engines） |
| 前端 | 实机 UI 走查/创建/继续对话/History/Results 全通过；Ontology 图正常渲染 |

---

## 10. 证据索引（`.runtime/acceptance/round47-full-demo-20261225/`）

| 文件 | 内容 |
|---|---|
| `evidence/setup-architecture.json` | 登录/健康/能力/线工具/plant/router 矩阵（9/9） |
| `evidence/schedule-analysis.json` | 定时 pull_analyze schedule 验收（6/6） |
| `evidence/watch-flow.json` | watch 两轮连续执行 + 压缩 + 快照 + 审计（16/16） |
| `evidence/isolation.json` | 产线/工具/结果/记忆/外部 API 隔离（12/12） |
| `evidence/external-multi.json` | 外部 `/v1/analyze` 多源快速链路（4/4） |
| `evidence/ui-auto-create.json` | UI 建 Auto 多源任务 + start/execute 响应 |
| `evidence/live-verify.json` | Auto 真实 run f4211e99 工件/结果/记忆/审计校验（16/16） |
| `evidence/ui-continue.json` | UI 点击继续对话 + session resume 回复 |
| `evidence/ui-verify.json` | History/Results 页面显示校验 |
| `evidence/ui-walk.json` | 12 页签架构走查、8 意图卡、多选源、线隔离 |
| `screens/r47-01..14-*.png` | 工作台多源、API 工具、History/Results、建任务、继续对话截图 |
| `logs/backend-full.log`、`logs/tenancy-auth-3971.log`、`logs/backend-targeted.log`、`logs/guards.log`、`logs/watch-flow.log` | 测试与演示日志 |
| `scripts/r47_*.{mjs,py}` | 本轮可复跑验收脚本 |

实机 run 产物：`workspace/diagnostic-runs/202612241656039_iddline_f4211e99/`（`auto_route_decision.json`、`report.md`、`line_report/`、`advisory/`、`00_input/preprocessed_data.csv` 等）。

---

## 11. 边界与后续建议

1. 定时任务/值守仍是「一个 schedule 绑定一个源，一线可建多个 schedule」；多源定时预取为 Phase 2。
2. `mock` 引擎用于定时/值守/外部快速链路的调度验证（不产出真实统计）；真实分析链路由 OMP 的 Auto 多源 run 验证；生产定时分析应配置 `harness=omp`/`claude`。
3. 真实 Auto 多源任务本轮耗时约 10.6 分钟（44 参数、45 列、完整稳定性+改善建议+门禁+报告），属正常模型推理耗时；`MAX_CONCURRENT_RUNS=1` 下定时任务会入队等待。
4. 建议前端 dev server 在依赖变化后重启，并将「同一浏览器会话内 Vue/ECharts 分块一致性」纳入前端启动检查（本轮已通过重启现场规避并验证）。
