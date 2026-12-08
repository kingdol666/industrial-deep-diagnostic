# 在线集成、共享知识与产线分区 开发计划

- Status: Approved for implementation (recommended defaults accepted by the 2026-12-08 instruction)
- Date: 2026-12-08
- Scope: backend, frontend, skills, data contract, scheduler, knowledge sharing, HITL, production hardening
- Related: `docs/api-external.md`, `docs/native-tool-modules.md`, `docs/line-knowledge-api.md`, `docs/human-review.md`

## 1. Background

The system already runs real harness analyses (claude/omp) with:

- named production-line data sources (`POST /api/external/v1/data/pull`);
- canonical tool blocks and developer tool modules (`config.tools.modules_dir`);
- line-scoped memory (`local_review` / `local_observation`) with agent proposals and a human gate;
- versioned knowledge publication (line-owned assets, drafts, publish/withdraw, catalog visibility, user grants);
- ontology tools and a store (`idd_ontology`);
- HITL surfaces for memory proposals, run reviews and ontology proposals.

The remaining product gap is an **online operating loop**:

1. per-line schedules pull raw windows and start analyses without an operator;
2. data is validated against an explicit contract (ISO timestamps, cadence, units, context);
3. the agent can fetch an authorized window itself;
4. knowledge can be published to a shared partition, retrieved by agents, and copied into another line;
5. all writes stay behind human review and line isolation;
6. production concerns (secrets, SSRF, monitoring, redaction, multi-tenant isolation) are explicit.

## 2. Goals

- **G1**: A production-safe data-plane contract: named sources, SSRF-safe fetch, validation, optional resampling, a CSV + `report_context.json` bundle, and a managed output root.
- **G2**: A durable per-line scheduler that pulls a cadence window and calls the existing `/analyze` execution path.
- **G3**: A shared knowledge partition and per-line partitions: publish, grant to a line, retrieve, copy to another line, with provenance and audit.
- **G4**: Agent self-fetch: `idd_line_data` tools (named sources only) and an `online-diagnosis` intent, including a server-side `sourceId` pre-pull.
- **G5**: HITL operations: a line-scoped review queue, promote review → experience asset, publish/copy approval, revocation and review-due marking.
- **G6**: Production hardening: env/secret-service credentials, no localhost/private SSRF targets, structured health/metrics, compound-command redaction, and an explicit multi-tenant isolation gate.

## 3. Non-goals (this plan)

- Full VPC/network segmentation or a customer-specific historian connector.
- Automatic control actions; the system stays advisory.
- Cross-line **execution** of datasets/ontologies. Shared datasets/ontologies are copied as snapshots; direct cross-line file access is not allowed.
- A container/VM sandbox implementation is a separate deliverable; this plan provides the gate and the adapter contract (PR8).

## 4. Current state and gaps

| Area | Present | Gap |
|---|---|---|
| Data pull | named sources, byte/timeout/redirect/content-type guards, managed CSV | no schema/cadence/units validation, no resampling, no context bundle, no managed output root option |
| Scheduling | none | no durable schedule, lease, retry/backoff, health |
| Custom tools | registry + claude/omp mounts | no `idd_line_data`; no online intent |
| Memory | propose → human review → `local_review` → retrieve → revoke | no shared auto-retrieval, no promote/publish/copy, no review-due queue |
| Publication | line assets, versions, catalog/grants, audit | no line grants, no copy, no shared library API/UI |
| Ontology | store + tools | store is scene-global, no line ownership; no copy/shared flow |
| Line memory | per-line store, consensus, refute, merge | no controlled export/import; admin-only global routes |
| Isolation | line_id/membership/retrieval scope; trusted runtime gate | no OS sandbox; shared execution closed |
| Production | health/logging/limits | no secret resolver, metrics/alerting, compound-command redaction, sandbox gate |

## 5. Architecture

