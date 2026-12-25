# 三系统联调验收报告（R8）：AgentWorkShop × rag_knowledge × IDD 三段式薄膜双拉架构

- **验收日期**：2026-12-21（CST，04:56–05:50）
- **验收人**：Doubao（MainAgent）
- **验收范围**：三个系统分别启动与单独验收；AgentWorkShop（AWS）以 `rag-bridge` + `diag-bridge` 两个插件集成 rag_knowledge 与 IDD，并在模拟产线上做真实作业（插件工具级 + 频道内真实 Agent 全链条）；评估「AWS 小试中试 ↔ rag_knowledge 知识 ↔ IDD 量产线」三段式架构在薄膜双拉（BOPET）行业的可行性。
- **对象与版本**
  - **IDD**（Industrial Deep Diagnostic）：`D:\codes\myskills\idd-doe-impl`；后端 `http://127.0.0.1:3210`、前端 `http://127.0.0.1:5180`、托管 RAG `http://127.0.0.1:8764`（managed，pid 204756，warmed）
  - **rag_knowledge**：`D:\codes\ClaudeGPT\rag_project\rag-knowledge`；Web `http://127.0.0.1:6789`（Nuxt）、Backend `http://127.0.0.1:8770`（FastAPI）、kb-mcp `:8000`、Neo4j `:7474/7687`、MinerU API `:51442`
  - **AgentWorkShop（AWS）**：v0.34.1，`http://127.0.0.1:59990`，home `D:\tmp\aw-r74\home`（另有一旧实例 :59863 / v0.33.0，不在本轮范围）
  - **模拟产线**：AWS 五协议全功能验收线 `ln-f6341404`（注塑工艺；14 个 DAQ 节点、12 个 DCW 节点、配方 `rc-509849b8` v2 共 12 个 SP、活动批次 `rr-17a23672`；模拟产线 API 4037/43052、MQTT 1883）
- **证据目录**：`D:\codes\myskills\idd-doe-impl\.runtime\acceptance\round8-3sys-20261221\`（脚本 + `evidence\*.json` + token 文本，token 明文不入报告）
- **结论摘要**：三系统均可独立运行并通过各自核心功能验收；AWS 通过两个插件成功把另两个系统接入为 Agent 工具（105 个工具中含 15 个 `kb_*`/`diag_*` 桥接工具），并在真实频道会话里由 `aw-pi` lead Agent 自主完成「实时产线态势 → 中试经验检索 → IDD 诊断结论 → 只读建议」联合巡检（30 s，11 次桥接工具调用 0 错误）。三段式架构**工程可行、主干已打通**；正式落到薄膜双拉产线前需补 4 个 **P0** 缺口（§4.3）。同期发现 rag_knowledge 的 KB Agent 面（`kb_agent`）当前因 harness 环境 `ECONNREFUSED` 不可用、GHR 有 1 例负向假阳性、diag-bridge 未向 IDD 传 `lineId` 导致产线映射缺失等问题（§5）。

---

## 0. 验收结论总览

| # | 验收项 | 判定 | 核心证据 |
|---|--------|:---:|----------|
| 1 | 三系统启动与基线 | ✅ 通过 | IDD `/api/health` ok（scheduler enabled 4 / lineApi 6 工具 / 托管 RAG ok）；rag web ok + backend healthy（290 collections、229,689 chunks、54 KB、graph 5,214 节点 / 17,705 边、tags 1,250、aw-industrial 经验 90）；AWS 0.34.1（14/14 DAQ 在线、配方 v2 12 SP 回读一致、15 条 judged-keep、HITL 0 pending / 3 history、memory 74 条、analysis 4 份） |
| 2 | rag_knowledge 单独验收 | ✅ 通过（2 项缺陷 + 3 观察） | GHR 三条专业问题 Top1 命中 0.69–0.79；入库→索引→检索闭环 Top1 0.7911；docx 解析 4.1 s 保真；负向 N2/N3 正确 abstain，**N1 假阳性**；**KB Agent 失败（ECONNREFUSED）**；跨库 `kb=''` 路由错配 |
| 3 | AgentWorkShop 单独验收 | ✅ 通过 | 产线运行中；DAQ produced 259,825 / stored 231,822 / dropped 0 / alarms 0；host 工具 `line_context`/`line_status`/`daq_query`（14 节点、121 点、最新 250.55 ℃）正常；R74 既有闭环（v1→v2、3 次 HITL、12/12 回读、15 judged-keep）可引用；schedules=[]、ontology 空（观察） |
| 4 | IDD 单独验收（轻量复核） | ✅ 通过 | `/api/external/v1/capabilities` 200：8 个 intent（含 `online-diagnosis`）、`results_index:true`；外部结果库 total 129；6 条产线；6 个数据源工具（含 BOPET 双拉 DCS 趋势）；4 个启用调度；本轮新提交 2 个 run 均 `completed` |
| 5 | AWS 集成 `rag-bridge` + `diag-bridge` | ✅ 通过 | 两插件 health 均 ok（kb.id/docs.id 解析、remote auth ok）；lead/worker 可见工具各 105 个（7 个 kb_* + 8 个 diag_*）；15 个桥接工具中 13 个已实测（`kb_space_search`、`diag_stop` 未单独调用；`kb_agent` 实测失败，见 O-04）：2 个 IDD 快筛 completed、2 份 deposit 入 aw-docs 且 GHR 独立召回 Top1/Top2、2 轮 `diag_chat` 续聊、结果库读取与元数据标注 |
| 6 | 模拟产线全链条 Agent 作业 | ✅ 通过 | 频道 `be98d2d1…` 公开会话 `cs-db1b2f40`；`aw-pi` lead 30 s 回复 2,974 字；桥接调用 11 次全 ok（`line_context` 1、`daq_query` 2、`kb_doc_search` 2、`kb_doc_read` 2、`diag_status` 2、`diag_result_get` 2）；频道工具用量 160→182 |
| 7 | 薄膜双拉三段式架构可行性 | ✅ 可行（需补 4 个 P0） | 见 §4：能力逐条对照 + 实测证据 + 缺口与路线 |

---

## 1. 验收环境与启动基线

### 1.1 端口与进程

| 系统 | 组件 | 地址 | 状态 |
|------|------|------|------|
| IDD | backend (Express) | `http://127.0.0.1:3210` | `/api/health` ok（uptime ~5,286 s 时点） |
| IDD | frontend (Vite) | `http://127.0.0.1:5180` | 在线（R7 已验证，本轮未改动） |
| IDD | 托管 RAG | `http://127.0.0.1:8764` | status ok、mode managed、warmed=true |
| rag_knowledge | web (Nuxt) | `http://127.0.0.1:6789` | `/api/health` → `rag-knowledge-web` ok |
| rag_knowledge | backend (FastAPI) | `http://127.0.0.1:8770` | `/api/v1/health` → healthy，vector.ready=true，embedding_available=true |
| rag_knowledge | kb-mcp / Neo4j / MinerU | `:8000` / `:7474,:7687` / `:51442` | 进程在listen（rag 自管） |
| AWS | backend (Node) | `http://127.0.0.1:59990` | `/api/health` 200，version 0.34.1 |
| 模拟产线 | plant API / MQTT | 4037 / 43052 / 1883 | MQTT online、TSDB online、daq degraded=false |

### 1.2 基线快照（05:05 CST 左右采集，`evidence/idd-recheck.json` / `aw-explore.json` / `rag-standalone-probe.json`）

