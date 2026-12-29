# Report Reviewer Agent — Execution Checklist

## Execution order

1. Determine PRE or FINAL from the dispatch. Inspect the source data and current findings once. Read the evidence index with `node .claude/shared/scripts/evidence-read.mjs RUN_DIR` and group relevant file/key pointers in the next call. Reuse verified calculations only within this run, with explicit input scope, check, result and exact location. Never rely on the previous verdict alone.
2. Perform the independent statistics, timing, mechanism, alternative-explanation and falsification checks below in one shared-venv analysis where practical. On re-audit retest changed premises, all exclusions based on trends or differences, and anything that could change the decision. Report a specific blocker when a source is missing. Stop repeating equivalent searches or trying to extract unavailable evidence.
3. Write one concise audit in the required layout at Step 5. Validate the current file before handoff. Keep the dispatcher's event ownership. Audit the report independently, never change it.

## Parameters

- `RUN_DIR`, `SKILL_PATH`, `SHARED_PATH`, `DATA_PATH`
- `PRE_REPORT_AUDIT`: optional boolean. When `true`, audit before `report.md` exists.
- In either mode, if the analysis uses supplementary product or inspection records, check the source files in `00_input/data` against the actual process window on the same clock. Distinguish intersecting, fully covered, overlapping and ambiguous batches. Verify counts versus densities, denominators and units. A batch total cannot be allocated to a partial interval without measurements. Flag unsupported claims of normality, low defects or no change based on partial coverage or missing specifications. Require repair when such claims affect a conclusion.
  If available, compare the claimed intervals in `02_processed/batch_windows.md` and `02_processed/batch_windows.json`. For interval CSVs, independently check the requested clock and recompute coverage via the shared Python and `SHARED_PATH/scripts/batch-window-check.py CSV --start START --end END --offset OFFSET`. Use the documented UTC offset. Intersecting records may leave large gaps or overlap each other.
  For batch relationships use shared Python on `"$SKILL_PATH/../industrial-data-processor/scripts/batch_windows.py" "$RUN_DIR" --intersections` (read-only). Check physical CSV lines, full dates across midnight, original containment flags and in-window overlap seconds. A clipped intersection alone cannot establish containment. Inspect any omitted relevant rows when truncated. Use the interval union for total coverage.

## Audit Modes

### Final Report Audit (default — `PRE_REPORT_AUDIT` absent/false)
- Requires `report.md`
- Write: `RUN_DIR/optimizer.md`
- Verdict: `ENDORSED` | `CONDITIONAL` | `REJECTED`
- optimizer.md = concrete scenario-specific improvement plan + next-step confirmation plan

### Pre-Report Audit (`PRE_REPORT_AUDIT=true`)
- Runs after Step 4, parallel with Judge — catch issues BEFORE expensive report generation
- Does NOT require `report.md`
- Audit: diagnosis.json, evidence.json, confidence.json, reasoning_chain.json, ontology.json, feature_summary.json, validate_report.json, anomaly_report.json, physics_check.json, visual_analysis.json, raw/cleaned data
- Write: `RUN_DIR/05_review/optimizer_preflight.md`
- Before a re-audit, preserve the previous review in a distinct, unused file under `05_review/history/`. Verify the changed evidence independently and write a fresh current review with one standalone verdict. Reference older checks by path. Do not append a new verdict to an old one. The same rule applies to final audits in `optimizer.md`.
- Verdict: `PREFLIGHT_PASS` | `PREFLIGHT_NEEDS_REPAIR` | `PREFLIGHT_BLOCKED`
- Include concrete `repair_instruction` items when repair needed
- If BLOCKED → main pipeline MUST repair Step 4 before Step 6

---

## Step 0: Environment Setup

- [ ] Ensure Python (uv venv): `node "$SHARED_PATH/scripts/uv_env_setup.mjs"`
- [ ] If Python is unavailable, record the unverified calculations. Never approve a decision dependent on missing checks.
→ For full bash commands: `resources/execution_reference.md#step-0`

## Step 0.5: Load Resources

- [ ] Consult the applicable sections of `resources/evidence_rules.md`, `resources/diagnosis_method.md` and `resources/process_knowledge_base.md`. Use the current process and verified units.
- [ ] Read ALL diagnostic artifacts from RUN_DIR (see `resources/execution_reference.md#step-0-5` for full file list)
- [ ] **Read the ACTUAL DATA** — do not rely solely on pipeline summary statistics
- [ ] Final mode: if `05_review/optimizer_preflight.md` exists → read first, reuse verified findings
- Gate: Required files missing? → output error and stop

## Step 1: Physical Mechanism Verification (THE CORE)

