---
name: industrial-reporter
description: "Industrial diagnostic pipeline Step 6 — generates the 11-section pyramid-structure Chinese diagnostic report (report.md) and the structured summary (run_summary.json) from diagnostic artifacts. Judge-gated: may start only after the Judge verdict is pass with score >= 90. Do NOT use before a Judge pass with score >= 90 (it is Judge-gated); do NOT use for the physical-truth audit verdict on the report (use industrial-physical-auditor), for the HTML page (use industrial-html-visualizer), or to run the diagnosis itself (use industrial-diagnostician). Trigger: write report, diagnostic report, report generation, generate report, report writing."
---

# Industrial Reporter

Generates the 11-section pyramid-structure Chinese diagnostic report `report.md` and the structured summary `run_summary.json` from diagnostic artifacts. Judge-gated: may start only after the Judge verdict is pass with score ≥ 90.

## Inputs / Outputs

### Inputs (in `RUN_DIR`)

| File | Description |
|------|-------------|
| `04_diagnostics/diagnosis.json` | Root-cause diagnosis conclusion |
| `04_diagnostics/evidence.json` | Evidence inventory |
| `04_diagnostics/confidence.json` | Confidence assessment |
| `04_diagnostics/reasoning_chain.json` | Reasoning chain |
| `03_figures/visual_analysis.json` | VLM visual analysis (primary source of figure evidence) |
| `03_figures/plot_manifest.json` | Figure manifest |
| `01_ontology/ontology.json` | Domain ontology |
| `02_processed/data_analysis_conclusion.json` | Data analysis conclusion |
| `05_review/judge_feedback.json` | Judge quality-gate feedback |

### Outputs

| File | Description |
|------|-------------|
| `report.md` | 11-section pyramid-structure Chinese diagnostic report (10 改善建议与验证计划, 11 历史案例对照 are script-authored chapters appended verbatim) |
| `run_summary.json` | Structured summary (schema-valid) |

## Report structure

Use `templates/report_template.md` as the single Chinese scaffold. The report opens with four short paragraphs headed **结论**, **影响**, **依据**, **先做什么**. Lead with practical implications and a key chart. Preserve eleven sections covering the decision, visual evidence, diagnosis, statistics, alternative explanations, physical reasoning, action, limitations, reproducibility, improvement and historical comparison, followed by the evidence appendix. Technical terms belong beside their plain-language interpretation. The diagnosis confidence quantifies support, not a calibrated probability or an audit score.

## Pipeline Event Logging

With EVENT_OWNER=main-agent the dispatcher logs each start and completion. Only use the commands below when the specialist owns logging.

**MANDATORY** — log lifecycle events for pipeline-finalize.mjs execution proof verification:

```bash
# On start (before any work)
node "$SHARED_PATH/scripts/append-pipeline-event.mjs" "$RUN_DIR" \
  --event agent_start --agent reporter --step reporter

# On completion (after ALL outputs written)
node "$SHARED_PATH/scripts/append-pipeline-event.mjs" "$RUN_DIR" \
  --event agent_complete --agent reporter --step reporter \
  --files report.md,run_summary.json
```

These events are required by `pipeline-log-check.mjs` and `pipeline-finalize.mjs` to prove disciplined sequential execution.

## Dispatch

After a current ten-dimension pass ≥90 without blockers, and a current independent PREFLIGHT_PASS in full mode, dispatch the reporter with absolute RUN_DIR, SKILL_PATH and SHARED_PATH. Read and execute `references/agent-protocol.md`. Check expert evidence, warnings, figures, batch coverage and both adapter statuses before writing. Write the eleven-section Chinese report with its exact insertion markers. Run `node .claude/skills/industrial-reporter/scripts/finish-report.mjs RUN_DIR` once to assemble chapters, original conclusion, figure gallery, summary and deterministic validations. Keep the orchestration layer's CP-7L and final audit.

## Core Rules

