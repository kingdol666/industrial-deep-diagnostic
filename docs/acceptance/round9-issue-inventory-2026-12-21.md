# 三系统联动全功能审计 · 问题清单（Round 9 · 2026-12-21）

> 范围：IDD（`D:\codes\myskills\idd-doe-impl`，:3210/:5180/+托管 RAG :8764）· rag_knowledge（`D:\codes\ClaudeGPT\rag_project\rag-knowledge`，web :6789 / backend :8770 / kb-mcp :8000 / neo4j :7474 / mineru :51442）· AgentWorkShop（`C:\Users\87287\AppData\Local\Programs\agentworkshop\resources\backend`，:59990，home `D:\tmp\aw-r74\home`）。
> 证据目录：`D:\codes\myskills\idd-doe-impl\.runtime\acceptance\round9-3sys-20261221\evidence\`（R9 现场证据）与 `...\round8-3sys-20261221\evidence\`（R8 原始证据）。
> 分类：`BUG` = 系统自身代码缺陷；`GAP` = 设计/契约缺口（缺字段、缺开关、缺文档）；`ENV` = 环境/配置问题；`DOC` = 仅文档/向导缺失。

## 0. 问题总览（按优先级）

| ID | 归属 | 级别 | 分类 | 标题 | R9 状态 | 证据 |
|---|---|---|---|---|---|---|
| P-01 | AWS→IDD | P0 | GAP/DOC | diag-bridge 快照上传目录 `aw-snapshots` 属主为 R36 账号(900204)，普通用户 token 上传 404 | 待复核（沿用 R8 复现） | `round8 evidence\aw-configure-bridges.json`；IDD DB `data_folders id=314` |
| P-02 | AWS→IDD | P0 | GAP | diag-bridge line 模式不传 `lineId` → IDD run `line_id=null`，记忆/本体落 `offline-data-diag`；且 IDD `requireLineAction` 无 admin 旁路、bridge 身份非成员 | **R9 复现**：run `858deac2` `line_id=None` | `evidence\r9-linkage.json`、`idd_members.py` 输出、DB |
| P-03 | AWS→IDD | P0 | GAP | 快照 CSV 表头只有节点 id（`timestamp,dn-bcd47cbf,...`），无节点名/单位/量程/工艺窗，也未写 `report_context.json` | **R9 复现**：`snap-ln-f6341404-1797819260915.csv` 表头 | `evidence\r9-linkage.json` snapshot |
| P-04 | rag | P0 | ENV+BUG | rag KB Agent（`/api/kb/agent/chat`）默认 harness=`claude`，本机 `~/.claude/settings.json` 指向未监听的 `http://127.0.0.1:15721` → ECONNREFUSED；`/api/harnesses` 默认却是 `omp`；显式 harness=omp 可成功 | **R9 三例对照**：A-web-default `failed`(ECONNREFUSED)；**B-web-omp `completed`**（top 0.7523 high，命中 R8 经验文档）；C-aws-plugin-default `failed`(ECONNREFUSED) | `r9-kbagent.json`；`chat.post.ts:56,194`；`meta.get.ts:16`；`backend-auth`/`rag-bridge/index.mjs:64`；`~/.claude/settings.json`；15721 未监听 |
| P-05 | rag | P1 | BUG(架构) | rag backend :8770 单 worker 卡死 ~2 分钟（10:08:50→10:10:53）：`/api/v1/health` 30s 超时、`/api/health/stats` degraded→down、`ChromaDB client reopened after stale segment reader error`、`search_in_documents failed ... Error finding id` | **R9 新发现** | `backend\logs\backend.log` 10:08–10:12 段；`r9-suite.json` rag-api-health / rag-stats-1/2；`kb-mcp\server.py:41,143` 注释承认并发压垮单 Chroma 客户端 |
| P-06 | AWS→rag | P1 | BUG | rag-bridge `READ_TIMEOUT_MS=15s` 过短 + 回退已废弃的 `/api/search/two-stage`（diag-bridge `deposit.mjs` 自查同样） → 频繁 keyword-degraded | R9：`diag_deposit` 结果待记录；`kb_doc_search` 直连 367ms 正常 | `rag-bridge\index.mjs:23,690,956-1007`；`diag-bridge\host\deposit.mjs:192-213`；`web/server/api/search/hier.post.ts` |
| P-07 | rag | P1 | BUG | GHR 负向假阳性：N1「量子色动力学 胶子禁闭…」在 aw-industrial 得 0.5491 / medium / abstain=false | **R9 复现**（同分 0.5491） | `r9-suite.json` ghr-N1；`kb-mcp\server.py:4569-4581`（`confidence_limit=max(0.50,abs_floor)`；`_ghr_answerability` L3736 只做先验） |
| P-08 | rag | P1 | BUG | GHR `kb_scope=''` 跨库检索漏召回/错配：C1「BOPET 双拉 验收记录」全库只回 1 条且为无关的 `HMRS-对外API验收记录`；discovery 只选 3 库 | **R9 复现**（count=1, top 0.5105 错配） | `r9-suite.json` ghr-C1；`kb-mcp\server.py:3474-3620 _ghr_discover` |
| P-09 | IDD | P1 | BUG | quick-screen 报告写「全部落在规格 49–51 µm 之内…无越限风险」但同报告写 221 行 >51µm、alert.json 无 WINDOW_OUT_OF_RANGE | 沿用 R8 证据（run 16e90934） | `sentinel.py:437-517 check_projection` 只看末 25% 均值；`L519-540` 仅 indicators 分支；`16e90934 report.md:14-15` |
| P-10 | rag | P1 | BUG（已修正根因） | `/api/harnesses` 间歇 `backend_reachable:false`：`$fetch` 经 Nitro 插件 `web\server\plugins\backend-auth.ts` **已带鉴权**；真正原因是后端 `/api/v1/meditation/harnesses` 探测 14 个 CLI 冷耗时 ~16s、后端卡顿时 >20s，超出 `index.get.ts:53 timeout:20000` 且无缓存（裸调无 token 401 属正常鉴权） | **R9 修正**：unauth 401 in 95ms（预期）；带 MCP token 200 in 3.9s（热）；suite 那次 16.8s 且 backend_reachable=true；首次 false 发生在后端 2 分钟卡死窗口 | `web\server\api\harnesses\index.get.ts:47-57`；`web\server\plugins\backend-auth.ts`；`backend\app\api\routes\meditation.py:57`；`r9-suite.json` rag-harnesses |
| P-11 | AWS | P1 | BUG | `line_context` 只列节点名（`R73·MeltTemp`），不下发 `dn-*` 节点 id；`daq_identifiability`/`daq_query` 等要求 `node_id='dn-bcd47cbf'`，传名称被拒且报错引导去看 line_context | **R9 新发现**（dn-bcd47cbf 通过） | `r9-extra.json` / `r9-extra2.json` |
| P-12 | AWS/IDD | P1 | GAP | 模拟产线 `ln-f6341404` 是注塑五协议线非薄膜双拉；IDD 有「BOPET 薄膜一线/二线」但无成员绑定/无数据源；AWS 频道 schedules=[]、ontology 空 | 沿用 R8 | `aw-explore.json`；`idd_members.py` |
| P-13 | IDD | P1 | BUG/GAP | `production-line.service.mjs:76-87 requireLineAction`：非成员一律 404，admin token 也看不到/进不了他人产线（实测 admin GET 06e8ee95 → 404） | **R9 复现** | `idd_members.py`、admin /api/lines 实测（count=1，GET 06e8 404） |
| P-14 | AWS | P2 | DOC | 新频道 `chatEnabled` 默认 0；`results_enabled`/`results_allow_annotate` 默认 false（fail-closed 正确） | 沿用 R8 | `aw-fullchain-chat.json`、`aw-configure-bridges.json` |
| P-15 | rag | P2 | BUG | `/api/health/stats` 串行 4 次 3s 超时 → 任一慢即 degraded（vector coverage 0）；`documents/create` 不自动索引；`experience/global-search` 35s | **R9 复现 degraded** | `web\server\api\health\stats.get.ts`；`r9-suite.json` rag-stats-1 |
| P-16 | 环境 | P2 | ENV | 双 AWS 实例并存：:59863 v0.33.0（D:\tmp\aw-r69）与 :59990 v0.34.1（D:\tmp\aw-r74） | 沿用 R8 | 进程表 |
| P-17 | IDD | P2 | DOC | IDD 无 `/api/knowledge/stats` 路由（404） | 沿用 R8 | `idd-recheck.json` |
| P-18 | AWS | P2 | GAP | `schedule_list` 等日程工具出现在 agent 工具清单，但经 agent-tools/invoke（无会话上下文）调用必回 `REQUESTER_UNRESOLVED`（human-only 设计） | **R9 新发现** | `r9-suite.json` aw-tool-schedule_list |
| P-19 | IDD | P2 | GAP/DOC | 外部 API `GET /api/external/v1/results` 视角 total=129（user 21 token），本地/agent 视角 total=320（admin user 1）— 可见性按 token 属主收敛（待确认是否预期） | **R9 新发现** | `r9-suite.json` idd-results(129) vs aw-tool-diag_results(320) |
| P-20 | rag | P2（PARTIAL） | `/api/harnesses` 16.8s（子 Agent 复核冷探测实测 32s、热 7ms）；`/api/kb/catalog` 现状 49ms 且不走后端（R9 16.8s 仅在后端卡死窗口出现，转观察项） | **R9 复现 + 子 Agent 复核** | `r9-suite.json` rag-catalog / rag-harnesses ms；`verify\rag-verification.md` |

