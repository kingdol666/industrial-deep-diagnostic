# 在线产线 API 接入标准（Agent 可理解的四类基础 API）

本文给出工业深度诊断系统（IDD）在线接入生产数据的推荐标准，并以乐凯 FW3 线 MDO 纵拉段的真实数据为例，给出四类基本 API（产品型号、节点物理含义映射、连续过程数据、测试性能数据）的契约、绑定方式与 Agent 使用流程。

核心原则：**人只配置命名 API 工具，Agent 只按工具契约取数；任何数据都必须能在本 run 内落地、审计、按产线与会话隔离，并且 Agent 能从返回的节点映射中读懂每一列的物理含义。**

---

## 1. 总体设计：两层发现 + 三类数据角色

### 1.1 两层发现

1. **静态层（线绑定目录）**：每个在线 API 注册为一条命名工具，绑定到不可变 `line_id`。同一产线的诊断/对话/定时任务自动继承这些工具；模型看到的只是工具名、参数、返回描述，永远看不到 URL 和密钥。
2. **动态层（Agent 按需取数）**：`claude` / `omp` 运行中通过原生工具模块 `idd_linedata` 调用：
   - `list_sources` — 读取本线所有启用工具的 `description`、`returns`、`params`（类型/位置/必填/默认/选项/说明）与 `time_range`；
   - `fetch_window(source_id, params?, range?)` — 按契约拉取指定参数/时间窗，数据落在本次 run 的 `00_input/data/`，返回 `data_path`、`column_names`、`rows`、`preview`（前 5 行×前 20 列）、`validation`、`sha256` 等；
   - `stage_to_run(data_path)` — 需要固定名 `00_input/watch_window.csv` 的值守快筛才使用；普通诊断直接读 `data_path`。
   - 每次执行尝试最多 **8 次** `fetch_window`（足以覆盖 4 类基础 API + 多个时间窗）。

### 1.2 三类数据角色

| 角色 | 典型 API | 契约 profile | 是否默认订阅 |
|---|---|---|---|
| **主过程数据** | 连续生产数据（时间序列） | `window`（时间列 + 30s/1min 采样） | 是（`auto_default=true`，无必填参数） |
| **补充上下文表** | 产品型号时间段、节点物理含义映射、测试性能数据 | `table`（JSON 记录 / CSV 表） | 否（Agent 按需 `fetch_window`） |
| **单文件附件** | 检测报告图片/PDF/Excel 原文件 | `file` | 否 |

### 1.3 线绑定与诊断会话

- 工具由 `line_id` 绑定到产线；线成员角色 `read` / `run` / `manage` 控制可见、可取数、可配置。
- 创建诊断任务（`POST /api/diagnosis/start`、`POST /api/tasks`、外部 `POST /api/external/v1/analyze`）只给 `lineId`、不给本地数据或显式数据源时：该线所有 `auto_default=true` 的工具作为默认输入自动预拉取（多工具进入同一个组合目录 `c_<hex>/`）；`sourceRange` 决定默认窗口。
- 显式传入 `sourceId` / `sourceIds` / `sources`（子集）或本地 `dataPath/folderPath` 时覆盖线默认；任务级可逐工具开关。
- Agent 运行时 `idd_linedata` 只列出当前 run 所属产线的启用工具；`fetch_window` 每次调用都会写入 `line_api_calls` 审计（含 `run_id`、参数、行数、sha256，绝不含密钥）。
- 字段 `auto_default` 由契约自动推导：启用 + 绑定产线 + `window` profile + 非 file + 无必填参数。`table` 工具和声明了必填参数的工具保持按需。

---

## 2. 契约标准（`line-api-contract/1.0`）

每个在线 API 用一份契约描述，可来自控制台“API 工具”页、`integrations.data_sources.<id>`（带 `request` 的 YAML）或 REST：

