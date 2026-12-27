# Round 50 API 逐个检查报告：参数、返回、Agent 调用与设计评估（2026-12-25）

检查方式：读取已注册的 4 个工具契约（`GET /api/lines/:lineId/api-tools/:toolId`）+ 直接调用模拟真实产线 API（`http://127.0.0.1:55405`）+ 通过系统契约 `/test` 端点调用 + 真实 OMP run `bb48b561` 的 Agent 工具事件核对。

原始证据：`.runtime/acceptance/round50-lekai-four-api-20261225/evidence/api-inspection.json`

---

## 1. 四个 API 的参数与返回（实际调用结果）

统一约定：时间窗参数均为 body `start_time` / `end_time`，类型 `datetime`，格式 `YYYY-MM-DD HH:mm:ss`（北京时间），由契约 `time_range` 自动映射 `{{start}}`/`{{end}}`；Agent 用 `range: { start, end }` 传入，也可直接在 `params` 填写。示例窗口：`2026-05-08 00:00:00` → `2026-05-08 06:00:00`。

### 1.1 `lekai_fw3_products` — 指定时间段产品型号

- 方法/端点：`POST /api/v1/fw3/products/query`
- 必需/可选参数：`start_time`（datetime，北京时间，含）、`end_time`（datetime，北京时间，含）；无其他参数。
- 直接调用请求：

```json
{ "start_time": "2026-05-08 00:00:00", "end_time": "2026-05-08 06:00:00" }
```

- 直接调用返回（真实结果，JSON 信封）：

```json
{
  "ok": true,
  "message": "",
  "data": [
    { "start_time": "2026-05-07 23:00:00", "end_time": "2026-05-08 00:39:00", "product_model": "FP41" },
    { "start_time": "2026-05-08 00:16:00", "end_time": "2026-05-08 01:00:00", "product_model": "PG32B" },
    { "start_time": "2026-05-08 01:00:00", "end_time": "2026-05-08 02:24:00", "product_model": "PG32B" },
    { "start_time": "2026-05-08 02:24:00", "end_time": "2026-05-08 03:48:00", "product_model": "PG32B" },
    { "start_time": "2026-05-08 03:48:00", "end_time": "2026-05-08 05:13:00", "product_model": "PG32B" },
    { "start_time": "2026-05-08 05:13:00", "end_time": "2026-05-08 06:38:00", "product_model": "PG32B" }
  ],
  "meta": { "count": 6, "range": { "start_time": "2026-05-08 00:00:00", "end_time": "2026-05-08 06:00:00" } }
}
```

- 系统 `/test` 归一化：6 行 × 3 列，列名严格为 `start_time, end_time, product_model`；`profile=table`、`auto_default=false`。
- 口径：按批次时间窗与查询区间**有重叠**即返回（所以 05-07 23:00–05-08 00:39 的 FP41 批次会被返回），按 `start_time` 排序，型号去除尾部空格。注意：本 API 按需求只返回三段字段；`batch_id` 在测试性能 API 中提供。

### 1.2 `lekai_fw3_nodes_mapping` — 全部节点与物理含义映射

- 方法/端点：`GET /api/v1/fw3/nodes/mapping`
- 参数：**无**。
- 直接调用返回（JSON 信封）：`data` 55 条；19 个字段：
  `node_id, virtual_id, node_name, node_kind, device_id, device_name, stage_code, stage_name, physical_meaning, unit, signal_role, meaning_confidence, meaning_source, unit_confidence, normal_range_min, normal_range_max, normal_range_kind, source_label, assumption`
- 实际分布：`time_axis` 1、`process_measurement` 44、`quality_test` 5、`batch_metadata` 4、`derived_metric` 1（meters）；`meaning_confidence` HIGH 45 / MEDIUM 10。
- 样例（真实返回）：

