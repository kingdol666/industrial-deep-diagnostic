# Round 50 实机验收报告：乐凯四类在线 API 标准、产线绑定与 Agent 自主取数诊断（2026-12-25）

- 目标：给出可被 Agent 理解的在线 API 接入标准（输入/输出/描述/节点物理含义/产线会话绑定），以真实乐凯数据实现四类基础 API（产品型号、节点物理含义映射、连续过程数据、测试性能），绑定到产线并启动真实 OMP 诊断，验证 Agent 能按需求取数并分析。
- 结论：**设计、配置、实机取数、诊断与复测全部通过**。
  - 四类 API 已注册到独立产线 `乐凯 FW3 线（四API在线接入实机）`（line_id `eaae2d73-f5dd-4443-b711-491f49cf028b`），契约测试 **17/17**，线默认绑定测试 **6/6**。
  - 真实 OMP 诊断运行 `bb48b561`（Auto 路由 → `stability-report` / `industrial-line-stability-report`，OMP 19.8.4 + `ustc/qwen-flash`）完成：Agent 实际调用 `idd_linedata.list_sources` 1 次 + `idd_linedata.fetch_window` 5 次（4 次成功取齐四类 API，1 次节点映射带 `range` 被 `LINEAPI_RANGE_INVALID` 拒绝后按 hint 自纠重试成功），所有数据落在本 run `00_input/data/`，输出报告包含“在线 API 数据与物理含义对照”章节；运行校验 **20/20**。
  - 稳定性结果：**65.7 分 / C 级（波动）**，44 参数全部入评，20 条 high 发现，3572 个 SPC 违规剧集、19 项显著漂移；报告正确完成 44/44 列 `virtual_id` 对齐，并把 FP41 批次（H2652605，film_points=5667）与 PG32B 过程窗口的边界关系说清（该批次大部分在过程窗口之前，未越界归因）。
  - 回归：后端全套 **809/809**，Auto router **61/61**，skill-design failures=0，doc-numbers OK，skill 镜像 654 文件一致。
- 设计与契约文档：`docs/online-api-standard.md`
- 证据目录：`.runtime/acceptance/round50-lekai-four-api-20261225/`

---

## 1. 在线 API 设计标准（回答“怎么设计、传什么、返回什么”）

### 1.1 契约形状（`line-api-contract/1.0`）

| 区块 | 字段 | 作用 |
|---|---|---|
| 身份/描述 | `tool_id`、`name`、`description`、`enabled`、`line_id` | `description` 面向 Agent：说明何时调用、参数、返回字段与单位；`tool_id == source_id` |
| 请求 | `request.method`（GET/POST）、`url`、`auth`、`headers`、`body.encoding`（json/form/none） | 仅 http/https；凭据仅 `env:LINE_API_*`；出站地址按 `allow_hosts` 白名单校验 |
| 输入参数 | `params[]`: `name/in/type/required/default/template/format/options/max_length/description` | 类型 string/number/boolean/datetime/enum；位置 query/body/path/header；Agent 只能传声明过的参数 |
| 时间窗 | `time_range: {start_param, end_param, default_hours}` | 起止参数为 datetime + `{{start}}/{{end}}` 模板；Agent 用 `range:{start,end}` 或 `{hours}`；≤720h |
| 返回处理 | `response.kind`（csv_file/json_records/json_columns/file_url/raw/auto）、`encoding`、`delimiter`、`header_row`、`skip_footer_rows`、`success_path`、`message_path`、`records_path`、`url_path`、`time_column`、`time_format`、`column_map`、`max_bytes`、`timeout_ms` | 统一归一化为 UTF-8 CSV 数据集；JSON 推荐信封 `{ok,message,data:[...],meta}`（`records_path=data`, `success_path=ok`） |
| 数据集语义 | `dataset.profile`（window/table）、`sample_interval_s`、`strict_cadence`、`min_rows`、`max_missing_ratio`、`timezone`、`units`、`spec_limits`、`weights`、`default_intent`、`product` | window 做窗口/节拍/缺失率校验；table 做表头/行宽校验；`Asia/Shanghai` |

### 1.2 输入/输出标准

- 输入：所有时间窗用北京时间 `YYYY-MM-DD HH:mm:ss`（契约内 datetime，自动转 epoch 再按 format 渲染）；业务过滤参数用 typed params + 中文 `description`；无任意 URL、无密钥参数。
- 输出：
  - JSON 记录类上游返回标准信封，如 `{ "ok": true, "message": "", "data": [ ... ], "meta": { ... } }`；系统转为 CSV 并保留列名；
  - 时间序列类上游返回 UTF-8 CSV（`time` + 测点列），契约声明 `time_column/time_format/timezone/sample_interval_s/min_rows`，系统做窗口归一化与校验并写 `report_context.json`/`manifest.json`；
  - Agent 拿到的是 `data_path`（本 run `00_input/data/` 下 CSV）+ `column_names` + `rows` + `validation`，绝不把整表粘进 prompt。