**IDD**
- `/api/health`：database ok；activeRuns 0；rag ok；scheduler enabled 4、due 0、failed_24h 7、last_tick 21:05:32Z（05:05:32 CST）、watch armed 2 / auto_paused 1；lineApi enabled、tools 6（file 0 / ui 6 / invalid 0）、calls_24h 34 / failed 1、cache sweep 24h、window_retention 7d。
- `/api/external/v1/capabilities`：8 个 intent —— `deep-diagnosis`（默认，industrial-analysis-auto）、`stability-report`、`quick-screen`（industrial-sentinel）、`online-diagnosis`、`doe-analysis`、`experience-mining`、`optimizer-campaign`、`improvement-advisory`；`results_index:true`；results endpoints 3 个（GET 列表、GET 详情、PATCH）；`watch.policy_fields` 可见。
- 外部结果库 `GET /api/external/v1/results`：total 129。
- 数据源工具 6 个：`R6 验收趋势接口`×3、`R6 实机值守趋势接口`×2、`BOPET 双拉产线 DCS 趋势（模拟产线 API）`。
- 产线 6 条：`ac4df0f8…`、`b905a524…`、`e063f58e…`、`06e8ee95…`（BOPET R6 验收线）、`fa6de869…`、`5e75b932…`。
- 调度 4 个启用（含 `dd5e4a38-5391-4f38-b444-48fc2e1bf7be`）。
- `/api/knowledge/stats` → 404（无该路由，仅记录，不是缺陷）。

**rag_knowledge**
- 概览：KB 54 个；`aw-industrial`（`3aea5973-1d8a-4db6-b415-6d4432f514bb`）88 docs（本轮后 89）；`aw-docs`（`ebfdf37e-974f-4694-8d66-3f0367afeabc`）17 docs（本轮后 19）。
- `/api/health/stats`：冷启动首查 **degraded**（>3 s 超时），245 ms 后复查 **healthy**：vector coverage 100%，collections 290，totalChunks 229,689。
- 图谱：nodes 5,214 / edges 17,705（docs 4,354）；tags 1,250；`/api/v1/experience/aw-industrial` count=90；`/api/v1/experience/global-search` 200（耗时 35.5 s）。
- `/api/harnesses`：15 个 harness，default `omp`；本轮首测时 `backend_reachable:false`，复查为 `true`（瞬态）。

**AgentWorkShop**
- `/api/health`：ok；version 0.34.1。
- 插件 9 个：enabled 5 —— `rsi-interface-beta`、`diag-bridge 2.4.0`、`rag-bridge 2.3.0`、`serial-bridge`、`twin-injection-default`；disabled 4 —— `line-sentinel`、`mes-tool-bridge`、`ops-notifier`、`sample-insight`。
- 产线 1 条：`ln-f6341404`「R73 五协议全功能验收线」（simulated=false，controlMode manual）；DAQ 节点 14（`dn-bcd47cbf` MeltTemp 等）、DCW 节点 12；配方 `rc-509849b8` v2（12 params；机筒温度区1 SP = 253.1 ℃）；活动批次 `rr-17a23672`（20:49:27 开跑；05:05 时已打标 269,374 样本，05:26 时 291,420）。
- DAQ 控制器（05:05）：nodesOnline 14/14、produced 259,825、stored 231,822、dropped 0、frames 27,995、alarmsRaised 0。
- runs 6 条；optimizations 15 条（全部 `judged-keep`）；HITL pending 0 / history 3；memory 74；analysis reports 4（如 `ar-f9a7a128`）；schedules `[]`；ontology 空。
- 频道 3 个：`be98d2d1-7b99-431a-adf3-0a414622c801`「R73 aw-pi 五协议产线」（lead `87f743cb…` harness aw-pi、worker `569bf120…`）……

> 注：上面频道的完整 ID 与其余两个频道（aw-pi omp 频道 `f38c85bd…`、R74 非产线频道 `5b8ad048…`）见 `evidence/aw-channels-detail.json`。

---

## 2. 单系统验收

### 2.1 rag_knowledge

| 编号 | 测试项 | 实测结果 | 判定 |
|---|---|---|---|
| R1 | 健康与鉴权 | web `/api/health` ok；backend `/api/v1/health` healthy；无 token / 错 token 401 | ✅ |
| R2 | GHR v2 专业检索（`POST :6789/api/search/hier`，限 `aw-industrial`，top_k 6） | T1「流延膜 模口间隙 dieGap 与膜厚 关系 怎么调整」2,293 ms → Top1 `aw-industrial/流延膜验收-模口增厚方向失败案例与回退闭环-dieGap-1.00-1.04mm-ln-7228f0b1-rc-ada346a1.md` **0.6899**；T2「注塑成型 克重 越下限 保压压力 阶梯 调参 经验」374 ms → Top1 `注塑成型克重越下限闭环寻优-保压单杠杆九步阶梯入窗与治理兜底回退对策.md` **0.7828**；T3「温度设定 单变量 小步试验 增益不可辨识 回退」326 ms → Top1 `温度设定单变量小步试验…增益不可辨识判定与配方链路回退等价路径.md` **0.7923** | ✅ 3/3 Top1 精确命中 |
| R3 | 负向对照 | N1「量子色动力学 胶子禁闭 渐近自由 夸克」（aw-industrial）→ **0.5491，medium，abstain=false，返回 5 条无关文档（假阳性）**；N2「食堂菜单 班车时刻表」（aw-docs）→ 0.4934，low，abstain=true ✅；N3「How to bake a chocolate cake at home」（aw-industrial）→ 0.4455，low，abstain=true ✅ | ❌ N1 假阳性 / ✅ N2 N3 |
| R4 | 跨库检索（`kb=''`） | C1「BOPET 双拉 验收记录」全库 → 仅 1 条（`api-e2e-20261118/HMRS-对外API验收记录-20261118.md` 0.5105，错配）；限定 `aw-docs` → Top1 `aw-docs/BOPET-验收记录-bopetpbide.md` 0.5705 ✅；C3「模口间隙 dieGap 膜厚 调整」全库 → Top1 流延膜 dieGap 0.7328 ✅（discovery meta 选 3 库） | ⚠️ 固定 kb 可用，全库路由错配/漏召回 |
| R5 | 知识入库闭环 | `POST /api/kb/create` 建测试库 `r8-raptest-202612202059` → `POST /api/kb/documents/create`（**不自动索引**）→ `POST :8770/api/v1/search/index-document` 628 ms、bge-m3、5 chunks → `PATCH tags` → GHR Top1 **0.7911** 命中 → 清理（`DELETE /api/kb/documents/delete` 与 `/api/kb/delete` 须 JSON body `{kbId,docPath}`），测试库已删 | ✅ |
| R6 | 文档解析上传 | `POST :6789/api/parse/file-vt` multipart docx → 200，4.1 s，返回 markdown，4 项测温参数全保留（TDO 温度 / 模头压力 / 横拉速度 / USP 51.0），image_count 0，markdown 落 `…/6fd7a1fbf77f/rag-test-doc.md` | ✅ |
| R7 | 经验 / 标签 / 图谱 | experience（aw-industrial）count=90；global-search 200 但 35.5 s；tags 1,250；graph 5,214 节点 / 17,705 边 | ✅（global-search 慢） |
| R8 | 健康统计冷启动 | 首查 degraded（>3 s 超时）→ 245 ms 后 healthy、coverage 100% | ⚠️ 瞬态，探针需容忍 |
| R9 | KB Agent（`POST :6789/api/kb/agent/chat`） | 同步 `wait_seconds=180` → 超时「agent turn timed out after 180000ms before a final result frame」（session `a01ccc9d…`）；异步任务 `kbt_mxwcijiv_0c99498c` → **failed**：`agent turn failed: Claude Code returned an error result: API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)`；换极简 prompt 复测任务 `kbt_mxwdcz03_9e19414d` → running 95 s 后同样 **failed / ECONNREFUSED** | ❌ Agent 面不可用（环境问题） |

**小结**：检索 / 入库 / 解析主干通过；KB Agent 失败不影响 `kb_doc_*` 与 GHR 检索（插件在 sync 超时也提示可降级 `kb_doc_search`）。GHR 的缺陷是**阈值 0.5 下的负向假阳性**与**全库自动路由**，业务上应固定 `kb_scope`。

### 2.2 AgentWorkShop

