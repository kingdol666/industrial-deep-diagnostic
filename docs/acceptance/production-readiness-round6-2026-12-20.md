# 验收报告（第六轮）：在线接入诊断全链路 · 多 skill 集成作业 · 值守分发 · 记忆/本体复用与人类修订 — 2026-12-20

- **基线**：main `045e387`（第五轮终稿）+ 本轮工作树补丁（见 §9；未提交）
- **环境**：后端 3210（`IDD_TRUSTED_KNOWLEDGE_RUNTIME=1`，本机代理 `127.0.0.1:7890`，`NO_PROXY=localhost,127.0.0.1,::1`；本地 22:59 启动 → 03:00 写入 watch 超时补丁后重启（pid 208132）→ 03:28 写入派单生命周期补丁后重启（**pid 181320**，RAG 托管 pid 180228））+ 前端 5180（HTTP 200）+ RAG 8764（managed）
- **模型网关**：`ustc/qwen-flash`（omp v19.8.4，`--thinking=medium`）；0 点（本地 00:00 = UTC 16:00）额度刷新后启动实机作业
- **验收账号**：`e2e_ontology`（user id 21，role=user；会话 + `idd_` API token 双身份）
- **验收脚本**：
  - 零额度（mock）：`scripts/e2e/acceptance-round6.mjs`（api / watch / knowledge 三模式）+ 隔离实机 `scripts/e2e/line-api-live-acceptance.mjs`（独立端口 53712 + 本地假产线 API 53713）
  - 实机（omp）：`scripts/e2e/acceptance-round6-live.mjs`（main / intents / chat / review / memory / watch 六阶段，状态与证据落 `.runtime/acceptance/round6-20261220/`）

## 0. 结果总表

| 阶段 | 载体 | 结果 |
|---|---|---|
| 零额度 · 外部 API（api） | mock harness | **53 / 53** |
| 零额度 · 值守（watch） | mock harness | **10 / 10** |
| 零额度 · 知识/记忆/复核面（knowledge） | 主实例 | **19 / 19** |
| 零额度 · 线上取数隔离实机（line-api live） | 独立后端实例 + 假产线 API + mock | **31 / 31** |
| 实机 · main（在线接入诊断 + 外部 API 全链） | omp · run `91c36729` | 提交 202 ✓；task/结果/统一视图/结果库/snapshot/工作区 **6 / 6**（`accept-r6-live-main3.log`）；SSE 终态回放单独验证 ✓（8 523 B / ≈1 s，`event: result`）；首轮 `3448034d` 因网关 500 判 failed（防虚假成功）→ `--retry-failed` 重提 |
| 实机 · intents（6 意图多 skill 并发） | omp | 首轮 6 提交全 202：3 完成 / 3 失败；`--retry-failed` 重提 quick-screen `782e79f5`、doe-analysis `d836d14b` 均 completed → **6 / 6 意图最终 completed**（重试阶段 `live/intents: 14 passed, 0 failed`） |
| 实机 · chat（继续诊断对话，2 轮） | omp session resume | **2 / 2**（mode=session, resumed=true；回复 452 / 81 字符，84 s / 16 s） |
| 实机 · review（人类复核层） | 真实 run `91c36729` | **8 / 8** |
| 实机 · memory（记忆/本体复用/人类修订） | 真实 run `91c36729` | **7 / 7**（含 2 条 promote→publish：`583d874a`、`e44c4e3c`） |
| 实机 · watch（值守周期，真实 omp） | omp · 首轮 `d356ba84` failed（15 min 硬编码超时，已修）→ 重跑 **`7af275d8`** completed | 终轮 **10 / 11**（`accept-r6-live-watch.log`）：唯一 FAIL 为脚本只读台账 page 1 的分页断言（cycle 条目在 page 2 seq=3，人工翻页复核通过，脚本已修）；派单子 run 2 个（`400090b9`、`515ca77d`，quick-screen；网关 404/500 中断判 failed → 决策 failed、incident 回 open 可重放，见 §6.2） |

## 1. 系统启动与服务健康（走查结论：设计无误）✅

- `GET /api/health` → `status: ok`；`database: ok`；`rag: {status: ok, mode: managed, port: 8764}`（后端自启托管，不重复拉起；重启后 pid 202156）；`scheduler: {enabled: 2, armed: 2, auto_paused: 1, last_error: null}`；`lineApi: {enabled: true, tools: 5, calls_24h: {total: 23, failed: 0}}`（收尾快照，19:13 UTC）；`activeRuns` 随实机作业变化（并发上限 2）。
- `GET /api/external/v1/capabilities`（API token）：**8 意图 × 14 执行引擎**；意图—技能映射：
  `deep-diagnosis → industrial-analysis-auto`（默认）；`stability-report → industrial-line-stability-report`；`quick-screen` / `online-diagnosis → industrial-sentinel`；`doe-analysis → industrial-doe-analyzer`；`experience-mining → industrial-tuning-memory`；`optimizer-campaign → industrial-optimizer-loop`；`improvement-advisory → industrial-improvement-advisor`。
- 引擎能力真值：`mock/omp/claude` 声明 `session_resume`；`omp/claude` 携带记忆工具；每个 harness 声明其受支持意图（不支持组合 → `INTENT_UNSUPPORTED_ON_HARNESS`，mock 阶段校验）。
- 0 点前完成静态设计走查（任务 #8）：路由—服务—脚本分层、line 十件隔离（404 不泄露存在性）、`IDD_TRUSTED_KNOWLEDGE_RUNTIME` 信任运行时下的 `on_demand` 策略、watch watermark/duplicate_window/lease、结果库 `summary` 系统托管 vs `description/tags` 用户可编辑等，未见阻断性设计缺陷；观察项汇总在 §8。

## 2. 外部 API 作业流程（实机 omp，run `91c36729`）✅

### 2.1 认证与鉴权边界

| 项 | 实测 |
|---|---|
| 会话登录 / API token 签发 | 200；token 前缀 `idd_…`（明文仅签发时展示一次） |
| API token 身份 | `auth_type=api_token`，与用户会话同权读、受限写 |
| 缺 token | `401 AUTH_REQUIRED` |
| 人类复核写、promote 等敏感写 | API token → `403 HUMAN_SESSION_REQUIRED`；session 可写 |
| 跨租户隔离 | 第二租户看不到我们的 run/结果/产线工具（404 / `LINE_NOT_FOUND`，不泄露存在性） |

