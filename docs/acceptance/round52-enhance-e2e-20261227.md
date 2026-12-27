# Round 52 系统完善 + 在线端到端验收：普通分析 + 定时任务 + 经验/记忆/知识库按需注入（2026-12-27）

- 环境：backend 3211（最终代码，独立 DB）、frontend 5181、RAG 8764（后端托管启动）、模拟产线 55405（真实乐凯数据，Bearer 鉴权，四类在线 API）。真实模型：OMP / `ustc/qwen-flash`。
- 产线：`eaae2d73-f5dd-4443-b711-491f49cf028b`（乐凯 FW3 线 · 四API在线接入实机），4 个工具：`lekai_fw3_mdo_process`（window，`auto_default`）、`lekai_fw3_products` / `lekai_fw3_nodes_mapping` / `lekai_fw3_test_performance`（table，按需）。
- 结论：**普通分析 19/19、定时任务 21/21 全部通过**；全量回归 **104/104 文件、820/820 用例通过**。在线 API 取数（含首行 preview）、经验（共享经验资产，定时任务首次支持）、记忆（本线观测 + line memory 共识）、知识库（RAG，空库自愈后 71 块）均实际生效并按需注入。
- **“自动”的真实边界（第三条 run `b93c051b` 实测）**：问题文本完全不提工具/记忆/知识库时，Agent **不会自发调用**记忆检索、共享经验、上下文 API 或知识库（全部 0 次）；但产线记忆经**本体通道**自动进入分析（本体携带的“已学习重复模式”被报告引用），完成钩子照常写回记忆。
- **补强与验证（run `fcd2a640`，18:05）**：已把“历史对照 + 上下文对齐”写成稳定性协议的必做步骤（Phase 3.0）。随后一条同样**不提任何工具/记忆字眼**的定时 run 里，弱模型自行完成了 `memory_search` ×3、`memory_get` ×1、`fetch_window` ×4，报告含“历史对照”一节——协议级要求生效（1 次试验、1 个模型，详见 §5“验证记录”）。知识库（RAG）仍按需，未被检索（与设计一致）。
- 如实限制见 §7。

---

## 1. 本轮系统完善项

| # | 问题（实机发现） | 改动 | 测试 |
|---|---|---|---|
| 1 | RAG 索引配置含已退役路径，`/index` 返回 `partial` | `rag-retrieval-engine/config.yaml` 改为有效路径，并新增 `docs/knowledge/lekai-fw3-mdo-process.md`（FW3 工艺知识，随版本库走） | 预检 P3 |
| 2 | **全新知识库 `POST /index` 静默 0 块且误报 `completed`**（Chroma 集合不存在时只 get 不 create） | `server.py` 先建集合、0 块如实回 `status=empty`；`rag-supervisor.mjs` 空库自动索引一次（`rag.auto_index`，默认 true）+ 0 块再 rebuild 一次兜底 | `rag-supervisor.test.mjs` 4 用例 |
| 3 | warmup `/retrieve` 默认 hybrid 带网络检索 15s 超时，`rag.warmed` 一直 false | warmup 改 `local_only` + 30s | 同上 |
| 4 | 不托管 RAG 的进程（`autostart=false` 的测试进程）会对共享引擎发 warmup 检索，污染引擎检索日志（一轮回归 8 行） | 只探 `/health`，不发 index/retrieve | `rag-supervisor.test.mjs` 第 4 用例；最终回归后引擎日志 0 新增 warmup 行 |
| 5 | 定时任务不支持 `shared` 知识策略（只保留 `mode/own_line/references`） | `schedule.service.mjs` 新增 `policyShared`（校验 `enabled/kinds/limit`）并随 run 下发 | `schedule.test.mjs`（+shared 归一化/持久化/转发/校验） |
| 6 | 取数结果只有 CSV 落盘路径，模型要再读文件才知道列/行 | 正式拉取信封带 `preview`（前 5 行 × ≤20 列）；`idd_linedata` 提示词同步 | `line-api-engine.test.mjs`（landed pull 带 preview） |
| 7 | OMP 的 `idd_memory` 读取纪律写的是裸工具名，OMP 实际要用 `mcp__idd_memory_memory_search` 命令 | 工具模块提示词按 harness 输出命令名 | `tool-registry.test.mjs` |
| 8 | **普通分析 run 的改善建议失败** `no analysis data file found in run dir`（Agent 跳过预处理，主表在 `00_input/data/`，候选路径不含） | `integrated_advisory.py` 新增 `_analyzed_table`：从 `stability_report.json → data.path` 解析（相对/绝对/祖先目录/唯一同名） | `run_tests.py` T14（4 项）→ 56/56；真实失败 run 副本重放 `status: used` |
| 9 | **网关预算 422 被误报为“Agent 没交产物”**（见 §5） | 分类器正则兼容 LiteLLM 新措辞；false-success 守卫保留根因（`withProviderCause`）；`complete` 事件带 `provider_error`；mock 新剧本 `mock:provider-quota` | `provider-error.test.mjs`（+4）、`mock-e2e.test.mjs`（+1）32/32 |
| 10 | **无人提示时 Agent 不做历史对照、不取上下文**（run `b93c051b`，见 §5） | 稳定性协议 Phase 3 新增 **3.0 历史对照（必做一次）**：对最需关注参数与全部显著漂移参数各检索一次 `idd_memory.memory_search`，报告必含 `## 历史对照`（或写明跳过原因）；Phase 0 第 7 条改为“本线绑定了产品/测试类工具即默认取同窗数据”，不再依赖问题措辞 | 协议文本；`scripts/audit/skill-design.mjs` 0 失败；镜像同步；验证 run 见 §5 |
| 11 | 工具目录“读取纪律”写的是 *only when*，与协议必做步骤相抵 | 改为“技能协议要求做记忆检查即属需要，无人值守作业同样适用” | `tool-registry.test.mjs`（+1 断言） |