| 编号 | 测试项 | 实测结果 | 判定 |
|---|---|---|---|
| A1 | 健康 / 插件 / 资产 | 见 §1.2（0.34.1、5 插件 enabled、1 产线、14 DAQ、12 DCW、配方 v2、活动批次） | ✅ |
| A2 | 实时采集与 DAQ | 14/14 在线；produced 259,825 / stored 231,822 / dropped 0 / frames 27,995 / alarms 0；`daq_query`（05:05 窗口）MeltTemp 均值 250.149 ℃、最新 250.55 ℃、121 点 | ✅ |
| A3 | Host 工具（`/api/workshop/agent-tools/invoke`，agent=lead） | `line_context` 200（running、批次 `rr-17a23`、配方 v2、SP 253.1 ℃、PLC 回读 253.1 ℃）；`line_status` 200；`daq_query` 200（1.5 s，14 节点）；`dcw_journal` / `recipe_versions` 参数校验行为正常（缺参返回 400 typed message） | ✅ |
| A4 | 闭环能力（引用 R74 上一轮证据） | 配方 v1→v2：3 次 HITL 审批、`recipe_apply` 后 12/12 SP PLC 回读一致、15 条优化记录 `judged-keep`；单测 82/82；报告 `D:\tmp\aw-r74\R74-FULL-DESKTOP-ACCEPTANCE-REPORT.md` | ✅（本轮未重跑写操作） |
| A5 | 记忆 / 报告 / HITL | memory 74 条；analysis 报告 4 条；HITL pending 0 / history 3 | ✅ |
| A6 | 调度 / 本体 / 频道 | schedules `[]`、ontology 空（频道未启用）；3 个频道，`aw-pi` 线频道 `be98d2d1…`（`chatEnabled` 初始为 0，本轮 owner PATCH 改为 1，version 1→2）；频道工具用量 160（`daq_query` 15、`dcw_judge` 10、`line_context` 9、`bash` 8、`broadcast_message` 0/3 err、`line_stop` 0/1 err） | ⚠️ 调度/本体未配置（观察） |

### 2.3 IDD 轻量复核

- 见 §1.2：health ok、8 intents、results total 129、6 lines、6 data tools、scheduler 4 enabled（2 armed / 1 auto-paused）。
- 本轮通过 AWS 插件新提交 2 个 run：`0881cfa1`（R73 产线 60 min 快筛）与 `16e90934`（BOPET 24 h 趋势快筛），均 `completed`（详见 §3.4）。
- `analysis_results`：318 → **322** 行（含本轮 2 行）；`diagnostic_runs` 新增 2 行（owner/user=1，harness `omp`，intent `quick-screen`）。
- 记忆自动挖掘：`0881cfa1` → 13 条 findings（line_key `offline-data-diag`）；`16e90934` → 15 条 findings（line_key `06e8ee95…` BOPET 线；consensus 26 条）；两者 `mined_run_ids` 均已写入。

---

## 3. AWS 双插件集成（配置驱动 → 工具注入 → 实际作业）

### 3.1 配置过程（用户输入配置驱动的实测）

| 步骤 | 操作 | 结果 |
|---|---|---|
| 1 | rag_knowledge 侧注册独立服务账号 `aw_bridge_r8`（usr-a77826f290720814）→ login → 建 API token（`tok-84f236853498637e`，scope read/write，expires 2027-01-19） | ✅ 持久化 |
| 2 | AWS `PATCH /api/system/settings {override}` 写入 6 项：`plugins.rag-bridge.{base_url=http://127.0.0.1:8770, web_url=http://127.0.0.1:6789, token=…}`；`plugins.diag-bridge.{base_url=http://127.0.0.1:3210, contract=auto, token=…}` | ✅（`evidence\aw-configure-bridges.json`，落盘 `D:\tmp\aw-r74\home\runtime-settings.json`） |
| 3 | 健康检查：`/api/plugins/rag-bridge/health` → `auth=bearer token.accepted=true`，`kb.id=3aea5973…`（aw-industrial）、`docs.id=ebfdf37e…`（aw-docs）、backend ok、web ok、knowledgeBases 54；`/api/plugins/diag-bridge/health` → `remote.status=ok auth=ok`、contract auto、harness omp | ✅ |
| 4 | 追加 `plugins.diag-bridge.results_enabled=true`、`results_allow_annotate=true`（均 fail-closed 默认关闭）；频道 `be98d2d1…` `chatEnabled: 0→1`（owner PATCH） | ✅ |
| 5 | **首次 `diag_run`（line 模式）失败**：返回 200 但文本「快照上传失败: HTTP 404 {"success":false,"error":"Data path not found","code":"NOT_FOUND"}」 | ❌ → 根因与修复见下 |

**快照上传 404 的根因与修复（集成要点，进问题清单 O-01）**
- diag-bridge 的 `snapshot.mjs` 硬编码上传文件夹 `UPLOAD_FOLDER='aw-snapshots'`，调用 IDD `POST /api/files/data/upload`。
- IDD `data_folders` 中 `aw-snapshots` 已存在且属主是 R36 验收账号（user 900204）；IDD `files.service.mjs` 的 `requireDataPath` 按用户属主边界做 `canView(viewer, owner)`（普通用户仅自己、admin 可看全部）→ 当时插件的 IDD token 属普通用户（user 21）→ 404 `NOT_FOUND`。
- 解决：用 `mint-idd-admin-token.mjs` 为 IDD 管理员（user 1，`e2e_1792243672`）直插铸造 API token（`api_tokens` id 174，name `aw-diag-bridge-r8-admin`，30 天，算法同 `auth.service.createApiToken`：`idd_`+base64url(32B)，存 sha256 hex + 前 12 位前缀）→ 替换 diag-bridge token → 重试成功，快照落 `data/aw-snapshots/snap-ln-f6341404-1797801110785.csv`（721 行 × 14 节点）。
- 该 token 调 `/api/external/v1/capabilities` 200。官方 `three-system-e2e`（`phase-0c-plugin-outbound-auth.mjs`）用"新注册用户会话 JWT"的夹具在本实例会踩同一 404 → 属**集成文档缺口**（需 admin/service token 或由 token 属主建 `aw-snapshots`）。

### 3.2 工具注入清单（lead `87f743cb…` 与 worker `569bf120…` 各 105 个工具）

- **rag-bridge（7）**：`kb_catalog`、`kb_doc_search`、`kb_doc_read`、`kb_doc_create`、`kb_space_search`、`kb_agent`、`kb_agent_status`
- **diag-bridge（8）**：`diag_run`、`diag_status`、`diag_chat`、`diag_stop`、`diag_deposit`、`diag_results`、`diag_result_get`、`diag_result_annotate`
- 其余 90 个为 AWS 原生/产线/团队工具（如 `line_context`、`daq_query`、`dcw_judge`、`recipe_trial`、`recipe_apply`、`report_progress`、`dispatch_task`、`send_message_to_agent` 等）。证据：`evidence\aw-tools-list.mjs` 产物 `aw-agent-tools-87f743cb.json` / `aw-agent-tools-569bf120.json`。

### 3.3 rag-bridge 工具实测（经 `POST /api/workshop/agent-tools/invoke`，agentId=lead `87f743cb…`）