### 2.2 作业提交 → 任务 → 结果（`POST /api/external/v1/analyze`）

```
POST /v1/analyze {folderPath, analysisIntent:'online-diagnosis', harness:'omp', lineId, sceneName, question, knowledgePolicy:{mode:'disabled'}, reportLanguage:'zh', timeoutMinutes:90}
→ 202 {task_id:TASK-MXW33112-J6A4, run_id:91c36729, status:'accepted', links:{task,result,stream,...}}
GET  /v1/tasks/:id           → 轮询至终态 completed（dur=3963 s，含排队）
GET  /v1/tasks/:id/result    → result.report_md 4221 字符（面向外部的裁剪版），summary 为「industrial-sentinel watch 快筛」报告
GET  /v1/analyze/:runId      → {intent:'online-diagnosis', status:'completed', result:{report_md, artifacts:{artifacts,missing}, verdict, score}, html_reports:[1], files:{html:[1]}}
GET  /v1/results?limit=50    → total=122，首条即 result_id=91c36729（intent=online-diagnosis，summary 241 字符）
GET  /v1/results/91c36729    → 详情含 summary / summary_json / metadata / report_md / report_md_url …
GET  /api/diagnosis/snapshot/91c36729?events_limit=… → events_total=127（有界事件流）
```

- **SSE 流**（`/v1/analyze/:runId/stream`）：
  - 运行期直连读到活事件（首轮 run 记录了 41 852 字节的流内容）；
  - 终态 run 回放：`curl -N` **≈1 s 内**收到 `event: result`（8 523 字节）并结束 —— 外部调用方无论何时接入都能拿到终态。
  - 注：脚本内 50 min 计时器在 17:58 完成前主动 abort（`events=2 result=false`）属脚本计时上限，非服务缺陷，已用独立 `curl` 复核。
- **结果库**：自动索引（`upsertResultFromRun` 完成钩子写入，`result_id = run_id`）；`PATCH /results/:id` 可改 `description/tags`；`PATCH summary` → `400 SUMMARY_READONLY`（系统托管）；分类 CRUD（创建/改名/归档/删除回落 uncategorized）在 mock 阶段 6 项全过。
- **统一视图 vs 工作区**：`workspace/diagnostic-runs/202612201736359_iddline_91c36729/` 含 `report.md`、`.pipeline_events.jsonl`、`run_manifest.json` 与 `00_input → 06_scripts` 八段目录；报告头标注「分析意图 online-diagnosis（不执行默认 9 步深度诊断管线；按 industrial-sentinel 协议 Phase 0-4 执行）」，质量门禁 6/6 PASS，`provenance.zero_llm=true`，107 条告警（high 57 / warn 50 / critical 0）。
- **错误码面（mock 阶段 53 项中的负向断言）**：`EXTERNAL_DATA_REQUIRED`、`EXTERNAL_INTENT_UNKNOWN`、`HARNESS_UNKNOWN`、`HARNESS_UNAVAILABLE`、`ONTOLOGY_UNSUPPORTED_INTENT`、`PREPROCESSING_MODE_UNSUPPORTED_INTENT`、`RESULTS_QUERY_INVALID`、`RUN_NOT_FOUND`、`DATA_SOURCE_UNKNOWN`、`AUTH_REQUIRED` 均返回声明状态码与 code。
- **线上取数（Line-API 工具）**：console 注册 → `test`（真实请求，不落盘）→ `pull`（归一化 CSV + report_context + manifest 落 cache）→ `cache/sweep` dry-run → 外部 `/v1/data/{tools,sources,pull}` → 按 `sourceId` 预拉创建 run（202）→ 调用审计（purpose 全覆盖，无凭证值）→ 源凭证吊销 → `LINEAPI_UPSTREAM_AUTH` 502 → 恢复后自动续跑（隔离实机 31 / 31）。

## 3. 多 skill 集成作业（实机 omp × 6 意图并行）

提交：`POST /v1/analyze` × 6（全部 202；并发上限 2 → 其余 `queued`，事件 `system/queued`）。首轮结果与重试：

| 意图（skill） | run | 终态 | 耗时 | 事件 | verdict / 关键产物 |
|---|---|---|---|---|---|
| quick-screen（industrial-sentinel） | `face987f` → 重试 **`782e79f5`** | 首轮 failed → **重试 completed** | 1124 s | 118 | 首轮：网关 500 导致 `sentinel/alert.json`、`sentinel/quick_screen_report.html` 缺失（防虚假成功判 failed）。重试：**verdict `alert · 120 alerts`**；report_md 4415 字符；artifacts 7 / missing 0；html 1；`sentinel/alert.json`（133 KB）、`sentinel/watch_report.md`（24 KB）、`sentinel/quick_screen_report.html`（116 KB）、`watch_baseline.json`、`01_ontology/*`、`report.md`（7.1 KB）；工作区 15 文件 |
| stability-report（industrial-line-stability-report） | `b3ff918f` | **completed** | 3870 s | 94 | **verdict `B · 亚稳定`，score 77.2**；report_md 6788 字符；artifacts 8 / missing 0；html 2；`line_report/stability_report.json`、`charts.json`、`01_ontology/*`（含 `ontology_reuse.json`） |
| doe-analysis（industrial-doe-analyzer） | `1f089547` → 重试 **`d836d14b`** | 首轮 failed → **重试 completed** | 1122 s | 115 | 首轮：第 1 个 turn 即网关 500（`Agent ended without producing report.md`）。重试：**verdict `A · full_factorial`**；report_md 5769 字符；artifacts 15 / missing 0；html 2；`01_profile/*`、`02_analysis/{effect_table,model,association_screen,ontology_consistency}.json`、`conclusions/{doe_conclusion,recommendations,next_design,optimization_guidance}.json`、`report.html`、`report.md`（8.5 KB）；工作区 42 文件 |
| experience-mining（industrial-tuning-memory） | `fead9569` | **completed** | 3867 s | 112 | **verdict `fallback_generic · 0 playbooks`**；report_md 4439 字符；工作区 `06_experience/attribution/*.json`、`tuning_experience.jsonl`、`conclusions/recommendation.json`；非法 action log 隔离到 `00_input/quarantine/`；质量门禁 8/8 |
| optimizer-campaign（industrial-optimizer-loop） | `c1bf81c3` | **completed** | 7829 s（含排队） | 300 | **verdict `exhausted · round 6`**；report_md 4698 字符；`01_state/optimizer_state.json`、`02_rounds/R001–R006`（trial_design/trial_result）、`conclusions/{optimization_conclusion,recipe}.json` |
| improvement-advisory（industrial-improvement-advisor） | `4e2d79dd` | **completed** | 7827 s（含排队） | 126 | **verdict `advisory_only · 1 action`**；report_md 3748 字符；`advisory/improvement_advisory.html`（36 KB）、`advisory_actions.json`（19 KB）、`charts.json`；html 1 |