```
Line data API (named source, credentials from ENV/secret service)
        │  pull: http(s) only; reject localhost/loopback/private/reserved
        ▼
data/ingest/<source>/<user>/<window-id>/
        data.csv                 raw window, ISO-8601 timestamps, unit-suffixed columns
        report_context.json      line_id/window/units/spec_limits/resample
        manifest.json            sha256/rows/columns/cadence/source
        │
        ├── A: scheduler (DB lease) → POST /analyze (lineId + policy)
        │
        └── B/C: idd_line_data.fetch_window → same bundle
                                   ▼
                    real harness (claude/omp)
                    ├── idd_line_data   (authorized fetch)
                    ├── idd_ontology    (run dir → line store → shared)
                    ├── idd_memory      (own line + shared text)
                    └── analysis skill  (sentinel / stability / deep / DOE)
                                   ▼
              HITL: propose / review / publish / copy / revoke
                                   ▼
        ┌──────────────────────────┴──────────────────────────┐
        ▼                                                     ▼
  line partition (private)                            shared partition
  local_review / observation                          published catalog assets
  line assets / ontology versions                     experience / memory_excerpt / dataset / ontology
        │                                                     │
        └──── target-line manager copies (new draft) → publish ┘
```

Principles:

1. Deterministic data plane first; the agent fetches only through a named-source tool.
2. Knowledge is line-owned by default; sharing is an explicit publish/grant action.
3. Datasets and ontologies are shared as copied snapshots; no cross-line file/run execution.
4. Every write is behind a human session and/or line `manage` role, with audit.
5. Logical isolation is production-valid for single-tenant; multi-tenant requires the PR8 sandbox gate.

## 6. Data contract (PR1)

### 6.1 CSV

- UTF-8, comma-separated, one header row, one timestamp per row.
- Timestamp column names: `timestamp`, `time`, `ts`, `时间` (configurable).
- ISO 8601 with timezone (`Z` or `+08:00`); strictly increasing; duplicates rejected.
- Cadence estimated from the median adjacent diff; tolerance configurable; large gaps reported.
- Numeric signal columns; unit suffix in the name is recommended (`pressure_bar`), or units in `report_context.units`.
- Minimum rows by intent: `quick-screen` 120, `stability-report` 50, `deep-diagnosis` 50.
- Missing-value ratio and max bytes configurable.

### 6.2 report_context.json

```json
{
  "schema_version": "1.0",
  "line_id": "<uuid>",
  "product": "…",
  "window": { "from": "…", "to": "…", "timezone": "Asia/Shanghai" },
  "sample_interval_s": 60,
  "units": { "pressure_bar": "bar", "thickness_um": "um" },
  "spec_limits": { "thickness_um": [50.0, 54.0] },
  "weights": {},
  "source": { "source_id": "line_a_dcs", "fetched_at": "…", "sha256": "…" },
  "resample": { "method": "mean", "source_interval_s": 1, "target_interval_s": 60 }
}
```

`window/from/to/line_id` must be consistent with the pull request and run. `report_context.json` is copied to `00_input/report_context.json` by the analysis protocol (or read from `00_input/context/`).

### 6.3 Resampling

- Only downsampling: target interval >= source interval.
- Methods: `mean` (default) or `last`; metadata records method and source interval.
- Reject unknown methods or upsampling.

### 6.4 Output root

- `integrations.ingest_root` default `data/ingest`; per-source optional `output_dir`.
- Return both `data_path` (repo-relative) and `absolute_path` (inside the managed root).
- Callers cannot supply an arbitrary output path.
- Optional external mount: `security.allowed_ingest_roots` (absolute allowlist) only; no caller-controlled paths.

### 6.5 SSRF and credentials

- http/https only; resolve DNS and reject localhost, loopback, private, link-local, multicast and reserved ranges.
- Reject cross-host redirects (existing behavior retained).
- Credentials only from environment or a secret resolver; never from source literals; redact from logs/errors.
- Tests use an injected fetch/validator; production paths never allow loopback.

## 7. Scheduler (PR2)

### 7.1 Schema (migration v11)

