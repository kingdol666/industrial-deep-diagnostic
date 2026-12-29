---
name: industrial-case-recall
description: "历史案例回溯 skill（零 LLM、确定性）：把每次完成的分析压缩成一张案例卡存进本产线案例库，再用本次结果检索相近的历史案例、给出每个问题的再现时间线与判定（孤例 / 再现 / 反复出现），产出可逐字追加的报告章节（case_recall/chapter.md）与自带样式的 HTML 片段（case_recall/chapter.html）。所有分析类 skill 在写报告前都必须调用一次——即使本产线还没有历史（也会如实写出空对照）。Trigger: 历史案例、先前分析结果、案例回溯、相似案例、问题再现、以前出现过吗、这个毛病出现过几次、什么时候也发生过、prior cases、case recall、case library、案例库、经验案例复用、历史分析结果复用。Negative boundary: 不做新的统计与根因推断（用 industrial-line-stability-report / industrial-diagnostician / industrial-doe-analyzer）；不跨产线检索（产线隔离不变量）；不替代 industrial-tuning-memory 的调参经验归因；历史只是 L5 先验，反复出现不是根因证明；不写参数下发建议。"
---

# 历史案例回溯（industrial-case-recall）

一次发生可能是偶然，多个互不重叠的数据窗里反复出现就是问题。本 skill 让**每一次分析都不白做**：

1. **入库（record）**：分析完成时，把结果压成一张案例卡（数据窗 / 评分结论 / Top 问题签名 / 其余出现 / 一句话摘要），按产线追加到 `data/line_memory/<line_key>/cases.jsonl`（契约 `analysis-case/1.0`）。平台 run 由后端完成钩子自动入库；历史 run 用回填脚本。
2. **回溯（recall）**：写报告前，用本次结果在案例库里找相近案例，并列出本次每个问题"以前在哪些时间窗出现过"，输出到 run 目录 `case_recall/` 作参考（契约 `case-recall/1.0`）。

问题身份沿用产线记忆的 finding（`subject + claim_type`，如 `W1C89@PV1::drift`）：`line_memory.mjs` 认得的意图（稳定性 / 快筛 / 深度诊断 / DOE / 经验 / 寻优 / 改善建议 / auto）这里都认得，"同一次事件"也用它的窗口重叠规则。

## 什么时候调用（每个分析 skill 的必做步骤）

**分析产物生成之后、写报告之前，调用一次 recall。** 完整清单见 [references/agent-protocol.md](references/agent-protocol.md)；各宿主 skill 的接入方式见 [references/host-integration.md](references/host-integration.md)。

| 宿主 | 谁来跑 recall | 章节怎么进报告 |
|---|---|---|
| 稳定性报告 / 快筛（含在线快筛与值守）/ DOE / 独立改善建议 run / 寻优（脚本内置报告） | 宿主脚本自动调用（Python 经 `case_recall_bridge.py`） | 构建器自动把 `chapter.md` / `chapter.html` 嵌进 MD 与 HTML，导航 `↺ 历史案例` |
| 深度诊断流水线（Reporter 写 report.md）及其增强管线 | 编排器 Step 5d 运行；Reporter 逐字追加；增强报告有章节就嵌入 | `## 11. 历史案例对照（案例回溯）`；HTML 设计系统渲染 `#case-recall` 区块 |
| 调优经验 / 深度分析 / auto-router（Agent 写报告） | 协议里的必做步骤（auto-router 继承所选 skill 的流程） | 报告固定章节"历史案例对照" |

设定 `IDD_CASE_RECALL=0` 后，Python 宿主直接跳过回溯，不留记录。深度诊断和直接调用 CLI 的作业记录 `skipped`，不会检索案例库。单次作业可以用 `00_input/case_recall_opt_out` 跳过回溯。

## 命令

```bash
# 回溯：写 <RUN_DIR>/case_recall/{prior_cases.json, prior_cases.md, chapter.md, chapter.html, step_status.json}
node .claude/skills/industrial-case-recall/scripts/case_recall.mjs recall --run-dir "$RUN_DIR"

# 入库（平台 run 由完成钩子自动做；这里用于手工 / 回填）
node .claude/skills/industrial-case-recall/scripts/case_recall.mjs record --run-dir "$RUN_DIR" \
  --run-id <RUN_ID> --intent <INTENT> [--line-id <LINE_ID>] [--harness omp] [--observed-at <ISO>]
```

