# 开发计划：值守监控与异常派单系统（Watchdog & Dispatch）— 2026-12-12

> 状态：**待评审**（本文件为 PR0）。评审通过后按 PR1–PR10 顺序开发，每 PR 独立验收合并。
> 上位背景：`docs/acceptance/unattended-baseline-acceptance-2026-12-12.md` §8 已确认底座齐备、缺 4 个增量模块；本计划把该结论展开为可执行的分 PR 工程设计。

## 0. 一句话目标

给每条产线配一个**值守策略（WatchPolicy）**：系统按 cadence **增量拉取**该线数据 → 自动跑快筛（sentinel watch 口径）→ 告警按**确定性规则路由**到对应分析 skill（deep-diagnosis / improvement-advisory / …）自动派单 → 同签名告警聚合为 **Incident** 贯穿"检出→分析→处方→消警"全生命周期 → 人工只在世界需要他的地方出现（HITL 复核/审批/通知确认）。**监控 + 派单，无人值守但处处可审计。**

## 1. 背景与现状盘点（全部已落地，直接复用）

| 底座 | 现状 | 本计划如何用 |
|---|---|---|
| 调度器 v11 | `data_schedules`/`data_schedule_runs`、90s DB 租约、退避（min 5m→cap 1h）、`diagnosis.schedule_tick_ms` 开关、run-now/pause/resume、`sourceForLine` 强制 `default_line_id===line` | 扩展一种 `kind='watch'` 的 schedule；租约/退避/开关全部复用 |
| 采集 | `/v1/data/pull` 命名源 + SSRF 守卫 + report_context/manifest 侧车 + `integrations.ingest_root` 容忍 | 加**增量游标**（watermark），全窗模式保留 |
| 快筛 | `online-diagnosis` 意图（sentinel 薄别名）→ `alert.json`（`check_type`+`rule_name`+`severity`+`urgency`+`group`+`evidence.contributing_params`+`suppression.applied[]`+`projection_summary`） | alert.json 就是派单决策的**唯一事实输入**；sentinelcore 已有告警风暴抑制 |
| 意图路由 | 8 意图 ×14 引擎、`INTENT_UNSUPPORTED_ON_HARNESS` 预检、`createDiagnosisRun` 统一入口 | 派单=按路由表选 intent 复用同一入口 |
| 记忆/知识 | 提案→HITL→复核修订（confirmed+reuse）→检索；共享分区/授权/复制；spawn 知识注入 | 派单 run 继承线的知识策略；派单 prompt 附既有经验条目 |
| 结果库 | 完成 chokepoint `upsertResultFromRun`（diagnosis.service ~1663）+ `claimSceneForRun` + `recordRunLocalObservations` | **同一 chokepoint 挂 dispatch 评估钩子**（唯一写入口纪律不变） |
| 复核队列 | `/api/reviews/queue`（提案/草稿/复核到期，`IDD_REVIEW_DUE_DAYS`） | 人工侧入口不变，incident 事件并入队列 items |
| provider 护栏 | 422/429/5xx 已分类（`provider-error.service`），harness availability 携带 last_provider_error | 派单执行器直接消费该分类做退避 |
| 迁移 | LATEST_SCHEMA_VERSION=13（v11 schedules / v12 grants / v13 scene_lines） | 新表从 **v14** 起，沿用惰性语句模式 |

## 2. 目标 / 非目标

**目标**
1. 定时增量拉数（per source+line watermark），全窗模式与手动拉取完全不受影响。
2. 每线一份 WatchPolicy：cadence、告警阈值覆盖、路由规则覆盖、静默窗、升级规则、通知通道。
3. watch 作业自动完成"拉数→快筛→评估→派单"闭环，无需人工点击。
4. 确定性路由表（可配置覆盖）+ 签名去重 + 升级上限 + 静默窗；每个派单决策可审计、可回放。
5. Incident 生命周期：`open → analyzing → advised → resolved`（含 auto-resolve 与人工 close），跨 run 关联。
6. 前端值守工作台：策略管理、incident 看板、派单链路可视化、通知配置、watchdog 健康。
7. 全程无人值守护栏：并发上限、预算退避、连续失败自动暂停 + 通知；HITL 门禁永不绕过（机器不能批准经验）。

