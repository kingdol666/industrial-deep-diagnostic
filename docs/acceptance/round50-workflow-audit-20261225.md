# Round 50 追加检查：整体执行作业流程与多 API / 定时任务能力审计（2026-12-25）

- 检查对象：在线 API 注册与产线绑定、多 API / 多工具集成、在线取数、自动按需求分析诊断（Auto）、定时任务分析（schedules / watch）、Agent 运行时取数与证据审计。
- 结论：**整体执行链路已打通，核心能力实机通过**；唯一明确的当前范围限制是“单条 schedule/watch 只绑定一个 sourceId（一个主数据源）”，多源预拉取目前只在诊断启动/外部 analyze 接口支持，多源 schedule/watch 尚未实现（文档已标为 Phase 2）。

---

## 1. 整体执行作业流程（已走通的链路）

```
产线 line_id
  ├─ 绑定在线 API 工具（line_api_tools / YAML；按 line_id + 成员权限隔离）
  │    ├─ auto_default 窗口工具（无必填参数、window profile）→ 诊断启动时默认预拉取
  │    └─ 其他 table/file/需参数工具 → 运行时由 Agent idd_linedata 按需 fetch_window
  ├─ 诊断启动：POST /api/diagnosis/start（或 /tasks、外部 /v1/analyze）
  │    ├─ lineId + 无显式数据/源 → 自动预拉 auto_default 工具
  │    ├─ 显式 sourceId/sourceIds/sources → 单源 bundle 或多源组合 c_<hex>/（含 sources.json + 4 类 CSV）
  │    └─ 显式本地 dataPath/folderPath/dataPaths → 覆盖线上默认
  ├─ 执行：OMP/Claude 等 harness 运行 → Auto 路由（9 intents）→ 对应 specialist skill
  │    ├─ Agent 工具目录挂载 idd_linedata：list_sources → fetch_window → stage_to_run（≤8 次/attempt）
  │    └─ 事件流/审计：line_api_calls（purpose=prepull|agent|schedule|watch，run_id 回填）
  ├─ 定时：data_schedules（每线可多条）→ ticker/run-now → pullDataSource → createDiagnosisRun → triggerDiagnosis
  │    └─ 无人值守：HIL 自动取消；schedule_run 终态由完成钩子 reconcile
  └─ 结果：report.md / line_report / analysis_results / line memory / 通知事件
```

## 2. 能力检查结果

### 2.1 在线 API 接入与多工具绑定

- R50 乐凯线 `eaae2d73-f5dd-4443-b711-491f49cf028b` 绑定 4 个工具：`lekai_fw3_mdo_process`（window，`auto_default=true`）、`lekai_fw3_products` / `lekai_fw3_nodes_mapping` / `lekai_fw3_test_performance`（table，按需）。
- 元数据暴露 `description`、typed `params`、`time_range`、`auth_state`（仅 `env:LINE_API_LEKAI_TOKEN`，无密钥）；`/test` 契约调用 **17/17**。
- 产线隔离：工具按 `line_id` + 成员角色 `read/run/manage` 授权；Agent `idd_linedata` 只列出本线启用源。

### 2.2 多 API 集成使用

- **显式多源预拉取**：`POST /api/diagnosis/start { sources: [4 个工具] }` 成功创建组合目录 `data/ingest-lekai_fw3_mdo_process-u1/c_86a12ef0312f48c7904e/`，内含 4 个 CSV（process 721 行 / products 6 / nodes 55 / test 6）+ `sources.json` + 合并 `report_context.json`；4 条 `prepull` 审计均回填 run_id；mock run 完成。
- **Agent 自主多 API 取数**：真实 OMP run `bb48b561` 用 `idd_linedata.list_sources` + `fetch_window` 取齐四类 API（含一次类型化错误自纠重试），全部落在 run `00_input/data/`；报告完成 44/44 节点对齐、产品换型与测试性能对齐，运行校验 **20/20**。
- 每次尝试 8 次取数预算、审计脱敏、缓存清理与活 run 保护均生效。

### 2.3 自动根据需求分析诊断（Auto）