| 区块 | 关键字段 | 说明 |
|---|---|---|
| 身份 | `tool_id`、`name`、`description` | `tool_id` 为稳定小写标识；`description` 要告诉 Agent **何时调用、返回什么、典型字段/单位**（≤400 字），不是给人看的宣传语 |
| 请求 | `request.method`（GET/POST）、`url`、`auth`、`headers`、`body.encoding`（json/form/none） | 仅 http/https；凭证只允许 `env:VAR` 引用（前缀白名单 `LINE_API_`）；出站地址需在 `allow_hosts` 内 |
| 输入参数 | `params[]`：`name`、`in`（query/body/path/header）、`type`（string/number/boolean/datetime/enum）、`required`、`default`、`template`、`format`、`options`、`max_length`、`description`、`label`、`unit`、`example` | 每个参数都必须有业务可读的 `description`；`label`（中文名）、`unit`、`example`（示例值）是给 Agent 看的；Agent 只能传声明过的参数（见 2.3 调用标准） |
| 时间窗 | `time_range: {start_param, end_param, default_hours}` | 起止参数自动成为 `datetime` + `{{start}}`/`{{end}}` 模板；Agent 用 `range:{start,end}` 或 `range:{hours}` 指定窗口；跨度上限 720h |
| 返回处理 | `response.mode`（dataset/file）、`kind`（csv_file/json_records/json_columns/file_url/raw/auto）、`encoding`（auto/utf-8/gbk/gb18030）、`delimiter`、`header_row`、`skip_footer_rows`、`success_path`、`message_path`、`records_path`、`url_path`、`time_column`、`time_format`、`column_map`、`max_bytes`、`timeout_ms` | JSON 记录类必须声明 `records_path` 与 `success_path`；系统统一归一化为 UTF-8 逗号 CSV 数据集给下游/Agent |
| 数据集语义 | `dataset.profile`（window/table）、`sample_interval_s`、`strict_cadence`、`min_rows`、`max_missing_ratio`、`timezone`、`units`、`spec_limits`、`weights`、`default_intent`、`stale_after_s`、`product` | `window` 做窗口完整性/采样节拍/缺失率校验；`table` 做表头/行宽校验；`default_intent` 用于定时/值守 |

### 2.1 推荐响应信封

JSON 记录类 API 推荐统一形状（所有四类 API 均可采用）：

```json
{
  "ok": true,
  "message": "",
  "data": [ { "...": "..." } ],
  "meta": { "count": 6, "range": { "start_time": "...", "end_time": "..." } }
}
```

契约配置：`response.kind: json_records`、`records_path: data`、`success_path: ok`、`message_path: message`。系统会自动把 `data` 转成 CSV 表，保留字段名作为列名；若上游用中文列名，可在 `response.column_map` 做重命名。

### 2.2 当前契约能力边界

- `POST` 支持扁平 `body` 参数（JSON 或 form-urlencoded）；暂不支持嵌套 JSON body（需要时把字段扁平化，或提供一个聚合 API）。
- 响应归一化支持 CSV / JSON records / JSON columns / 文件 URL / raw 文件；不解析 xlsx/zip 内容（xlsx 可走 `file` 模式由预处理 skill 转换）。
- `table` profile 不支持增量水位（增量只对 `window` 时间序列表生效）；`table` + `time_range` 仍可用显式 `range` 取数。
- 所有 dataset 最终以 UTF-8 CSV 交给分析技能；`window` profile 会生成 `report_context.json`/`manifest.json` 旁路文件，`table` profile 生成 `manifest.json`。

### 2.3 参数调用标准（2026-12-27）：固定的固定，该 Agent 传的才让 Agent 传

每个参数按来源恰好归入一类，规则由后端一处裁定（`contract.mjs` 的 `callingStandard`），控制台、`list_sources`、测试台读到的都是同一份：

