# Round 46 验收报告：多 API 在线接入 + Auto 自动路由 + 上轮问题修复（2026-12-25）

- 执行日期：2026-12-25（北京时间；后端时钟 2026-12-24 16:19–16:40 UTC）
- 范围：`multi-API 在线接入`、`Auto 模式（分发诊断 skill 的 skill）`、Round 45 实机问题修复与全量实机复测
- 结论：**多源预拉取实机通过；Auto 模式真实 OMP 任务通过；上轮 6 项问题全部修复并实机/单测验证；回归门禁全绿**
- 实机证据目录：`.runtime/acceptance/round46-multi-api-auto-20261224/`
- 设计方案：`.runtime/acceptance/round46-multi-api-auto-20261224/plan/design.md`

---

## 1. 结论摘要

| 能力 / 问题 | 结果 | 实机证据 |
|---|---|---|
| 一条产线绑定多个 API 工具 | **原本即支持**（`line_api_tools` 以 `tool_id` 唯一、按 `line_id` 归属）；根因在"单次 run/单个调度只能取一个源" | 新线 C 同线登记 `lekai_fw3_md_temp` + `lekai_fw3_md_drive` 两工具，console API 返回 2 个工具，各自 test/pull 成功 |
| 单次 run 多源在线接入（2–8 源） | **已实现**：`sourceIds` / `sources` → 服务端逐源预拉取 → 组合文件夹 `c_<hex>/`；UI 在线源改多选；外部 `/v1/analyze` 同契约 | UI 勾选两个工具启动 Auto 多源任务 `2dfe785f`；组合目录 2 个带前缀 CSV + `sources.json` + 合并 `report_context.json`；`integrate_merge` 后 45 列（time + 18 MD + 26 其它） |
| Auto 模式（分发诊断 skill 的 skill） | **已实现**：新 skill `industrial-auto-router`（确定性 `route.py` + schema + gate），9 个 intent；UI 默认 Auto、外部 capabilities 暴露 `auto`；后端按 effective intent 解析必需工件 / 评分 / 结果库 / 记忆 | Auto 任务真实 OMP 运行 7.7 min / 25 turns：`auto_route_decision.json` 选 `stability-report`（high, score 12, 多源 → `integrate_merge`）→ 选中稳定性 skill 完整执行 → 44 参数、42.1/D（与 Round 45 单源全量 12h 结果一致）→ `report.md` 7,140 B |
| 记忆 key 分裂（UUID vs `lekai-fw3-mdo`） | **已修**：`resolveLineIdentity` 以 `run.line_id` 为权威；运营上已把重复 UUID key 归并进规范 key | 规范 key 460 findings、保留 UUID 别名、无重复 key；新 Auto run 53 findings 写入 line C UUID 键，无 `iddline_*` 碎目录 |
| trusted 运行时 + mock watch 失败 | **已修**：`ensureWatchSchedule` 按 `supportsMemoryTools(harness)` 决定 `on_demand`/`disabled` | mock watch 调度 `knowledge_policy_json` = `disabled`；真实 tick 跑完 run `70dd6a80` completed |
| 非默认前端端口 CSRF/403 | **已修**：后端自动并入配置 `frontend.port` 的 localhost/127.0.0.1 来源；本轮启动**不设** `CORS_ORIGINS` | 预检 204、响应 `access-control-allow-origin: http://localhost:5181`；带 Origin 的写请求（建线 201、PATCH 200）与 UI 建任务均通过 |
| 审计 `run_id` 为空 | **已修**：`attachRun` 在 start/tasks/external/schedule/watch 建 run 后回填 | 多源预拉 2 条 `purpose=prepull` 均带 `run_id=2dfe785f`；watch 拉取带 `run_id=70dd6a80` |
| 启动恢复不回收 schedule run 行 | **已修**：启动 stale-run 循环调用 `reconcileRunOutcome` | 代码校验通过；`watch-run-reconcile.test.mjs` 全绿（含 false-success 对账） |
| 弱模型不写 `report.md` | **已修**：intent 指令加入醒目 `MANDATORY DELIVERABLE` 段落（缺失即判 failed）；Auto 协议硬约束 | Auto 真实运行产出 run 根 `report.md`；源码断言通过 |
| 结果库 / 隔离 / 继续对话回归 | **通过** | 结果库 `result_id=2dfe785f`、`intent=auto`、score 42.1、verdict `D · 不稳定`；用户 B 访问该 run 404、结果库无该行；Auto run 继续对话 `mode=session resumed=true` 并收到回复 |

