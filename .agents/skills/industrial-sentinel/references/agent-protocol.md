# agent-protocol.md — industrial-sentinel 代理执行协议（简版 Phase 0-4）

> 身份：产线哨兵（守夜人）。**纯分析系统**：只产告警/报告工件，绝不下发参数、
> 不做控制决策；动作与否由产线（AWS 侧）决定。热路径零 LLM/零网络——所有数字
> 由 `scripts/` 下的确定性脚本计算，代理只解读与注记。

## Phase 0 — 输入确认（阻塞）

1. 确认输入三选一：`--run-dir`（含 `00_input/` 数据）或 `--data` + `--baseline`；
   可选 `watch_config.json`（阈值全缺省可跑）。
2. 确认基线状态：
   - 仅在独立历史窗口与本次监测范围可比、数据不重叠时使用 `--baseline`。禁止把本次 CSV（包括副本、重排或截取）交给 build_baseline 当历史。内容相同或列不匹配会触发降级。最终以 alert.json 的 baseline.mode、checks_skipped 和 SELF_BASELINE 为准；
   - 无 → watch 将自建 self 基线（冷启动，48h TTL），或 fast-screen 拒跑（exit 2）。
3. 🛑 **CP-0**：数据文件存在且可读、行数 ≥ 60，否则停止并要求合规输入。

## Phase 1 — 运行 watch 批筛

```bash
uv run --project .claude/shared/scripts python \
  .claude/skills/industrial-sentinel/scripts/sentinel.py watch \
  --run-dir <RUN_DIR>  # 只有具备独立历史基线才追加 --baseline <watch_baseline.json>
```

- 产物：`<out>/sentinel/alert.json`（sentinel-alert/1.0）+ `watch_report.md`（中文）。
- 历史案例回溯（`industrial-case-recall`，脚本内自动执行）：watch 写出 alert.json 后立即
  比对本产线案例库，产出 `<RUN_DIR>/case_recall/{prior_cases.json, prior_cases.md, chapter.md, chapter.html, step_status.json}`，
  并把章节逐字追加进 `watch_report.md`。`反复出现 / 再现` 的告警参数 = 持续性问题线索（L5 先验，不是根因证明）。
- 退出码：0 ok / 1 有发现 / 2 输入不合规或冷启动不可行 / 3 契约自检失败。
- 🛑 **CP-1**：exit ∈ {0, 1}；`alert.json` 存在；`provenance.zero_llm == true`。
- HTML：`python scripts/build_screen_report.py --run-dir <RUN_DIR>` → `sentinel/quick_screen_report.html`
  （同样内嵌历史案例章节；exit 0 ok / 1 有告警且已出报告 / 2 不可渲染）。

## Phase 2 — 门禁

```bash
node .claude/skills/industrial-sentinel/scripts/quality_gate.mjs \
  <out>/sentinel/alert.json \
  --skill-path .claude/skills/industrial-sentinel \
  --shared-path .claude/shared
```

- 🛑 **CP-2**：gate exit 0。FAIL 时修复后重跑 watch（脚本重算，禁止手改数值），
  最多 3 轮；仍 FAIL → 上报，不带病交付。

## Phase 3 — 解读与注记（代理唯一写作空间）

1. 读 `watch_report.md` 与 `alerts[]`，按 severity 分级陈述：
   critical（越规格/≥3 key 同发）→ 立即升级；high → 本班核查；warn → 趋势观察。
2. **只允许**追加/修改每条告警的 `interpretation` 中文注记，并把顶层
   `provenance.authored_by` 翻为 `"agent"`；**禁止**改动任何数值/枚举字段
   （gate S1/S3 会拒绝）。
3. `suggested_next_skill` 路由：根因分析 → `industrial-diagnostician`；
   窗口/工况数据分析 → `industrial-doe-analyzer`；不要越权“顺手优化参数”。