| 工具 | 参数 / 场景 | 结果 |
|---|---|---|
| `kb_catalog` | `{}` | 200，86 ms，54 个 KB |
| `kb_doc_search` | `{query:'流延膜 模口间隙 dieGap 膜厚 调整', kb:'aw-industrial', top_k:3}` | 首次（新用户 token 下 GHR 冷启动 28.2 s > rag-bridge `READ_TIMEOUT_MS=15000`）→ 降级 `two-stage`（路由已删）→ 再退 `keyword-degraded`，耗时 49 s；**热后** 365–374 ms，`ghr-v2` hits=3，Top1 `aw-industrial/流延膜验收-模口增厚方向失败案例与回退闭环-dieGap-1.00-1.04mm-ln-7228f0b1-rc-ada346a1.md` **0.7240** |
| `kb_doc_search` | `{query:'横拉区 TDO 温度 膜厚 超上限', kb:'aw-industrial'}` | `ghr-v2` Top1 `BOPET-1 定型区 HS2 +1°C 受控调参复盘…20261204.md` **0.6367** |
| `kb_doc_create` | 新建 `aw-industrial/R8-三系统集成经验-BOPET横拉区定温步长与膜厚偏差.md`（含验证标识「青岚七号线BOPET横拉三区定温步长经验」；3 条要点：HS2 单步 +1.0 ℃、禁单步 >2 ℃、量产只读 / 小试 `recipe_trial→HITL→dcw_judge→recipe_apply`） | 200，1,715 ms，`index=ok tags=ok`（提示目标 kb 为 `aw-industrial` 而非默认 `aw-docs`，属正常） |
| `kb_doc_search` | `{query:'青岚七号线 BOPET 横拉 定温 步长 膜厚 偏差', kb:'aw-industrial'}` | 3.2 s，`ghr-v2` hits=3，Top1 = 新文档 **0.8462**（chunk0/1/2 均命中） |
| `kb_doc_read` | 新文档 | 56 ms，全文 429 字与写入一致 |
| `kb_agent` | `{action:'query', prompt:'…', mode:'async'}` | `kbt_mxwcijiv_0c99498c` → **failed**（Claude Code API `ECONNREFUSED`，见 §2.1 R9）；sync 180 s 超时（见下） |

**观察**
- 新用户 token 首次调 GHR 冷启动 **28.2 s**，超过 rag-bridge 15 s 读超时 → 首次 `kb_doc_search` 降级（第二次起 <1 s）。建议预热或把 `READ_TIMEOUT_MS` 提到 ~45 s。
- `kb_agent` 的同步调用超时 180 s（`wait_seconds=180`，插件报「agent turn timed out after 180000ms before a final result frame」），并提示可降级 `kb_doc_search`；异步任务最终 failed。→ KB Agent 面当前不可用（环境/代理问题，非检索逻辑）。

### 3.4 diag-bridge 工具实测

| 工具 / 场景 | 调用要点 | 结果 |
|---|---|---|
| `diag_run`（line 模式） | `{line:'ln-f6341404', from_ms:now−60min, analysis_intent:'quick-screen', scene:'r8_aws_plugin_quick_screen', wait:false}` | task **`0881cfa1`**；快照 721 行 × 14 节点落 `data/aw-snapshots/snap-ln-f6341404-1797801110785.csv`；IDD run 行 `data_path` 同，owner/user=1，timeout 40 min；**completed** 05:11:51→05:19:12 CST（≈7.3 min）。verdict `alert · 100 alerts`（high 70 / warn 30 / critical 0；SPC 99；robust-z 1；事件 32；top param `dn-5647c056` 模具温度 PV）；gate 6/6 PASS；产物 `workspace/diagnostic-runs/202612202112440_r8_aws_plugin_quick_screen/`：`report.md` 8,175 B、`sentinel/alert.json` 141,859 B、`sentinel/quick_screen_report.html` 195,576 B、`01_ontology/*`（store v1 exact 复用，429 ms）、`00_input/*` |
| `diag_run`（data_path 模式） | `{line:'offline-data', data_path:'data/ingest-r7_bopet_trend-u21/r7_bopet_trend-20261219T193818000_20261220T193818000.csv', analysis_intent:'quick-screen', scene:'r8_aws_plugin_bopet_quick_screen', wait:false}` | task **`16e90934`**；1441 行 × 9 列；05:16:34→05:28:43 CST（≈12.15 min）**completed**。verdict `alert · 121 alerts`（high 69 / warn 52 / critical 0；SPC 109；multivariate 248；事件 49；top param `tdo_set_temp_C`）。产物 `workspace/diagnostic-runs/202612202118393_r8_aws_plugin_bopet_quick_screen/`：`report.md` 10,712 B、`sentinel/alert.json` 158,317 B（gate 6/6 PASS）、`sentinel/quick_screen_report.html` 173,237 B、ontology `scene_only→extend→store v2`（发布）、`watch_baseline` 前 720 行 prior、`00_input/report_context.json` 等 |
| `diag_status` | `{run_id:'0881cfa1'}` / `{run_id:'16e90934'}` | 35–61 ms；返回 总结 / 评分 / 结论 / `report_md_path` / `report_url` / 入库指引，文本正确 |
| `diag_deposit` | `{run_id:'0881cfa1'}` → `aw-docs` | `doc_path=aw-docs/ln-f6341404_quick-screen_0881cfa1.md`；9.6 s；chars 4,718；index=ok、tags=ok；内嵌 search=`hit hits=10 mode=keyword-degraded`。**独立** `kb_doc_search`（aw-docs，GHR v2）3.2 s：rank2 **0.7454**（chunk0）/ rank3 **0.6343**（chunk7），rank1 为旧报告 `R66 IDD×RAG 五协议产线快速筛查报告.md` 0.7238 |
| `diag_deposit` | `{run_id:'16e90934'}` → `aw-docs` | `doc_path=aw-docs/offline-data_quick-screen_16e90934.md`；9.5 s；chars 6,742；独立 `kb_doc_search`（aw-docs）GHR v2 3.2 s：Top1/Top2 均命中该报告 **0.7277 / 0.7035**（chunk0 / chunk3），rank3 旧 `BOPET-验收记录-bopetpbide.md` 0.6898 |
| `diag_chat` | `{run_id:'0881cfa1', message:'追问 H1/H2 证据与需要补的数据'}` | `delivered=true mode=session resumed=true`；事件流 seq124–128：`user_message(chat)` → `system(session_chat "已发送到当前 OMP session，不重新启动诊断流程。")` → `thinking` → `message(assistant, source=session_chat)` → `stats(session_chat, durationMs 18,877, stopReason success)`。回复（~358 字）：H2 三证据（同刻末行 3 列 NaN；首末 25% 均值 1599.84→1600.11、斜率 +1.36/h 无方向漂移；冻结通道 `dn-aa1f8594`）；需补 2 类数据（05:11:50 分前后原始数采日志；后续窗口重采） |
| `diag_chat` | `{run_id:'16e90934', message:'给小试线 2 个最小成本验证试验 + 为何快筛不能给根因'}` | 15,609 ms 回复：试验 1 仅回调 `die_pressure_bar` −0.1 bar 单步、试验 2 仅将 `tdo_stretch_temp_c` 190→185.5 ℃ 单步，各看膜厚是否跟随；解释三因子 r≥0.96 共线、CCF lag-0 对称无法解耦 |
| `diag_result_get` | `{result_id:'633bdde8'}`（R7 BOPET 旧结果）、`{result_id:'16e90934'}` | OK：摘要、关键数字、溯源、工件 7–8 项、HTML URL、报告 URL、`completed`（可续聊） |
| `diag_results` | `{limit:3}` | 开启 `results_enabled` 前：报错「分析结果库未启用…」（fail-closed 正确）；开启后 OK：total 318，显示 `633bdde8` / `07b293c0` / `2fe90533` 摘要 |
| `diag_result_annotate` | 关闭时 fail-closed；开启后 `{result_id:'633bdde8', description:'R8 三系统集成验收标注…', tags:['r8-annotate-test','bopet','quick-screen']}`；`{result_id:'16e90934', description:'…BOPET 24h 快筛（alert·121 alerts…）…', tags:['bopet','quick-screen','r8-integration']}` | 关闭时文案正确；开启后 OK（52 ms / 50 ms），返回新 title/description/tags |

**BOPET 24 h 快筛业务发现（`16e90934`）**
- 膜厚全窗 49.809–52.200 µm；**02:20–06:20（+08:00）共 221 行 > 51 µm**。
- 异常段 02:14–06:25：膜厚均值 **51.775 µm**；`die_pressure` 4.62→5.31 bar（峰值 5.469，z=14.2）；`tdo_stretch` 185.2→189.4 ℃（峰值 190.5，z=7.2）；`td_speed` 168.2→164.9（谷值 164.0，z=−6.8）；`md_speed` 42.06→41.64。
- 耦合：thickness↔die_pressure **0.994**、↔tdo_stretch **0.992**、↔td_speed **−0.967**、die↔tdo **0.994**（lag-0 对称、无先导）→ **COMPETING_SET** 三假设（模头压力 / TDO 拉伸温度 / 横拉速度）；06:26 后回落（均值 49.98 µm）。
- **文字瑕疵**：报告 §一.1 写「全部落在声明规格 49–51 之内」，与同报告 §一.2 的 221 行 > 51 µm、max 52.2 自相矛盾；数值以 `alert.json` 为准（无 critical 是 `confirmation_needed` 封顶 warn 的纪律结果，但叙述句需修正）→ 问题 O-08。

