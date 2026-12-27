# R55 验收记录 — 在线 API「调用标准」与真实 Agent 在线调用（2026-12-27）

> 基线提交 `ca24513`（R52–R54）。本轮把"固定参数 / Agent 传入参数"从约定变成**一处裁定、处处同读的调用标准**，并把 Postman 式连接测试、编辑器、Agent 工具面、直播流一并打通；最后用真实 OMP 模型（`ustc/qwen-flash`）做在线调用诊断的实机演示。
>
> 验收实例：后端 3211 / 前端 5181 / RAG 8764 / 模拟产线 55405（真实乐凯 FW3 数据），独立 DB `.runtime/acceptance/round44-lekai-online-api-20261224/runtime/diagnostic.db`，账号 `r44_lekai_accept`，产线 `eaae2d73-…`。证据目录：`.runtime/acceptance/round55-calling-standard-20261227/`（`evidence/`、`shots/`、`regress/`、`logs/`）与 `.runtime/acceptance/round54-version-20261227/evidence/`。

## 1. 结论速览

| 项目 | 结果 |
|---|---|
| 后端全量回归 | **107 个测试文件 / 856 个用例，856 通过，0 失败**（逐文件独立进程 + 超时，`regress/summary.txt`） |
| 调用标准专项测试 | `line-api-calling-standard.test.mjs` 9/9；`blocks-adapter` 16/16；工具层 7 个文件 59/59 |
| 前端 | 契约测试 11/11（含新增"编辑器与测试台讲调用标准"用例）；`vite build` 通过 |
| 模拟产线 Agent 传参接口直测 | **20/20**（`evidence/plant-smoke.json`） |
| 控制台 API 矩阵（登记 / 保存规则 / 测试台 / 拉取 / 审计 / 产线侧收参） | **29/29**（`evidence/tools-api.json`） |
| 浏览器实测（真实 Chrome，Postman 式连接测试） | **11/11**（`evidence/browser-verify.json`，截图 `shots/01–08`） |
| 真实 OMP Agent 在线调用（需传 header/query/body/form/path 参数） | run `c2147851` completed，**核验 18/18**（15/18 首跑 + 产线侧 3/3 复验）：三次取数全部按调用标准传参、0 缺参拒绝，见 §3.5 |
| R54 普通分析真实 run（在线 API 取数 + 记忆 + 知识库） | `4331e802` completed，**68.6 / C 级（波动）**，见 §3.6 |
| R54 定时任务真实 run（调度器自行触发） | 见 §3.7 |

## 2. 交付设计

### 2.1 参数调用标准（一处裁定）

每个参数恰好归入一类，规则只在 `app/backend/src/services/line-api/contract.mjs` 的 `describeParam` / `callingStandard` 里实现：

| 类别 | 判定 | Agent 行为 |
|---|---|---|
| `auto` 窗口自动 | 名称等于 `time_range.start_param` / `end_param` | 不传；`range:{start,end}` / `range:{hours}` 填充 |
| `fixed` 固定 | 带 `template` 或 `default`（固定请求头、鉴权头同属此类） | 不传；工具自带（显式传入可单次覆盖） |
| `agent` Agent 传入 | 其余参数；`required` 即必填 | 只传这些，按名放进 `fetch_window.params` |

参数新增三个给 Agent 看的字段：`label`（中文名/显示名）、`unit`、`example`（示例值），连同既有的 `description`、`options`、`max_length` 一起被校验（`unit` 仅 string/number/datetime；`example` 必须符合类型、`options` 与 `max_length`）。

**保存时强制说明**：`required` 且需要 Agent 传入的参数必须填写 `description`——控制台保存与测试台草稿走 `agentParamDescriptions: true` 严格模式；注册表加载与部署文件保持宽松，升级后历史定义照常可用。

### 2.2 Agent 统一调用面