文档同步：`docs/native-tool-modules.md`、`docs/online-schedules.md`、`docs/online-api-standard.md`、`AGENTS.md`；`.agents/.hermes` 镜像 `sync-harness-skills.mjs --check` 654 文件一致。

**全量回归（最终代码，逐文件带超时）**：`104/104 文件，820 tests / 820 pass / 0 fail / 0 unfinished`（`regress/regression-summary.json`）。单发全量 runner 曾在 `engine-timeout.test.mjs` 全部通过后进程不退出，故改为逐文件 `timeout 420`。

---

## 2. 最新系统启动与预检

- 以后端代码从**空知识库**起步（R51 的 chroma 备份移至 `chroma-backup-r51/`）。后端日志完整记录了自愈过程：
  - 13:05:49 旧引擎：`auto-index finished: status=completed, sources=6, chunks=0`（即缺陷 2，0 块却报 completed）；
  - 13:08:55 修复后的引擎：`auto-index finished: HTTP 200, status=completed, sources=6, chunks=71`；
  - 13:09:25 warmup 超时（缺陷 3）→ 13:10:36 `warmup retrieve OK`。
- 最终代码重启（13:44）：`/api/health` → database ok、`rag {status:ok, mode:managed, warmed:true}`、引擎 `kb_ready:true, total_chunks:71`、scheduler `enabled:0`、lineApi `tools:8, calls_24h:16/failed 0`。
- 预检 `r52_precheck.mjs` **8/8**：登录；RAG KB 有块；`/index` 全源干净；`/retrieve` 前 5 含 FW3 工艺块；产线 4 工具且仅 process 为 `auto_default`；共享经验资产已发布并授权本线；`/test` 返回 preview；line memory 基线已采集（findings 160 / consensus 28 / candidate 12 / singleton 9；observations 156）。

---

## 3. 普通分析（真实 OMP，run `6e775aeb`，19/19）