**非目标**
- 不新写任何统计算法（检出仍全部由 sentinelcore 承担）。
- 不做参数自动下发（optimizer-loop 边界不变：只产出设计/处方，永不 dispatch 参数）。
- 不做跨线值班排班（人只用现有账号体系；通知渠道配置不区分班次）。
- 不改 chat/session 语义（409 知识作业边界维持）。

## 3. 架构总览

```
                         ┌────────────────────────────────────────────────┐
                         │                Scheduler (v11 复用)             │
                         │  tick(ms) → claimDue(lease 90s) → run due job   │
                         └──────┬─────────────────────────────────────────┘
                                │ kind='watch'（kind='pull_analyze' 原样保留）
                                ▼
                    ┌───────────────────────┐
                    │ WatchTaskRunner       │  PR3
                    │ 1) watermark 增量拉数  │  PR1
                    │ 2) createDiagnosisRun │
                    │    online-diagnosis   │
                    │ 3) 完成由 chokepoint  │
                    │    驱动后续            │
                    └──────────┬────────────┘
                               │ run completed（既有完成 chokepoint）
                               ▼
        ┌──────────────────────────────────────────────────────────┐
        │ DispatchEvaluator (PR4)  ← alert.json（唯一事实输入）        │
        │  signature = rule_name|group|sorted(params)|direction      │
        │  1) Incident upsert（PR5：同签名 open incident 归并）         │
        │  2) 路由表匹配（默认表 + WatchPolicy 覆盖）→ DispatchDecision │
        │  3) 护栏：静默窗 / 24h 同签名上限 / 预算/并发门               │
        └──────────────────────────┬───────────────────────────────┘
                                   │ decision (pending→dispatching)
                                   ▼
        ┌──────────────────────────────────────────────────────────┐
        │ DispatchExecutor (PR6)                                    │
        │  createDiagnosisRun({ intent: 路由结果, lineId, folder,   │
        │   question: 派单模板(incident 摘要+告警证据+经验条目) })      │
        │  → run completed 后 chokepoint 再评估（advised/升级）       │
        └──────────────────────────┬───────────────────────────────┘
                                   │
                    ┌──────────────┴───────────────┐
                    ▼                              ▼
          Incident 状态机 (PR5)            Notifier (PR7)
     open→analyzing→advised→resolved      webhook(签名/重试)
     (auto-resolve: 连续 N 窗无告警)       + 站内复核队列 items
                               │
                               ▼
        前端值守工作台 (PR8/PR9)：策略表单 · Incident 看板 · 派单卡
        · 时间线(SSE) · 通知配置 · watchdog 健康
```

**设计不变量（违反即评审打回）**
- I1 唯一写入口：Dispatch/Incident 只在完成 chokepoint 评估；任何旁路写入打回。
- I2 派单决策**确定性**：同一 (alert 证据, policy 版本) 必产生同一 decision；规则匹配过程全量落 `dispatch_decisions.match_trace`。
- I3 派单 run 与人工 run 无任何特权差异（同校验、同护栏、同审计）；owner = 线 owner。
- I4 机器永不批准经验/复核（HITL 门禁不变）；派单产物进入同一 HITL 队列。
- I5 统计零新增：路由只消费 alert.json 已有字段。
- I6 任何一步失败不得影响已完成的 watch run 的终态（与 upsertResultFromRun 同纪律，catch+warn+落审计）。

## 4. 数据模型（迁移 v14–v17，惰性语句模式）

### v14 `watch_policies`（每线一条，UPSERT）
```
line_id TEXT PK/UNIQUE REFERENCES production_lines
enabled INTEGER DEFAULT 0
cadence_minutes INTEGER (>=5)
window_rows INTEGER DEFAULT 240           -- 单次快筛窗口行数
threshold_overrides_json TEXT             -- {rule_name: {d2_limit|nelson_k...}} 可空
route_overrides_json TEXT                 -- [{match:{rule_name?,severity_min?,check_type?}, intent, priority}] 可空
quiet_hours_json TEXT                     -- {"start":"23:00","end":"06:00"} 线本地时
escalation_json TEXT                      -- {"same_signature_window_h":24,"max_dispatches":1,
                                          --   "escalate_to":"improvement-advisory","on_second":null}
auto_resolve_windows INTEGER DEFAULT 3    -- 连续 N 窗无告警 → auto-resolve
notify_webhook_id TEXT NULL               -- PR7
updated_by, created_at, updated_at
```