实机验收：`live-verify` **23/23 PASS**，`fix-verify` **10/10 PASS**，UI 历史/结果页 **PASS**，继续对话 **PASS**。

---

## 2. 问题回答：当前系统是否只支持绑定一个 API 在线工具？

**不是。** 注册层从 Line-API 工具落地起就支持"一条产线登记任意多个工具"：

- 数据表 `line_api_tools` 以 `tool_id` 为主键、`line_id` 归属，没有"一线一工具"唯一约束；
- 控制台「API 工具」页与 `GET /api/lines/:lineId/api-tools` 按产线列出该线全部工具；
- 每个工具有独立的 test / pull / 缓存目录 / 审计记录 / 密钥引用。

**真正的单点限制在执行入口**：`POST /api/diagnosis/start`、`/api/diagnosis/tasks`、`POST /api/external/v1/analyze` 只接受单个 `sourceId`，一次 run 只能预拉一个数据源；UI 的在线数据源是单选下拉；`data_schedules.source_id` 与 watch 策略 `source_id` 为单值。

本轮已把**单次 run 多源**打通（见 §3.1），一条产线可同时登记多个工具、一次取多个子系统数据并在同一 run 中分析；定时任务/值守仍按"一个 schedule 绑定一个源，一线可建多个 schedule"工作（多源定时预取列入 Phase 2，不改变 watch 单主源语义）。

---

## 3. 设计与实现

### 3.1 多 API 在线接入（Phase 1 已实现）

1. **请求契约（向后兼容）**
   - `sourceId`：单源老契约不变；
   - `sourceIds: string[]`：2–8 个同线 contract 工具，共享 `sourceParams`/`sourceRange`；
   - `sources: [{ sourceId, params?, range?, filename? }]`：逐源独立参数/窗口/文件名；
   - 校验：数量 1–8、不重复、必须为当前用户有 `run` 权限且绑定同一 `lineId` 的启用工具，否则 400 `LINEAPI_SOURCES_INVALID` / `LINEAPI_SOURCE_LINE_MISMATCH`（已加入错误目录与提示）。
2. **服务端多源预拉取**（`data-source.service.mjs` `prepullManyForRun`、`runSourceSpecsFromBody`）
   - 逐源复用既有契约引擎与权限校验，各自落到独立 bundle（`purpose=prepull`）；
   - 在首源缓存目录下创建 `c_<20 hex>/` 组合文件夹（符合既有缓存单元正则，缓存清理与活跃 run 保护天然生效）；
   - 复制各源数据表时加 `<toolId>__` 前缀，并复制 `.manifest.json` / `.report_context.json`；写 `sources.json`（`run-multi-sources/1.0`）与合并 `report_context.json`（合并 units/spec_limits、记录 sources 与 sha256）；
   - run 的输入为组合文件夹（`folderPath`）；单源路径保持原行为与返回结构。
3. **预处理语义**
   - 多源 + `stability-report` 且未显式指定 `preprocessingMode` 时，后端自动置 `integrate_merge`（内部 API 与外部 API 一致）；
   - `auto` 意图由路由决策里的 `suggested_preprocessing_mode` 提示，Auto skill 协议要求多时间源/多文件时对稳定性 skill 使用 `--integrate-merge`。
4. **入口面**
   - 控制台 `POST /api/diagnosis/start`、`/api/diagnosis/tasks` 与外部 `POST /api/external/v1/analyze` 均支持 `sourceIds` / `sources`，响应带 `source_pull`（首源）与 `source_pulls`（全部）；
   - 外部请求只接受已登记工具 id，不接受 URL；多源缺省 intent 仍为 `online-diagnosis`，显式 `stability-report` 自动融合；
   - 工作台在线源由单选 `<select>` 改为多选复选列表（`data-testid="wb-online-source-${source_id}"`，容器 `wb-online-source`，保留 `wb-online-source-toggle` / `wb-online-hours`），多选时发 `sourceIds`，显式稳定性意图自动带 `preprocessingMode: integrate_merge` 并显示多源提示；
   - 审计：所有预拉取（prepull/schedule/watch）建 run 后回填 `line_api_calls.run_id`（`attachRun`）。
5. **Phase 2（设计预留，未实现）**
   - 值守/定时多源：per-(source,line) 水位、窗口对齐/融合口径、事故签名聚合与 `source_ids_json`；本轮在 `AGENTS.md`、`docs/online-schedules.md` 明确"单 schedule 单源"边界。