---

## 1. 代码级根因详述

### P-01 快照上传 404（aw-snapshots 属主）
- **现象**：R8 用普通用户 IDD API token 配置 diag-bridge 后，`diag_run` line 模式构建快照上传 `POST /api/data/upload?folder=aw-snapshots` → 404 `Data path not found`。换成 user 1(admin) 的 R36 账号 token（`api_tokens.id=174`，`aw-diag-bridge-r8-admin`）才成功。
- **代码**：
  - `app/backend/src/services/files.service.mjs:149-175` `canViewDataPath()`/`requireDataPath()`：按 `data_folders` 的 `owner_user_id` + `canView(viewer, owner)` 判权；非属主直接 `NOT_FOUND`。
  - `app/backend/src/routes/files.routes.mjs:119-165` `POST /data/upload` 调 `requireDataPath(folder, req.user, {directory:true})`。
  - `data_folders id=314 name='aw-snapshots' path='D:/codes/myskills/idd-doe-impl/data/aw-snapshots' owner_user_id=900204`（R36 账号），后续验收目录 315+。
  - AWS `diag-bridge/host/snapshot.mjs:75-77` 硬编码 `UPLOAD_FOLDER='aw-snapshots'`（`constants.mjs:17`），没有任何前置探测或建目录逻辑。