| 类别 | 判定 | Agent 怎么做 |
|---|---|---|
| `auto` 窗口自动 | 名字等于 `time_range.start_param` / `end_param` | 不传；由 `range: {start,end}` 或 `range: {hours}` 填充 |
| `fixed` 固定 | 带 `template`（如 `{{now-1h}}`）或带 `default` | 不传；工具自己带上（显式传入可临时覆盖） |
| `agent` Agent 传入 | 其余全部（`required` 表示必填） | 只传这些，按 `name` 放进 `fetch_window` 的 `params`；每个都带 `description`（是什么、取什么值）、可选 `label` / `unit` / `example` / `options` |

- 固定请求头（`request.headers`，如 `X-Plant-Zone: MDO`）与鉴权头（`auth`）同属 `fixed.headers`，Agent 永不传；凭证只能是 `env:` 引用。
- **保存时强制**：`required` 且需要 Agent 传入的参数必须填写 `description`（控制台保存、测试台草稿严格；已部署的配置文件与历史定义照常加载，升级不受影响）。其余约束同前：`required` 与 `default` 不能并存、GET 无 body 参数、`in: path` 必须对应 URL 占位、`unit` 仅 string/number/datetime、`example` 必须符合类型与 `options`/`max_length`。
- 统一调用形态：Agent 只需关心**工具名 + `agent_params`**。`list_sources` 的每张卡片带 `agent_params`、`required_params`、`fixed`、`auto`、`method` / `body_encoding` 和一份可照抄的 `call` 示例：

  ```json
  { "tool": "fetch_window", "source_id": "lekai_fw3_qc_query",
    "params": { "line_no": "FW3", "product_model": "PG31DS", "grade": "B", "defect": "film_points", "X-Shift-Code": "YS" },
    "range": { "start": "<YYYY-MM-DD HH:mm:ss>", "end": "<YYYY-MM-DD HH:mm:ss>" } }
  ```

  `params` 里只放 `agent` 类参数；值按定义落到请求头 / 查询串 / JSON 体 / 表单体 / 路径，Agent 不需要知道接口怎么拼。
- 缺参一次说全：`LINEAPI_PARAM_REQUIRED` 的 `details.missing` 列出**全部**缺失的必填参数，`details.in` 给出各自位置，一次重试即可补齐；未知参数 `LINEAPI_PARAM_UNKNOWN` 给出允许清单，非法取值 `LINEAPI_PARAM_INVALID` 给出允许取值。

---

## 3. 物理节点与虚拟位号映射标准

### 3.1 必须回答的两个 id

- **`node_id`**：物理/逻辑设备测点节点 id（面向设备台账、工艺流程图、维修工单）。
- **`virtual_id` / `tag_code`**：SCADA/DCS/数采中的虚拟位号或列名，**必须与过程/测试数据集的列名逐字一致**，Agent 靠它做 join。

### 3.2 推荐字段

| 字段 | 说明 |
|---|---|
| `node_id` | 物理设备/测点节点 id（如 `FW3-MD-Z001`、`FW3-W1-CH-40`、`FW3-QA-FILM-POINTS`） |
| `virtual_id` | 虚拟位号 / 数据列名（如 `MD_TH001@PV`、`W1C40@PV1`、`film_points`），与数据列逐字匹配 |
| `node_name` | 人类可读短名（如 `MDO 温区 1`、`膜内点缺陷`） |
| `node_kind` | `process_measurement` / `quality_test` / `batch_metadata` / `derived_metric` / `time_axis` |
| `device_id`、`device_name` | 设备/单元标识与名称（如 `MD` 纵拉单元（MDO）、`EXT` 主/辅挤出机、`FILTER` 主/辅熔体过滤器、`QA` 在线缺陷检测） |
| `stage_code`、`stage_name` | 工艺段（如 `S2_MD_PREHEAT` / `纵拉预热`） |
| `physical_meaning` | 物理含义/测量对象/典型工况（如 `纵拉预热区1区温度（≈PET Tg 75°C）`） |
| `unit` | 单位；不确定时明确写 `unknown` / `unit undeclared`，**禁止猜单位** |
| `signal_role` | `process_parameter` / `confounder` / `target` / `grouping` / `time` |
| `meaning_confidence` | `HIGH` / `MEDIUM` / `INFERRED` / `OBSERVED`；推断语义必须显式标 `INFERRED` |
| `meaning_source` | 来源：本体文件、KB 文档、标签映射表、工程假设等 |
| `assumption`（可选） | 推断依据/未确认假设 |
| `normal_range_min/max`（可选） | 参考范围；需标注 `normal_range_kind`（规格限/观测范围） |