### 3.2 Auto 模式（分发诊断 skill 的 skill，已实现）

1. **新 skill `.claude/skills/industrial-auto-router/`**（已同步镜像 `.agents/`、`.hermes/`）
   - `SKILL.md` + `references/agent-protocol.md`：Phase 0 输入确认 → Phase 1 `route.py` 写 `auto_route_decision.json` → Phase 2 `quality_gate.mjs` → Phase 3 读取选中 skill 的 `SKILL.md` 并在**同一 RUN_DIR** 完整执行其协议 → Phase 4 强制 `report.md`；
   - `scripts/route.py`：零 LLM、零网络、纯 stdlib。输入问题关键词 + 数据画像（时间列、行数、数值列、DOE 设计列、规格限、在线源、多时间源文件数），输出契约 `auto-route/1.0`：`selected_intent`、`selected_skill`、`confidence`、`score`、`reasons`、`alternatives`、`secondary`、`suggested_preprocessing_mode`、`data_profile`；
   - 规则：显式意图关键词加权优先（改善建议 / DOE / 寻优 / 经验挖掘 / 深诊 / 稳定性 / 快筛），无显式意图按数据画像兜底（多时间源→稳定性；设计矩阵→DOE；通用表→深诊）；在线源快筛→`online-diagnosis`；多时间源 + 稳定性 → `integrate_merge`；
   - `scripts/quality_gate.mjs` + `schemas/auto_route_decision.schema.json`：校验 schema、选中 skill 存在、非 `auto`、理由完整；`tests/run_tests.py` 61 checks；
   - 数据集画像修复：验收中发现 `report_context.json` 旁路文件被计入 `data_profile.files`（`file_count` 3），已收紧 sidecar 正则并排除 `source_id="multi"`；现画像仅列 2 个 CSV 与 2 个工具 id。
2. **后端接入**
   - `ANALYSIS_INTENTS['auto'] = { skill: 'industrial-auto-router', unitRule: true, autoRouter: true }`（9 个 intent）；`buildIntentDirective` 为 Auto 注入"先路由、按选中 skill 执行"的指令，并统一强化 `MANDATORY DELIVERABLE: ... report.md ... missing => FAILED`；
   - `effectiveIntent(runDir, intent)`（`intent-outcome.service.mjs`）：从 `auto_route_decision.json` 解析选中意图，供：
     - 必需工件校验（`diagnosis.service.mjs`：`auto_route_decision.json` + 选中意图必需工件）；
     - 运行结果评分/判定（`intent-outcome.service.mjs`，source 前缀 `auto_route_decision.json→<intent>:`）；
     - 结果库摘要（`results-library.service.mjs`，`RESULT_INTENTS` 增加 `auto`/`online-diagnosis`）；
     - 产线记忆抽取（`line_memory.mjs` `extractFindingsForRun` + `knowledge-writeback.service.mjs`）。
3. **入口面与文档**
   - UI 意图卡第一项为 `Auto 自动路由` 且为默认选中；i18n zh/en、API 工具编辑器默认意图、结果库筛选均加入 `auto` / `online-diagnosis` / `improvement-advisory`；
   - 外部 `/capabilities` 返回 9 个 intent（含 `auto`）；文档计数同步（README/README-zh/CLAUDE/AGENTS/system-overview/api-external，28 skills）；`check-doc-numbers` 通过。

### 3.3 上轮问题修复清单