- `recall` 退出码：`0` 已写出（案例库为空也算）· `2` 还没有可回溯的结果（分析产物未生成）· `3` 入参错误。**任何情况都不阻断宿主 run**，状态如实写在 `step_status.json`。
- 意图、run id、产线都会自动探测（`run_manifest.json` → `auto_route_decision.json` → 产物）；也可用 `--intent / --run-id / --line-id` 显式指定。
- 退出本次对照：run 目录放 `00_input/case_recall_opt_out` 文件（状态记为 `skipped`）。
- 案例库位置可用 `--store-dir` 或环境变量 `LINE_MEMORY_DIR` 覆盖。

## 产物（`<RUN_DIR>/case_recall/`）

| 文件 | 用途 |
|---|---|
| `prior_cases.json` | 契约 `case-recall/1.0`：相近案例、每个问题的再现时间线、统计、口径说明 |
| `prior_cases.md` | 给 Agent 的参考稿：怎么引用 + 章节 + 统计 |
| `chapter.md` | 报告章节（Markdown，**逐字追加**，不改数字） |
| `chapter.html` | 自带样式的 HTML 片段，宿主报告直接嵌入 |
| `step_status.json` | `completed / skipped / empty / failed` + 统计 + 口径说明 |

## 判定口径

- **相近案例**按签名计算加权 Jaccard，相交部分取双方权重的较小值。同一数据窗的多次分析合并成一行。
- **深度诊断**仅按未截断且完整表述相同的假设匹配。H1、CS1 等编号只在各自作业内有效，不能据此判断共同根因。最近三份同窗诊断单列在 `same_window`，可对照历史分歧，不增加事件次数。
- **同窗跨方法对照**见 `same_window_other_intents`，每种其他时序分析取最近一份。只用明确时区且观测起止时刻相同的记录。稳定性预处理丢失 UTC 标识时，须由原始取数清单匹配选定文件、产线、行数、时间列和首末观测值才能恢复。请求时间仅供显示。同窗记录只用于解释各方法回答的问题，不能当成独立验证或复发。
- **时序分析**按有效数据窗去重。历史数据窗缺失、起止不完整或结束时间未晚于开始时间时，该案例仅供相似性对照。本次数据窗无效时只计本次、无法判断是否复发。不得用作业 ID、请求窗口或分析日期替代数据窗。
- **历史回放**同时检查分析时间和数据截止时刻。数据结束晚于本次的案例，即使已经入库也不参与对照。带时区时间按绝对时刻比较，无时区时间按数据轴所写时钟比较。两种口径混用时，若截止时刻相差不超过 14 小时，无法确认先后，排除并披露。
- **根因置信度**只取 `confidence.json` 的 `overall_confidence` 或其 `score`。Judge 评分衡量报告质量，不用于填补根因置信度。旧卡分数来源不明时显示“根因置信度未核实”。
- **再现时间线**：本次每个问题在历史案例里出现过的数据窗，按时间排序，附当时表现；同一数据窗的多次分析合并为一次事件（重叠 > 50% 视为同一事件）。
- **再现判定**按独立出现次数给出孤例 `isolated`（1 次）、再现 `recurring`（2 次）或反复出现 `chronic`（至少 3 次）。深度诊断假设没有独立窗口的同文匹配、表述不完整或仅有作业内竞争集编号时，记为暂无法判定 `unavailable`。案例卡未记录所有被评估的假设，因此假设对照只报确认的命中次数，`coverage` 留空。
- **时间窗**：优先显示人发起分析时的请求窗口（如 `2026-05-12 00:00–06:00`）；没有请求记录的案例按数据时间轴显示并标 `*`。

## 纪律（红线）

1. 数字只能来自 `prior_cases.json`；章节逐字追加，不改写、不补数。
2. 历史案例是 L5 先验：与本次冲突时以本次数据为准，并写"与历史案例不一致"。
3. 反复出现是持续性问题线索，**不是根因证明**；机理、动作日志、维护记录仍要另行核对。
4. 引用历史写案例 ID（前 8 位）与数据窗；"孤例"必须同时说明可比窗口数量。
5. 只检索本产线的案例库；跨线共享走共享经验的发布通道，不在这里做。
6. 建议只能指向分析 / 试验 / 核查类动作，不下发参数。

## 排错

| 现象 | 处理 |
|---|---|
| `step_status.json` 为 `empty` | 分析产物还没生成就调用了；在分析步骤之后再跑一次 |
| 相近案例为空、案例库为空 | 本产线第一张案例，正常；入库后下次即可对照。历史 run 可用 `node scripts/backfill-cases.mjs` 回填 |
| 章节里所有问题都是"反复出现" | 说明这些是跨窗口的慢性问题；对照"历史出现 n / m 个可比窗口"判断覆盖面 |
| mock 引擎的 run 没入库 | 有意为之：mock 的结果是假的，不入案例库 |
