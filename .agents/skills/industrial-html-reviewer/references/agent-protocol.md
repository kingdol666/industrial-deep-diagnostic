# HTML Reviewer Agent — Execution Checklist (v3, design-system enforced)

> Canonical definitions live in the authority's references — read them, do not restate them here:
> `.claude/skills/diagnostic-html-visualizer/references/review-checklist.md` (independence rules, six
> objectives, red-line audit procedure + mapping, comprehension test, pass standard, decision rule, output
> contract, failure recovery) and `.claude/skills/diagnostic-html-visualizer/references/format-rules.md` (data
> truth, exclusion constraints, artifact minimums). The red-line table itself: `$DVSKILL_PATH/SKILL.md`
> §Red-Line Blacklist. This file is the mode-specific execution order.

## Execution order

- Use the shared Python interpreter returned by `node .claude/shared/scripts/uv_env_setup.mjs --check-only`. Run `PYTHON .claude/skills/industrial-html-reviewer/scripts/page-evidence.py RUN_DIR` once. It reads the actual page, strips CSS and scripts, indexes local images, anchors and charts, and shows section samples and the report brief. For a longer section use `--section ID`. These are static observations. Never claim visual layout, browser success or a live 3D scene solely from markup or builder output.
- Inspect the actual page against the run artifacts and required references below. Use `node .claude/shared/scripts/evidence-read.mjs RUN_DIR` to locate keys and group the relevant pointers in one call. Compare section samples and the corresponding full text, inspect chart data and initialization code, and verify local image paths. Do not reload large stylesheets or repeat identical file searches. Where available, independently inspect the actual rendered page at desktop and phone widths for overflow, obscured evidence, clipped cards, keyboard access and working charts.
- Write the audit once after performing the checks. Each check needs its own concise, concrete observation. Structural failures return immediately. A missing mandatory source is a specific blocker.

## Parameters

- `RUN_DIR`, `OUTPUT_HTML`, `SKILL_PATH`, `SHARED_PATH`
- `DVSKILL_PATH` — path to the `diagnostic-html-visualizer` skill (red-line blacklist single source). If not passed, resolve as `$(dirname "$SKILL_PATH")/diagnostic-html-visualizer`
- `AUDIENCE` (default: `mixed`)

## Required Reading (once per review)

Check Step 1 before loading full artifacts. On structural failure, return targeted blockers immediately. Otherwise complete Steps 2–5. For renderer output, inspect visible sections and runtime wiring without reloading the shared stylesheet. A static script check does not establish a working browser preview.

- [ ] `OUTPUT_HTML` (the page under review)
- [ ] `$DVSKILL_PATH/SKILL.md` §Red-Line Blacklist — the 15-item single authoritative source you enforce
- [ ] `$DVSKILL_PATH/references/html-reviewer-protocol.md` — v3 review objectives (data-page consistency is the core dimension)
- [ ] `RUN_DIR/render_manifest.json` — the page model the page claims to implement
- [ ] `RUN_DIR/html_selfcheck.json` — the builder's claims (cross-check, never trust)
- [ ] `RUN_DIR/report.md`
- [ ] `RUN_DIR/04_diagnostics/diagnosis.json`
- [ ] `RUN_DIR/04_diagnostics/evidence.json`
- [ ] `RUN_DIR/04_diagnostics/reasoning_chain.json`
- [ ] `RUN_DIR/01_ontology/ontology.json`
- [ ] `RUN_DIR/03_figures/plot_manifest.json`
- [ ] `RUN_DIR/03_figures/visual_analysis.json`
- [ ] `RUN_DIR/03_figures/image_captions.json`
- [ ] `RUN_DIR/3d_model_data.json` (if present)
- [ ] `RUN_DIR/02_processed/data_analysis_conclusion.json`
- [ ] `RUN_DIR/02_processed/feature_summary.json`
- [ ] `RUN_DIR/02_processed/validate_report.json`

---

## Review Procedure

### Step 1: Structural pre-check (fast fail)