- `list_sources` 每张卡片带 `agent_params`、`required_params`、`fixed`、`auto`、`method` / `body_encoding`、`time_range` 与一份可照抄的 `call` 示例（`{ tool:'fetch_window', source_id, params?, range? }`，`params` 只含 agent 参数、取示例值）。
- 系统提示里的本线工具索引改为 `[window · POST+json · default 6h · agent params: tag*(query) · fixed: plant]`，并写明"只传 agent 参数，固定/自动的不要传"。
- 缺参一次说全：`LINEAPI_PARAM_REQUIRED` 的 `details.missing` 列出全部缺失必填参数，`details.in` 给出各自位置（此前只报第一个，Agent 要试 N 轮）。
- 控制台工具列表（`toolListView`）与 Agent 读的数据源视图发布同一份标准。
- 直播流语义归类：OMP 块适配器新增"工具命令 + 纯输出搬运"识别（`> local://3.log 2>&1; cat local://3.log | head -c 2000`），这类调用现在显示为 `idd_linedata.fetch_window` 等语义名而不是 `bash`；尾部接其他程序（`| python -c`）的仍保守地保留为 bash。

### 2.3 控制台

- **编辑器**：每个参数行一张卡片，左上角是来源徽标（Agent 传入 / 固定 / 窗口自动，随表单实时变化）；新增中文名、单位、示例值、最大长度字段；逐行给出契约问题提示（缺说明、GET 带 body、路径参数无占位、必填又有默认值、示例值类型不符等）；点保存前先按行校验并拦下。参数表下方是 **Agent 调用标准**三栏预览（Agent 传入 / 固定 · Agent 不传 / 自动 · 时间窗口填充）与可复制的 Agent 调用示例。
- **测试台**：输入按调用标准分组（先 Agent 传入，再固定）；固定参数默认留空（引擎按默认值/模板解析，和 Agent 实际调用一致），填写即本次覆盖；顶部一行类目计数；请求视图的参数表新增"归类"列（参数 / 位置 / 取值 / 归类 / 来源）；"调用示例"里新增按本次测试值生成的 Agent 调用。请求头脱敏与预检统一为 `Bearer ***`。
- **工具列表卡片**：显示"调用标准：Agent 传入 n（必填 m）· 固定 k · 窗口自动 j"与必传参数徽标。
- i18n：zh/en 键树同步（`lines.lineapi.editor.{origin,originHint,problems,standard,…}`、`lines.lineapi.bench.{stdSummary,fixedValue,col,biz.callAgent}`、`lines.lineapi.standardBrief`）。

### 2.4 模拟产线新增的两个"必须由调用方给值"的接口

| 接口 | 路径 | 请求头 | 查询参数 | 请求体 |
|---|---|---|---|---|
| 质检记录查询 | `POST /api/v1/fw3/qc/query` | `X-Plant-Zone`（固定）、`X-Shift-Code`（Agent 必传：DS/YS） | `grade`（必传 A/B/C）、`defect`（必传）、`limit`（固定默认 50） | JSON：`begin_time`/`end_time`（窗口）、`line_no`（必传）、`product_model`（必传） |
| 批次缺陷分段明细 | `POST /api/v1/fw3/batch/{batch_id}/defects` | `X-Plant-Zone`（固定）、`X-Request-Reason`（Agent 必传枚举） | — | 表单：`detail_level`（必传）、`section`（可选）、`defect`（可选） |

产线侧自行校验缺参/非法值并以 400/404/415 拒绝，按位置（header/query/body/path）记录每次收到的调用（`/control/stats → agent_param_log`），供与 Agent 实际发送内容逐项比对。数据仍是真实乐凯批次/过程数据的确定性派生视图。

## 3. 测试案例、过程与数据记录

### 3.1 自动化测试

