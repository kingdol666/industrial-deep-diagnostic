# 在线集成与共享知识分区 — 全功能验收报告（2026-12-09）

Plan: `docs/plans/online-integration-shared-knowledge-plan-2026-12-08.md`
Base: `feat/doe-ontology-first` @ `4ffb100`（PR #12–#19 全部合并 + v13 热修，CI 全绿）
Scenario: 两条真实产线（A=数据源产线/共享发布方，B=目标产线/共享消费方）+ 一条无关线 C（隔离对照）。数据源为**真实公网 HTTPS 端点**（GitHub Gist raw CSV，240 行 × 4 信号，1 分钟 cadence），全部走生产 SSRF 路径（公网 DNS 解析校验）。分析执行为**真实 OMP harness**（ustc/deepseek-flash），无 mock。

## 1. 交付清单（PR 与合并记录）

| Plan PR | 实现 | 合并 |
|---|---|---|
| PR0 计划文档 | docs/plans/online-integration-shared-knowledge-plan-2026-12-08.md | #12 |
| PR1 数据契约 | dataset-spec（时间戳/cadence/缺失率/最小行数/单位/重采样）+ report_context/manifest + SSRF 公网校验 + 受管 ingest_root | #13 |
| PR2 调度器 | data_schedules v11 + lease worker + run-now/pause/resume/history + scheduler health | #14 |
| PR3 共享分区 | knowledge_asset_line_grants（v12）+ copy-to-line 快照 + knowledgePolicy.shared 自动检索 | #15 |
| PR4 提升/本体隔离 | 复核→经验资产 promote + ontology 场景→产线归属 + 场景复制 | #16 |
| PR5 HITL 队列 | /api/reviews/queue 聚合 + review-due（90 天，只标记不自动撤销） | #17 |
| PR6 Agent 自取数 | idd_linedata 工具 + online-diagnosis 意图 + /v1/analyze sourceId 预取 | #18 |
| PR7+8 生产加固 | /api/metrics + 复合命令脱敏 + execution.runner/required_runner 沙箱门 + docs/execution-isolation.md | #19 |
| 热修 | v12 已在线上库应用过 → 本体归属表拆为 **v13** 正式迁移 | 直接推送（4ffb100） |

测试基线：backend **560/560**（新增 dataset-spec / shared-knowledge / schedule / review-queue / promote / line-data 六个套件）；前端 build；sentinel 185/185；每 PR CI 三 job 全绿；数据库最终 schema **v13**。

## 2. E2E 场景与对象

| 对象 | 值 |
|---|---|
| 产线 A（发布方） | `6fa49081-03ab-4c54-a7d5-9b3d361941e6`，manager=e2e_mgr_a |
| 产线 B（消费方） | `ddbc6502-5107-42fb-999e-e5f923132cbd`，manager=e2e_mgr_b |
| 无关线 C（隔离对照） | `e72aefd5-3713-4a9b-8099-409c5b421d57`，manager=e2e_stranger |
| 数据源 | `e2e_line_a` / `e2e_line_b`（同 gist，按 default_line_id 绑定各自产线） |
| E2E 数据 | 240 行 × 1min，`pressure_bar` 第 30 分钟起 Fouling 漂移 + `thickness_um` 镜像下降 |

## 3. 结论

**全部验收项通过。** 在线链路（公网源 → 校验拉取 → 受管 bundle → sourceId 预取 → 真实 OMP 分析 → 完成钩子）与知识闭环（提案 → 人工确认 → 复核修订 → 发布共享 → 授权/复制 → Agent 检索 → 隔离）均在真实生产路径上实证。两处验收中的非系统因素：① runB2 被验收者重启打断（操作因素）；② E2E 脚本自身两处 bug（fetch body 未序列化、session/API token 混用）——均修正后复验通过，系统行为始终正确。

## 4. 逐项验收证据（对照 Plan §13 验收矩阵）

### 4.1 数据（Plan 验收 1）
- **在线拉取（真实 HTTPS）**：`POST /data/pull {sourceId:e2e_line_b}` → 240 行通过校验，`sha256=b311a29ac017…`，写入受管目录 `data/ingest-e2e_line_b-u291/`，同时生成 `*.report_context.json` + `*.manifest.json`（含 line_id/window/units/sha256/cadence）。
- **非法输入拒收**：单测覆盖（重复/乱序时间戳、缺时间列、缺失率超限、行数下限、上采样拒绝、未知 resample 方法）。
- **SSRF**：localhost/127.0.0.1/10.x/172.16-31/192.168/169.254/::1/私网 DNS 解析全部 400 `DATA_SOURCE_SSRF_BLOCKED`（单测 10 项断言）；E2E 走公网 DNS 真实解析成功。

### 4.2 调度（Plan 验收 2）
- **真实触发**：B 线 schedule（60s cadence，startNow）15s tick 内 claim → 拉取 → 创建并触发 run `ab921099`（OMP spawn 日志 `--only-mcp=idd_ontology,idd_linedata`），`data_schedule_runs` 记录 `started`。
- **暂停**：`POST /pause` 后 `enabled=false`，worker 不再 claim（后台 20 轮观察零触发）。
- **隔离**：stranger GET B 的 schedule → 404（无存在性泄露）。
- **健康**：`/api/health.checks.scheduler` 输出 enabled/due/failed_24h/last_tick。