### 3.3 物理 ↔ 虚拟映射怎么获得

生产环境按优先级组合：

1. **设备台账/资产树**（设备位号、测点描述、所属工艺段）；
2. **DCS/SCADA/Historian 位号表**（`tag_code` → 工程单位、量程、测点中文名）；
3. **MES/批次系统**（产品牌号、批次起止时间、计米等）；
4. **工艺本体/知识库**（`ontology.json`：物理含义、机理、置信度、假设）。

把以上合成为一份**节点映射 API**（可按版本发布）；无法确认的映射必须标 `INFERRED` 并保留 `assumption`，不能把推断伪装成事实。Agent 在解读任何数据列之前先读该 API，用 `virtual_id` 对齐，并把 `meaning_confidence`/`unit` 带入结论。

---

## 4. 乐凯 FW3 线四类基础 API（真实数据示例）

数据底座均为仓库真实乐凯数据：

- 连续过程：`data/lekai-stability-job/merged_process_data_full.csv`（25,921 行 × 44 测点，30 秒采样，2026-05-04 15:00 ~ 2026-05-13 15:00，北京时间）
- 批次/测试：`data/lekaiData/aligned_multidefect.csv`（149 个有效批次，字段 `batch_id, ts_start, ts_end, meters, model, film_points, oligomer, dust, bubbles, melt_spots`）
- 物理语义：`data/lekai-stability-job/ontology.json`（44 个过程测点物理含义/单位/置信度/假设 + 分组/机理）

模拟产线 API 服务（`lekai-plant-serve-v3.mjs`，当前运行端口 55405；原 55395 因本机端口保留切换，端口为可配置项）在保留原有 trend/temp/drive 接口的同时，提供以下四个端点；Bearer 令牌通过 `env:LINE_API_LEKAI_TOKEN` 注入。

### 4.1 `lekai_fw3_products` — 指定时间段产品型号

- 端点：`POST /api/v1/fw3/products/query`
- 请求体：`{ "start_time": "2026-05-08 00:00:00", "end_time": "2026-05-08 06:00:00" }`（北京时间）
- 响应（JSON，`json_records`，`records_path: data`）：

```json
{
  "ok": true,
  "message": "",
  "data": [
    { "start_time": "2026-05-07 23:00:00", "end_time": "2026-05-08 00:39:00", "product_model": "FP41" },
    { "start_time": "2026-05-08 00:16:00", "end_time": "2026-05-08 01:00:00", "product_model": "PG32B" },
    { "start_time": "2026-05-08 01:00:00", "end_time": "2026-05-08 02:24:00", "product_model": "PG32B" }
  ],
  "meta": { "count": 6, "range": { "start_time": "2026-05-08 00:00:00", "end_time": "2026-05-08 06:00:00" } }
}
```

- 过滤：批次时间与 `[start_time, end_time]` 有重叠即返回，按 `start_time` 排序；`product_model` 去除源数据尾部空格。
- 契约参数：`start_time`、`end_time`（body，datetime，`YYYY-MM-DD HH:mm:ss`，模板 `{{start}}`/`{{end}}`）；`time_range` 默认 6h；`dataset.profile: table`（不自动预拉取，Agent 按需取）。

