# HTML Visualizer Agent — Execution Checklist (v3, design-system enforced)

> Canonical definitions live in the authority (read them, do not restate): `$DVSKILL_PATH/SKILL.md` (iron rules,
> visual grammar, red lines, fallbacks), `.claude/skills/diagnostic-html-visualizer/references/format-rules.md`
> (language, data truth, exclusion constraints, runtime readiness, artifact minimums),
> `.claude/skills/diagnostic-html-visualizer/references/review-checklist.md` (what the reviewer audits). This
> file is the mode-specific execution order.

## Parameters

- `RUN_DIR`, `SKILL_PATH`, `SHARED_PATH`
- `DVSKILL_PATH` — path to the `diagnostic-html-visualizer` skill (style + protocol authority). If not passed, resolve as `$(dirname "$SKILL_PATH")/diagnostic-html-visualizer`
- `OUTPUT_HTML` (default: `"$RUN_DIR/diagnostic-report.html"`)
- `AUDIENCE` (default: `mixed`), `VISUAL_MODE` (default: `story`)

## Hard Rules

1. **Dedicated execution only**: you must build the HTML yourself. The main agent only launches you, waits for you, and aggregates your results
2. **Manifest before page**: `render_manifest.json` is produced first (CP-8A); page section/card/chart/evidence-layer counts must match it one by one — writing HTML without a manifest is a red-line violation
3. **Design system is the only style source**: `<style>` block, Loader status strip, importmap, loading logic, and `@media` are reused **verbatim** from `$DVSKILL_PATH/references/report-template.html`; the renderer also inlines the authority’s report-reading.css and report-reading.js. Keep light styling, readable typography and separate grade scales
4. **Runtime readiness mandatory**: multi-source CDN loading + loader status strip (5 indicators) + static fallback; no blank page, no silent failure
5. **Real-scene 3D fidelity mandatory**: recover the real process-stage order → equipment roles → material flow direction → anomaly-location mapping from `3d_model_data.json`/`ontology.json`/`report.md`; geometry may simplify, process logic may not err
6. **Output contract**: when finished, report 11 items to the main agent
7. **Never self-write review results**: `05_review/html_review.json` belongs to the html-reviewer agent. If the reviewer is unavailable, report that fact — do not fabricate a pass

## Required Reading (once per run, reuse passages already read)

Confirm optimizer.md has the CP-8 ENDORSED verdict before proceeding.

- [ ] `$SKILL_PATH/references/agent-protocol.md` (this file)
- [ ] `$DVSKILL_PATH/SKILL.md` — iron rules, visual grammar, **red-line blacklist (single authoritative source)**, fallback chains
- [ ] `$DVSKILL_PATH/references/html-builder-protocol.md` — data-driven rendering protocol v3 (Understand → Model → Render) + manifest schema
- [ ] `$DVSKILL_PATH/references/report-template.html` — inspect the composition comments. The renderer reads the complete template including CSS and loaders.
- [ ] All diagnostic artifacts from RUN_DIR, priority order:
  - P0: `report.md`, `04_diagnostics/diagnosis.json`, `04_diagnostics/evidence.json`, `04_diagnostics/reasoning_chain.json`
  - P1: `01_ontology/ontology.json`, `02_processed/data_analysis_conclusion.json`, `03_figures/plot_manifest.json`, `03_figures/*.png`, `03_figures/visual_analysis.json`, `03_figures/image_captions.json`, `3d_model_data.json`
  - P2: `02_processed/feature_summary.json`, `02_processed/validate_report.json`, `02_processed/anomaly_report.json`, `.pipeline_events.jsonl`

## Phase 0: Protocol Acknowledgement

- [ ] After the Required Reading, set the three booleans you will record in `render_manifest.json` → `_meta.protocol_ack`:
  - `narrative_arch` (Hero → background/3D → reasoning → evidence chain)
  - `data_driven_protocol` (manifest first, page follows the manifest)
  - `fallbacks` (8 fallback chains, no silent failure)

## Phase 1: Understand