| # | 问题 | 修复 | 验证 |
|---|---|---|---|
| 1 | 同线记忆 key 分裂 | `resolveLineIdentity`：`run.line_id` 权威，`stability_report.line.line_id` 仅作 fallback 且不覆盖；`ingestRunProposals` 复用同身份解析 | 单测 + 实机：合并后 460 findings、UUID 别名保留；新 Auto run 53 findings 写 line C UUID 键 |
| 2 | trusted + mock watch 失败 | `ensureWatchSchedule` 调 `supportsMemoryTools(harness)`；不支持的引擎自动 `disabled` | 实机 mock watch tick 完成 `70dd6a80`；DB policy JSON `disabled` |
| 3 | 非默认前端端口 CSRF/CORS | `resolveAllowedOrigins` 自动并入 `config.frontend.port` 的 `http://localhost:<port>` 与 `http://127.0.0.1:<port>`（`CORS_ORIGINS` 设置时仍生效） | 无 `CORS_ORIGINS` 启动：预检 204 + Origin 写 201/200；UI 建任务成功 |
| 4 | prepull/schedule/watch 审计无 `run_id` | `line-api-registry.attachRun`；start/tasks/external/schedule/watch 建 run 后回填 | 实机 2 条 prepull + 1 条 watch 均带 run_id |
| 5 | 重启中断后 schedule run 卡 started | `index.mjs` stale-run 循环调用 `reconcileRunOutcome({status:'failed', error})` | `watch-run-reconcile.test.mjs` 全绿 + 源码/启动路径校验 |
| 6 | 弱模型不写 report.md | intent 指令 `MANDATORY DELIVERABLE` 硬约束；Auto 协议同样强制 | Auto 实机产出 `report.md`；单测断言 |
| 7 | 记忆历史分裂运营清理 | 通过管理 API `POST /api/line-memory/lines/:key/merge` 将重复 UUID key 归并进规范 key `lekai-fw3-mdo` | 460 findings、重复 key 移除、源目录 `merged_into.json` 归档 |

---

## 4. 实机环境

| 组件 | 配置 |
|---|---|
| 后端 | 仓库新代码，`http://127.0.0.1:3211`，`IDD_TRUSTED_KNOWLEDGE_RUNTIME=1`，`MAX_CONCURRENT_RUNS=1`，**未设置 `CORS_ORIGINS`**，`FRONTEND_PORT=5181`；DB = Round 44 实机库（同一数据延续） |
| 前端 | Vite `http://127.0.0.1:5181`（Playwright headed Chrome） |
| 模拟产线 API | `.runtime/.../scripts/lekai-plant-serve-v2.mjs` 监听 `:55395`，26,921 行 × 45 列乐凯真实 SCADA 数据（30s 采样）；新增 `/api/v1/mdo/temp/query`（18 路 MD_TH）与 `/api/v1/mdo/drive/query`（26 路 W1C*/F_PS*），原 `/api/v1/mdo/trend/query` 保留；Bearer token 走 `env:LINE_API_LEKAI_TOKEN` |
| 用户 / 产线 | A（admin）：产线 A（乐凯 FW3 单 API，旧）+ 新产线 C（多 API 演示）；B（user）：隔离线 B |
| 新产线 C | `271f19c9-9f4b-4e91-a67c-2bc26731c846`，登记 `lekai_fw3_md_temp` 与 `lekai_fw3_md_drive` |

---

## 5. 实机验收结果

### 5.1 多工具 + 多源预拉取 + Auto 真实运行（run `2dfe785f`）

1. **同线两工具注册与探活**
   - `POST /api/lines/:lineC/api-tools` × 2 均 201（带 `Origin: http://localhost:5181`）；
   - 单工具 test/pull：`temp` 1441 行 × 19 列、`drive` 1441 行 × 27 列，均来自真实数据尾部 12h 切片；
   - 产线 API 统计：`temp` 3 次、`drive` 3 次、`trend` 1 次。
2. **UI 建任务（Auto + 多选 + 12h）**
   - 选择线 C → Auto 卡片激活（`Auto 自动路由`）→ 开启在线取数 → 勾选 `lekai_fw3_md_temp` + `lekai_fw3_md_drive`（多选提示可见）→ 12h；
   - 问题："请用 Auto 模式分析…这 12 小时的真实运行数据：这条线运行稳不稳定？…"；
   - `POST /api/diagnosis/start` 200 → pending；`POST /api/diagnosis/execute/2dfe785f` 200；
   - 启动响应 `source_pulls` 2 项；组合目录 `data/ingest-lekai_fw3_md_temp-u1/c_607d6dc411b24271a652/` 含：
     - `lekai_fw3_md_temp__*.csv`（1441×19）+ `.manifest.json` + `.report_context.json`
     - `lekai_fw3_md_drive__*.csv`（1441×27）+ `.manifest.json` + `.report_context.json`
     - `sources.json`（`run-multi-sources/1.0`）+ 合并 `report_context.json`（2 sources）。
3. **Auto 路由**
   - `auto_route_decision.json`：`selected_intent=stability-report`、`selected_skill=industrial-line-stability-report`、`confidence=high`、`score=12`、`suggested_preprocessing_mode=integrate_merge`、`multi_source=true`、`time_series_files=2`；原因：显式"稳不稳"意图 + 多时间源需受控时间轴融合；
   - 路由 gate 通过；agent 读取选中稳定性 skill 协议并在同一 RUN_DIR 执行。