```sql
CREATE TABLE data_schedules (
  schedule_id TEXT PRIMARY KEY,
  line_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  intent TEXT NOT NULL,
  harness TEXT NOT NULL,
  cadence_seconds INTEGER NOT NULL,
  params_json TEXT NOT NULL DEFAULT '{}',
  knowledge_policy_json TEXT NOT NULL,
  report_language TEXT NOT NULL DEFAULT 'zh',
  timeout_minutes INTEGER,
  enabled INTEGER NOT NULL DEFAULT 1,
  next_run_at TEXT,
  lease_until TEXT,
  last_run_id TEXT,
  last_status TEXT,
  last_error TEXT,
  owner_user_id INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE data_schedule_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  schedule_id TEXT NOT NULL,
  run_id TEXT,
  status TEXT NOT NULL,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT,
  error TEXT
);
```

### 7.2 Worker

- 15s tick, `unref`, DB transaction claim with `lease_until`.
- Pull → validate/normalize → create bundle → `createDiagnosisRun` (folder bundle, lineId, policy) → `triggerDiagnosis`.
- Record run_id; on failure exponential backoff (cadence ×2, cap 1h) and `last_error`.
- Respect `diagnosis.max_concurrent_runs` and per-source caps.
- Single-worker semantics documented; the lease prevents duplicate execution across processes.

### 7.3 API/UI/health

- `/api/schedules` CRUD, run-now, pause/resume, runs.
- External `/api/external/v1/schedules` mirrors the same service.
- Health `scheduler`: last tick, due, running, failures, degraded.
- UI: line workspace “在线调度” card with source/cadence/intent/last run/actions.

### 7.4 Permissions

- Read: line `read`; create/update/pause: line `manage`.
- Source must be configured and belong to the line (`default_line_id`/source `line_id`).
- Runs are owned by the schedule owner (same user as the pull), preserving folder ownership checks.

## 8. Shared and per-line knowledge (PR3/PR4)

### 8.1 Partitions

- **Line partition**: line assets/versions, local reviews/observations, line ontology versions, line memory store.
- **Shared partition**: published versions with `visibility='catalog'` and `public_read=1`, or explicit user/line grants. The shared partition is a view over line-owned assets; source line and version remain visible.
- No global mutable “shared line” is introduced.

### 8.2 Line grants

```sql
CREATE TABLE knowledge_asset_line_grants (
  asset_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  line_id TEXT NOT NULL,
  right TEXT NOT NULL CHECK (right IN ('read','reuse','download','analyze')),
  granted_by_user_id INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (asset_id, version, line_id, right)
);
```

`authorizedVersion` accepts an optional run/target `lineId`; access is granted by a user grant or by membership in a granted line. Text rights: `read`, `reuse`; dataset rights: `download`, `analyze`.

### 8.3 Copy

`POST /api/knowledge/assets/:assetId/versions/:version/copy`

- Source: `read`/`reuse` for text, `download` for a dataset snapshot.
- Target: target line `manage`.
- Creates a new asset in the target line with v1 draft; copies content/fields/CSV; provenance: source asset, version, source line, copied_by/at.
- Dataset cap 1 MiB; target must publish before retrieval.
- Audit in both source and target; no cross-line file/run access.

### 8.4 Promote review → experience asset

`POST /api/lines/:lineId/memory/:runId/promote`

- Only a `confirmed` review revision; line `manage`.
- Creates an `experience` asset draft with `takeaway` + applicability + evidence summary.
- Publish/copy then follows 8.2/8.3.

### 8.5 Agent retrieval

Extend `knowledgePolicy` (backward compatible):

```json
{
  "mode": "on_demand",
  "own_line": true,
  "shared": { "enabled": true, "kinds": ["experience", "memory_excerpt"], "limit": 5 },
  "references": []
}
```

