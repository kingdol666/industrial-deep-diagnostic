---
name: industrial-analysis-auto
description: "Fully automated orchestrator for industrial deep diagnosis — integrates 8 standardized sub-skills into an end-to-end diagnostic pipeline, from raw sensor/process data to a Chinese-language diagnostic report plus an HTML visualization page, with zero human intervention. 3 modes: auto/interactive/minimal. Outputs: report.md + diagnostic-report.html. Trigger: industrial diagnosis, root cause analysis, fault diagnosis, production process anomaly, quality defect analysis, prediction, failure prediction, predictive maintenance, sensor data analysis, process parameter optimization, SPC excursion, manufacturing diagnostics, automatically run the full 8-step diagnostic pipeline after uploading CSV/XLSX/Parquet data. Do NOT use for a single-purpose diagnosis when upstream artifacts already exist and only the diagnostic engine is needed (use industrial-diagnostician); do NOT use to run only the post-run E0-E8 enhancement stages on a completed run (use industrial-analysis-enhance-auto); do NOT use for format adaptation / multi-format ingestion alone (use industrial-data-preprocessor); do NOT use for standalone DOE analysis (use industrial-doe-analyzer), watch/alert screening (use industrial-sentinel), stability reporting (use industrial-line-stability-report), or closed-loop tuning campaigns (use industrial-optimizer-loop)."
---

# Industrial Analysis Auto — Full Pipeline Orchestrator

End-to-end industrial deep diagnosis auto-orchestrator. Upload sensor/process data → 8 fully automated diagnosis steps → `report.md` + `diagnostic-report.html`.

## Single-CSV full runs

Use [the dispatch card](references/dispatch.md) and scripts/deep-steps.mjs for CP-1/2, chapters and final validation. Reuse numerical evidence only when the population, grouping, parameters and units agree. Record sources and run missing discriminating tests. Never copy an old conclusion.

## Inputs / Outputs

### Inputs
| Input | Required | Description |
|-------|----------|-------------|
| CSV/XLSX/Parquet data file | ✓ | Industrial sensor/process data (CSV, XLSX, Parquet) |
| run_config.json (auto-generated) | ✓ | Run configuration (interaction_mode etc.) |
| Reference docs (optional) | - | Process reference documents under data/references/ |

### Outputs
| Output | File | Gate |
|--------|------|:----:|
| Diagnostic ontology | 01_ontology/ontology.json | CP-2 |
| Data analysis conclusion | 02_processed/data_analysis_conclusion.json | CP-4 |
| Diagnosis conclusion | 04_diagnostics/diagnosis.json | CP-5 |
| Quality gate result | 05_review/judge_feedback.json | CP-6 |
| Final report | report.md / run_summary.json | CP-7 |
| Physical audit | optimizer.md | CP-8 |
| HTML report | diagnostic-report.html / 05_review/html_review.json | CP-9 |

## TL;DR

```
Input : CSV/XLSX/Parquet industrial sensor/process data
Output: Chinese-language diagnostic report (report.md) + HTML visualization walkthrough page (diagnostic-report.html)
Core  : ontology construction → detrending/stratification/Simpson detection → competing hypotheses → physics verification → Judge review → HTML visualization
Default: FULL-AUTO — baseline Steps 0-9 run continuously; optional deep enhancement is Step 10
```

## Run Modes (run_config.run_mode)

| Mode | Purpose | Trigger |
|------|---------|---------|
| **fast** | Quick root-cause + correlation answer, same reasoning core | explicitly set by caller with `--mode fast` / run_config.run_mode=fast |
| **full** (default) | Benchmark/paper-grade full evidence chain | default from setup.mjs; benchmark pipeline; user asks for 完整/详尽 |

**fast vs full — what is cut (reasoning core untouched: ontology-first, competing-hypotheses exclusion, four-condition causality, judge gate, final physical audit all stay)**:

| # | Cut in fast | Rationale | Scope |
|---|-------------|-----------|:-----:|
| 1 | Data-processor performs the pre-profile in Step 3 | A separate Step 2P is used only in full mode for >20K rows | fast only |
| 2 | Step 3.5 VLM: only plots with `vlm_priority=MANDATORY`, cap 4; skip entirely if no vision model | VLM is L4 evidence, judge discounts it anyway | fast only |
| 3 | Step 5b pre-report audit SKIPPED — CP-8 final audit remains the sole physical gate | pre-audit + final audit overlap heavily on small runs | fast only |
| 4 | Plot budget ≤8 (trend overlay / dual-axis compensation / stratified scatter / CCF window / correlation robustness / causal evidence + 2 free) | 18 plots burned 12 min; 6 carry the reasoning | fast only |
| 5 | Reuse verified statistics for the exact population, units, lag and scope, with source paths | Compute missing discriminators and independently check material claims | both modes |
| 6 | Report embeds ≤8 key figures | smaller report, faster HTML | fast only |
| 7 | RAG: single attempt, 60s timeout, then `parameter_to_physics.json` fallback | 502 retry loops burned minutes | fast only |

Stage timings vary by data and model. Compare matched inputs with pipeline-timing.mjs. Judge and physical review are necessary checks. They do not measure root-cause accuracy against independent ground truth.

## Core Principle

Diagnosis = exclusion, not confirmation. Every conclusion requires four conditions: temporal precedence + statistical significance + physical mechanism + no contradiction.

| Pillar | Principle |
|--------|-----------|
| Scenario-Adaptive | Drive the analysis flow from data characteristics — no hardcoded process types |
| RAG Deep Understanding | Semantic understanding via RAG knowledge, not mechanical mapping |
| Data↔Ontology Bidirectional | Ontology predicts → data confirms; data reveals → ontology explains |
| Physics-Based | Every correlation must be traceable to governing equations |

## Pipeline Flow

```
Step 0-1: Setup + Inspect (main agent)
    ↓
Step 2+2.5: [industrial-ontology-builder] → CP-2, CP-3
    ↓
Step 3+3.3: [industrial-data-processor] → CP-4
    ├─ fast: ≤8 plots; VLM ≤4 MANDATORY plots or caption fallback; no separate 2P agent
    └─ full: profile pre-pass eligible >20K rows; full plot/VLM policy
    ↓
Step 4: [diagnostician] → CP-5
    ├─ fast: reuse upstream statistics; ≤16 tool-call advisory
    └─ full: exhaustive competing-hypothesis protocol
    ↓
Step 5a: [judge] → CP-6
    ├─ full only: Step 5b pre-report physical audit
    └─ fast: record 5b skip reason; CP-8 remains mandatory
    ↓ CP-6 pass
Step 5c: [improvement-advisory] deterministic script → CP-5C (never blocks)
    ↓
Step 5d: [industrial-case-recall] deterministic script → CP-5D (never blocks)
    ↓
Step 6: [industrial-reporter] → CP-7 + CP-7L
    ↓
Step 7: [industrial-physical-auditor] (final) → CP-8 ENDORSED
    ↓
Step 8: [industrial-html-visualizer] (unless explicit opt-out)
    ↓
Step 8.5: [industrial-html-reviewer] → CP-9
    ↓ PASS
Step 9: Finalize; only then record run_completed
```