- **性质**：设计缺口（多用户隔离下没有"服务账号/共享上传收件箱"概念）+ 文档缺失（`plugin-idd-rag-contract.md` 与 `scripts/three-system-e2e` 夹具未说明需 admin/service 属主 token）。
- **修复方向**：IDD 增 `POST /api/data/folders`（幂等建目录）或 `folder.kind='inbox'` 写权限开放给 `run` 权限服务账号；diag-bridge health/configure 前置探测并给出明确错误；夹具文档化。

### P-02 lineId 断链（AWS 不发 + IDD 无成员/无旁路）
- **现象**：R9 run `858deac2`（scene `r9_aws_plugin_quick_screen`）在 IDD `diagnostic_runs.line_id = NULL`，`owner_user_id=1`；R8 `0881cfa1`/`16e90934` 同样为 NULL；只有 user 21 直接调 external API（带 lineId=06e8ee95）的 run 才有 line_id。
- **代码链**：
  1. AWS `diag-bridge/host/diagnosis.mjs:56-91` v1 分支 body 只有 `dataPath/dataPaths, analysisIntent, harness, sceneName, question, reportLanguage, wait, ontology*, preprocessingMode, maxTurns, timeoutMinutes` —— **没有 lineId**；`host/plugin.mjs:146-260` 的 `diag_run` 参数与 `startDiagnosis` 无线映射；运行配置也无 `line_id`/`line_map`。
  2. IDD `app/backend/src/routes/external.routes.mjs:246-371` `POST /v1/analyze` **已接受** `lineId`（L304 `lineId: body.lineId`）→ `diagnosis.service.mjs:413-418` `normalizeKnowledgeBinding(knowledgeActor, params.lineId, ...)` → `production-line.service.mjs:223-230` `requireLineAction(actor, lineId, 'run')` → `diagnosis.service.mjs:563/573/589` 写 `user_id / line_id`。
  3. `production-line.service.mjs:76-87 requireLineAction`：`getLine` 存在但 `getMembership.get(lineId, actor.id)` 为空即 `lineNotFound()` → 404；**无 admin/服务账号旁路**。实测：admin token（user 1）`GET /api/lines` 仅 1 条、`GET /api/lines/06e8ee95` → 404；`production_line_members` 里 06e8ee95 只有 user 21。
  4. 映射：AWS line `ln-f6341404`（注塑五协议线）在 IDD 无同线；IDD 有 BOPET 薄膜一线 `7d8ae867…` / 二线 `3fc95a5d…` / 多条 R6 验收线，但都无 AWS 对应。
