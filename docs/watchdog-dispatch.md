# Watchdog & Dispatch — 值守监控与异常派单

无人值守闭环：**定时增量拉数 → 快筛 → 确定性路由派单 → 事故生命周期 → 值班会话记账 → 通知**。
本页是架构契约与运维手册；设计动机与分 PR 记录见
`docs/plans/watchdog-dispatch-plan-2026-12-12.md`。

## 1. 组成

| 层 | 组件 | 职责 |
|---|---|---|
| 调度 | `schedule.service`（v11 复用 + `kind='watch'`） | DB 租约（90s）、失败退避（5m→1h）、连续 3 次失败 auto-pause |
| 采集 | `data-source.service` + `source_watermarks`（v14） | 命名源增量拉取；失败不推进游标；重复窗跳过 |
| 提示 | `watch-prompt.mjs` | 任务描述模板渲染 + 无人值守无 Ask 纪律段 |
| 值班会话 | `watch-session.service` + `watch-session-compactor.mjs`（v16） | 每线 append-only 台账；每轮前确定性压缩（预算 1600 字符，统计骨架永不裁剪） |
| 决策 | `dispatch-rules.mjs`（纯函数）+ `dispatch.service`（v17） | 签名、默认路由表 R1–R6、静默窗/24h 上限/R6 已知经验护栏，全量 match_trace |
| 派单 | `dispatch-executor.service` | pending → 真实 run（incident_context.json + 协议 D），执行上限（`watch_max_active_dispatches`），失败可重放 |
| 通知 | `notify.service`（v18） | HMAC 签名 webhook、3 次指数重试、事件/线过滤 |
| 协议 | skill `industrial-watch-dispatch` | 协议 W（快筛）/D（复诊）、无 Ask、输出 schema |

## 2. 一轮 watch 的执行顺序

```
tick → claimDue(lease) → WatchTaskRunner
  1. compactBeforeCycle()      # 压缩值班会话，digest 注入 question（快照落 00_input/context/watch_session_digest.json）
  2. pullDataSource(incremental) # watermark 增量；duplicate → 记 skipped，不建 run
  3. createDiagnosisRun(online-diagnosis, question=brief+digest+纪律, scene=watch_<line>)
  4. run 完成 chokepoint（唯一写入口）:
       appendCycleFromRun()          # 值班会话 cycle entry（全量告警直方图/窗口/产物指针）
       evaluateDispatchForRun()      # incident upsert + 决策（pending/suppressed）+ dispatch entry
       executePendingForRun()        # 派单执行（若 pending）
       handleDispatchRunCompletion() # 派单 run 终态 → incident advised / decision failed
```

## 3. 路由表（默认，可被 `route_overrides` 覆盖）

| 规则 | 条件 | 目标 | 说明 |
|---|---|---|---|
| R6 | 检索命中人工确认经验（local_review） | 不派单（suppressed，incident 可见） | 先查经验省预算 |
| 静默窗 | policy.quiet_hours 覆盖当前（服务端本地时） | suppressed | 夜间不打扰（文档声明无 DST 场景） |
| R3 | 同签名第 2+ 窗仍 high 且 escalate_to 非空 | `improvement-advisory` | 复发升级 |
| R1 | multivariate + high | `deep-diagnosis` | 根因分析 |
| R2 | spc NELSON_R1/R5/R6 + high（首发） | `quick-screen` | 立即补一轮加密快筛 |
| R4 | check_type=projection | `improvement-advisory` | 漂移投影提前处方（投影字段为 null 时自然不触发） |
| R5 | 其余（warn 等） | 不派单（incident open 入看板） | 低严重度只入看板 |

护栏顺序：R6 → 静默窗 → 升级/路由 → 同签名 24h 上限（`escalation.max_dispatches`，默认 1）→ 执行上限（默认 2 个活动派单）。

**签名** = `sha1(rule_name | group | sorted(params) | direction)`：参数乱序稳定、方向敏感；
同一 (incident, intent, window_end) 幂等键防重复决策；同 run 二次评估直接跳过（continue/rebuild 不重复计数）。

## 4. 事故生命周期

`open → analyzing（派单 run 启动）→ advised（派单 run 完成）→ auto_resolved（连续 N 清窗）/ closed（人工）`；
resolved 后再检出 → `reopen`（同 incident 身份，reopen_count+1）。

- 清窗计数：每次 watch 评估，未出现的 active incident `windows_clear+1`，达 `auto_resolve_windows`（默认 3）自动消警。
- 所有状态流转写值班会话 `incident` entry + `incident_update` 事件 → 可回放。

## 5. 值班会话

- 每线 append-only（seq 单调），五类：cycle/dispatch/incident/system/compaction。
- `content_json` 是**全量结构化记录**（窗口、行数、告警直方图、决策、产物指针），`content_text` 只是渲染。
- 压缩（确定性、零 LLM）：同输入必同 digest；统计骨架永不裁剪；裁剪顺序 tail→tail文本→直方图→处方。
- 回放：每条 compaction entry 记录输入 seq 区间 + digest；任意时点可用 `computeDigest` 重建“模型当时看到的上下文”。

## 5A. 前端入口