- 请求：`POST /api/diagnosis/start { lineId, harness:'omp', analysisIntent:'auto', sourceRange: 2026-05-11 00:00–06:00, knowledgePolicy:{ mode:'on_demand', own_line:true, shared:{ enabled:true, kinds:['experience','memory_excerpt'], limit:5 } } }`——**未显式指定数据源**，服务端按产线默认自动预拉取 `auto_default` 工具（`source_default:true, source_default_ids:['lekai_fw3_mdo_process']`）；控制台预览检索首位即共享经验资产《乐凯 FW3 MDO 纵拉段稳定性分析经验》v2（L5，curated）。
- 执行：13:11:40–13:20:36（8 分 56 秒），Auto 路由 → `stability-report`。
- **在线 API 取数**（审计全部 `run_id=6e775aeb`，无明文密钥）：`prepull` process 721 行；Agent `idd_linedata.fetch_window` ×4：`lekai_fw3_mdo_process` 721×45、`lekai_fw3_nodes_mapping` 55×19、`lekai_fw3_products` 8×3、`lekai_fw3_test_performance` 8×10。**preview 送达模型**：原始 OMP 会话日志中 8 处结果带 `preview.columns`（事件流 `summary` 截断 300 字符，看不到 preview，故以原始会话为证）；控制台 `/pull` 信封同样带 preview（5 行）。
- **分析结果：65.7 / C（波动）**。721 行 × 30 s；43 参数入评（1 路时间不变量剔除）；2940 个 SPC 违规剧集、17 项显著漂移、20 条 high 发现。
  - 最低分：W1C83@PV1（纵拉辊扭矩）22 分、漂移 2.90%/天；W1C7E@PV1 29 分、4.09%/天；W1C7C@PV1 30；W1C8D@PV1 31；W1C85@PV1 35、8.88%/天。
  - MD_TH011（拉伸出口温区）262 个判异剧集（每百点 36.3）为全窗最高；最需关注 MD_TH010 / MD_TH012 / MD_TH016。
  - 扭矩组与主过滤器前压力 F_PS002 强共模（F_PS002↔F_PS003 r=0.992）。
- **产品/测试对齐**：PG31DS 8 批；测试 8 批（H2652681–H2652696），`film_points` 5–40（H2652696 膜点 40、低聚物 100；H2652670 膜点 33、熔体斑 56）；报告保留“统计共变 ≠ 因果”边界。
- **经验注入**：审计表 `knowledge_retrievals`（agent 通道）3 次 `search`（items 8/8/1）+ 3 次 `get`，refs 含 `published_asset 36746d57…v2`（共享经验）与 `local_observation` ×18。
- **记忆注入**：命中本线历史观测（如 `e20a8d14` “扭矩与熔体压力易同源共模波动”），报告以 L5 先验标注并与本次数据核对（本次一致）。
- **知识库（RAG）**：Agent 主动 `/retrieve` 1 次（13:14:08，hybrid，15 块，含 2 个 FW3 工艺块；引擎记录 `run_1798348448_1f9ba010`）。
- **完成钩子写回**：line memory findings 160→198→230、consensus 28→35→38；observations 156→193→224（两条 run 合计）。
- 产物：`workspace/diagnostic-runs/202612270512195_iddline_6e775aeb/`（report.md 14,197 B；line_report HTML/MD；stability_report.json；01_ontology；00_input/data 四类 CSV）。
- 该 run 内改善建议钩子失败（即缺陷 8，当时代码未含修复）；修复后在 run 副本上重放：`status: used`，1 条 C 级动作 + 1 条处方（`max_achievable_grade: B`）。原 run 产物未改动。

---

## 4. 定时任务（真实 OMP，run `fd38936a`，21/21）

