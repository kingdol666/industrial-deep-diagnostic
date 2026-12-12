# 开发计划：值守监控与异常派单系统（Watchdog & Dispatch）— 2026-12-12 rev2

> 状态：**待评审（rev2，吸收评审意见重写）**。评审通过后按 PR1–PR12 顺序开发，每 PR 独立验收合并。
> rev2 增量：① 前端/API 可配置**任务描述（task_brief）**的定时作业；② **专用值班会话** + 每轮执行前**自动压缩**；③ **派单 skill 完整设计**（`industrial-watch-dispatch` 薄契约）；④ **API 契约先行**（console + external 全表）；⑤ 无人值守**禁用 Ask 块**纪律；⑥ PR 重排为 12 个，后端先行、前端殿后。
> 上位背景：`docs/acceptance/unattended-baseline-acceptance-2026-12-12.md` §8。

## 0. 一句话目标

用户在前端（或 API）为产线配置一份**值守策略**（含自撰**任务描述**），系统即按 cadence **增量拉数 → 压缩值班会话 → 自动快筛 → 确定性路由派单**到对应 skill 诊断；每轮结果**完整记入该线专属的值班会话**（含压缩标记与全部 run/incident/decision 引用，有迹可循）；Incident 贯穿"检出→分析→处方→消警"。**监控+派单+值班会话，无人值守但处处可审计、可回放。**

## 1. 背景与现状盘点（复用底座）

| 底座 | 现状 | 本计划如何用 |
|---|---|---|
| 调度器 v11 | `data_schedules`/`data_schedule_runs`、90s 租约、退避 5m→1h、tick 开关、run-now/pause/resume、`sourceForLine` 强制绑定 | schedules 加 `kind` 列（`pull_analyze` 保留，新增 `watch`）；租约/退避/auto-pause 全复用 |
| 采集 | `/v1/data/pull` 命名源 + SSRF 守卫 + 侧车 + 容忍校验 | 加**增量游标 watermark**，全窗模式零改动 |
| 快筛 | `online-diagnosis` 意图 → `alert.json`（`check_type`+`rule_name`+`severity`+`urgency`+`group`+`evidence.contributing_params`+`suppression`+`projection_summary`） | 派单决策唯一事实输入；sentinelcore 风暴抑制已备 |
| 会话存储 | `diagnostic_runs.session_id`（每 run）+ `chat_sessions`/`chat_messages`（对话）；事件流 per-run 封顶（默认 2 万行）+ snapshot events_limit | **值班会话是新第一等实体**（见 §6）：per-line 持久、跨 run、按周期追加；不复用 chat_sessions（语义不同：值班会话=机器写的运营台账，chat=人机对话） |
| 长期记忆 | line_memory 共识（≥3 独立窗）+ 提案→HITL→复核修订检索 | 与值班会话**互补分层**：值班会话=运营时间线（逐轮），line_memory=沉淀共识（跨轮）。派单 prompt 两者都注入 |
| 完成 chokepoint | `upsertResultFromRun` + `claimSceneForRun` + `recordRunLocalObservations`（diagnosis.service ~1663，唯一写入口） | **dispatch 评估与值班会话落账同点挂钩** |
| Ask 块 | `awaiting_input` 可暂停可恢复；UI AnswerBar | **无人值守作业禁用 AskUserQuestion**（见 §7 纪律 D4） |
| provider 护栏 | 422/429/5xx 分类 + 退避 | 派单执行器直接消费 |
| 迁移 | LATEST=13 | v14–v18 一次冻结、追加-only（v12/v13 教训） |

## 2. 目标 / 非目标

**目标**
1. **前端/API 配置即作业**：配置参数 + 自撰任务描述 → 定时作业自动执行；API 亦可全量配置与触发。
2. 增量拉数（per source+line watermark），手动全窗零影响。
3. 派单路由**确定性**可回放（match_trace 全落库），默认表+per-line 覆盖。
4. **专用值班会话**：每线一份，逐轮完整记录（窗口/告警/决策/incident 流转/产物指针）；**每轮执行前自动压缩**（确定性、零 LLM、预算受控），digest 注入本轮 prompt 并快照落盘。
5. **派单 skill**（`industrial-watch-dispatch`）双协议契约：watch 快筛协议 + 派单诊断协议，含无人值守纪律。
6. Incident 生命周期 `open→analyzing→advised→resolved`（auto-resolve/reopen/closed）。
7. 通知（webhook+HMAC）+ 值守工作台前端（策略表单/看板/**会话线程视图**/健康条）。
8. 无人值守护栏：并发上限、预算退避、连续失败自动暂停+通知；**HITL 门禁永不绕过**。

**非目标**
- 不新增统计算法（检出全部由 sentinelcore 承担）。
- 不做参数自动下发（optimizer-loop 边界不变）。
- 压缩器默认**零 LLM**（确定性摘要）；LLM 辅助摘要留作后续可选项，不进本计划验收。
- 不改 chat/续聊语义（409 知识作业边界维持）；值班会话不接入 chat续写。

## 3. 架构总览

