---
name: industrial-doe-analyzer
description: "Standalone industrial/experiment data analysis engine (NOT part of the 9-stage diagnosis pipeline). Dual mode: (a) designed-experiment analysis — DOE design auto-detection (full/fractional factorial with generator recovery and alias-chain disclosure, RSM CCD/BBD, orthogonal array, Latin hypercube), effect/deviation coding, extra-SS ANOVA, BH-FDR, response surface with stationary-point/Hessian classification, Derringer-Suich desirability, operating windows; (b) observational production-condition analysis — core_stats-caliber validated correlations with the full anti-spurious suite (lag-compensated CCF, detrending, Simpson stratification, leave-one-out), leave-one-factor contribution decomposition, Cp/Cpk or Pp/Ppk capability, steady-state windows, drift flags. ALL statistics are computed by deterministic numpy/scipy scripts (zero-LLM); the agent only interprets. Outputs up to 9 schema-validated artifacts (7 per run, mode-dependent), the key one being conclusions/recommendations.json — a machine-readable contract (operating windows with CI, conflicts resolution, confirmations, applicability domain, invalidation conditions) for downstream process-tuning / optimization-control agents. High-throughput: multi-response × multi-factor batch analysis with per-family BH-FDR and effect-size gates. Trigger: DOE, design of experiments, trial data analysis, factorial design, response surface, ANOVA, factor effect, main effect, interaction, desirability, operating window, 工况分析, 试验数据分析, 因子效应, 响应面, 参数相关性, 操作窗口, 高通量数据分析, 工艺优化参考, process tuning reference. Do NOT use for fault root-cause diagnosis (use industrial-diagnostician pipeline), as Step 3 inside the diagnosis pipeline (use industrial-data-processor), or for full 9-stage pipeline orchestration (use industrial-analysis-auto)."
---

# Industrial DOE Analyzer

Standalone high-throughput data analysis engine for **DOE designed experiments** and **production condition (工况) records**. Discipline inherited from the diagnosis pipeline: **deterministic scripts compute every number, the agent only interprets, a deterministic gate blocks bad outputs.** Observational-mode conclusions are correlation-grade (evidence ≤ B) and are hard-gated to `confirmation_needed: true` — correlation must never be executed as causation by a downstream agent.

## Mode Dispatch (Phase 1, automatic)

| Signal | Mode | Statistics path |
|--------|------|-----------------|
| Discrete levels, balanced/orthogonal, generator recovery succeeds | `designed` | effect coding → extra-SS ANOVA → (RSM if curvature) → desirability → windows W1-W5 |
| Axial + center points | `designed` (rsm_ccd) | quadratic model → stationary point → desirability |
| Continuous drifting records, no balance structure | `observational` | anti-spurious correlations → contribution decomposition → steady segments → windows W6-W8 |

User may override via `analysis_context.json` (`mode_override`) — **override changes the mode, never the evidence grade** (grade is checklist-computed; overrides are recorded `overridden_by: "user"`).

## Inputs / Outputs

### Inputs (in `RUN_DIR`)

| File | Description |
|------|-------------|
| `00_input/<data file>` | CSV/Excel/Parquet/Feather/JSON/TSV data table |
| `00_input/analysis_context.json` | *(optional, schema-validated)* objective, responses with spec limits/goals, factors, blocks, covariates, time/group/run-order columns, constraints. If absent, Phase 0 auto-infers it with `assigned_by: "auto"` on every inferred field |
| `00_input/doe_context.json` + `run_table.csv` | platform-authored run-level trial table; convert with `doe_context_adapter.py` |
| AgentWorkShop capture | `manifest.json` + `nodes/<id>.csv` per run; convert with `aws_capture.py build` (or `pivot` for sentinel/stability) |

Full format reference (table rules, run table, context fields, capture layout, QC/profiles/notes, failure codes):
**`references/data-formats.md`**. Platform handoff (intents, ontology params, artifact retrieval,
AgentWorkShop bridge gap): **`references/platform-integration.md`**.

### Outputs (contracts v1.1; gate = `scripts/quality_gate.mjs`)

