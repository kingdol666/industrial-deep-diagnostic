# Protocol W — unattended watch quick-screen (checklist)

Run context: the scheduler launched this round. There is **no human in the
loop**; asking is impossible, so the report must be complete and assumptions
explicit.

## Phase 0 — priors (before touching data)

- [ ] `idd_memory.memory_search` with the line's key terms (KPI names, last
      known signature, window date).
- [ ] Record every hit: title, one-line point, verdict (`confirmed` /
      `contradicted` / `na`).
- [ ] No hits → write `none` explicitly. Never invent priors.

## Phase 1 — data

- [ ] The window is already staged by the runner (see the task question /
      `00_input/`). Confirm row count and timestamps.
- [ ] Only if missing: `idd_linedata` `list_sources` → `fetch_window`
      (pass only the source's `agent_params` in `params` — never its fixed
      or window parameters; lands the CSV in this run's `00_input/data/`,
      returns `data_path`) → `stage_to_run` (makes it
      `00_input/watch_window.csv`); ≤ 8 fetches.
- [ ] A failed fetch is `{ ok:false, code, retryable, hint }`: follow the
      hint once; a non-retryable code ends the data attempt.
- [ ] If the window is a duplicate/empty (`data.duplicate` or rows < min),
      say so and stop — do not fabricate an analysis.

## Phase 2 — detection (sentinel scripts)

- [ ] Keep the backend's `IDD_LINE_ID`, `IDD_ONTOLOGY_SCENE` and
      `IDD_ONTOLOGY_SOURCE` unchanged. On a store miss use the declarations
      in this run, never another line's asset. For baseline windows pass
      `--run-dir "$RUN_DIR" --ontology "$RUN_DIR/01_ontology/ontology.json"`.
- [ ] `profile` the window (columns, cadence, missing ratio).
- [ ] `baseline` (self or prior; state which).
- [ ] `watch` → alerts; keep `sentinel/alert.json` as the source of truth.
- [ ] For each alert: rule, severity, affected parameters, interpretation.
      Quote script numbers.
- [ ] Prior-case recall: `watch` already ran `industrial-case-recall` and
      appended its chapter to `sentinel/watch_report.md`. Confirm
      `case_recall/step_status.json` exists; if it does not, run
      `node .claude/skills/industrial-case-recall/scripts/case_recall.mjs recall --run-dir "$RUN_DIR"`.
      Read `case_recall/prior_cases.md`. A problem judged `反复出现` /
      `再现` goes into the headline as a continuing line issue.

## Phase 3 — report (fixed sections, in order)

1. `既往经验检索`
2. `快筛结论（先行）`
3. `历史案例对照（案例回溯）` — `case_recall/chapter.md` verbatim, then
   2–4 sentences of your own comparison (which earlier windows raised the
   same parameters, whether this window is worse / better). Write the
   disclosure line instead when the step did not complete.
4. `告警明细`
5. `假设与保守项` — every conservative assumption made instead of asking.

## Phase 4 — memory

- [ ] `memory_propose` 1–2 items (subject ≤ 120 chars, detail with numbers,
      evidence = artifact paths). These are candidates for human review only.

## Forbidden

- `AskUserQuestion` (any form of waiting).
- Numbers not present in a script output file.
- Routing/incident manipulation — the backend owns it.
