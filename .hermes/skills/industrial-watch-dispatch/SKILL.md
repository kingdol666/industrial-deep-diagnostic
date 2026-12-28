---
name: industrial-watch-dispatch
description: "Thin contract for UNATTENDED watch runs and dispatched re-diagnosis (watchdog). It adds no engine and no statistics of its own: it fixes the two protocol shapes every scheduled round follows. Protocol W (watch quick-screen): memory-first retrieval, profile → baseline → watch with sentinel scripts, fixed report structure, 1–2 memory_propose submissions — and a hard NO-ASK rule (never call AskUserQuestion in an unattended round; state conservative assumptions instead). Protocol D (dispatched re-diagnosis): read 00_input/context/incident_context.json first, answer the incident explicitly (reproduced? consistent with prior experience? prescription or needs-more-data), and never re-run unrelated full-scope analysis. Use it whenever a run was launched by the scheduler (task question starts with the operator's watch brief / mentions 无人值守 or 派单复诊) or when analysing an incident id (INC-…/DSP-…). Do NOT use for interactive console sessions where the user is present (plain sentinel/deep-diagnosis flows), and do NOT use it to change routing — routing decisions are made by deterministic backend rules, never by the agent. Trigger: 值守快筛, 定时诊断, 派单复诊, incident 复诊, unattended watch, watch run, scheduled screening."
---

# Industrial Watch & Dispatch (thin contract)

This skill adds **no script and no statistics**. It fixes the *shape* of two run
types that the watchdog backend schedules, and the discipline that makes them
safe to run without a human in the loop.

```
watch run (protocol W)                 dispatched re-diagnosis (protocol D)
─────────────────────                  ──────────────────────────────────
memory_search (line priors)            read incident_context.json
profile → baseline → watch             confirm / refute the incident
prior-case recall (case_recall/)       answer 3 required questions
fixed report sections                  prescription or needs_more_data
memory_propose (1–2 items)
NO AskUserQuestion                     NO unrelated full-scope analysis
```

Everything substantive is executed by existing owners:

| Concern | Executor | Owner |
|---|---|---|
| quick-screen detection | `sentinelcore` scripts | `industrial-sentinel` |
| prior cases of this line's problems | `case_recall.mjs` (run by `watch`) | `industrial-case-recall` |
| deep root cause | 9-stage pipeline | `industrial-analysis-auto` |
| prescription | three-gate advisory | `industrial-improvement-advisor` |
| memory write | `idd_memory.memory_propose` | memory proposal loop (HITL) |
| routing / dispatch / incidents | **backend, deterministic** | watchdog services |

## Protocol W — unattended watch quick-screen

1. **Memory first.** Call `idd_memory` `memory_search` with the line's key terms
   before touching data. Record every hit (title + one-line point + whether this
   window confirms it) in the `既往经验检索` section. If nothing matches, say
   `none` explicitly.
2. **Data.** The window is pre-staged for this run (the task question names it /
   it sits under `00_input/`). Only if data is missing, use `idd_linedata`:
   `list_sources` → `fetch_window` (lands the CSV in this run's
   `00_input/data/` and returns its `data_path`) → `stage_to_run` (makes it
   `00_input/watch_window.csv`); at most 8 fetches. A failed call returns
   `{ ok:false, code, retryable, hint }` — follow the hint once; a
   non-retryable code ends the data attempt (report `needs_more_data`).
3. **Analyse.** Follow the sentinel quick-screen scripts
   (`profile` → `baseline` → `watch`). Numbers must come from script output —
   never from memory, never invented. `watch` also runs the prior-case recall
   (`industrial-case-recall`) and appends its chapter to
   `sentinel/watch_report.md`; the full reference is `case_recall/prior_cases.md`.
4. **Report.** Fixed sections, in order:
   1. `既往经验检索` (or `none`)
   2. `快筛结论（先行）` — the headline conclusion with quantified evidence
   3. `历史案例对照（案例回溯）` — `case_recall/chapter.md` verbatim plus a
      short comparison in your own words; name a `反复出现` / `再现` problem as
      a continuing line issue
   4. `告警明细` — rule, severity, affected parameters, interpretation
   5. `假设与保守项` — every assumption made instead of asking a human
5. **Propose.** Submit 1–2 `memory_propose` items (subject + detail with numbers).
   They enter the human review queue; nothing is reused until a human approves.

## Protocol D — dispatched re-diagnosis

1. **Read the incident context first.** The task question embeds the
   authoritative `incident-context/1.0` JSON (when present): persist it
   **verbatim** to `00_input/context/incident_context.json` before analysing —
   never rewrite fields or numbers. If only the file exists (no inline block),
   read it as-is.
2. **Answer explicitly**, in the report, all three:
   1. Is the incident reproduced in this window? (with numbers)
   2. Does this agree with or contradict prior confirmed experience?
   3. Prescription (actionable) **or** `needs_more_data` (say exactly what data).
3. **Stay scoped.** Do not re-run analyses unrelated to the incident; the
   dispatch exists to explain THIS signature. Honest `needs_more_data` beats a
   fabricated cause.
4. If you produce a prescription, keep it advisory: the system never dispatches
   parameters automatically.

## Hard rules (both protocols)

- **D1 — No Ask.** Never call `AskUserQuestion` or any block that waits for a
  human. If blocked, take the conservative assumption and declare it under
  `假设与保守项`.
- **D2 — Numbers from scripts only.** Every cited number must trace to a script
  output file in the run workspace.
- **D3 — You do not route.** Do not create incidents decisions or change
  schedules; the backend's deterministic rules own routing. Report facts only.
- **D4 — Memory is proposal-only.** `memory_propose` is the sole write path;
  approval is human-only.

## Output contract

The machine-readable conclusion (when written) must validate against
`schemas/watch_conclusion.schema.json`:

```json
{
  "contract_version": "watch-conclusion/1.0",
  "protocol": "W",
  "run_id": "…",
  "conclusion": "一句话结论（含量化证据）",
  "confidence": 0.0,
  "alerts_summary": { "high": 0, "warn": 0 },
  "prior_experience": [{ "title": "…", "verdict": "confirmed|contradicted|na" }],
  "assumptions": ["…"],
  "needs_more_data": null
}
```

Protocol D uses `"protocol": "D"` plus:
`"incident": { "incident_id": "INC-…", "reproduced": true|false }` and
`"prescription": null | { "action": "…", "verification": "…", "rollback": "…" }`.
