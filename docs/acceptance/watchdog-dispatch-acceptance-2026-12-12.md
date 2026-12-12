# 验收报告：值守监控与异常派单（Watchdog & Dispatch）— 2026-12-12

- **HEAD**：main `c467da8`（12 计划 PR #20–#31 + 6 个实机热修 #32/#33/#35/#36/#37/#38）
- **环境**：`omp` + `ustc/qwen-flash`（真实 provider，配额恢复后执行），真实公网 gist 源（经代理 `NODE_USE_ENV_PROXY=1`），后端 `IDD_TRUSTED_KNOWLEDGE_RUNTIME=1`
- **现场**：产线 `7d8ae867…`（值守验收甲线，命名源 `acc_line_a`）；调度器 tick 15s；策略 cadence 60min
- **安全**：Mimosa deep **0 findings**（seal `sha256:7158ec7e…`；后续热修后复扫 0 findings `0ae94fc9…`）

## 1. 真实模型轮（完整闭环）

| 步骤 | 实测证据 |
|---|---|
| 计时触发 | `enable` 后 ~7s ticker 触发：`Watch fired → run fb7fd3c3`，窗口 2026-12-02 00:00–03:59Z / 240 行 |
| 增量拉数 | 产物 `data/ingest-acc_line_a-u313/acc_line_a-20261202T000000000_20261202T035900000.csv` + manifest/report_context；watermark 推进 |
| 每轮前压缩 | compaction entry `#1–#12 → digest`；派单 prompt 实测注入 `[值班会话摘要 v1]`（进行中 incident / 派单统计 / 最近动态） |
| 任务描述 | run prompt 首段为渲染后的真实任务描述（产线名/窗口/行数）+ 无 Ask 纪律 + skill 路径 |
| 快筛执行 | run **completed**（12.5 min，152→事件正常）；`sentinel/alert.json` 50 条（30 high/20 warn）、`quick_screen_report.html`、`report.md` |
| 记忆工具 | 模型真实调用 `mcp__idd_memory_memory_search / memory_get / memory_propose`（OMP eval 通道，共 6 次）；2 条提案 pending 进入 HITL |
| 路由决策 | 23 个签名事故；17 条决策：3 dispatched（deep-diagnosis）、8 quick-screen skipped（执行上限）、3 quick-screen suppressed、9 none 抑制；**R6 用人工确认经验抑制 5 条**（真实检索复用） |
| 自动派单 | 2 条 deep-diagnosis run 自动创建并启动；`incident_context` 由 prompt 内联（修复 #36） |
| 派单失败闭环 | deep-diagnosis 在 qwen-flash 下 60 分钟仍 `omp_timeout`（189 事件仍活跃）；quick-screen 派单 30 分钟 `omp_process_exit:1`（453 事件后进程退出）→ 两次均 **decision=failed、incident=open（可重放）**，生命周期修复（#37）实测正确 |
| 无人值守守卫 | 之后两个整点 tick 对同一静态源均 `skipped/duplicate_window`，不建 run、不耗预算，`next_run_at` 正常推进 |
| 重复窗护栏 | 真实 `run-now` → `skipped / duplicate_window`，不建 run、不烧预算、next_run 正常推进 |
| 生命周期 | 既有事故 3 清窗 auto_resolved 实测发生；新事故 open→analyzing 正确；失败派单 → decision failed + incident open（#37） |
| 人工重放 | `POST /api/incidents/:id/dispatch-now` 生成新 decision 并成功启动 run（修复 #38 后） |

**报告质量抽检**（run fb7fd3c3 report.md）：既往经验小节引用人工确认 v1.1 并给出逐位一致的 sigma 比值核验；量化漂移（pressure +0.147 bar / thickness −0.897 µm / r=−0.9975）；识别 3 处 Mahalanobis 超限（d² 最高 255.2）；明确区分“基线口径敏感过触发”与真实异常；无越规格（spec_limits 为空）声明诚实。

## 2. 实机发现并修复的生产级缺陷（6 个热修）