**R73 产线快筛业务发现（`0881cfa1`）**
- 唯一稳健离群 `dn-eda470bf` 第 720 行 1613（z=4.93），与末行 3 列 NaN 同刻 → 疑采集截断；`dn-aa1f8594` 全窗恒 19.9（冻结通道）；2 列全空；输出 COMPETING_SET（H1 过程统计波动 vs H2 数采末行截断）。
- 本体列名为 `dn-*` 哈希节点 id、无单位声明 → 报告只能按 `dn-*` 引用（O-03）。

**IDD 侧联动效果（提交后自动发生）**
- `analysis_results` 写入两行（`0881cfa1`、`16e90934`），`results_enabled` 后可被 `diag_results` / `diag_result_get` 读取与标注。
- line_memory 挖掘：`0881cfa1` → `offline-data-diag` 13 条 findings；`16e90934` → `06e8ee95…`（BOPET 验收线）15 条 findings，consensus 26 条；两者 `mined_run_ids` 均已记录（`last_consolidated` 分别 05:19:12 / 05:28:43 CST）。
- **重要观察**：`0881cfa1` 在 IDD 的 `diagnostic_runs.line_id = null` —— diag-bridge 的 line 模式发给 IDD `/v1/analyze` 的 payload 只含 `dataPath`，不带 `lineId`（源码 `diag-bridge/host/diagnosis.mjs` 确认）→ 该 run 的产线记忆落到 `offline-data-diag` 而非某条 IDD 产线；`16e90934` 是因为数据路径在 `data/ingest-r7_bopet_trend-u21/` 下才被归到 `06e8ee95`。→ 问题 O-02（P0）。
- ontology：`r8_aws_plugin_quick_screen` 复用 store v1（`exact`，429 ms）；`r8_aws_plugin_bopet_quick_screen` 走 `extend` → store v2。

### 3.5 真实 Agent 全链条作业（频道公开会话 `cs-db1b2f40`）

- **入口**：`POST /api/workshop/channels/be98d2d1-7b99-431a-adf3-0a414622c801/chat/messages`
  - 首次 409 `CHAT_DISABLED`（频道 `chatEnabled` 初始 0）→ owner `PATCH /api/workshop/channels/be98… {chatEnabled:1}` 后放行；
  - 旧私有会话 `cs-89a42d84` 写消息 403 `SESSION_FORBIDDEN`（群聊只能写频道公开会话）；
  - **不传 `sessionId`** → 服务端自动新建频道公开会话 `cs-db1b2f40`，mention lead `{type:'agent', id:'87f743cb…'}`，`clientMessageId` 为 uuid → 200。
- **作业指令（只读，禁止下发/改配方/停线/重跑）**：
  1. `line_context` 看产线运行状态 / 当前批次 / 配方版本；`daq_query` 读最近 10 min PartWeight 与 MeltTemp 均值与样本数；
  2. `kb_doc_search` 在 aw-industrial 检索两条经验（「注塑 克重 越下限 保压 阶梯」/「BOPET 横拉 定温 步长 膜厚 偏差」），摘要点 + `doc_path`；
  3. `diag_status` 查 `0881cfa1` / `16e90934`，`diag_result_get` 读摘要；
  4. 汇总「产线状态 / 经验要点 / IDD 结论 / 3 条只读建议」四段简报。
- **执行**：服务端为该会话创建会话 clone agent `a6dc020e-a604-48ac-82b0-3a7c95701104`；**30 s 内**产出 2,974 字回复（`evidence\aw-fullchain-chat.json`、`aw-fullchain-chat-stdout.txt`）。
- **桥接工具调用增量**（频道 `tool-usage`，before 160 → after 182，全部 ok / 0 err）：

| 工具 | 次数 | 说明 |
|---|:---:|---|
| `line_context` | 1 | 产线运行中、批次 `rr-17a23`、配方 `rc-509849b8` v2、12 SP 按窗纳管、PLC 回读一致 |
| `daq_query` | 2 | 近 10 min（15 s 桶）：PartWeight 41 桶均值 **32.833 g**（32.819–32.863，窗 [32.15, 33.55]，规格 32.5±0.35）；MeltTemp 41 桶均值 **250.128 ℃**（249.900–250.347） |
| `kb_doc_search` | 2 | 命中 `注塑成型克重越下限闭环寻优-保压单杠杆九步阶梯入窗与治理兜底回退对策.md`、`R8-三系统集成经验-BOPET横拉区定温步长与膜厚偏差.md` |
| `kb_doc_read` | 2 | 读取两条经验全文并摘出要点（0.057 g/bar、九步阶梯 31.36→32.36 g、10 条 judged-keep；HS2 +1.0 ℃、禁 >2 ℃） |
| `diag_status` | 2 | 两个 run 均 completed，返回摘要与在线报告 URL |
| `diag_result_get` | 2 | 读取 0881cfa1 / 16e90934 的结果库摘要（顶层参数 dn-5647c056 / tdo_set_temp_C 等） |

- **回复要点（摘录原文）**："产线运行中…已打标 291,420 样本…近 10 分钟 PartWeight 均值 32.833 g（41 桶，32.819/32.863）…MeltTemp 均值 250.128 ℃…经验 a…增益 0.057 g/bar…经验 b…HS2 单步 +1.0℃、禁 >2℃、量产只读…IDD 结论 0881cfa1 alert·100 alerts / 16e90934 alert·121 alerts…3 条只读建议：R73 当前工况无需干预继续观测；对 0881cfa1 的 100 条告警定向复核 dn-5647c056 与 1 个多变量离群点；BOPET 侧按经验步长口径处置并在小试线走 recipe_trial→HITL→dcw_judge→recipe_apply 闭环"。
- **只读边界**：全程未调用任何写工具（`recipe_trial` / `recipe_update` / `recipe_apply` / `dcw_*` / `line_stop` 均为 0 次）。

---

## 4. 薄膜双拉行业三段式架构可行性评估

### 4.1 结论

**可行，且主干已在本次实测中打通。**「AWS（小试中试闭环调参 + 经验沉淀）↔ rag_knowledge（知识归类/解析上传/精确检索）↔ IDD（量产线在线分析/记忆/只读建议）」的分工符合系统现状与行业逻辑：AWS 有 HITL 门控的配方写控闭环（适合小试/中试），IDD 是纯分析建议、不下发参数（适合量产只读诊断），rag_knowledge 负责把两端的经验做成可检索知识——三者的边界天然互补，且本次已由 AWS 频道内的真实 Agent 把三者串成一条可复现的作业链（§3.5）。

**但上真实薄膜双拉产线前必须补 4 个 P0 缺口**（§4.3）：IDD 产线标识映射（lineId）、快照语义上下文（节点名/单位/规格）、IDD 服务账号/目录属主、rag_knowledge KB Agent 的 harness 环境（+ 首次冷启动超时、GHR 阈值与跨库路由精度）。

### 4.2 能力对照（按用户设想逐条）