左侧导航 **「值守」**（`WatchPage.vue`）：产线选择器（含成员权限）→ 完整工作台（策略/任务描述编辑与预览、Watchdog 健康条、事故看板+派单链+match_trace、值班会话线程+压缩分隔+digest 快照、通知通道）。产线工作台内亦内嵌同一 `WatchPanel`。

## 6. API 摘要

Console（登录会话）：`GET/PUT /api/lines/:id/watch/policy`、`POST .../enable|disable|run-now`、
`GET .../overview`、`GET .../session[?kind=]`、`GET .../session/digest`、`POST .../session/compact`、
`GET .../incidents[?status=]`、`GET /api/incidents/:id`、`POST /api/incidents/:id/close|dispatch-now`、
`GET /api/incidents/by-run/:runId`、`GET /api/watch/summary`、`GET/POST .../watch/notify`、`PATCH/DELETE .../notify/:channelId`、`POST .../notify/:channelId/test`。

External（API token）：`PUT/GET /api/external/v1/watch/policies`、`GET .../overview`、`GET .../session`、`POST .../run-now`；
`GET /api/external/v1/capabilities` 的 `watch` 段声明字段/端点/事件。

WebSocket/SSE 事件：`incident_update`、`dispatch_update`、`watch_cycle`、`watch_health`、`watch_session_entry`（均带 line_id）。

## 7. 运维手册

- **启用条件**：线绑定命名源（`default_line_id`）+ 策略含任务描述 → `enable` 物化 kind='watch' 调度（每线唯一）。
- **auto-pause**：连续 3 次失败自动停用 schedule+policy 并 `watch_health` 通知；核对 `last_error` 后重新 `enable`。
- **预算**：派单执行受 `diagnosis.watch_max_active_dispatches` 限制（默认 2，0 停派单）；provider 422/429 由既有错误分类记录，失败决策可 `dispatch-now` 重放。
- **外网 egress**：本机需代理时，后端以
  `NODE_USE_ENV_PROXY=1 HTTPS_PROXY=... NO_PROXY=localhost,127.0.0.1,::1` 启动（fetch 不读代理变量）。
- **通知安全**：webhook URL 保存时 SSRF 校验（http/https + 公网解析）；secret ≥8 字符，仅回显掩码；
  接收端校验：`X-IDD-Signature == sha256=HMAC(secret, X-IDD-Timestamp + '.' + body)`。
- **值班会话备份**：`watch_session_entries` 按 line 查询导出；压缩 entry 含完整 digest，可离线重建。
- **隔离**：watch 策略/调度/事故/会话全部按 line_id 分区，权限复用 `requireLineAction`（read/run/manage）。

## 8. 验收（E2E 五剧本）

| 剧本 | 覆盖 | 断言位置 |
|---|---|---|
| T1 正常窗 | 无告警 → cycle entry，无 incident/decision | `test/watchdog-e2e.test.mjs` |
| T2 异常窗 | 多变量 high → incident open → 派单 deep-diagnosis → advised | 同上 |
| T3 复发窗 | 同签名第 2 窗 → R3 升级 improvement-advisory | 同上 |
| T4 三清窗 | 连续 3 窗无告警 → auto_resolved + 事件 | 同上 |
| T5 会话回放 | compaction 快照可重建当时上下文；digest 确定性 | 同上 |

测试入口：`cd app/backend && node --test test/watchdog-e2e.test.mjs`；全量：`npm test`。

## 9. 生产就绪评估（2026-12-12 真实模型轮后）

**已验证可生产**：计时触发、增量拉数与重复窗跳过、任务描述/摘要注入、值班会话与确定性压缩（可回放）、确定性路由与护栏（R6 人工经验抑制实测生效）、事故生命周期（open→analyzing→advised/auto_resolved/reopen/close）、派单执行/上限/重放、失败闭环（decision failed + incident 回 open）、线隔离与权限、通知 HMAC（单测+测试发送）。

**上线前建议（按优先级）**：
1. **路由噪音**：单窗 23 事故（NELSON 按参数×方向）。加 `min_severity_for_incident`（默认 high）与 NELSON 签名聚类。
2. **派单预算分级**：`diagnosis.dispatch_timeout_minutes` 现为全局 60；建议 quick-screen 15 / deep-diagnosis 90。
3. **skipped 决策补跑**：执行上限释放后自动重放（当前需人工 `dispatch-now`）。
4. **WS 实时推送**：事件总线已产出 `incident_update/dispatch_update/watch_cycle/watch_health/watch_session_entry`；ws-server 尚未广播、前端为拉取刷新。
5. **MCP 审计块**：OMP 原生 `eval` 路径的 `tool.mcp__idd_*` 调用未归一化为 canonical tool_use（功能正常，审计块缺失）。
6. **多租户**：`.claude/skills` 对 run 进程只读；`watch_max_active_dispatches` 目前全局，建议按线配额。

**环境事实**：provider 3h/$30 预算会周期性耗尽（实机遇到 422）；耗尽期间的 watch 轮会 fail-close（schedule 对账 + 3 连败 auto-pause），预算恢复后 `enable` 或 `dispatch-now` 即可继续。