- `searchForRun` includes own-line sources + authorized shared text assets (`published_asset`), ranked and audited.
- `getForRun` supports shared refs.
- `assertKnowledgeExecutionPolicy` allows shared **text**; datasets/ontologies remain copy-only/closed.
- `idd_memory` description updated: own line + authorized shared experiences are L5 priors, never current evidence.
- UI: Knowledge Hub shared tab with source line/version/grants/copy action; diagnosis reference picker retains explicit refs; the isolation gate is relaxed for text shared only.

### 8.6 Ontology isolation and copy (PR4)

- Add `line_id` ownership to ontology store entries; publish from `report_context.line_id`; backfill from `built_from_run → diagnostic_runs.line_id`.
- `ontology.service.listAssets/getAsset` accepts a line filter; `idd_ontology` filters by the run's line.
- Legacy entries without provenance are hidden from line runs by default (admin can re-publish/archive).
- Copy: `POST /api/lines/:lineId/ontology/:scene/:version/copy` clones the store asset into a target-line namespace with provenance; target runs see their own copy.
- Shared ontology is copy-first; optional published `ontology` asset kind is a later extension.

### 8.7 Line memory import/export (optional PR4b)

- Export a controlled JSON bundle (findings/consensus/overrides + provenance), `manage` only.
- Import into a target line, `manage` only; imported findings are marked `imported`, do not enter consensus automatically, and require human review.
- Prefer the promote → publish → copy path for text experiences.

## 9. HITL operations (PR5)

- `GET /api/reviews/queue?lineId=` aggregates:
  - pending memory proposals;
  - pending ontology proposals for the line;
  - knowledge drafts pending publish/copy;
  - confirmed reviews past `review_due_at`.
- Line-scoped ontology proposal routes replace admin-only access for line resources; global governance stays admin.
- Promote/publish/copy/revoke flows in the queue; audit is mandatory.
- `review_due_at` marks stale confirmations; it never auto-revokes. Revocation (`reuse_enabled=false`) stops retrieval immediately.
- Optional webhook/email notification is a later add-on; no new dependency in this plan.

## 10. Agent self-fetch (PR6)

### 10.1 `idd_line_data` tools

- `list_sources`: line-scoped source ids/format/defaults; no URLs/headers.
- `fetch_window`: named source + flat params; pull → validate → bundle; returns paths/rows/sha256/context.
- `stage_to_run`: copy the bundle into the current run `00_input` (`watch_window.csv`, `baseline_history.csv`, `report_context.json`) when a run directory is resolvable.
- Limits: 3 fetches per run; named sources only; no URL input; existing byte/timeout/SSRF guards.

### 10.2 `online-diagnosis` intent

- Thin intent reusing `industrial-sentinel` (no duplicate statistics):
  - Phase 0: use the staged bundle or call `idd_line_data.fetch_window`;
  - Phase 1: sentinel watch + quality gate;
  - Phase 2: `memory_search` own + shared, compare as L5 priors;
  - Phase 3: report + HTML;
  - Phase 4: `memory_propose`.
- `/api/external/v1/analyze` accepts `sourceId`/`sourceParams`: server-side pre-pull → bundle → run `online-diagnosis`.
- Frontend intent card/capabilities/results summary/i18n.

## 11. Production hardening (PR7/PR8)

### PR7

- Secret resolver: `env` default; `secret://` interface; logs/errors/HTTP responses redact.
- SSRF: public-address validator; tests inject fetch/validator.
- Health/metrics: scheduler, queue, provider errors, retrieval denials; `/api/metrics`.
- Compound-command redaction: detect `mcp__idd_memory_*` / `memory_search|get` inside bash commands and redact results; `local://*.log` reads are treated as sensitive.

### PR8

- `execution.runner`: `local` (current) / `sandbox` adapter contract.
- Sandbox mounts only the run bundle; no other line directories; allowlisted network; minimal env.
- Multi-tenant deployments must use `sandbox` or explicitly declare single-tenant trusted mode; shared text retrieval is allowed in both, shared dataset/ontology execution is copy-only.

## 12. Delivery sequence and acceptance

