<div align="center">

<img src="docs/assets/hero.png" width="100%" alt="Industrial Deep Diagnostic — end-to-end industrial root-cause diagnosis"/>

# Industrial Deep Diagnostic

**End-to-end industrial root-cause diagnosis · a 9-stage fully automated pipeline of elimination**

<sub>From sensor time series to a traceable Chinese-language report — zero human intervention, and it never invents a conclusion</sub>

<!-- ══ Language switcher ══ -->
<a href="README.md"><img src="https://img.shields.io/badge/English-current-e8a33d?style=for-the-badge" height="27" alt="English"></a>
<a href="README-zh.md"><img src="https://img.shields.io/badge/%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-switch-3a3a30?style=for-the-badge" height="27" alt="简体中文"></a>

<!-- ══ Status badges ══ -->
<img src="https://img.shields.io/badge/Pipeline-9%20stages-e8a33d?style=flat-square" alt="9-stage pipeline">
<img src="https://img.shields.io/badge/Engines-14%20·%20diagnose%20%2B%20chat-6ba8b8?style=flat-square" alt="14 engines">
<img src="https://img.shields.io/badge/Results%20library-auto%20summary%20·%20categories-9b7bd4?style=flat-square" alt="Results library">
<img src="https://img.shields.io/badge/Benchmark-Rubric%2094.6-8fbf6a?style=flat-square" alt="Benchmark rubric 94.6">
<img src="https://img.shields.io/badge/Backend%20tests-434%20passed-8fbf6a?style=flat-square" alt="Backend tests">
<img src="https://img.shields.io/badge/Skill%20suites-784%20passed-8fbf6a?style=flat-square" alt="Skill suites">
<img src="https://img.shields.io/badge/Live%20acceptance-8%20scenarios%20%2B%2033%20API%20checks-8fbf6a?style=flat-square" alt="Live acceptance">
<img src="https://img.shields.io/badge/Auth-multi%20tenant%20·%20RBAC%20·%20CSRF-6ba8b8?style=flat-square" alt="Auth and tenancy">
<img src="https://img.shields.io/badge/Setup-one%20command-f4b65a?style=flat-square" alt="One-command setup">
<img src="https://img.shields.io/badge/Node-%E2%89%A518-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node">
<img src="https://img.shields.io/badge/License-MIT-success?style=flat-square" alt="License">

</div>

---

> ### The core claim
>
> **Diagnosis is elimination, not confirmation.**
>
> Every conclusion must satisfy four conditions at once: **a valid physical mechanism + statistical significance + temporal precedence + no counter-evidence**. Miss one and the conclusion does not stand.
>
> The system will not fabricate a root cause to please you. When the data cannot separate the surviving hypotheses it says so — it returns `COMPETING_SET` and **caps its own confidence by protocol**, rather than picking whichever answer looks most plausible.
>
> That is not caution. On a real plant floor it is the only honest option available.

---

<details>
<summary><b>Contents</b></summary>

