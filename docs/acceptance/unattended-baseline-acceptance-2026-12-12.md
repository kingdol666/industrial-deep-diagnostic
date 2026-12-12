# 验收报告：生产底座/在线接入/闭环复用 + qwen-flash 实机 + 定时排查策略（2026-12-12）

- **HEAD**：`main` @ `bd35dec`（与 12-09 推送一致，本轮零代码改动）
- **模型**：OMP 引擎 `ustc/qwen-flash`（`config.omp.model` 覆盖，spawn 日志 `--model=ustc/qwen-flash` 铁证）
- **现场**：用户 `acc3_mxjviiio`(313) + 值守验收甲线 `7d8ae867…` / 乙线 `526d5a78…`，命名源 `acc_line_a/b`（`default_line_id` 绑定）
- **网络环境变化处置**：本机外网 egress 现需代理（直连超时）——后端以 `NODE_USE_ENV_PROXY=1 + HTTPS_PROXY + NO_PROXY=localhost,127.0.0.1` 分离启动修复；external/loopback 双路径实测 200

## 1. 基线完好性

- 后端测试套件：仅 1 项负载性计时抖动（`run-timeout-persist` 在 R1 流式并发下 11.8s 超断言窗；**单跑 5/5 通过，2.2s 完成**）；HEAD 未变，12-09 全绿仍有效。
- 三服务健康：backend 3210 / frontend 5180 / RAG 8764(managed) / 调度器 tick 正常。

## 2. 对外 API 可投入使用 — 结论：可

| 面 | 实测 |
|---|---|
| 发现 | `GET /v1/capabilities`：8 意图（含 online-diagnosis）×skill 映射 + 14 引擎 + results 端点声明 |
| 采集 | `POST /v1/data/pull`：命名源 240 行 + report_context/manifest 侧车；SSRF 守卫在路径上 |
| 分析 | `POST /v1/analyze`（sourceId 服务端预拉 202 + task/stream/status 链接）；同步 wait/异步轮询双模式（11-18 轮已实测） |
| 结果 | `/v1/results` 索引+详情+PATCH（categories/title/tags） |
| 会话 | `/v1/chat`、stop、tasks（本轮 TASK 状态轮询 200） |
| 调用须知 | 目标字段是 **`question`**（`objective` 被静默忽略）；`knowledgePolicy.references` 必须显式数组 |

## 3. 第一轮作业（R1 `e6ed31d6`，omp+qwen-flash）— completed

- 152 事件 / 12 分钟；bash 53 / read 6 / todo 4 / write 1 / eval 1
- 产物齐套：`sentinel/alert.json`（50 条，top=high）、`quick_screen_report.html`、`report.md`（5531 字符）
- **结论已引用注入的共享经验**：「与产线既往经验『压力连续上行伴随厚度镜像下降』方向一致」（共享分区 L5 published_asset 注入生效）
- 记忆入库走**完成钩子通道**：qwen-flash 未调 MCP 记忆工具，但完成钩子从运行产物自动提取 **2 条 pending 提案**（experience+observation）——记忆入库双通道实证（模型侧工具调用 ∥ 完成钩子抽取，同一 HITL 队列）

## 4. 人工修正模拟（HITL 全链）— PASS

1. `PATCH /api/memory-proposals/:id`（会话身份）→ **200**：给提案 detail 追加工程判读限定（"窗口<4h 时漂移斜率外推不可信…"）
2. 机器凭据 approve → **403 HUMAN_SESSION_REQUIRED**（人类专属门禁）
3. 会话 approve（含批注）→ **200 approved** → 复核修订 `confirmed + reuse_enabled=1`，takeaway 含修正文本
4. 第二条提案 reject → **200**（拒绝路径覆盖）
5. 修正后的知识以 **v1.1 修订版**进入检索（版本链生效）

## 5. 第二轮作业（R2 `b463c2bd`）与复用闭环 — PASS（最强证据）

- R2 知识域预检（spawn 后即时）：双命中——共享经验 + **本线人工确认（修正版）**
- **模型侧按需取数实证**：`idd_memory.memory_search` **真实调用 ×1**（动数据前），工具调用记录与报告自述一致
- 报告"既往经验复用"小节逐条列出 2 条经验并**量化再确认**：
  1. 共享经验「压力↑厚度↓镜像，先供气后温控」→ 再确认（压力 +0.1467 bar、厚度 −0.8966 µm、r=−0.9975；温度平稳 −0.0132 → 符合"先供气"次序）
  2. **本线人工确认 v1.1「self 基线口径敏感告警判读」** → 完全吻合，把 R1 的 line_speed 高频 SPC 触发**正确降级为口径敏感非真实突变**