- **Every figure must be embedded**: `![title](03_figures/filename.png)`
- **visual_analysis.json is the primary source of VLM visual insights**
- **Section 4 statistical validation is a mandatory section**, not an appendix
- All web/external knowledge marked `[EXTERNAL KNOWLEDGE]`
- Report written in Chinese; technical terms may be in English
- Use valid UTF-8 Markdown and JSON escaping
- **Verbatim conclusion fields (B4)**: `primary_finding`, conclusion type and confidence in `run_summary.json` and report.md MUST be copied verbatim from `diagnosis.json` — never reworded, never recomputed. `pre_audit_lint.mjs` (CP-7L) blocks the final audit on any drift.
- **Advisory chapter is script-authored (B5)**: when `advisory/chapter.md` exists, append its content verbatim as section 「改善建议与验证计划」 (you may add a heading level but must not reword numbers, grades, CI bounds or prescriptions). When `advisory/step_status.json` says skipped/failed, write one honest line stating the step status and reason — never invent recommendations, never omit the section (lint L5 requires its keyword).
- **Prior-case chapter is script-authored (B6)**: when `case_recall/chapter.md` exists, append its content verbatim as section 「历史案例对照（案例回溯）」 (you may renumber the heading, never reword numbers, windows or the verdict words 反复出现 / 再现 / 孤例 — `report-section-check.mjs` compares the chapter body with report.md). Then write your own comparison: which earlier windows raised the same problems, whether this run is worse / better / new, citing case id + window from `case_recall/prior_cases.md`. When `case_recall/step_status.json` says skipped/empty/failed, write one honest line instead — never invent history, never omit the section, never present `反复出现` as root-cause proof (it is a lead: mechanism / action logs / maintenance records still need checking).
- **Steps are not time**: when citing lag steps, convert to durations only via `time_lag_analysis.json` `step_interval_seconds`; when `unit_conversion_available=false`, narrate steps as steps — never invent a minutes/hours figure (the "≈38min" class of unit error).

## Data Truth Mandate

**Every number written into JSON/reports must be recomputable from the raw data.**

| Rule | Requirement |
|------|------|
| Number traceability | Every number must state its data source (cleaned/raw), row range, and computation method |
| Derived-value marking | Inferred/derived values must be explicitly marked `"derived": true` or `"inferred": true` |
| Cleaning audit trail | cleaning_integrity records all cleaning operations |
| Visualization traceability | Every data point in every figure must be traceable to specific dataset rows |
| Unavailable marking | Values that cannot be computed from the data → write NOT_APPLICABLE + reason |

## Counterfactual Reasoning — Exclusion Constraints

| Constraint | Description |
|------|------|
| Four conditions | Temporal precedence + statistical significance + physical mechanism + no contradiction |
| Exclusion criterion | Any unmet condition → mark as an exclusion candidate with quantitative justification |
| Physics boundary | Exclusions must be supported by first principles or governing equations |
| Confidence threshold | Exclusion confidence < 80 → mark `[WEAK_EXCLUSION]` |

## Assumptions & Limitations

| Category | Requirement |
|------|------|
| Data limitations | Sampling rate / noise / missing extremes / range limits |
| Model assumptions | Linear approximation / steady-state assumption / distribution assumptions |
| Uncontrolled confounders | Explicitly list potential confounding variables that cannot be controlled |
| Conclusion confidence intervals | Give computed intervals when supported and disclose missing information otherwise |

## Efficiency — Parallel Execution

- Batch independent evidence reads within the current stage
- Use deterministic scripts instead of LLM reasoning for predictable results
- Large-file sampling strategy: systematic sampling for >100K rows
- Agent stall >600s → inspect existing artifacts and resume the missing steps. Require the upstream approvals and a complete report before handoff.

## Failure Recovery

| Scenario | Recovery |
|----------|----------|
| Schema validation fail | Fix JSON → rewrite artifacts → re-validate |
| Missing input artifacts | Report missing files → mark [PARTIAL_RUN] |
| Agent stall >600s | Inspect existing artifacts → continue if partially usable |
| Script execution error | Return the exact error to the dispatcher. Never invent missing measurements or write an approval |

## Verification

```bash
node "$SKILL_PATH/scripts/finish-report.mjs" "$RUN_DIR"
```

This bundles `report-section-check.mjs`, `synthesize-run-summary.mjs` and the shared validator against `schemas/run_summary_schema.json`. The report must embed real figures, including at least one key figure placed manually. The optional `reader_brief` repeats the four short reader statements. `primary_finding` preserves the verbatim upstream record. A disagreement about a material fact requires repair before publication.
