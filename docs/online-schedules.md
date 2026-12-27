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
  "knowledgePolicy": {
    "mode": "on_demand",
    "own_line": true,
    "references": [],
    "shared": { "enabled": true, "kinds": ["experience", "memory_excerpt"], "limit": 5 }
  },
  "question": "先检索本线经验，再完成本轮快筛",
  "reportLanguage": "zh",
  "timeoutMinutes": 15,
  "startNow": true
}
```

- `sourceId` must be configured and its `default_line_id` must equal `lineId`;
  unbound sources are refused (`DATA_SOURCE_LINE_UNBOUND`).
- A contract tool (registered on the console "API 工具" page or declared in the
  YAML `data_sources` with a `request` block) may be used too: `sourceId` is its
  `tool_id`. Every enabled source used by a schedule must have its declared
  **required** parameters supplied in `params` (window start/end parameters are
  filled from `range`), otherwise `400 SCHEDULE_PARAMS_REQUIRED` names them.
- `cadence_seconds` is 30–604800; for a watch (`kind='watch'`) or any schedule
  of a window tool, the default window must cover the cadence — otherwise the
  watch policy save / enable is refused with `409 WATCH_CADENCE_TOO_LARGE`.
- `knowledgePolicy.mode=on_demand` requires `IDD_TRUSTED_KNOWLEDGE_RUNTIME=1`;
  otherwise use `disabled`.
- `knowledgePolicy.shared` is optional and uses the same shape as a direct run:
  `{ enabled: boolean, kinds?: ['experience'|'memory_excerpt'], limit?: 1..10 }`
  (unsupported fields/kinds/limits fail with `400 SCHEDULE_POLICY_INVALID`). It
  is persisted on the schedule and forwarded to the run, so scheduled runs can
  retrieve published shared-partition experiences on demand (requires `mode=on_demand`).
  Omitting `shared` keeps the legacy `{ mode, own_line, references: [] }` policy.
- `startNow` (default false) sets the first due time to now; otherwise the first
  run is after one cadence.

## Contract tools (API 工具) — landing and analysis input

- **Pull-analyze (`kind='pull_analyze'`)**: a contract tool lands every pulled
  window in its own one-dataset folder `<ingest_root>/ingest-<tool_id>-u<uid>/<call_id>/`
  (CSV + `report_context.json` + `manifest.json`); the analysis run starts on
  that folder (`folderPath`), so the input is exactly this dataset. Legacy YAML
  sources keep their shared cache folder and pass the single CSV (`dataPath`).
- **Watch (`kind='watch'`)**: only a window-profile, enabled source is accepted
  (`409 WATCH_SOURCE_NOT_WINDOW` for table / file tools). Each tick asks the
  tool's full default window (never a watermark cursor); the watermark only
  decides duplicates / new rows.
  - Same window as last tick → skipped, reason `duplicate_window`.
  - Header-only response with a watermark → skipped, reason `empty_window`
    (neutral: it never counts toward the consecutive-failure auto-pause).
  - `GET /api/lines/:lineId/watch/overview` → `health.empty_windows` (tail
    streak, duplicate skips do not break it) and `health.data_stale`
    (`empty_windows >= 3`: the API is answering without new data — check the
    tool's window / source config).
- **Call audit**: scheduler pulls are audited in `line_api_calls` with
  `purpose='schedule'` (or `'watch'`), `run_id` is filled once the run exists.
- **Line-bound defaults vs schedules (2026-12-25)**: diagnosis runs
  (`/api/diagnosis/start`, `/tasks`, external `/v1/analyze`) auto-use a line's
  enabled `auto_default` bound API tools when no data/source is supplied; a
  schedule/watch still requires an explicit `sourceId` (one source per
  schedule), even though the same tool may also be the line's diagnosis default.
- **Multi-source scope (2026-12-24)**: a line may register any number of API tools
  and own multiple schedules (one per source); a single schedule/watch still binds
  exactly one `sourceId`. Multi-source pre-pull (`sourceIds` / `sources` → composite
  `c_<hex>/` folder) is available on `POST /api/diagnosis/start`, `/api/diagnosis/tasks`
  and external `/v1/analyze`; multi-source scheduled/watch runs are a later phase.
- **Unattended HIL (2026-12-25)**: schedule/watch/dispatch runs never park on a
  native human-in-the-loop prompt — any OMP/Claude/ACP/Codex/OpenCode prompt is
  auto-cancelled (`hil_request.unattended=true` → `hil_result.status=cancelled`,
  `response.reason=unattended`) and the run records a `hil_unattended` system
  event. Interactive console runs and chats surface the same prompts in the UI
  (`hil_request` / `hil_result`, `/api/diagnosis/hil/:runId`, `/api/chat/hil/:chatId`).
- **Watch memory policy**: under `IDD_TRUSTED_KNOWLEDGE_RUNTIME=1`, a watch schedule
  is created with `on_demand` only when the selected harness has a memory adapter
  (`claude`/`omp`/`codex`/`opencode`); other harnesses (e.g. `mock`) are downgraded
  to `knowledge_policy.mode=disabled` instead of failing at run time.
- **Cache cleanup**: landed cache datasets older than `integrations.line_api.window_retention_days`
  (default 7) are swept at startup + every `cache_sweep_interval_hours`
  (default 24), except files referenced by a run that is still alive
  (`pending`/`running`/`awaiting_input`). Raw response bytes keep the newest
  `raw_retention` per tool folder; audit rows expire after `audit_retention_days`.

## Worker and failure handling

- Tick: `diagnosis.schedule_tick_ms` (default 15000, 0 disables the worker;
  `run-now` still works).
- Claim: `enabled=1 AND next_run_at <= now AND lease expired`; lease 90s.
- Success: `next_run_at = started_at + cadence`, `last_run_id`, `last_status=started`.
- Failure: `last_status=failed`, `last_error`, `next_run_at = now + min(max(cadence,300)*2, 3600)`.
- Health: `GET /api/health` includes `checks.scheduler` (`enabled`, `due`,
  `failed_24h`, `last_tick_at`, `last_error`) and `checks.lineApi` (registry and
  cache status).
- Concurrency: the run enters the normal `diagnosis.max_concurrent_runs` FIFO.

## Ownership

Runs are owned by the schedule owner, so the existing data-folder ownership and
line-authorization checks apply unchanged. A schedule cannot pull another line's
source, and a non-member cannot read or change it.