### v15 `source_watermarks`
```
id INTEGER PK
source_id TEXT, line_id TEXT, UNIQUE(source_id, line_id)
last_ts TEXT                              -- ISO-8601；NULL=从未拉过（回落全窗）
last_sha256 TEXT, updated_at
```

### v16 `incidents`
```
incident_id TEXT PK (INC-YYYYMMDD-xxxx)
line_id TEXT, signature TEXT, signature_group TEXT
status TEXT CHECK IN ('open','analyzing','advised','resolved','auto_resolved','closed')
first_seen_at, last_seen_at, windows_detected INTEGER, windows_clear INTEGER
severity_peak TEXT, title TEXT            -- 首告警 rule_name 人读摘要
payload_json TEXT                         -- 首告警 evidence 快照
resolved_by TEXT NULL                     -- auto|user:<id>
created_at, updated_at
INDEX(line_id, status); INDEX(signature)
```

### v17 `dispatch_decisions`
```
decision_id TEXT PK (DSP-…)
incident_id TEXT, run_id TEXT (watch run), line_id TEXT
intent TEXT, harness TEXT
status TEXT CHECK IN ('pending','dispatched','skipped','failed','suppressed')
reason TEXT                               -- human-readable 路由理由
match_trace_json TEXT                     -- 规则逐条匹配轨迹（I2）
window_end TEXT, idempotency_key TEXT UNIQUE (incident_id, intent, window_end)
dispatched_run_id TEXT NULL               -- 派生作业
created_at, updated_at
```

通知配置复用一张小表（PR7）：`notify_channels(id, line_id NULL=全局, kind='webhook', url, secret, events_json, enabled)`。全部新表走 v14–v17 一个迁移文件分步注册；`LATEST_SCHEMA_VERSION=17`；测试断言同步更新（吸取 v12/v13 教训：**迁移一旦发到 live DB 不可再改，只能往后追加**）。

## 5. 派单路由（默认路由表 + 确定性匹配）

**签名**：`sha1(rule_name | group | sorted(contributing_params) | direction)`（direction 来自 projection_summary/evidence 符号；无可得方向时省略）。与 sentinelcore 的 `suppression_key` 同族但独立计算（不依赖其内部格式）。

**默认路由表**（`route_overrides_json` 可按线覆盖，匹配=首条命中，priority 降序）：

| # | 条件（alert 证据） | 派发 intent | 理由（写入 decision.reason） |
|---|---|---|---|
| R1 | `check_type=multivariate` 且 severity=high | `deep-diagnosis` | 多变量联合超限需根因分析 |
| R2 | `check_type=spc` 且 rule∈{NELSON_R1,R5,R6} 且 severity=high | `quick-screen` 加密监视（临时 cadence/2，连续 2 窗仍在才升级 R3） | 单变量形态告警先加密观察 |
| R3 | 同签名在 `same_signature_window_h` 内第 2 次仍 high，且 policy.escalate_to 非空 | `improvement-advisory`（附 optimizer_seed 路径若可得） | 复发告警进入处方级 |
| R4 | `projection_summary` 漂移投影触限（sentinel 已有漂移投影） | `improvement-advisory` | 漂移将越限，提前处方 |
| R5 | severity=warn（未被 R2 捕获） | 不派单（记录 + incident open） | 低严重度只入看板 |
| R6 | `memory_search` 预检命中既有 confirmed 经验且方向一致 | 不自动派单，incident 标注 `known_pattern` + 通知 | 既往经验已可解释 |

匹配流程：R6 预检最先（省预算）→ R3（升级）→ R1/R4/R2 → R5 兜底。**每一步写入 match_trace**（I2）。规则引擎 ~120 行纯函数（`dispatch-rules.mjs`），零依赖可单测穷举。

**派单 prompt 模板**（PR6，`dispatch-prompt.mjs`）：`question` 字段（吸取 12-12 教训）+ 固定纪律段（数字来自脚本/引用 incident/勿照搬旧结论）+ incident 摘要（签名、首见、窗口数、历史派单）+ 告警证据 JSON + **既往经验条目（R6 预检所得，标注 known/confirmed）**。

## 6. 状态机

**Incident**：`open`(首次检出) → `analyzing`(存在 dispatched run 运行中) → `advised`(improvement-advisory/advisory 产物落盘) → `resolved`(后续窗口连续 `auto_resolve_windows` 窗无同签名告警 → `auto_resolved`；人工 close → `closed`)。同签名再次告警且已 resolved → 重开（新 incident 或 reopen，取 policy；默认 reopen 计数+1）。