| File | Gate |
|------|:----:|
| `run_manifest.json` | created by Phase 0 (required by append-pipeline-event.mjs) |
| `artifact_manifest.json` | G-src: artifact registry (kind/path/sha256/schema_version + explicit `missing[]`) — the single source the tasks and external APIs read |
| `01_ontology/{ontology,ontology_brief,ontology_coverage}.json` | ontology stage only (`analysis_context.ontology.mode != off`); `ontology_brief.md` is the Agent's scene contract |
| `01_profile/data_profile.json` | columns/roles/design detection (resolution + alias chains + hull/leverage)/quality/caveats |
| `01_profile/analysis_plan.md` | Agent-authored scene understanding; required whenever the ontology gate is armed |
| `02_analysis/effect_table.json` | designed: effects + `effect_ci95`/`std_effect`/`term_unit`, extra-SS ANOVA, η², BH q, MDE, `interval_semantics` |
| `02_analysis/model.json` | designed: coded coefficients, R²/adj-R²/Q², lack-of-fit, design hull + leverage, saturation/pooling disclosure |
| `02_analysis/association_screen.json` | both modes: design-adjusted vs marginal screen, `causal_claim:"none"`, never feeds a window (G8) |
| `02_analysis/ontology_consistency.json` | designed, brief present: advisory sign/mechanism consistency |
| `02_analysis/correlation_report.json` | observational: validated pairs (r, lag, anti-spurious verdicts, ΔR² contribution) |
| `02_analysis/stability_report.json` | observational: capability (honest Cp/Cpk vs Pp/Ppk labels), steady segments, change points, drift flags |
| `03_figures/plot_manifest.json` | per-figure ink-gate results |
| `conclusions/doe_conclusion.json` | master conclusion, evidence grade A/A−/B, limitations, `authored_by` |
| `conclusions/recommendations.json` | **downstream contract v1.1** — marginal windows (`window_role=marginal_diagnostic`), `joint_windows`/`joint_setpoints` (the only executable carrier), `factor_response_matrix`, `units`, `design_region`, `grid_plan`, four interval types, conflicts, confirmations, applicability domain |
| `conclusions/next_design.json` | fold-over / augment / space-filling / confirm, executable settings inside hard constraints |
| `conclusions/optimization_guidance.json` | platform handoff: `recipe_patch` / `node_setpoints` with mandatory `platform_ref`, lineage |
| `report.html` | G7: interactive analysis report deterministically rendered by `analyze.py report` (agent never hand-edits it); §11 renders the ontology brief, joint setpoints and next design; §12 the integrated advisory; `↺ 历史案例对照` the prior-case chapter |
| `case_recall/` | prior-case recall run by `analyze.py report` (`industrial-case-recall`, deterministic): `prior_cases.json` similar past cases + per-factor recurrence timeline · `prior_cases.md` agent reference · `chapter.md` / `chapter.html` report chapter · `step_status.json` (completed\|skipped\|empty\|failed) |

### Subcommands

`profile` · `run` · `report` · `all` · `build` (design generation from a spec JSON, DS-12) · `manifest` (rebuild `artifact_manifest.json`).

## Pipeline Event Logging

**MANDATORY** when dispatched as an agent (headless script runs write `run_manifest.json` only).
Timing: run the first `analyze.py profile` BEFORE logging `agent_start` — profile creates
`run_manifest.json`, and append-pipeline-event.mjs exits 1 without it:

```bash
node "$SHARED_PATH/scripts/append-pipeline-event.mjs" "$RUN_DIR" \
  --event agent_start --agent doe-analyst --step doe_analysis
node "$SHARED_PATH/scripts/append-pipeline-event.mjs" "$RUN_DIR" \
  --event agent_complete --agent doe-analyst --step doe_analysis \
  --files conclusions/doe_conclusion.json,conclusions/recommendations.json
```

## Dispatch

Launch the `doe-analyst` subagent:

```javascript
Agent({
  agent: "doe-analyst",
  task: `RUN_DIR=<run-dir-path>
SKILL_PATH=<path-to-.claude/skills/industrial-doe-analyzer>
SHARED_PATH=<path-to-.claude/shared>

Read "$SKILL_PATH/references/agent-protocol.md" and execute Phase 0-6.

Key constraints:
- Phase 2 statistics are 100% deterministic scripts — never hand-compute or override numbers
- If analysis_context.json is missing, infer it, mark every inferred field assigned_by:"auto"
- conclusions authored in Phase 3-4 are ENRICHMENTS of the script-generated baseline
  (flip authored_by "script"→"agent" only; never change computed numbers)