```
                        ┌────────────────────────────────────────────────┐
                        │                Scheduler (v11 复用)             │
                        │  tick → claimDue(lease 90s) → due job           │
                        └──────┬─────────────────────────────────────────┘
                               │ kind='watch'（策略 enabled ⇒ schedule）
                               ▼
                   ┌─────────────────────────────────────────┐
                   │ WatchTaskRunner (PR3)                    │
                   │ 0) WatchSessionCompactor.compact()       │ ← PR4：每轮执行前压缩
                   │    → digest（预算受控，确定性）             │
                   │ 1) 增量拉数（watermark，PR1）              │
                   │ 2) createDiagnosisRun(online-diagnosis,  │
                   │    question = task_brief(模板渲染)         │
                   │       + session_digest                   │
                   │       + 无Ask纪律段)                      │
                   │ 3) digest 快照 → 00_input/context/        │
                   │    watch_session_digest.json（有迹可循）    │
                   └───────────┬─────────────────────────────┘
                               │ run completed（既有完成 chokepoint）
                               ▼
       ┌───────────────────────────────────────────────────────────┐
       │ 完成 chokepoint（唯一写入口，I1）                              │
       │  upsertResultFromRun → claimScene → observations            │
       │  → WatchSession.appendCycle(runId)（PR4：逐轮完整落账）        │
       │  → DispatchEvaluator.evaluateForRun(runId)（PR5）            │
       └───────────┬───────────────────────────────────────────────┘
                   │ signature = sha1(rule|group|params|direction)
                   ▼
       ┌───────────────────────────────────────────────────────────┐
       │ DispatchEvaluator (PR5)：incident upsert + 路由表匹配        │
       │  + 护栏（静默窗/24h上限/预算并发门）→ DispatchDecision         │
       └───────────┬───────────────────────────────────────────────┘
                   ▼
       ┌───────────────────────────────────────────────────────────┐
       │ DispatchExecutor (PR7)：派单 run（intent 路由结果，           │
       │  question=派单模板+incident 摘要+经验条目+无Ask纪律）           │
       │  完成 → chokepoint 再评估（升级/消警）                         │
       └───────────┬───────────────────────────────────────────────┘
                   ▼
        Incident 状态机(PR6) · Notifier(PR9) · 工业值守skill协议(PR8)
                   ▼
        前端值守工作台(PR10/11)：策略表单(任务描述)·Incident看板·派单链
        · 值班会话线程视图(压缩标记)·通知配置·健康条
```

**设计不变量（违反即打回）**
- I1 唯一写入口：Dispatch/Incident/值班会话只在完成 chokepoint（及 run-now 显式入口）评估落账；旁路写入打回。
- I2 派单决策确定性：同 (alert 证据, policy 版本) 必产生同 decision；`match_trace` 全落库。
- I3 派单 run 与人工 run 无特权差异；owner = 线 owner；同校验同护栏同审计。
- I4 机器永不批准经验/复核；派单产物进同一 HITL 队列。
- I5 统计零新增：路由只消费 alert.json 已有字段；压缩器只做计数/直方图/截尾。
- I6 任何后置步骤失败不得扰动 run 终态（catch+warn+审计，与 upsertResultFromRun 同纪律）。
- I7 **压缩确定性**：同会话状态必产出同 digest（无随机、无时钟依赖输出——时间字段来自 entry 数据而非 now()）；digest 有版本号，schema 变更时 prompt 里带版本说明。

## 4. 数据模型（迁移 v14–v18，一次冻结、追加-only）

### v14 `watch_policies` + schedules.kind
```sql
ALTER TABLE data_schedules ADD COLUMN kind TEXT NOT NULL DEFAULT 'pull_analyze';
CREATE TABLE watch_policies (
  line_id TEXT PRIMARY KEY,            -- 每线一份（UUID，与 lines 一致）
  enabled INTEGER NOT NULL DEFAULT 0,
  cadence_minutes INTEGER NOT NULL,                 -- >=5
  window_rows INTEGER NOT NULL DEFAULT 240,         -- 单次快筛窗口行数
  task_brief TEXT NOT NULL,                         -- 用户自撰任务描述（<=2000 字，模板变量见 §6.3）
  threshold_overrides_json TEXT,                    -- {rule_name:{...}} 可空
  route_overrides_json TEXT,                        -- [{match:{...},intent,priority}] 可空
  quiet_hours_json TEXT,                            -- {"start":"23:00","end":"06:00"} 线本地时
  escalation_json TEXT,                             -- {same_signature_window_h:24,max_dispatches:1,
                                                    --  escalate_to:'improvement-advisory'}
  auto_resolve_windows INTEGER NOT NULL DEFAULT 3,
  session_digest_max_chars INTEGER NOT NULL DEFAULT 1600,
  session_tail_entries INTEGER NOT NULL DEFAULT 8,
  notify_channel_id TEXT,
  updated_at TEXT NOT NULL, updated_by INTEGER
);
```

### v15 `source_watermarks`
```sql
CREATE TABLE source_watermarks (
  id INTEGER PRIMARY KEY,
  source_id TEXT NOT NULL, line_id TEXT NOT NULL,
  last_ts TEXT,                        -- ISO-8601；NULL=从未拉过（首跑回落全窗）
  last_sha256 TEXT, updated_at,
  UNIQUE(source_id, line_id)
);
```

### v16 `incidents`
```sql
CREATE TABLE incidents (
  incident_id TEXT PRIMARY KEY,        -- INC-YYYYMMDD-xxxx
  line_id TEXT NOT NULL, signature TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open','analyzing','advised','resolved','auto_resolved','closed')),
  first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL,
  windows_detected INTEGER NOT NULL DEFAULT 1, windows_clear INTEGER NOT NULL DEFAULT 0,
  severity_peak TEXT NOT NULL, title TEXT NOT NULL,
  payload_json TEXT,                   -- 首告警 evidence 快照
  resolved_by TEXT, reopen_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX idx_incidents_line_status ON incidents(line_id, status);
CREATE INDEX idx_incidents_signature ON incidents(signature);
```

