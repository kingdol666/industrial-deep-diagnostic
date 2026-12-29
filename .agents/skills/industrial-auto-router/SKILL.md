---
name: industrial-auto-router
description: "Auto-mode dispatcher skill (自动诊断路由) — the skill that dispatches diagnosis skills. Deterministically routes the user's question + data profile (time axis, rows, numeric columns, design/factor columns, spec limits, online API source) to the single most suitable specialist skill, records auto_route_decision.json, then executes the selected skill's own protocol in the same run directory. Thin routing layer: it invents no statistics and computes no findings — all numbers come from the selected skill's scripts. Trigger: auto, auto mode, 自动模式, 自动诊断, 自动选择, 智能路由, 自动路由, route diagnosis, dispatch skill, 该用什么分析, 帮我分析, 自动分析, which analysis should I use. Do NOT use when the user already named a specific specialist intent (run that intent directly), and never as a replacement for the selected skill's protocol/quality gates."
---

# Industrial Auto Router（自动路由 / 分发诊断 skill 的 skill）

一句话：Auto 模式只做两件事——**确定性选对 specialist skill**，然后**按它的协议把它完整跑完**。
本 skill 是薄分发层：零 LLM、零网络、零新统计；所有数值与工件必须由选中 skill 的脚本产出。

## 分发矩阵（确定性规则）

| 路由目标 intent | 选中 skill | 典型意图/数据特征 |
|---|---|---|
| `stability-report` | `industrial-line-stability-report` | 稳定/波动/漂移/Cpk/产线运行报告；无显式问题的连续时间序列默认评估 |
| `quick-screen` / `online-diagnosis` | `industrial-sentinel` | 快筛/告警/巡检/越限/超限；在线 API 源的快筛路由为 `online-diagnosis` |
| `deep-diagnosis` | `industrial-analysis-auto` | 根因/为什么/原因/故障排查/机理；通用批表兜底 |
| `doe-analysis` | `industrial-doe-analyzer` | DOE/试验设计/析因/响应面/操作窗/因子效应；设计矩阵列 |
| `experience-mining` | `industrial-tuning-memory` | 调优经验/经验库/动作日志/归因 |
| `optimizer-campaign` | `industrial-optimizer-loop` | 寻优/布点/下一轮试验/配方收敛 |
| `improvement-advisory` | `industrial-improvement-advisor` | 改善建议/怎么调/降本/提升良率 |

规则优先级：显式用户意图关键词加权优先 → 无显式意图按数据画像兜底（多时间源/时间序列→稳定性；设计矩阵→DOE；通用表→根因深诊）→ 无数据无意图落 `deep-diagnosis` 并标低置信度。完整规则见 `scripts/route.py`（单一实现，可单测）。

## Inputs / Outputs

| 文件 | 角色 |
|---|---|
| `scripts/route.py` | 确定性路由器：读取问题 + 数据画像 → 打印并写 `auto_route_decision.json` |
| `schemas/auto_route_decision.schema.json` | 决策契约 `auto-route/1.0` |
| `scripts/quality_gate.mjs` | 决策门禁：schema + 选中 skill 存在 + 理由完整 |
| `<run-dir>/auto_route_decision.json` | 路由决策工件（run 根） |
| 选中 skill 的产物 | 例如 `line_report/stability_report.json` + HTML；由选中 skill 的协议产出 |
| `<run-dir>/report.md` | **强制交付物**（缺失 run 判失败） |

## Dispatch（调用卡）

```bash
RUN_DIR=<run-dir>
DATA=<data file or folder shown in ## Data>
QUESTION="<original user question>"
# Phase 1 — deterministic route
uv run --project .claude/shared/scripts python \
  .claude/skills/industrial-auto-router/scripts/route.py \
  --run-dir "$RUN_DIR" --data-path "$DATA" --question "$QUESTION" [--online-source]
# Phase 2 — gate
node .claude/skills/industrial-auto-router/scripts/quality_gate.mjs "$RUN_DIR/auto_route_decision.json"
# Phase 3 — read the decision, then READ and EXECUTE the selected skill's SKILL.md:
#   .claude/skills/<selected_skill>/SKILL.md  (reuse this RUN_DIR; do not create a second run dir)
```

## Hard constraints

1. **先路由，后执行**：未产出 `auto_route_decision.json` 不得开始分析；不得跳过路由直接猜 skill。
2. **按选中 skill 的协议执行完整 phases 与质量门禁**：选中 `industrial-line-stability-report` 就按它的 stability 协议跑 preprocess → ontology_prepare → stability_analyzer → report_builder → quality_gate；选中其他 skill 同理。多时间源/`data_profile.multi_source=true` 时，稳定性预处理使用 `--integrate-merge`（受控时间轴融合），单源默认 `--stability-single-primary`；均不得手工合并不同采样率。
3. **禁止重造统计**：路由决策只写选择、理由与数据画像；所有数值、告警、评分、HTML 由选中 skill 的确定性脚本产出；禁止手改数值/枚举。
4. 完成前必须在 run 根写 `report.md`，说明选出的 intent/skill、理由与核心结论，引用本次产物与关键数值。写一段自己的历史对照解读并逐字并入 `case_recall/chapter.md` 一次。所选流程没跑回溯时先补跑 `industrial-case-recall`。若选中 quick-screen、online-diagnosis 或 stability-report，用 `node .claude/shared/scripts/specialist_delivery.mjs "<RUN_DIR>" <选中的 intent> --append` 附加原文并检查。已有章节不用再附，禁止重复粘贴整份伴随报告。
5. **单位纪律**：单位只能来自 report_context / ontology / 数据列声明；否则写「单位未声明 (unit undeclared)」。
6. **诚实边界**：纯分析，不下发参数；低置信度或数据不足时如实写明，不编造。

## Verification

```bash
uv run --project .claude/shared/scripts python \
  .claude/skills/industrial-auto-router/tests/run_tests.py all
# 期望 ALL GREEN
```

## Failure Recovery

| 症状 | 处置 |
|---|---|
| route.py exit 2 | 检查 `--out`/`--run-dir` 可写；数据路径不存在时仍可仅按问题路由 |
| gate FAIL（schema/整型） | 重跑 route.py，禁止手改决策 JSON |
| 选中 skill 的协议失败 | 按其 SKILL.md 的 Failure Recovery 处理（重跑脚本/补齐数据），不要把失败包装成成功 |
