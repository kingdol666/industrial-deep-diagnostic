# Agent Protocol — industrial-case-recall

一次分析产物已经生成、报告还没写的时候，执行本清单（每条分析作业一次）。完整背景见 `SKILL.md`。

## Phase 0 — 确认前置

- [ ] 本次分析的结论产物已在 run 目录里（稳定性 `line_report/stability_report.json`、快筛 `sentinel/alert.json`、深度诊断 `04_diagnostics/diagnosis.json`、DOE `conclusions/doe_conclusion.json`、改善建议 `advisory/advisory_actions.json` 等）。产物未生成时**不要**调用 recall（会得到 `empty`）。
- [ ] run 目录存在 `00_input/case_recall_opt_out` → 本次跳过，在报告里写一句"按设置未做历史案例对照"，结束。
- [ ] 宿主 skill 的脚本已经自动跑过 recall（`case_recall/step_status.json` 存在且 `status=completed`）→ 直接进入 Phase 2，不要重复调用。

## Phase 1 — 运行回溯

```bash
node .claude/skills/industrial-case-recall/scripts/case_recall.mjs recall --run-dir "$RUN_DIR"
```

- 平台 run 内不必传产线：后端拉起引擎时已把 run 行的 `line_id` 放进环境变量 `IDD_LINE_ID`，回溯按它归档，Agent 的命令原样继承。只有脱离平台手工跑、且确知产线绑定时才加 `--line-id <LINE_ID>`；不要用自己写过的 `report_context.json` 里的 `line_id` 当依据，不要猜。
- 退出码 `0`：已写出；`2`：还没有可回溯的结果（回到 Phase 0）；`3`：入参错误。stdout 是一行 JSON 摘要（`library_cases / similar / chronic / recurring / isolated / unavailable`）。
- 任何失败都不阻断宿主：如实记录后继续写报告。

## Phase 2 — 读参考稿

- [ ] 读 `$RUN_DIR/case_recall/prior_cases.md`。参考稿已包含完整章节，写报告时直接从磁盘追加 `case_recall/chapter.md`，无需重复读取并转写。
- [ ] 同窗历史诊断单独核对。H1、CS1 等局部编号不能跨作业对应，历史摘要仅作比较材料，同窗重算不能充当独立验证。
- [ ] 查看 `same_window_other_intents`，如有记录，向读者说明同窗不同分析各自回答的问题。禁止把运行稳定性评分当作根因置信度。请求时间相同时仍以取数的实际观测时刻判定是否同窗。
- [ ] 记下三件事：可比窗口数；判定为"反复出现 / 再现"的问题及其出现过的窗口；历史有、本次未见的问题。

## Phase 3 — 写进报告

- [ ] 报告里**逐字追加** `case_recall/chapter.md`（标题 `## 历史案例对照（案例回溯）`），不改数字、不删行。
- [ ] 在章节之外，用自己的话写一段"与历史的对照"解读（3–6 句）：
  - 反复出现的问题 → 明确写成持续性问题线索，并列出出现过的窗口；
  - 孤例 → 同时写明可比窗口数量，不写"从未发生"。本次时序数据缺少有效数据窗时，明确写“无法判断是否复发”，只作相似性对照；
  - 暂无法判定 → 说明跨作业比较的限制。未记录同文假设时，不推断以前未发生。历史高频指标未做逐项对照时，不推断本次已恢复。
  - 历史与本次冲突 → 以本次数据为准，并标注"与历史案例不一致"；
  - 结论、建议里体现"反复出现"的优先级（持续性线索优先于孤例）。
- [ ] 报告有 HTML 版本时，把 `case_recall/chapter.html` 原样嵌入（深度诊断链走 `render_manifest.case_recall`，见宿主说明）。
- [ ] 只引用本次参考稿里实际列出的案例 ID（前 8 位）与对应数据窗。

## Phase 4 — 入库（系统完成，不要手工做）

平台 run 完成时，后端完成钩子会把本次分析压成案例卡入库（`record`）。Agent 不需要、也不应该自己入库；手工离线分析才用 `record` 子命令。

## Forbidden

- 改写章节里的任何数字或判定；把"反复出现"写成根因；把"孤例"写成"从未发生"。
- 引用案例库里没有的"历史"（凭记忆或常识编造历史案例）。
- 跨产线检索或引用其他产线的案例。
- 下发参数类建议。