### 4.2 `lekai_fw3_nodes_mapping` — 全部节点与物理含义映射

- 端点：`GET /api/v1/fw3/nodes/mapping`
- 无请求参数；返回 55 条记录（时间轴 1 + 过程测点 44 + 质量测试指标 5 + 批次上下文 5）。

| 示例字段 | 值 |
|---|---|
| `node_id` | `FW3-MD-Z001`（物理测点节点）；`FW3-MD-ROLL-01-SPEED`、`FW3-MD-ROLL-06-TORQUE`、`FW3-FILTER-MF-P-BEFORE`；质量指标如 `FW3-QA-FILM-POINTS` |
| `virtual_id` | `MD_TH001@PV`、`W1C40@PV1`、`W1C81@PV1`、`F_PS002@PV1`（与过程 CSV 列名逐字一致）；测试指标如 `film_points` |
| `node_name` / `device_id` / `device_name` | `1# 纵拉辊线速度` / `MD` / `纵拉单元（MDO）`；`主过滤器前熔体压力` / `FILTER` / `主过滤器 (MF)` |
| `stage_code` / `stage_name` | `S2_MD_PREHEAT` / `纵拉预热…` |
| `physical_meaning` | `纵拉预热区 1 区温度（≈PET Tg 75°C，链段开始解冻）` |
| `unit` / `signal_role` | `°C` / `process_parameter` |
| `meaning_confidence` / `meaning_source` | `HIGH` / `ontology.json + parameter_mapping.json`；`unit_confidence` 区分实测单位与推断单位（W1C/F_PS 的工程单位标 `INFERRED` 并带 `assumption`）；W1C 实为 MDO 纵横拉辊线速度（`W1C40/4B`）与 18 辊扭矩（`W1C7C–W1C8D`），`W1C00/01` 为主/辅挤出机螺杆转速，`F_PS002/003/005/006` 为主/辅过滤器前/后熔体压力——来自 `parameter_mapping.json` 的 XLSX 标签 + 实际数据核对，旧 2026-10-21 本体里的“工位1涂布通道”推断已废弃 |

- 契约：`GET`，无参数，`response.kind: json_records`，`records_path: data`，`success_path: ok`，`dataset.profile: table`。

### 4.3 `lekai_fw3_mdo_process` — 指定时间段连续生产过程数据

- 端点：`POST /api/v1/fw3/process/query`
- 请求体：`{ "start_time": "2026-05-08 00:00:00", "end_time": "2026-05-08 06:00:00" }`
- 响应：UTF-8 CSV，表头 `time,MD_TH001@PV,...,W1C*,F_PS*`（45 列）；只返回真实时间戳落在 `[start_time, end_time]` 的行（6 小时 = 721 行 × 45 列），值逐字节来自真实 SCADA 导出。
- 契约：`window` profile，`time_column: time`、`time_format: YYYY-MM-DD HH:mm:ss`、`timezone: Asia/Shanghai`、`sample_interval_s: 30`、`strict_cadence: true`、`min_rows: 120`、`max_missing_ratio: 0.05`；无必填参数 → 线默认 `auto_default=true`，作为诊断任务主输入。

### 4.4 `lekai_fw3_test_performance` — 指定时间段测试性能/缺陷数据

- 端点：`POST /api/v1/fw3/test-performance/query`
- 请求体：`{ "start_time": "2026-05-08 00:00:00", "end_time": "2026-05-08 06:00:00" }`
- 响应：JSON 记录（`batch_id, start_time, end_time, product_model, meters, film_points, oligomer, dust, bubbles, melt_spots`），按 `start_time` 排序；字段含义见节点映射 API（`virtual_id` 即这些字段名）。
- 契约：`table` profile + `json_records`/`records_path: data`/`success_path: ok`；不自动预拉取，Agent 按需取。

---

## 5. 四类 API 的标准契约摘要

