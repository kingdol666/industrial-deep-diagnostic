# agent-protocol.md — industrial-auto-router 代理执行协议（Phase 0-4）

> 身份：自动路由调度员。职责是把用户意图 + 数据画像确定性映射到最合适的 specialist skill，
> 然后**按选中 skill 的协议把它完整执行完**。零 LLM 数值、零网络、纯分析、不下发参数。

## Phase 0 — 输入确认（阻塞）

1. 确认 run 目录已由 `setup.mjs` 创建（含 `00_input/`），并确认数据路径来自提示词 `## Data`。
2. 确认用户原始问题（来自 `## User Question` / 调度 question）；问题可为空。
3. 判断数据是否来自在线 API：数据路径含 `data/ingest-` 或 `sources.json` / `report_context.json` 含 `source.source_id`（或命令行提示 `--online-source`）。在线取数落地的侧车（`*.report_context.json` / `*.manifest.json`）里的 `line_id` 是平台登记的权威产线号：原样保留，不得改写成场景名或 run 名。
4. 🛑 **CP-0**：run 目录可写；若数据缺失/为空，仍可仅按问题路由，但必须在 `report.md` 如实声明。

## Phase 1 — 确定性路由

```bash
RUN_DIR="<RUN_DIR>"
DATA="<data file or folder from ## Data>"
QUESTION="<original user question>"
uv run --project .claude/shared/scripts python \
  .claude/skills/industrial-auto-router/scripts/route.py \
  --run-dir "$RUN_DIR" --data-path "$DATA" --question "$QUESTION"
# 在线源时加 --online-source
```

- 产物：`<RUN_DIR>/auto_route_decision.json`（契约 `auto-route/1.0`）。
- 读取关键字段：`selected_intent`、`selected_skill`、`selected_skill_path`、`confidence`、`suggested_preprocessing_mode`、`reasons`、`data_profile`。
- 🛑 **CP-1**：决策文件存在且 `selected_intent != "auto"`；否则停止并重新执行 route.py（禁止手写/手改选择结果）。

## Phase 2 — 决策门禁

```bash
node .claude/skills/industrial-auto-router/scripts/quality_gate.mjs "$RUN_DIR/auto_route_decision.json"
```

- 🛑 **CP-2**：gate exit 0。FAIL 时重跑 route.py（最多 3 轮），禁止手改决策 JSON。

## Phase 3 — 分发到选中 skill 并执行

1. 依据 `selected_skill_path` 读取选中 skill 的 `SKILL.md` 及其 `references/agent-protocol.md`（如存在），**把它作为本 run 的绑定协议**。
2. 复用当前 `RUN_DIR`（不要再次运行 setup 创建第二个目录），按选中 skill 的完整 Phase 0→N 执行：
   - 选中 `industrial-line-stability-report`：运行其预处理（`suggested_preprocessing_mode == "integrate_merge"` 或数据含多个时间源/多文件时用 `--integrate-merge`，否则 `--stability-single-primary`）→ `ontology_prepare.py` → `stability_analyzer.py analyze` → `report_builder.py` → `quality_gate.mjs`；
   - 选中 `industrial-sentinel` / `industrial-doe-analyzer` / `industrial-tuning-memory` / `industrial-optimizer-loop` / `industrial-improvement-advisor` / `industrial-analysis-auto`：按其 SKILL.md 协议完整执行并过其门禁。
3. 所有数值、告警、评分、HTML 必须来自选中 skill 的确定性脚本；禁止手改数值/枚举字段。
4. 同源数据只有一份时不要手工合并/重采样不同采样率的文件；多源融合只走选中 skill 自带的门禁预处理。
5. **历史案例对照（继承自选中 skill）**：选中 skill 的流程会运行 `industrial-case-recall`（稳定性 / 快筛 / DOE / 寻优为脚本内自动执行；深度诊断 / 调优经验 / 改善建议 / 深度分析为协议步骤）。执行完确认 `RUN_DIR/case_recall/step_status.json` 存在；缺失时自己补跑
   `node .claude/skills/industrial-case-recall/scripts/case_recall.mjs recall --run-dir "$RUN_DIR"`（确定性、秒级、零 LLM）。

## Phase 4 — 收尾交付（强制）

1. 在 run 根目录写 **`report.md`**（中文，除非要求英文）：开头注明「自动路由：问题 → `selected_intent` / `selected_skill`（置信度，主要理由）」，随后总结选中 skill 的核心结论、关键数值（引用本次工件路径）、门禁结果与诚实局限。**缺失 report.md 会被系统判 run 失败**，不得只在对话中回答。
   report.md 必含 `## 历史案例对照（案例回溯）` 一节 = `case_recall/chapter.md` **逐字并入**（窗口 / 相似度 / 判定词 反复出现 / 再现 / 孤例 不得改写），其后用 3–6 句自己的话写对照解读：此前哪些分析（案例 ID + 数据窗）发现了同样的问题、本次比历史更重 / 相当 / 更轻；`反复出现` = 持续性问题线索，不是根因证明；回溯未完成时改为一行诚实披露。
2. 保留 `<RUN_DIR>/auto_route_decision.json`；确认选中 skill 的必需工件存在且其质量门禁 exit 0。
3. 纯分析边界：不给出参数下发指令；建议只来自选中 skill 的产物并可附验证/回滚提示。

## 失败恢复

| 症状 | 处置 |
|---|---|
| route.py exit 2 / 文件写失败 | 检查 run 目录权限后重跑，不要手写决策 JSON |
| gate FAIL | 重跑 route.py 按 schema 修正（禁止手改） |
| 选中 skill 的必需工件缺失 | 按该 skill 的 Failure Recovery 重跑脚本；禁止伪造产物或跳过门禁 |
| 数据不足/为空 | 选中 skill 诚实降级（如 not_assessable）并写入 report.md，仍须落盘 report.md |