4. **执行结果**
   - 运行耗时 461.6s（约 7.7 min）、25 turns、stopReason=success；
   - 预处理 `00_input/preprocessed_data.csv`：1441 行 × **45 列**（time + 18 个 `MD_TH*` + 26 个 `W1C*/F_PS*`），确认按时间轴外连接合并、零缺失；
   - `line_report/stability_report.json`：44 个参数入评、**评分 42.1 / D 级（不稳定）**、4019 个 SPC 违规剧集、32 项显著漂移、10 个显著变点、20 条 high 发现；与 Round 45 单源 44 参数 12h 结果（42.1 / D）完全一致，证明两子 API 合并等价于全量数据；
   - 产物：`line_report/line_stability_report.html`（496 KB）、`line_stability_report.md`（29 KB）、`line_report/html_selfcheck.json` 13/13 pass（agent 报告稳定性质量门禁 18 checks PASS）、`advisory/` 改善建议工件齐全；
   - 强制交付物 `report.md` 7,140 bytes，包含自动路由 provenance（intent / skill / 置信度）、45 列融合说明、42.1/D 结论与产物引用；
   - 运行结果：score=42.1、verdict=`D · 不稳定`；`analysis_results` 行 `result_id=2dfe785f`、`intent=auto`、score=42.1、verdict=`D · 不稳定`；
   - 产线记忆：`data/line_memory/271f19c9-.../findings.jsonl` 53 条（按 run.line_id 权威键，无 `iddline_*` 碎目录）；
   - 审计：2 条 prepull `line_api_calls` 均 `run_id=2dfe785f`；
   - UI 复核：History 行显示 `R46 Auto 多源在线验收_2dfe785f`、42.1、`D · 不稳定`、OMP；Results 页显示自动路由、42.1、D · 不稳定（截图 `screens/r46-04-history-auto-run.png`、`r46-05-results-auto-run.png`）；
   - 继续对话：`POST /api/diagnosis/chat/2dfe785f` 返回 `200 {mode:'session', resumed:true}`，约 14s 后收到 OMP 会话回复，正确总结所选 skill、42.1/D 与报告路径。

### 5.2 修复项实机验证（`fix-verify` 10/10）

| 检查 | 结果 |
|---|---|
| 两子 API test/pull（1441×19 / 1441×27，pull 201） | PASS |
| 无 `CORS_ORIGINS` 下预检 204 + Origin 写请求 200，ACAO=`http://localhost:5181` | PASS |
| trusted 运行时 mock watch：policy `disabled`、run completed | PASS |
| watch 拉取审计 `run_id=70dd6a80` | PASS |
| 多源 prepull 审计 2 条均带 `run_id=2dfe785f` | PASS |
| 记忆归并：规范 key 460 findings、UUID 别名保留、重复 key 归档 | PASS |
| 新 Auto run 记忆写入 line C 权威键（53 条，无 scene 碎目录） | PASS |
| intent 指令含强制 `report.md` 断言 | PASS |
| 启动恢复调用 `reconcileRunOutcome` 断言 + reconcile 单测 | PASS |
| Auto run 实机交付 `report.md` | PASS |

### 5.3 回归与门禁

| 门禁 | 结果 |
|---|---|
| 后端全套（除端口 3991 被外部进程占用的 `tenancy-auth`）：`node --test test/*.test.mjs`（前序） | **742/742 pass** |
| `tenancy-auth.test.mjs`（临时端口 3971 隔离运行，日志 `logs/tenancy-auth-3971.log`） | **24/24 pass** |
| 本轮相关后端定向套件（含 `analysis-intent` / `intent-outcome` / `line-memory` / `watch-policy` / `transport-security` / `line-api-prepull` / `line-api-frontend-contract` / `watch-run-reconcile` / `results-library`） | **135/135 pass** |
| `industrial-auto-router` skill tests（`tests/run_tests.py`） | **61/61 pass** |
| 前端 Vite 生产构建（前序，构建后无前端改动） | **成功** |
| skill 镜像一致性 `node scripts/sync-harness-skills.mjs --check` | **653 files identical** |
| skill 设计审计 `node scripts/audit/skill-design.mjs` | **failures=0**（28 skills / 17 agents） |
| 文档数字守卫 `node scripts/check-doc-numbers.mjs` | **OK**（28 skills · 17 agents · 14 engines） |
| 隔离回归（用户 B 访问 line C Auto run snapshot） | **404**；B 结果库无该结果 |
| 外部 capabilities | 200，9 个 intent（含 `auto`） |