| 工具 | 方法/参数 | 返回 | profile | auto_default | 参数描述要点 |
|---|---|---|---|---|---|
| `lekai_fw3_products` | POST body `start_time`, `end_time` (datetime) | JSON records: `start_time,end_time,product_model` | table | 否 | 查询指定北京时间段内生产的批次型号，用于换型号/分层 |
| `lekai_fw3_nodes_mapping` | GET（无参数） | JSON records: 节点/虚拟位号/物理含义/单位/置信度 | table | 否 | 先查映射，再用 `virtual_id` join 数据列 |
| `lekai_fw3_mdo_process` | POST body `start_time`, `end_time` (datetime) | UTF-8 CSV：`time` + 44 测点 | window | 是 | 指定时间段连续过程数据，主分析输入 |
| `lekai_fw3_test_performance` | POST body `start_time`, `end_time` (datetime) | JSON records: 批次 + 5 项缺陷测试指标 | table | 否 | 指定时间段测试性能，用于与过程窗口对齐 |

所有工具统一使用 `request.auth: {type: bearer, token_ref: "env:LINE_API_LEKAI_TOKEN"}`；`description` 写明返回内容与用法；`time_range` 默认 6h（可按部署调整）；`dataset.timezone: Asia/Shanghai`。

---

## 6. Agent 标准工作流（真实诊断中的取数步骤）

1. 读系统提示中的本线工具索引（或调用 `idd_linedata.list_sources`），确认本线可用 source、**调用标准**（`agent_params` / `required_params` / `fixed` / `auto` / `call` 示例）和返回类型。
2. 按问题中的时间窗调用 `fetch_window`，`params` 里**只放 `agent_params`**（固定参数、鉴权头与窗口参数都不传）：
   - `lekai_fw3_nodes_mapping`（无参数）→ 读映射表，建立 `virtual_id → physical_meaning/unit/meaning_confidence` 字典；
   - `lekai_fw3_products` + `range:{start,end}` → 识别时段内产品牌号切换；
   - `lekai_fw3_test_performance` + `range:{start,end}` → 取测试性能/缺陷读数；
   - `lekai_fw3_mdo_process` + `range:{start,end}`（若主输入即为线默认预拉取，可直接使用主输入 `data_path`，也可再取子窗口验证）→ 连续过程数据；
   - 需要调用方给值的接口（如 `lekai_fw3_qc_query`、`lekai_fw3_batch_defects`）→ 按 `call` 示例填 `params`，业务条件（“夜班”“拉伸段”）按参数说明映射成取值（`YS`、`stretch`），必传的请求头参数也放在 `params` 里。
3. 将返回的 `data_path` 作为分析输入；不要整表粘贴进提示词。涉及列含义、单位、置信度时，只引用节点映射表内容，不臆造。
4. 分析结论中把产品型号时间线、过程参数异常、测试性能指标对齐同一时间窗；对 `meaning_confidence=INFERRED` 的语义必须保留推断限定。
5. 所有取数调用在 `line_api_calls` 可审计；失败返回 `{ ok:false, code, retryable, hint }`，按 hint 修正参数/窗口，不更换 URL。

示例时间窗（真实数据范围 2026-05-04 15:00 ~ 2026-05-13 15:00 内）：
`2026-05-08 00:00:00` → `2026-05-08 06:00:00`（6h，721 行过程数据；6 个重叠批次，含 FP41→PG32B 换型号与 FP41 批次高缺陷点）。

---

## 7. 安全与可靠性约束

