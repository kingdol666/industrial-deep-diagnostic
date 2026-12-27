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

- [ ] `profile` the window (columns, cadence, missing ratio).
- [ ] `baseline` (self or prior; state which).
- [ ] `watch` → alerts; keep `sentinel/alert.json` as the source of truth.
- [ ] For each alert: rule, severity, affected parameters, interpretation.
      Quote script numbers.

## Phase 3 — report (fixed sections, in order)

1. `既往经验检索`
2. `快筛结论（先行）`
3. `告警明细`
4. `假设与保守项` — every conservative assumption made instead of asking.

## Phase 4 — memory

- [ ] `memory_propose` 1–2 items (subject ≤ 120 chars, detail with numbers,
      evidence = artifact paths). These are candidates for human review only.

## Forbidden

- `AskUserQuestion` (any form of waiting).
- Numbers not present in a script output file.
- Routing/incident manipulation — the backend owns it.