| virtual_id | node_id | device / stage | physical_meaning | unit / unit_confidence | meaning_confidence |
|---|---|---|---|---|---|
| `MD_TH001@PV` | `FW3-MD-Z001` | MD / S2_MD_PREHEAT | 纵拉预热区 1 区温度（≈PET Tg 75°C，链段开始解冻） | °C / HIGH | HIGH |
| `W1C40@PV1` | `FW3-MD-ROLL-01-SPEED` | MD / S3_MD_STRETCH | 1#纵拉辊线速度 (拉伸入口速度/慢辊) | m/min（推断）/ INFERRED | HIGH |
| `W1C81@PV1` | `FW3-MD-ROLL-06-TORQUE` | MD / S3_MD_STRETCH | 6#纵拉辊扭矩 (拉伸起始) | N·m（推断；符号约定未声明）/ INFERRED | HIGH |
| `F_PS002@PV1` | `FW3-FILTER-MF-P-BEFORE` | FILTER / S1_EXTRUSION_CASTING | 主过滤器前熔体压力 (MF-P-BEFORE) | MPa（推断）/ INFERRED | HIGH |
| `film_points` | `FW3-QA-FILM-POINTS` | QA / S7_QUALITY_TEST | 膜内点类缺陷计数（CCD 点子统计，批次内累计） | count/batch / HIGH | MEDIUM |
| `product_model` | `FW3-PRODUCT-MODEL` | MES / S8_PRODUCTION_LOG | 产品牌号（9 水平；决定配方设定值与缺陷基线） | code / HIGH | HIGH |

- 系统 `/test`：55 行 × 19 列；`profile=table`、`auto_default=false`。

### 1.3 `lekai_fw3_mdo_process` — 指定时间段连续生产过程数据

- 方法/端点：`POST /api/v1/fw3/process/query`
- 参数：`start_time`（datetime，北京时间，含）、`end_time`（datetime，北京时间，含）；无其他参数。
- 直接调用返回：UTF-8 CSV，首行表头 45 列（`time` + 44 个真实 SCADA 列）；6h 窗口 **721 行数据**（30s 等间隔），首行时间 `2026-05-08 00:00:00`、末行 `2026-05-08 06:00:00`。
- 44 个工艺参数（与源数据 `merged_process_data_full.csv` 全部数值列一一对应，无缺失）：

| 分组 | 数量 | 列名 |
|---|---:|---|
| MDO 辊温 | 18 | `MD_TH001@PV` … `MD_TH018@PV`（预热 1–5 / 拉伸 6–11 / 冷却 12–18） |
| 线速度/扭矩/挤出机转速 | 22 | `W1C40@PV1, W1C7C@PV1–W1C7F@PV1, W1C80@PV1–W1C86@PV1, W1C4B@PV1, W1C87@PV1–W1C8D@PV1, W1C00@PV1, W1C01@PV1` |
| 熔体压力回路 | 4 | `F_PS002@PV1, F_PS003@PV1, F_PS005@PV1, F_PS006@PV1` |

- 样例首行：`2026-05-08 00:00:00,75.5176544189453,75.2723236083984,76.4173431396484,...`
- 系统 `/test`：721 行 × 45 列；`time_range` 归一化为 UTC `2026-05-07T16:00:00.000Z ~ 2026-05-07T22:00:00.000Z`；`preview` 5 行×20 列；`profile=window`、`auto_default=true`。落地时 `time` 列规范化为 UTC ISO。

### 1.4 `lekai_fw3_test_performance` — 指定时间段测试性能/缺陷数据

- 方法/端点：`POST /api/v1/fw3/test-performance/query`
- 参数：`start_time`（datetime，北京时间，含）、`end_time`（datetime，北京时间，含）。
- 直接调用返回（JSON 信封）：6 批次 × 10 字段：

| batch_id | start_time | end_time | product_model | meters | film_points | oligomer | dust | bubbles | melt_spots |
|---|---|---|---|---:|---:|---:|---:|---:|---:|
| H2652605 | 2026-05-07 23:00:00 | 2026-05-08 00:39:00 | FP41 | 6326 | 5667 | 493 | 36 | 38 | 2 |
| H2652630 | 2026-05-08 00:16:00 | 2026-05-08 01:00:00 | PG32B | 2144 | 5 | 2 | 9 | 1 | 0 |
| H2652631 | 2026-05-08 01:00:00 | 2026-05-08 02:24:00 | PG32B | 4231 | 9 | 5 | 10 | 9 | 1 |
| H2652632 | 2026-05-08 02:24:00 | 2026-05-08 03:48:00 | PG32B | 4231 | 12 | 8 | 7 | 7 | 2 |
| H2652633 | 2026-05-08 03:48:00 | 2026-05-08 05:13:00 | PG32B | 4231 | 3 | 6 | 9 | 4 | 5 |
| H2652634 | 2026-05-08 05:13:00 | 2026-05-08 06:38:00 | PG32B | 4231 | 5 | 4 | 6 | 11 | 0 |