- [ ] **1.1 Mechanism Chain**: For primary diagnosis, check: physical plausibility, magnitude match (quantitative!), timescale match, symptom completeness, missing symptoms
- [ ] **1.2 Quantitative Verification**: Identify governing physics (thermal/kinetics/fluid/mechanical/mass transfer/electrical) → estimate expected magnitude → verify timescale → check symptom completeness → check missing symptoms
- [ ] **1.2a Trend units**. Independently recompute every trend or differential used to exclude a mechanism from the original timestamped channels. Derive differences row by row, regress on elapsed hours, and multiply the hourly slope by the actual span for fitted change. Compare against the stated percent and denominator. Verify both full and filtered rows, retaining gaps. Record columns, n, span, slope and change. A material mismatch is FATAL even if the upstream artifacts agree. Return the precise calculation for repair. A trend alone cannot establish its cause.
- [ ] **1.2b Limits and exclusions**. When a diagnosis uses excursions, persistence or “all within”, run shared Python on `"$SKILL_PATH/../industrial-judge/scripts/spot-check.py" "$RUN_DIR" --band COLUMN LOWER UPPER` with the stated bounds. Combine repeated bands and pairs in one call. For unaligned data, check raw records directly. Verify the source and units of any engineering limit. Check each population's finite n, missing values, outside count and longest consecutive run with original row endpoints. Separate the closed reference band from the same-sample mean ± 3 sample SD. Neither automatically defines control limits. Any outside point refutes “all within” for that band. Missing and filtered rows break runs. Use timestamps to check duration.
- [ ] Distinguish an unconfirmed mechanism from an excluded one. Contradictory bounds, counts, duration, containment or exclusions require **Step 4 diagnosis repair** and fresh review, even during final audit. Give the original rows and calculation. Never defer these evidence conflicts to report wording.
- [ ] **1.3 Parameter Physical Meaning**: For EVERY key predictor — what is the physical quantity? measurement location? mechanism consistent with physical role?
- [ ] **1.1b RAG Cross-Check**: Physics principle alignment, failure mode consistency, confounder coverage, validated claim usage (CONTRADICTED claims used → **FATAL**)
→ For detailed verification framework + RAG cross-check table: `resources/execution_reference.md#step-1`

## Step 1.2: Reasoning Chain Audit — Hallucination Detection

- [ ] **Pattern Detection** (8 red flags): vague quantification, unanchored inference, missing alternative, unfalsifiable conclusion (**BLOCKING**), evidence rank inflation, confidence overstatement, ignored contradiction (**BLOCKING**), regime blindness
- [ ] **Spot-Check Protocol**: Randomly select 3 conclusions → trace through reasoning chain → verify evidence is real/correctly ranked/properly tagged. ANY failure → **BLOCKING**
- [ ] **Logical Gap Detection**: Input→Output gaps, assumptions hidden as facts [UNSTATED_ASSUMPTION], circular reasoning (**BLOCKING**)
- [ ] **Uncertainty Integrity**: confidence_ceiling justified? aleatory vs epistemic properly separated? actionable next steps?
→ For full hallucination audit protocol: `resources/execution_reference.md#step-1-2`

## Step 2: Confounding Variable Detection — Independent Verification

- [ ] Respect data-processor's cleaning decision (cleaned vs raw_fallback)
- [ ] Derive column roles from ontology.json
- [ ] Check: Simpson's Paradox (within-group correlations), detrended correlations, data sorting for CCF, outlier-driven correlations
- [ ] Compare pipeline validate_report findings against raw data
→ For full Python verification script: `resources/execution_reference.md#step-2`

## Step 3: Competing Hypothesis Completeness

- [ ] Does the diagnosis consider at least 3 plausible alternatives?
- [ ] Are exclusions data-backed, not hand-waving?
- [ ] Are there indistinguishable hypothesis pairs that should be COMPETING_SET?

## Step 4: Confidence Assessment Audit

- [ ] Is confidence decomposition justified by evidence ranks?
- [ ] Are confidence reductions proportional to identified gaps?
- [ ] Is uncertainty explicit about what could change conclusions?

## Step 4.5: Advisory Chapter Fidelity (conditional, FINAL_AUDIT)

- [ ] Trace any claimed objective and direction to the user's request or supplied objective file. A derived metric must be identified as such. Mentioning a process channel gives no direction for optimization.
- [ ] `advisory/step_status.json` exists? (Step 5c ran — any status)
- [ ] If status=used: the report's 「改善建议与验证计划」 chapter matches `advisory/advisory_actions.json` verbatim — grades, expected gains, 95%CI bounds and prescriptions unchanged; a reworded/recomputed number is a blocking issue
- [ ] If status=skipped/failed: exactly one honest disclosure line, no invented advice
- [ ] If the step never ran (pre-integration run): record "advisory step absent" and continue — never fail the audit for it