**重试与最终统计**：首轮 6 个意图 3 完成 / 3 失败，3 个失败全部落在 16:24–16:47 的网关阻塞窗口（omp turn 收到 500 → 产物缺失或 `report.md` 未产出 → 后端按「防虚假成功」判 failed）。18:16 用 `--retry-failed --intents quick-screen,doe-analysis` 重提：`782e79f5`（quick-screen）与 `d836d14b`（doe-analysis）分别 1124 s / 1122 s 完成，重试阶段 `live/intents: 14 passed, 0 failed`（`accept-r6-live-intents2.log`）。**最终 6 / 6 意图 completed**；6 个真实 run 共 6 份报告（对外 `report_md` 3748–6788 字符）、6 份 HTML（stability ×2、doe ×2、quick-screen ×1、advisory ×1）、`missing=[]`。旧失败 run 保留在案（`live.intentHistory`：`face987f`、`1f089547`；main 首轮 `3448034d` 同）。

**观察**：外层统一视图 `result.artifacts` 对 `experience-mining / optimizer-campaign / improvement-advisory` 三个新意图返回空数组（`missing=[]`），而工作区内产物真实存在（见上表）——统一视图的产物清册尚未覆盖这三个意图（§8 观察 2）。

## 4. 继续诊断对话（`POST /api/external/v1/chat`，实机 omp session resume）✅ 2 / 2

| 轮 | 请求 | 返回 | 回复（事件流 `message` role=assistant, source=session_chat） |
|---|---|---|---|
| ① | `{"run_id":"91c36729","message":"请基于刚才的诊断结论，列出接下来 24 小时最需要现场确认的 2 个验证动作（每条一句话，说明要确认什么）。"}` | 200 `delivered=true mode=session resumed=true` | 84 s（`stats.durationMs` 80.1 s），452 字符：①核查 12-02 06:00–12:00（第 60/90/605 行变化点）压力上行原因；②确认压力漂移在窗口结束后是否延续，取最新 1–4 h 数据跑 watch 快筛 |
| ② | `{"run_id":"91c36729","message":"很好。请把以上两条验证动作再压缩成三条给班组长的口头交接要点，每条不超过 20 个字。"}` | 200 `delivered=true mode=session resumed=true` | 16 s（`stats.durationMs` 13.0 s），81 字符：「1. 查昨晨6点到 noon 压力升因，是否工艺调整。（18字）2. 复查压力是否回落4.37，仍高就上报。（17字）3. 48小时内固化正式基线。（11字）」 |

- 事件序列（每轮）：`user_message source=chat` → `system/session_chat`（「已发送到当前 OMP session，不重新启动诊断流程。」）→ `thinking` → `message(role=assistant, source=session_chat)` → `stats(subtype=session_chat, stopReason=success)`；无任务 prompt 重注入、无重跑。
- run 事件总数 117 → 127（两轮各 +5）；`session_id=omp:run:91c36729`；后端日志 `Spawning omp-chat:91c36729 … --max-time=7200 --session-dir=…`。
- 守卫（前轮+mock 阶段在案）：运行中 `409 RUN_NOT_IDLE`、pending `400 RUN_PENDING`、on_demand 记忆作业禁恢复 `409 KNOWLEDGE_RESUME_UNSUPPORTED`、未知 run `404 RUN_NOT_FOUND`。

## 5. 记忆经验、本体模型复用与人类修改持久记忆层（实机）✅

### 5.1 人类复核（review 阶段，8 / 8）

| 检查 | 实测 |
|---|---|
| 默认态 | 真实完成 run 复核默认 `unreviewed / revision 0 / reuse_enabled=true / stale=false` |
| API token 写复核 | `403 HUMAN_SESSION_REQUIRED` |
| 人类写复核（confirmed + reuse_enabled） | 200，`revision 1`，字段回读一致 |
| 仅追加历史 | `history.items=1` |
| 过期 revision 写 | `409 REVIEW_REVISION_CONFLICT` |
| review-context 预览 | 200（eligible human priors `[]` → 尚无先验时返回空列表） |
| 复核进入记忆复核队列 | `GET /api/line-memory/reviews?status=confirmed` 含该 run（items=1） |

DB 证据：`diagnosis_review_revisions` 共 15 行，最新一行 `run_id=91c36729, revision=1, status=confirmed, comment=「R6 实机复核：诊断结论与窗口数据一致，现场按建议动作复测确认。」`。

### 5.2 人类把复核提升为可复用知识（promote → publish）

- `POST /api/lines/:lineId/memory/91c36729/promote {title, applicability}` → 200，经验资产 **draft v1**（`583d874a…`、`e44c4e3c…`，两次运行各产生一条）；
- `POST /api/knowledge/assets/:id/versions/1/publish {confirmed:true, visibility:'catalog', public_read:true}` → `published`（发布必须 `confirmed:true`，否则 `400 KNOWLEDGE_INVALID_INPUT`——mock 阶段在案）；
- `knowledge_publication_audit` 43 行（draft_created → published 逐条留痕）；
- 知识层生命周期（mock 阶段 19 / 19）：experience/dataset 资产 draft→publish→v2 draft→publish→withdraw 后不可读（404）；dataset CSV 公式注入拒绝；`public_read` 不含下载权（无 grant 时 404）；授权后下载字节一致（`attachment` + `nosniff`）；已发布经验可 `copy` 到另一条线（保留 `copied_from` 溯源）；per-user grant 授/撤；API token 可读 catalog。

### 5.3 持久记忆层落盘与人类修订面