| 文件 | 用例 | 覆盖 |
|---|---:|---|
| `test/line-api-calling-standard.test.mjs`（新） | 9 | 说明规则"保存严格 / 加载宽松"；label/unit/example 校验与往返；三分类与 call 示例；`describeTool` origin；`required+default` 被拒；GET 无 body；**请求矩阵**（query / JSON body / form body / path / header，真实本地 HTTP 服务，类型保真）；类型化拒绝；`maskSecrets` 三种形式 |
| `test/blocks-adapter.test.mjs` | 16 | 新增：输出捕获形态归类为语义调用、越界搬运保持 bash |
| `test/line-data-tool.test.mjs`、`line-api-agent-tools.test.mjs`、`tool-*.test.mjs` | 59（7 文件合计） | 索引行、卡片调用标准、缺参 details、MCP 往返 |
| `test/line-api-frontend-contract.test.mjs` | 11 | 新增"编辑器与测试台讲调用标准"；i18n 占位符白名单同步 |
| 全量回归 | 107 文件 / 856 用例 | 0 失败（2026-12-27 23:48–23:55） |

### 3.2 模拟产线直测（不经 IDD）— 20/20

`r55_plant_smoke.mjs` 直接打模拟产线：完整调用 200（白班在该窗口诚实返回 0 行，夜班 3 行）；缺 `X-Shift-Code` / `grade` / `product_model` / `X-Request-Reason` / `detail_level` 各被 400 点名；固定头 `X-Plant-Zone` 错值、`limit` 越界、未知 `section`、JSON 当 form（415）、未知批次（404）、无 token（401）均被拒；三段汇总与批次总量守恒；产线侧日志按位置记录完整且不含 token。

### 3.3 控制台 API 矩阵 — 29/29

`r55_tools.mjs`（验收账号，走与编辑器相同的接口）：

- **保存规则 9 条拒绝路径**全部 `400 LINEAPI_CONTRACT_INVALID` 且 `details.path` 精确到字段：必传参数缺说明（`params.line_no.description`）、必填+默认值、GET 带 body、示例值不在 options、路径参数无 URL 占位、enum 带单位、示例值超 `max_length`、请求头参数名含空格（schema 层）、含下划线（语义层）。
- 两个工具 `201` 绑定；`label/unit/example/max_length` 往返无损；控制台列表与 `/api/external/v1/data/sources` 都带同一份调用标准（`required_params = [line_no, product_model, grade, defect, X-Shift-Code]`，`fixed.params = [limit=50]`，`fixed.headers = [X-Plant-Zone, Authorization]`，`auto = [begin_time, end_time]`）。
- 预检：8 个参数各自来源（`supplied` ×5、`template` ×2、`default` ×1）；请求头/查询串/JSON 体各就各位；`Authorization: Bearer ***`；缺 4 个必传参数时**一条** `LINEAPI_PARAM_REQUIRED` 列全；未知参数给出允许清单；非法枚举给出 `A / B / C`；固定参数可单次覆盖。
- 真实调用：质检查询 3 行 × 10 列；批次明细（path + header + form）1 行；产线 404 以 `LINEAPI_UPSTREAM_4XX` 透传（含上游正文片段，`retryable:false`）。
- 正式拉取落盘且审计不含凭据；产线侧日志显示两次调用的 header/query/body/path 取值与预期逐项一致。

### 3.4 浏览器实测（真实 Chrome）— 11/11

`r55_browser.mjs`（控制台 5181 → 3211 → 55405，每次"发送"都是真实 HTTP 交换）：