- **后果**：知识绑定/产线记忆/本体落到 `offline-data-diag`，无法实现"产线分割、自动注入 context"。
- **修复方向**：IDD 预登记/映射（AWS 配置 `plugins.diag-bridge.line_map = {"ln-f6341404":"<idd line id>"}` 或反向由 IDD 建同名线并绑定）；给 bridge 服务账号（推荐新建 `svc-diag-bridge` 账号）在该线 `run` 角色；`diag-bridge` 发送 `lineId` 并在未映射时显式 warning；IDD `requireLineAction` 可考虑「admin 可通过但不自动成 owner」的策略，同时保留审计。

### P-03 快照无语义列名
- **现象**：R9 快照文件 `data\aw-snapshots\snap-ln-f6341404-1797819260915.csv` 表头：`timestamp,dn-bcd47cbf,dn-2adcbbcb,...,dn-e5728c48`（721 行 × 14 节点）。无节点名、单位、量程、工艺窗；目录下无 `report_context.json`。R8 报告因此出现 `unit undeclared`、`relationships` 空。
- **代码**：AWS `diag-bridge/host/snapshot.mjs:58-66` `cols = lineNodes.map(n => n.id)`；导出只写 CSV。
- **修复方向**：line 模式导出时随附 `report_context.json`（节点 id→名称/单位/量程/监控窗口/工艺窗、line 名、配方版本、窗口），IDD 侧 `normalizeKnowledgeBinding`/preprocessor 读取；或表头直接用 `名称[单位]` 并保留 mapping 文件。

### P-04 KB Agent ECONNREFUSED
- **现象**：R8 `kb_agent` sync 180s 超时、async 任务 `kbt_mxwcijiv_0c99498c` / `kbt_mxwdcz03_9e19414d` failed（"Claude Code returned an error result: API Error: Connection refused"）。
- **代码/配置**：
  - rag `web/server/api/kb/agent/chat.post.ts:56` `DEFAULT_HARNESS='claude'`；L194 `normalizeEngine(body?.harness || DEFAULT_HARNESS)`；`/api/kb/agent/meta` defaults `{harness:'claude', permission:'bypassPermissions'}`。
  - rag `/api/harnesses` 返回 `default: 'omp'`（来自后端；P-10 修好后）。两处默认不一致。
  - 本机 `C:\Users\87287\.claude\settings.json` 的 `env.ANTHROPIC_BASE_URL = http://127.0.0.1:15721`（`ANTHROPIC_AUTH_TOKEN=PROXY_MANAGED`），**15721 无监听** → claude CLI/SDK 直连失败 ECONNREFUSED。`/api/harnesses/claude/diagnostics`：`installed=true, credentials.store_ready=true, env ANTHROPIC_API_KEY present=false`。
  - AWS `rag-bridge/index.mjs:64` `agentHarness() = config plugins.rag-bridge.agent_harness || kv kb.agent_harness || ''`；为空则请求不带 harness → 走 rag 端默认 claude。
- **性质**：ENV（代理未起）+ BUG/GAP（默认 harness 未跟随后端/环境；AWS 插件无默认值）。
- **修复方向**：① rag web `DEFAULT_HARNESS` 改为读取 `/api/harnesses` 后端 default 或环境变量 `KB_AGENT_DEFAULT_HARNESS`（默认 omp）；② AWS 插件配置 `plugins.rag-bridge.agent_harness: "omp"`；③ 若要用 claude，则恢复本机 15721 代理服务，或从 rag 运行环境清除 `ANTHROPIC_BASE_URL`；④ `/api/kb/agent/chat` 出错文案给出可操作提示（当前只报 ECONNREFUSED）。

### P-05 rag backend 单 worker 阻塞 / Chroma 索引异常（R9 新发现）
- **时间线（2026-12-21，本地时间 CST）**：
  - 10:08:49–10:08:50 `backend.log` 连续 `Vector search setup ... kb_id=...`（跨多库扫描）→ 之后 **日志静默 2 分钟**；
  - 10:09:49 起 R9 suite：`GET :8770/api/v1/health` 30s 超时（status=0）；`/api/health/stats` 第 1 次 `status=degraded, vector.indexed_docs=0/2655`；第 2 次（约 10:10:03–10:10:14）`status=down, backend.status=unreachable, neo4j.available=false, graph 0`；
  - 10:10:53 后端恢复输出：`search_in_documents failed in kb_38d86b82...: Error executing plan: Internal error: Error finding id` → `two_stage vector stage failed` → `No vector chunks returned — using stage1 candidate fallback`；10:08:18、10:10:53、10:11:13 多次 `ChromaDB client closed (segments flushed)` + `ChromaDB client reopened after stale segment reader error`；
  - 10:11:59 kb_093d340f 同样 `Error finding id`；
  - 期间 `GET /api/kb/catalog` 与 `GET /api/harnesses` 各 **16.8s**；随后 GHR 0.3–2s 正常。