| 面 | 实测 |
|---|---|
| 线记忆存储 `data/line_memory/<lineKey>/` | `lineKey=06e8ee95-…`（= 验收产线），`findings=10`，`consensus=6`（完成钩子 `ingestCompletedRun` 从完成 run 的 schema 校验产物抽取，幂等） |
| 知识观测台账 `knowledge_observations` | 120 行（全库，19:14 UTC 快照）；本轮 `91c36729` → 4 条、`b3ff918f` → 12 条、`7af275d8`（watch）→ 4 条（FTS 索引 `knowledge_observation_fts` 同步） |
| 检索审计 `knowledge_retrievals` | 全库 492 行；本轮主 run 与 6 意图 0 行；**watch 两次真实 run 有**：`d356ba84` 3 行（agent 通道，ok×5 条）、`7af275d8` 30 行（agent 通道 7 + preview 通道 23；ok 27 / no_match 3；引用 91 次 `local_observation`）→ 见 §6.2 |
| 记忆提案 `memory_proposals` | 全库 53 条（历史 run，含 approve/reject 审计 72 行）；**本轮验收产线 0 条**——主 run、6 意图与 watch run 中 agent 均未调用 `memory_propose`（`idd_memory` 为 on_demand 策略，模型自选；`GET /api/memory-proposals?runId=91c36729` → 200 count=0）；提案的批准/拒绝/审计路径由后端测试与历史数据覆盖（§7） |
| 人类修订入口 | `/api/memory-proposals`（list / audit / approve / reject，session 限定）；`/api/line-memory/{reviews,lines/:key/findings,refute,unrefute,merge,consolidate,proposals/:id/approve|reject}`（adminOnly，非 admin 账号不可达，属角色边界） |

### 5.4 本体模型复用（实机三次真实复用 + 场景克隆）

| 面 | 实测 |
|---|---|
| 复用 1（quick-screen 首轮 `face987f`） | `01_ontology/ontology_reuse.json`：`reused_from: data/ontology_store/offline-data_diag/sentinel/v1/ontology.json`（scene `offline-data_diag@v1`） |
| 复用 2（stability-report `b3ff918f`） | `ontology_reuse.json`：`reused_from: data/ontology_store/verify_stab_20261217/stability/v1/ontology.json`（scene `verify_stab_20261217@v1`） |
| 复用 3（派单子 run `515ca77d`） | `01_ontology/ontology_reuse.json`：`reused_from: data/ontology_store/offline-data_diag/sentinel/v1/ontology.json`（scene `offline-data_diag@v1`，`reused_at` 19:17:53 UTC；该 run 随后因网关 500 中断，见 §6.2） |
| 新入库资产 | `data/ontology_store/r6live_quick_screen_20261220160229/sentinel/v1`（v1，profile=sentinel，stage=collected）；`GET /api/ontology/assets` → `scene_count=67` 含该 `r6live_*` 场景 |
| 场景克隆（本体复用 clone） | `POST /api/lines/:lineId/ontology/r6live_quick_screen_20261220160229/copy {version:1}` → 200，新场景 `<scene>.line-06e8ee95dee9.<suffix>`（进入线命名空间） |
| 产线场景清单 | `GET /api/lines/:lineId/ontology/scenes` → count=5→6，含 `r6live_online_*`、`r6live_stability_report_*`、`r6live_improvement_advisory_*`、`r6live_experience_mining_*`、`r6_mock_qs_*` |
| 观察 | 完成钩子不自动把 run 本体写入共享 store：`91c36729`（online-diagnosis）无 `01_ontology/`；`b3ff918f` 复用既有本体未新存；`4e2d79dd` 有 `01_ontology/ontology.json` 未入库；只有 agent 主动 `ontology_store save`（sentinel 快筛）才入库 → 见 §8 观察 3 |

## 6. 定时监控、值守与任务分发

### 6.1 零额度阶段（mock + 隔离实机）

- **watch 计划面（10 / 10）**：`PUT /v1/watch/policies`（5 min、line 工具为源、mock）→ 回读 → overview 未 armed → `POST /api/lines/:lineId/watch/enable` → `kind=watch` 计划落地 + policy enabled → run-now：**mock（无记忆适配器）在信任运行时下按 `on_demand` 策略在 createRun 时失败关闭并给出显式原因** → 第二轮同窗 `skipped duplicate_window` 不新建 run → `session ledger + digest`、`overview.last_status`、`sessions compaction` → disable 后 `armed=false`（不留无人值守 mock 循环）。
- **隔离实机（31 / 31）**：假产线 API（回环）→ 注册 API 工具（`env:LINE_API_LIVE_TOKEN`）→ test / pull / 归一化 / cache sweep 预览 → 引擎可用性探测 14/14 → 预拉建 run（mock 完成，score 96 ENDORSED）→ watch 策略 + arm → run-now 周期 1 成功 → 周期 2 仅表头 → `skipped empty_window`（中性）→ 周期 3 吊销凭证 → `502 LINEAPI_UPSTREAM_AUTH` 并写入 schedule 行 → 恢复后周期 4 再次成功 → **自然 tick**（`next_run_at` 到点自动触发，5 min 节拍）→ `watch health` 报 `empty_windows / data_stale` → 30 s `pull-analyze` 计划自然 tick ≥2 次 → 调用审计 purpose={test,api,prepull,schedule,watch} 全覆盖且无凭证值。
- **历史计划在案**：`757191f0`（`acc_line_b`，5 min，每轮 `duplicate_window skipped`）、`b54d1c26`（`acc_line_a`，60 min）、1 个 `auto_paused`；后端日志持续可见 5 min 节拍的 skipped 记录，scheduler `enabled=2 / armed=2 / auto_paused=1`。

### 6.2 实机 watch 阶段（真实 omp：首轮暴露 15 min 硬编码超时 → 修复 → 重跑 10 / 11 + 派单 2 个真实子 run）