- `industrial-auto-router` 确定性路由（零 LLM），9 个 analysis intents；单测 **61/61 pass**。
- 真实 run `bb48b561`：问题关键词“稳定性诊断分析” → `selected_intent=stability-report`（score 12，high）→ `industrial-line-stability-report`，`auto_route_decision.json` 与 quality gate 通过；后续报告、稳定性产物、结果库、产线记忆链路完整。
- 路由依据问题关键词 + 数据画像（时间轴/数值列/多源/设计矩阵/线上来源）；不是自由选择任意 skill。

### 2.4 定时任务分析（schedules / watch）

- 结构：每条产线可绑定多条 schedule；每条 schedule 绑定一个 `sourceId` + 一个 intent + harness + cadence，支持 run-now、pause、resume、runs 历史、租约防重入、失败退避、连续失败自动暂停（watch）、终态对账（completion hook `reconcileRunOutcome`）。
- 实机（R50 线，mock harness 快速验证调度管道，`evidence/workflow-smoke.json` 13/13）：
  1. 创建 schedule（source=`lekai_fw3_mdo_process`，intent=`stability-report`，params 为 2026-05-08 历史窗）→ `run-now` 触发 run `1738d1be` → completed，审计 `purpose=schedule` 721 行 + 回填 run_id，`data_schedule_runs` 对账为 completed；
  2. `resume` 后 15s 内 scheduler ticker 自动触发第二轮 run `fd95ffe6`；
  3. `DELETE /api/schedules/:id` 清理成功（GET 404），当前 `checks.scheduler` enabled=0/due=0、健康 ok。
- 历史实机证据：R49 真实 OMP 定时任务 `cc30ba73`（online-diagnosis，2881 行、370 告警）已完成并产出报告；说明定时任务可直接驱动真实 harness，不仅是 mock。
- 无人值守纪律：定时/值守/派单 run 的 HIL 自动取消；watch 仅接受 window profile 的在线源（table/file 被拒 409 `WATCH_SOURCE_NOT_WINDOW`）。

### 2.5 当前明确限制（按现状如实说明）

1. **单条 schedule/watch 只绑定一个 `sourceId`**：多源预拉取（process+products+nodes+test 组合）目前支持 `POST /api/diagnosis/start`、`/tasks`、外部 `/v1/analyze`；多源 schedule/watch 仅支持“每源一条 schedule”或定时 Agent 运行时再按需 `fetch_window` 补充，尚未提供多源 schedule 配置/UI（文档 `docs/online-schedules.md` 已标 Phase 2）。
2. **定时任务可间接多 API**：定时 run 仍带 `line_id`，OMP/Claude 的 `idd_linedata` 可拉取本线其他按需工具（需在 schedule question 中说明或由 Agent 自行判断）；无人值守 HIL 自动取消。
3. **watch 只接受 window 时间序列工具**；table 工具（节点映射/产品/测试性能）不能作为 watch 主源，只能由 Agent 按需取。
4. **模拟产线端口**：原 55395 被本机系统保留后临时切换为 55405（工具契约已同步；端口为可配置参数），模拟数据时间范围为 2026-05-04~05-13，因此定时冒烟使用固定历史窗口参数。
5. 前端调度配置页当前按“一条 schedule 一个 sourceId”设计；如要支持多源定时任务，需要新增 `sources` 持久化字段（迁移 v20）与表单多选，不建议用现有字段硬塞。

## 3. 证据

- `.runtime/acceptance/round50-lekai-four-api-20261225/evidence/workflow-smoke.json`（13/13）
- `.runtime/acceptance/round50-lekai-four-api-20261225/evidence/setup.json`（17/17）
- `.runtime/acceptance/round50-lekai-four-api-20261225/evidence/binding-check.json`（6/6）
- `.runtime/acceptance/round50-lekai-four-api-20261225/evidence/run-verify.json`（20/20）
- 真实运行 `workspace/diagnostic-runs/202612251035318_iddline_bb48b561/`（报告、line_report、四类 API CSV）
- 历史真机定时任务 `workspace/diagnostic-runs/202612250428029_iddline_cc30ba73/`（R49）
- 回归：后端 809/809、Auto router 61/61、skill-design/doc-numbers/镜像守卫通过；当前 `/api/health` scheduler ok、lineApi ok。