- **代码线索**：`kb-mcp/server.py:41` 注释「全部并发会压垮 backend 的单例 chroma 客户端；需要更高并发时用环境变量覆盖」；L143「实测 5 个并发索引把 backend 打入单核空转、25 分钟」。rag web `api/health/stats.get.ts` 串行 3s 超时调用 4 个后端接口（P-15）。
- **性质**：架构级 BUG（单 uvicorn worker + 单例 Chroma 客户端；无查询限流/队列；重活（多库扫描/索引）阻塞一切包括 health）。这也是 O-12「冷启动瞬态 degraded」与 O-05「首次 kb_doc_search 降级」的深层原因。
- **修复方向**：后端加并发信号量 + 把多库扫描/索引放到独立 worker 进程或任务队列；health 走不碰 Chroma 的轻量路由；`/api/health/stats` 改并行 + 超时放宽并区分「部分不可用/整体down」；长期：GHR 向量检索独立服务（kb-mcp 现有 `/internal/ghr` 已具备独立进程形态，可持有独立只读 Chroma 连接）。

### P-06 rag-bridge 15s 超时 + two-stage 死端点
- **代码**：
  - AWS `rag-bridge/index.mjs:23` `READ_TIMEOUT_MS = 15000`；
  - `kb_doc_search` L956-958 先 `POST ${web}/api/search/hier`（15s）；失败/0 命中后 L979 回退 `POST /api/search/two-stage`（**新 RAG web(2.3+/GHR v2) 已移除该代理**，见 L953-954 注释），再 L1007 降级 `GET /api/kb/search`（keyword-degraded）；`kb_agent` L690 同样有 two-stage 死分支；
  - `diag-bridge/host/deposit.mjs:192-213` deposit 后的检索自查循环直接 `POST ${web}/api/search/two-stage`（15s，3 次×5s 重试）→ 必失败 → 每次 deposit 必报 `mode=keyword-degraded`（R8 两次 deposit 均如此）。
- **修复方向**：统一走 `/api/search/hier`（超时 45–60s，可配置 `plugins.rag-bridge.read_timeout_ms`），删除 two-stage 分支；deposit 自查同；`/api/search/hier` 0 命中且 low confidence 时直接返回「无匹配」，不再降级到 keyword 污染结果。

### P-07 GHR 负向假阳性
- **复现**：R9 `ghr-N1` 查询「量子色动力学 胶子禁闭 渐近自由 夸克」kb=aw-industrial → `200 380ms count=5 top=0.5491（IDD深度诊断报告-iddmbx6烘干PV恒真报警根因）abstain=false`（与 R8 完全同分）。N2「食堂菜单 班车时刻表」/ N3「chocolate cake」均 abstain=true 正常。
- **代码**：`kb-mcp/server.py` `_ghr_search_impl` L3782 起（默认 `score_threshold 0.35 / result_relative_cutoff 0.60 / result_min_score 0.48 / confidence_threshold 0.50 / scope_discovery 'meta'`）；L4569-4581 `confidence_limit = max(conf_threshold, abs_floor)`；`low_confidence = chosen and (top_selected < confidence_limit or (z_top is not None and z_top < adaptive_z_min))`；`abstain_recommended = (not chosen) or low_confidence`；level `<0.65 → medium`。`_ghr_answerability`（L3736）只作融合先验权重，未作弃权门。Web 代理 `web/server/api/search/hier.post.ts` 转发 `http://127.0.0.1:8000/internal/ghr`（timeout 180s），不传 threshold → 用默认值。
- **修复方向**：增加 answerability/关键词覆盖/领域词表 gate（或把 confidence 阈值按实测校准到 ≥0.55–0.6），建立负向回归集（N1–N3、无答案类）进 CI。