---

## 6. 验收中发现并当场修复的问题

- **Auto 路由数据画像把 `report_context.json` 计入数据文件**：实机 Auto run 的 `auto_route_decision.json` 记录 `file_count=3`（2 CSV + `report_context.json`），`source_ids` 含 `multi`。虽然不影响路由选择与后续融合，但在报告中会误导"源文件数量"。已修改 `route.py`：sidecar 正则匹配裸 `report_context.json`，并过滤 `source_id="multi"`；用同一组合目录重跑路由，画像为 **file_count=2、2 个 CSV、source_ids=[lekai_fw3_md_drive, lekai_fw3_md_temp]**，61/61 测试通过并同步镜像。该 run 的原始决策工件（含 `file_count=3`）保留作为审计记录，正文已说明。

---

## 7. 边界与后续建议

1. **定时任务 / watch 多源**：仍为"一 schedule 一源；一线可多工具、多 schedule"。多源增量需要窗口对齐与水位语义，按设计留待 Phase 2，不在一轮里草率融合不同采样率。
2. **多源契约**：`sourceIds` / `sources` 仅支持 contract 工具（非 legacy YAML 源），最多 8 源；单源老契约不变。
3. **预处理模式**：多源 `stability-report` 自动 `integrate_merge`；其他意图（如 Auto 命中稳定性）依赖路由决策的 `suggested_preprocessing_mode` 与选中 skill 协议，弱模型若不遵循会出现"只看单表"——已在 Auto skill/protocol 写明强制命令与 CP 门禁，建议对弱模型配置更高能力模型或加运行后列数校验告警（后续可做成确定性后置校验）。
4. **Auto 路由器**：确定性关键词 + 画像规则，不调用 LLM；问题是多意图混合时按优先级/分数择优并在 `alternatives` 留下候选，用户可在决策 JSON 看到理由。
5. **记忆历史数据**：规范 key 现包含 460 findings（原 414 + 原 UUID 重复 key 46 已归并）；后续如再遇到别名分裂，可复用 `POST /api/line-memory/lines/:key/merge`。
6. **未提交**：本轮改动仍在工作区（与仓库惯例一致，未执行 git commit/push）。

---

## 8. 证据索引（`.runtime/acceptance/round46-multi-api-auto-20261224/`）

| 文件 | 内容 |
|---|---|
| `plan/design.md` | 设计方案（现状 / 多源 / Auto / 修复 / 验证计划） |
| `scripts/lekai-plant-serve-v2.mjs` | 乐凯真实数据模拟在线 API（trend/temp/drive 三端点） |
| `scripts/r46_setup.mjs` | 登录、记忆归并、CORS/Origin 建线、两工具注册/探活、mock watch 修复验证 |
| `scripts/r46_ui_auto.py` | UI 建 Auto + 多源 12h 任务并执行 |
| `scripts/r46_verify.mjs` | 实机结果校验（23/23） |
| `scripts/r46_fix_verify.mjs` | 修复项校验（10/10） |
| `scripts/r46_chat.mjs` | Auto run 继续对话 session resume |
| `scripts/r46_ui_verify.py` | History / Results 页显示复核 |
| `evidence/setup-fixes.json` | 建线/工具/CORS/watch 原始响应 |
| `evidence/ui-auto-create.json` | UI 表单操作、start/execute 响应 |
| `evidence/live-verify.json` | 23 项实机断言与产物数据 |
| `evidence/fix-verify.json` | 10 项修复断言 |
| `evidence/chat-continue.json` | 继续对话响应与回复 |
| `evidence/ui-verify.json` | History/Results 文本与截图记录 |
| `screens/r46-01..05-*.png` | 多源 Auto 表单、pending、running、History、Results 截图 |
| `logs/backend-targeted.log`、`logs/tenancy-auth-3971.log`、`logs/guards.log` | 回归门禁日志 |
| `runtime/route-fresh-check.json` | 修复后路由器在同一组合目录上的画像输出 |

实机 run 产物：`workspace/diagnostic-runs/202612241624318_iddline_2dfe785f/`（`auto_route_decision.json`、`report.md`、`line_report/`、`advisory/`、`00_input/preprocessed_data.csv` 等）。