- 调度：`POST /api/schedules { lineId, sourceId:'lekai_fw3_mdo_process', cadence_seconds:600, intent:'stability-report', harness:'omp', params:{start_time:'2026-05-12 00:00:00', end_time:'2026-05-12 06:00:00'}, knowledgePolicy:{ mode:'on_demand', own_line:true, shared:{ enabled:true, kinds:['experience','memory_excerpt'], limit:5 } }, startNow:true, timeoutMinutes:45 }` → schedule `f065c031-46b4-4909-8a99-094523bce4a8`。
- **调度器自动触发**（ticker，无 run-now）；预拉取 `purpose=schedule` 721 行到 bundle 目录（= run 的 `data_path`）。
- 执行：13:21:08–13:30:09（9 分 01 秒）。
- 取数：Agent `list_sources` ×1 + `fetch_window` ×3：nodes 55、products 6、test 6；preview 6 处送达。
- **分析结果：69.4 / C（波动）**。43 参数入评；2732 个 SPC 违规剧集、11 项显著漂移、20 条 high 发现。
  - 最低分：W1C89@PV1 14 分（CV、漂移、能力三项罚分，日相对漂移 1.03%）；W1C83@PV1 29；W1C8D@PV1 32；W1C7F@PV1 34；W1C8A@PV1 34。
  - 冷却/定型段温度组异常：MD_TH018@PV（64 分，R5 剧集 66）、MD_TH012@PV（66）、MD_TH017@PV（67）。
- **产品/测试对齐**：PG31DS 6 批；测试 6 批（H2652690、H2652712–H2652716），`film_points` 2–27，熔体斑最高 46（H2652714）。
- **记忆 + 共享经验注入（定时任务首次）**：run 行 `knowledge_policy_json` 带 `shared`；Agent `memory_search`（5 items）+ `memory_get`，refs 含 `published_asset 36746d57…v2` + `local_observation` ×4。
- 改善建议钩子（修复前代码，但该 run 走了预处理路径）：`status: used`、`report_status: not_actionable`（0 动作、1 处方：补动作日志/更宽数据窗或设计试验）——窗内无可评估杠杆的 CI 证据，属诚实结论（详见 §7.2）。
- 完成对账：`data_schedule_runs` 与 `schedule.last_status` 对账为 completed，`last_error=null`；触发后即 pause。
- 产物：`workspace/diagnostic-runs/202612270521408_iddline_fd38936a/`（report.md 10,874 B；HTML；stability_report.json；advisory）。

---

## 5. 自动性实验：问题文本不提任何工具/记忆/知识库

前两条 run 的问题文本都明确要求使用在线 API、记忆与知识库，只能证明“机制可用、指令下会注入”，不能证明“自动”。无人值守最需要的是后者，因此追加一条最小问题文本的定时任务：

> 对乐凯 FW3 线 MDO 纵拉段 2026-05-06 00:00:00 至 06:00:00（北京时间）的产线运行情况做稳定性诊断分析，给出结论与建议。本任务为无人值守定时作业：不要向用户提问，按数据与协议自行完成。

（`knowledgePolicy` 仍为 `on_demand + shared`；窗口含 PG32D→PG32M 换型，膜点 9/4/8/12/2。）

**第一次尝试 run `cd93cbd5`（13:35）失败，暴露缺陷 9**：

- 网关 `422 ExceededBudget: Key over 3h budget. Spend=$30.0366, Limit=$30.00`——§3/§4 两条 run 已把共享 key 的 3 小时滚动预算花完，模型一个 turn 都没跑。
- 当时系统的表现：事件 `provider_error: null`（分类器只认旧措辞 `Budget has been exceeded` / `Max budget`），run 与 schedule 行的最终错误写成 `Run ended without required artifacts (…)`，读起来像“Agent 干了活没交产物”。
- 修复后（缺陷 9）：同类失败在真实后端上的终态为 `[provider_quota] … — root cause: OMP assistant turn failed: 422 ExceededBudget: Key over 3h budget …`，`complete` 事件 `provider_error: provider_quota`（`mock-e2e` 新用例在真实服务器上验证）。保留 `cd93cbd5` 的 schedule 行作为修复前证据。

**重发 run `b93c051b`（15:06，网关 15:03 恢复后；schedule `f9439b38…`，创建后 6 秒由 ticker 触发）——完成，14/14 结构核验通过**：