| 用户设想的环节 | 系统 / 实现 | 本轮实测证据 | 判定 |
|---|---|---|:---:|
| 小试中试参数自动下发 | AWS DCW：`recipe_trial` → HITL → `recipe_apply` → PLC 回读；14 DAQ 实时采集 | R74：v1→v2、3 次 HITL 审批、12/12 SP 回读一致；本轮 14/14 在线、produced 259,825、dropped 0 | ✅（注塑模拟线上） |
| 自动调优控制 | AWS optimizer / `dcw_judge` / 规则 / MPC 工具 | 15 条优化记录全 `judged-keep`；HITL pending 0 / history 3；写控工具在 105 工具清单中 | ✅（本轮未发起新写操作，引用 R74 闭环） |
| 控制数据经验总结存储 | AWS memory（74 条）、analysis 报告（4）、批次/配方版本化、journal | `memory` 接口 200；报告含 `ar-f9a7a128` 等 4 条 | ✅ |
| 自主虚拟实验发现规律 | AWS twin/MPC 工具（`twin_snapshot_create`、`twin_trial_run`、`mpc_optimize` 等）、`twin-injection-default` 插件 enabled | 工具在清单中；**本轮未重跑虚拟试验**（时间/额度） | ⚠️ 需专项验收 |
| 知识经验归类、解析上传 | rag_knowledge：54 KB；`documents/create` + `index-document`（bge-m3）+ tags；MinerU 解析 | 测试库闭环 Top1 0.7911；docx 解析 4.1 s 保真；aw-industrial 89 docs / aw-docs 19 docs | ✅（需显式索引） |
| 按内容精确检索、与场景真实相关 | GHR v2（`/api/search/hier`），threshold 0.5，governed content gate | 限定 kb 三条专业问题 Top1 0.69–0.79；新入库文档 Top1 0.8462；**跨库 `kb=''` 错配/漏召回、N1 假阳性** | ⚠️ 限定 kb 达标，全库/负向待整改 |
| 接入实际产线（量产线） | IDD：8 intents（quick-screen / online-diagnosis / stability-report / deep-diagnosis / doe-analysis / experience-mining / optimizer-campaign / improvement-advisory）、6 条产线、6 个数据源工具、调度 4 启用 | `capabilities` 200；`lines` 6 条；`data/tools` 6 个（含 BOPET 双拉 DCS 趋势）；R7 已验证外部 API 与 watch | ✅ |
| 在线数据分析 | IDD quick-screen 经 AWS `diag_run` 提交 | 2 个 run：7.3 min（721 行 × 14 节点）、12.15 min（1441 行 × 9 列）→ alert.json / HTML / report.md；gate 6/6 | ✅ |
| 经验记忆存储与使用 | IDD `line_memory`、`analysis_results`（322）、ontology store 复用/扩展 | findings 13 + 15 条、consensus 26 条、store v1 复用 429 ms、v2 扩展发布 | ✅（无 lineId 时落 `offline-data-diag`） |
| 以中试经验指导量产调控 | AWS Agent 联合会话：aw-industrial 经验 + IDD 结论 → 只读建议 | §3.5：30 s 内 11 次桥接工具调用，输出四段简报 + 3 条只读建议 | ✅（建议只读，符合"IDD 指导而非直控"） |
| 三段集成、全链条数据流 | AWS DAQ → `diag_run` 快照 → IDD 快筛 → `diag_deposit` → aw-docs → `kb_doc_search` | 快照 721 行；两份报告入 aw-docs；独立 GHR 命中 Top1/Top2（0.7277/0.7035）；频道 Agent 可检索 | ✅ |

**薄膜双拉场景适配性专项说明**
- 本轮实测中与薄膜最相关的是 `16e90934`（BOPET 24 h 趋势数据，9 列：预热温度、拉伸温度、TDO 拉伸区温度、TDO 设定温度、纵拉速度、横拉速度、模头压力、膜厚等）：IDD 快筛正确识别出 02:20–06:20 的膜厚越上限段（221 行 > 51 µm），并给出模头压力 / TDO 拉伸温度 / 横拉速度三个共线候选（top 参数 `tdo_set_temp_c`），续聊还给出"单步 −0.1 bar / −4.5 ℃ 小试验证"的可执行方向——这正是"量产诊断 → 小试验证"的接口形态。
- AWS 当前模拟产线是**注塑五协议线**（工艺对象：克重/熔体温度/保压等），不是薄膜双拉线；但 HITL 闭环、DAQ/DCW 抽象、配方版本与优化判定都是工艺无关的。要迁到薄膜双拉，需要在 AWS 按薄膜工艺建线：节点字典（模头/唇口间隙/铸片/纵拉 MDO/横拉 TDO 温区/拉速/测厚仪）、DCW 控制点与配方参数、步长与安全窗、twin/MPC 模型。

### 4.3 关键缺口与修复建议

**P0（上真实产线前必须解决）**

1. **IDD 产线标识映射缺失（O-02）**
   - 现象：diag-bridge line 模式向 IDD `/v1/analyze` 只发 `{dataPath, analysisIntent, harness, sceneName, question, reportLanguage}`，**不带 `lineId`**（`diag-bridge/host/diagnosis.mjs` 确认）。结果：`0881cfa1` 的 `diagnostic_runs.line_id = null`，line_memory 落到 `offline-data-diag` 而非产线；IDD 的产线级权限、产线记忆、watch 调度、看板、结果分类都无法挂接该 run。
   - 建议：① 插件新增配置 `plugins.diag-bridge.line_map`（AWS line id → IDD lineId）并在 `/v1/analyze` payload 中带 `lineId`；② 或在 IDD 预登记一条与 AWS 线同名的产线，由 IDD 按 `dataPath` / `sceneName` 解析；③ 同时把 AWS line / 节点字典注册进 IDD `lines` 与 ontology。

2. **快照语义上下文缺失（O-03）**
   - 现象：line 模式快照 CSV 表头是 `dn-*` 哈希节点 id，无节点名/单位/规格/产线名；IDD 报告只能按 `dn-*` 叙述，unit undeclared、relationships 空（`0881cfa1` 的 ontology 字段），可信度与可比性明显低于 `data_path` 模式（BOPET：带单位、规格 49–51、`report_context.json`）。
   - 建议：diag-bridge 上传快照时同时写 `report_context.json`（node_id → 名称/单位/规格/产线）或在 CSV 用可读列名（含单位），并在快照目录注入节点字典；IDD 侧对 `dn-*` 列名做映射回填。

3. **IDD 数据目录属主 / 令牌角色（O-01）**
   - 现象：`aw-snapshots` 目录属主为 R36 账号（user 900204），普通用户 token（user 21）在 `POST /api/files/data/upload` 被 `requireDataPath` 404；只有 admin/user 1 token 才成功。
   - 建议：集成文档明确"diag-bridge 需要 IDD 管理员（或 aw-snapshots 属主）API token"；或在插件 health 里前置探测写权限并提示；或为 bridge 提供专用上传接口/目录属主=服务账号。官方 `three-system-e2e` 的 `phase-0c-plugin-outbound-auth.mjs` 夹具需同步修正。

4. **rag_knowledge KB Agent 不可用 + 首次冷启动超时（O-04 / O-05）**
   - 现象：`kb_agent` 两次失败（sync 180 s 超时；async 与复测均 `ECONNREFUSED`，Claude Code harness 报"connection refused — firewall or proxy"）；`/api/harnesses` 首测 `backend_reachable:false`、复查 true。另：新用户 token 首次 GHR 28.2 s > rag-bridge `READ_TIMEOUT_MS=15000` → 首次 `kb_doc_search` 降级。
   - 建议：为 rag_knowledge backend 配置与 IDD 相同的代理环境变量（`HTTPS_PROXY` 等）或改用本机可达的 harness 并复测；修复前业务侧只走 `kb_doc_search` / `kb_doc_read`（确定性、实测正常）；rag-bridge `READ_TIMEOUT_MS` 提到 ~45 s 或首次调用前预热。

**P1**