**DispatchDecision**：`pending` → `dispatching`(拿到执行位) → `dispatched`(派生 run 创建成功，记 dispatched_run_id) / `skipped`(护栏命中：静默窗/去重/预算/并发满) / `failed`(创建失败，进入退避，可 run-now 重放) / `suppressed`(R6/R5)。**decision 不可变，重试产生新 decision 引用同一 idempotency 语义**（重放=新 window_end）。

**Watchdog 健康**：`schedulerHealth` 已有；增量暴露 `watch` 维度（due/running/last_error/连续失败计数），连续 N(默认 3) 次 failed → 自动 `pause` 该 schedule + 通知（PR7 事件 `schedule_auto_paused`）。

## 7. 前端交互渲染设计

### 7.1 信息架构
- `产线工作台（Lines）` 每线新增子页 **「值守」**（与知识台同级，复用 work-panel 子页模式）：
  - **策略卡**：enabled 开关（大号，带二次确认）、cadence/window_rows、阈值覆盖（可折叠 JSON 表单，逐规则行编辑）、路由覆盖（优先级列表拖拽排序）、静默窗（时间Range）、升级规则、自动消警窗数
  - **Watchdog 状态条**：下次拉数倒计时 · 租约/退避状态 · 连续失败计数 · `schedule_auto_paused` 横幅（一键 resume）
  - **Incident 看板**（核心）：状态泳道列 `open / analyzing / advised / resolved`（看板式卡片流）
    - 卡片：签名徽章（rule_name+severity 色带）· 首见/末见 · 窗口计数 · 静默中标记
    - 展开态：**派单链路图**（watch run → decision(s) → 派生 runs，垂直时间线，每个节点=可点击跳转 History 详情）· match_trace 折叠（"为什么派单给它"）· 告警证据表 · 相关经验条目（known_pattern 时）
    - 操作：静默本次 · 立即派单（重放）· 关闭事故 · 调整策略跳转
  - **通知配置卡**：webhook URL/secret（脱敏显示）/事件勾选/测试发送按钮（回显 200/签名样例）
- `历史（History）`：行内 incident 徽章 + 按 incident 过滤（下拉聚合自 incidents）；派生 run 显示 `DSP-xxx` 来源标记
- `结果（Results）`：详情抽屉新增 incident 关联段（同一 incident 的全部 run 链）
- `诊断工作台（Diagnose）`：顶部值守总览条（每线 chip：绿=正常轮询 / 黄=incident open / 红=派单运行中；点击直达该线值守页）

### 7.2 交互细节
- 数据获取：值守页 `GET /api/lines/:id/watch`（策略+health+incidents 聚合一次返回）；incident 更新走既有 WS 事件总线新增 `incident_update`/`dispatch_update` 事件（复用 SSE/WS 通道，**先订阅再操作**——12-08 教训）
- 策略保存：乐观锁 `updated_at` 冲突 409 → 提示刷新；enabled 从 false→true 必须先通过校验（缺源/缺 cadence 阻断并列出原因）
- 看板渲染：卡片增量 upsert（按 incident_id），状态变更动画仅过渡色带，避免整列重排
- 空态/错误态：无策略→引导卡（三步：绑源→配策略→启用）；webhook 测试失败显示后端原始错误码；watchdog 暂停态全程置顶横幅
- i18n：`watch.*` 命名空间 zh/en 全量补齐（沿用 sharedRetrieval/copyToLine 先例）

### 7.3 组件树
```
Lines/WatchPanel.vue
├─ WatchPolicyForm.vue        （v-model 策略；JSON 行编辑器复用 results 抽屉编辑经验）
├─ WatchdogHealthBar.vue      （倒计时/退避/auto_paused 横幅）
├─ IncidentBoard.vue
│  ├─ IncidentCard.vue        （泳道卡片；展开=DispatchChain.vue）
│  │   └─ DispatchChain.vue   （垂直时间线：watch run → decisions → runs）
│  └─ IncidentFilters.vue     （签名/严重度/时间）
├─ NotifyChannelCard.vue      （webhook 表单+测试）
└─ watch.api.js               （api/index.js 增补）
Diagnose/WatchOverviewStrip.vue（顶部每线 chip）
History: run 行 incident 徽章 + 过滤器
Results: 详情抽屉 IncidentSection.vue
```