**轮次 1（18:38 UTC，工具 `r6l_20261220183808`，run `d356ba84`）**：`PUT /v1/watch/policies` 200 → `enable` 200（schedule `dc335b2c`，`kind=watch`）→ `run-now` 202 → run 在 **921 s 被 `omp_timeout` 截断**（failed，138 事件；`accept-r6-live-watch1.log` 8 pass / 3 fail）。该轮实际已写出 `sentinel/alert.json`（132 KB）、`sentinel/quick_screen_report.html`（116 KB）、`sentinel/watch_report.md`（24 KB）、`sentinel_out/*`、`00_input/{data,report_context.json,watch_baseline.json,watch_window.csv}`、`run_manifest.json`（14 文件），唯缺 `report.md`。3 个 FAIL：① run 未 completed；② overview `last_status=failed`（对账正确：`last_run_id=d356ba84`）；③ `00_input/context/line_memory.json` 不存在（完成钩子 `ingestCompletedRun` 只在 completed 时写）。其余 8 项通过：session ledger 记 cycle（digest 352 字符）、summary 列出 armed、**on-demand 记忆检索 3 次（ok，各 5 条，来源 local_observation）**、`review-context` 返回主 run 人工复核 takeaway、disable 200。
**根因（本轮发现的真实缺陷）**：`watch-policy.service.mjs` 的 `ensureWatchSchedule` 写 `data_schedules.timeout_minutes` 时**硬编码 15 分钟**（INSERT 字面量 15，UPDATE 不维护该列）；而 online-diagnosis 快筛实机耗时 8–26 min（主 run `91c36729` 起跑→完成 ≈26 min；重跑 8.3 min）→ 15 min 被引擎超时收割，且失败轮不写 `report.md` / 不写线记忆上下文。
**修复**：`ensureWatchSchedule` 的 INSERT/UPDATE 改读 `watchTimeoutMinutes()`（`config.diagnosis.watch_timeout_minutes`，默认 45）；`config/default.yaml` 增 `diagnosis.watch_timeout_minutes: 45`；`app/backend/test/watch-policy.test.mjs` 新增用例（默认 45；改 60 后重新 enable 刷新为 60）→ 该文件 **11 pass / 0 fail**。19:00:43 UTC 重启后端（新 pid 208132；RAG 托管子进程随启 ok，pid 202156；`/api/health` ok，scheduler enabled=2 armed=2）；DB 核实 schedule `timeout_minutes=45`。

**轮次 2（19:01 UTC，工具 `r6l_20261220190117`，run `7af275d8`）**：policy 200 → arm 200（同 schedule id，warnings=0；DB `timeout_minutes=45`）→ run-now 202 → run **`7af275d8` completed，19:09:33 UTC，dur=501 s（含启动），118 事件**；工作区 `202612201902577_iddline_7af275d8/`：`report.md`（Protocol W，含「1. 既往经验检索」对照表）、`sentinel/{alert.json,watch_report.md,quick_screen_report.html,watch_baseline.json,…}`、`00_input/context/line_memory.json`（13 334 B）、`01_ontology/`、`run_manifest.json`、`.pipeline_events.jsonl`。`accept-r6-live-watch.log` **10 pass / 1 fail**：

- **报告**：同窗口同数据 107 条告警（与主 run 一致），quality_gate 6/6；`memory_search` 命中本线历史观测（L5 先验，逐项「以本轮数据核验」：pressure_bar / line_speed_m_min / temp_c `confirmed`、thickness_um 部分印证、两条漂移/相关 `na`），结论「方向一致，无冲突项」。
- **session ledger**（`GET /api/external/v1/watch/session?lineId=…`）：total=63 条；page 1（50 条/页）为 30 dispatch + 20 incident，**cycle 条目在 page 2：seq=3「第 2 轮快筛（7af275d8）」，refs 记 `report_path`**。验证脚本当时只读 page 1 → 记 1 FAIL；已改为翻页查找（`acceptance-round6-live.mjs`）→ 该 FAIL 属**脚本断言偏差，非系统缺陷**。
- **digest / overview / summary**：digest 1 546 字符；overview `schedule.last_status=completed`、`last_run_id=7af275d8`、`health.armed=false`（收尾已 disable）；`/api/watch/summary` 该行 `armed=false、incidents.active=23`。
- **人类确认先验 → 下一次运行（L5 复用）**：完成钩子写入 `00_input/context/line_memory.json`（len 13 334；keys `contract_version, collected_at, line_key, matched_alias, stats, latest_state, entries, human_reviewed, injected_text`）：`human_reviewed = {run_id: "91c36729", revision: 1, status: "confirmed", takeaway: "该产线窗口出现同类波动时，先核对测温回路与导热油流量，再用独立批次复测一轮确认方向。"}`，`injected_text`（647 字符）含该 takeaway → 人类复核的先验被带入下一次运行上下文。
- **on-demand 记忆检索（本轮真实发生）**：`knowledge_retrievals` 30 行（agent 通道 7 + preview 通道 23；ok 27 / no_match 3；引用 91 次 `local_observation`，来源为 `91c36729` 与 `b3ff918f` 入库观测）；`review-context` 200 返回主 run 复核。
- **告警 → 事件 → 派单链（真实分发）**：watch run 收口时 watchdog 为告警建 **23 条 incident**（`high` 13、`warn` 10），写 `dispatch_decisions` 23 条：`suppressed` 11（「R5 低严重度 → 仅入看板不派单」）、`skipped` 10（「执行上限 2 个活动派单（稍后可重放）」）、**`dispatched` 2**（「R2 单变量形态告警首发 → 立即加密快筛观察」）→ 后端日志 `Dispatch executed: DSP-20261220-c0db → run 400090b9 (quick-screen)`、`Dispatch executed: DSP-20261220-221f → run 515ca77d (quick-screen)` → 2 个**真实 quick-screen 派单子 run**（omp，timeout 60 min，19:09:33 起跑，并发 2/2 占满，`515ca77d` 先入队后由空槽位拉起）。
- **派单子 run 实录**：两个子 run 均跑起真实 omp 回合（`400090b9`：20 turns / 732 s，55 事件；`515ca77d`：16 turns / 825 s，51 事件，期间完成一次**本体复用** `01_ontology/ontology_reuse.json ← offline_data_diag@v1` 并写出 `01_ontology/*`、`02_processed/watch_baseline.json`、`00_input/context/incident_context.json`），终因**网关故障**中断——`400090b9` 19:21:47 收到 `404 No worker available for model 'qwen4-moe'`（model group `qwen-flash`），`515ca77d` 19:23:20 收到 `500 APIConnectionError: Response payload is not completed`（`provider_unavailable`）——两者终态均按「Run ended without required artifacts (sentinel/alert.json, sentinel/quick_screen_report.html) — marked failed to prevent false success」判 **failed**。
- **由此暴露的第二个真实缺陷（已修）**：这两次失败走的是 completion handler 的「缺必需产物」false-success 分支，该分支此前只调 `reconcileRunOutcome` + `appendCycleFromRun`，**未调 `handleDispatchRunCompletion(runId)`** → `dispatch_decisions` 停在 `dispatched`、对应 2 条 incident 停在 `analyzing`（同函数其余终态分支均有该调用）。修复：两个 false-success 分支均补 best-effort `handleDispatchRunCompletion(runId)`（`app/backend/src/services/diagnosis.service.mjs`）；`watch-run-reconcile.test.mjs` 增同风格源码护栏用例 → `watch-run-reconcile.test.mjs` + `dispatch-executor.test.mjs` **11 pass / 0 fail**；19:28 UTC 重启后端（pid 181320，RAG 托管 pid 180228，health ok）。部署后对两条真实失败 run 执行同一 hook：`DSP-20261220-c0db → failed`、`DSP-20261220-221f → failed`；`INC-20261220-9303`、`INC-20261220-8549` 由 `analyzing` 回到 `open`（可 replay，session ledger seq 64–67 留痕）。收尾该线 incident：**`open` 23 条（high 13 + warn 10）**，`/api/watch/summary` 该行 `incidents.active=23`。
- **收尾 disable 200**：`armed=false`、policy `enabled=false`，不留无人值守循环；既有历史计划 `757191f0`/`b54d1c26` 仍按节拍运行（scheduler enabled=2 / armed=2）。