- Phase 5 gate (quality_gate.mjs) must pass before reporting done; fix loop max 3
- Phase 6: run `analyze.py report` to render report.html — the HTML is script-generated; never hand-edit it. The report step FIRST runs the integrated improvement-advisory adapter (origin=doe, deterministic, default on; `00_input/advisory_opt_out` disables): it derives the response target from recommendations.response_specs, reuses effect_table.json first-order coefficients as **randomized design evidence** (A-grade intervention path), writes `advisory/` (graded actions + prescriptions + chapter.md + standalone HTML) and §12 renders it in report.html. It THEN runs the prior-case recall (industrial-case-recall, deterministic, default on; `00_input/case_recall_opt_out` disables): this run's effects / conclusions are compared with the line's case library, `case_recall/` is written (prior_cases.md reference + chapter.md/.html) and the `↺ 历史案例对照` section renders it in report.html
- Phase 6 report.md: section 「四、历史案例对照（案例回溯）」 = `case_recall/chapter.md` verbatim + your own 3–6 sentence comparison (case id + window from case_recall/prior_cases.md); `反复出现` is a repeating lead, never proof; a non-completed step gets one honest disclosure line
- Observational windows keep confirmation_needed:true — never flip it off
- Output report.md in Chinese; keep JSON enums in English
`,
  effort: "hi"
})
```

## Downstream Contract (why this skill exists)

`conclusions/recommendations.json` is consumed by downstream optimization workflows when a run is explicitly linked: `industrial-optimizer-loop/scripts/optcore/windows_seed.py` reads operating windows into R001 trial seeds, and `optimizer_gate.mjs` validates the optional prior artifact. `industrial-line-stability-report` may also use DOE windows as advisory context. The optimizer still treats absent prior recommendations as legal; this is an optional handoff, not an automatic dispatch. The contract contains units, expected effect, CI95, confidence, FDR q, sample size, baseline working point, conflict resolution, confirmation experiments, applicability domain, and invalidation conditions.

## Verification

```bash
SKILL_PATH="<path-to-.claude/skills/industrial-doe-analyzer>"
SHARED_PATH="<path-to-.claude/shared>"

# G1-G11: per-mode artifacts schema-valid + strict key check + report.html +
# association/interval/joint/coverage semantics (G8-G11 are n/a when their
# artifact is absent — absence never fails)
node "$SKILL_PATH/scripts/quality_gate.mjs" "$RUN_DIR" \
  --skill-path "$SKILL_PATH" --shared-path "$SHARED_PATH"

# Full suite: 136 legacy assertions + the Phase 5 acceptance cases
uv run --project "$SHARED_PATH/scripts" python "$SKILL_PATH/tests/run_tests.py" all
# Evidence probes (write tests/results/*.json)
uv run --project "$SHARED_PATH/scripts" python "$SKILL_PATH/tests/mc_pi_coverage.py"
uv run --project "$SHARED_PATH/scripts" python "$SKILL_PATH/tests/mc_effect_recovery.py" --reps 1000
uv run --project "$SHARED_PATH/scripts" python "$SKILL_PATH/tests/perf_probe.py"
```

## Failure Recovery

| Scenario | Recovery |
|----------|----------|
| Unreadable data file | Refuse to run; report which formats were tried |
| No numeric columns / all zero-variance | Abort with `zero_variance` report; request usable data |
| Mode ambiguous (half-designed data) | Choose `observational` (conservative) via `mode_override` (Phase 1) + re-run profile; record caveat |
| RSM requested but model linear-only | W4 downgrade: directional advice + generated confirmation design |
| Regime detector finds no steady rows | Windows from best contiguous segments + `confirmation_needed:true`; caveat |
| Gate FAIL | Fix the flagged artifact (script-side rerun, not hand-edit), max 3 rounds |
| validate.mjs unavailable | G6 FAILS by design (no degraded path); report the environment blocker (validator missing at `<shared>/scripts/validate.mjs`) to the main agent — it does not consume fix rounds |
| industrial-data-processor stats package missing | Observational mode is unavailable (`analyze.py` hard-depends on its `core_stats`/`anti_spurious`/`production_regime_detector`); designed mode is unaffected |

## Heterogeneous profile responses (E-1H, M3)

剖面类响应以 `HX-PROF-<SRC>-MEAN` / `HX-PROF-<SRC>-P95` 列登记
（`07_hetero/preprocessed_data_hetero.csv`；v1 不做 PC 分数压缩）；
`07_hetero/column_contract.json` 提供各候选的单位与正常范围。