- **两轮结论对比**：同窗独立复筛，主结论完全一致（r=−0.9975 镜像关系）；R2 额外完成经验再确认与告警降级，并保留独立判读（"勿直接照搬旧结论"，马氏 d2 峰值 255.2 建议根因区分）——复用而非复读
- R2 完成 → 结果库自动落 1 条（`upsertResultFromRun`）；R2 自身又产出 1 条再确认提案（pending，进入同一 HITL 队列）——闭环持续滚动

## 6. session 持久化与续写 — 结论：持久化✓；续写按作业类型分级

| 路径 | 实测 |
|---|---|
| 持久化 | `diagnostic_runs.session_id` 落库（`omp:run:e6ed31d6`）✓ |
| 绑线知识作业续写 | `POST /diagnosis/continue/:runId` → **409 KNOWLEDGE_RESUME_UNSUPPORTED**（设计边界：工具目录/知识绑定归属原尝试；引导=新建作业，持久层记忆自动带入） |
| chat 层（`/api/chat/start` + run 的 originSessionId） | 静默新开会话；模型诚实回答"无上一轮记录"（非 bug：run session ≠ chat 存储 session） |
| 非绑线作业 | 真会话 resume 已在 11-03 轮实证（完成/中断续聊真 resume） |

**生产语义**：知识作业的"续写"= 新作业 + 持久层记忆复用（本轮 R2 已实证其有效性）；模型对话级续写保留给非绑线场景。若要统一体验，建议后续把 409 的引导文案映射到"一键新建复用作业"。

## 7. 产线隔离 — PASS

- 提案：L1=3 条 vs L2=**0** 条（零交集）；复核队列按线独立
- 目录：共享分区资产双线可见（授权语义，12-09 发布）；本线未授权资产不出对方目录（12-09 已验）
- 数据：`ingest-<source>-u<uid>` 按线按用户隔离；`idd_linedata` 运行时按 `run.line_id` 过滤源

## 8. 定时排查/无人值守（后续研究方向）— 底座已备，缺 4 个增量模块

**已有底座（无需新业务系统）**：
- 调度器 v11：`data_schedules`/`data_schedule_runs`、DB 租约 90s、失败退避（min 5m→cap 1h）、`diagnosis.schedule_tick_ms` 开关、run-now/pause/resume
- online-diagnosis 意图 + 命名源采集 + 数据规范侧车
- 记忆/知识闭环（提案→HITL→复核修订→检索复用）+ 复核队列（`IDD_REVIEW_DUE_DAYS`）
- 结果库（每轮确定性自动摘要）+ provider 错误分类（422 预算/429 限流已识别）

**建议增量开发（按序）**：
1. **增量窗口采集**（P0）：`/v1/data/pull` 目前全窗拉取；加 `from/to` 游标与 watermark 持久化（每源每线 last_ts），调度器按 cadence 拉增量窗——这是"监控产品质量持续排查"的前提
2. **告警升级编排器**（P0，建议薄 skill `industrial-watch-orchestrator`）：watch 快筛产生 high 告警 → 自动链式派发 deep-diagnosis（根因）→ improvement-advisory（处方）；复用现有意图路由与 memory 闭环，纯派发不加统计；告警风暴抑制已有 sentinelcore 基础，补升级上限（如 24h 内同签名只升 1 次）
3. **值守策略面**（P1）：每线 watch policy（阈值/静默窗/升级规则/免打扰时段）持久化到 line binding；调度器已支持 per-line 源与 cadence
4. **通知通道**（P1）：复核队列/告警接 webhook（企业微信/钉钉/邮件），值班确认 SLA 与升级——HITL 门禁不变（机器不能批准）
5. **护栏**（已大半具备）：调度并发上限、预算 422 退避、失败重试已有；补值守模式下"连续 N 轮 failed 自动暂停 schedule + 通知"

## 9. 结论

**当前系统底座、基线、在线接入、闭环分析、结果复用全部实机验证无误，对外 API 可投入使用**（omp+ustc/qwen-flash 真实作业两轮 completed）。产线隔离与 session 持久化均为生产级语义（续写按知识作业设计边界分级）。定时无人值守不需要另起业务系统：在现有调度器+意图+记忆底座上补"增量采集→告警升级编排→值守策略→通知"四个增量模块即可演进为持续监控排查的无人值守形态。