### v17 `dispatch_decisions`
```sql
CREATE TABLE dispatch_decisions (
  decision_id TEXT PRIMARY KEY,        -- DSP-YYYYMMDD-xxxx
  incident_id TEXT NOT NULL, run_id TEXT NOT NULL, line_id TEXT NOT NULL,
  intent TEXT NOT NULL, harness TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','dispatching','dispatched','skipped','failed','suppressed')),
  reason TEXT NOT NULL, match_trace_json TEXT NOT NULL,
  window_end TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,   -- sha1(incident_id|intent|window_end)
  dispatched_run_id TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX idx_decisions_incident ON dispatch_decisions(incident_id);
```

### v18 `watch_session_entries`（值班会话，append-only）
```sql
CREATE TABLE watch_session_entries (
  id INTEGER PRIMARY KEY,
  line_id TEXT NOT NULL,
  seq INTEGER NOT NULL,                -- per-line 单调递增（UNIQUE(line_id,seq)）
  kind TEXT NOT NULL CHECK (kind IN ('cycle','dispatch','incident','system','compaction')),
  refs_json TEXT NOT NULL,             -- {run_id?,incident_id?,decision_id?,window?} 全部可溯引用
  title TEXT NOT NULL,
  content_json TEXT NOT NULL,          -- 结构化全文（完整数据，非摘要）
  content_text TEXT NOT NULL,          -- 渲染文本（前端气泡/审计导出用）
  digest_snapshot TEXT,                -- 该 entry 时点的会话 digest（kind=cycle 附带，回放用）
  created_at TEXT NOT NULL
);
CREATE INDEX idx_wsession_line_seq ON watch_session_entries(line_id, seq DESC);
```

`notify_channels`（v18 内同批）：`(id, line_id NULL=全局, kind='webhook', url, secret, events_json, enabled, created_at)`。

**完整性语义**：`content_json` 存该轮**全量结构化结果**（窗口 from/to、行数、告警直方图、全部 decision、incident 增量、产物路径），`content_text` 是渲染文本——"完整记录"由 JSON 承担，文本仅为人读渲染；产物本体仍在 run workspace（entry 持指针）。

## 5. 派单路由（默认表 + 确定性匹配）

**签名**：`sha1(rule_name | group | sorted(contributing_params) | direction)`（direction 取自 projection/evidence 符号；缺省省略）。

**默认路由表**（`route_overrides_json` 可覆盖；首条命中；逐条写 match_trace）：

| # | 条件 | 派发 | 理由示例 |
|---|---|---|---|
| R6 | `memory_search` 预检命中 confirmed 经验且方向一致 | 不派单；incident 标 `known_pattern` + 通知 | 既往经验已可解释 |
| R3 | 同签名 `same_signature_window_h` 内第 2 次仍 high 且 policy.escalate_to 非空 | `improvement-advisory` | 复发告警进入处方级 |
| R1 | `multivariate` + high | `deep-diagnosis` | 多变量联合超限需根因 |
| R4 | `projection_summary` 漂移投影触限 | `improvement-advisory` | 漂移将越限提前处方 |
| R2 | `spc` NELSON_R1/R5/R6 + high（首发） | `quick-screen` 加密监视（cadence/2，连续 2 窗仍在→升级 R3/R1） | 单变量形态先加密观察 |
| R5 | 其余（warn 等） | 不派单（incident open + 看板） | 低严重度只入看板 |

匹配次序 R6→R3→R1→R4→R2→R5。引擎为 `dispatch-rules.mjs` 纯函数（~120 行，零依赖，穷举单测）。

## 6. 值班会话与自动压缩（本次评审核心增量）

### 6.1 语义
- **每线一份**值班会话（`watch_session_entries` 按 line_id 的 append-only 序列），由机器写入，前端按"运营会话线程"渲染：`system`（策略变更/启停）、`cycle`（每轮快筛结果全文）、`dispatch`（每次派单决策+派生 run）、`incident`（状态流转）、`compaction`（每次压缩记录）。
- 与 chat 会话**刻意分离**：值班会话不需要模型在环，是**运营台账 + 上下文载体**；它喂给下一轮的 prompt（digest），而非被 chat 续写。

### 6.2 压缩器（`watch-session-compactor.mjs`，纯函数）
**触发时机**：① 每轮 watch 作业执行**前**（WatchTaskRunner 第 0 步，评审要求）；② entries 数超过阈值（默认 200，顺带执行）；③ 手动 API。
**算法（确定性，I7）**：
```
digest = {
  v: 1,
  tail:      最近 K 条 entry 的紧凑渲染（K=session_tail_entries，默认 8；按字符预算裁剪）
  stats:     { total_cycles, first_cycle_at, last_cycle_at,
               signature_histogram(top10), incidents_open[], incidents_advised[],
               dispatch_stats {total, dispatched, suppressed, failed},
               last_advisories[top3 摘要], auto_paused? }
}
预算：总字符 ≤ session_digest_max_chars（默认 1600）。
裁剪顺序：tail K 递减 → tail 单条截断 → stats.hist 降为 top5 → stats.last_advisories 降为 top1。
stats 骨架永不裁剪（保证下一轮永远知道"开了哪些 incident、派过什么"）。
```
**落盘（有迹可循的三重保障）**：
1. 压缩动作本身追加一条 `kind='compaction'` entry（含输入 seq 范围、输出字符数、digest 全文）——**压缩行为本身可回放**；
2. digest 快照写入本轮 run 的 `00_input/context/watch_session_digest.json`——**本轮模型看到了什么，事后可查证**；
3. `cycle` entry 附带 `digest_snapshot` 字段——任意时点可重建"当时上下文"。