### P-08 GHR 跨库（kb_scope=''）漏召回/错配
- **复现**：R9 `ghr-C1`「BOPET 双拉 验收记录」kb='' → `count=1 top=0.5105 仅 HMRS-对外API验收记录-20261118.md（无关）`；`ghr-C2` 同查询 kb=aw-docs → 6 条正确命中（含 `offline-data_quick-screen_16e90934.md`、`BOPET-验收记录-bopetpbide.md`）。R8 C3「模口间隙 dieGap 膜厚 调整」全库只选 3 库。
- **代码**：`kb-mcp/server.py:3474-3620 _ghr_discover`（kb_scope='' 时选库逻辑）。
- **修复方向**：修 discovery 候选/评分与 top-N 上限；或对跨库查询显式返回「未指定知识库，命中来自 X 库」并允许 top_k 跨库合并；建议调用方（diag-bridge 报告回查 / rag-bridge）始终显式 kb。

### P-09 IDD quick-screen 报告与数据矛盾
- **证据**：`workspace\diagnostic-runs\202612202118393_r8_aws_plugin_bopet_quick_screen\report.md:14` 写「全部落在声明规格 49–51 µm 之内…无越限风险」，L15 却写 221 行 >51µm；同 run `alert.json` 121 alerts（high 69 / warn 52），`checks_summary.window_projection.n_triggered=0`，`projection_summary=[{factor:thickness_um,current:50.036,window:[49,51],hours_to_edge:689,level:info}]`。
- **代码**：`.claude/skills/industrial-sentinel/scripts/sentinel.py:437-517 check_projection` —— 对 ontology-declared `operating_windows` 只比较最后 25% 稳态均值 `proj["current"]` 是否越窗；**没有逐行越窗统计**；只有 `indicators(lsl/usl)` 分支（L519-540）才发逐行 critical `WINDOW_OUT_OF_RANGE`。报告由 OMP agent（industrial-sentinel skill）撰写，无事实一致性 gate。
- **修复方向**：declared operating_windows 同样做逐行越限计数/比例并写 `alert.json` + `checks_summary`（如 `window_violations: {factor, rows, pct, max_exceed}`）；summary/报告模板增加「声明窗口越限行数」；加一个确定性 post-check 脚本校验 report.md 关键结论与 alert.json 一致（"无越限" ⇒ violations==0）。

### P-10 `/api/harnesses` 间歇 `backend_reachable:false`（根因：20s 超时边际 + 后端探测慢/卡顿 + 无缓存）
- **R9 实测**：
  1. 裸调 `GET :8770/api/v1/meditation/harnesses`（无 Authorization）→ 401 in 95ms：后端 `AuthMiddleware` 校验所有 `/api/*`（`backend/app/api/deps/auth.py` 注释），非缺陷。
  2. 带 `Authorization: Bearer sk-HLF…`（= `MCP_AUTH_TOKEN`，即 web 用户在用的 token）→ **200 in 3.9s**（热）。
  3. `GET :6789/api/harnesses`（带用户 token）：首次（后端 2 分钟卡死窗口内，~10:08）→ `backend_reachable:false`；R9 suite 内（~10:11，后端恢复中）→ `backend_reachable:true` 但耗时 **16.8s**。
- **代码**：`web/server/api/harnesses/index.get.ts:47-57` 用全局 `$fetch(..., {timeout: 20000})`；`web/server/plugins/backend-auth.ts:20` 包装 `globalThis.$fetch` 注入后端鉴权。`backend/app/api/routes/meditation.py:57 harness_list` 每次请求实时探测 14 个 harness CLI（冷 ~16s），无缓存。→ 后端稍慢（>20s，例如并发探测或卡顿）就超时 → `backendPayload=null` → `backend_reachable:false` + 本地 PATH 扫描降级。
- **修复方向**：web `timeout` 提到 45s + 模块级 TTL 缓存(120s)+single-flight；后端 `harness_list` 加 60s 缓存；`backend_error` 随响应返回。

### P-11 AWS line_context 与 daq 工具 node_id 契约不一致
- **复现**：`line_context` → 「我绑定的节点:数采 [R73·MeltTemp, R73·MeltPress, ...]」（无 id）；`my_industrial_nodes` → `R73·MeltTemp [id=dn-bcd47cbf]`；`daq_identifiability {node_id:'R73·MeltTemp'}` → 被拒「不在你的授权范围内(节点不存在或已删除)。请核对节点 id(先用 my_industrial_nodes / line_context 查看在线对象)」；改传 `dn-bcd47cbf` → 正常输出可辨识性预检。
- **修复方向**：`line_context` 每个节点后附 `[dn-xxxxxxxx]`；或 daq 系列工具先按名称/别名解析到 node id；错误文案改为「node_id 须为 dn-* 形式，可先用 my_industrial_nodes 查看」。