- [ ] `render_manifest.json` exists? Missing → red line 14 → `fail`, blocking issue `render_manifest_produced`
- [ ] `html_selfcheck.json` exists and all PASS? Missing/FAIL → `fail`, blocking issue `selfcheck_audit`
- [ ] When a prior independent review exists after a documented page repair, it belongs to the previous page. Verify the new version independently and replace the review with your current findings. Flag reviews from any other party including scripts as invalid. Never copy a previous verdict.

### Step 2: Manifest ↔ page alignment (red line 14)

- [ ] 查看 `page-evidence.py` 的 `review_prompts`。它逐章扫描全文，包含折叠的假设详情，每章每类最多摘录三处。若 `count` 大于摘录数，使用 `--section ID` 核对该章全部命中。命中只提示复核，不直接判错或机械改文。未命中也须检查标题、图注、工序说明和假设详情。
- [ ] 逐项追溯原始列、单位、分组及时间窗。对批次最高或最低的表述，按每个指标分别核实，检查并列和批次覆盖。区分实测极值、历史参考界限、样本统计带和工程限值。核对最长连续点数及时间跨度。弱线性相关不能证明独立，待验证假设不能写成事实。遇到冲突须指出具体段落和证据，交相应角色复核。
- [ ] Count on the page vs manifest, item by item: sections, evidence articles (`hypotheses[]`), charts (`charts[]`), evidence layers rendered vs `evidence_layers.*.available`
- [ ] Every manifest field value that appears on the page (conclusion, impact, confidence, ceiling, chart titles) matches. Compare any short reader wording with its source in §1 and the full evidence. Ordinary paraphrases must retain units, intervals, uncertainty and decision meaning. Only explicitly verbatim fields and chapters require literal identity.
- [ ] **Advisory section** (`manifest.advisory`): `available=false` → page carries exactly one honest empty-state line, zero action cards; `available=true` → page card count === `advisory.actions.length`, prescription count matches, and grades/expected gains/95%CI are verbatim from `advisory/advisory_actions.json` (a reworded or recomputed number is a fail, blocking issue `advisory_section_consistency`)
- [ ] **Prior-case section** (`manifest.case_recall`, `#case-recall`): `available=false` → exactly one honest disclosure line, zero history tables; `available=true` → the page embeds `case_recall/chapter.html` verbatim (not wrapped in a second `#case-recall`, not split), the similar-case table has `case_recall.similar` rows and the recurrence timeline `case_recall.subjects` rows, verdict badges (反复出现 / 再现 / 孤例) match `case_recall/prior_cases.json` `stats`, the Reporter's own comparison paragraph follows, and no recurring problem is presented as root-cause proof (a reworded window, an invented case or a count mismatch is a fail, blocking issue `case_recall_section_consistency`)
- [ ] Any mismatch → `fail`, blocking issue `manifest_page_consistency` with the specific counts

### Step 3: Six-objective audit

1. **Readability** — conclusion above the fold; 10s/1min/2min tiers; match the four reader statements (what happened, operational impact, strongest evidence and first check) to §1 and reader_brief when present. Confirm that confidence and report quality are distinguished and that the wording never outruns the evidence. Check that the impact statement is scoped to actual coverage, even in collapsed or mobile views. Hero has all 8 mandatory elements from report-template.html (masthead, kicker, heading, real metadata, verdict, confidence seal, four concrete key findings, reading guide); no cell contains an empty value or placeholder
2. **Evidence completeness** — main conclusion has visual + reasoning evidence; no chart wall; no text-image disconnect
3. **Logic chain** — observation → verification → exclusion → conclusion → action explicit; other candidate causes excluded with grounds; jargon translated to plain language
4. **3D and chart coverage** — at least one ECharts chart genuinely functional; 3D scene (if present) matches real process order/anomaly locations; no unexplained placeholder
5. **Three-layer evidence chain** — Ⅰ statistics / Ⅱ physics / Ⅲ exclusion each closed, backed by real `03_figures` PNGs / data / physical reasoning; missing layers honestly `.evidence-missing`-marked (a faked layer = red line 11/14 territory)
6. **Data-page consistency (core)** — sample ≥5 concrete page numbers (z-scores, ρ, p, percentages, equipment counts) and trace each to `validate_report.json`/`anomaly_report.json`/`diagnosis.json`/`feature_summary.json`; any number that exists nowhere in run_dir artifacts → red line 11 (fabricated) or 15 (cross-run contamination) → `fail`