| 步骤 | 验证点 | 数据 |
|---|---|---|
| A0 | 列表出现两个 Agent 传参工具 | 截图 01 |
| A1 | 8 个参数行的来源徽标（2 窗口自动 / 5 Agent 传入 / 1 固定），窗口行的"必填"不可改 | 截图 02 |
| A2 | 调用标准三栏 + 可复制调用示例（`params` 恰为 5 个 agent 参数、含示例值 `YS/B/FW3`、不含 limit 与窗口参数） | 截图 03 |
| B1 | 测试台输入分组与类目计数"Agent 传入 5 · 固定 1 · 窗口自动 2"；固定参数留空、占位 50 | — |
| B2 | 不填参数 → 预检 1 个问题，`LINEAPI_PARAM_REQUIRED` 一次点名全部 5 个 | 截图 04 |
| B3 | 填入夜班/等级 B/膜点/FW3/PG31DS 与时间窗 → `X-Shift-Code: YS`、`Authorization: Bearer ***`、`X-Plant-Zone: MDO`；查询串 `grade=B&defect=film_points&limit=50`；JSON 体含 `line_no/product_model/起止时间`；参数表"归类/来源"逐行正确 | 截图 05 |
| B4 | 发送 → 200，3 行 × 10 列；Agent 调用示例首行 `// last test: HTTP 200 · 3 rows × 10 cols`，`params` 与测试值一致 | 截图 06 |
| B5 | 固定参数 `limit` 临时覆盖为 2 → 2 行；清空 → 回到默认 50 | — |
| C1 | 第二个工具：路径 `H2652712`、请求头 `X-Request-Reason: stability-check`、表单体 `detail_level=full&section=stretch&defect=melt_spots`、`Content-Type: application/x-www-form-urlencoded` → 1 行 × 7 列 | 截图 07 |
| D1 | 新建流程：勾选必填却不写说明 → 行内提示"请填写说明"、调用标准卡片标"（缺说明）"、保存被拦下（未发请求）；补说明后提示消失 | 截图 08 |
| Z | 全程无浏览器控制台错误、无 Vite 错误遮罩、无横向溢出 | — |

### 3.5 真实 OMP Agent 在线调用（需传参工具）

- 作业（`r55_agent_demo.mjs`，00:09:32 网关日预算重置后发起，run `c2147851`，`analysisIntent=quick-screen`，timeout 30 min）：问题点名"夜班/B 级/膜点/FW3/PG31DS"等业务条件，**不写任何参数名**——位置与取值全部要靠 Agent 从 `list_sources` 的调用标准自己映射。auto 预拉 `lekai_fw3_mdo_process` 721×45（`source_default:true`）。
- 执行：OMP/qwen-flash，约 9 分钟、73 次工具调用；`completed`，快筛判定 **alert · 436 条告警（high 292 / warn 144）**，质量门禁 7/7。
- **三次在线取数全部按调用标准传参**（事件流语义调用 + 审计表 + 产线侧收参日志三方逐字段一致）：
  1. `list_sources`：读到各工具的 `agent_params/required_params/fixed/auto/call` 卡片；
  2. `fetch_window(lekai_fw3_qc_query)`：请求头 `X-Shift-Code: YS`（夜班→班次代码）、查询参数 `grade=B&defect=film_points`、请求体 `line_no=FW3, product_model=PG31DS`，窗口走 `range`，**fixed（limit=50）与鉴权头未传** → 200，3 行 × 10 列；
  3. `fetch_window(lekai_fw3_batch_defects)`：路径 `H2652712`（从第 2 步结果里选 film_points 读数最高的批次）、请求头 `X-Request-Reason: stability-check`、form `detail_level=full&section=stretch&defect=melt_spots`（拉伸段→stretch）→ 200，1 行 × 7 列；
  4. 全程 0 次缺参拒绝、审计参数无凭据值。
- 类型化错误自愈一处：首次 `stage_to_run` 传了预拉取包的绝对路径，工具按契约拒绝（`LINEAPI_PARAM_INVALID` + hint "data_path 应为 fetch_window 返回的 data_path"），Agent 一步改用 `fetch_window` 返回的 `data_path` 重试成功——错误信封的 hint 被模型正确消费。
- 记忆：`memory_search` 1 次（Protocol W Phase 0 先验）+ `memory_propose` 1 条（Phase 4）。
- **分析结果（快筛报告）**：窗内 721 行全部 steady、无变点——"有告警但非失控"；告警主体是 self 基线冷启动 σ 极小导致的小幅离群放大（按趋势观察）；唯一强信号 `F_PS005@PV1`（|z|≈58.5，EVT-008 跨 254 行，建议本班核查），其次 `W1C7E`/`W1C89` 跨窗持续下移；质检对照结论如实：**批次 film_points 高低与窗内 SPC 告警分布无可区分的统计共变**（H2652712 的 melt_spots 分摊 11 是质检侧独立观测），需要根因时转 diagnostician。
- 核验：`agent-demo.json` 15/18 首跑——3 条"产线侧"FAIL 为核验脚本口径（模拟产线 `agent_param_log` 有 `MAX_LOG=40` 封顶，按条数切片得到空集，P24）；改为按 `startedAt` 时间过滤复验 **3/3**（`agent-demo-plant-recheck.json`），实际 **18/18**。