## Sub-Skill Map

| Step | Sub-Skill | Agent | CP Gate |
|:----:|-----------|-------|:-------:|
| 2+2.5 | `industrial-ontology-builder` | context-builder | CP-2, CP-3 |
| 3+3.3 | `industrial-data-processor` | data-processor | CP-4 |
| 4 | `industrial-diagnostician` | diagnostician | CP-5 |
| 5a | `industrial-judge` | judge | CP-6 |
| 5b | `industrial-physical-auditor` (PRE_REPORT_AUDIT=true) | report-reviewer | CP-6 |
| 5c | `industrial-improvement-advisor` (deterministic, no agent) | main-agent | CP-5C |
| 5d | `industrial-case-recall` (deterministic, no agent) | main-agent | CP-5D |
| 6 | `industrial-reporter` | reporter | CP-7 |
| 7 | `industrial-physical-auditor` (final) | report-reviewer | CP-8 |
| 8 | `industrial-html-visualizer` | html-visualizer | — |
| 8.5 | `industrial-html-reviewer` | html-reviewer | CP-9 |

## Dispatch

**Mandatory OMP dispatch order**. Main owns lifecycle events and passes EVENT_OWNER=main-agent to each task. Append each agent_start serially and wait for success before launching the task in a separate call. Do not schedule a task if the event failed. The data processor and diagnostician must always be dispatched in separate rounds. Wait for the full CP-4 handoff and successful processor completion before recording the diagnostician start. A task dependency or polling loop does not satisfy this rule.

Each sub-step dispatches its corresponding sub-agent via the Claude Code `Agent` tool.

**Before dispatch, read the schema-validated `00_input/run_config.json` and use `run_mode` as the mode authority.** For each conditional stage that is skipped, append a matching `artifact_check_complete` event with `--data '{"skipped_stage":"<stage>","reason":"<reason>"}'` and append the same `{stage, reason, event:"artifact_check_complete"}` record to `run_manifest.execution_policy.audit.skipped_stages`. The finalizer rejects a declared skip without a matching log event. Do not add skip records for stages that actually ran.

**Every dispatch prompt SHOULD carry these four audit lines**. The Agent tool has no hard per-call tool-count limiter; `HARD_BUDGET` is an instruction, not mechanical enforcement. The machine-enforced controls are schema-validated `run_mode`, final artifact gates, and recording of conditional-stage skips:

```
HARD_BUDGET: review progress at N calls, finish mandatory checks and report any unresolved gaps (N = budget-table cap ×2)
MODE: fast | full
SINGLE_READ: the essentials are already inlined here — read SKILL.md at most once, never re-read after work starts
REUSE_MANDATE: cite verified statistics as [reused] with source and population. Independently verify decisive values during review and recalculate disputed or changed inputs.
```

**Event-log proof is mandatory**. Assign one writer per dispatch. For OMP or the single-CSV dispatch card the orchestrator logs the actual start and completion and passes `EVENT_OWNER=main-agent` to the specialist. Otherwise put these two commands in the specialist prompt. A missing start cannot be backdated. For preflight, include --data '{"audit_mode":"pre_report"}' on both start and completion and list only 05_review/optimizer_preflight.md. Final audit lists only optimizer.md. Only the orchestrator logs `repair_spawn`, once per real re-diagnosis dispatch.

```
FIRST: node "$SHARED_PATH/scripts/append-pipeline-event.mjs" "$RUN_DIR" --event agent_start --agent <agent> --step <step>
LAST:  node "$SHARED_PATH/scripts/append-pipeline-event.mjs" "$RUN_DIR" --event agent_complete --agent <agent> --step <step> --files <comma-separated outputs>
```

(Fast-reuse ontology path: when `ontology_store.mjs reuse` ran, the script writes `01_ontology/ontology_reuse.json` and no context-builder is dispatched — no context-builder events are expected.)

```javascript
// Step 2+2.5: Ontology Builder
Agent({
  subagent_type: "context-builder",
  prompt: `DATA_PATH=<data-path>
RUN_DIR=<run-dir>
SKILL_PATH=<path-to-.claude/skills/industrial-ontology-builder>
SHARED_PATH=<path-to-.claude/shared>
INTERACTION_MODE=auto

Read skill://industrial-ontology-builder and execute the ontology construction protocol.
`
})

// Step 3+3.3: Data Processor
Agent({
  subagent_type: "data-processor",
  prompt: `DATA_PATH=<data-path>
RUN_DIR=<run-dir>
SKILL_PATH=<path-to-.claude/skills/industrial-data-processor>
SHARED_PATH=<path-to-.claude/shared>

Read skill://industrial-data-processor and execute. ontology_first — read ontology before any statistical work.
`
})

// Step 4: Diagnostician
Agent({
  subagent_type: "diagnostician",
  prompt: `DATA_PATH=<data-path>
RUN_DIR=<run-dir>
SKILL_PATH=<path-to-.claude/skills/industrial-diagnostician>
SHARED_PATH=<path-to-.claude/shared>

Read skill://industrial-diagnostician and execute. Fuses data + ontology + physics + VLM + time-lag.
For repair loops, pass REPAIR_INSTRUCTIONS=<instructions>.
`
})

// Step 5a: Judge + Step 5b: Physical Auditor (parallel)
Agent({
  subagent_type: "judge",
  prompt: `RUN_DIR=<run-dir>
SKILL_PATH=<path-to-.claude/skills/industrial-judge>
SHARED_PATH=<path-to-.claude/shared>

Read skill://industrial-judge and execute. 10-item quality gate → judge_feedback.json.
`
})
Agent({
  subagent_type: "report-reviewer",
  prompt: `RUN_DIR=<run-dir>
SKILL_PATH=<path-to-.claude/skills/industrial-physical-auditor>
SHARED_PATH=<path-to-.claude/shared>
PRE_REPORT_AUDIT=true

Read skill://industrial-physical-auditor and execute pre-report audit.
`
})

// Step 6: Reporter
Agent({
  subagent_type: "reporter",
  prompt: `RUN_DIR=<run-dir>
SKILL_PATH=<path-to-.claude/skills/industrial-reporter>
SHARED_PATH=<path-to-.claude/shared>

Read skill://industrial-reporter and execute. Judge-gated.
`
})

// Step 7: Physical Auditor (Final)
Agent({
  subagent_type: "report-reviewer",
  prompt: `RUN_DIR=<run-dir>