## 8. PR 分解（每 PR：内容 / 文件 / 测试 / AC 验收）

### PR0 — 本计划文档
- 文件：本文件。AC：评审通过。

### PR1 — 增量采集游标
- 内容：`data-source.service` 支持 `from/to`（透传 sourceParams 查询）；`source_watermarks`（v15）读写；`/v1/data/pull` 与调度路径新增 `incremental: true`（读 watermark→拉数→成功后推进 watermark；拉取失败不推进）；文件名带窗口区间。**全窗模式零改动**。
- 文件：`services/data-source.service.mjs`、`db/migrations.mjs`、`routes/external.routes.mjs`、`services/schedule.service.mjs`
- 测试：fake 源（本地 fixture server）验证 watermark 推进/失败不推进/first-run 全窗回落；SSRF 路径回归
- AC：AC1.1 增量两次拉取第二次只含新行；AC1.2 失败保留 watermark；AC1.3 手动全窗不受影响

### PR2 — WatchPolicy 存储 + API
- 内容：v14 迁移 + `watch-policy.service`（upsert/get/validate：cadence≥5、静默窗格式、路由覆盖 schema、升级规则约束）+ `/api/lines/:id/watch/policy` GET/PUT（manage 权限，复用 `requireLineAction`）
- 测试：校验穷举（非法 cadence/重叠静默窗/未知 intent 拒绝）；权限（非 owner 404 语义与 line run 一致）
- AC：AC2.1 合法策略落库回读一致；AC2.2 非法字段 400 带字段级原因；AC2.3 非授权 403/404 与既有语义一致

### PR3 — watchdog watch 任务类型
- 内容：scheduler 支持创建 `kind='watch'`（复用 schedules 表加 `kind` 列迁移，默认 `'pull_analyze'` 兼容旧行）；tick 到期 → WatchTaskRunner：增量拉数(PR1) → `createDiagnosisRun(online-diagnosis, executeImmediately, lineId 继承)` → 完成 chokepoint 已驱动后续；租约/退避/auto-pause 复用；`watch` 健康维度
- 测试：fake harness 全链（到期→拉数→run 创建→终态）；租约互斥（双 tick 不双跑）；连续失败 3 次 auto-pause
- AC：AC3.1 到期自动产生 watch run 且 owner=线 owner；AC3.2 租约防重；AC3.3 auto-pause + 事件

### PR4 — DispatchEvaluator（决策引擎，纯函数+落库）
- 内容：v16/v17 迁移；`dispatch-rules.mjs`（§5 默认表+覆盖，纯函数）；`dispatch.service.evaluateForRun(runId)`：读 alert.json → 签名 → incident upsert(§6) → 决策落库（含 suppressed）；完成 chokepoint 挂钩（I1，catch+warn 纪律）
- 测试：规则表穷举（每种 check_type/severity/组合→期望 intent）；签名稳定性（乱序 params 同签名）；静默窗/去重/上限护栏；incident 归并与重开
- AC：AC4.1 MAHALANOBIS/high→deep-diagnosis 且 trace 完整；AC4.2 同签名第二窗不重复派发（suppressed 记录）；AC4.3 NELSON high 首发→加密监视（cadence 减半生效）；AC4.4 chokepoint 异常不影响 run 终态

### PR5 — Incident 生命周期
- 内容：状态机推进（analyzing/advised 检测派生 run 状态与产物）；auto-resolve（连续 N 窗 clear）；reopen；`/api/lines/:id/incidents` 列表+详情（含 decisions/runs 关联）；`/api/incidents/:id/close`
- 测试：状态机全迁移路径；auto-resolve 计数；reopen 计数
- AC：AC5.1 open→analyzing→advised 全链状态正确；AC5.2 3 窗无告警 auto_resolved；AC5.3 close 权限=线 manage

### PR6 — DispatchExecutor（派单执行）
- 内容：decision pending→执行（`createDiagnosisRun` 复用；intent/harness 取 policy 与全局默认；**question=派单模板**；知识策略继承；owner=线 owner；审计）；执行位接入 `executionQueue` 上限；provider 422/429 分类退避（复用 provider-error）；`POST /api/incidents/:id/dispatch-now` 重放
- 测试：mock harness 派单端到端（decision→run 创建→完成→incident→advised）；预算失败退避与重放；并发满 skipped
- AC：AC6.1 派生 run 绑线且 owner 正确；AC6.2 prompt 含 incident 摘要+经验条目（快照断言）；AC6.3 失败退避后 run-now 可重放