### 3.6 R54 普通分析真实 run `4331e802`

- 问题：对乐凯 FW3 MDO 纵拉段 2026-05-12 00:00–06:00 做稳定性诊断，要求通过 `idd_linedata` 实际取 4 个在线 API、检索记忆/经验与 RAG 知识库并引用。
- 执行：`auto` → `stability-report`（路由 high）；OMP/qwen-flash，107 轮、18.6 分钟、131 次工具调用；产线默认源自动预拉取 `lekai_fw3_mdo_process`（721 行）。
- **分析结果：综合 68.6 / 100，C 级（波动）**；43 个参数入评，2732 个 SPC 违规剧集、11 项显著漂移、20 条 high 发现（0 critical）。最需关注：`W1C89@PV1`（18# 纵拉辊扭矩）14 分（CV 35.3%、−1.03%/天）；`W1C81@PV1` −2.74%/天；`MD_TH011@PV` 48 分并带 `sensor_spike` 嫌疑（先核查信号质量）；`F_PS002↔F_PS003` r=0.789 共模（与历史先验"扭矩↔压力共模、不得写成过滤器劣化因果"一致）。
- 在线取数（审计表 `line_api_calls`，`purpose=agent`，均 200）：`lekai_fw3_nodes_mapping` 55 行、`lekai_fw3_products` 6 行、`lekai_fw3_test_performance` 6 行、`lekai_fw3_mdo_process` 721 行；4 个 CSV 落在 run 的 `00_input/data/`。
- 记忆 / 经验 / 知识库：`idd_memory` 检索 6 次（`channel=agent`，命中 5/5/5/1/5/5 条），报告引用跨 run 共识 `99ced34d…` 与多条本线历史观测并做"一致/冲突"对照表；RAG `/retrieve` 命中 15 chunks，引用 3 条 FW3 工艺知识（工艺顺序、缺陷物理、物理校验规则）；完成钩子把本 run 写回产线记忆（findings 301→333，observations 293→324）。
- 改善建议如实输出 `not_actionable`（无处方不硬凑）。门禁：auto-router S1–S4 PASS、`quality_gate.mjs` 18 checks PASS、HTML 自检通过。
- 核验脚本 `r54_verify.mjs` 16/19：3 条失败均为核验口径假阴性——旧适配器把带输出捕获的 `fetch_window` 记成 bash（事件流 `fetch_window=0`、`memory_search=0`，审计表实为 4 次取数、6 次检索全成功），以及原始会话把结果溢写到 `local://N.log` 文件而非会话主日志。适配器已在本轮修复（§2.2）。

### 3.7 R54 定时任务真实 run `218cb6b8`