### 6.3 task_brief（用户自撰任务描述）模板渲染
- 策略表单多行文本（≤2000 字），支持模板变量（渲染期替换，未知变量原样保留并在 UI 黄点提示）：
  `{{line_name}}` `{{window_from}}` `{{window_to}}` `{{window_rows}}` `{{session_digest}}` `{{date}}`
- 渲染顺序：task_brief → 追加"值班会话摘要"段（digest）→ 追加**无人值守纪律段**（固定文案，见 §7 D 段）→ 作为 run 的 `question`（**吸取 12-12 教训：外发字段名是 `question`**）。
- 压缩注入上限：digest 段独立计预算，超预算时按 §6.2 裁剪顺序收缩，**绝不挤占 task_brief 原文**。

## 7. 派单 skill 设计：`industrial-watch-dispatch`（薄契约 skill）

定位对标 `industrial-doe-orchestrator`（薄契约、不引入新统计）。两个被 agent 执行的角色共用一份协议：

**SKILL.md 结构**
- frontmatter：`name: industrial-watch-dispatch`；description 覆盖触发词（值守快筛/定时诊断/派单复诊/incident 复诊/unattended watch）
- **协议 W（watch 快筛，无人值守轮）**：
  - D1 先 `memory_search` 检索本线经验（复用既有 idd_memory 工具路径），结果进"既往经验检索"小节
  - D2 **禁止调用 AskUserQuestion / hitl 任何等待人工的块**（无人值守；不确定处按保守假设继续并在报告"假设与保守项"小节声明）——引擎侧同批加保险：watch/派单 run 的 prompt 注入 no-ask 指令（PR3/PR7）
  - D3 数字全部来自脚本输出；报告结构固定：既往经验检索 → 快筛结论（先行）→ 告警明细 → 假设与保守项
  - D4 报告完成后 `memory_propose` 提交本轮观察（内容将进入值班会话与 HITL 队列）
- **协议 D（派单复诊，incident 上下文）**：
  - 必读输入：`00_input/context/incident_context.json`（Executor 落盘：签名、首见、窗口数、历史派单、match_trace、经验条目）
  - 结论必须逐条回应：incident 是否复现 → 与既往经验一致/矛盾 → 处方或"需更多数据"（诚实 exit 语义沿用）
  - 禁止重跑与 incident 无关的全量分析（预算纪律）
- 输出契约：`session` 面向值班会话的**结论摘要规范**（≤500 字，量化，含引用 run 文件路径）——Executor 据此写 `dispatch` entry
- 资源：`references/protocols/watch.md`、`dispatch.md`；`schemas/watch_conclusion.schema.json`（校验脚本复用 `validate.mjs`）
- 镜像同步：改 `.claude/skills/` 后必须 `node scripts/sync-harness-skills.mjs`（`.agents/`+`.hermes/` 镜像，`--check` 防漂移）
- 挂接方式：watch/派单 run 的 prompt 指向 `skill://industrial-watch-dispatch`（OMP 经 claude provider 发现；协议全文经 SKILL_PATH 读取）——**协议是 skill 文件，路由是后端纯函数**，职责分离。

## 8. 状态机

- **Incident**：`open` →（存在派单 run 运行中）`analyzing` →（advisory 产物落盘）`advised` →（连续 `auto_resolve_windows` 窗无同签名告警）`auto_resolved` /（人工）`closed`；已 resolved 再检出 → reopen（`reopen_count+1`，回到 open）。
- **DispatchDecision**：`pending → dispatching → dispatched|skipped|failed|suppressed`；重放=新 decision（新 window_end），decision 不可变。
- **Watchdog 健康**：`schedulerHealth` 增 watch 维度（due/running/last_error/连续失败）；连续 3 次 failed → 自动 pause schedule + 通知事件 `schedule_auto_paused`。

## 9. API 设计（契约先行；全部走既有 authGuard/权限模型）

### 9.1 Console API（登录会话/API token，线权限 `requireLineAction('manage'|'run')`）

| 方法/路径 | 语义 | 请求 → 响应要点 |
|---|---|---|
| `GET /api/lines/:lineId/watch/policy` | 读策略（含 enabled/cadence/task_brief/全部 JSON 段） | → `{policy, validation_hints[]}` |
| `PUT /api/lines/:lineId/watch/policy` | UPSERT 策略（manage） | body=完整策略；→ `{policy}`；409 乐观锁（`updated_at` 不匹配）；400 字段级原因 |
| `POST /api/lines/:lineId/watch/enable` \| `/disable` | 启停（=创建/暂停 kind='watch' schedule；enabled=true 前置校验：源绑定存在、cadence 合法、task_brief 非空） | → `{schedule_id, next_run_at}`；校验失败 400 `WATCH_POLICY_INVALID`+原因清单 |
| `POST /api/lines/:lineId/watch/run-now` | 立即执行一轮（run 权限） | → 202 `{run_id}`（复用 task 体系） |
| `GET /api/lines/:lineId/watch/overview` | 策略+健康+next_run+incident 计数（前端一次取全） | → `{policy, health, next_run_at, incidents:{open,advised,...}}` |
| `GET /api/lines/:lineId/watch/session?page=&page_size=&kind=` | 值班会话条目（新→旧分页；kind 过滤） | → `{items[], total}`；entry 含 refs/title/content_json/content_text/digest_snapshot |
| `GET /api/lines/:lineId/watch/session/digest` | 当前压缩摘要预览（不触发压缩） | → `{digest, budget_chars, used_chars, tail_entries}` |
| `POST /api/lines/:lineId/watch/session/compact` | 手动压缩（manage） | → `{digest, entry_seq}` |
| `GET /api/lines/:lineId/watch/incidents` · `GET /api/incidents/:id` · `POST /api/incidents/:id/close` · `POST /api/incidents/:id/dispatch-now` | incident 查询/关闭/立即派单（重放） | 见 §11 PR5/PR7 |