### 1.3 节点 id 与物理含义：必须单独提供“映射 API”

回答“是否应该获取节点 id 与真实物理设备节点含义描述、物理和虚拟 id 怎么获取”：**必须**，且应作为一张独立的 `table` API：

- `node_id`：物理/逻辑设备测点节点 id（如 `FW3-MD-Z001`、`FW3-MD-ROLL-01-SPEED`、`FW3-FILTER-MF-P-BEFORE`、`FW3-QA-FILM-POINTS`）。
- `virtual_id`：虚拟 SCADA 位号/数据列名（如 `MD_TH001@PV`、`W1C40@PV1`、`W1C81@PV1`、`F_PS002@PV1`、`film_points`），**与数据列逐字一致**，Agent 按此 join。
- 其它：`node_name`、`node_kind`（process_measurement/quality_test/batch_metadata/derived_metric/time_axis）、`device_id/device_name`、`stage_code/stage_name`、`physical_meaning`、`unit`、`unit_confidence`、`signal_role`、`meaning_confidence`、`meaning_source`、`source_label`/`assumption`/`normal_range_*`。
- 真实工厂获取方式（按优先级合成）：设备台账/资产树 → DCS/SCADA/Historian 位号表（tag_code → 工程单位/量程/中文名）→ MES 批次系统（牌号/批次/计米）→ 工艺本体/知识库。无法确认的必须标 `INFERRED` 并写 `assumption`，禁止猜单位/含义。

### 1.4 产品型号 API 与测试性能 API 都是必要的

- **产品型号 API**：时间 → `start_time,end_time,product_model`；用于识别换型/换批、按牌号分层、避免跨配方把缺陷归因到错误的过程窗口。
- **测试性能 API**：时间 → `batch_id,start_time,end_time,product_model,meters,film_points,oligomer,dust,bubbles,melt_spots`；用于把质量/缺陷读数与过程窗口、产品型号对齐；指标含义由节点映射 API 统一解释。

### 1.5 自定义输入输出 + 产线/会话绑定

**可以且推荐**：契约已支持自定义 typed 输入、JSON/CSV 输出适配、列映射、单位/规格、时间窗、描述；工具按 `line_id` 绑定产线：

- 所有 `lineId` 诊断/续聊/定时任务自动继承本线工具（系统提示词索引 + `idd_linedata` 工具只列出本条线启用源）；
- 只传 `lineId` 且未指定本地数据/显式源时：`auto_default=true` 的工具（当前仅连续过程 API）作为默认订阅自动预拉取；`table` 工具保持按需由 Agent `fetch_window` 取；
- 显式 `sourceId/sourceIds/sources`（子集）或本地 `dataPath/folderPath` 覆盖线默认；前端支持任务级开关；
- 每次取数写 `line_api_calls` 审计（`run_id`、参数脱敏、行数、sha256）。

---

## 2. 乐凯四类基础 API 实机配置

模拟产线服务 `lekai-plant-serve-v3.mjs`（端口 55395，Bearer `env:LINE_API_LEKAI_TOKEN`），保留旧 trend/temp/drive 接口，新增四个端点；真实数据：`merged_process_data_full.csv`（25,921 行 ×44 测点，30s，2026-05-04 15:00~05-13 15:00）、`aligned_multidefect.csv`（149 批次）、`ontology.json` + `parameter_mapping.json`。

| tool_id | 端点 | 参数 | 输出 | profile / auto_default |
|---|---|---|---|---|
| `lekai_fw3_products` | `POST /api/v1/fw3/products/query` | body `start_time,end_time`（datetime，北京时间） | JSON records：`start_time,end_time,product_model`；6h 窗口返回 6 条（FP41 + PG32B×5） | table / 否 |
| `lekai_fw3_nodes_mapping` | `GET /api/v1/fw3/nodes/mapping` | 无 | JSON records：55 条（时间轴 1 + 过程 44 + 质量 5 + 批次 5），含 `virtual_id/physical_meaning/unit/unit_confidence/meaning_confidence/meaning_source` | table / 否 |
| `lekai_fw3_mdo_process` | `POST /api/v1/fw3/process/query` | body `start_time,end_time` | UTF-8 CSV：`time` + 44 真实 SCADA 列；6h → 721 行 ×45 列（真实时间戳切片） | window / **是** |
| `lekai_fw3_test_performance` | `POST /api/v1/fw3/test-performance/query` | body `start_time,end_time` | JSON records：`batch_id,start_time,end_time,product_model,meters,film_points,oligomer,dust,bubbles,melt_spots`；6h → 6 批次 | table / 否 |