### PR7 — 通知通道
- 内容：`notify_channels` 表 + CRUD + HMAC 签名 payload（`X-IDD-Signature`）+ 事件集（incident_opened/advised/resolved、dispatch_dispatched/skipped、schedule_auto_paused）+ 重试(3 次指数) + 测试发送端点；站内侧：复核队列 items 并入 incident 事件
- 测试：本地 receiver 断言签名/事件体；重试与禁用
- AC：AC7.1 webhook 收到签名正确的 incident_opened；AC7.2 测试发送回显；AC7.3 通道禁用零外发

### PR8 — 前端值守工作台
- 内容：§7 全部（WatchPanel 五卡 + 看板 + WS 事件接入 + i18n）
- 测试：组件单测（策略校验/看板 upsert/状态色带）；Playwright 冒烟（建策略→启用→看板出现 chip）
- AC：AC8.1 策略表单校验阻断并列出原因；AC8.2 incident 卡展开可见派单链与 match_trace；AC8.3 WS 增量更新不整列重排

### PR9 — History/Results/Diagnose 集成
- 内容：§7.1 的 History 徽章/过滤、Results 关联段、Diagnose 总览条
- 测试：组件单测 + 冒烟
- AC：AC9.1 派生 run 在 History 带 DSP 来源；AC9.2 总览条三色正确

### PR10 — 端到端验收 + 文档
- 内容：E2E 双窗口剧本（T1 正常窗：watch→无告警→无派单；T2 异常窗：多变量 high→incident open→deep-diagnosis 自动派发→advised；T3 第三窗复发→升级 improvement-advisory；T4 连续 3 清窗→auto_resolved+通知）。mock harness 跑全链 + 真实 omp/qwen-flash 跑 T2 一轮。文档：`docs/watchdog-dispatch.md`（架构/契约/运维手册）+ `docs/api-external.md` 增补 watch/notify 契约 + 本计划回填 AC 结果表
- AC：AC10.1 四个剧本全绿；AC10.2 真实模型轮产物齐套；AC10.3 Mimosa 0 findings；AC10.4 全量测试套件绿

## 9. 测试与验收总策略

- 每 PR 后端测试随仓库电池跑（fake CLI/fake harness，零预算）；涉及引擎的仅 PR10 用一次真实模型。
- 决策引擎为纯函数：**穷举单测**是主要质量手段（规则表 × 输入组合）。
- 全程遵守：测试不脏 fixtures（`.tmp-fixtures-*`）；Playwright `--channel=chrome`+先建目录；后台服务 `--detach`；`NODE_USE_ENV_PROXY` 代理环境（本机当前网络）。
- 每合一个 PR：Mimosa pre-commit 门禁（HIGH 即拦）。

## 10. 风险与对策

| 风险 | 对策 |
|---|---|
| 派单风暴（大面积告警×自动派发） | 签名去重+24h 上限+并发队列上限+R6 经验预检省预算+R5 warn 不派单 |
| provider 预算耗尽致值守瘫痪 | 422 分类退避 + schedule auto-pause + 通知；恢复后 run-now 重放 |
| 迁移发 live 后再改（v12/v13 教训） | v14–v17 一次设计冻结；追加-only；测试断言随版本走 |
| 派单 run 与人工 run 抢执行位 | 派单 decision 入同一 `executionQueue`，上限可配（值守模式建议 ≤1） |
| 前端长轮询风暴 | WS 事件总线增量推送；看板 upsert 渲染 |
| 静默窗时区 | policy 存线本地时偏移 + 转换单测（DST 不适用场景说明写入文档） |

## 11. 里程碑

| PR 组 | 交付物 | 依赖 |
|---|---|---|
| M1 = PR1–PR3 | 定时增量快筛自动跑通（无派单） | — |
| M2 = PR4–PR6 | 异常自动派单闭环（后端全量） | M1 |
| M3 = PR7 | 通知 | M2 |
| M4 = PR8–PR9 | 前端值守工作台 | M2 |
| M5 = PR10 | E2E+文档+真实模型验收 | 全部 |