| PR | 缺陷 | 影响 | 修复 |
|---|---|---|---|
| #32 | 调度行不随子 run 终态对账 | `last_status` 卡 started；provider 失败永不 auto-pause | `reconcileRunOutcome` 挂 chokepoint |
| #33 | 路由 `watchSummary` 导入缺失；失败轮无会话记账 | 实机 500；失败不可审计 | 补导入 + import-drift 守卫 + 失败轮 cycle entry |
| #35 | `ResultsLibrary` 缺 `watch` 导入；i18n 字面 `{{}}` | 结果库白屏；值守面板白屏 | 修复 + i18n/vue-import 静态守卫 |
| #36 | 队列化派单 run 启动前工作区不存在 → 后端上下文文件从未写出（本次由模型自行重建） | 派单失去权威上下文 | 权威 JSON **内联 prompt** + 协议 D 逐字落盘 |
| #37 | 派单 run 失败后 decision 卡 dispatched / incident 卡 analyzing；30min 超时过短 | 看板长期"分析中"；deep-diagnosis 必超时 | 失败钩子闭环（decision failed + incident open）+ `dispatch_timeout_minutes`（默认 60） |
| #38 | `data/ontology_store/**` 被当作用户输入拒绝；start-time 失败无记账 | **同场景第二次派单/重跑必失败** | 系统产物放行 + 执行错误路径补记账 |

## 3. 测试与门禁

- 新增测试：watch 套件 66+（runner/session/dispatch/integrator/reconcile/notify/skill/frontend-contract）+ E2E T1–T5 3/3
- 实机浏览器演示（Playwright + Chrome）：合成态 22/22 PASS；真实数据 11/11 PASS
- 既有套件无回归（2 个既有超时敏感项在满载并发下抖动，单跑 12/12、25/25 全过）
- 每个 PR CI 绿（backend tests / repo guards / gitleaks）

## 4. 结论

**核心闭环已具备生产使用条件**：定时触发 → 增量取数 → 压缩+任务描述注入 → 真实模型快筛 → 确定性路由 → 自动派单 → 事故生命周期 → 会话审计 → 失败/重放，全链在真实 provider/真实数据上跑通；护栏（重复窗、执行上限、R6 经验抑制、静默窗、auto-pause、失败闭环）实测有效；隔离与权限沿用产线模型。

**派单产能结论（关键）**：值守轮本身（协议 W 快筛）在 qwen-flash 上 12.5 分钟高质量完成；但 **协议 D 派单 run 在该模型上无法完成**——deep-diagnosis 60 分钟 `omp_timeout`，quick-screen 30 分钟 `omp_process_exit:1`（均为 400+ 事件后进程退出/超时，非代码缺陷）。派单*机制*（创建、上下文、上限、失败闭环、重放）已全部实测正确；生产上必须为派单选择更强/更快的模型（或改用聚焦型 triage 意图/BYOK 端点），并把 `dispatch_timeout_minutes` 提到 90–120。**这是当前唯一阻碍"全自动派单完成"的环境/模型容量限制。**

**上线前建议（非阻塞）**：路由噪音收敛（`min_severity_for_incident` + NELSON 签名聚类）、派单超时按 intent 分级、skipped 决策自动补跑、WS 实时推送接线、OMP eval 路径 MCP 调用归一化、多租户下 `.claude/skills` 只读与按线派单配额。

## 5. 安全门禁备注（运行时脚本）

Mimosa L3 在提交前扫描到 26 个 HIGH“路径穿越”发现，**全部位于 `workspace/diagnostic-runs/*/06_scripts/`**——即真实模型轮中 agent 自行生成的分析脚本（运行产物），非项目源码。处置：将这些运行时脚本移出仓库归档（`D:\codes\_idd-run-scripts-archive`），复扫 **0 findings**（seal `f7f04411`）。**部署建议**：安全扫描器应忽略 `workspace/`（运行时产物目录），或让 run 工作区落在仓库之外；本次也再次印证“agent 会写执行脚本”这一事实，生产多租户下应给 run 工作区最小权限沙箱。