- 执行 15:06:39–15:15:30（8 分 51 秒，56 轮）；**分析结果 63.2 / C（波动）**：44 参数入评，2924 个 SPC 违规剧集、14 项显著漂移、20 条 high 发现。最低分 W1C85@PV1 与 W1C8B@PV1 各 8 分、W1C8A@PV1 17 分、W1C7C@PV1 28 分（CV 28.9%）；显著漂移最大 W1C7F 1.47%/天、W1C80 1.40%/天；全部 18 路 MDO 辊温检出判异，最需关注 MD_TH005 / MD_TH006 / MD_TH008。改善建议 `not_actionable`（0 动作、1 处方）。
- **Agent 自发检索：全部为 0**。审计表 `knowledge_retrievals` 无任何 agent 通道记录（记忆 0、共享经验 0）；`idd_linedata` 0 次调用（上下文 API 未取，报告因此没有产品/测试对齐）；命令流无 `/retrieve`（知识库未查）；未读取 `00_input/context/line_memory.json`。
- **但历史知识经本体通道自动进入了分析**：本次复用的场景本体（`lekai-fw3-mdo-stability`）带 2026-11-03 由产线记忆自动沉淀的 `memory_revisions`（“已学习的重复模式 L3：预热区 MD_TH001–004 的 SPC 判异在两个独立窗复现”）。它出现在 `01_ontology/ontology_brief.md`，报告 §3 引用了它（“属已知模式，本次为第 3 次独立观测，应优先核对现状而非重新归因”）。这条通道是确定性的、始终开启、不依赖 Agent 判断。
- **记忆写回照常**：line memory findings 230→265、consensus 38→42，observations 224→258；Agent 另提了 2 条记忆提案（待人工审核）：“2026-05-06 窗 18 路 MDO 辊温 SPC 判异复现”“W1C7C–W1C8D 扭矩通道高波动+显著漂移集中区”。
- 完成对账：schedule 与 `data_schedule_runs` 对账为 completed；触发后即 pause。产物：`workspace/diagnostic-runs/202612270707042_iddline_b93c051b/`（report.md 6,241 B；HTML；stability_report.json；advisory）。

**解读**：“自动按需注入”在当前设计里分两层——

| 通道 | 触发方式 | 无人提示时 | 粒度 |
|---|---|---|---|
| 本体携带的已学习模式（`memory_revisions`） | 确定性，始终开启 | ✅ 自动生效 | 场景级备注（L3） |
| 完成钩子写回 / 记忆提案 | 确定性 + Agent 提案 | ✅ 自动写回 | 细 |
| `idd_memory` 检索（本线观测 + 共享经验）、上下文 API、RAG | 问题要求 / 协议条件 / Agent 判断 | ❌ 未触发（qwen-flash，1 次试验） | 细、可审计 |

协议原文也印证这一点：在线 API 取数写的是“**且用户问题要求**…时”；产线记忆一节只规定“若快照存在如何对待”，没有强制检索；工具目录的读取纪律是 *only when*。所以不是机制失效，而是**触发条件依赖问题措辞**。

**补强（缺陷 10/11）**：稳定性协议新增必做步骤 3.0（历史对照）并把上下文取数改为按产线工具默认执行；读取纪律措辞同步。这是协议级要求而非预填历史（保持“历史不预填提示词、检索走工具、可审计”的既有设计）。

**验证 run**：排在 18:05（网关 3 小时预算整点重置后）自动执行，窗口 2026-05-13 00:00–06:00、同一问题文本（不提任何工具/记忆/知识库）；核验标准为“Agent 实际做了记忆检索（审计表有记录）+ 报告含历史对照 + 取了产品/测试数据”。

**验证记录（run `fcd2a640`，18:05:13 由定时器触发，18:13:49 完成）——补强生效**：