实测（`evidence/setup.json` **17/17**）：
- 四个工具创建成功并绑定到 `eaae2d73-f5dd-4443-b711-491f49cf028b`；只有 `lekai_fw3_mdo_process` 的 `auto_default=true`；
- `/test` 直接调用：process 721 行×45 列，products 6 行（列恰好 `start_time,end_time,product_model`），nodes 55 行（含 physical_meaning 等），test-performance 6 行（含 FP41 批次 film_points=5667）；
- 反向窗口被 `LINEAPI_RANGE_INVALID` 类型化拒绝（含 retryable/hint）；令牌环境变量已解析且元数据不含密钥。

线绑定默认行为（`evidence/binding-check.json` **6/6**）：只传 `lineId` + `sourceRange` 的 mock run 只自动预拉 `lekai_fw3_mdo_process`（721 行 bundle），写入 1 条 `prepull` 审计并回填 run_id；其余三个 table API 不预拉，留给 Agent 按需取。

---

## 3. 真实 OMP 诊断运行与 Agent 自主取数验证

### 3.1 运行 `bb48b561`（主验证）

- 启动参数：`POST /api/diagnosis/start { lineId, harness:'omp', analysisIntent:'auto', sourceRange:{start:'2026-05-08 00:00:00', end:'2026-05-08 06:00:00'}, sceneName:'r50_four_api_lekai', knowledgePolicy:disabled }` + `/execute`。
- 时间：2026-12-25 10:35:31 → 10:43:18 UTC（约 7 分 47 秒），状态 `completed`。
- Auto 路由：`stability-report` / `industrial-line-stability-report`（high，score 12；`auto_route_decision.json` 门禁 PASS）。
- Agent 实际工具调用（来自事件流）：
  - `idd_linedata.list_sources` ×1；
  - `idd_linedata.fetch_window` ×5：`lekai_fw3_mdo_process`（range 6h）、`lekai_fw3_products`（range）、`lekai_fw3_test_performance`（range）、`lekai_fw3_nodes_mapping` 两次（第一次误带 `range` 被 `LINEAPI_RANGE_INVALID` 拒绝，按 hint 去掉 range 重试成功）。
- 审计 `line_api_calls`：1 条 prepull（process 721 行，回填 run_id）+ 5 条 Agent 调用（4 ok：process 721 / nodes 55 / products 6 / test 6；1 条 nodes 失败 `LINEAPI_RANGE_INVALID`）；参数中 Authorization 全部脱敏为 `***`，无密钥泄漏。
- 落地文件（`workspace/diagnostic-runs/202612251035318_iddline_bb48b561/00_input/data/`）：4 个 CSV + manifest；其中节点映射 55 行、产品 6 行、测试 6 行、过程 721 行×45 列。

### 3.2 Agent 分析结果（报告与稳定性工件）

- 稳定性：**65.7 分 / C 级（波动）**；44 参数入评，20 条 high 发现，3572 个 SPC 违规剧集，19 项显著漂移；`line_report/stability_report.json` + `line_stability_report.html` + `line_stability_report.md` 齐全。
- 节点映射：44/44 过程列通过 `virtual_id` 全部匹配，无缺失/臆造；`meaning_confidence` HIGH 37 / MEDIUM 7；报告正确把 W1C40 解释为 1# 纵拉辊线速度、W1C7C–8D 为 18 辊扭矩、W1C00/01 为主/辅挤出机螺杆转速、F_PS002/003/005/006 为主/辅过滤器前/后熔体压力，并保留 `m/min / N·m / rpm / MPa（推断）`、`推断` 与符号约定未声明的限定。
- 产品/测试对齐：产品 API 返回 FP41（05-07 23:00–05-08 00:39）→ PG32B（00:16 起 5 段）；测试 API 返回 6 批次，FP41 批次 H2652605 film_points=5667、oligomer=493、dust=36、bubbles=38，PG32B 各批 film_points=3–12。报告指出 FP41 批次大部分在过程窗口之前，避免把高缺陷越界归因给本窗 PG32B 过程参数；同时把 W1C81@PV1（6# 纵拉辊扭矩）00:00–00:40 爬升与换型记录窗口列为时间相关线索，明确“统计共变 ≠ 因果”。
- 报告中新增章节“在线 API 数据与物理含义对照”，列出 4 个 API、`request.range`、文件路径、节点映射要点、产品分段与测试读数；无旧的“工位1 涂布通道”语义冲突。

### 3.3 第一轮真实运行发现并修复的设计缺陷

