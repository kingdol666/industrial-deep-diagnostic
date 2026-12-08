# 在线调度（Per-line schedules）

Status: implemented (PR2)
Related: `docs/plans/online-integration-shared-knowledge-plan-2026-12-08.md`

## Model

Each schedule binds **one line** to **one configured data source** and one analysis
intent. The worker claims due rows with a DB lease, pulls the source through the
same validated ingest path as `/api/external/v1/data/pull`, then creates and
triggers a normal diagnosis run owned by the schedule owner. The scheduler never
runs a different analysis path.

```
data_schedules ──(due + lease)──▶ pullDataSource ──▶ createDiagnosisRun ──▶ triggerDiagnosis
      │                                                      │
      └── data_schedule_runs (started | failed) ◀────────────┘
```

## API

All endpoints require authentication; read needs line `read`, writes need line
`manage`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/schedules?lineId=` | list schedules for a line |
| POST | `/api/schedules` | create |
| GET | `/api/schedules/:id` | detail |
| PATCH | `/api/schedules/:id` | cadence/params/policy/question/intent/harness |
| DELETE | `/api/schedules/:id` | delete (also clears history) |
| POST | `/api/schedules/:id/run-now` | execute immediately |
| POST | `/api/schedules/:id/pause` | disable |
| POST | `/api/schedules/:id/resume` | enable and run at next tick |
| GET | `/api/schedules/:id/runs` | last 50 executions |

Create body:

```json
{
  "lineId": "<uuid>",
  "sourceId": "line_a_dcs",
  "cadence_seconds": 300,
  "intent": "quick-screen",
  "harness": "omp",
  "params": { "window": "latest" },
  "knowledgePolicy": { "mode": "on_demand", "own_line": true, "references": [] },
  "question": "先检索本线经验，再完成本轮快筛",
  "reportLanguage": "zh",
  "timeoutMinutes": 15,
  "startNow": true
}
```

- `sourceId` must be configured and its `default_line_id` must equal `lineId`;
  unbound sources are refused (`DATA_SOURCE_LINE_UNBOUND`).
- `cadence_seconds` is 30–604800.
- `knowledgePolicy.mode=on_demand` requires `IDD_TRUSTED_KNOWLEDGE_RUNTIME=1`;
  otherwise use `disabled`.
- `startNow` (default false) sets the first due time to now; otherwise the first
  run is after one cadence.

## Worker and failure handling

- Tick: `diagnosis.schedule_tick_ms` (default 15000, 0 disables the worker;
  `run-now` still works).
- Claim: `enabled=1 AND next_run_at <= now AND lease expired`; lease 90s.
- Success: `next_run_at = started_at + cadence`, `last_run_id`, `last_status=started`.
- Failure: `last_status=failed`, `last_error`, `next_run_at = now + min(max(cadence,300)*2, 3600)`.
- Health: `GET /api/health` includes `checks.scheduler` (`enabled`, `due`,
  `failed_24h`, `last_tick_at`, `last_error`).
- Concurrency: the run enters the normal `diagnosis.max_concurrent_runs` FIFO.

## Ownership

Runs are owned by the schedule owner, so the existing data-folder ownership and
line-authorization checks apply unchanged. A schedule cannot pull another line's
source, and a non-member cannot read or change it.