### 6.3 任务分发面

- 分析任务：`POST /v1/analyze → 202 {task_id, run_id}` → `GET /v1/tasks/:id`（排队/运行/终态）→ `/result`；并发上限 2 时其余 run 记 `system/queued` 事件排队（本轮 6 意图提交即触发），空出槽位后自动开跑。
- 值守分发：`/api/external/v1/watch/{policies,overview,session,digest}`、`/api/lines/:lineId/watch/enable`、`/api/schedules/:id/runs`（台账）、事件 `watch_cycle / dispatch_update / incident_update / watch_health`（capabilities 声明）；mock watch 的 fail-closed 与 duplicate_window、live watch 的完整周期见 6.1/6.2。
- **实机派单（本轮真实发生，§6.2）**：watch run `7af275d8` 的告警 → 23 条 incident → `dispatch_decisions` 23 条：`dispatched` 2（R2 规则「单变量形态告警首发 → 立即加密快筛观察」）→ 2 个真实子 run `400090b9`、`515ca77d`（quick-screen，omp；均跑起真实 omp 回合，因网关 404/500 中断，按缺产物判 failed → 派单决策 `failed`、incident 回 `open` 可重放）；`skipped` 10（执行上限 2 个活动派单，可重放）；`suppressed` 11（R5 低严重度仅入看板）。派单审计（`dispatch_decisions` 全库 272 行）与 incident 状态机（`open → analyzing → open/advised`）均落库并写 session ledger。

## 7. 门禁与测试

| 项 | 结果 |
|---|---|
| `node scripts/run-all-tests.mjs`（26 步：backend + shared-scripts + skill-contracts + mirror-drift + doc-numbers + 20 个 skill 电池） | **25 / 26**：backend 1 个环境性失败（`data-folder-ownership.test.mjs` symlink `ENOENT`，Windows 下建符号链接受限）+ 1 个 timing 取消（`enhance-trigger.test.mjs` 40 s 超时，宿主同时跑实机 omp 作业）；其余 25 步全 PASS（skill 电池如 industrial-doe-analyzer 194 s、line-stability 95 s、optimizer-loop 85 s、sentinel 60 s、tuning-memory 56 s 均绿） |
| 补丁后复跑 | `data-folder-ownership.test.mjs`：**5 pass / 1 skipped**（ENOENT → skip，不再假红）；`watch-policy.test.mjs`（含新增超时预算用例）：**11 pass / 0 fail**；`watch-run-reconcile.test.mjs` + `dispatch-executor.test.mjs`（含新增「false-success 分支关闭派单生命周期」护栏用例）：**11 pass / 0 fail** |
| 后续全量 backend `npm test` | 在宿主高负载（另一用户的 r14 并发实验 + 本轮 omp 长作业）期间两次尝试均卡在 timeout 类用例（enhance-trigger 等 8 个）被中止——未取得全绿，如实记录（与第五轮「资源型时序失败」同源）；watch 补丁后未再全量重跑，仅定向跑 `watch-policy.test.mjs` 11 / 11 |
| 新增单测 | `app/backend/test/line-api-proxy.test.mjs`（出站代理：仅在有 proxy env 时启用 `EnvHttpProxyAgent`，loopback 始终直连）✔；`watch-policy.test.mjs` 新增「watch schedule carries a configurable run budget（默认 45，改 60 后刷新）」✔ |
| 本轮补丁 | ① `app/backend/src/services/line-api/fetch.mjs`：出站按 `HTTPS_PROXY/HTTP_PROXY` 走 `EnvHttpProxyAgent`（loopback 直连），修复本机代理环境下公网 gist 取数超时；② `app/backend/test/line-api-proxy.test.mjs` 新增；③ `app/backend/test/data-folder-ownership.test.mjs` ENOENT skip；④ `scripts/e2e/acceptance-round6-live.mjs` 新增（六阶段实机验收脚本，多次修订；含 watch 台账翻页修正）；⑤ `scripts/e2e/acceptance-round6.mjs`（零额度验收脚本，本轮新建）；⑥ `app/backend/src/services/watch-policy.service.mjs` + `config/default.yaml`：watch 计划运行预算从硬编码 15 min 改为可配置 `diagnosis.watch_timeout_minutes`（默认 45）；⑦ `app/backend/test/watch-policy.test.mjs` 新增用例；⑧ `app/backend/src/services/diagnosis.service.mjs`：两个 false-success 失败分支补 `handleDispatchRunCompletion(runId)`（派单子 run 失败时关闭派单生命周期：决策 `failed`、incident 回 `open` 可重放）；⑨ `app/backend/test/watch-run-reconcile.test.mjs` 新增同风格源码护栏用例 |

## 8. 设计观察与改进建议（按优先级）