### 9.2 External API（`/api/external/v1/watch/*`，API token 友好；线权限同 console 语义）

| 方法/路径 | 语义 |
|---|---|
| `PUT /v1/watch/policies` | body `{lineId, ...策略字段, taskBrief}` → upsert（幂等）；响应同 console |
| `GET /v1/watch/policies?lineId=` | 读策略 |
| `POST /v1/watch/run-now` | body `{lineId}` → 202 `{run_id, task 链接}` |
| `GET /v1/watch/session?lineId=&page=` | 值班会话读取（外部审计/集成） |
| `GET /v1/watch/overview?lineId=` | 健康+incident 计数 |
| `GET /v1/capabilities` | 增补 `watch:{policy_fields, events[]}` 声明（发现性） |

### 9.3 WS/SSE 事件（既有事件总线增补，先订阅再操作）
`incident_update {incident_id, status,…}` · `dispatch_update {decision_id, status, dispatched_run_id?}` · `watch_cycle {line_id, run_id, alerts_count}` · `watch_health {line_id, auto_paused?}`。全部带 `line_id` 便于前端按线过滤。

## 10. 前端交互渲染设计（后端 API 定稿后再实施）

### 10.1 信息架构
- **Lines ▸ 值守子页**（五区）：
  1. **策略卡**：enabled 大开关（启用前置校验失败→阻断并列原因）；cadence/window_rows；**任务描述多行编辑器**（task_brief，≤2000 字，模板变量工具条插入 + 未知变量黄点提示 + 实时渲染预览）；阈值/路由覆盖行编辑器；静默窗；升级规则；自动消警窗数；digest 预算/tail 高级折叠项
  2. **Watchdog 状态条**：下次执行倒计时 · 租约/退避 · 连续失败 · auto_paused 横幅（一键 resume）· run-now 按钮
  3. **Incident 泳道看板**（open/analyzing/advised/resolved）：卡片（签名徽章/严重度色带/窗口计数/静默标记）；展开=派单链时间线（watch run→decisions→派生 runs，节点可跳 History）+ match_trace 折叠（"为什么派给它"）+ incident_context 预览；操作：静默/立即派单/关闭
  4. **值班会话线程视图**（本次新增核心）：仿会话流 UI——气泡按 kind 着色（system 灰/cycle 蓝/dispatch 紫/incident 橙/compaction 虚线分隔条）；每气泡头显示 seq/kind/时间，体渲染 content_text，脚注 refs 徽章（run/incident/decision 可点击跳转）；顶部工具条：kind 过滤、按 run 跳转、导出（JSONL/文本）、**压缩标记渲染**（compaction 条目为跨气泡分隔线，悬停显示该次 digest 全文）；新条目 WS 增量插入（不整列表重绘）
  5. **通知配置卡**：webhook/secret（脱敏）/事件勾选/测试发送（回显签名样例）
- **Diagnose 顶部总览条**：每线 chip（绿=正常轮询/黄=incident open/红=派单运行中/灰=未启用；auto_paused 加 ⏸ 角标）点击直达值守页
- **History**：run 行 incident 徽章 + incident 过滤器；派生 run 带 `DSP-xxx` 来源标记
- **Results**：详情抽屉 incident 关联段（同 incident 全部 run 链）

### 10.2 交互与状态
- 读取：值守页 `GET overview` 一次取全；会话/看板走 WS 增量（`watch_*`/`incident_*`/`dispatch_*`）
- 策略保存乐观锁：409 → 提示刷新合并；启用失败 400 → 原因清单逐条定位到表单字段
- 会话线程：进入页面拉最近 50 条，向上滚动翻页；新 entry 头部"↓ 新条目"浮标
- i18n：`watch.*` zh/en 全量（含空态/错误态/auto_paused 文案）

### 10.3 组件树
```
Lines/WatchPanel.vue
├─ WatchPolicyForm.vue        （含 TaskBriefEditor：模板变量工具条+预览）
├─ WatchdogHealthBar.vue
├─ IncidentBoard.vue ─ IncidentCard.vue ─ DispatchChain.vue
├─ WatchSessionThread.vue     （会话线程：EntryBubble.vue × n + CompactionDivider.vue）
└─ NotifyChannelCard.vue
Diagnose/WatchOverviewStrip.vue；History incident 徽章；Results IncidentSection.vue
```

## 11. PR 分解（12 个，每 PR：内容/文件/测试/AC）

### PR0 — 本计划（rev2）
AC：评审通过。

### PR1 — 增量采集游标
内容：`data-source.service` 支持 `from/to`；v15 `source_watermarks`；pull `incremental:true`（读游标→拉→成功推进/失败不推进；首跑回落全窗）；文件名带窗口区间；全窗零改动。
文件：`services/data-source.service.mjs`、`db/migrations.mjs`、`routes/external.routes.mjs`、`services/schedule.service.mjs`。
测试：fixture 源推进/不推进/首跑回落；SSRF 回归。
AC：AC1.1 二次拉取只含新行；AC1.2 失败保留游标；AC1.3 手动全窗不变。

