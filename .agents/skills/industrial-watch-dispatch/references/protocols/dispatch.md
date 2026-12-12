# Protocol D — dispatched re-diagnosis (checklist)

Run context: a deterministic routing rule opened/updated an incident and the
executor dispatched THIS run. Your job is to explain THAT incident — not to
re-run a full-scope hunt.

## Phase 0 — incident context (before anything else)

- [ ] The task question embeds the authoritative `incident-context/1.0` JSON.
      **Persist it verbatim** to `00_input/context/incident_context.json` first
      (the backend cannot know the run dir before you create it), then read it:
      - `incident`: id, signature, status, first/last seen, windows detected
      - `decisions`: prior routing decisions + reasons (why this dispatch exists)
      - `related_runs`: earlier dispatched runs and their terminal states
- [ ] Read the watch window that produced the incident (`incident_context` +
      the same data path named in the task question).

## Phase 1 — targeted evidence

- [ ] Recompute only what the incident needs (e.g. the paired-drift check for a
      MAHALANOBIS signature). Reuse script outputs; no new statistics.
- [ ] If the incident is a "known pattern" candidate, check the priors via
      `idd_memory.memory_search` before concluding.

## Phase 2 — the three required answers

In the report, explicitly answer:

1. **Reproduced?** — does this window show the same signature (with numbers)?
2. **Consistent with prior experience?** — confirmed / contradicted / no prior.
3. **Prescription or needs_more_data** — actionable (action + verification +
   rollback) or exactly what data is missing.

## Phase 3 — memory

- [ ] `memory_propose` the re-confirmation or new finding (1–2 items).

## Honesty contract

- A confident wrong cause is worse than `needs_more_data`.
- Advisory only: never claim a parameter change was applied.
- Never mark the incident resolved yourself — clean windows do that.