| PR | Scope | Tests | Acceptance |
|---|---|---|---|
| PR0 | This plan document | docs guards | plan reviewed |
| PR1 | dataset-spec, pull validation/resampling/context, SSRF, output root | unit + data-source | valid/invalid windows; context; resample; private address rejected |
| PR2 | scheduler schema/service/worker/API/health/UI | fake clock + line isolation | two lines cadence; pause/retry; health |
| PR3 | shared/line partitions, line grants, shared auto retrieval, copy | publication/policy | A publish → B retrieve/copy; C denied |
| PR4 | promote review, ontology line scope/copy, memory export/import | copy/ontology | snapshot semantics; ontology isolation/copy |
| PR5 | review queue, line-scoped ontology proposals, review-due | queue/permissions | line engineer reviews; revoke stops retrieval |
| PR6 | idd_line_data + online-diagnosis + sourceId pre-pull | tool/intent/analyze | real harness fetch → analysis → memory |
| PR7 | secrets/metrics/redaction/SSRF收口 | security | no secret leak; compound redaction |
| PR8 | sandbox gate/adapter + docs | runner/gate | multi-tenant gate documented/enforced |
| PR9 | E2E acceptance + docs/runbook | full loop | two lines, schedule, shared/copy, agent fetch, HITL |

Every PR: backend tests (`npm test`), frontend build, relevant skill suites, CI green before merge.

## 13. Final acceptance matrix

1. Data: valid window analyzes; invalid timestamp/duplicate/order/cadence/missing rejected; resample/context correct; private addresses rejected.
2. Scheduler: two lines independent cadence; pause/resume/run-now; backoff; health; cross-line denial.
3. Isolation: line A reviews/observations/assets/ontology not visible to B; foreign line 404; agent retrieval scoped.
4. Sharing: A publishes catalog/public_read or grants B; B sees/copies; C denied; withdraw does not delete B's copy; audit.
5. Copy: experience/dataset/ontology copy → target draft → publish; provenance; no source run/file access.
6. Agent: real claude/omp calls `idd_line_data.fetch_window`; bundle staged; analysis + memory search + report; rate limit.
7. HITL: queue, edit/approve/reject, promote, publish/copy, revoke, review-due; audit.
8. Production: no credentials in logs; compound redaction; monitoring; multi-tenant gate; docs/runbook.

## 14. Risks and mitigations

| Risk | Mitigation |
|---|---|
| SSRF/localhost fixtures break | inject fetch/validator in tests; production rejects private targets; document migration |
| Ontology store changes affect all skills | backend filter first; copy path; skill-side provenance in a follow-up; mirrors regenerated |
| Scheduler duplicate runs across replicas | DB lease; single-active worker documented; per-schedule lease |
| Data folder ownership mismatch | scheduler owner performs pull and analyze; or service-account ownership |
| Shared knowledge leakage | text-only auto retrieval; datasets/ontology copy-only; line grants; audit |
| Provider budget blocks live agent run | deterministic broker test + live run when budget/model available; recorded as environment limit |
| External ingest path | managed root/allowlist only; no caller-controlled paths |

## 15. Resolved decisions (recommended defaults)

1. Shared partition = line-owned assets + catalog/grants (no global shared line).
2. Shared text auto-retrieval; datasets/ontologies copy-only.
3. In-process leased scheduler worker + API (single backend; external scheduler can call the API).
4. Single-tenant production first; multi-tenant requires PR8 sandbox.
5. Managed ingest root by default; external mount only via `security.allowed_ingest_roots`.

## 16. Rollout and rollback

- Each PR is independently deployable; migrations are additive and guarded.
- Scheduler is off by default (no schedules); a schedule can be paused immediately.
- Shared retrieval is opt-in per run (`knowledgePolicy.shared.enabled`), default off.
- Copy is draft-only; nothing becomes visible until the target publishes.
- Rollback: disable schedules, withdraw shared versions, revert the PR; copied snapshots remain owned by the target line.