SKILL_PATH=<path-to-.claude/skills/industrial-physical-auditor>
SHARED_PATH=<path-to-.claude/shared>

Read skill://industrial-physical-auditor (final mode). Audit report.md → optimizer.md.
`
})

// Step 8: HTML Visualizer (AUTO)
Agent({
  subagent_type: "html-visualizer",
  prompt: `RUN_DIR=<run-dir>
SKILL_PATH=<path-to-.claude/skills/industrial-html-visualizer>
SHARED_PATH=<path-to-.claude/shared>

Read skill://industrial-html-visualizer and execute. Non-interactive — after CP-8 ENDORSED, immediately launch.
`
})

// Step 8.5: HTML Reviewer
Agent({
  subagent_type: "html-reviewer",
  prompt: `RUN_DIR=<run-dir>
SKILL_PATH=<path-to-.claude/skills/industrial-html-reviewer>
SHARED_PATH=<path-to-.claude/shared>

Read skill://industrial-html-reviewer and execute. Review → pass, warn or fail. Only pass clears CP-9.
`
})
```

Sub-agents communicate through the filesystem, never through the main-agent context.

---

## Main-Agent Steps

### Step 0: Setup

```bash
SKILL_PATH="<this-skill-directory>"
PROJECT_ROOT="$(cd "$SKILL_PATH/../../.." && pwd)"

# Create run directory
node "$SKILL_PATH/scripts/setup.mjs" --name <scene_name> --mode fast|full --base-dir "$PROJECT_ROOT/workspace/diagnostic-runs"

# Setup Python venv
node "$SHARED_PATH/scripts/uv_env_setup.mjs"
```

`setup.mjs` bootstraps `run_manifest.json` + `.pipeline_events.jsonl` with `run_initialized` event.

**Shell compatibility convention (mandatory)**: all bash commands must not use cmd built-in syntax (`cd /d`, `dir`, backslash paths).
For cross-drive/directory switching, invoke directly with absolute paths (`node "D:/.../setup.mjs"`) or use `cd "D:/path" && cmd`.
(Verified in practice: `cd /d D:\...` fails and retries under POSIX bash, wasting ~1 minute.)

**RAG availability pre-check (3s fast-fail)**: execute once at the end of Step 0 and record in run_config:
```bash
curl -m 3 -s http://localhost:8764/health >/dev/null 2>&1 && RAG_AVAILABLE=true || RAG_AVAILABLE=false
```
`RAG_AVAILABLE=false` → ontology-builder goes straight to the `parameter_to_physics.json` fallback path and skips Phase 2/3
(avoids repeated runtime probing and idle web-search spinning under uncontrollable networks).

### Step 0.5: Adaptive Data Preprocessing (data-source agnosticism gate)

Before inspecting, normalize ANY user data source into the canonical pipeline
input. Run the E-1 stage when the data is a directory, an Excel workbook
(xlsx/xlsm with multiple sheets), a JSON dump, Markdown/HTML tables, or a
mix of formats:

```bash
uv run --project "$SHARED_PATH/scripts" python "$SKILL_PATH/../industrial-data-preprocessor/scripts/data_preprocessor.py" \
  --data-path <data_file_or_dir> --output "$RUN_DIR/00_input" --name <scene_name> \
&& node "$SKILL_PATH/../industrial-data-preprocessor/scripts/quality_gate.mjs" --run-dir "$RUN_DIR" \
&& uv run --project "$SHARED_PATH/scripts" python "$SKILL_PATH/../industrial-hetero-preprocessor/scripts/build.py" \
  --raw-path <data_file_or_dir> --run-dir "$RUN_DIR" \
&& node "$SKILL_PATH/../industrial-hetero-preprocessor/scripts/quality_gate.mjs" --run-dir "$RUN_DIR" --raw-path <data_file_or_dir>
```

It writes `00_input/preprocessed_data.csv` (canonical table), a
`preprocessing_report.json` audit (per-source disposition, encoding/delimiter/
sheet adaptation, merge keys), and preserves non-tabular docs in
`00_input/context/`. `DATA_PATH` for all downstream steps = the canonical
`preprocessed_data.csv`; `raw_data_path` + the preprocessing block remain in
`input_manifest.json` for provenance. If the report says `no_tabular_data`,
stop and report the audit to the user instead of proceeding.

Follow Step 0.5 in references/orchestration-steps.md for E-1H anchor integrity, the joined table and explicit opt-out. Read `skill://industrial-data-preprocessor` for the full adaptation matrix.

**Line-bound online API tools (`idd_linedata`)**: when the runtime tool catalog includes `idd_linedata`, the question may require supplementary line APIs in addition to the primary data path — call `list_sources` first (typed params, returns, `time_range`), then `fetch_window` with the requested `range` (≤8 fetches per attempt). Fetch what the question names: product/model schedule, node physical-meaning mapping, test/performance data, or a specific process sub-window. Read returned `data_path`s; for node mapping join data columns on `virtual_id` and cite `physical_meaning`/`unit`/`meaning_confidence` — never guess column meanings. Keep these supplementary datasets as evidence in the run report; never discard them silently.

### Step 1: Inspect

```bash
node "$SKILL_PATH/scripts/inspect.mjs" <data_path>
```

Log pipeline events:
```bash
node "$SHARED_PATH/scripts/append-pipeline-event.mjs" "$RUN_DIR" \
  --event step_start --agent main-agent --step inspect \
  --data '{"data_path":"<data_path>"}'

node "$SHARED_PATH/scripts/append-pipeline-event.mjs" "$RUN_DIR" \
  --event step_complete --agent main-agent --step inspect \
  --files 00_input/input_manifest.json,00_input/user_context.json
```

**Write DATA_PATH back into run_config (fingerprint contract, mandatory)**: the ontology asset store fingerprints the data at publish time via `run_config.data_path` / `input_manifest.files[]`; if neither is filled, the entry is stored with `schema_fp=null` and fast-reuse can NEVER hit (observed 2026-10-13: published ontology unusable for reuse). After Step 1, set `00_input/run_config.json` → `data_path: "<DATA_PATH>"` (and prefer `input_manifest.files: [{path: "<DATA_PATH>"}]`).

### Step 2-F: Ontology Deterministic Fast Path (reuse hit ≤60s, plan v5 F1)

