# Repair Loop and Gate Discipline

> The Repair Governance table and the CP quick-reference table (with the exact gate invocations) stay in
> `SKILL.md`. Repair-scope mechanics (`REPAIR_INSTRUCTIONS` / `REPAIR_SCOPE`, targeted recomputation, Judge
> re-review of in-scope dimensions only) are specified in `references/orchestration-steps.md` §Step 4 / §Step 5a.

### Repair Loop (Best-of-3)

```
for iter in 1..3:
  invoke industrial-diagnostician (iter 1 fresh; iter 2-3 with REPAIR_INSTRUCTIONS)
  invoke industrial-judge and, in full mode, the independent preflight in parallel
  wait for all reviewers and record each completion, preserving pre_report on both preflight events
  verify the current round with deep-steps.mjs review RUN_DIR
  if ready (sum >= 90, pass, no blockers, full mode preflight passed): break
  if an approval is missing: resolve it before proceeding
  if iter == 3 or diag_iters >= 5: stop and retain failed draft
  archive copies of the complete diagnosis and both approvals without moving their originals
  combine repair scopes, log repair_spawn immediately before a real re-diagnosis
  require diagnosis.repair_history in the next round
write 05_review/judge_repair_summary.json
never restore another round's artifacts under current approvals
if not ready: mark [BEST_EFFORT] + confidence ≤70
write the report draft for diagnosis transparency, but finalizer keeps run status FAILED until Judge verdict=pass and all critical gates pass; never write run_completed for a best-effort draft
```

**Anti-Oscillation**: >70% issue-type overlap vs previous round → oscillation. 3rd oscillation → `COMPETING_SET`, confidence ≤50.