- 调度：`r54_pipeline.mjs --stage schedule --now`（WMI 会话树外）00:05:10 创建调度（`sourceId=lekai_fw3_mdo_process`，cadence 10 分钟，`intent=stability-report`，共享知识策略），调度器 **00:05:11 自行触发** run，流水线随即 `pause`（只烧一次预算）；审计表 `purpose=schedule` 拉取 721 行并回填 `run_id`。
- 执行：OMP/qwen-flash，56 轮、11.3 分钟、无人值守（未向用户提问）；auto 预拉 `lekai_fw3_mdo_process` 721×45。
- **分析结果：综合 69.4 / 100，C 级（波动）**；43 个参数入评（`W1C40@PV1` 全时段不变被守卫剔除），2732 个 SPC 违规剧集、11 项显著漂移、20 条 high 发现（0 critical）。结论 statement 点名 MD_TH012/017/018（纵拉冷却区温度）；参数评分最低为 `W1C89@PV1`（14# 急冷辊扭矩）14 分，`W1C81@PV1` 相对漂移 2.738%/天（下行，全表最大）；F_PS 主/辅过滤器压力四路全部显著漂移（`F_PS003` 207 剧集全表最多）。
- 在线取数（审计表 `purpose=agent`，均 200）：`lekai_fw3_nodes_mapping` 55 行、`lekai_fw3_products` 6 行（全部 PG31DS，无换型）、`lekai_fw3_test_performance` 6 行——协议第 7 步"无人值守作业默认取线绑定产品/测试性能类工具"生效，不依赖问题措辞（定时问题里没有任何工具字眼）。
- 记忆 / 经验：协议 3.0 强制的历史对照落实——审计表 2 次 agent 通道检索（命中 5+5 条，来源 `published_asset` + `local_observation`），报告 §5 逐条列出 7 个 `ref_id` 与本次数字对照（6 条方向一致、1 条 `W1C83` "与历史不一致，以本次数据为准"）；完成钩子写回产线记忆（findings 301→365，observations 293→355）。共享经验按策略注入（`published_asset` v2 curated 资产被引用）。
- 报告还包含：测试性能与过程窗的时间对齐（melt_spots 在 01:24–03:49 两批偏高，仅作线索、明示不得升级为因果）、数据质量诚实披露（时间不变量通道、无规格限不计 Cpk、单位多为 INFERRED）、6 条咨询类建议。改善建议 `not_actionable`（处方 `PRE-W1C89@PV1-NONE`：无可操作杠杆）。
- 核验 `r54_verify.mjs --tag schedule` **21/21**（`round54/evidence/schedule-verify.json`）。流水线内首跑崩溃且 `summary:null`（P23），手工重跑 19/21——两条失败都是核验口径（P22 的事件流计数、P23 的控制台问题章节被套到定时问题上），修正后 21/21。
- 观察项：Agent 额外花一轮推理处理"落盘目录名是 UTC 瞬时、任务是北京墙钟"（P21），换算正确。

## 4. 过程中出现的问题汇整