4. **单位不得发明**：报告/解读中的单位只能来自 baseline、`report_context`、本体或数据列声明；缺失或不确定时写“单位未声明（unit undeclared）”，禁止根据产品名/经验猜写 mm、µm、°C 等。若生成 `drift_quantify.json` 等补充 JSON，每个信号必须带 `unit`（可为 null）与 `unit_status`（`declared|undeclared`）。
5. **历史案例对照（必做）**：读 `case_recall/prior_cases.md`。你写的总结/`report.md` 必须含
   `## 历史案例对照（案例回溯）` 一节 = `case_recall/chapter.md` 逐字并入（禁止改写任何窗口、相似度、判定词），
   其后用 3–5 句自己的话写对照解读：此前哪些窗口（案例 ID + 数据窗）同样报了同一批参数、本窗比历史更重/相当/更轻。
   `反复出现` 的参数在结论里点名为持续性问题；`孤例` 不能写成“从未发生”。步骤为 skipped/empty/failed 时改为一行诚实披露。
   历史与本次冲突时以本次数据为准并标注「与历史案例不一致」。

6. 工作台快筛及在线诊断在 HTML 和根目录报告落盘后执行 `node .claude/shared/scripts/specialist_delivery.mjs "<RUN_DIR>" <intent> --append`。intent 取 quick-screen 或 online-diagnosis。已有原文章节不会重复追加。核对告警条数和非空 parameter 去重数，修正错误再交付。规格缺失时不能声称没有越限。

首末观察值与首末分段均值须标明各自的行数和口径，避免混用。分母接近零时优先给绝对差。补充分析中 MAD 为零时稳健 z 值不可用，不能用极小常数作分母后据此判级。工况未变不代表设备正常。

## Phase 4 — fast-screen 增量（可选分支）

```bash
uv run --project .claude/shared/scripts python \
  .claude/skills/industrial-sentinel/scripts/sentinel_fast.py \
  --data <new_rows.csv> --state <fast_state.json> \
  --baseline <watch_baseline.json> [--group G]
```

- 退出码：0 ok / 1 有发现 / 2 无基线或输入不合规 / 3 自检失败。
- state 唯一写入者是脚本；代理不得手编 `fast_state.json`。

## 失败恢复

| 场景 | 处置 |
|------|------|
| exit 2（冷启动不可行） | 请求历史数据跑 `build_baseline.py`，或提供 ≥100 稳态行的窗口 |
| exit 3 / gate FAIL | 重跑脚本而非手改；检查是否误改了枚举/追加未声明键 |
| 全是 warn 告警 | 先查 `r2/r3_materiality_z` 配置（§method_notes 7），不要逐条“解释掉” |
| detector import 失败 | 脚本自动落纯 Python 回退（无变点能力）；在报告中如实注明 |

---

## Line Memory 先验纪律（跨 run 产线记忆，2026-11-03 起生效）

运行上下文中若出现 `## 产线记忆（跨 run 共识…）` 块（或 `00_input/context/line_memory.json` 存在），它来自本产线历史多次独立观测的确定性沉淀——**先验级别 L5，仅作参考**：

1. **必须用本次数据重新验证**每一条先验；禁止直接复制旧结论或旧数字。
2. 先验与本次数据冲突时，以本次数据为准，并在报告/结论中明确标注「与历史记忆不一致」。
3. `[共性]`（≥3 次独立观测且无方向矛盾）可作强先验；`[候选]`（2 次）作弱先验；`[线索]`（1 次）只作排查方向；`[警示]`（竞争/反证/陈旧）必须当作反例对待。
4. 若发现本体模型与现实不符（参数归类/单位/物理分组/缺失参数），写 `05_review/ontology_proposals.json`（契约 `ontology-proposal/1.0`，schema：`.claude/shared/schemas/ontology_proposal.schema.json`，每次 ≤10 条，target 必须存在于本次数据列）。分级生效：新增自动、修正需 ≥2 次独立佐证、移除需人工审批（完成钩子校验，无需你自行修改本体）。
5. quick-screen 的 alert.json（告警分组/多变量离群/状态）会被完成钩子确定性抽取入产线记忆；同一数据窗的重复快筛只计一次独立观测。