1. **`online-diagnosis` 不在结果库过滤白名单**：`analysis_results` 已索引 `intent=online-diagnosis`（结果库 total=122 首条即 `91c36729`），但 `GET /v1/results?intent=online-diagnosis` → `400 RESULTS_QUERY_INVALID`（`RESULT_INTENTS` 只列 7 个意图）。建议：`RESULT_INTENTS` 纳入 `online-diagnosis`（或过滤时映射到 sentinel 域）。
2. **统一视图产物清册未覆盖 3 个新意图**：`GET /v1/analyze/:runId → result.artifacts.artifacts` 对 `experience-mining / optimizer-campaign / improvement-advisory` 返回 `[]`（`missing=[]`），而工作区确有产物（`advisory/*.html`、`06_experience/*`、`02_rounds/*`）。建议把三意图的标准产物清单接入统一视图（否则外部调用方看不到 HTML/JSON 产物，如 advisory 的 36 KB HTML 只出现在 `html_reports` 计数里，`files.html` 有 1）。
3. **run 本体不自动入共享 store**：只有 agent 主动 `ontology_store save` 才入库（本轮 sentinel 快筛入库 1 个；stability 复用旧本体；online-diagnosis 无 `01_ontology/`；advisory 有本体未入库）。跨 run 本体复用目前依赖 store 中既有场景或 agent 自觉保存；建议在完成钩子对「有 `01_ontology/ontology.json` 且通过校验」的 run 做自动收养（或至少登记 candidates）。
4. **on_demand 策略下是否调用记忆工具取决于模型**：主 run `91c36729` 与 6 个意图 run **0 次**检索、0 条提案；但同一策略下 watch 轮次真实发生了检索——`d356ba84` 3 次、`7af275d8` 30 条审计（agent 通道 7 次 + preview 通道 23 次，命中 `local_observation` 91 次引用），并在报告 §1 写出「既往经验检索」对照表；提案（`memory_propose`）在验收线仍为 0。结论：on_demand 链路本身是通的（watch 场景被模型主动使用），但普通分析意图的提示词没有把「先查本线经验」变成稳定行为。建议：在分析意图的提示词/工具清单里显式要求先 `memory_search` 并给出引用格式；watch 场景可考虑默认 `own_line` 预算。
5. **watch 计划运行预算硬编码 15 分钟（已修）**：`ensureWatchSchedule` 写 `data_schedules.timeout_minutes=15` 且更新时不维护该列，而 online-diagnosis 真实快筛 8–26 min → 首轮 watch run `d356ba84` 在 921 s 被 `omp_timeout` 截断（失败轮不写 `report.md` 与线记忆上下文）。已改为 `diagnosis.watch_timeout_minutes`（默认 45）并补单测（11/11），重跑 `7af275d8` 501 s 完成。建议：watch 预算按意图给出默认（quick-screen / online-diagnosis ≥ 25–45 min，试跑标定）。
6. **派单子 run 在 false-success 失败分支不关闭派单生命周期（已修）**：`diagnosis.service.mjs` 的「缺必需产物」「缺 report.md」两个 false-success 分支只调了 `reconcileRunOutcome` + `appendCycleFromRun`，未调 `handleDispatchRunCompletion(runId)` → 派单子 run 失败后 `dispatch_decisions` 停在 `dispatched`、incident 停在 `analyzing`（实机：`DSP-20261220-c0db` / `DSP-20261220-221f` 与 `INC-20261220-9303` / `INC-20261220-8549`，子 run `400090b9` / `515ca77d` 因网关 404/500 中断）。已补调用 + 源码护栏用例（`watch-run-reconcile.test.mjs`），并对两条实机记录运行 hook 修复（决策 `failed`、incident 回 `open` 可重放）。建议：同函数还有 `reconcileRunOutcome` 等其余终态出口，可统一收敛为一个 `finalizeFailedRun(runId, error)` 帮助函数避免再次漏调。
7. **watch 策略在 enable 时不校验 harness 兼容性**：mock harness 无记忆适配器，`enable` 成功，到第一次 createRun 才 `KNOWLEDGE_UNAVAILABLE_ON_HARNESS` 失败关闭（本轮 mock watch 检查即如此）。建议 `enable` 阶段预检并给出 warning。
8. **watch 周期「拉数成功 + createRun 失败」会推进 watermark**：下一轮同窗直接 `duplicate_window` 跳过，掩盖上一轮失败（设计走查发现，未在实机触发）。
9. **line-bound 真实 run 的输入目录必须属 run 所有者**（`data_folders` 归属）：`verify-*` 等历史目录属于别的用户，换账号提交被 `LINE_INPUT_UNAVAILABLE` 拒绝（本轮首次 7 个提交全部 404 的原因）；操作者需以自身身份注册目录副本（本轮新建 `r6live_{deep,doe,tuning,optimizer}_20261221`）。建议在文档/前端提示中明示。
10. **网关抖动与防虚假成功**：网关 15 min 级流中断 → omp turn 500 → 后端按「缺必需产物」判 failed（错误信息明示 `marked failed to prevent false success`），并发出 `run_stalled`（10 min 阈值）告警事件；重提后全部成功。本轮 19:18–19:23 UTC 网关再次不稳：派单子 run `400090b9` 收到 `404 No worker available for model 'qwen4-moe'`、`515ca77d` 收到 `500 APIConnectionError`；且该 404 在事件里的 `provider_error` 为 `null`（分类器未把「no worker available」映射为 `provider_unavailable`）。行为符合设计，但建议：① 把该类 404 归入 `provider_unavailable`；② 在外部任务里把 `error_message` 结构化出 `retryable` 字段；③ 评估对派单子 run 的 provider 瞬时故障做一次自动重放。
11. **`tool_id` 全局唯一（== source_id）**：跨线重名 400；多线同源需派生命名。
12. **`pi` 引擎可用性探针不稳定**（mock 阶段 14/14 可用之一曾波动）；本轮未用 pi 提交 run。
13. **配额/并发**：并发上限 2 时 6 意图提交排队明显（experience-mining 等 ≈50 min 才开跑）；watch 告警风暴时 23 条告警 → 10 条派单被 `execution_cap` 跳过（可重放）——上限 2 的活动派单在全线多处告警时会压下多数派单，按设计可重放，但运维需知悉。建议对验收/生产容量评估时计入。

## 9. 生产落地评估（逐项结论）