**Before** dispatching Step 2, attempt the deterministic fast path (pure script asset copy + validation, no semantic judgment; outside the scope of Blacklist #2 "main agent executes the sub-agent protocol"):

```bash
node "$SHARED_PATH/scripts/ontology_store.mjs" fast-reuse \
  --data <DATA_PATH> --run-dir "$RUN_DIR" [--scene <scene_key>]
```

- Output `fastPath:true` → write an event recording the skip reason (satisfies the strictly-sequential `not_applicable` convention):

```bash
node "$SHARED_PATH/scripts/append-pipeline-event.mjs" "$RUN_DIR" \
  --event step_complete --agent main-agent --step context_builder \
  --data '{"fastpath":true,"reason":"store reuse — deterministic fast path"}'
```

  Then write a `clarification_auto_inferred` event (the fast path has already generated `00_input/clarification_needed.json` AUTO_RESOLVED), and **jump directly to Step 3** — do not dispatch the context-builder sub-agent, do not enter hub wait. CP-2 (schema validation + ≥1KB) is already enforced inside fast-reuse; on failure it automatically rolls back and returns fastPath:false.
- Output `fastPath:false` → proceed with the Step 2 sub-agent dispatch below (extend/miss still require LLM semantic judgment; the Phase -1 instructions remain in effect).
- When `run_config.ontology.mode` is `full`, skip Step 2-F (user forces a rebuild).

### Step 2 + 2.5: Ontology Builder

Read `skill://industrial-ontology-builder` and dispatch via `Agent({subagent_type: "context-builder", ...})`. Key:
- `DATA_PATH`, `RUN_DIR`, `SKILL_PATH`, `SHARED_PATH` must be absolute paths
- `SKILL_PATH` = path to `industrial-ontology-builder` skill directory
- `INTERACTION_MODE` = `auto` (default for FULL-AUTO)
- **Forward the `## Ontology Directive` (ONTOLOGY_MODE / ONTOLOGY_SOURCE) from the runtime prompt** into the dispatch task — the agent executes the Phase -1 mode dispatch based on it:
  - `reuse` hit: the agent copies the asset ontology and completes this step with CP-2 validation within 30 seconds (the largest time win in this pipeline; rebuilding is forbidden)
  - `extend`: incrementally build only the new columns, then merge
  - `full`: standard full flow
- **Sub-agent stop-loss cap**: if cumulative waiting for `ontology.json` exceeds **8 minutes** without completion → abort the sub-agent task; the main agent builds a minimal valid ontology locally per the fallback protocol using `parameter_to_physics.json` (≤3 minutes). Three consecutive serial long waits are forbidden (180s+240s+300s=12 minutes of idle spinning was the largest measured waste).
- All file writes after dispatch must use absolute paths (sub-agent relative-path writes are a historical root cause of failures).

**CP-2**: `ontology.json` ≥1KB + schema-valid. **Immediately after CP-2 passes, publish to the ontology asset store (mandatory in all modes; this is the prerequisite for future reuse hits)**:
```bash
node "$SHARED_PATH/scripts/ontology_store.mjs" publish --run-dir "$RUN_DIR"
```
**CP-3**: `clarification_needed.json` contains `AUTO_RESOLVED` or `USER_CONFIRMED`

### Step 2P (parallel with Step 2, full mode and >20K rows only; fast mode: merged into Step 3): Data Profiling Pre-Pass

Read `run_mode` before dispatch. Only `full` mode with >20K rows launches the separate pre-profile agent in parallel with Step 2. In `fast` mode (or ≤20K rows), Step 3 performs Phase 0-1 in-process; do not launch a duplicate agent. If Step 2P is skipped, call the legal event helper:

```bash
node "$SHARED_PATH/scripts/append-pipeline-event.mjs" "$RUN_DIR" \
  --event artifact_check_complete --agent main-agent --step inspect \
  --data '{"skipped_stage":"data_profile_prepass","reason":"<fast_mode|below_20k_rows>","integrity_check":"NOT_APPLICABLE"}'
```

The event helper mirrors `{stage, reason, event}` into `run_manifest.execution_policy.audit.skipped_stages`; do not hand-edit the manifest. Semantic analysis (discrepancy/R2 validation) still waits for ontology in both modes.

### Step 3 + 3.3: Data Processor

Read `skill://industrial-data-processor` and dispatch via `Agent({subagent_type: "data-processor", ...})`. **ontology_first** — read ontology before any statistical work. If `02_processed/pre_profile.json` exists (Step 2P artifact), resume from its conclusions and skip duplicate probing.

**VLM early-dispatch rule (A4)**: Only the orchestrator may assign one writer for visual results. Require both `plot_manifest.json` and `vlm_input_manifest.json`, the listed PNGs, ontology, scenario_classification and feature_summary to be finalized. For OMP wait for the data processor to return before dispatch. Never overwrite completed visual evidence. In `fast` mode dispatch only if a vision-capable model is reachable and there are MANDATORY plots, capped at 4; otherwise require `image_captions.json` L4 fallback and record the skip:

```bash
node "$SHARED_PATH/scripts/append-pipeline-event.mjs" "$RUN_DIR" \
  --event artifact_check_complete --agent main-agent --step data_processor \
  --data '{"skipped_stage":"vlm_analysis","reason":"<no_vision_model|no_critical_plots|fast_mode_skip>","integrity_check":"NOT_APPLICABLE"}'
```

The logger mirrors the skip into execution_policy for finalizer verification. In `full` mode, VLM is attempted when the vision model is reachable; unavailable VLM requires the same caption fallback and a recorded skip. The large-data regime detector is vectorized (numpy path above 20K rows).

Require the data processor to run this handoff once. The dispatcher waits for a successful CP-4 result. Do not launch a diagnostician in the same batch.
```bash
SKILL_PATH_DATA_PROCESSOR="$PROJECT_ROOT/.claude/skills/industrial-data-processor"
node "$SKILL_PATH_DATA_PROCESSOR/scripts/data-processor-finalize.mjs" "$RUN_DIR" --handoff
```

OMP dispatcher only, after actual completion. Never repeat an already logged event.
```bash
node "$SHARED_PATH/scripts/append-pipeline-event.mjs" "$RUN_DIR" \
  --event agent_complete --agent data-processor --step data_processor \
  --files 02_processed/data_analysis_conclusion.json,03_figures/plot_manifest.json
```

**CP-4**: `data_analysis_conclusion.json` exists + `plot_manifest.json` has plots > 0

### Step 4: Diagnostician

In OMP require successful data-processor agent_complete before appending diagnostician agent_start. Wait for the start command to succeed, then call task with only the diagnostician. A premature task returns BLOCKED without analysis or events.

Read `skill://industrial-diagnostician` and dispatch via `Agent({subagent_type: "diagnostician", ...})`. Fuses data + ontology + physics + VLM + time-lag → diagnosis/evidence/confidence/reasoning_chain.

For repair loops, pass `REPAIR_INSTRUCTIONS=<instructions>`; for rounds 2/3 also pass `REPAIR_SCOPE=<files>` (from the repair_scope mapping in judge_feedback.json, see Step 5a). Expand the scope to dependent claims. Carry over only evidence unaffected by the correction, preserving the original source and round.

**CP-5**: All 4 diagnosis outputs schema-valid + quality-check passes

### Step 5a: Judge

For the current round, each of the ten named criteria contributes an integer 0–10. The raw sum is overall_score. Judge must check its own submission using industrial-judge/scripts/check-feedback.mjs before return. Only an independent reviewer can fix incorrect arithmetic. Freeze all four diagnostic artifacts while reviews are in progress.

Read `skill://industrial-judge` and dispatch via `Agent({subagent_type: "judge", ...})`. 10-item quality gate → `judge_feedback.json`. The feedback must contain a **structured repair scope** `repair_scope: [{dimension, files, instructions}]` (Step 4 repair rounds recompute in a targeted way based on it, avoiding full recomputation of the 4 diagnosis JSONs). In rounds 2/3 the Judge re-reviews only in-scope dimensions plus previous-round blocking re-checks; already-pass dimensions reference previous-round conclusions.

### Step 5b: Physical Auditor (Pre-Report) — **full mode only**

Read `skill://industrial-physical-auditor` with `PRE_REPORT_AUDIT=true`. Dispatch via `Agent({subagent_type: "report-reviewer", ...})`. Runs **parallel** with Judge. Outputs `optimizer_preflight.md`.

**Run-mode rule**: `fast` mode skips 5b — CP-8 final audit (Step 7) remains mandatory. Record the skip via the legal event helper; the helper mirrors it into the manifest for finalizer verification:

```bash
node "$SHARED_PATH/scripts/append-pipeline-event.mjs" "$RUN_DIR" \
  --event artifact_check_complete --agent main-agent --step judge \
  --data '{"skipped_stage":"pre_report_audit","reason":"fast_mode","integrity_check":"NOT_APPLICABLE"}'
```

This is a skip of a redundant pre-report pass only; it never skips the final physical audit or CP-8 ENDORSED gate. Do not write `run_completed` before finalizer passes.

### Repair Loop (Best-of-3)

```
After Step 4, keep the current outputs and both reviews together per round.
For each review cycle:
  Dispatch Judge and, in full mode, the physical pre-audit in parallel.
  Wait for BOTH results in full mode. Record both completions, including --data '{"audit_mode":"pre_report"}' on preflight start and completion.
  Run node "$SKILL_PATH/scripts/deep-steps.mjs" review "$RUN_DIR". Resolve missing or stale review events before repair.
  Proceed only if ready=true, score >= 90, verdict = pass, no blockers and preflight passed where required.
  Stop on the configured repair cap or oscillation. Keep failed results as drafts.
  Archive copies of both decisions and all four diagnostic files under a round-specific path. Do not move or overwrite the current files before repair_spawn.
  Combine both sets of repair instructions. Require diagnosis.repair_history with the changes and their evidence.
  Log --event repair_spawn --agent main-agent --step diagnostician once and dispatch one focused repair.
  Never use repair_spawn for scoring, physical audits or HTML work. Update the source and all affected claims.
  Recheck CP-5 and repeat both reviews on the revised evidence.
Write 05_review/judge_repair_summary.json. Never mix an earlier diagnosis with a later verdict.
If no round passes, mark BEST_EFFORT, cap confidence at 70 or the lower applicable ceiling,
and keep status FAILED. Never write run_completed on that path.
```

**Anti-Oscillation**: >70% issue-type overlap vs previous round → oscillation. 3rd oscillation → `COMPETING_SET`, confidence ≤50.

### Step 5c: Improvement advisory (deterministic, non-blocking)

Between CP-6 and Step 6, run the improvement-advisory adapter on the SAME run
dir (no extra LLM, seconds). Use the supplied objective and direction from
`00_input/objective.json` for the three-gate check. Without a confirmed
objective the diagnosis adapter returns a verification checklist and no
actions. A mention in `04_diagnostics/*` never sets a target. Outputs:

```
advisory/advisory_actions.json   graded A/B/C actions + prescriptions
advisory/chapter.md              report chapter the Reporter appends VERBATIM
advisory/step_status.json        {status: used|skipped|failed, exit_code, summary}
advisory/improvement_advisory.html/.md + charts.json + objective_resolved.json (+ optimizer_seed.json)
```

```bash
uv run --project "$SHARED_PATH/scripts" python \
  .claude/skills/industrial-improvement-advisor/scripts/integrated_advisory.py \
  --run-dir "$RUN_DIR" --origin diagnosis
```

**CP-5C**: `advisory/step_status.json` exists (any status). The step is
**conditional and non-blocking by contract**: adapter failure never changes the
run status, never blocks the Reporter, and is disclosed verbatim by the
Reporter as a one-line honest note. Switch: `00_input/advisory_opt_out` (file)
skips it (`status=skipped`). When a run manifest exists the adapter appends
`advisory_step_completed|skipped|failed` to `.pipeline_events.jsonl`.

### Step 5d: Prior-case recall (deterministic, non-blocking)

Right after Step 5c, on the SAME run dir (zero LLM, seconds), run the
case-recall CLI of `industrial-case-recall`. Every completed analysis of the
line is stored as a compressed case card; this step compares this run's
findings with that library and builds the recurrence timeline of each problem
found here (once may be chance, repeated is a problem):

```
case_recall/prior_cases.json   contract case-recall/1.0: similar cases + per-problem timeline
case_recall/prior_cases.md     reference for the agent (how to cite, discipline)
case_recall/chapter.md         report chapter the Reporter appends VERBATIM
case_recall/chapter.html       self-styled HTML fragment for the HTML report
case_recall/step_status.json   {status: completed|skipped|empty|failed, stats}
```

```bash
node .claude/skills/industrial-case-recall/scripts/case_recall.mjs recall --run-dir "$RUN_DIR"
```

**CP-5D**: `case_recall/step_status.json` exists (any status). Non-blocking by
contract: a failed recall never changes the run status and is disclosed by the
Reporter as one honest line. Switch: `00_input/case_recall_opt_out` (file)
skips it (`status=skipped`). When a run manifest exists the step appends
`case_recall_completed|skipped|failed` to `.pipeline_events.jsonl`. Recording
THIS run's own card into the library happens at completion (backend hook) —
the agent never writes the library by hand. Re-run Step 5d (and 5c) whenever
the audit repair loop re-runs D→J→R: the chapter must describe the FINAL
diagnosis, never a superseded round.

### Step 6: Reporter

Read `skill://industrial-reporter` and dispatch via `Agent({subagent_type: "reporter", ...})`. **Judge-gated**: proceed only on pass with overall_score ≥90, no blockers and, in full mode, PREFLIGHT_PASS. Exhausting repairs leaves a failed draft.

**Section contract (inline into the dispatch prompt — lint L5 enforces it)**: report.md MUST contain 11 keyword sections — 执行摘要 / 核心证据(对齐图) / 诊断结论 / 证据全景 / 竞争假设(排除逻辑) / 详细推导(推理过程) / 推理链 / 统计(数据统计) / 行动方案(局限) / **改善建议与验证计划** (= the verbatim content of `advisory/chapter.md`; when the step was skipped/failed, a one-line honest disclosure instead) / **历史案例对照（案例回溯）** (= the verbatim content of `case_recall/chapter.md` + the Reporter's own comparison paragraph; when the step was skipped/failed, a one-line honest disclosure instead). Fast mode additionally caps: ≤250 lines, ≤8 embedded figures (limit the plot manifest upstream, retain every listed figure).

**CP-7**: `report.md` + `run_summary.json` exist

**CP-7L (pre-audit lint, mandatory before Step 7)**: run the deterministic lint and hand any FAIL back to the reporter as a targeted repair list — never dispatch the final audit over a lint-FAIL report:

```bash
node "$SHARED_PATH/../../.claude/skills/industrial-analysis-auto/scripts/pre_audit_lint.mjs" "$RUN_DIR"
```

Covers the seven mechanically-checkable defect classes observed in practice
(steps→time unit claims vs time_lag unit semantics, plot ink, run_summary
verbatim, report numbers vs diagnosis, sections, figure refs). Report-only —
it never edits artifacts; the final audit keeps full semantic authority.

### Step 7: Physical Auditor (Final)

Read `skill://industrial-physical-auditor` (final mode) and dispatch via `Agent({subagent_type: "report-reviewer", ...})`. Audits `report.md` → `optimizer.md`.

**CP-8**: Before the physical auditor completes and before rendering, run `node .claude/shared/scripts/check-optimizer.mjs "$RUN_DIR"`. Require the current root `optimizer.md` to have a standalone ENDORSED decision and all four audit checks. Missing evidence returns to the independent reviewer.

For corrections limited to the report or generated chapters, first close the
actual review with its findings. If the diagnostic evidence is unchanged and
CP-6 still passes, the dispatcher can reopen delivery at most twice with
`node .claude/shared/scripts/append-pipeline-event.mjs "$RUN_DIR" --event report_repair --agent main-agent --step reporter --data '{"reason":"<specific audit finding>"}'`.
Regenerate affected chapters via `deep-steps.mjs chapters`. Dispatch reporter
to rewrite the report and rerun its checks. Then dispatch report-reviewer to
verify that revision and issue a fresh optimizer.md. Record actual agent_start
and agent_complete for each in order. Keep the report unchanged during and
after the audit. Rebuild and independently review the page, recording both
tasks. Preserve prior revisions. If evidence changes, use the full diagnostic
repair loop instead. Never count report-only corrections as re-diagnoses.
When the finalizer has already rejected delivery, only a documented failed
attempt with no active stage and no prior successful delivery may use the
remaining report repair budget. Each revised artifact must reflect its
current review, including the current page checked by the HTML reviewer.

### Step 8: HTML Visualizer (AUTO)

Read `skill://industrial-html-visualizer` and dispatch via `Agent({subagent_type: "html-visualizer", ...})`. **Non-interactive** — after CP-8 ENDORSED, immediately launch without asking. Only skip if `00_input/html_opt_out` exists.

### Step 8.5: HTML Reviewer

Read `skill://industrial-html-reviewer` and dispatch via `Agent({subagent_type: "html-reviewer", ...})`. Review → pass, warn or fail. Only pass clears CP-9.

**CP-9**: `diagnostic-report.html` ≥5120B + `html_review.json` verdict=pass

### Step 9: Finalize

```bash
SKILL_PATH="<this-skill-directory>"
node "$SKILL_PATH/scripts/pipeline-finalize.mjs" "$RUN_DIR" "$SKILL_PATH"
```

Present: executive summary + key findings + diagnosis type + confidence + recommendations + optimizer highlights + workspace/HTML paths.

**Experience proposal (non-blocking, only when `idd_memory` is available)** — deep-diagnosis conclusions are LLM-authored, so they never enter automatic observation writeback; they reach line memory only through the human gate. Before finishing, call `memory_propose` for 1–3 high-confidence conclusions of this run (each with `evidence_refs` as run-relative paths, e.g. `04_diagnostics/diagnosis.json`). Pending proposals are NOT retrievable until a human approves them; a failed propose must never block the run.

### Step 9.5: Experience Distill (non-blocking, deterministic, zero-LLM)

After finalize, distill this run's reusable experience and write it to the RAG
knowledge base so future runs of similar scenes can retrieve it (read-side
credibility `accumulated_diag_*` is already wired in the engine):

```bash
# 1) deterministic distill (extraction only — never authors content)
node "$SHARED_PATH/scripts/experience_distill.mjs" "$RUN_DIR" --repo-root "$PROJECT_ROOT"
# → 06_experience/experience_candidates.jsonl

# 2) upload when the RAG engine is up AND judge ≥ 90 (server enforces the gate)
if [ "$RAG_AVAILABLE" = "true" ] && curl -m 3 -s http://localhost:8764/health >/dev/null 2>&1; then
  curl -s -X POST http://localhost:8764/accumulate \
    -H "Content-Type: application/json" -H "X-API-Key: ${RAG_API_KEY:-}" \
    -d "{\"run_dir\": \"$RUN_DIR\"}" || true
fi
```

Event proof: `append-pipeline-event --event step_complete --agent main-agent --step experience_distill --files 06_experience/experience_candidates.jsonl`.
Any failure (RAG down, candidates missing, upload error) → append `experience_skipped`
with the reason and continue — this step MUST NEVER block the pipeline. Contamination
red lines enforced in code: benchmark-scene `scene_fault_pattern` entries are rejected
server-side; payload text is capped at mode-level length; negative samples stay
`accumulated_diag_unverified`.

### Step 10: Enhanced Diagnosis (conditional step — deep enhancement E0-E8)

Read the `## Enhancement Directive` (ENHANCEMENT_POLICY / ENHANCEMENT_INTENT_HIT) from the runtime prompt:

| ENHANCEMENT_POLICY | Action |
|--------------------|--------|
| `on` (explicit user request or intent hit) | After baseline Step 9 completes, execute the enhancement chain in the **same run directory**: `node "$PROJECT_ROOT/.claude/skills/industrial-analysis-enhance-auto/scripts/enhance_orchestrator.mjs" --run-dir "$RUN_DIR"`. E0-E1-E6 are all deterministic scripts with zero LLM; reuse the ontology, **never rebuild the baseline**. If E0 reports BLOCKED (baseline artifacts incomplete) → write enhancement_status.json{status:blocked} and close out gracefully, **do not mark the run as failed**. On completion, append-pipeline-event `--event step_complete --step enhance`, and link `enhancement/enhanced_analysis.md` in the final handoff only. Never modify the audited baseline report or its hashes. |
| `off` | Skip. append-pipeline-event `--event enhance_skipped --data '{"reason":"policy_off"}'` |
| `auto` no intent hit | Skip. `--event enhance_skipped --data '{"reason":"no_intent"}'`; at the end of the summary, tell the user: "If you need deep enhanced diagnosis (conditional analysis / physics bridging / correlation graph), it can be launched for this run with one click" |

Enhancement artifacts land in `RUN_DIR/enhancement/` (enhanced_analysis.md / enhanced-analysis.html / enhancement_status.json),
fully isolated from baseline artifacts; the E1-E6 mtime skip mechanism makes repeated execution incremental and cheap.

---

## Step Turn Budgets (advisory governance, not hard truncation)

| Step | Suggested turn cap | Action when exceeded |
|------|--------------------|----------------------|
| Step 0-1 setup/inspect | 4 | Check script invocation style (mostly path/syntax retries) |
| Step 2 ontology (reuse hit) | 2 | Main agent performs local validation directly |
| Step 2 ontology (full) | 6 | Triggers the 8-minute stop-loss cap |
| Step 3 data processing | 10 | Check whether pre_profile was consumed |
| Step 4 diagnosis | 12 | Check input artifact integrity |
| Step 5a/5b review | 6 | Reference previous-round conclusions |
| Step 6-7 report+audit | 8 | Streamline sections |
| Step 8-9 HTML+finalize | 6 | Degrade to static mode |
| Step 10 enhancement | 3 | Script chain is zero-LLM; exceeding the cap = anomaly |

If the same Step exceeds its budget 2x consecutively → record a `step_overbudget` pipeline event and surface it in run_summary.

Use these budgets to detect redundant calls. Batch independent reads and keep specialist handoffs short. Reaching a budget never authorizes omitting validation or submitting incomplete evidence.

## Checkpoint Gates (Quick Reference)

| CP | Position | Verify | Fail → |
|:--|---------|--------|--------|
| CP-1 | 1→2 | `input_manifest.json` + `user_context.json` + schema-valid `run_config.json` (`run_mode` = fast/full) | Back to Step 0 |
| CP-2 | 2→2.5 | `ontology.json` ≥1KB + schema-valid | Re-run ontology-builder |
| CP-3 | 2.5→3 | `clarification_status: AUTO_RESOLVED\|USER_CONFIRMED` | Resolve |
| CP-4 | 3→4 | `data_analysis_conclusion.json` + plot count within mode budget + plot path/ink validation | Re-run data-processor |
| CP-5 | 4→5 | 4 diagnosis outputs schema-valid + quality-check | Repair diagnosis |
| CP-6 | 5→6 | Judge pass + no blocking issues; full mode additionally requires pre-audit no FATAL; fast mode requires a recorded 5b skip and CP-8 final audit | Keep report draft as FAILED; repair/mark best-effort, never mark completed |
| CP-7 | 6→7 | `report.md` + `run_summary.json` + section/lint checks | Re-run reporter |
| CP-8 | 7→8 | `optimizer.md` contains `ENDORSED` | Final audit repair; no success status until endorsed |
| CP-9 | 8.5 | `diagnostic-report.html` ≥5120B + review pass, unless explicit HTML opt-out is recorded | Re-run html-visualizer |

---

## Execution Discipline

- **fast mode (explicit only, full is the default)**: `run_mode=fast` — steps 0→1→2→3(+3.5 capped VLM)→4→5a→6→7→8→8.5→9→9.5→10 continuous, Step 2P and 5b not dispatched (see Run Modes).
- **Strictly sequential** — never skip, reorder, or silently drop a step. A step that does not apply must record `not_applicable_reason` (e.g. `fast_mode`, `no_vision_model`, `serial_harness`).
- **Ontology first**: Step 2 completes before Step 3. Pre-ontology work is limited to data conversion/preprocessing.
- In full mode, **Step 5a + 5b** run in parallel. The only other overlap allowed is the conversion and profiling work of Step 2P alongside Step 2 for >20K rows. Step 3 waits for both.
- **HTML auto-build**: CP-8 ENDORSED → immediately launch Steps 8→8.5→9 with no user prompt.

### Token & Wait Discipline (plan v5 F2/F3 — execution efficiency discipline)

- **Hub wait governance (F2)**: prefer task completion notifications. An intermediate file is not proof that its writer finished. Advance only after the task ends and the checkpoint passes.
- **subagent stall rule (F2d)**: a `wait` result that reports the sub-agent as `no output since launch` (or the same status for ≥10 minutes) means the sub-agent is stalled, not busy. Do **not** keep polling: **stop that sub-agent task** (it is a failed dispatch, not a result), then **re-dispatch once** with a tighter scope; if it stalls again, record the skip and degrade:
  - Step 8 html-visualizer stalled → preserve the manifest, retry only incomplete work, and fail CP-9 if still blocked. Never create a user opt-out.
  - other sub-agents stalled → follow that step's CP fail rule (never silently skip a step).
  `wait` polls are not progress: the backend stall watchdog ignores them when measuring idleness.
- **dispatch latency budget (F2b)**: checkpoint passed → dispatch the next agent immediately in the same turn; never idle a full wait cycle after an artifact is ready. Measured orchestration idle totaled ~65 min in run 202609300452274 — budget <30 s per dispatch gap.
- **parallel dispatch (F2c)**: Step 5a (judge) + Step 5b (pre-audit) go out as **two Agent calls in one message**; the same applies to Step 2 + Step 2P only for eligible large inputs. Serial dispatch of known-parallel steps is a discipline violation.
- **SKILL.md single-read (F3.1)**: read the full SKILL.md text only once, on first access; read the corresponding reference file for subsequent protocol details; re-reading the full text is forbidden (the claude engine already injects the first 8K chars into the system prompt, so a second read is pure waste).
- **Directory probing discipline (F3.2)**: use `ls <dir>` single-level for directory probing; `ls -R` / recursive glob across the whole tree is forbidden (any probing command taking >2s counts as waste).
- **todo discipline (F3.3)**: at most 1 todo operation per phase (merge sub-item completions into that phase's done update); updating the todo separately for each completed sub-item is forbidden.

## Repair Governance

| Rule | Limit |
|------|-------|
| Judge best-of-3 | max 3 re-diagnosis rounds per Judge cycle |
| Reviewer repair | max 2 full D→J→R→R cycles |
| Global re-diagnosis cap | 5 total (tracked by `repair_spawn` in `.pipeline_events.jsonl`) |
| Best-effort delivery | An exhausted repair budget leaves a failed draft. Require both applicable approvals before reporting. |
| Anti-oscillation | 3rd same-issue oscillation → `COMPETING_SET`, confidence ≤50 |

## Path Stability

| Rule | Requirement |
|------|-------------|
| Absolute paths | `SKILL_PATH`, `RUN_DIR`, `DATA_PATH` must be absolute |
| Path quoting | All path variables quoted in bash: `"$SKILL_PATH/..."` |
| Python path | Use shared venv via `uv_env_setup.mjs`: `$SHARED_PATH/scripts/.venv/Scripts/python.exe` (Win) or `$SHARED_PATH/scripts/.venv/bin/python` (POSIX) |
| Artifact consistency | Sub-agents use the exact same `RUN_DIR` as the orchestrator |

## Agent Decoupling

Sub-agents communicate ONLY through workspace files, never through main-agent context:

```
Ontology Builder  → 01_ontology/ontology.json, clarification_needed.json, rag_deep_understanding.json
Data Processor    → 02_processed/*, data_analysis_conclusion.json, 03_figures/* (includes visual_analysis.json)
Diagnostician     → 04_diagnostics/diagnosis.json, evidence.json, confidence.json, reasoning_chain.json
Judge             → 05_review/judge_feedback.json
Pre-Audit         → 05_review/optimizer_preflight.md
Reporter          → report.md, run_summary.json
Report Reviewer   → optimizer.md
HTML Visualizer   → diagnostic-report.html
HTML Reviewer     → 05_review/html_review.json
```

## Data Truth Mandate

**Every number written into JSON/reports must be recomputable from the raw data.**

| Rule | Requirement |
|------|------|
| Numeric traceability | Every number must be annotated with data source (cleaned/raw), row range, and computation method |
| Derived value marking | Inferred/derived values must be explicitly marked `"derived": true` or `"inferred": true` |
| Cleaning audit trail | cleaning_integrity records all cleaning operations |
| Visualization traceability | Every data point in every plot must be traceable to specific dataset rows |
| Unavailable marking | Values that cannot be computed from data → write NOT_APPLICABLE + reason |

---

## Counterfactual Reasoning — Exclusion Constraints

| Constraint | Description |
|------|------|
| Four conditions | Temporal precedence + statistical significance + physical mechanism + no contradiction |
| Exclusion criterion | Any unmet condition → mark as an excluded candidate and provide quantitative justification |
| Physics boundary | Exclusions must be supported by first principles or governing equations |
| Confidence threshold | When exclusion confidence <80, mark `[WEAK_EXCLUSION]` |

---

## Assumptions & Limitations

| Category | Requirement |
|------|------|
| Data limitations | Sampling rate / noise / missing extremes / range limits |
| Model assumptions | Linear approximation / steady-state assumptions / distribution assumptions |
| Uncontrolled confounders | Explicitly list potential confounding variables that cannot be controlled |
| Conclusion confidence intervals | Annotate each conclusion with confidence ± error margin |

---

## Efficiency — Parallel Execution

- Follow the permitted parallel steps in SKILL.md. Within each step, batch independent evidence reads.
- Use deterministic scripts instead of LLM reasoning for predictable results
- Large-file sampling strategy: systematic sampling when >100K rows
- Agent stall >600s → check existing artifacts; if partially usable, keep moving forward

---

## Verification

```bash
SKILL_PATH="<path-to-.claude/skills/industrial-analysis-auto>"
SHARED_PATH="<path-to-.claude/shared>"

# Step 0 setup validation
node "$SKILL_PATH/scripts/setup.mjs" --name <scene_name> --mode fast|full --base-dir "$PROJECT_ROOT/workspace/diagnostic-runs"
node "$SHARED_PATH/scripts/uv_env_setup.mjs"

# Step 1 inspect
node "$SKILL_PATH/scripts/inspect.mjs" <data_path>

# Step 9 finalize
node "$SKILL_PATH/scripts/pipeline-finalize.mjs" "$RUN_DIR" "$SKILL_PATH"
```

## Failure Recovery

| Trigger | Detection | Recovery |
|---------|-----------|----------|
| RAG engine down | `localhost:8764` unresponsive | Continue — ontology-builder uses `parameter_to_physics.json` + web search |
| uv venv creation fails | `uv_env_setup.mjs` non-zero exit | Install uv → retry; still fail → system Python + pip |
| Input data oversized | inspect timeout >300s | `file_inspect.py --sample 50000` |
| Agent timeout/stall | >600s no output | Check partial outputs → continue if usable; retry 1x → mark `[AGENT_TIMEOUT]` |
| API disconnect | System API error | Wait 30s → restart agent; 2x fail → `[API_ERROR]` + degrade to local scripts |
| Artifact missing | File not found after step | ontology missing → `parameter_to_physics.json` minimal ontology; diagnosis missing → `[DIAGNOSIS_FAILED]` |
| Schema validation fail | validate.mjs returns errors | Append error list to prompt → restart 1x; still fail → `[SCHEMA_FAIL]` |
| Plot generation fail | plot_manifest empty/missing | Repair data → redraw; still fail → `image_captions.json` L4 text fallback |
| HTML build fail | diagnostic-report.html missing or review fail | Re-run html-visualizer → 2x fail → deliver report.md only + `HTML_DELIVERY_FAILED` |

## Pipeline Event Logging

Every step logs to `RUN_DIR/.pipeline_events.jsonl`:

```bash
node "$SHARED_PATH/scripts/append-pipeline-event.mjs" "$RUN_DIR" \
  --event <event_type> --agent <agent_name> --step <step_name> \
  [--files <comma,separated,paths>] [--data '<json>']
```

Key events: `run_initialized`, `step_start`, `step_complete`, `agent_start`, `agent_complete`, `repair_spawn`, `repair_cap_reached`, `artifact_finalize_complete`, `artifact_check_complete`.

## Red-Light Blacklist

Any agent that violates these → Judge must flag:

| # | Forbidden | Alternative |
|---|-----------|-------------|
| 1 | Main agent writes HTML directly | Launch html-visualizer sub-agent (Step 8) |
| 2 | Main agent reads sub-agent protocol then executes itself | Use `Agent({subagent_type: "...", prompt: `...`})` |
| 3 | Skip data analysis, go straight to diagnosis | Step 3 → Step 4 strict `ontology_first` |
| 4 | Launch Reporter before Judge gate passes | Check verdict+score; only legal action is repair |
| 5 | Force-pick one from COMPETING_SET | Output competing hypotheses table, confidence ≤65 |
| 6 | Use global correlation as causal evidence | Per-product stratification + detrend + Simpson + leave-one-out |
| 7 | HTML with CDN-only, no init detection | Multi-source loading + runtime detection + degraded static content |
| 8 | 3D model as generic factory | Recover real process stages from ontology+report+diagnosis |
| 9 | Conclusion without evidence rank | Every conclusion tagged `[Evidence Rank L1-L7]` |
| 10 | Vague language to avoid judgment | Give specific numbers + confidence, or explicitly state insufficient evidence |