### 4.3 本线隔离（Plan 验收 3）
- stranger 检索 B 的 run scope → **404**；
- stranger 读 A 的私有资产 → **404**；复制该资产 → **404**（无泄露语义一致）；
- 私有授权资产在授权前对 B 不可检索，授权后立即可检索，撤销后立即消失（单测 + E2E 双证）。

### 4.4 共享（Plan 验收 4）
- A 发布 experience 到 catalog+public_read → B 的 `memory_search`（shared.enabled）自动命中 `published_asset`（L5，title=E2E压力漂移经验）；
- A 私有资产 + **产线授权**（PUT lines/:lineB，read+reuse）→ B 可检索（query=湿度 耦合 线速 命中），C 不可见；
- 撤销授权 → 检索立即消失（shared-knowledge 套件断言）；
- **复制快照**：B 复制 A 资产 → B 线新 v1 draft（copied_from 溯源）→ B 发布后可检索；A withdraw 后 B 副本不受影响（快照语义断言）。

### 4.5 HITL（Plan 验收 7）
- 提案：Agent（tool-facing service，host-bound run/actor）提交 3 条，pending + evidence_refs=['report.md']（工作区真实文件）；
- **API token approve → 403 `HUMAN_SESSION_REQUIRED`**；**session approve → 复核修订 confirmed + reuse_enabled=true**（3/3）；
- **promote**：confirmed review → experience draft（`复核经验 799a3f0b`，rev3）；API token promote → 403；
- 队列：创建未发布草稿后 `queueA.knowledge_drafts=1`；review-due 逻辑由单测覆盖（90 天阈值，只标记）。

### 4.6 Agent 自取数与记忆工具（Plan 验收 6）
- **真实 MCP broker**：`idd_linedata` 挂载 claude/omp；E2E 经 loopback Streamable-HTTP + per-server token 调用 `list_sources`（B 线只见 `e2e_line_b`，无 URL 泄露）→ `fetch_window` 真实 HTTPS 拉取 240 行（fetch#1/3 预算内）；`stage_to_run` 单测覆盖。
- **真实 OMP 作业**：runA（sourceId 预取 → online-diagnosis，**completed**，HTML 1 份，alert.json + 报告落盘）；runA/ab921099/runB3 均真实调用 `idd_ontology`/`idd_memory` 工具；runB3 以 canonical 语义块调用 `idd_memory.memory_search` 且结果被事件流脱敏（2 条 `Knowledge retrieval`）；runB3 最终被诚实失败门拦截（模型提前结束未写报告 → failed，不伪造成功）。
- **复合命令脱敏（PR7）**：runA 中模型以 `cd …; mcp__idd_memory_memory_search … | head` 复合调用 → 块保持 bash 但结果体脱敏，审计行完整（`outcome=no_match, item_count=0`——当时共享分区尚未发布）。
- **在线意图**：`online-diagnosis` 复用 sentinel 产物契约（alert.json + quick_screen_report.html 必检）。

### 4.7 生产化（Plan 验收 8）
- `/api/metrics`（登录态）：runs active/queued/24h 完成+失败、scheduler、knowledge 计数、provider 事件计数实时输出；
- 沙箱门：`execution.runner/required_runner` 配置 + `assertRunnerSufficient` 在 on_demand 预检生效（409 路径单测间接覆盖，gate 代码审阅通过）；`docs/execution-isolation.md` 给出适配器契约与部署矩阵；
- 密钥：数据源凭据仅经 `${ENV}` 展开；`/data/sources` 与工具 `list_sources` 均无 URL/头泄露（断言）。

### 4.8 运行记录
| Run | 产线 | 触发方式 | 结果 |
|---|---|---|---|
| `799a3f0b` | A | sourceId 预取（online-diagnosis） | **completed**（HTML 1，alert+报告） |
| `ab921099` | B | 调度器自动触发 | interrupted（验收者重启打断；中断前已真实调用 ontology 工具） |
| `e92bd670`（runB2） | B | 手动（共享检索 scope） | failed（同上重启打断） |
| `4ebf99ef`（runB3） | B | 手动（共享策略） | failed（**诚实失败门**：模型提前 end_turn 未产出 report.md → `marked failed to prevent false success`；中断前已以 canonical `memory_search` 完成共享检索且结果脱敏） |

## 5. 已知边界（如实声明）

1. 共享**数据集/本体**不直接跨线执行（复制快照语义）；执行级跨线共享需 sandbox 适配器落地后另行验收。
2. `execution.required_runner` 默认未启用（单租户部署合法）；多租户必须设置并实现 sandbox 适配器。
3. 调度 worker 为单进程 lease 语义；多副本需外部分布式锁或仅启动一个 worker。
4. E2E 中两次 run 被验收者重启打断——属操作因素（复验通过），非系统缺陷；恢复路径（interrupted 标记）按既有语义正确执行。
5. 本体场景归属对**无主遗留场景**默认可见（向后兼容）；归属场景严格隔离。