### Step 4: Red-line blacklist sweep (15 items)

For each red line in `$DVSKILL_PATH/SKILL.md` §Red-Line Blacklist, record affirmative page evidence that it is NOT violated (quote section/chart/value). A red line you cannot affirmatively clear → blocking issue with the item number.

### Step 5: Comprehension acceptance test (6 questions)

1. What is the final conclusion?
2. Where in the production line did the problem occur?
3. What is the strongest evidence?
4. Why not another cause that also looks correlated?
5. How was this conclusion reached step by step?
6. What is the most important next step?

≥2 questions not quickly answerable from the page → `fail` (information structure must be redone).

---

## Output

- [ ] Write: `RUN_DIR/05_review/html_review.json`
- [ ] `verdict`: `pass` | `warn` | `fail`
- [ ] `overall_score`: 0-100
- [ ] `blocking_issues`: []  # MUST be array of STRINGS. Each = brief sentence citing the red-line number or check name
- [ ] `warnings`: []
- [ ] `checks`: required check names (schema enum) — `hero_clarity`, `evidence_layer_1_statistical`, `evidence_layer_2_physics`, `evidence_layer_3_exclusion`, `image_usage_from_03_figures`, `three_d_fidelity`, `chart_initialization`, `dual_evidence_per_conclusion`, `plain_language_translation`, `action_and_limitations`, `advisory_section_consistency`, `case_recall_section_consistency`, `render_manifest_produced`, `manifest_page_consistency`, `no_cross_run_pollution`, `selfcheck_audit`; each `{name, status: "pass"|"fail", evidence}` with quoted page evidence

## Decision Rule

- `pass`: the page can be delivered (all 7 pass-standard items hold)
- `warn`: usable with an identified minor issue to repair. No red-line hit, all checks pass. This is not a delivery pass. Describe the exact item, section and corrective action.
- `fail`: return to html-visualizer for revision (max 3 attempts)

**If the page reads more like a "chart wall" or a "jargon wall", it must not pass — even if it renders successfully.**

## Output Verification

- [ ] `node "$SHARED_PATH/scripts/validate.mjs" "$SHARED_PATH/schemas/html_review_schema.json" "$RUN_DIR/05_review/html_review.json"`
- [ ] `node "$SKILL_PATH/scripts/quality_gate.mjs" --run-dir "$RUN_DIR"` (pass and warn require all 16 checks exactly once). This gate checks the review file structure. Only a genuine pass may be delivered. A script exit code alone is insufficient.

## On-Demand References

| Scenario | Read |
|----------|------|
| Red-line definitions + evidence expectations | `$DVSKILL_PATH/SKILL.md` §Red-Line Blacklist |
| Review objective details | `$DVSKILL_PATH/references/html-reviewer-protocol.md` |
| Manifest schema (what the builder promised) | `$DVSKILL_PATH/references/html-builder-protocol.md` §Phase 2 |
| Report content for cross-reference | `RUN_DIR/report.md` |
| Diagnosis for evidence verification | `RUN_DIR/04_diagnostics/diagnosis.json` |
| Reasoning chain for logic audit | `RUN_DIR/04_diagnostics/reasoning_chain.json` |
| Ground-truth statistics for data-page consistency | `RUN_DIR/02_processed/validate_report.json`, `RUN_DIR/02_processed/anomaly_report.json` |

Inspect rendered chart data before approval. Check that each named series contains an array of observations after resolution, compare counts with the source, and verify time order and axis bindings. A canvas or a loaded library alone cannot prove plotted values. An empty chart is a blocker. Record any browser checks that were unavailable.