- 执行 8 分 37 秒，状态 completed；**66.0 / C（波动）**：43 个通道入评，20 条 high 发现，15 项显著漂移。改善建议 `advisory_only`（4 条 C 级动作，最高 B）。
- **Agent 无人提示即执行了协议 3.0**：`idd_memory.memory_search` ×3、`memory_get` ×1（18:08:28–18:08:32），审计表 4 行全部 `outcome=ok`（5 / 5 / 1 / 3 条），引用 14 条（10 条本线观测 + 共享资产 `36746d57…v2`）。报告 §5 即“历史对照（Phase 3.0，必做项）”：写明命中的共识（“MD_TH001–MD_TH011 温度通道判异频发；W1C83/84/85 扭矩与 F_PS 熔体压力易共模波动”）、与本次窗一致（“MD_TH001–011 判异全部复现；W1C83/84/85 参数分 29–38 位列全场最低”），以及“历史数字仅作对照，未混入本次结论”。
- **上下文数据也按默认取了**：`idd_linedata.fetch_window` ×4（节点映射 55 行、产品 7 行、测试性能 7 行）。报告写明“7 批次全部 PG31DS（无换型）”，以中文名称概括测试指标（膜点 / 低聚物 / 粉尘 / 晶点 / 熔斑）并指出 `H2652733` 批次 `melt_spots=51` 偏高（与数据一致：7 批中最高），同时声明“本次稳定性评估不据此下因果结论”。
- 写回与对账：line memory findings 265→301（consensus 42、candidate 2、singleton 8）；observations 258→293；schedule 与 `data_schedule_runs` 对账为 completed，触发后已 pause。
- **结构核验 20/21**。未过的 1 项是“报告对齐测试指标”：核验脚本按**列名字面**匹配（要求出现 `film_points` 与 `oligomer`），而报告按节点映射使用中文物理名（膜内点 / 低聚物）。人工核对报告原文（§2、§6 第 1/4 条）后判定为**核验口径过严的假阴性，内容在场**。原始结果 20/21 原样保留在证据里；核验脚本的该项口径已在事后放宽（接受映射的中文名）并注明原因，未重跑。
- 知识库（RAG）仍未检索：问题未要求，协议也未规定——与设计一致。

---

## 6. 记忆/经验/知识库功能核验

| 功能 | 机制 | 本轮实测 | 结论 |
|---|---|---|---|
| 在线 API 取数（Agent 工具调用） | `idd_linedata.list_sources/fetch_window`（回环 MCP） | 普通 run fetch ×4、定时 run fetch ×3，全部成功并落盘；结果带 preview 送达模型 | ✅ 生效 |
| 本线记忆（按需检索） | `knowledgePolicy.mode=on_demand` + `idd_memory.memory_search/get` | 普通 3 search + 3 get；定时 1 search + 1 get；`outcome=ok`，refs=`local_observation` | ✅ 生效 |
| 共享经验（经验分区） | `knowledgePolicy.shared` + `knowledge_assets(kind=experience)` published + line grant | 两条 run 均命中并打开 `published_asset 36746d57…v2`；**定时任务首次支持**（缺陷 5） | ✅ 生效 |
| 记忆写回/共识 | 完成钩子 extraction/consolidate | findings 160→230→265；consensus 28→38→42；candidate 12→5→2；observations 156→224→258（三条 run）；无人提示的 run 另提 2 条记忆提案 | ✅ 生效 |
| 知识库（RAG） | ChromaDB 8764；空库自愈；Agent `/retrieve` | 空库自动索引 6 源 71 块；普通 run 主动检索 1 次（15 块含 2 个 FW3 块）；定时 run 与无人提示 run 未检索（问题未要求） | ✅ 机制生效；检索由问题触发 |
| 本体通道的记忆注入 | 产线记忆共识 → 本体 `memory_revisions`（新增自动生效）→ 每次 run 的本体简报 | 无人提示的 run `b93c051b` 报告直接引用“已学习重复模式 L3” | ✅ 自动生效（场景级） |
| 自动根据需求注入 | 历史不预填提示词；运行前仅落 `00_input/context/line_memory.json` 快照；Agent 按工具目录与协议检索 | 问题有要求时：两条 run 均完成检索与引用 ✅。问题无要求时：原先是 0 ❌（`b93c051b`）；写成协议必做步骤后，无人提示的 `fcd2a640` 完成 3 search + 1 get + 4 次 fetch，报告含历史对照 ✅（1 次试验） | ✅ 协议规定的事项无人提示也执行；本体通道自动生效；知识库仍按需 |

---

## 7. 如实限制与观察项