- 系统 `/test`：6 行 × 10 列；`profile=table`、`auto_default=false`。字段物理含义全部在节点映射 API 中有对应行。

---

## 2. Agent 如何调用工具获取数据

1. 运行提示词中的 Native Tool Catalog（OMP 下逐工具打印精确 shell 命令）包含 `idd_linedata` 三个工具：
   - `mcp__idd_linedata_list_sources`（无参）：列出本线启用源、typed params、returns、time_range、max_fetches（8）；
   - `mcp__idd_linedata_fetch_window`（`source_id`、可选 `params`、可选 `range:{start,end}|{hours}`）：拉取并落在本 run 的 `00_input/data/`，返回 `data_path`、`column_names`、`rows`、`request.range`、`validation`、`manifest_path`、`sha256` 等；
   - `mcp__idd_linedata_stage_to_run`（`data_path`）：仅值守快筛需要固定名时复制为 `00_input/watch_window.csv`。
   Claude harness 直接以原生工具名 `list_sources` / `fetch_window` / `stage_to_run` 调用；OMP 通过 bash 执行 `mcp__idd_linedata_* -j '<json>'`，适配器归一为语义 `tool_use`。
2. 真实 run `bb48b561` 的实际调用链：
   - `idd_linedata.list_sources` ×1（拿到 4 个源的参数/返回/时间窗说明）
   - `idd_linedata.fetch_window` ×5：
     - `lekai_fw3_mdo_process` + `range 2026-05-08 00:00:00~06:00:00` → 721 行 × 45 列；
     - `lekai_fw3_products` + 同 range → 6 行 × 3 列；
     - `lekai_fw3_test_performance` + 同 range → 6 行 × 10 列；
     - `lekai_fw3_nodes_mapping` 第一次误带 `range` 被拒绝 `LINEAPI_RANGE_INVALID`（“该工具没有声明 time_range，请直接给出参数值（不支持 range）”），去掉 range 重试成功 → 55 行 × 19 列。
3. Agent 侧得到的不是一个完整 JSON 表，而是：契约信封 + 落在 run 目录的 CSV `data_path` + `column_names` + 行数；Agent 用读取/命令行工具读 `data_path`（R50 报告实际读取了 4 个文件），再用节点映射表的 `virtual_id` 对齐过程列，引用 `physical_meaning/unit/unit_confidence/meaning_confidence` 解释含义。取数调用全部写 `line_api_calls` 审计（`purpose=agent`、回填 `run_id`、Authorization 脱敏为 `***`）。

---

## 3. 这套 API 设计是否合理？

**总体合理，属于面向 Agent 的“契约驱动命名数据源”设计**：

- 优点：
  1. 命名 `source_id` + 契约：参数、时间窗、返回类型、列映射、单位、时区都在契约里，Agent 不拼 URL、不接触密钥；审计/隔离/缓存/限流都在引擎层统一处理。
  2. 两类数据角色清晰：window（时间序列主数据，校验节拍/行数/缺失）+ table（目录/映射/批次/测试表）；JSON 记录与 CSV 统一归一化成 CSV，天然适配分析 skill。
  3. 节点物理含义独立成 API，`virtual_id` 可直接 join 数据列，`meaning_confidence`/`unit_confidence`/`source_label` 显式区分“已核实含义”和“推断单位/关系”，避免 Agent 猜列义。
  4. 线绑定 + 自动默认 + Agent 按需：默认主过程数据自动预拉，其余上下文 API 由 Agent 按问题时间窗自己取；预算、重试 hint、落地目录、审计都实测有效。
  5. 错误类型化且可自纠（真实 run 已通过 range 错误自纠验证）。