- [📸 The console](#-the-console)
- [✨ Capabilities](#-capabilities)
- [📚 Analysis results library — the agent-readable memory of every analysis](#-analysis-results-library--the-agent-readable-memory-of-every-analysis)
- [🔐 Security & multi-tenant hardening](#-security--multi-tenant-hardening)
- [🎯 Use cases](#-use-cases)
- [🚀 Quick start](#-quick-start)
- [🖥 Architecture](#-architecture)
- [🧪 Diagnosis benchmark — 12 scenarios, four-step test pipeline](#-diagnosis-benchmark--12-scenarios-four-step-test-pipeline)
- [🧩 Skills & agents](#-skills--agents)
- [✅ The 9 quality gates](#-the-9-quality-gates)
- [🔬 Evidence grading](#-evidence-grading)
- [🔌 API reference](#-api-reference)
- [🔧 Configuration](#-configuration)
- [🐳 Docker deployment](#-docker-deployment)
- [🗂 Project structure](#-project-structure)
- [🐛 Troubleshooting](#-troubleshooting)
- [🧪 Verified, not claimed](#-verified-not-claimed)
- [🤝 Contributing](#-contributing)
- [📜 License](#-license)

</details>

## 📸 The console

> Every screenshot below was taken from a real local instance (`ind-diag start --all`), driven by the sample data shipped in this repository.

<div align="center">

<table>
<tr>
<td width="50%" align="center">
<img src="docs/screenshots/01-access.png" alt="Access control"/>
<br/><b>① Access control</b><br/>
<sub>Unified sign-in · an instrument nameplate, not a SaaS form</sub>
</td>
<td width="50%" align="center">
<img src="docs/screenshots/02-data.png" alt="Data workspace"/>
<br/><b>② Data workspace</b><br/>
<sub>Dense manifest · fixed columns · tabular figures</sub>
</td>
</tr>
<tr>
<td width="50%" align="center">
<img src="docs/screenshots/03-diagnose.png" alt="Diagnostic run"/>
<br/><b>③ Live diagnostic workbench</b><br/>
<sub>9-stage progress · run status · score and verdict</sub>
</td>
<td width="50%" align="center">
<img src="docs/screenshots/05-reports.png" alt="Reports and audit artifacts"/>
<br/><b>④ Reports & audit artifacts</b><br/>
<sub>Markdown report · HTML visualization · audit verdict</sub>
</td>
</tr>
<tr>
<td width="50%" align="center">
<img src="docs/screenshots/06-ontology.png" alt="Ontology asset library"/>
<br/><b>⑤ Ontology asset library</b><br/>
<sub>Graph · structural editing · version diff · reuse</sub>
</td>
<td width="50%" align="center">
<img src="docs/screenshots/07-history.png" alt="Execution ledger"/>
<br/><b>⑥ Execution ledger</b><br/>
<sub>Full run history · resume · one-click deep enhancement</sub>
</td>
</tr>
</table>

</div>

<details>
<summary><b>📱 Expand: adaptive layout, engine dropdown and chat</b></summary>
<br/>

<div align="center">

<table>
<tr>
<td width="33%" align="center">
<img src="docs/screenshots/08-engine-runs.png" alt="Engine runs"/>
<br/><b>Engine runs</b><br/>
<sub>14 selectable engines · runs and artifacts</sub>
</td>
<td width="33%" align="center">
<img src="docs/screenshots/09-engine-run-detail.png" alt="Run detail"/>
<br/><b>Run detail</b><br/>
<sub>Event timeline · capability matrix · artifact coverage</sub>
</td>
<td width="33%" align="center">
<img src="docs/screenshots/10-phone.png" alt="Narrow viewport"/>
<br/><b>Narrow-viewport layout</b><br/>
<sub>Rail collapses to a command bar · nav into a drawer</sub>
</td>
</tr>
<tr>
<td width="33%" align="center">
<img src="docs/screenshots/11-engine-dropdown.png" alt="Engine dropdown"/>
<br/><b>Engine dropdown</b><br/>
<sub>All 14 harnesses · unavailable greyed out and unselectable</sub>
</td>
<td width="33%" align="center">
<img src="docs/screenshots/04-chat.png" alt="Chat workbench"/>
<br/><b>Chat on any engine</b><br/>
<sub>Same console, same events — harness is one dropdown away</sub>
</td>
<td width="33%" align="center">
<img src="docs/screenshots/11-phone-nav.png" alt="Narrow navigation"/>
<br/><b>Phone navigation</b><br/>
<sub>Presence and language switch share the footer row</sub>
</td>
</tr>
</table>

</div>

</details>

---

## ✨ Capabilities

<table>
<tr>
<td width="50%" valign="top">

### 🧠 Elimination-based diagnostic engine
- **9-stage fully automated pipeline** — raw data to Chinese report, zero intervention
- **29 standardized skills × 17 dedicated agents** working in concert
- **Nine analysis intents** — Auto routing (dispatcher skill), deep diagnosis, stability report, quick screen / online diagnosis, DOE, experience mining, optimizer campaign, improvement advisory; each runs its own skill protocol and reports artifact-derived score/verdict
- **Competing-hypotheses protocol** — hypothesize, score discriminability, then eliminate
- **9 quality gates (CP-1 ~ CP-9)** enforced stage by stage; the pipeline blocks or rolls back
- **Anti-spurious-correlation statistics** v6.4–v6.7: lag-compensated CCF · steady-state filtering · batch integrity · leave-one-out leverage

</td>
<td width="50%" valign="top">

### 🛡 Industrial-grade trustworthiness
- **Evidence levels L1–L7** — a conclusion is bounded by its *lowest* evidence level
- **Dual-driver analysis** — pure process fluctuation, plus combined process-and-inspection drivers
- **VLM visual cross-check** — a vision model reads the charts independently, so chart claims cannot be hallucinated
- **Physical-truth audit** — pre-audit and final audit; `ENDORSED` is required to ship
- **Repair anti-oscillation** — a third attempt at the same problem is downgraded automatically; global cap of 5 rediagnoses
- **Bounded run stream** — snapshots return the newest 2,000 events (`events_total` / `events_truncated`); per-run event logs are capped so the DB stays bounded
- **Provider errors classified** — quota / rate-limit / auth / unavailable are surfaced as first-class states, not buried in an empty reply

</td>
</tr>
<tr>
<td width="50%" valign="top">

### ⚙ 14-engine swappable execution layer
- **Genuinely swappable engines** — Claude Code SDK, OMP RPC, Codex app-server, ACP, one-shot CLI family and more
- **Diagnose *and* continue on every engine** — claude/omp/goose resume the original session; the other 11 run a controlled rebuild with the SAME harness/intent/data; never a silent engine swap
- **Isomorphic event streams** — tool calls, thinking and subagent orchestration stay visible in real time
- **Startup availability probe** — the engine dropdown lists all 14 harnesses; unavailable ones are greyed out and unselectable
- **Strict pre-flight** — unknown engine → 400 `HARNESS_UNKNOWN`; registered but not installed → 409 `HARNESS_UNAVAILABLE`
- **Per-run provenance** — every diagnosis and chat records its engine; the ledger shows an engine badge
- **Honest capability matrix** — `/api/external/v1/capabilities` exposes `session_resume` + `supported_intents`; a declared-unsupported pair is 400, never a silently wrong skill

</td>
<td width="50%" valign="top">

### 🗺 Ontology assetization + deep enhancement
- **Ontology asset library** — data-column fingerprint matching; a same-scenario reuse hits in seconds and **cuts a single diagnosis by ~70%**
- **Incremental extension** — newly added columns trigger only an incremental build and merge, versioned over time (`provenance` traceable end to end)
- **Intent-driven deep enhancement** — say "deep diagnosis" and the deterministic E0-E8 pipeline chains automatically (zero LLM cost, +3–5 minutes)
- **Knowledge flywheel** — enhancement artifacts feed back into the RAG knowledge base, so it sharpens the more you use it

</td>
</tr>
<tr>
<td colspan="2" valign="top">

### 🧠 Line knowledge — human-reviewed memory, retrieved on demand
- **Stable line identity** — jobs bind to a line ID, not a name or alias. The knowledge service scopes a job’s private references to that line and its owner. Historical jobs are not automatically assigned to a line.
- **Versioned sharing** — publish a curated experience or memory excerpt, or a separately prepared dataset. Directory visibility, reading, reuse, downloading and analysis are distinct permissions. Withdrawal blocks future retrieval.
- **No startup history** — Claude SDK gets in-process read-only `memory_search` / `memory_get`; `codex`, `opencode` and `omp` get the same two tools through an ephemeral loopback MCP transport under the same policy, budget and audit. Retrieved material is an L5 historical reference, not new evidence. The console distinguishes its own previews from Agent retrievals.
- **Release boundary** — cross-line references and comparison datasets are preview-only until engine isolation passes acceptance. Local Claude tools are for explicitly enabled trusted development. Historical consensus and ontology revisions remain available for administration. See the [API contract](docs/line-knowledge-api.md) and [verification record](docs/line-knowledge-acceptance.md).

</td>
</tr>
<tr>
<td colspan="2" valign="top">

### ✚ Improvement advisory — from "we know what is wrong" to "here is what to change"
- **The missing last step** — stability reports say how stable, sentinels say what is off, diagnostics say why; the advisory skill answers **what to do next** given the data and your goal, with every action backed by *both* a data evidence chain and a physical mechanism chain
- **Three gates, script-judged** — data gate (lever variance · dead-time-bounded lag CCF · BH-FDR · stratified/LOO robustness · regime-stable direction) · physics gate (ontology mechanism edge with direction; `[MECHANISM_UNKNOWN]` caps at C) · attribution gate (tuning-memory estimable CI excluding 0 unlocks A); soft constraints are not constraints
- **Honest by construction** — grades A (intervention-backed, executable) / B (needs a small trial, auto `optimizer_seed.json`) / C (direction only, "unverified") / **prescription zone** (what data to collect or trial to run); expected gains always carry a 95% CI, and "not estimable" is written as `effect=null`, never invented
- **Goal handling** — explicit `objective.json` unlocks the full path; a vague goal is deterministically inferred (deviation × transmission strength × data sufficiency), echoed back, and **capped at B until confirmed**
- **Tamper-sealed gate** — `quality_gate.mjs` re-derives every grade and expected gain from the evidence artifacts; editing a grade, a CI bound or an evidence ref fails the gate (proven by a tamper battery)
- **Advisory only** — never dispatches parameters, never writes optimizer state; report footer carries the consultation-boundary disclaimer

</td>
</tr>
</table>

---

## 📚 Analysis results library — the agent-readable memory of every analysis

> Every completed analysis becomes one flat, structured record (`result_id = run_id`): an **auto-generated summary**, auditable key numbers, the full report, every HTML artifact — and a management surface (description · tags · categories) shared by humans and agents.

<table>
<tr>
<td width="52%" valign="top">

### What you get
- **Auto summary at completion** — deterministic, zero-LLM extraction from the run's *own* artifacts; each key number carries a `sources` pointer (`file#json.path`) so nothing is invented
- **Two-level API for agents** — flat index (`brief=true` token-saving mode, `display_text = description ‖ summary`) → detail by id (`summary_json` · metadata · `report_md` · HTML/artifact URLs)
- **Everything is directly readable** — with an `idd_` API token an external agent fetches the report, all HTML reports and every artifact JSON through the API; no filesystem access needed
- **Human management** — editable description (wins over the auto summary), tags, and per-user categories with a category filter
- **Per-category description view** — `GET /results/categories/:id/results` returns every result's description in one call; un-edited rows fall back to their auto summary
- **Never empty, never fabricated** — an artifact-less run states exactly that instead of a blank card; a missing row is derived on read (`derived: true`)
- **Lifecycle-safe** — one row per run, UPSERTed on continue/rebuild; deleting a category clears references but never deletes results

</td>
<td width="48%" align="center">

<img src="docs/screenshots/12-results-library.png" alt="Analysis results library"/>
<br/><b>Flat results ledger</b><br/>
<sub>9 columns · intent · category · tags · score/verdict · full-text search</sub>

<img src="docs/screenshots/13-results-detail.png" alt="Result detail drawer"/>
<br/><b>Result detail</b><br/>
<sub>Auto summary + traceable key numbers · editable description & tags · category picker</sub>

</td>
</tr>
</table>

```python
# An AWS-side agent can complete the whole loop with only an idd_ API token.
# get/post/patch below are thin wrappers that add {"Authorization": "Bearer idd_…"}.
# 1) survey (token-saving): flat index cards
cards = get("/api/external/v1/results", params={"brief": "true", "q": "yield"})["data"]["results"]
# 2) read the detail by id — metadata, report text, HTML/artifact URLs
r = get(f"/api/external/v1/results/{cards[0]['result_id']}")["data"]
print(r["score"], r["verdict"], r["summary_json"]["key_numbers"], r["metadata"]["report_md"]["bytes"])
# 3) manage: create a category, file the result, read every description in it
cat = post("/api/external/v1/results/categories", {"name": "yield-excursions"})["data"]
patch(f"/api/results/{r['result_id']}", {"category_id": cat["id"], "description": "baseline for line A"})
view = get(f"/api/external/v1/results/categories/{cat['id']}/results")["data"]
for row in view["results"]:
    print(row["result_id"], row["description"] or row["display_text"])
```

---

## 🧠 Line memory — the system learns your production line as you run

> Every completed analysis **deposits what it learned** into a per-line memory; every new analysis **starts from that memory as advisory priors (L5)** and must re-verify them against fresh data. The loop — deposit → mine consensus → inject → reconcile → refine the ontology — is what makes the system sharpen with use.

**The learning loop**

```
run completes ──▶ deterministic extraction (schema-validated artifacts only, zero LLM)
                   │   every finding carries run_id + artifact sha256
                   ▼
       consensus mining per line ──▶ ≥3 independent windows + no conflict → CONSENSUS
                   │                  2 → candidate · 1 → lead · conflict → competing (both kept)
                   ▼
new run starts ─▶ memory block injected (consensus first, ~600 tokens, L5 advisory)
                   │
                   ▼
       report reconciles every prior ──▶ conflicts resolve as "the fresh data wins"
                   │
                   ▼
       ontology mismatch? ─▶ agent files a proposal ─▶ tiered apply
                            (additive auto · correction needs ≥2 corroborating runs · removal waits for a human)
```

**What actually happened in the live acceptance runs** (lekai FW3 line, real claude engine):
- repeated analyses of the 9-day window deposited **314 findings**; SPC violations on the MD temperature channels reached **candidate** grade (2 independent windows)
- a fresh external-API run reconciled **8 priors item by item** in its report — including 3 direction conflicts it reported as *"inconsistent with memory, the fresh data wins"*
- on the injection-molding sibling line (`ln-b715163a`), a 3rd independent data window promoted a repeated data-quality finding to **consensus** — the same promotion path the FW3 line follows as new windows arrive; on the FW3 scene itself, a real-evidence proposal landed as ontology **v5** (`parent_version` chain + `provenance`) and the next run's brief carried the learned constraint

**Use it**

| Surface | How |
|---|---|
| **Console** | Memory tab: per-line consensus with grade badges, per-observation provenance (click a run id → its report), ontology version chains, line merge, manual refute, proposal approve/reject |
| **Console API** | `GET /api/line-memory/lines` → `GET /api/line-memory/lines/:key` → `GET /api/line-memory/lines/:key/findings` (+ `refute` / `merge` / `consolidate` / `proposals`) |
| **Backfill** | `node scripts/backfill-line-memory.mjs` — seeds memory from every completed real run already on disk (mock harness skipped, idempotent) |
| **Proposals** | agents write `05_review/ontology_proposals.json` (contract `ontology-proposal/1.0`, ≤10/run, target must exist in the run data); humans approve removals in the Memory tab |

**Design guarantees**
- only numbers that already exist in schema-validated artifacts enter the memory — nothing is invented
- the same data window is one incident: reruns deduplicate and can never inflate a claim
- memory is **advisory (L5)** by contract — the injected block itself orders the agent to re-verify, and contradictions always resolve to the fresh data
- failed/stopped runs are never deposited; every consensus is traceable to its runs with one click

---

## ✚ Improvement advisory — the missing last step from "what is wrong" to "what to change"

> Stability reports say **how stable**, sentinels say **what is off**, diagnostics say **why** — the advisory skill answers **what to do next**, given your data and your goal. Every recommendation must survive **two independent kinds of support**: a data evidence chain and a physical mechanism chain. If either is missing, the system writes a prescription instead of inventing advice.

**Three gates, judged by deterministic scripts — not by prompt opinion**

```
lever × target KPI
   ├─ DATA gate   variance · lag CCF peak inside dead-time · BH-FDR (family = all lever×lag tests
   │              inside one KPI) · stratified/LOO robustness · regime-stable direction
   ├─ PHYSICS gate ontology mechanism edge with a declared direction; [MECHANISM_UNKNOWN] caps at C
   └─ ATTRIBUTION gate  tuning-memory estimable CI excluding 0 (or a DESIGNED DOE window) unlocks A
             │
             ▼
   A 可立即执行 (intervention evidence) · B 需小试验证 (+optimizer_seed.json) ·
   C 仅方向参考 ("unverified") · 处方区 (what data to collect / what trial to run)
```

**Honesty machinery you can audit**
- **Expected gains always carry a 95% CI** (dose-response binned slope → window contrast → attribution delta); when a leg cannot estimate, the field is `effect=null` with a `reason_code` — never a made-up number
- **`dead_time` is never assumed to be 0**: missing dead-time makes the temporal-precedence condition `not_assessable`, caps affected actions at B and puts "measure dead-time" into the report
- **Reverse causality is a hard exclusion** — when the KPI leads the lever, the parameter lands in `excluded_levers` and can never appear as advice
- **Goal handling**: explicit `objective.json` unlocks the full path; a vague goal is inferred deterministically (deviation × transmission strength × data sufficiency), echoed back in `objective_resolved.json`, and **all advice is capped at B until the user confirms the goal**
- **Tamper-sealed gate**: `quality_gate.mjs` re-derives every grade and expected gain from the `02_evidence/` artifacts; editing a grade, a CI bound or an evidence reference fails the gate — proven by a three-case tamper battery in the test suite
- **Advisory only**: never dispatches parameters, never writes optimizer state; the HTML/MD footer carries the consultation-boundary disclaimer

**Use it**

| Surface | How |
|---|---|
| **Console** | Diagnose intent card **优化改善指导** or the Closed-Loop tab's **改善指导** subtab; data folder + optional `objective.json` / `action_log.json` |
| **Agent API** | `POST /api/diagnosis/start { analysisIntent: "improvement-advisory", folderPath }` → `/execute/:runId`; the run lands `advisory/advisory_actions.json` + Chinese HTML/MD |
| **Artifacts** | `advisory/{advisory_actions,objective_resolved,optimizer_seed,charts}.json` · `02_evidence/{dose_response,window_check}.json` · `advisory/improvement_advisory.{html,md}` · `html_selfcheck.json` |
| **Exit semantics** | 0 actionable clean · 1 actionable with degraded legs · 2 `not_actionable` (prescriptions only — an honest terminal state) · 3 input/gate failure |

**What actually happened in the live acceptance** (real paper-machine window, 600 rows, declared mechanism ontology):
- the console API spawned a real `claude` engine run end-to-end (`start → execute`); the platform's required-artifact gate enforced `advisory/advisory_actions.json` + HTML (a run that ended without them was rejected as `failed`), the results library recorded verdict **`advisory_only · 1 action`** and the completion hook deposited **1 improvement finding** into line memory (`paper-machine-observational`, aliased from the demo scene)
- the honest C-grade output was not a bug: the ontology declares `stock_flow → basis_weight +`, while the observed window contradicts that direction — the physics gate refuses to bill a contradicted mechanism as `known` and turns it into a prescription ("supplement the ontology or run a small trial") instead of advice
- after the review fixes (target-direction baseline, mechanism-sign semantics, tamper-seal cross-check) the deterministic core re-ran on the same real data: **`stock_flow decrease` became an actionable B-grade action** — basis weight 80.81 → 80.00 toward the 80±0.4 target, expected gain **1.059 [1.009, 1.109]**, mechanism `known`, gate **81 checks / 0 failures**
- provider note: a third agent re-run was blocked by the execution-provider's 3-hour spend budget (`422 ExceededBudget`) — an environment limit, not a code path; the deterministic artifacts above are produced by the same scripts the agent runs and are gate-verified

**Design guarantees**
- a single erroneous recommendation destroys operator trust — so the A-grade gate never relaxes, A-grade count per report is capped at 3 as a bug sentinel, and "no advice, here is what to measure" is a first-class outcome
- B-grade actions serialize to an **optimizer-loop campaign seed**, so "advice" and "multi-round convergence" hand off without either skill overstepping
- every completed advisory run deposits its actions into **line memory** — as trials confirm or refute them, the next advisory's A-grade becomes more attainable

**Integrated into every main flow (2026-11-16, round 2)** — the advisory is no longer a separate intent only; it is a **built-in step of the three host pipelines**, default-on with an honest opt-out (`00_input/advisory_opt_out` or `--no-advisory`), never blocking the host run:
- **stability-report** — the analyzer auto-runs the deterministic adapter after scoring: `advisory/` artifacts land in the run dir, `stability_report.json.advisory` carries the summary, and the HTML/MD report gains a fully styled 「改善建议与验证计划」 chapter (same design authority as the rest of the page); the delivery gate grew an **S6 advisory check** (projection contract + grade-summary consistency + A≤3 sentinel)
- **deep-diagnosis (9-stage pipeline)** — new **Step 5c** between Judge and Reporter: the agent runs one deterministic command, the Reporter appends the script-authored chapter **verbatim** as the 10th required section (lint L5 enforces the keyword; the final auditor gets a fidelity check; the HTML design system gained `manifest.advisory` + `.adv-*` components + a 9th selfcheck item + a reviewer check `advisory_section_consistency`)
- **DOE analysis** — `analyze.py report` runs the adapter first and §12 renders the advisory; designed runs get a unique evidence leg: **`doe_effect`** — the DOE analyzer's own first-order coefficients (coded→raw units) with their 95% CI count as **randomized-design intervention evidence**, unlocking the A-grade path observational data can never reach (randomization replaces the temporal/confound/regime conditions; the tamper-sealed gate mirrors the same rule)

---

## 🔐 Security & multi-tenant hardening

The console is deployable on a **shared plant network with more than one operator** — identity, ownership
and abuse limits are first-class platform layers, not an afterthought.

| Layer | What it does |
|------|------|
| **Identity** | Session JWT in an **HttpOnly cookie** (JS never touches the credential) or `idd_` API tokens (scrypt-hashed, prefix-visible, revocable, TTL) — one identity model for the console UI and the external API |
| **Ownership (tenancy)** | Every run / log / folder / chat / task row carries `owner_user_id`; a caller sees **their own rows plus nothing** — a foreign or missing resource answers the same 404 (no existence leak); legacy NULL-owner rows are admin-only |
| **RBAC** | `admin` / `user` roles gate destructive management operations; the bootstrap admin is created on first login |
| **Abuse limits** | In-process rate limiters: login 5/min · diagnosis start/execute/tasks 10/min · file upload 20/min — keyed by user, auto-step-aside in dev mode |
| **Transport** | CORS **allowlist** (only the listed Vite dev origins get CORS headers — the old any-origin `*` is retired) + **CSRF same-origin enforcement** on every cookie-authenticated mutation |
| **Path safety** | Every file read/preview/upload resolves through a segment-wise containment guard (`resolveInside`) with **realpath** checks — symlinks, traversal, sibling-prefix tricks and dotfiles are refused; the system database, its WAL/SHM siblings and the JWT secret are never readable or writable |
| **Ops hardening** | FIFO run queue (`max_concurrent_runs`) · **stall watchdog** (a running run that goes silent ≥10 min warns on its own stream) · bounded in-memory registries (TTL + hard caps) · per-run event-stream cap (default 20 000 rows) · bounded snapshot windows · SIGTERM/SIGINT closes every engine child before exit |
| **Error hygiene** | 5xx answers are **generic by design** — the real error and stack stay server-side; provider quota/auth failures surface as classified `provider_error` states instead of looking like platform bugs |

---

## 🎯 Use cases

> If you **have data and need the cause**, this applies. Supply sensor time series or process-parameter records and the system produces a traceable diagnostic conclusion.

<table>
<tr>
<td width="33%" valign="top" align="center">

#### 🏭 Manufacturing process anomalies

<b>Quality defects / yield loss</b><br/>
<sub>film thickness drift · steel plate defects · paper basis-weight fluctuation</sub>

</td>
<td width="33%" valign="top" align="center">

#### ⚙️ Equipment condition diagnosis

<b>Performance degradation / progressive faults</b><br/>
<sub>CNC spindle wear · heat-exchanger fouling · catalyst deactivation</sub>

</td>
<td width="33%" valign="top" align="center">

#### 📈 Process parameter optimization

<b>SPC excursion / correlation analysis</b><br/>
<sub>pressure–thickness association · temperature–viscosity causality · multivariate tradeoffs</sub>

</td>
</tr>
</table>

### Bundled sample data (works out of the box)

| Scenario | Path | Notes |
|------|------|------|
| 🔄 **Paper machine headbox** | `data/paper_machine_headbox/` | classic progressive-scaling case |
| ⚙️ **CNC spindle wear** | `data/eval_cnc_spindle_wear/` | includes ground-truth labels |
| 🔥 **Heat-exchanger fouling** | `data/eval_heat_exchanger_scaling/` | progressive degradation + energy efficiency |
| 🎞 **BOPET film drift** | `data/eval_bopet_film_drift/` | multivariate thickness analysis |
| ⚗️ **Reactor catalyst deactivation** | `data/eval_reactor_catalyst/` | chemical-process diagnosis |
| 🥶 **Cold-rolled steel defects** | `data/eval_steel_cold_rolling/` | metallurgical quality analysis |
| 🧪 **Tennessee Eastman (TEP)** | `data/benchmark/` | international standard chemical benchmark |
| 📊 **Simulated process data** | `data/simulateData/merged_process_inspection.csv` | combined process + inspection dataset |

---

## 🚀 Quick start

> Windows / Linux / macOS — the same one command everywhere. `npm run setup` is idempotent:
> re-running it skips whatever is already in place.

**Prerequisites**:

| Dependency | Version | Verification command |
|------|:----:|----------|
| [Node.js](https://nodejs.org/) | ≥ 18 (22+ recommended) | `node --version` |
| [npm](https://www.npmjs.com/) | ≥ 9 | `npm --version` |
| [Python](https://www.python.org/) | ≥ 3.10 | `python --version` (for the RAG engine / venv) |
| [uv](https://docs.astral.sh/uv/) | recommended | `uv --version` (falls back to pip) |

### One command from clone to running 🛫

```bash
git clone https://github.com/kingdol666/industrial-deep-diagnostic.git
cd industrial-deep-diagnostic
npm run setup
```

`npm run setup` (alias `quickstart`) does **all** of this in order:

1. installs root + backend + frontend dependencies (skipped when already present)
2. bootstraps the Python venv for the RAG engine (`uv` first, pip fallback)
3. initializes the data directory
4. registers the global **`ind-diag`** command (`npm link`)
5. starts backend · frontend · RAG and polls all three health endpoints until green

Then open **http://localhost:5180** → pick a dataset → automatic diagnosis → read the report ✅

<details>
<summary><b>⚡ Prefer to drive the CLI yourself?</b></summary>

```bash
npm run setup -- --no-start     # initialize without starting services
ind-diag start --all --detach   # start backend 3210 + frontend 5180 + RAG 8764
ind-diag status                 # all three services should be healthy
ind-diag stop --all             # stop everything
```

> ⚠️ Use `--detach` with the CLI. Foreground mode blocks and after 120 seconds reports
> `FATAL: Service manager timeout` — the services have actually started, but the command never
> returns, which is easily mistaken for a failure. Logs: `.runtime/backend.log`, `.runtime/frontend.log`, `.runtime/rag.log`.
>
> Starting the services does **not** require model credentials. **Running a diagnosis** does — the
> selected engine's CLI must be signed in (the default is OMP; switch engines in the sidebar dropdown,
> or configure `ANTHROPIC_API_KEY` / `DEEPSEEK_API_KEY` per `.env.example`).

</details>

### Service ports at a glance

| Service | Port | Stack | Purpose |
|:----:|:----:|--------|------|
| 🟢 **Backend** | `3210` | Express.js + SQLite (WAL) + WebSocket | REST API · diagnosis orchestration · real-time push |
| 🟢 **Frontend** | `5180` | Vue 3 + Vite + SSE | Web console · data upload · live monitoring |
| 🟢 **RAG engine** | `8764` | FastAPI + ChromaDB | vector retrieval · domain knowledge augmentation |

<details>
<summary><b>🔍 Verify the services started</b></summary>

```bash
ind-diag status                            # service status
curl http://localhost:3210/api/health      # backend health (expect 200)
curl -I http://localhost:5180              # frontend reachable
curl -I http://localhost:8764/docs         # RAG engine docs
```

</details>

<details>
<summary><b>⚡ Run one diagnosis from the CLI, without the frontend</b></summary>

```bash
node .claude/skills/industrial-analysis-auto/scripts/setup.mjs \
  --name my-diagnosis --base-dir ./workspace/diagnostic-runs

# Output: workspace/diagnostic-runs/<timestamp>_my-diagnosis/
# ├── report.md                    ← Chinese diagnostic report
# ├── diagnostic-report.html       ← HTML visualization
# └── optimizer.md                 ← physical audit verdict
```

</details>

---

## 🖥 Architecture

### The 9-stage diagnostic pipeline

```mermaid
flowchart TD
    IN([Raw industrial data<br/>CSV · XLSX · JSON · TSV · Markdown tables]) --> S01

    S01["<b>Step 0–1 · Setup &amp; inspect</b><br/>main-agent<br/><i>run_manifest · input_manifest · user_context</i>"]
    S01 --> CP1{{"CP-1<br/>input manifest complete"}}
    CP1 --> S2

    S2["<b>Step 2 · Domain context</b><br/>🧑‍🔬 context-builder<br/><i>ontology.json · RAG deep understanding</i>"]
    S2 --> CP2{{"CP-2 · ontology schema valid<br/>CP-3 · clarification AUTO_RESOLVED"}}
    CP2 --> S3

    S3["<b>Step 3 · Statistics &amp; visualization</b><br/>👷 data-processor<br/><i>data_analysis_conclusion · 9+ figures</i><br/>└ <b>Step 3.5</b> 🔍 vlm-visual-analyzer (vision model reads charts)"]
    S3 --> CP4{{"CP-4<br/>conclusion + figures &gt; 0"}}
    CP4 --> S4

    S4["<b>Step 4 · Root-cause diagnosis</b><br/>👷 diagnostician<br/><i>diagnosis · evidence · confidence · reasoning_chain</i><br/>hypothesize → score discriminability → eliminate"]
    S4 --> CP5{{"CP-5<br/>4 diagnostic artifacts schema-valid"}}
    CP5 --> P5

    P5["<b>Step 5a ∥ 5b · the only parallel stage</b><br/>⚖️ judge (10-criterion score)<br/>🔍 report-reviewer (physical pre-audit)"]
    P5 --> CP6{{"CP-6<br/>score ≥ 90 and no FATAL"}}
    CP6 -->|fail| REPAIR

    REPAIR["🔁 <b>Repair loop</b><br/>judge &lt; 90 → rerun diagnostician (≤3)<br/>reviewer fail → D→J→R→R (≤2 cycles)<br/><b>global cap 5 rediagnoses</b> · 3rd attempt at one problem → COMPETING_SET, confidence ≤ 50"]
    REPAIR --> S4

    CP6 -->|pass| S6
    S6["<b>Step 6 · Report</b><br/>👷 reporter<br/><i>report.md · run_summary.json</i>"]
    S6 --> CP7{{"CP-7<br/>report + summary present"}}
    CP7 --> S7

    S7["<b>Step 7 · Physical final audit</b><br/>🔍 report-reviewer<br/><i>optimizer.md</i>"]
    S7 --> CP8{{"CP-8<br/>ENDORSED ?"}}
    CP8 -->|not endorsed| REPAIR2["🔁 audit repair loop"]
    REPAIR2 --> S7
    CP8 -->|ENDORSED| S89

    S89["<b>Step 8 → 8.5 → 9 · automatic finalize</b><br/>🎨 html-visualizer → 🔍 html-reviewer → main-agent<br/><i>diagnostic-report.html · evidence_closure_report</i>"]
    S89 --> CP9{{"CP-9 · HTML ≥ 5KB and review passed"}}
    CP9 --> OUT([Traceable report<br/>+ interactive HTML visualization])

    classDef gate fill:#2a1f0a,stroke:#e8a33d,stroke-width:1px,color:#f4b65a
    classDef repair fill:#2a1410,stroke:#d45d3d,stroke-width:1px,color:#f0a08a
    classDef io fill:#14150f,stroke:#8a8676,color:#ede8d8
    class CP1,CP2,CP4,CP5,CP6,CP7,CP8,CP9 gate
    class REPAIR,REPAIR2 repair
    class IN,OUT io
```

> **Step 5a/5b is the only parallel stage in the pipeline** — quality scoring and physical pre-audit do not depend on each other.
> **After CP-8 passes, Steps 8→8.5→9 run back to back automatically** with no prompt; only a pre-existing `00_input/html_opt_out` skips the HTML build.

### Runtime architecture

```mermaid
flowchart LR
    subgraph CLIENT["🖥 Operator"]
        UI["Vue 3 console<br/>:5180"]
    end

    subgraph BACKEND["⚙️ Backend · Express :3210"]
        API["REST API<br/>routes / auth / upload"]
        ORCH["Diagnosis orchestrator<br/>ENGINES dispatch table"]
        BUS["Event bus"]
        WS["WebSocket / SSE<br/>real-time push"]
        DB[("SQLite · WAL<br/>run ledger")]
    end

    subgraph ENGINES["🔌 14 execution engines"]
        E1["claude · Claude Code"]
        E2["omp · OMP Engine ★default"]
        E3["codex / dsh / gemini<br/>opencode / copilot / …"]
        E4["mock · in-process scripted engine<br/>CI and smoke tests"]
    end

    subgraph RAG["📚 RAG engine :8764"]
        VEC[("ChromaDB<br/>vector store")]
        SCORE["5-dimensional scoring"]
    end

    subgraph STORE["💾 Assets"]
        ONTO[("Ontology asset library<br/>data/ontology_store")]
        RUNS[("Diagnostic runs<br/>workspace/diagnostic-runs")]
        RES[("Results library<br/>analysis_results · auto summaries")]
    end

    UI <-->|HTTP| API
    UI <-->|WS / SSE| WS
    API --> ORCH
    API <-->|results index / detail / categories| RES
    ORCH --> DB
    ORCH --> BUS
    BUS --> WS
    ORCH --> ENGINES
    ORCH -->|retrieve / score / inject| RAG
    ORCH --> ONTO
    ORCH --> RUNS
    ORCH -->|completion hook · UPSERT| RES
    RAG -.->|automatic degradation when down:<br/>parameter_to_physics + web search| ORCH
    ONTO -.->|fingerprint hit → reuse<br/>ontology build 15.6 min → ≤0.5 min| ORCH

    classDef def fill:#2a1f0a,stroke:#e8a33d,color:#f4b65a
    class E2 def
```

### How a real diagnosis was derived

Every number below comes from a **real run in this repository**, `202609141845547_bench_tep_d01_ac_feed_ratio` (Tennessee Eastman benchmark, A/C feed-ratio disturbance):

| Step | Finding |
|:----:|------|
| 1️⃣ **Data inspection** | 960 samples × 52 channels; from sample 160 the A feed valve `XMV_3` stepped **24.6% → 74.8%** |
| 2️⃣ **Statistical validation** | A feed flow `XMEAS_1` rose **+204.8%** in step (0.2494 → 0.7601 kscmh, **18.7σ**); mixed feed `XMEAS_4` fell −5.9% |
| 3️⃣ **Physical mechanism** | Rising light-component vapour load raised pressure via `PV=nRT` in the constant-volume loop: reactor **+6.5 kPa** / separator **+6.3 kPa** / stripper **+6.7 kPa** |
| 4️⃣ **Eliminating competitors** | 5 competing hypotheses eliminated (elimination confidence **90–92**): feed temperature, cooling water, agitation, composition-analyser drift, catalyst activity |
| 5️⃣ **Root-cause conclusion** | Feed-ratio reconfiguration disturbance — **`DETERMINED`**, confidence **88/100 (HIGH)** |
| 6️⃣ **Audit chain** | Judge 10-criterion score **93 PASS** (round 1, no repair) · physical final audit **ENDORSED**, physical-match rating **10/10** |
| 7️⃣ **Honest boundary** | Open questions logged explicitly: whether `XMV_3` moved *on command* needs the DCS setpoint history; the online A/C composition of stream 4 is missing, so the +11.7% feed ratio is labelled `derived` |

> Every conclusion carries an **evidence level (L1–L7)** and its reasoning chain is traceable down to individual data rows.

<details>
<summary><b>⚠️ Expand: what does it say when the data cannot decide?</b></summary>
<br/>

Case `202609141511399_bench_skab_valve1_1` (SKAB water-circulation rig, closed-loop anomaly, n=1145 @ 1 Hz):

- The flow operating point underwent a real discrete migration in the second half of the window: main level **32 → 31/30 L/min**, half-window mean −2.87%;
- That shift is **500–1000× the float noise** (±0.002) — three orders of magnitude — confirming a genuine process event rather than measurement jitter;
- The decisive physical discriminator: **flow dropped but post-pump pressure did not** (0.05930 → 0.08962 bar, direction upward). That "Q↓ with flat/rising P" signature supports **increased hydraulic resistance** and is *opposite* to **pump head degradation**;
- But **valve opening** and **pump duty/speed command** — the two decisive channels — were **never measured**, so "increased resistance (H1)" and "control command turndown (H3)" are inseparable in this dataset.

**What the system answered**: `COMPETING_SET{H1, H3}`, confidence **65/100 (MEDIUM)**.

That 65 is **not caution — it is the protocol's hard ceiling**. H1 scored **69** on the five-factor assessment and was force-capped to 65 precisely because it cannot be separated from H3.
Three alternative explanations were closed by independent evidence at elimination confidences of **92 / 93 / 95**.

**Minimum discriminating set**: pull the SCADA/DCS **valve-opening feedback** *or* the **pump duty-command log** — either one collapses the competing set into a single root cause.

> This is the most essential difference between this system and an AI that merely *sounds* clever: it would rather say "I don't know yet" than hand you a fabricated answer.

</details>

### 📊 Current benchmark standing (2026-09-18 rerun)

Rerun with the four-step pipeline above; every number is re-derived from on-disk artifacts
(`results/benchmark/metrics.json`, report: `results/benchmark/benchmark_report_en.md`).

| Metric | Result |
|------|------|
| Scenarios | **12** — 9 fault + 3 anomaly-free controls (TEP · SKAB · IndPenSim) |
| Pipeline finalization | **12/12 `PASS`** · reproducibility gate **`REPRODUCIBLE`** |
| Top-1 exact root cause | **4/9** (44.4%, Wilson 95% CI 18.9–73.3) |
| Top-k (mechanism-family level) | **9/9** — every fault scenario's correct family identified |
| Calibrated confidence | 8/9 · **zero overconfident** verdicts |
| Controls (no fault present) | **3/3 pass — zero false alarms** |
| Mean rubric (R1–R7, artifact-derived) | **94.6 / 100** |
| Suite determinism | 45 baseline runs · deterministic arms **byte-identical** |

> Honest reading: Top-1 44.4% means the pipeline pins the *exact* fault on four of nine scenarios;
> on the remaining five it names the correct mechanism family but reports `COMPETING_SET` with
> protocol-capped confidence instead of guessing — that is the designed behaviour, and the
> zero-false-alarm controls are the number we protect hardest.

---

## 🧪 Diagnosis benchmark — 12 scenarios, four-step test pipeline

The benchmark evaluates **one complete diagnosis run**, not per-sample labels: 12 scenarios
(9 fault + 3 anomaly-free control) drawn from TEP, SKAB and IndPenSim, scored by an independent
grader that compares the pipeline's agent-authored artifacts against isolated ground truth.

```bash
node scripts/benchmark/run-benchmark-pipeline.mjs            # all four steps
node scripts/benchmark/run-benchmark-pipeline.mjs --step 3   # a single step (1|2|3|4)
```

| Step | What it runs | Result |
|:--|:--|:--|
| **1** Pipeline diagnosis | Real `industrial-analysis-auto` Steps 2-9 per scenario → truth-compared grading → reproducibility gate | 12/12 finalize `PASS`, gate `REPRODUCIBLE` |
| **2** LLM-replication baseline | The Nuxt replication suite on the **same** data (classic PCA / FaultExplainer protocol / same-model bare LLM) + a byte-level determinism diff | 45 runs, deterministic arms byte-identical |
| **3** Random re-test | One scenario drawn **uniformly at random** with a recorded seed, then a structured mechanism-signature consistency audit | within-era verdict agreement, `divergent = 0` |
| **4** English report | Benchmark-standard Markdown + HTML derived entirely from on-disk artifacts | `results/benchmark/benchmark_report_en.{md,html}` |

An incomplete stage exits non-zero and prints an explicit **EXECUTION CONTRACT** naming what an
agent must still do — a script verifies and scores, it never authors pipeline artifacts. The
re-tested scenario is never hand-picked: `select-retest-case.mjs` records the RNG seed, the uniform
draw value and the resulting index so the draw is both verifiable and replayable.

- Runbook (agent-executable): [`docs/benchmark/benchmark-pipeline-runbook.md`](docs/benchmark/benchmark-pipeline-runbook.md)
- Design, execution guide, reproduction guide: [`docs/benchmark/`](docs/benchmark/)
- Benchmark-standard report (English): `results/benchmark/benchmark_report_en.md`

---

## 🧩 Skills & agents

### 29 standardized skills

`.claude/skills/<name>/` is the **single skill source** (discovered by OMP through the `claude` provider at priority 80, and simultaneously serving native Claude Code discovery). `scripts/`, `schemas/`, `references/`, `resources/` and `templates/` all live together under it.

<details>
<summary><b>Expand the full skill list</b></summary>

| Skill | Owning agent | Core output | Gate |
|-------|------------|----------|:----:|
| `industrial-analysis-auto` | main-agent | fully automated orchestrator | all CPs |
| `industrial-data-preprocessor` | — | adaptive multi-format preprocessing | — |
| `industrial-ontology-builder` | context-builder | `ontology.json` · RAG deep understanding | CP-2, CP-3 |
| `industrial-data-processor` | data-processor | `data_analysis_conclusion.json` · 9+ PNG | CP-4 |
| `industrial-diagnostician` | diagnostician | 4 diagnostic JSONs (diagnosis/evidence/confidence/reasoning_chain) | CP-5 |
| `industrial-judge` | judge | `judge_feedback.json` (10-criterion score) | CP-6 |
| `industrial-physical-auditor` | report-reviewer | `optimizer.md` (dual-mode audit) | CP-6, CP-8 |
| `industrial-reporter` | reporter | `report.md` · `run_summary.json` | CP-7 |
| `industrial-html-visualizer` | html-visualizer | `diagnostic-report.html` (ECharts + Three.js) | CP-9 |
| `industrial-html-reviewer` | html-reviewer | `html_review.json` | — |
| `industrial-physics-bridge` | physics-bridge | physics–data bridge | — |
| `industrial-deep-analysis` | deep-analyst | E1–E4 coverage matrix | — |
| `industrial-analysis-enhance-auto` | enhance-orchestrator | E0-E8 enhancement orchestration | — |
| `industrial-enhanced-html-visualizer` | enhanced-visualizer | enhanced HTML | — |
| `industrial-enhanced-html-reviewer` | enhanced-html-reviewer | enhanced HTML review | — |
| `industrial-doe-analyzer` | doe-analyst | DOE / observational analysis + `recommendations.json` | — |
| `industrial-doe-orchestrator` | — | DOE order & gates (prepare → brief → plan → analyzer → consistency → next design) | — |
| `industrial-line-stability-report` | — | stability score/grade + Chinese HTML/MD report | — |
| `industrial-sentinel` | — | watch / fast-screen `alert.json` + quick-screen HTML | — |
| `industrial-tuning-memory` | — | tuning experience / action attribution `recommendation.json` | — |
| `industrial-optimizer-loop` | optimizer-pilot | campaign state + next design (never dispatches setpoints) | — |
| `industrial-improvement-advisor` | improvement-advisor | graded A/B/C improvement actions + prescriptions + Chinese HTML advisory (three-gate evidence, never dispatches) | — |
| `industrial-auto-router` | — | Auto-mode dispatcher skill: deterministic question + data-profile router → `auto_route_decision.json`, then executes the selected specialist skill's protocol | auto-router gate |
| `industrial-watch-dispatch` | — | thin unattended contract: protocol W (watch quick-screen) + protocol D (dispatched re-diagnosis), no-ask discipline; routing stays backend-deterministic | — |
| `industrial-hetero-preprocessor` | — | E-1H heterogeneous-data preprocessing stage | — |
| `industrial-case-recall` | — | prior-case recall: every completed analysis becomes a compressed case card in the line library; before any report it finds similar past analyses + each problem's recurrence timeline (孤例 / 再现 / 反复出现) and emits a verbatim chapter | host gates |
| `rag-knowledge-builder` | — | domain knowledge graph | — |
| `diagnostic-html-visualizer` | — | HTML design system | — |
| `darwin-skill` | — | skill fitness evolution assessment | — |

</details>

### 17 dedicated agents

| Agent | Persona | Core output |
|-------|---------|---------|
| `context-builder` | Professor Wang · Failure Analysis | ontology + physical principles |
| `data-processor` | Engineer Zhang · Process Analysis | statistics + charts + handoff |
| `vlm-visual-analyzer` | Veteran Sun · Visual Inspection | chart-based visual evidence (the only `model: vision` agent) |
| `diagnostician` | Chief Engineer Liu · Root-Cause Diagnosis | competing hypotheses + reasoning chain |
| `judge` | Director Chen · Quality Audit | 10-criterion scoring gate |
| `report-reviewer` | Auditor Sun · Physical Audit | physical-truth audit |
| `reporter` | Engineer Zhou · Technical Reporting | pyramid-structure report |
| `html-visualizer` | Engineer Lin · HMI Visualization | ECharts + Three.js |
| `html-reviewer` | Reviewer Zhao · Page Review | HTML usability review |
| `deep-analyst` | Deep Analysis Engine | E1–E4 coverage + conditions + tradeoffs |
| `physics-bridge` | Physics Mechanism Bridge | five physical verifications + mechanism chain |
| `enhance-orchestrator` | Enhancement Pipeline Orchestration | fully automated E0-E8 enhancement |
| `enhanced-visualizer` | Enhanced Frontend | enhanced ECharts HTML |
| `enhanced-html-reviewer` | Enhanced Review | enhanced HTML review |
| `doe-analyst` | Engineer Qin · DOE & Process Data Analysis | deterministic effect/correlation/stability analysis + recommendations |
| `optimizer-pilot` | 骆工 · Closed-loop Optimization Pilot | campaign rounds interpretation + Chinese optimization report (script-authored numbers only) |
| `improvement-advisor` | 顾工 · Improvement Advisory | graded A/B/C improvement actions + prescriptions + Chinese HTML advisory (three-gate evidence, interpretation only) |

> The nine analysis intents (including Auto routing) are dispatched as real agent runs; the specialist skills above are standalone and are **not** pipeline stages.

---

## ✅ The 9 quality gates

| CP | Position | Validation | On failure |
|:--:|:----:|----------|:--------:|
| **1** | 1→2 | `input_manifest` + `user_context` exist | back to Step 0 |
| **2** | 2→2.5 | `ontology.json` ≥ 1KB and schema-valid | rerun ontology build |
| **3** | 2.5→3 | `clarification_status: AUTO_RESOLVED` | guide to resolution |
| **4** | 3→4 | `data_analysis_conclusion.json` + figures > 0 | rerun data processor |
| **5** | 4→5 | all 4 diagnostic JSONs schema-valid | rerun diagnostician (≤3) |
| **6** | 5→6 | Judge ≥ 90 and pre-audit has no FATAL | repair loop (best of 3) |
| **7** | 6→7 | `report.md` + `run_summary.json` | rerun reporter |
| **8** | 7→8 | `optimizer.md` contains `ENDORSED` | audit repair loop |
| **9** | 8→8.5 | HTML ≥ 5KB and review verdict = pass | rerun visualizer |

---

## 🔬 Evidence grading

| Level | Source | Confidence weight |
|:----:|------|:--------:|
| **L1** | direct measurements | 🟢 highest |
| **L2** | user documents (SOP / manuals) | 🟢 high |
| **L3** | statistical analysis (incl. validation reports) | 🟡 medium-high |
| **L4** | chart-based visual evidence (VLM) | 🟡 medium |
| **L5** | domain knowledge / process logic | 🟡 medium |
| **L6** | external web references | 🔴 low |
| **L7** | unsupported assumptions | ⚫ lowest |

> **Iron rule: a conclusion is bounded by its lowest evidence level.** An L4 chart observation can never support an L1-grade assertion.

### Anti-spurious-correlation pipeline

| Version | Detection capability | Method |
|:----:|----------|------|
| **v6.4** | lag-compensated CCF | cross-correlation finds the optimal lag, avoiding spurious synchrony |
| **v6.5** | steady-state filtering | three fused algorithms detect steady / transition / startup-shutdown segments |
| **v6.6** | batch integrity | `batch_id` uniqueness validation prevents cross-batch confusion |
| **v6.7** | leave-one-out leverage check | any \|r\| ≥ 0.3 must pass leave-one-out |

**Four anti-speculation conditions** (all required): temporal precedence + statistical significance + physical mechanism + no contradiction.

**Confidence caps**: `COMPETING_SET` indistinguishable ≤ 65; oscillation scenarios ≤ 50.

---

## 🔌 API reference

Every API is served by the Express backend (`:3210`); the frontend calls it through the Vite `/api` proxy.

<details>
<summary><b>Health check</b></summary>

```http
GET /api/health
```

```json
{
  "status": "ok",
  "timestamp": "2026-09-15T04:09:32.258Z",
  "uptime": 841.89,
  "memory": { "rss": "66MB", "heapUsed": "13MB", "heapTotal": "16MB" },
  "checks": { "database": { "status": "ok" }, "activeRuns": 0 }
}
```

</details>

### Core endpoints

| Category | Endpoint | Method | Purpose |
|------|------|:----:|------|
| **Files** | `/api/files/data` | GET | list data files |
| | `/api/files/data/folder` | POST | create a folder |
| | `/api/files/data/file/:path` | GET | read file contents |
| | `/api/files/workspace` | GET | list diagnostic runs |
| | `/api/files/workspace/report/:name` | GET | fetch a diagnostic report |
| **Diagnosis** | `/api/diagnosis/start` | POST | start a diagnosis (`harness` / `ontologyMode` / `enhancement` optional) |
| | `/api/diagnosis/execute/:runId` | POST | execute the diagnosis |
| | `/api/diagnosis/status/:runId` | GET | query run status |
| | `/api/diagnosis/snapshot/:runId?events_limit=N` | GET | bounded event snapshot: newest N (default 2000, max 10000) + `events_total` / `events_truncated` |
| | `/api/diagnosis/stop/:runId` | POST | stop a run |
| | `/api/diagnosis/list` | GET | list all runs |
| | `/api/diagnosis/stream/:runId` | GET | SSE event stream |
| | `/api/diagnosis/enhance/:runId` | POST | **one-click deep enhancement (E0-E8)** |
| **Ontology assets** | `/api/ontology/assets` | GET | asset-library registry (scene / version / fingerprint) |
| | `/api/ontology/assets/:scene/:version` | GET | read one ontology asset |
| | `/api/ontology/assets/:scene/:version/graph` | GET | ontology graph projection |
| **Chat** | `/api/diagnosis/chat/:runId` | POST | continue a run: 200 `mode=session|rebuild`; 404 only if missing; 409 `CHAT_TURN_BUSY` / `RESUME_UNSUPPORTED` |
| | `/api/diagnosis/session-map/:runId` | GET | run ↔ session audit (`resumable`, `harness_matches_session`) |
| | `/api/diagnosis/hitl/:hitlId` | POST | human approval |
| | `/api/chat/start` | POST | start a chat session (`harness` optional) |
| | `/api/chat/stream/:chatId` | GET | SSE chat stream |
| **Engines** | `/api/harness` | GET | engine registry (14 engines) |
| | `/api/harness/availability` | GET | per-engine availability, default engine, last `provider_error` |
| **Results library** | `/api/results` | GET | flat result index (`q/intent/category_id/tag/scene/harness/min_score/sort/limit/offset/brief`) |
| | `/api/results/:resultId` | GET | detail: `summary_json` (traceable key numbers), metadata, `report_md`, HTML/artifact URLs |
| | `/api/results/:resultId` | PATCH | edit user fields: `description` / `tags` / `title` / `category_id` (summary read-only) |
| | `/api/results/categories` | GET/POST | categories with per-caller result counts · create (409 on duplicates) |
| | `/api/results/categories/:id` | PATCH/DELETE | rename · delete (clears refs, never deletes results) |
| | `/api/results/categories/:id/results` | GET | **per-category description view** — every result's description |
| **Line memory** | `/api/line-memory/lines` | GET | per-line memory index: findings/consensus/candidate/competing stats + latest state |
| | `/api/line-memory/lines/:key` | GET | line detail: consensus entries (grade / independent count / directions / provenance) + proposals |
| | `/api/line-memory/lines/:key/findings` | GET | raw findings (paged, filterable by subject / claim_type) |
| | `/api/line-memory/lines/:key/ontology` | GET | ontology version chains for the line's scenes |
| | `/api/line-memory/lines/:key/refute` | POST | manual refutation (audited, overrides the computed grade) |
| | `/api/line-memory/lines/:key/merge` | POST | merge a sibling scene-line into this line (alias bridging) |
| | `/api/line-memory/proposals/:id/approve` | POST | approve a pending proposal (removal / corroborated correction) |

### External integration API (`/api/external/v1`)

| Endpoint | Method | Purpose |
|---|:--:|---|
| `/capabilities` | GET | 9 intents + 14 harnesses with `session_resume` / `supported_intents` + `results_index` |
| `/analyze` | POST | launch an analysis (harness + intent) → `task_id` / `run_id` |
| `/analyze/:runId` | GET | unified result: status, score/verdict, artifact manifest, MD + HTML |
| `/chat` | POST | continue a run (`mode: session` or `rebuild`) |
| `/tasks/:taskId/result` | GET | stable terminal result snapshot |
| `/results` | GET | results library — flat summary index (`q/intent/tag/scene/harness/min_score/sort/limit/offset/brief`), auto-summary at completion, `display_text = description ‖ summary` |
| `/results/:resultId` | GET | full detail: `summary_json` (auditable key numbers + sources), metadata (report/artifacts/fingerprint), `report_md`, HTML file URLs |
| `/results/:resultId` | PATCH | edit user fields only: `description` / `tags` / `title` / `category_id` (summary is read-only) |
| `/results/categories` | GET/POST | list categories with per-caller result counts · create (`name`; 409 on duplicate) |
| `/results/categories/:id` | PATCH/DELETE | rename · delete (clears result refs, never deletes results) |
| `/results/categories/:id/results` | GET | the per-category description view — every result's `description` (falls back to `display_text`) |

### WebSocket real-time push

```
ws://localhost:3210/ws
```

Streams run progress, logs and events in real time. The server sends `{type:"ping"}` every 30s; clients MUST reply `{type:"pong"}` within 60s or the socket is terminated. Subscribe with `{type:"subscribe_run", runId}`. Snapshot events follow the same bounded-window semantics as REST.

---

## 🔧 Configuration

Precedence: `environment variables` > `config/local.yaml` > `config/default.yaml`

<details>
<summary><b>📄 Key settings in config/default.yaml</b></summary>

```yaml
server:
  port: 3210                       # backend port
  body_limit: "10mb"

frontend:
  port: 5180                       # frontend port
  backend_url: "http://localhost:3210"
  ws_url: "ws://localhost:3210"

database:
  path: "data/diagnostic.db"
  journal_mode: "WAL"              # WAL improves concurrency

claude:
  model: "claude-opus-4-7"         # core model
  max_turns: 200                   # max turns per diagnosis
  timeout_minutes: 120

diagnosis:
  default_language: "zh"           # zh | en
  interaction_mode: "auto"         # auto | interactive | minimal
  chat_turn_idle_timeout_minutes: 10   # silent chat turn → terminate, keep the session

data:
  upload:
    max_file_size_mb: 500          # per-file limit
    max_files: 50
  retention_days: 90               # expire old run workspaces
  purge_deleted_after_days: 30     # purge soft-deleted runs
  event_stream_max_rows_per_run: 20000   # per-run event-log cap (0 disables)

pipeline:
  max_judge_repair: 3              # Judge repair limit
  max_reviewer_cycles: 2           # audit cycle limit
  global_rediagnosis_cap: 5        # global rediagnosis limit
```

</details>

### Environment variable overrides

| Variable | Maps to config | Notes |
|------|---------|------|
| `SERVER_PORT` | `server.port` | backend port |
| `CLAUDE_MODEL` | `claude.model` | Claude model ID |
| `DATA_DIR` | `data.dir` | data directory |
| `DIAGNOSIS_DEFAULT_LANGUAGE` | `diagnosis.default_language` | output language |
| `DIAGNOSIS_INTERACTION_MODE` | `diagnosis.interaction_mode` | interaction mode |
| `ANTHROPIC_API_KEY` | — | Claude API key |
| `DEEPSEEK_API_KEY` | — | DeepSeek Harness engine key |

### Interaction modes

| Mode | Behaviour | Best for |
|------|------|----------|
| `auto` | fully automatic, zero intervention | batch analysis, production |
| `interactive` | waits for confirmation at key decision points | fine-grained control, research |
| `minimal` | only essential questions | quick validation |

---

## 🐳 Docker deployment

```bash
docker compose up -d          # build and start in the background
docker compose logs -f        # view logs
docker compose down           # stop
```

<details>
<summary><b>Data persistence and multi-architecture support</b></summary>

```yaml
volumes:
  - ./data:/app/data                                # data files
  - ./workspace:/app/workspace                      # diagnostic output
  - ./config/local.yaml:/app/config/local.yaml:ro   # local config
```

| Architecture | Status | Notes |
|------|:----:|------|
| `linux/amd64` | ✅ | standard x86_64 servers |
| `linux/arm64` | ✅ | Apple Silicon / ARM servers |
| `windows/amd64` | ✅ | WSL2 environments |

> The Dockerfile is based on `node:22-alpine`, uses a multi-stage build and keeps the image small.

</details>

---

## 🗂 Project structure

```text
industrial-deep-diagnostic/
├── commands/                       # CLI and service management
│   ├── cli.mjs                    # unified CLI entry point (ind-diag)
│   ├── service-manager.mjs        # service lifecycle management
│   └── cross-platform.mjs         # cross-platform utility library
│
├── app/
│   ├── backend/                   # Express backend (:3210)
│   │   └── src/
│   │       ├── index.mjs          # service entry point
│   │       ├── routes/            # REST routes
│   │       ├── services/          # business logic (incl. ENGINES dispatch table)
│   │       ├── harness/           # HARNESS_DEFS: 12 engines + claude/omp in registry = 14
│   │       ├── engine/            # diagnostic engine
│   │       ├── transport/         # WebSocket
│   │       └── db/                # SQLite (WAL)
│   │
│   └── frontend/                  # Vue 3 + Vite frontend (:5180)
│       └── src/
│           ├── App.vue            # main view
│           ├── styles/global.css  # design system (Precision Instrument)
│           ├── components/        # UI components
│           ├── i18n/              # zh / en locales
│           └── stores/            # state management
│
├── .claude/skills/                # 29 skill implementations (single source)
│   ├── industrial-analysis-auto/  # fully automated orchestrator
│   ├── industrial-data-processor/ # statistical analysis
│   ├── industrial-diagnostician/  # competing-hypothesis diagnosis
│   └── ...                        # scripts / schemas / resources
│
├── .omp/agents/                   # 17 OMP agent definitions
│   ├── context-builder.md
│   ├── diagnostician.md
│   └── ...
│
├── rag-retrieval-engine/          # RAG retrieval microservice (:8764)
│   ├── server.py                  # FastAPI entry point
│   └── engine/                    # retrieval / scoring / injection engines
│
├── config/                        # default.yaml · loader.mjs · local.yaml
├── data/                          # sample data · ontology asset library
├── workspace/diagnostic-runs/     # diagnostic run output
├── scripts/                       # repo tooling (screenshots, design-token scan)
├── docs/                          # documentation · architecture · screenshots
├── Dockerfile · docker-compose.yml
└── package.json
```

### Output layout of a single diagnosis

```text
workspace/diagnostic-runs/<timestamp>_<scene>/
├── 00_input/          # input data + user context
├── 01_ontology/       # domain ontology (incl. RAG deep understanding)
├── 02_processed/      # cleaning / validation / features / anomaly reports
├── 03_figures/        # visualization charts + VLM analysis
├── 04_diagnostics/    # diagnosis / evidence / confidence / reasoning chain
├── 05_review/         # Judge review + HTML review
├── report.md          # final Chinese report
├── diagnostic-report.html
├── optimizer.md       # physical audit verdict (ENDORSED / CONDITIONAL / REJECTED)
└── .pipeline_events.jsonl   # pipeline event log (proof of execution)
```

> **Proof of execution**: a run counts as fully executed only once its `.pipeline_events.jsonl` passes `pipeline-log-check.mjs`.

---

## 🐛 Troubleshooting

<details>
<summary><b>❌ "ind-diag: command not found"</b></summary>

```bash
npm run setup                  # (re)registers the global command automatically
npm link                       # or register manually
node commands/cli.mjs status   # or use the full path without registering
```

</details>

<details>
<summary><b>❌ Port already in use (EADDRINUSE :3210 / :5180 / :8764)</b></summary>

```powershell
# Windows
netstat -ano | findstr :3210
taskkill /F /PID <PID>
```

```bash
# Linux / macOS
lsof -ti :3210 | xargs kill -9
```

</details>

<details>
<summary><b>❌ The command hangs, or reports "FATAL: Service manager timeout"</b></summary>

Cause: foreground mode was used (no `--detach`). The services may already be running — confirm with `ind-diag status` — but the CLI times out waiting in the foreground.

```bash
ind-diag stop --all
ind-diag start --all --detach
```

</details>

<details>
<summary><b>❌ RAG engine fails to start (Python / venv)</b></summary>

```bash
python --version                      # confirm ≥ 3.10
uv --version || pip --version         # either one is enough
# slow network: install from a mirror
export UV_INDEX_URL=https://mirrors.tuna.tsinghua.edu.cn/pypi/web/simple
uv sync --directory rag-retrieval-engine
ind-diag restart --all --detach
```

Still failing? Check `.runtime/rag.log`.

</details>

<details>
<summary><b>❌ Services are up but a diagnosis cannot be started</b></summary>

The pipeline is driven by the selected execution engine, whose CLI must be signed in:

```bash
claude --version              # or omp --version / codex --version
cp .env.example .env          # then fill in the matching API key
```

You can also switch to an installed engine in the sidebar — engines that are not installed are greyed out and marked "offline".

</details>

<details>
<summary><b>❌ The frontend page is blank</b></summary>

```bash
curl http://localhost:3210/api/health     # confirm the backend is up
cd app/frontend && npx vite build         # rebuild
rm -rf app/frontend/node_modules/.vite    # clear the Vite cache
```

</details>

<details>
<summary><b>❌ No report is produced / the pipeline is stuck</b></summary>

```bash
cat workspace/diagnostic-runs/<run>/.pipeline_events.jsonl      # inspect the event log
node .claude/skills/industrial-analysis-auto/scripts/pipeline-log-check.mjs \
  workspace/diagnostic-runs/<run>                               # validate pipeline integrity
ls -la workspace/diagnostic-runs/<run>/                         # inspect each stage's artifacts
```

</details>

<details>
<summary><b>❌ A chat reply is empty and the log says "provider"</b></summary>

The engine's LLM provider rejected the turn (quota / 429 / auth). The run now classifies it:
`GET /api/harness/availability` exposes `provider_error` per engine, and the event stream carries a
`system:notice` with `provider_error=provider_quota|provider_rate_limit|provider_auth|provider_unavailable`.
Top up or switch the provider key; the session stays resumable.

</details>

<details>
<summary><b>❌ A very large run looks truncated or opens slowly</b></summary>

Snapshots are windowed by design: `GET /api/diagnosis/snapshot/:runId?events_limit=N` returns the
newest N events (default 2,000, max 10,000) plus `events_total` / `events_truncated`. The run header
shows `shown/total` when truncated. Full event rows stay in `diagnosis_event_stream`, capped per run
by `data.event_stream_max_rows_per_run` (default 20,000). Reports/HTML artifacts are never truncated.

</details>

---

## 🧪 Verified, not claimed

Every release-quality claim traces to a repeatable check, not to a paragraph of prose.

| Verification | Scope | Result | Evidence |
|------|------|------|------|
| Backend test suite | routes · services · engine adapters · HTTP e2e (fake CLI / fake ACP / codex app-server) — incl. tenancy isolation, CSRF/CORS, rate limits, migration framework | **434/434 pass** | `app/backend npm test` |
| Skill suites | stability report 181 · sentinel 183 · improvement advisor 52 (incl. tamper-sealed gate) · DOE analyzer 199 · tuning memory 169 | **784/784 pass** | `uv run … tests/run_tests.py` per skill |
| Live skill-pipeline acceptance · 2026-11-19 | 8 real-data scenarios across 7 skills — stability folder profile 86.2/A · sentinel 22-alert second tick (storm suppression) · DOE observational B **and** designed A · advisor B after a real physics-gate prescription · closed-loop attribution+convergence verified · deep-diagnosis 9-step DETERMINED (Judge 91, ENDORSED) — plus a 33-check API lifecycle on all 7 intents (two-step start/execute, chat semantics, no-existence-leak 404s, CSRF, rate-limit 429) | **all pass** | [`workspace/skill-pipeline-demo-20261119/integration_report.html`](workspace/skill-pipeline-demo-20261119/integration_report.html) |
| Static skill design | 25 skills / 17 agents · frontmatter · protocol refs · JSON schemas · script refs | **0 failures** | `node scripts/audit/skill-design.mjs` |
| API contract (GET-only) | harness · capabilities · history · bounded snapshot · report/assets · auth/404 | **22/22 pass** | `node scripts/e2e/api-contract-final.mjs` |
| Results library API | index filters/brief/paging · detail (summary_json/sources/report_md) · PATCH rules · capabilities | **37/37 pass** | `node scripts/e2e/results-api-acceptance.mjs --base http://127.0.0.1:3210` |
| Results library UI | native-input tour: Results tab · search · drawer · description/tags PATCH · category assign + filter · report open · History summary card | **19/19 pass** | `node scripts/e2e/results-ui-check.mjs --api http://127.0.0.1:3210 --web http://127.0.0.1:5180` |
| Results requirements | R1 categorization (API CRUD + per-category description view) · R2 every result has a readable description · R3 metadata by id · R4 full report readable | **42/42 pass** | `node scripts/e2e/results-requirements-check.mjs --base http://127.0.0.1:3210` |
| AWS integration (results) | `idd_` API token end-to-end: index → detail by run id → **read** report.md / all HTML / all artifact JSONs (35 files, 6 intents) → key numbers traced to artifact fields | **87/87 pass** | `node scripts/e2e/results-aws-integration.mjs --base http://127.0.0.1:3210` |
| UI render audit | native login → History → run → report MD/HTML · console/network · 1440/1280 | **20/20 pass** | `node scripts/e2e/ui-visual-audit.mjs` |
| Large-run window | 5,001-event fixture: 226 KB / 11 ms (vs 11.5 MB full stream) | **pass** | `node scripts/e2e/ui-large-run-probe.mjs` |
| Graceful shutdown | real OMP child terminated by `shutdownAllEngines` | **pass** | `node scripts/e2e/graceful-shutdown-check.mjs` |
| End-to-end acceptance | 28 UI-driven checks across auth · data · diagnose · chat · reports · ontology · history · engines · API surface | **28/28 pass** | [`paper/workbench/e2e-acceptance-report-20260919.md`](paper/workbench/e2e-acceptance-report-20260919.md) |
| Real-scenario multi-harness | 20 diagnosis rounds on real industrial datasets across mock / claude / codex / omp + live chats on claude / codex / omp / mock | 11/20 terminal pass first run; real-AI rounds verified down to pipeline stage artifacts | [`paper/workbench/real-scenario-test-report-20260919.md`](paper/workbench/real-scenario-test-report-20260919.md) |
| Benchmark rerun | 12 scenarios, four-step pipeline | 12/12 · REPRODUCIBLE · rubric 94.6 | `results/benchmark/` |

> The real-scenario report also documents what *failed* (two engine-side protocol drifts, one
> missing API key) and how the codex 0.155 app-server drift was located and fixed — failures are
> part of the record, not footnotes.

---

## 🤝 Contributing

### Development workflow

1. Fork this repository
2. Create a feature branch: `git checkout -b feat/my-feature`
3. Commit your changes (Conventional Commits)
4. Push and open a Pull Request

### Commit convention

```text
feat:     new feature       fix:      bug fix
docs:     documentation     refactor: refactor
test:     tests             chore:    build / tooling
style:    formatting        perf:     performance
```

### Extending the pipeline (adding a skill)

1. Define the skill entry point in `.claude/skills/<name>/SKILL.md` (scripts + schema + protocol)
2. Define the agent in `.omp/agents/<name>.md` (OMP contract: name + description + tools + model)
3. Register the stage in `industrial-analysis-auto/SKILL.md`
4. Add the matching JSON Schema under `.claude/shared/schemas/`
5. **After any change to `.claude/skills/`, run `node scripts/sync-harness-skills.mjs`** to regenerate the mirror directories (`--check` is the drift guard; it exits 1 on drift)

### Frontend design system

The console follows the "Precision Instrument" design system defined in `app/frontend/src/styles/global.css` — warm iron graphite with a single phosphor-amber accent. New components **must** use the design tokens; hardcoded colour literals are not accepted:

```bash
python scripts/scan-design-tokens.py                  # scan for off-palette literals (currently 0)
python scripts/scan-design-tokens.py --fail-on-cool   # CI guard (exits 1 if any are found)
```

---

## 📜 License

[MIT](LICENSE) © kingdol666

---

<div align="center">

<sub><b>Industrial Deep Diagnostic</b> · built for the industrial AI community</sub><br/>
<sub>If this project helps you, please consider giving it a ⭐</sub><br/><br/>
<b>English</b> · <a href="README-zh.md">简体中文</a>

</div>