| # | 现象 | 根因 | 处理 | 状态 |
|---|---|---|---|---|
| P1 | 续接会话后发现验收后端/前端/模拟产线/RAG 与两条等待预算窗口的 R54 流水线全部消失（端口全空） | ZCode 会话重启会终止整棵进程树，`detached:true` 也救不了 | 用 WMI `Win32_Process.Create` 在会话树之外拉起整套环境与流水线（`r55_launch.mjs` / `r55_svc.mjs`）；已写入项目记忆 | 已解决；DB 与预算未受损 |
| P2 | 流水线 `--not-before 21:00` 在 21:00 之后启动会等到次日 | `d<0 → +24h` 的回绕 | 增加 `--now`（跳过时钟等待，仍过网关探测） | 已解决 |
| P3 | 流水线刚加 `--now` 就退出并打印 usage | 只跳过了等待循环，没放开参数校验 | 校验放宽为 `--not-before` 或 `--now` 二选一 | 已解决 |
| P4 | 网关探测明明 HTTP 200，流水线却判 `gateway_failed exit=3221226505` | Node 24.19/Windows 上 fetch 后 `process.exit()` 触发 libuv `UV_HANDLE_CLOSING` 断言，探测进程非零退出 | 探测脚本改为 `process.exitCode` 自然退出；流水线以探测**输出行**判定 | 已解决 |
| P5 | run 已发起，流水线的等待步立即崩溃 | 查询写了不存在的列 `verdict`（实为 `judge_verdict`） | 修正列名；增加 `--run-id` 从等待步接手已发起的 run | 已解决 |
| P6 | 接手时多发起了一条真实 run `7681dd34` | `--run-id` 分支条件写反 | 立刻 `POST /api/diagnosis/stop` 止损（并发上限 1，仍在排队、未耗预算），修正分支，回写 `state.json` | 已解决 |
| P7 | 看护进程完成时崩溃，到不了核验 | `writeFileSync` 直接传对象（同类坑第二次） | 加 `JSON.stringify` | 已解决 |
| P8 | R54 普通 run 的直播流把 4 次 `fetch_window`、6 次 `memory_search` 显示成 `bash`，核验脚本因此报 3 条假阴性 | OMP 块适配器只认纯 MCP 命令，不认"命令 + 输出搬运"（`> local://N.log 2>&1; cat … \| head -c N`），且词法器不拆词尾粘连的 `;` | `canonical.mjs` 新增 `stripOutputCapture`（只接受纯搬运语法）与粘连分号拆分；新增 2 组测试 | 已解决 |
| P9 | 单元夹具下索引行丢失 Agent 参数 | `indexLine` 依赖视图给的 `origin`，裸 `param_specs` 没有 | 工具模块用同一条规则（`describeParam`）自行回退分类 | 已解决 |
| P10 | 缺 4 个必传参数只报第 1 个 | `buildRequest` 遇到首个缺失即抛 | 先收集再一次性抛出，`details.missing` + `details.in` | 已解决（产品改进） |
| P11 | 测试台的请求头显示 `***`，预检显示 `Bearer ***` | 两处各写了一套展示逻辑 | 抽成 `presentRequest` 统一 | 已解决 |
| P12 | 控制台工具列表没有调用标准（Agent 读的数据源视图有） | `toolListView` 只放了 `params` | 增加 `agent_params/required_params/fixed/auto/body_encoding/call` | 已解决 |
| P13 | `contractToSpec` 丢 `unit` | 映射遗漏 | 补齐 `label/unit/example` | 已解决（开发期发现） |
| P14 | 模拟产线新接口首次调用即崩溃 `ERR_HTTP_HEADERS_SENT` | 处理函数把宿主 `json()` 的 `undefined` 返回值当"未处理" | 两个出口显式返回 `true` | 已解决 |
| P15 | 请求头里放中文被 fetch 拒绝 | HTTP 头只能是 ASCII | `X-Request-Reason` 改为枚举代码（`stability-check` 等） | 已解决 |
| P16 | 重新拉起的定时任务等待进程 pid 文件在、进程不在、无日志（静默退出） | 未定位（WMI 子进程偶发早退） | 重挂后正常；启动器增加 7 秒存活核实（`VERIFIED` / `LAUNCH_UNVERIFIED`） | 已缓解，原因待观察 |
| P17 | 浏览器脚本首跑 8/11 | 三处脚本口径：读了 `<ul>` 上的 testid 漏掉兄弟节点的请求头行；清空固定值后读到上一次预检；登录前的 `/api/auth/me`、`/api/harness` 401 被计为控制台错误 | 按真实 DOM 与时序修正后 11/11 | 已解决（非产品缺陷） |
| P18 | 每日网关预算在 23:00 前已用约 $90 | 当天多轮真实 run | Agent 演示与定时任务都排到 00:00 新窗口之后 | 按计划执行 |
| P19 | `r54_status.mjs`、`r54_pipeline.mjs` 等验收脚本对表名/列名的假设不准（`schedules`、`verdict`） | 脚本未经实跑 | 以 `PRAGMA table_info` 为准逐一修正 | 已解决 |
| P20 | Agent 演示首次发起被拒 `400 "At most 8 version references are allowed"`（请求体里根本没有 `references`） | `normalizeKnowledgeBinding` 的 `versionRefs(undefined)` 落进"非数组"分支却报了"最多 8 个"的误导信息；测试台可复制的诊断调用示例恰好不带 `references`（`datasetRefs` 省略时会默认 `[]`，两处不一致） | 省略 → `[]`，显式非数组 → "must be an array of { asset_id, version } objects"，超限才报 "At most N"；测试台两处调用示例显式带 `references: []`；新增单测断言 | 已解决（产品缺陷）；重启后端后实机复验 5/5（`evidence/refs-live-check.json`：省略可发起并绑定 `[]`、非数组报明确错误且不建 run） |
| P21 | 定时任务 Agent 额外花一轮推理处理"落盘目录名是 UTC 瞬时、任务问题是北京墙钟" | 预拉取目录/清单用 UTC（`20260511T160000000_…`、`…Z`），窗口用工具时区的墙钟（`2026-05-12 00:00–06:00`） | Agent 自行换算正确并用北京窗口取数；建议后续在清单/sidecar 里同时写明工具时区的墙钟窗口 | 观察项，不影响结果 |
| P22 | 直播流里 Agent 一条 bash 串行执行的两个 `fetch_window` 只记成 1 条 `bash`（同轮另有 1 条独立的语义调用）；两条 `memory_search` 同理（事件流 0 条、审计表 2 条） | 块适配器一条命令只归一个语义调用（与遗留 1 同一边界） | 取证以审计表为准：核验脚本的"取了哪些源"与"是否检索记忆"改为审计表裁定（事件流计数仅作信息）；本轮实为 3 次 agent 取数、2 次 agent 检索，全部成功 | 已知边界（产品行为有意保守） |
| P23 | 定时任务核验脚本在流水线内崩溃（`summary:null`），手工重跑 19/21 | `schedKey = SCHED_KEYS[tag] \|\| --key` 让标签默认值 `schedule` 覆盖了 `--key schedule_normal`，状态里没有该键；且报告覆盖检查把控制台问题才要求的"四 API / 节点语义 / preview"章节套到定时问题上 | 显式 `--key` 优先；定时/无人值守问题只要求协议规定章节（产品/测试、记忆对照、推断纪律）；`process.exit` → `process.exitCode` | 已解决（验收脚本缺陷） |
| P24 | 演示核验首跑 15/18，3 条"产线侧收参"FAIL 报 `logged:0`（日志里明明有） | 模拟产线 `agent_param_log` 有 `MAX_LOG=40` 封顶；发起时日志已满 40 条，`slice(plantBefore=40)` 恒为空——按条数做 before/after 对比在日志满后**静默失效** | 核验改为按 `startedAt` 时间过滤（`agent-demo-plant-recheck.json` 3/3，实际 18/18）；凡对有界日志做差集的验收脚本都用时间/内容过滤，不用条数 | 已解决（验收脚本缺陷） |