- 可继续改进的点（不影响当前链路）：
  1. `fetch_window` 返回完整落地 CSV 路径和列名，但不带预览行（`/test` 才有 `preview`）；对节点映射这种小表，Agent 还需读文件（当前已成功）。可在 `fetch_window` 结果增加 `preview`（前 5 行）提升可理解性。
  2. 无时间窗的 `nodes_mapping` 传 `range` 当前直接报 `LINEAPI_RANGE_INVALID`；这是“拒绝而非忽略”的严格设计，可考虑对无 `time_range` 的 table 工具忽略 `range` 并附 warning，降低模型调用摩擦。
  3. 过程 CSV 落地后 `time` 规范化为 UTC ISO，而产品/测试表的时间字段仍为北京时间本地字符串；跨 API 对齐时 Agent 需注意时区（本轮报告已正确处理），建议未来在 JSON 表同时输出 UTC ISO 或统一 `timezone` 标注。
  4. 产品 API 按需求只返回 `start_time/end_time/product_model`，不含 `batch_id`；如业务需要批次级联动，可从测试 API 取 `batch_id`，或给产品 API 增加可选 `batch_id` 字段（当前保持需求原样）。
  5. 当前四个 API 覆盖的是现有乐凯核心数据（44 路 SCADA + 149 批次 5 缺陷指标 + 节点/批次映射）；仓库中其他原始表（如 `MD_torque.xlsx`/`MD_tempture.xlsx`/`EX.xlsx`/主控参数查询表）尚未作为独立 API 暴露。如生产“所有数据”还包含这些/更多设备性能监测通道，应新增对应 API 并补充到节点映射，而不是把未知列硬塞进现有 API。
  6. 多源组合目前支持诊断启动/外部 analyze（`sources` → `c_<hex>/`）；单条 schedule 仍只绑定一个 `sourceId`（多源 schedule 属 Phase 2）。

---

## 4. 是否包含你要求的各项功能

| 需求 | 是否覆盖 | 说明 |
|---|---|---|
| 指定时间段内的产品型号 | ✅ | `lekai_fw3_products`，按时间重叠返回 `start_time,end_time,product_model`；示例返回 FP41→PG32B 6 条 |
| 一段时间内的所有数据 | ✅（当前数据集） | `lekai_fw3_mdo_process` 按真实时间戳切片返回该窗口全部 721 行×45 列；配合 products/nodes/test 覆盖当前乐凯数据的四类在线数据。若“所有数据”指仓库其余原始工作簿/未接入测点，需要新增 API |
| 所有工艺参数相关数据 | ✅（当前 44 路） | 45 列 = time + 44 工艺量：18 路 MD_TH 温度 + 22 路 W1C（线速度/辊扭矩/挤出机转速）+ 4 路 F_PS 熔体压力；与节点映射 44/44 对齐，无缺失 |
| 性能监测数据 | ✅（批次质量/缺陷测试性能） | `lekai_fw3_test_performance` 返回 6 批次 × 5 缺陷指标 + meters + 型号/起止时间；若指**连续实时设备性能监测**（振动/能耗/设备状态等）则当前数据与 API 未包含，需新增数据源 |
| 所有参数和物理含义获取 | ✅ | `lekai_fw3_nodes_mapping` 55 条：1 时间轴 + 44 过程测点 + 5 质量指标 + 4 批次元数据 + 1 derived（meters）；含物理含义、单位、单位置信度、语义置信度、来源、假设、观测范围；W1C/F_PS 已用 `parameter_mapping.json` 修正为 MDO 辊速度/扭矩/挤出机转速 & 主/辅过滤器压力 |

---

## 5. 证据索引

- `evidence/api-inspection.json`：4 个 API 直接调用返回 + 系统 `/test` 返回 + 完整契约参数
- `evidence/setup.json`（17/17）、`evidence/binding-check.json`（6/6）、`evidence/run-verify.json`（20/20）
- `evidence/workflow-smoke.json`（13/13：多源预拉取 + 定时任务）
- 真实运行 `workspace/diagnostic-runs/202612251035318_iddline_bb48b561/`
