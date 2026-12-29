# Run Modes, Step Budgets & Efficiency (moved verbatim from SKILL.md)

> The two-mode table and `run_config.run_mode` authority stay in `SKILL.md` §Run Modes. The Step Turn Budgets
> table is in `references/orchestration-steps.md` (with the HARD_BUDGET enforcement rule in `SKILL.md` §Dispatch).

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

Use pipeline-timing.mjs on matched runs. Timings and correctness require separate evidence.

---

## Efficiency — Parallel Execution

- Follow the permitted parallel steps in SKILL.md. Within each step, batch independent evidence reads.
- Use deterministic scripts instead of LLM reasoning for predictable results
- Large-file sampling strategy: systematic sampling when >100K rows
- Agent stall >600s → check existing artifacts; resume only after the checkpoint passes