第一次真实运行 `f381598d`（8 分 46 秒）同样完成四 API 取数与分析，但 Agent 在报告里发现：节点映射 API 基于旧 `data/lekai-stability-job/ontology.json`（2026-10-21）把 W1C 标为“工位1 涂布/冷却通道”、F_PS 标为“前段供料/加压回路”，与当前本体库 v9/`parameter_mapping.json`（XLSX 标签 + 实测核对：W1C = MDO 辊线速度/18 辊扭矩/挤出机转速；F_PS = 主/辅过滤器熔体压力）不一致，并在报告中如实披露分歧。

修复：`lekai-plant-serve-v3.mjs` 的节点映射改为以 `data/lekaiData/parameter_mapping.json` 为准（保留 MD_TH 本体详细语义），新增 `unit_confidence`、`source_label`、`FW3-MD-ROLL-*-SPEED/TORQUE`、`FW3-FILTER-*` 等节点 id；重启模拟产线后重新执行真实运行 `bb48b561`，报告不再有语义冲突，44/44 对齐且所有推断标注保留。

---

## 4. 本轮完善的系统能力

1. **`idd_linedata` 取数预算 3 → 8 次/attempt**：四类 API + 多次时间窗/纠错重试不再被旧上限卡住；`list_sources`/prompt/docs/测试同步。
2. **OMP 工具目录打印精确 shell 命令**（`app/backend/src/tools/registry.mjs`）：OMP 本轮真实调用成功（`idd_linedata.list_sources` / `fetch_window`），目录现在逐工具展示 `mcp__<module>_<tool>`，避免模型猜测命令名。
3. **Agent 取数与物理含义指引**：`line-data.mjs` prompt 与 `industrial-line-stability-report` / `industrial-analysis-auto` / `industrial-watch-dispatch` 协议补充：先 `list_sources`、按需 `fetch_window`、节点表按 `virtual_id` join、引用 `physical_meaning/unit/meaning_confidence`、不得臆造；同步 `.agents`/`.hermes` 镜像。
4. **标准文档**：`docs/online-api-standard.md`（标准 + 物理/虚拟映射 + 四个乐凯 API 契约 + Agent 流程 + 安全边界）。

---

## 5. 测试与证据

| 项目 | 结果 |
|---|---|
| 后端全套（串行 `--test-concurrency=1`，`IDD_TEST_PORT=3971`） | **809/809 pass** |
| 线 API / Agent 工具专项（tool-registry/line-data/line-api-agent-tools） | **22/22 pass** |
| Auto router | **61/61 pass** |
| skill-design / doc-numbers / 镜像 check | failures=0 / OK / 654 files identical |
| 契约配置与 `/test` 验证 | **17/17**（`evidence/setup.json`） |
| 线默认绑定验证 | **6/6**（`evidence/binding-check.json`） |
| 真实运行校验 | **20/20**（`evidence/run-verify.json`） |

证据文件（`.runtime/acceptance/round50-lekai-four-api-20261225/`）：
- `scripts/lekai-plant-serve-v3.mjs`、`scripts/r50_setup.mjs`、`scripts/r50_binding_check.mjs`、`scripts/r50_start_run.mjs`、`scripts/r50_wait_run.mjs`、`scripts/r50_verify_run.mjs`
- `evidence/setup.json`、`evidence/binding-check.json`、`evidence/run-verify.json`
- `logs/backend-full-serial.log`、`logs/plant-55395.out.log`、`runtime/state.json`、`runtime/wait-last.json`
- `report/report.md`（运行报告副本）

关键产物：
- 运行目录 `workspace/diagnostic-runs/202612251035318_iddline_bb48b561/`（`report.md` 10.8KB + `line_report/` + `00_input/data/` 四类 API CSV）
- 默认输入 bundle `data/ingest-lekai_fw3_mdo_process-u1/c_2a966d5a5d6a4191a33f/`
- 产线 `eaae2d73-f5dd-4443-b711-491f49cf028b` 绑定四个工具：`lekai_fw3_mdo_process` / `lekai_fw3_products` / `lekai_fw3_nodes_mapping` / `lekai_fw3_test_performance`

---

## 6. 边界与后续建议

1. `POST` 契约参数为扁平 body；真实工厂若有嵌套 JSON body，建议拆平或增加聚合 API。
2. `table` profile 不支持增量水位；当前产品/测试/节点 API 均为按需取数，不用于定时增量。
3. 本轮物理含义中 W1C/F_PS 的单位和扭矩符号约定仍为 `INFERRED`（来自 parameter_mapping 声明）；建议生产接入时补充厂家位号表/工程单位表并由人确认后提升为 `KNOWN`。
4. 本轮系统代码与 skill/文档改动已保存到工作区（未提交，用户未要求本轮提交）；如需入库可按上一轮流程提交推送。