### PR2 — WatchPolicy + 任务描述 + Console/External API
内容：v14（watch_policies + schedules.kind）；`watch-policy.service`（校验：cadence≥5、task_brief 非空≤2000、模板变量白名单、静默窗、路由覆盖 schema、升级约束）；§9.1 policy/enable/disable/run-now/overview + §9.2 external policies/run-now（run-now → WatchTaskRunner，PR3 落地前返回 501 WATCH_NOT_READY，保证契约先冻结）。
测试：校验穷举；权限（非 owner 404/403 与 line 语义一致）；external token 路径；乐观锁 409。
AC：AC2.1 合法策略落库回读一致；AC2.2 非法 400 字段级；AC2.3 external 与 console 同权语义；AC2.4 契约冻结（501 语义）。

### PR3 — watchdog watch 任务类型（含任务描述渲染 + 无 Ask 纪律注入）
内容：WatchTaskRunner：到期 → 增量拉数 → `createDiagnosisRun(online-diagnosis, executeImmediately, lineId, owner=线 owner)`；question = task_brief 模板渲染（`{{window_*}}` 等）+ 固定无人值守纪律段（D2 无 Ask 指令注入 prompt）；租约/退避/auto-pause 复用；健康 watch 维度 + `watch_cycle`/`watch_health` 事件。
测试：fake harness 全链；双 tick 租约互斥；连续 3 失败 auto-pause；模板渲染快照（未知变量原样保留）。
AC：AC3.1 到期自动产 run 且 question 含 task_brief 原文；AC3.2 租约防重；AC3.3 auto-pause+事件；AC3.4 prompt 含无 Ask 指令。

### PR4 — 值班会话 + 自动压缩（评审核心）
内容：v18 `watch_session_entries`(+notify_channels 表建表延后 PR9 使用)；`watch-session.service`（append：cycle/dispatch/incident/system/compaction；seq 分配）；`watch-session-compactor.mjs`（§6.2 确定性算法+预算裁剪）；WatchTaskRunner 第 0 步接入（压缩→digest 注入 question 独立段→快照 `00_input/context/watch_session_digest.json`）；chokepoint 挂 `appendCycle`（全量 content_json：窗口/行数/告警直方图/决策/incident 增量/产物路径）；§9.1 session 三端点。
测试：压缩器 golden 全量（同输入同输出断言 I7）；预算裁剪序（tail→截断→hist→advisories）；stats 骨架永不裁剪；快照文件与 digest 一致；chokepoint 异常不扰终态。
AC：AC4.1 每轮前 digest 注入且快照落盘；AC4.2 cycle entry 含全量结构化结果+产物指针；AC4.3 压缩 entry 可回放（输入 seq 范围+输出全文）；AC4.4 同状态同 digest。

### PR5 — DispatchEvaluator（决策引擎）
内容：v16/v17；`dispatch-rules.mjs` 纯函数（§5 默认表+覆盖）；`dispatch.service.evaluateForRun`（签名→incident upsert→护栏→决策落库+`dispatch` entry 落账）；R6 预检（memory_search 服务级）；chokepoint 挂钩（I1/I6）。
测试：规则穷举；签名稳定性（乱序 params 同签名）；静默窗/去重/上限；incident 归并重开；trace 完整性。
AC：AC5.1 MAHALANOBIS/high→deep-diagnosis 且 trace 完整；AC5.2 24h 同签名第二窗 suppressed；AC5.3 NELSON high 首发→加密监视生效；AC5.4 R6 命中不派单+known_pattern。

### PR6 — Incident 生命周期
内容：状态机推进（analyzing/advised 检测派生 run 状态与产物）；auto-resolve/reopen/close；incident 查询 API + `incident_context.json` 生成器（供 PR7 派单与 PR8 协议消费）；`incident_update` 事件。
测试：全迁移路径；auto-resolve 计数；reopen；close 权限。
AC：AC6.1 open→analyzing→advised 正确；AC6.2 3 清窗 auto_resolved；AC6.3 context JSON 与库一致。

### PR7 — DispatchExecutor（派单执行）
内容：decision 执行（`createDiagnosisRun`；intent 路由结果；**question=派单模板**（incident 摘要+match_trace 摘要+经验条目+D 段纪律+无 Ask 指令）+ `incident_context.json` 落盘 run 目录）；执行队列上限接入；422/429 退避；`dispatch-now` 重放；派生 run 完成经 chokepoint 再评估（升级/消警）；§9.1 close/dispatch-now。
测试：mock harness 端到端（decision→run→advised）；预算退避+重放；并发满 skipped；prompt 快照。
AC：AC7.1 派生 run 绑线 owner 正确；AC7.2 prompt 含 incident 摘要+经验+无 Ask 段；AC7.3 失败退避可重放；AC7.4 升级链 R3 生效。

### PR8 — `industrial-watch-dispatch` 薄契约 skill
内容：§7 SKILL.md（协议 W/D+纪律 D1–D4+输出契约）+ `references/protocols/{watch,dispatch}.md` + `schemas/watch_conclusion.schema.json`（`validate.mjs` 校验）+ `.omp/agents` 协议引用 + **`node scripts/sync-harness-skills.mjs` 镜像同步**（--check 防漂移入 CI）。
测试：schema 校验正反例；skill 设计静态审计（`scripts/audit/skill-design.mjs`）；镜像 drift check。
AC：AC8.1 静态审计过；AC8.2 镜像一致；AC8.3 schema 校验截住畸形结论。

### PR9 — 通知通道
内容：notify_channels CRUD + HMAC 签名 payload（`X-IDD-Signature`）+ 事件集（§6 incident/dispatch/watch_health/schedule_auto_paused）+ 3 次指数重试 + 测试发送端点；复核队列并入 incident items。
测试：本地 receiver 签名断言；重试；禁用零外发。
AC：AC9.1 签名正确收到 incident_opened；AC9.2 测试发送回显；AC9.3 禁用零外发。