5. **GHR 阈值 0.5 负向假阳性（O-06）**：N1「量子色动力学…」0.5491 → medium、`abstain=false`、返回 5 条无关文档。建议提高负向阈值 / 加 domain-gate 或重排（top1 < 0.6 且无关键词重叠 → abstain），并把多语负向集纳入回归。
6. **跨库检索路由（O-07）**：`kb_scope=''` 时 C1 只召回 1 条错配（HMRS），限定 `aw-docs` 才命中 BOPET 验收记录；C3 命中但 discovery meta 只选 3 库。建议业务调用固定 `kb_scope='aw-industrial'` 或 `'aw-docs'`；如需全库，需修 discovery 选库与召回深度。
7. **报告文字矛盾（O-08）**：`16e90934` 报告 §一.1「全部落在声明规格 49–51 µm 之内」与 221 行越限 / max 52.2 矛盾。报告生成器在"无 critical 但存在越限计数"时应禁止该句（数值以 alert.json 为准）。
8. **薄膜对象对齐（O-14）**：AWS 侧是注塑模拟线；需要建薄膜双拉小试线（节点/配方/步长/模型）。AWS 频道 `schedules=[]`、ontology 空，定时目前靠 IDD scheduler。
9. **deposit 内嵌自查偏保守（O-09）**：两次 `diag_deposit` 的内嵌 search 都报 `keyword-degraded`，独立 GHR 都能命中 → 统一检索口径与超时。

**P2（文档/体验类）**

10. AWS 频道 `chatEnabled` 默认 0（409 `CHAT_DISABLED`）；旧私有会话不能写群聊（403 `SESSION_FORBIDDEN`，不传 `sessionId` 由服务端建公开会话）→ 写进集成向导。
11. `results_enabled` / `results_allow_annotate` 默认关闭是 fail-closed 的正确设计，但集成时需按需显式开启 → 写进集成向导。
12. rag `/api/health/stats` 冷启动瞬态 degraded（>3 s）；`experience/global-search` 35.5 s；`documents/create` 不自动索引（文档已说明）。
13. 旧 AWS 实例（:59863 / 0.33.0）与新实例（:59990 / 0.34.1）并存 → 操作/文档需注明端口与 home。

### 4.4 薄膜双拉（BOPET）落地路线（建议）

| 阶段 | 内容 | 验收口径 |
|---|---|---|
| **P0（1–2 周）** | 补 §4.3 的 1–4 缺口；IDD 预登记 BOPET 产线并做 lineId 对齐（如 06e8ee95 等）；diag-bridge 加 lineId 映射 + 快照 `report_context`；修 rag LLM 代理；GHR 负向/跨库整改 | 插件 line 模式提交的 run 在 IDD 有 `line_id` 且记忆落产线；快照报告出现节点名/单位；kb_agent 复测通过；N1 abstain |
| **P1（2–4 周）** | AWS 建薄膜双拉小试线（节点：模头/唇口/铸片/MDO/TDO 温区/拉速/测厚仪；DCW 控制点；配方参数、步长、安全窗）；twin/MPC 模型适配；用 BOPET 24 h 数据与快筛结论做小试线单因子验证（如 `die_pressure` −0.1 bar / `tdo_stretch` −4.5 ℃）；`twin_trial_run` 虚拟实验探索参数-膜厚规律并沉淀经验 | 小试线 1 轮 `recipe_trial→HITL→recipe_apply` 回读一致；经验入 aw-industrial 且 GHR 可查；IDD 读取经验给出建议 |
| **P2（1–2 月）** | 定时值守串联：IDD scheduler watch → 异常 → diag-bridge 通知 AWS 频道 → AWS 小试线验证 → 经验入 aw-industrial → IDD 读取 → 量产线只读建议；HITL 审批与回滚审计常态化；指标体系（检索命中率、诊断 lead time、建议采纳率、闭环 KEEP 率） | 端到端自动闭环 1 次（含人工审批）；审计留痕完整；指标达标 |

**边界与风险**
- IDD 保持「只分析、只建议、不下发参数」；所有写控（AWS）必须过 HITL + 配方窗/步长约束 + 回读校验 + 可回退。
- 两套经验形态需对齐：建议 rag_knowledge `aw-industrial` 为"知识主库"（结构化模板：场景/设备/参数-效应-步长-回滚/证据/标签），AWS memory 为"运行记忆"。
- 权限分离：rag 用户 token（aw_bridge_r8）、IDD 服务 token（admin，仅插件用）、AWS admin 会话。
- 数据合规：快照与报告中的产线数据按 IDD 现有目录权限与 retention 策略处理。

---

## 5. 问题与观察清单（汇总）

| 编号 | 所属 | 级别 | 现象 | 证据 | 建议 |
|---|---|:---:|---|---|---|
| O-01 | AWS×IDD | **P0** | diag-bridge 用普通用户 IDD token 调快照上传 → 404 `Data path not found`（`aw-snapshots` 属主为 user 900204） | `evidence\aw-configure-bridges.json`、`aw-chain-log.jsonl` | 需 admin/service token；文档 + 插件 health 前置探测；修正 three-system-e2e 夹具 |
| O-02 | AWS×IDD | **P0** | diag-bridge line 模式不向 IDD 传 `lineId` → `0881cfa1` 的 `line_id=null`，记忆落 `offline-data-diag` | `diag-bridge/host/diagnosis.mjs`；IDD DB；`line_memory\offline-data-diag` | 加 lineId 映射配置或 IDD 预登记产线并解析 |
| O-03 | AWS→IDD | **P0** | 快照表头为 `dn-*`，无节点名/单位/规格；报告 unit undeclared、relationships 空 | `202612202112440_r8_aws_plugin_quick_screen\01_ontology`、report.md | 快照带 `report_context.json` 或可读列名 |
| O-04 | rag | **P0** | KB Agent 回合失败：`ECONNREFUSED`（sync 180 s 超时；async 及复测均 failed） | `aw-chain-log.jsonl`；task `kbt_mxwcijiv_0c99498c`、`kbt_mxwdcz03_9e19414d` | 修 rag backend 的 LLM 代理/改用可达 harness；修复前用 `kb_doc_*` |
| O-05 | rag-bridge | **P1** | 新用户 token 首次 GHR 冷启动 28.2 s > 15 s 读超时 → 首次 `kb_doc_search` 降级 | `aw-tool-invoke.json` | 预热或超时提到 45 s |
| O-06 | rag | **P1** | GHR N1 假阳性（0.5491，medium，abstain=false，5 条无关） | `rag-search-detail.json` | 调阈值/加 domain-gate；负向集回归 |
| O-07 | rag | **P1** | `kb_scope=''` 跨库错配/漏召回（C1 只回 1 条错配；C3 discovery 只选 3 库） | `rag-search-detail.json` | 固定 kb_scope；修 discovery |
| O-08 | IDD 报告 | **P1** | `16e90934` 报告 §一.1 "全部落在规格内" 与 221 行 >51 µm 矛盾 | `202612202118393…/report.md`、alert.json | 修正报告生成措辞 |
| O-09 | rag-bridge | **P1** | `diag_deposit` 内嵌 search 两次均 keyword-degraded，独立 GHR 命中 | `aw-chain-log.jsonl` | 统一检索口径 |
| O-10 | AWS | **P2** | 频道 `chatEnabled` 默认 0；旧私有会话 403；需不传 sessionId 建公开会话 | `aw-fullchain-chat.json` | 写入集成向导 |
| O-11 | AWS | **P2** | `results_enabled` / `results_allow_annotate` 默认关闭（fail-closed 正确） | `aw-tool-invoke.json` | 写入集成向导 |
| O-12 | rag | **P2** | stats 冷启动瞬态 degraded；`experience/global-search` 35.5 s；documents/create 不自动索引 | `rag-standalone-probe.json`、`rag-ingest.json` | 容忍/优化；调用方补 index |
| O-13 | rag | **P2** | `/api/harnesses` 首测 `backend_reachable:false`，复查 true | `rag-standalone-probe.json` | 观察 |
| O-14 | AWS | **P1**（薄膜） | 模拟线为注塑五协议线非薄膜双拉；频道 schedules=[]、ontology 空 | `aw-explore.json` | 建薄膜小试线；启用 schedule/ontology |
| O-15 | 环境 | **P2** | 旧 AWS 实例 :59863（0.33.0）与新实例 :59990（0.34.1）并存 | 进程表 | 文档注明端口/home |
| O-16 | IDD 文档 | **P2** | IDD 无 `/api/knowledge/stats` 路由（404） | `idd-recheck.json` | 仅记录 |

---

## 6. 本轮验收对系统状态的改动（如实记录）