### P-12 薄膜双拉场景缺口
- AWS 当前模拟线 `ln-f6341404` 为注塑五协议线；IDD 里「BOPET 薄膜一线」`7d8ae867-d222-4326-becf-46539b5f5b97`、「BOPET 薄膜二线」`3fc95a5d-1df4-4e94-8733-8e1a102b302e` 存在但无数据、无 bridge 映射；AWS 频道 schedules=[]、ontology 为空。
- **修复方向**：为验收/演示建一条「薄膜双拉小试线」或把 BOPET 一线与 AWS 线/IDD 线映射起来，配好 ontology 与 schedule（watch quick-screen）。

### P-13 requireLineAction 无 admin 旁路
- 见 P-02 第 3 点。admin user 1 的 token：`GET /api/lines` 仅返回 1 条（其自有），`GET /api/lines/06e8ee95...` → 404。这使"平台管理员"无法代为操作他人产线（也影响外部 API 服务账号接入）。
- 修复方向：引入「服务账号 + 显式成员授权」为主，admin 旁路需配审计日志或显式 `X-Act-As` 机制；至少文档化「外部 API token 的产线访问 = 该 token 属主的成员关系」。

### P-18 schedule 工具在无会话上下文被拒
- `schedule_list` 经 `/api/workshop/agent-tools/invoke`（非 agent 会话）→ `status=error 定时任务工具只能由人类在会话中发起:服务端无法从本轮上下文解析发起人,已拒绝执行(REQUESTER_UNRESOLVED)`。
- 性质：human-only 的安全设计（防止 agent 自建定时任务），但工具仍出现在可注入清单中，且文档未说明"经 agent-tools/invoke 不可用"。修复：工具描述标注限制 / 仅在带会话上下文暴露。

### P-19 IDD 结果可见性差异
- `GET /api/external/v1/results`（token=user 21）total=129；AWS agent `diag_results`（bridge=user 1 admin）total=320；本地 DB `analysis_results` 约 322 行。结果按 token 属主可见（隔离设计），需在文档明确 external token 的可见范围；同时检查 129 与 user 21 相关 run 数的对应关系是否合理。

### P-15 `/api/health/stats` 串行超时 → degraded
- `web/server/api/health/stats.get.ts`：串行 3s 超时调 backend health / graph stats / graph health / search/stats，任一超时 → `vector.indexed_docs=0 → coverage_pct 0 → status degraded`（R9 `rag-stats-1` 复现）。R9 `rag-stats-2` 在后端完全卡死时 → `down`（neo4j available=false、graph 0，也是因为对后端的查询超时/失败时返回默认值——需在 stats 实现里区分「后端不可达」而非把 neo4j 也标不可用）。修复：并行 + 分别超时（如 5s）+ 单点失败只降级该 facet；增加 `/api/health/live`。

---

## 3. 子 Agent 独立复核结论（2026-12-21，只读复核，报告见 `verify\{rag,aws,idd}-verification.md`）

