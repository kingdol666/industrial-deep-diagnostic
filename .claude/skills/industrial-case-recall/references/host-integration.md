# 宿主接入说明（给要嵌入"历史案例对照"章节的 skill 维护者）

所有宿主共用同一套产物：`<RUN_DIR>/case_recall/{prior_cases.json, prior_cases.md, chapter.md, chapter.html, step_status.json}`。宿主只做两件事：**在分析产物生成后调用一次 recall**，**把章节嵌进自己的报告**。

## 0. 已接入的宿主（2026-12-28）

| 宿主 | 谁跑 recall | 章节怎么进报告 | 门禁 |
|---|---|---|---|
| `industrial-line-stability-report` | `stability_analyzer.py` 在改善建议之后（bridge） | `report_builder.py` 嵌入 MD + HTML，导航 `↺ 历史案例` | gate S7 |
| `industrial-sentinel`（快筛 / 在线快筛 / 值守） | `sentinel.py watch` 写出 alert.json 后（bridge） | `watch_report.md` 模板占位 `{{CASE_RECALL_SECTION}}`；`build_screen_report.py` 嵌入 HTML | gate S7 |
| `industrial-doe-analyzer` | `analyze.py report`（改善建议之后，bridge） | `report_html.py` 把 `chapter.html` 逐字作为 `↺ 历史案例对照` 节 | gate G7g |
| `industrial-improvement-advisor`（独立改善建议 run） | `report_builder.py --run-dir`（bridge；宿主内嵌的改善建议页不跑，由宿主负责） | 页面导航 `↺ 历史案例`，MD 末尾逐字追加 | gate S6 |
| `industrial-optimizer-loop` | `optimizer.py converge`（配方写出后，bridge） | `report.md` 末尾逐字追加 | — |
| `industrial-analysis-auto`（深度诊断链） | 编排器 Step 5d（CLI） | Reporter `## 11. 历史案例对照（案例回溯）`；HTML `#case-recall` | lint L5（逐字校验）/ 审阅者 `case_recall_section_consistency` |
| `industrial-analysis-enhance-auto` | 继承基础诊断的 Step 5d | `markdown_publisher.py` / 增强 `html_builder.py` 有章节就嵌入 | — |
| `industrial-tuning-memory` / `industrial-deep-analysis` / `industrial-auto-router` / `industrial-watch-dispatch` | 协议里的必做步骤（CLI） | Agent 把 `chapter.md` 逐字写进报告 + 自己的对照解读 | tuning-memory gate T9 |

## 1. 调用

- Node 宿主：`spawnSync(process.execPath, [case_recall.mjs, 'recall', '--run-dir', runDir])`。
- Python 宿主：`.claude/shared/scripts/case_recall_bridge.py`

  ```python
  import case_recall_bridge as crb          # sys.path 里有 .claude/shared/scripts
  if not crb.enabled(): ...                  # IDD_CASE_RECALL=0：整体关闭（离线 / 测试电池），宿主回到"未接入"行为
  status = crb.run_recall(run_dir)           # 写 case_recall/，返回 step_status 字典；任何失败返回 None
  chapter_md = crb.chapter_md(run_dir)       # 章节正文（无则 None）
  chapter_html = crb.chapter_html(run_dir)   # 自带样式的 HTML 片段（无则 None）
  note = crb.disclosure(run_dir)             # 步骤未完成时的一句诚实披露
  ```

- 规则：recall 永不阻断宿主（bridge 内部吞掉所有异常）；`00_input/case_recall_opt_out` 存在时状态为 `skipped`，宿主在报告里写一句披露即可。宿主调用时不必传产线：平台 run 内 `resolveLineIdentity` 优先读环境变量 `IDD_LINE_ID`（后端拉起引擎子进程时注入的 run 行 `line_id`，Agent 用 bash 拉起的脚本都继承）；脱离平台时才依次从 `00_input/context/line_memory.json`（完成快照）/ `report_context.json` / 本体等产物解析。完成钩子入库用的也是 run 行的 `line_id`，两侧同源；万一回溯解析到了别的产线，完成钩子会记一条 `case-recall line mismatch` 告警。**请求窗口**（人发起分析时填的墙钟，如 `2026-05-07 00:00–06:00`）只认后端落盘的取数清单（`*.manifest.json` 的 `request.start_time/end_time`）：run 行的 `data_path` 经 `IDD_DATA_PATH` 同样交给工具进程，回溯据此找到数据文件夹里的清单；Agent 自己写的 `report_context.window` 是数据时间轴（ISO 瞬时），不会被当成请求窗口——没有清单的案例按数据时间轴显示并带 `*`。

## 2. 嵌入 Markdown

在结论 / 核心发现之后、数据口径之前，**逐字追加** `chapter.md`（标题 `## 历史案例对照（案例回溯）`）。需要改标题级别或编号时只改第一行，正文不动。

## 3. 嵌入 HTML

`chapter.html` 是自包含片段：`<section class="rpt-sec hcase" id="case-recall">`，自带 `.hcase-*` 样式与章节头（`↺` 编号位）。它本身就是完整的一节——**不要再包一层 `#case-recall`、不要拆分或改写**。

- 使用共享设计系统（`.claude/shared/report-design/report.css`）的报告：直接拼接，节间距与章节头与页面其余部分一致；侧栏导航加一项指向 `#case-recall`。
- 自带样式的报告：片段的 `<style>` 已保证章节头、表格与徽标可读，无需额外样式。
- 数字只来自 `prior_cases.json`；不要在宿主里重新计算。

## 4. 门禁

各宿主门禁加一条检查，口径统一（没有记录 = 未接入前的 run，放行）：

- `case_recall/step_status.json` 存在且 `status ∈ {completed, skipped, empty, failed}`（`skipped` 仅当 `00_input/case_recall_opt_out` 存在）；
- `status=completed` 时：`chapter.md` 非空且含标题 `历史案例对照`，`chapter.html` 含 `id="case-recall"`；章节被逐字写进了报告；`step_status` 的统计与 `prior_cases.json.stats` 一致；
- 章节里的判定词来自 `反复出现 / 再现 / 孤例 / 暂无法判定`，且与 `prior_cases.json.subjects[].recurrence` 一致。深度诊断中未获独立匹配的假设及竞争假设集计入 `unavailable`，不进 `recurring_subjects`。旧版 `case-recall/1.0` 缺少 `stats.unavailable` 时按 0 读取。

## 5. 深度诊断链（Reporter 写 report.md）

- 编排器在 Step 5c 之后运行 recall（Step 5d），产出 `case_recall/`；审计返工重跑 D→J→R 时 5c / 5d 一并重跑；
- Reporter 的必备章节 `## 11. 历史案例对照（案例回溯）` = `chapter.md` 逐字追加 + 自己的对照解读；`report-section-check.mjs` 的关键词 `历史案例` / `Case Recall`，并机械比对章节正文是否逐字出现在 report.md（lint L5 / finalize 共用这一个检查）；
- HTML：`render_manifest.case_recall`（`available / status / 统计 / chapter_html_path / comparison_in_page`）→ 页面逐字嵌入 `chapter.html`；审阅者检查项 `case_recall_section_consistency`（行数 = `similar` / `subjects`，未包第二层，不把反复出现写成根因）；
- 最终审计（physical-auditor Step 4.6）：章节与 `prior_cases.json` 一致，解读只引用 `prior_cases.md` 里的案例 ID 与窗口（编造 = 阻断）。