1. **共享网关预算是硬约束**：3 小时 $30（**时钟对齐的固定时段**，实测 15:01 仍 422、15:03 恢复）+ 每日 $100。两条各约 9 分钟的稳定性 run 即触顶 3 小时时段（合计约 $30）；当日累计 spend 响应头不实时更新，无法据此判断余量。验收用的定时任务触发一次后必须立即 pause。预算耗尽现在会被正确标成 `provider_quota`。
2. **改善建议等级受证据类型限制（如实）**：定时 run 为 `not_actionable`，原因写在建议产物自己的 `waterline` 里——6 小时窗内 19 个杠杆与最差 KPI（W1C89@PV1）的相关全部 `below_threshold`（如 MD_TH003→W1C89 r=−0.05），数据门禁无可操作杠杆；且仅有观察数据（无动作日志，最高 B）、`dead_time` 未提供（时间先后不可评估）、无设计试验窗。处方是“先补动作日志/更宽数据窗，或用 doe-analyzer 设计试验分离因果”。普通 run 重放得到 1 条 C 级动作 + 1 条处方（最高 B）。本体并不缺语义（`mechanism_edges: 45`，41 个参数有规格带）；稳定性本体简报里的 `n_matched: 1`/`coverage_ratio: 1` 说的是“元数据列声明/无静默列”，不是参数语义匹配率——这两个字段极易误读，我本轮就读错过一次。
3. **模型转述偏差（弱模型）**：普通 run 的 RAG 检索实际返回 2 个 FW3 工艺块，但报告 §4 转述为“无 FW3 专属先验”。检索与审计是真的，文字结论不可全信；后续可加“报告中的知识库结论 vs 检索结果”一致性门禁。
4. **定时 run 的场景描述是占位符**：Agent 给 `stability_analyzer.py` 传了 `--scenario production_line`，报告 `subject.display` 因此只显示 `production_line`（普通 run 为完整描述）。不影响数字，影响可读性。
5. **RAG 不是稳定性分析的必经步骤**：稳定性 skill 的确定性本体路径 `rag_used=false`，知识库只在 Agent 主动检索时进入报告。定时 run（问题未要求）就没有检索知识库——这是按需设计的预期行为，但也意味着“知识库自动注入”依赖 Agent 判断或问题要求。
6. **`coverage`/时长**：真实 run 每条 9 分钟左右，受 `MAX_CONCURRENT_RUNS=1` 与预算限制，无法并发做多窗口。
7. **细粒度记忆/知识检索的触发依赖措辞或协议**（本轮最重要的发现，见 §5）：无人提示时 qwen-flash 原先不自发检索；把“历史对照 + 上下文取数”写成协议必做步骤后，18:05 的验证 run 表明弱模型会遵守。这是提示词级的约束，建议再加一道确定性门禁（校验报告含历史对照一节、审计表有本 run 的 agent 检索），以防回归。
8. **仅 1 次试验、1 个模型**：“不自发检索”（`b93c051b`）与“协议必做步骤生效”（`fcd2a640`）都是 qwen-flash 上各 1 次试验的结论，未在其他引擎/模型上复测。
9. **核验脚本的一处假阴性**：验证 run 的结构核验 20/21，未过项是按列名字面匹配测试指标，而报告用的是节点映射里的中文名（见 §5“验证记录”）。原始结果保留；口径已事后放宽。

---

## 8. 证据索引

- 脚本：`.runtime/acceptance/round52-enhance-20261227/scripts/r52_*.mjs`（precheck / start_ordinary / schedule / schedule_unprompted / unprompted_pipeline / wait_run / verify / unprompted_digest / run_facts / rag_runs / gateway_probe / restart_backend / regress.sh / regress_summary）。
- 证据：`evidence/{precheck,ordinary-verify,schedule-verify,unprompted-verify,unprompted_v2-verify}.json`、`evidence/advisory-replay.out.log`、`regress/{summary.txt,*.log,regression-summary.json}`、`state/*`、`logs/*`。
- RAG 引擎检索日志取证注意：`retrieval_runs.created_at` 是本地时间却带 Z 后缀；`local_only`、无参数列、scenario 为 `BOPET film production line stability` 的行是后端 warmup，不是 Agent 调用。