- 只接受命名 `source_id`，从不接受模型传入 URL；出站地址按 `allow_hosts` 白名单校验，DNS 固定、重定向逐跳复验；loopback/私网默认拒绝（本机演示为显式配置 `allow_hosts: ["127.0.0.1"]`）。
- 密钥只在 `env:LINE_API_*` 环境变量中；契约、审计、错误信封、工具返回均不含明文密钥。
- 每次取数一行 `line_api_calls` 审计（`purpose=prepull|agent|api|schedule|test`，带 `run_id`）；`table` 数据集进 run 的 `00_input/data/`；缓存按策略清理且从不删除活 run 引用的输入。
- 失败类型化：`LINEAPI_PARAM_REQUIRED|PARAM_INVALID|RANGE_INVALID|CONTENT_INVALID|DATASET_INVALID|EMPTY|UPSTREAM_*|TIMEOUT|...`，每个带 `retryable` 与 `hint`，Agent 可自纠错。
- 单位与推断纪律：缺单位写 `unknown/unit undeclared`；`INFERRED` 语义不得表述成实测事实；本系统只做分析与建议，永不下发控制参数。
- **RAG 知识库自愈**：后端启动/健康探测发现 `/health` 的 `kb_ready:false` 或 `total_chunks:0` 时，`rag-supervisor` 会自动调用一次 `POST /index`（按 `rag-retrieval-engine/config.yaml` 的 `index_sources` 建索引，可用配置 `rag.auto_index:false` 关闭），再执行 warmup `/retrieve`；索引源已修正退役路径并包含 FW3 工艺知识文档 `docs/knowledge/lekai-fw3-mdo-process.md`。

---

## 8. 连接测试台（控制台，2026-12-27）

登记产线接口时，像 Postman 一样**不离开创建/编辑页就把这次连接测清楚**：填参数 → 看将要发出的请求 → 真实调用 → 看响应与诊断 → 直接接入业务。

### 8.1 在哪里、测什么

- **创建/编辑页**底部内嵌测试台（`LineApiBench`）。被测对象是**表单当前内容**（未保存的草稿也算）；测试台放在 `<form>` 之外，在它的输入框里按回车不会触发保存。编辑已有工具时头部有“测试连接”按钮，点击滚动到测试台。
- **列表页“试调用”**对已保存工具打开同一个测试台（徽标“已保存”），不带保存按钮。
- **时间窗口**三种：默认窗口（工具的 `default_hours`）/ 最近 N 小时 / 指定起止时间。起止时间按**工具时区**（`dataset.timezone`）解释，等价于诊断与定时任务里的 `sourceRange` / `range`。
- **请求参数**按声明生成；窗口起止参数由时间窗口自动填充，无需手填。

### 8.2 两个动作

| 动作 | 行为 | 发出 HTTP？ | 落地数据？ |
|---|---|---|---|
| **预检**（自动，改动后约 0.45 s） | 解析出完整请求：方法/地址/请求头/请求体；每个参数值的来源（手填 / 模板 / 默认值 / 空）；每个 `env:` 凭证引用是否已设置；出站策略是否放行；可复现的 cURL | 否（仅策略解析目标主机 DNS） | 否 |
| **发送** | 走与正式拉取**同一条引擎路径**（请求构造 → 出站策略 → 传输 → 返回适配 → 审计 `purpose=test`） | 是 | 否 |

三个视图：

- **请求**：方法 + 地址、请求头、请求体、参数来源表、cURL（凭证以 `${变量名}` 占位，可直接复制到已设置该变量的终端）。
- **响应**：调用结果、上游状态码、耗时、大小、识别的返回类型/编码、行 × 列、按工具时区显示的归一化时间范围、最终地址、内容类型；子页签：数据预览 / 原始响应 / 响应头。
- **诊断**：四项检查（工具定义 / 参数取值 / 凭证环境变量 / 出站策略）逐项点亮，问题列表带类型化错误码、路径与修复提示；请求未能发出时自动切到这里并注明“请求未能发出”。

### 8.3 接入业务

测试台底部的“接入业务”把测试结果直接变成可用资产：