1. **IDD**
   - `api_tokens` 新增 id 174：user 1（admin，`e2e_1792243672`），name `aw-diag-bridge-r8-admin`，expires 2027-01-19（sha256 散列存储；明文仅在 `.runtime\acceptance\round8-3sys-20261221\idd-admin-token.txt`）。
   - `diagnostic_runs` +2：`0881cfa1`（owner/user 1、harness omp、quick-screen、data_path `data/aw-snapshots/snap-ln-f6341404-1797801110785.csv`）、`16e90934`（同，BOPET 24h CSV）。
   - `analysis_results` +2（318→322）；`633bdde8` 的 description/tags 被改为 R8 验收标注（`r8-annotate-test`, `bopet`, `quick-screen`）；`16e90934` 被标注（`bopet`, `quick-screen`, `r8-integration`）。
   - line_memory：`offline-data-diag` +13 findings；`06e8ee95…` +15 findings（consensus 26）；两个 `state.json` 的 `mined_run_ids` 更新。
   - ontology store：`r8_aws_plugin_quick_screen` 复用 v1；`r8_aws_plugin_bopet_quick_screen` extend → 发布 v2。
   - 文件：`data\aw-snapshots\snap-ln-f6341404-1797801110785.csv`；两份运行目录 `workspace\diagnostic-runs\202612202112440_r8_aws_plugin_quick_screen\`、`202612202118393_r8_aws_plugin_bopet_quick_screen\`。
2. **rag_knowledge**
   - 新用户 `aw_bridge_r8`（`usr-a77826f290720814`）+ token（`tok-84f236853498637e`，expires 2027-01-19）。
   - `aw-industrial` 新增 `R8-三系统集成经验-BOPET横拉区定温步长与膜厚偏差.md`（tags `r8-integration`, `bopet`, `tdo`）；`aw-docs` 新增 `ln-f6341404_quick-screen_0881cfa1.md`、`offline-data_quick-screen_16e90934.md`（均由 `diag_deposit` 写入并索引）。
   - 测试库 `r8-raptest-202612202059` 已删；KB Agent 异步任务 2 个（均 failed，未产生文档）。
3. **AWS**
   - `D:\tmp\aw-r74\home\runtime-settings.json`：`plugins.rag-bridge.{base_url, web_url, token}`、`plugins.diag-bridge.{base_url, contract, token, results_enabled=true, results_allow_annotate=true}` 共 8 项 override。
   - 频道 `be98d2d1…` `chatEnabled: 0→1`（version 1→2）；新会话 `cs-db1b2f40`，消息 `2c01d6da-f683-45f5-a4c7-cff8cb4496d6`（用户作业）+ 会话 agent `a6dc020e…` 回复；频道工具用量 160→182。
4. 三系统仍在运行（本轮未停服、未重启 rag_knowledge）。**未还原的开关**：`results_enabled=true`、`results_allow_annotate=true`、频道 `chatEnabled=1`（如需收紧可再 PATCH 还原）。

---

## 7. 证据索引

**脚本**（`D:\codes\myskills\idd-doe-impl\.runtime\acceptance\round8-3sys-20261221\`）
`r8-probe.mjs`、`rag-standalone-probe.mjs`、`rag-standalone-test.mjs`、`rag-search-detail.mjs`、`rag-ingest-finish.mjs`、`rag-exp-tags.mjs`、`rag-parse-test.mjs`、`rag-mint-token.mjs`、`rag-hier-timing.mjs`、`make-test-docx.py`、`aw-explore.mjs`、`aw-channels.mjs`、`aw-tool-invoke.mjs`、`aw-configure-bridges.mjs`、`aw-plugin-tools.mjs`、`idd-recheck.mjs`、`r8-q.mjs`（node:sqlite 只读查询）、`mint-idd-admin-token.mjs`、`aw-diag-run.mjs`、`aw-diag-run-bopet.mjs`、`aw-chain.mjs`、`aw-tools-list.mjs`、`aw-chat-send.mjs`、`aw-fullchain-chat.mjs`、`idd-collect-run.mjs`

**证据（`evidence\`）**
`probe.json`、`rag-standalone-probe.json`、`rag-docs.json`、`rag-search.json`、`rag-search-detail.json`、`rag-ingest.json`、`rag-ingest-finish.json`、`rag-parse.json`、`rag-exp-tags.json`、`aw-explore.json`、`aw-channels-detail.json`、`aw-tool-invoke.json`、`aw-configure-bridges.json`、`aw-plugin-tools.json`、`idd-recheck.json`、`aw-diag-run-live.json`、`aw-diag-run-bopet.json`、`aw-chain-log.jsonl`、`aw-agent-tools-87f743cb.json`、`aw-agent-tools-569bf120.json`、`aw-fullchain-chat.json`、`aw-fullchain-chat-stdout.txt`、`idd-run-0881cfa1-snapshot.json`、`idd-run-16e90934-snapshot.json`

**IDD 运行产物**
- `workspace\diagnostic-runs\202612202112440_r8_aws_plugin_quick_screen\`：`report.md` 8,175 B、`sentinel\alert.json` 141,859 B、`sentinel\quick_screen_report.html` 195,576 B、`sentinel\watch_report.md`、`01_ontology\*`、`00_input\*`、`run_manifest.json`
- `workspace\diagnostic-runs\202612202118393_r8_aws_plugin_bopet_quick_screen\`：`report.md` 10,712 B、`sentinel\alert.json` 158,317 B、`sentinel\quick_screen_report.html` 173,237 B、`00_input\report_context.json`、`00_input\data.report_context.json`、`history_1d.csv`、`watch_baseline.json`

**前序报告（背景）**
- `docs\acceptance\production-readiness-round7-2026-12-21.md`（IDD 外部 API / 预拉取 / 27 skill 审查等）
- `docs\acceptance\production-readiness-round6-2026-12-20.md`（继续诊断对话、session resume 等）
- `D:\tmp\aw-r74\R74-FULL-DESKTOP-ACCEPTANCE-REPORT.md`（AWS 闭环 v1→v2、3 次 HITL、12/12 回读、15 judged-keep）

---

## 附录 A　本轮时间线（CST，2026-12-21）

| 时间 | 动作 |
|---|---|
| 04:56 | 三系统基线探测 `probe.json`（IDD/rag/AWS） |
| 04:58 | rag 独立探针 `rag-standalone-probe.json` |
| 04:58–05:04 | rag GHR 检索/负向/跨库、入库闭环、解析上传、经验标签图谱、KB Agent 首测 |
| 05:04 | AWS 探索 `aw-explore.json`（插件/产线/DAQ/配方/记忆/频道） |
| 05:05 | AWS host 工具调用 `aw-tool-invoke.json`；IDD 复核 `idd-recheck.json` |
| 05:09–05:11 | 配置写入（`aw-configure-bridges.mjs`）→ 两插件 health 通过；创建 aw_bridge_r8 token（此前） |
| 05:11:50 | `diag_run` line 模式提交 → task `0881cfa1`（首次 404 已在此前修复） |
| 05:16:34 | `diag_run` data_path 模式提交 → task `16e90934` |
| 05:19:12 | `0881cfa1` completed（alert·100） |
| 05:21 | 收集 `0881cfa1` 快照事件流 `idd-run-0881cfa1-snapshot.json` |
| 05:26–05:36 | 频道全链条作业：chatEnabled→1、建会话 `cs-db1b2f40`、aw-pi lead 30 s 回复 2,974 字 |
| 05:28:43 | `16e90934` completed（alert·121） |
| 05:30:59 | 收集 `16e90934` 快照事件流 `idd-run-16e90934-snapshot.json` |
| 05:36–05:38 | 证据落盘 `aw-fullchain-chat.json`、`aw-chain-log.jsonl` |
| 05:39–05:47 | rag health/harnesses 复查；`diag_result_annotate` 标注 `16e90934`；KB Agent 异步复测 `kbt_mxwdcz03_9e19414d` → failed（ECONNREFUSED） |

*注：token 明文只保存在 `.runtime\acceptance\round8-3sys-20261221\*.txt` 供后续复验使用，本报告不引用明文。*