| 归属 | 条目 | 复核判定 | 复核要点 |
|---|---|---|---|
| rag | P-04 | **CONFIRMED** | 默认 harness=claude；15721 无监听 → ECONNREFUSED；A/C 失败、B(omp) 成功 |
| rag | P-05 | **CONFIRMED** | 单 worker 日志 10:08:50→10:10:53 静默 122s；Chroma 反复 close/reopen；`Error finding id`；kb-mcp 注释自认单例 Chroma 被压垮 |
| rag | P-06 | **CONFIRMED** | `READ_TIMEOUT_MS=15000`；web 无 `/api/search/two-stage` 路由（200 返回 Nuxt HTML 非 JSON）；deposit 自查必走 two-stage → keyword-degraded |
| rag | P-07 | **CONFIRMED** | 实时复现 N1：top=0.5491 / medium / abstain=false，top 文档为无关的 IDD 诊断报告 |
| rag | P-08 | **CONFIRMED** | 实时复现 C1 kb=''：count=1、top=0.5105 无关文档、discovery 只选 3 库；C2 指定 kb 正常 |
| rag | P-10 | **PARTIAL（根因修正）** | 症状真；**不是缺鉴权**（Nitro 插件 backend-auth 已注入 Bearer），根因是 `$fetch timeout=20000ms < 后端冷探测 32s`（热 7ms） |
| rag | P-15 | **CONFIRMED** | stats 串行 3s/2s/3s 超时；实时 3075ms `degraded`、`vector.indexed_docs=0/2655` |
| rag | P-20 | **PARTIAL** | harnesses 慢确认（冷 32s→20s 超时；热 7ms）；`/api/kb/catalog` 现状 49ms 且不走后端（R9 16.8s 不可复现，转观察项） |
| AWS | P-01 | **CONFIRMED** | 上传目录硬编码 `aw-snapshots`（constants.mjs:17），无前置探测/建目录；普通用户（非属主）上传实测 404 |
| AWS | P-02 | **CONFIRMED** | v1 提交体与 diag_run 参数均无 lineId、无 line_map；R9 run 858deac2 在 IDD 落 `line_id=NULL` |
| AWS | P-03 | **CONFIRMED** | 快照表头只有 `timestamp,dn-*`（snapshot.mjs:59），只上传 CSV、不写 report_context.json |
| AWS | P-06 | **CONFIRMED** | deposit.mjs:192-213 自查只调废弃 `/api/search/two-stage`；R8 两次 deposit 均 keyword-degraded |
| AWS | P-11 | **CONFIRMED** | line_context 只列节点名（ops-tools.ts:449）；daq_identifiability 只认 dn-*；实测名称被拒、dn-bcd47cbf 通过 |
| AWS | P-14 | **CONFIRMED** | chatEnabled 默认 0（channel.repo.ts:103）；results_enabled/results_allow_annotate 默认 false（plugin.mjs:77-78） |
| AWS | P-16 | **CONFIRMED** | :59863 v0.33.0 与 :59990 v0.34.1 同时监听 |
| AWS | P-18 | **CONFIRMED** | schedule_list 经 agent-tools/invoke 实测 REQUESTER_UNRESOLVED（schedules.ts:77 故意抛 403） |
| IDD | P-01 | **CONFIRMED** | aw-snapshots 属主 900204；requireDataPath 按属主 + canView；普通用户上传实测 404 NOT_FOUND |
| IDD | P-02/P-13 | **CONFIRMED** | /v1/analyze 已收 lineId 并写 line_id；requireLineAction 非成员即 404、无 admin 旁路；admin 实测 GET 他人产线 404 |
| IDD | P-09 | **CONFIRMED** | operating_windows 分支只做稳态投影不做逐行越限；221 行 >51µm、0 条 WINDOW_OUT_OF_RANGE、report.md L14 自相矛盾 |
| IDD | P-17 | **CONFIRMED** | 无 `/knowledge/stats` 路由；实测 404（2ms） |
| IDD | P-19 | **CONFIRMED（设计澄清）** | 可见性 = 自己 + 历史 NULL 属主：user21 = 31 own + 98 NULL = 129；admin = 320（DB 322 行含 2 条无 run 孤儿） |

**复核统计**：21 项判定：CONFIRMED 19 项、PARTIAL 2 项（P-10 根因修正、P-20 降级观察）；无 REFUTED。

## 4. R9 补充发现（新增，非原清单）

| ID | 归属 | 级别 | 描述 | 证据 |
|---|---|---|---|---|
| P-21 | AWS/IDD | P2 | 同产线并发守卫：`diag_run` 在 `ln-f6341404` 已有 running 诊断时返回「该产线已有运行中的诊断(run_id=858deac2)」而非报错（设计合理，成功阻止重复 run；`diag_stop` 测试需等空窗） | `r9-linkage.json` diag_run_stop_probe |
| P-22 | IDD | P2 | R9 run `858deac2` 运行时长显著拉长：提交 02:14:21Z 同一秒 OMP 即 spawn（后端日志 `Spawning omp-diagnosis:858deac2`，**并非排队**），首个脚本事件 `run_initialized` 在 02:18:08Z（+3m47s，模型首包+读 skill）；`prepare_done` 02:24:04Z、`analysis_done` 02:28:19Z（sentinel 产物已出，S1-S5 自检 PASS），至 02:38:44Z（+24m23s）仍 `running` 且 omp 进程存活、session 日志每 1–2 分钟一条（`workspace\.omp-sessions\858deac2\…jsonl` 132 条，最后写入 02:39:11Z，处于报告撰写阶段）；`run_manifest.status` 仍 `initialized`。R8 同线 7.3 分钟。根因方向：qwen-flash 经 ustc 网关的单轮 LLM 往返 1–2 分钟 × 多轮工具调用累积 + quick-screen 路径 manifest 不回写状态 | `r9-linkage.log`、`r9-linkage-finish.json`（30 次轮询全程 running，未进入 deposit/chat/stop 探针）、run 目录时间戳、omp session jsonl |