### PR10 — 前端值守工作台（含任务描述编辑器 + 会话线程视图）
内容：§10 全部（策略表单/TaskBriefEditor/健康条/看板/派单链/**WatchSessionThread**/通知卡/WS 接入/i18n）。
测试：组件单测（校验阻断/看板增量 upsert/线程插入/压缩分隔渲染）；Playwright 冒烟（建策略→启用→chip→会话线程可见）。
AC：AC10.1 校验阻断定位到字段；AC10.2 看板展开见派单链+trace；AC10.3 会话线程含压缩分隔+refs 跳转；AC10.4 WS 增量不重绘全列表。

### PR11 — History/Results/Diagnose 集成
内容：§10.1 后三段（incident 徽章/过滤、Results 关联段、总览条三色+⏸ 角标）。
测试：组件单测+冒烟。
AC：AC11.1 派生 run 带 DSP 来源；AC11.2 总览条状态正确。

### PR12 — 端到端验收 + 文档
内容：E2E 五剧本（mock harness 全链 + 真实 omp/qwen-flash 跑 T2 一轮）：
- T1 正常窗：watch→无告警→无派单（会话 1 条 cycle）
- T2 异常窗：多变量 high→incident open→deep-diagnosis 自动派发→advised
- T3 复发窗：同签名二次 high→升级 improvement-advisory
- T4 三清窗：auto_resolved + 通知
- T5 会话回放：任选轮次，digest 快照 + compaction entry 重建"当时上下文"一致
文档：`docs/watchdog-dispatch.md`（架构/契约/运维：含代理环境启动、预算护栏、值班会话备份）+ `docs/api-external.md` 增补 watch 契约 + 本计划回填 AC 结果表。
AC：AC12.1 五剧本全绿；AC12.2 真实模型轮产物齐套且会话两 entry（cycle+dispatch）；AC12.3 Mimosa 0 findings；AC12.4 套件全绿。

## 12. 测试总策略

- 决策引擎与压缩器全部**纯函数穷举/golden 断言**（I2/I7 可完全确定性测试）。
- 引擎链路用 fake harness 电池（零预算）；真实模型只在 PR12 一轮。
- 每合 PR：Mimosa 门禁 + `npm test` + skill 改动后 `sync-harness-skills --check`。
- 环境纪律：测试不脏 fixtures（`.tmp-fixtures-*`）；Playwright `--channel=chrome`+先建目录；服务 `--detach`；代理网络下后端带 `NODE_USE_ENV_PROXY=1+NO_PROXY` 启动。

## 13. 风险与对策

| 风险 | 对策 |
|---|---|
| 派单风暴 | 签名去重+24h 上限+队列上限+R6 预检+R5 不派单 |
| 无人值守 run 被 Ask 块卡死 | 协议 D2 禁 Ask + prompt 注入无 Ask 指令 + 引擎侧 watch/派单 run 不投递 ask 事件（PR3/PR7 双保险） |
| 会话无限增长 | 追加-only 但读路径分页；digest 预算恒定；DB 体积 = entry 数×~2KB（千轮≈MB 级，可控）；保留策略（per-line 最大 entry 数，默认 5000，FIFO 归档到文件）列入 PR4 可配项 |
| 压缩器改版致旧 digest 不可读 | digest 带 `v` 版本号；快照留档；render 只依赖 content_text（与 digest 解耦） |
| provider 预算耗尽 | 422 退避 + auto-pause + 通知；恢复后 run-now 重放 |
| 迁移 live 后改动 | v14–v18 冻结；追加-only；断言随版本 |
| 时区/静默窗 | 存线本地偏移+转换单测；文档声明无 DST 场景 |

## 14. 里程碑

| 里程碑 | PR | 交付 | 依赖 |
|---|---|---|---|
| M1 定时快筛 | PR1–PR3 | 配置即定时作业（任务描述生效、无 Ask、自动拉数跑快筛） | — |
| M2 会话+派单闭环 | PR4–PR7 | 值班会话/压缩 + 决策/Incident/派单执行（后端全量） | M1 |
| M3 通知+协议 | PR8–PR9 | 派单 skill + webhook | M2 |
| M4 前端 | PR10–PR11 | 值守工作台（含会话线程）+ 全局集成 | M2（M3 可并行） |
| M5 验收 | PR12 | E2E 五剧本+文档+真实模型轮 | 全部 |

## 15. 实施结果（2026-12-12，PR1–PR12 全部落地）