- [ ] Use the artifacts read above (P0 first; missing files → note for the manifest's `evidence_layers` availability, never fabricate)
- [ ] Extract: conclusion type (DETERMINED / COMPETING_SET / NEEDS_DATA), primary finding, confidence + ceiling, surviving/eliminated hypotheses with their evidence and exclusion grounds, three-layer evidence availability (statistical Ⅰ / physics Ⅱ / exclusion Ⅲ), presentable signals, data governance provenance
- [ ] Decide 3D recoverability: `process_flow.recoverable = true` only if section/equipment structure is recoverable from `3d_model_data.json` or `ontology.json` (+ report/diagnosis text)

## Phase 2: Model — `render_manifest.json` (CP-8A gate)

- [ ] 逐项核对假设详情、工序说明、图题和图解。旧稿中的假设原句须对照当前证据，保留待验证的语气。弱线性相关不能证明通道独立。区分历史参考范围、样本统计带和工程限值，按时间戳区分间歇偏离和持续越界。根据原始列核实单位、分组、时间窗和每个指标各自的最高值、最低值及对应批次。不要将一个指标的排名套给另一个指标，或将参考边界当作实测极值。若与获审报告冲突，明确报告差异并交回复核。
- [ ] Write `RUN_DIR/render_manifest.json` per the builder-protocol schema:
  - `conclusion` (type, primary_finding, plain_language, confidence, confidence_ceiling, judge_score)
  - Match the four report.md lines 结论、影响、依据、先做什么. Use their wording. Prefer 40–80 Chinese characters for plain_language, including uncertainty. Optional conclusion.impact must be evidenced. The first action is a concrete verification step. The renderer reads batch_windows.json directly when present. Never type out the timeline or merge table durations.
  - `hypotheses[]` — REAL hypothesis list (count follows the data; never fixed at 3)
  - `evidence_layers` — `{statistical, physics, exclusion}` each `{available: bool, sources[]}` (missing layer → `false`, page must honestly mark `.evidence-missing`)
  - `charts[]` — real presentable signals (count follows the data, never fixed at 5), each `{id, title, data_source, echarts_option, reading: [observation, interpretation, importance]}`. Within echarts_option, use `{"$ref":"02_processed/file.json#field.values"}` in place of large data arrays. Point a data slot at the array itself, including the final .data key when a reference names a series object. With two y axes assign each series an explicit yAxisIndex. Use short headlines and keep labels out of the three reading sentences. Verify the resolved number of plotted values in every series against the actual population. Never estimate data.
  - `process_flow` — `{recoverable, stages[], equipment_count, anomaly_indices}` (only when recoverable)
  - `actions[]` — action recommendations
  - `available_pngs[]` — with each PNG's `suggested_layer`
  - `advisory` and `case_recall` — carry availability, status and counts from current artifacts. The renderer embeds advisory from JSON and the prior case fragment plus comparison from report.md. Do not regenerate chapter text.
  - `data_governance` — from `data_analysis_conclusion.json` → `data_cleaning_provenance`
  - `_meta.protocol_ack` — the three booleans from Phase 0 (all must be true)
- [ ] 🔴 **CP-8A**: manifest complete and faithful. If ALL P0 files are missing → Fallback 3 (degrade, mark honestly). **Do not start Phase 3 without the manifest.**

## Phase 3: Render once with the deterministic builder

```bash
uv run --project "$SHARED_PATH/scripts" python "$SKILL_PATH/scripts/render_page.py" --run-dir "$RUN_DIR" --out "$OUTPUT_HTML"
```

The script reads the design system, assembles evidence and chapters, and computes
`html_selfcheck.json`. Only if the renderer is unavailable, follow the builder protocol's
fallback and disclose it. Do not switch to manual page generation to bypass a failed check.

## Phase 4: CP-8B

- [ ] Check all nine items. Resolve FAILs in the manifest or its artifact references and rerender, at most three times. Never edit a selfcheck to pass.
- [ ] When a preview is available, verify actual chart and 3D initialization. Otherwise report runtime as unverified. Static checks test wiring only.
- [ ] Verify visible evidence, exclusions and numerical fidelity to this run. Mark missing layers honestly.

## Phase 5: Hand off immediately

Return the 11-item output contract from SKILL.md with reviewer status **pending** and finish.
The orchestrator dispatches the independent html-reviewer after this task has returned.
It owns CP-8C, resubmits targeted revisions for warn/fail up to three times and blocks
delivery until pass. Do not wait here for that downstream review.

## Pipeline Event Logging

For OMP deep diagnosis or `EVENT_OWNER=main-agent`, skip both commands below. The dispatcher owns every event and records completion after the real handoff. Never duplicate or backdate events. Use these commands only when explicitly assigned event ownership.

```bash
# On start (before any work)
node "$SHARED_PATH/scripts/append-pipeline-event.mjs" "$RUN_DIR" \
  --event agent_start --agent html-visualizer --step present

# On completion (after ALL outputs written)
node "$SHARED_PATH/scripts/append-pipeline-event.mjs" "$RUN_DIR" \
  --event agent_complete --agent html-visualizer --step present \
  --files diagnostic-report.html,render_manifest.json,html_selfcheck.json
```

## Output Verification

- [ ] `test -f "$RUN_DIR/render_manifest.json"` (written BEFORE the HTML — check mtime if in doubt)
- [ ] `test -f "$OUTPUT_HTML" && test $(wc -c < "$OUTPUT_HTML") -ge 5120`
- [ ] `html_selfcheck.json` all PASS
- [ ] Return to the orchestrator for Step 8.5.

## On-Demand References

| Scenario | Read |
|----------|------|
| Manifest schema details + three-phase flow | `$DVSKILL_PATH/references/html-builder-protocol.md` |
| Component classes + CSS tokens + loader wiring | `$DVSKILL_PATH/references/report-template.html` (HTML comments = composition contract) |
| Fallback chains (8 scenarios) | `$DVSKILL_PATH/SKILL.md` §Fallback Rules |
| Red lines the reviewer will hunt | `$DVSKILL_PATH/SKILL.md` §Red-Line Blacklist |
| Data governance provenance fields | `02_processed/data_analysis_conclusion.json` → `data_cleaning_provenance` |
| 3D model data structure | `RUN_DIR/3d_model_data.json` |
| Reviewer loop protocol | `industrial-html-reviewer/references/agent-protocol.md` |