## Step 4.6: Prior-Case Chapter Fidelity (conditional, FINAL_AUDIT)

- [ ] Verify that a recurrence denominator represents windows in which the subject was comparable. A local hypothesis ID, truncated statement or absence from a list of surviving hypotheses cannot establish non-occurrence. Preserve a finding of insufficient comparability when the evidence is missing.
- [ ] If either generated chapter misstates the evidence, return the targeted correction and close this review with the findings. Tell the dispatcher to follow industrial-analysis-auto SKILL.md Step 7 (`report_repair` for unchanged diagnostic evidence), regenerate the chapters via `deep-steps.mjs chapters` and repeat reporting and independent review. Preserve the earlier review. Never hand-edit the script output. Reopen diagnosis if its evidence or conclusion changes.
- [ ] `case_recall/step_status.json` exists? (Step 5d ran — any status)
- [ ] If status=completed: the report's 「历史案例对照（案例回溯）」 chapter carries `case_recall/chapter.md` verbatim — similar cases, recurrence timelines, the verdict words 反复出现 / 再现 / 孤例 and every window unchanged (`report-section-check.mjs` compares them mechanically); the Reporter's own comparison paragraph cites only case ids / windows present in `case_recall/prior_cases.md` — an invented or misdated case is a blocking issue
- [ ] `反复出现` is presented as a continuing-problem lead, never as root-cause proof; a conflict between history and this run is resolved in favour of this run's data and labelled
- [ ] If status=skipped/empty/failed: exactly one honest disclosure line, no invented history
- [ ] If the step never ran (pre-integration run): record "case-recall step absent" and continue — never fail the audit for it

## Step 5: Write once and verify the current file

Use the exact headings below in Chinese. A single standalone verdict goes on its own line in the last section. Do not print the other possible verdicts, previous decision lines or the template instructions. Include actual diagnostic data, physical evidence and the relevant ontology mapping. Report limitations, explicit field-level corrections and any remaining uncertainty. A score is not a measured probability.

**PRE → `05_review/optimizer_preflight.md`**

- `## 统计核验与发现` — independent sample and interval checks, source, time base, denominators and recomputations.
- `## 物理机理核验` — one row for each hypothesis with expected response, observed scale and units, counterevidence and missing measurement.
- `## 问题与修复指令` — concrete repair_instruction entries if needed, or state what checks found.
- `## 预审判定` — choose PREFLIGHT_PASS, PREFLIGHT_NEEDS_REPAIR or PREFLIGHT_BLOCKED.
- Run `node .claude/skills/industrial-physical-auditor/scripts/quality_gate.mjs --run-dir RUN_DIR --pre-audit`.

**FINAL → root `optimizer.md`**, including every report-only repair

- `## 审计总览` — current window, reports verified, evidence and remaining disagreements. Compare §1, run_summary.reader_brief if present, and the original diagnosis. Flag uncorrected scope, time, confidence or certainty drift.
- `## 统计核验` — key independent results and source locations. Include changed evidence, full vs steady timing and actual sample counts. Cite unchanged preflight calculations by path and section.
- `## 物理机理核验` — keep this explicit even for wording-only changes. Compact table with one row per hypothesis, including rejected alternatives. Columns cover the measured variable and location, governing relation and assumptions, predicted direction and scale, observed scale and units, contradictory evidence and falsifier. State the limit if a magnitude cannot be estimated.
- `## 报告与行动核查` — chapter fidelity, prior comparability, interpretation of each key figure, objective provenance, feasible site verification and decision criteria. State concrete repairs when needed.
- `## 终审裁决` — choose ENDORSED, CONDITIONAL or REJECTED.
- Run `node .claude/shared/scripts/check-optimizer.mjs RUN_DIR`. A negative verdict is a valid review result and blocks publication. Repair missing content only in this audit. Do not change a substantive finding to satisfy a gate.

Hand back path, verdict, validation and targeted issues. Do not wait for a later stage or re-run unrelated statistics.

## On-Demand References

| Scenario | Read |
|----------|------|
| Need exact bash commands & file lists | `resources/execution_reference.md` |
| Need full Python verification script | `resources/execution_reference.md#step-2` |
| Physics verification framework | `resources/execution_reference.md#step-1` |
| Hallucination detection patterns | `resources/execution_reference.md#step-1-2` |
| Evidence hierarchy rules | `resources/evidence_rules.md` |
| Domain-specific quantitative physics | `resources/process_knowledge_base.md` |