## 5. 遗留与建议

1. 适配器对"`| python -c …`、`| jq`"等接了其他程序的命令仍保守地记为 bash（这是有意的安全边界）；这类调用的取证以审计表为准。
2. 模拟产线两个新接口是演示/验收用的确定性派生视图（工段分摊权重为固定假设），不代表真实产线的缺陷分段数据。
3. `section`/`defect` 这类可选 Agent 参数不会触发"必须有说明"的强制规则，建议登记时仍填写说明与示例值。
4. 长驻验收进程依赖 WMI 拉起；P16 的偶发早退若再现，可改为计划任务方式启动。

## 6. 复现

```bash
# 环境（会话树之外，续接会话不受影响）
node .runtime/acceptance/round55-calling-standard-20261227/scripts/r55_launch.mjs plant backend frontend
# 模拟产线直测 / 控制台 API 矩阵 / 浏览器实测
node .runtime/acceptance/round55-calling-standard-20261227/scripts/r55_plant_smoke.mjs
node .runtime/acceptance/round55-calling-standard-20261227/scripts/r55_tools.mjs
node .runtime/acceptance/round55-calling-standard-20261227/scripts/r55_browser.mjs
# 真实 Agent 演示（等预算窗口）
node .runtime/acceptance/round55-calling-standard-20261227/scripts/r55_launch.mjs job-agent_demo --not-before 00:01
# 全量回归
bash .runtime/acceptance/round55-calling-standard-20261227/scripts/r55_regress.sh
```