- **保存工具**（草稿）：保存后**留在本工具的编辑页**，可继续正式拉取或用于诊断。
- **正式拉取** / **用于诊断**：只作用于**已保存**的定义（作业取到的是存储的定义，不是屏幕上的草稿）。
- **诊断默认**：显示本工具是否会被“以本产线发起诊断”自动预拉取，以及原因（窗口工具、无必填参数、非原始文件、已启用）。
- **用于诊断**：带着 `{lineId, sourceId}` 跳到诊断工作台，并预选本工具为在线数据源。
- **调用示例**：按本次测试用到的窗口与参数，生成可直接复制的 `POST /api/diagnosis/start → /execute` 与 `POST /api/schedules` 请求。

### 8.4 控制台接口

均需登录会话 + 本产线 `manage` 权限，计入取数限流（默认 30 次 / 60 秒）。

| 接口 | 请求体 | 说明 |
|---|---|---|
| `POST /api/lines/:lineId/api-tools/preflight` | `{ spec, params?, range? }` | 草稿预检，不发送、不存储 |
| `POST /api/lines/:lineId/api-tools/test` | `{ spec, params?, range? }` | 草稿真实调用，不落地 |
| `POST /api/lines/:lineId/api-tools/:toolId/preflight` | `{ params?, range? }` | 已保存工具预检 |

预检信封：`{ ok, issues[], request, request_placeholder, params[], window, auth_env[], policy, curl }`。
测试信封 = 正式拉取信封 + `test:true` + `debug{ request, params, window, auth_env, http{status, latency_ms, content_type, final_url, hops, headers}, response{bytes, kind, encoding, snippet} | {error, snippet}, curl }`；失败时保留 `code / hint / retryable`，只要交换发生过就带上上游状态、响应头与脱敏后的正文片段。

### 8.5 安全性质

- 凭证值**全程不落屏**：请求头显示方案 + 掩码（`Bearer ***`）；cURL 用 `${LINE_API_…}` 占位；凭证变量未设置时，请求按占位值解析并点名要设置的变量；产线若把凭证回显进响应，原始片段与数据预览同样打码（含 URL 编码 / base64 形式）。
- 测试调用不写任何数据文件；每次调用一行审计（`purpose=test`，失败也记）。
- 出站策略对测试同样生效：不在 `allow_hosts` 的内网地址在预检阶段即被拦下，不发送。

### 8.6 怎么读结果

| 现象 | 含义 | 下一步 |
|---|---|---|
| 预检“发现 N 个问题” | 定义 / 参数 / 凭证 / 策略有具体问题，诊断页逐项列出 | 按修复提示改表单或环境变量 |
| 调用失败 · `LINEAPI_EMPTY` · 上游 200 | 连接、鉴权、解析都通，只是该时间窗产线没有数据行（“原始响应”里能看到产线返回的表头） | 换一个有数据的起止时间 |
| 调用失败 · 401 / `LINEAPI_UPSTREAM_AUTH` | 凭证被产线拒绝 | 核对后端进程里的环境变量 |
| 调用失败 · `LINEAPI_URL_BLOCKED` · 无状态码 | 请求根本没发出（被出站策略拦下） | 管理员在 `integrations.line_api.allow_hosts` 放行该主机 |
| 调用失败 · `LINEAPI_UPSTREAM_UNREACHABLE` · 可重试 | 地址不可达或超时 | 核对地址/端口/网络 |

> 注意：空窗口按**失败**呈现，而不是“成功但为空”——测试的目的是确认这条连接能取到数据。
- **定时任务知识策略**：`POST /api/schedules` / `PATCH /api/schedules/:id` 的 `knowledgePolicy` 支持可选 `shared: {enabled, kinds?: ['experience'|'memory_excerpt'], limit?: 1..10}`（与直接启动 run 同形同义），会随调度持久化并在触发 run 时传入；定时 run 因此同样可按需检索共享经验。需 `mode=on_demand` 且 `IDD_TRUSTED_KNOWLEDGE_RUNTIME=1`。