| PR | 结果 | 证据 |
|---|---|---|
| PR1 增量游标 | ✅ | v14；`data-source-watermarks.test.mjs` 8/8（推进/失败不推进/重复窗/显式 from 优先/全窗零改动） |
| PR2 WatchPolicy+API | ✅ | v15；`watch-policy.test.mjs` 8/8（字段级校验/camelCase/源绑定/enable 幂等/非成员 404） |
| PR3 watch 任务 | ✅ | task_brief 渲染+无 Ask 纪律+重复窗跳过+连续 3 失败 auto-pause+watch_cycle/watch_health 事件；`watch-runner.test.mjs` 5/5 |
| PR4 值班会话+压缩 | ✅ | v16；确定性压缩（同输入同 digest/骨架不裁剪/预算 1600）+ 每轮前压缩+digest 注入与快照；`watch-session.test.mjs` 6/6 |
| PR5 决策引擎 | ✅ | v17；签名稳定/默认表 R1–R6/静默窗/24h 上限/R6 已知经验/幂等；`dispatch-evaluator.test.mjs` 5/5 |
| PR6 事故生命周期 | ✅ | auto-resolve（N 清窗）/reopen/analyzing/advised/人工关闭/context 生成；`incident-lifecycle.test.mjs` 3/3 |
| PR7 派单执行 | ✅ | incident_context 落盘/执行上限/失败可重放（新 decision）/完成→advised；`dispatch-executor.test.mjs` 5/5 |
| PR8 薄契约 skill | ✅ | `industrial-watch-dispatch`（协议 W/D+无 Ask+schema）；镜像 --check 通过；静态审计 27 技能全过；`watch-dispatch-skill.test.mjs` 4/4 |
| PR9 通知 | ✅ | v18；HMAC 可复算/3 次重试/事件与线过滤/测试发送/复核队列并入事故；`notify-channels.test.mjs` 5/5 |
| PR10 前端工作台 | ✅ | 策略表单（任务描述编辑器+预览）/健康条/事故看板+派单链+match_trace/会话线程+压缩分隔/通知卡；vite build 通过；契约测试 3/3 |
| PR11 集成 | ✅ | History 派单徽章+事故过滤、Results 关联段、Diagnose 总览条；`watch-integration.test.mjs` 4/4 |
| PR12 E2E+文档 | ✅ | `watchdog-e2e.test.mjs` T1–T5 3/3（T2/T3/T4 合成一条链）；`docs/watchdog-dispatch.md`；本表 |

**设计不变量落地**：I1 唯一写入口（完成 chokepoint 挂钩）· I2 决策确定性（match_trace 全落库）· I3 派单 run 无特权 · I4 机器不批准经验 · I5 统计零新增 · I6 后置失败不扰终态（全部 try/catch+warn）· I7 压缩确定性（golden 断言）。

**环境限制（如实记录）**：PR12 的“真实模型轮”未在本次执行（provider 预算/时间窗口），合成链路已覆盖同一代码路径；
真实模型只需把 `createRun` 换成真实诊断入口即可复跑（剧本见 `test/watchdog-e2e.test.mjs`）。

## 16. 真实模型轮实机结果（2026-12-12 配额恢复后）

环境：`omp` + `ustc/qwen-flash`，真实公网 gist 源（经代理），调度器 15s tick，派单超时 60min。

| 环节 | 实测 |
|---|---|
| 计时触发 | 启用后 ~7s 由 ticker 触发（`Watch fired → run fb7fd3c3`, window 2026-12-02 00:00–03:59, 240 行） |
| 增量拉数 | 真实产物 `acc_line_a-20261202T000000000_20261202T035900000.csv` + manifest/report_context；文件名含窗口区间 |
| 每轮前压缩 | 压缩 entry `#1–#12 → digest 12 条`；派单/快筛 prompt 内实测注入 `[值班会话摘要 v1]`（含进行中 incident、派单统计、最近动态） |
| 任务描述 | prompt 首段 = 渲染后的任务描述（真实产线名/窗口/行数）+ 无 Ask 纪律 + skill 路径 |
| 快筛产出 | run completed（12.5 min）：`sentinel/alert.json` 50 条（30 high/20 warn）、quick_screen HTML、report.md |
| 记忆工具 | 模型经 OMP eval 调用 `tool.mcp__idd_memory_memory_search / memory_get / memory_propose`（共 6 次）；2 条提案入库待审（HITL） |
| 路由决策 | 23 个签名事故；17 条决策：3 dispatched（deep-diagnosis）、8 quick-screen skipped（执行上限）、3 quick-screen suppressed、9 none 抑制；**R6 用人工确认经验抑制 5 条** |
| 自动派单 | 2 条 deep-diagnosis run 自动创建/启动（incident_context 经 prompt 内联，见 #36）；28 分钟内因 30min 超时失败 → 修复为可配置 60min（#37） |
| 失败生命周期 | 修复后（#37）：失败 → decision failed + incident open（可重放）；实测人工重放 `dispatch-now` 成功启动 |
| 同场景重放缺陷 | 修复（#38）：`data/ontology_store/**` 被误当用户输入拒绝 → 同场景再跑必失败；已放行系统本体产物 |
| 重复窗护栏 | 真实 `run-now` → `skipped / duplicate_window`，不创建 run、不推进预算 |
| 生命周期 | 既有事故按 3 清窗 auto_resolved 实测发生；新事故 open/analyzing 正确流转 |

**本轮实机抓出并修复的生产级缺陷**：#36（incident_context 无法在运行前落盘 → 改为 prompt 内联）、#37（派单失败生命周期悬挂 + 30min 超时过短）、#38（本体存储路径授权误杀 + start-time 失败无记账）。全部含回归测试与 CI 门禁。

**遗留改进（非阻塞）**：
1. 路由噪音：单窗 50 告警 → 23 事故（NELSON 按参数×方向×组各成签名）。建议策略项 `min_severity_for_incident`（默认 high）与签名聚类（NELSON 忽略 direction）。
2. 执行上限触发的 8 条 quick-screen 决策为 `skipped` 终态，需人工 `dispatch-now` 重放；建议上限释放后自动补跑。deep-diagnosis 在 qwen-flash 上 60min 仍未完成（omp_timeout）、quick-screen 派单 30min `omp_process_exit:1` → 派单需更强/更快模型 + 90–120min 预算（机制本身已实测正确）。
3. OMP `eval` 路径的 MCP 调用未归一化为 canonical tool_use（功能正常、审计块缺失）；建议 block adapter 识别 `tool.mcp__idd_*`。
4. WS 实时推送未接线：事件总线已产出，前端为拉取刷新；建议 ws-server 广播 + 前端订阅。
5. 派单超时为全局配置；建议按 intent 分级（deep-diagnosis 90m / quick-screen 15m）。