| 用户清单项 | 结论 | 证据 |
|---|---|---|
| 在线接入诊断功能执行情况 | **支持** | §2：外部 API 提交→任务→SSE→结果→结果库→工作区全链实机打通（`91c36729` completed；报告 107 告警，门禁 6/6） |
| 模拟外部 API 的作业流程 | **支持** | §2.1–2.2 + mock 53/53：认证、提交、排队、任务、流、结果、分类、PATCH、负向错误码、租户隔离 |
| 执行分析任务（多种 skill） | **支持** | §3：stability-report / experience-mining / optimizer-campaign / improvement-advisory 首轮完成 + quick-screen / doe-analysis 重试后完成 → **6 / 6 completed**（verdict 分别 `B · 亚稳定 77.2`、`fallback_generic · 0 playbooks`、`exhausted · round 6`、`advisory_only · 1 action`、`alert · 120 alerts`、`A · full_factorial`） |
| 继续诊断对话 | **支持** | §4：2 / 2 轮 session 续写（84 s / 16 s，verbatim 落库，无重注入） |
| 定时监控 | **支持** | §6.1 自然 tick（watch 5-min 与 pull-analyze 30 s）+ 实机 §6.2：watch run `7af275d8` completed（501 s，118 事件，Protocol W 报告 107 告警含既往经验对照）；ledger / digest / overview / summary 一致；收尾 disable 无残留；首轮暴露的 15 min 硬编码预算超时已修并重跑验证 |
| 多种 skill 功能集成作业 | **支持** | §3（6 意图 × 各自 skill 独立产物与门禁） |
| 分发任务 | **支持** | §6.3：外部 task 队列/并发/`system/queued`；watch 台账与 digest、schedule runs 台账；**实机 watchdog 派单**：23 条 incident → 2 `dispatched` → 2 个真实 quick-screen 子 run `400090b9`、`515ca77d`（网关 404/500 中断 → failed → 决策 `failed`、incident 回 `open` 可重放）、10 `skipped`（execution_cap）、11 `suppressed` |
| 记忆经验复用 | **支持（含观察 4）** | §5.3 + §6.2：line_memory findings=10 / consensus=6；knowledge_observations 120（`91c36729` 4、`b3ff918f` 12、`7af275d8` 4）；watch run 实际 on-demand 检索 30 条审计（agent 通道 7 次）并在报告 §1 引用历史观测；主 run 与 6 意图未主动检索/提案（观察 4）；人类确认 takeaway 经 `line_memory.json` 注入下一次运行（L5） |
| 本体模型复用 | **支持** | §5.4：两次真实复用（`offline-data_diag@v1`、`verify_stab_20261217@v1`）+ store 资产 + 线命名空间克隆；另派单子 run `515ca77d` 第三次复用 `offline-data_diag@v1`（§6.2） |
| 人类修改持久记忆层 | **支持** | §5.1–5.3：人类复核（confirm/冲突/仅追加）、promote→publish（草稿/发布/撤回/授权/跨线复制）、知识层审计留痕 |

## 10. 结论

第六轮验收在**真实 omp 作业（配额刷新后）**上完成了在线接入诊断、外部 API 全流程、多 skill 集成、继续诊断对话、人类复核与持久记忆层修订、本体复用、值守与任务分发的端到端验证；零额度阶段（mock 82 项 + 隔离实机 31 项 = 113 项）全绿；实机阶段的失败项分别定位为网关 500/404（重提后 6 / 6 意图 completed，watch 重跑 completed）、脚本断言偏差（watch 台账分页，已修脚本），以及**两个真实系统缺陷**——① watch 计划运行预算硬编码 15 min（→ 可配置 `diagnosis.watch_timeout_minutes=45`，重跑 `7af275d8` 501 s completed）；② 派单子 run 在 false-success 失败分支未关闭派单生命周期（→ 两个分支补 `handleDispatchRunCompletion(runId)`，已对实机记录回填：决策 `failed`、incident 回 `open` 可重放）。两处均已修复并补单测/护栏用例（`watch-policy.test.mjs`、`watch-run-reconcile.test.mjs` + `dispatch-executor.test.mjs` 各 11 pass / 0 fail），后端两次重启后 `/api/health` ok（pid 181320，RAG 托管 pid 180228，scheduler enabled=2 armed=2）。

值守链路的真实验证覆盖：策略保存 → arm（schedule `dc335b2c`，timeout 45）→ run-now → omp 快筛 completed（`7af275d8`，501 s，118 事件，Protocol W 报告 107 告警 + 既往经验检索对照）→ session ledger / digest / overview / summary 一致 → 23 条 incident → 23 条派单决策（2 个 dispatched 真实子 run、10 skipped、11 suppressed）→ 子 run 因网关 404/500 失败后生命周期正确关闭（incident 回 `open` 可重放）→ 人工复核 takeaway 注入下一次运行 `00_input/context/line_memory.json` → disable（无残留无人值守循环）。§8 的 13 条观察不阻断试运行，第 1–4、6–7 条建议优先处理。

## 11. 安全与提交

- 本轮改动均**未提交**（工作树原有 315 项 CRLF/历史改动未动）：新增 `scripts/e2e/acceptance-round6*.mjs`、`scripts/e2e/line-api-live-acceptance.mjs` 等验收脚本；修 `app/backend/src/services/line-api/fetch.mjs` + 新增 `app/backend/test/line-api-proxy.test.mjs`；`app/backend/test/data-folder-ownership.test.mjs` ENOENT skip；`app/backend/src/services/line-api/` 目录（line-API 工具，未跟踪）；修 `app/backend/src/services/watch-policy.service.mjs`（watch 预算 15→可配置 45 min）+ `config/default.yaml`（`diagnosis.watch_timeout_minutes: 45`）+ `app/backend/test/watch-policy.test.mjs` 新增用例；修 `app/backend/src/services/diagnosis.service.mjs`（两个 false-success 失败分支补 `handleDispatchRunCompletion(runId)`，关闭派单生命周期）+ `app/backend/test/watch-run-reconcile.test.mjs` 新增护栏用例。
- 证据目录：`.runtime/acceptance/round6-20261220/`（`state.json`、`state-live.json`、`result-*.json`）；日志 `.runtime/accept-r6-*.log`；实机 run 工作区 `workspace/diagnostic-runs/20261220*_iddline_*`。
- 安全面：跨租户 404 不泄露存在性；API token 写复核/提升 403 `HUMAN_SESSION_REQUIRED`；调用审计无凭证值；dataset CSV 公式注入拒绝；`169.254.169.254` 永远拒绝（代码约束，测试在案）。