// Dispatch evaluation (watchdog plan PR5): turn a finished watch run's
// `sentinel/alert.json` into incidents + auditable routing decisions.
//
// Runs from the completion chokepoint (single write entry, plan I1). Creates
// `pending` decisions; the executor (PR7) performs them. Every guardrail that
// suppresses a dispatch is recorded as a `suppressed` decision with the reason,
// so "no ticket was opened" is as auditable as a ticket.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { db } from '../db/database.mjs';
import { PROJECT_ROOT } from '../../../../config/loader.mjs';
import logger from '../utils/logger.mjs';
import { requireLineAction } from './production-line.service.mjs';
import { alertSignature, routeAlert, SEVERITY_RANK, severityAtLeast } from './dispatch-rules.mjs';
import { appendEntry } from './watch-session.service.mjs';
import { publishServerEvent } from '../transport/event-bus.mjs';

const fail = (status, code, message) => { throw Object.assign(new Error(message), { status, code }); };
const sha1 = (text) => createHash('sha1').update(text).digest('hex');
const nowIso = () => new Date().toISOString();
const ACTIVE_INCIDENT = ['open', 'analyzing', 'advised'];

let stmts = null;
function S() {
  if (stmts) return stmts;
  stmts = {
    run: db.prepare('SELECT * FROM diagnostic_runs WHERE run_id = ?'),
    policy: db.prepare('SELECT * FROM watch_policies WHERE line_id = ?'),
    activeIncident: db.prepare(`SELECT * FROM incidents WHERE line_id = ? AND signature = ?
      AND status IN ('open','analyzing','advised') ORDER BY created_at DESC LIMIT 1`),
    lastIncident: db.prepare('SELECT * FROM incidents WHERE line_id = ? AND signature = ? ORDER BY created_at DESC LIMIT 1'),
    incidentById: db.prepare('SELECT * FROM incidents WHERE incident_id = ?'),
    insertIncident: db.prepare(`INSERT INTO incidents
      (incident_id, line_id, signature, status, first_seen_at, last_seen_at, windows_detected,
       windows_clear, severity_peak, title, payload_json, reopen_count, created_at, updated_at)
      VALUES (@incident_id, @line_id, @signature, 'open', @now, @now, 1, 0, @severity, @title, @payload, 0, @now, @now)`),
    touchIncident: db.prepare(`UPDATE incidents SET last_seen_at=?, windows_detected=windows_detected+1,
      severity_peak=?, updated_at=? WHERE incident_id=?`),
    reopenIncident: db.prepare(`UPDATE incidents SET status='open', last_seen_at=?, windows_detected=windows_detected+1,
      windows_clear=0, reopen_count=reopen_count+1, resolved_by=NULL, updated_at=? WHERE incident_id=?`),
    decisionsForIncidentSince: db.prepare(`SELECT * FROM dispatch_decisions
      WHERE incident_id = ? AND created_at >= ? AND status IN ('pending','dispatching','dispatched')`),
    decisionByKey: db.prepare('SELECT * FROM dispatch_decisions WHERE idempotency_key = ?'),
    activeIncidents: db.prepare(`SELECT * FROM incidents WHERE line_id = ?
      AND status IN ('open','analyzing','advised') ORDER BY last_seen_at DESC`),
    setStatus: db.prepare('UPDATE incidents SET status=?, updated_at=? WHERE incident_id=?'),
    setStatusResolved: db.prepare(`UPDATE incidents SET status=?, resolved_by=?, windows_clear=?, updated_at=? WHERE incident_id=?`),
    bumpClear: db.prepare('UPDATE incidents SET windows_clear=windows_clear+1, updated_at=? WHERE incident_id=?'),
    decisionsByIncident: db.prepare('SELECT * FROM dispatch_decisions WHERE incident_id = ? ORDER BY created_at ASC'),
    dispatchRun: db.prepare('SELECT run_id, line_id, status, analysis_intent, report_path, workspace_path, error_message FROM diagnostic_runs WHERE run_id = ?'),
    insertDecision: db.prepare(`INSERT INTO dispatch_decisions
      (decision_id, incident_id, run_id, line_id, intent, harness, status, reason,
       match_trace_json, window_end, idempotency_key, created_at, updated_at)
      VALUES (@decision_id, @incident_id, @run_id, @line_id, @intent, @harness, @status, @reason,
       @match_trace, @window_end, @idempotency_key, @now, @now)`),
  };
  return stmts;
}

function readJsonIfExists(path) {
  try { return existsSync(path) ? JSON.parse(readFileSync(path, 'utf-8')) : null; } catch { return null; }
}

/** Server-local quiet hours check (policy stores HH:MM without tz — documented). */
export function inQuietHours(policyRow, at = new Date()) {
  if (!policyRow?.quiet_hours_json) return false;
  let quiet;
  try { quiet = JSON.parse(policyRow.quiet_hours_json); } catch { return false; }
  if (!quiet?.start || !quiet?.end) return false;
  const toMin = (hhmm) => {
    const [h, m] = String(hhmm).split(':').map(Number);
    return h * 60 + m;
  };
  const start = toMin(quiet.start);
  const end = toMin(quiet.end);
  const now = at.getHours() * 60 + at.getMinutes();
  return start <= end ? (now >= start && now < end) : (now >= start || now < end);
}

/**
 * R6 pre-check: does a HUMAN-CONFIRMED experience already explain this alert?
 * Uses the same scoped knowledge search as runs. Any failure ⇒ not known.
 */
async function confirmerFor(run, alert, seam) {
  if (typeof seam === 'function') return seam(alert);
  try {
    const owner = db.prepare('SELECT id, username, role FROM users WHERE id = ?').get(run.owner_user_id);
    if (!owner) return null;
    const { searchForRun } = await import('./knowledge.service.mjs');
    const query = [alert.rule_name, alert.parameter].filter(Boolean).join(' ').slice(0, 120) || '经验';
    const result = await searchForRun({ actor: owner, run_id: run.run_id }, { query, limit: 3 });
    const hit = (result?.items ?? []).find((item) => item.source_kind === 'local_review');
    return hit ? { title: hit.title, excerpt: hit.excerpt } : null;
  } catch {
    return null;
  }
}

/** Window end for the idempotency key: context window.to, else alert generated_at. */
function windowEndOf(alertPayload, workspace) {
  const context = workspace ? readJsonIfExists(join(workspace, '00_input', 'report_context.json')) ?? readJsonIfExists(join(workspace, 'report_context.json')) : null;
  return context?.window?.to ?? alertPayload?.generated_at ?? nowIso();
}

function upsertIncident(run, signature, group) {
  const severity = group.alerts.reduce(
    (peak, a) => ((SEVERITY_RANK[a?.severity] ?? 0) > (SEVERITY_RANK[peak] ?? 0) ? a.severity : peak),
    'warn',
  );
  const title = String(group.representative?.rule_name ?? 'UNKNOWN').slice(0, 120);
  const now = nowIso();
  const active = S().activeIncident.get(run.line_id, signature);
  if (active) {
    // severity_peak must never be downgraded by a calmer later window.
    const peak = (SEVERITY_RANK[severity] ?? 0) >= (SEVERITY_RANK[active.severity_peak] ?? 0)
      ? severity
      : active.severity_peak;
    S().touchIncident.run(now, peak, now, active.incident_id);
    return { incident: S().incidentById.get(active.incident_id), action: 'updated' };
  }
  const last = S().lastIncident.get(run.line_id, signature);
  if (last && !ACTIVE_INCIDENT.includes(last.status)) {
    S().reopenIncident.run(now, now, last.incident_id);
    const reopened = S().incidentById.get(last.incident_id);
    logIncidentEvent(reopened, 'reopened', { reason: '同签名再次检出' });
    return { incident: reopened, action: 'reopened' };
  }
  const incidentId = `INC-${now.slice(0, 10).replace(/-/g, '')}-${randomUUID().slice(0, 4)}`;
  S().insertIncident.run({
    incident_id: incidentId,
    line_id: run.line_id,
    signature,
    severity,
    title,
    payload: JSON.stringify({
      first_alert: group.representative?.alert_id ?? null,
      check_type: group.representative?.check_type ?? null,
      parameter: group.representative?.parameter ?? null,
      interpretation: group.representative?.interpretation ?? null,
    }),
    now,
  });
  const createdIncident = S().incidentById.get(incidentId);
  logIncidentEvent(createdIncident, 'open', { reason: '首次检出' });
  return { incident: createdIncident, action: 'created' };
}

function recordDecision({ run, incident, intent, harness, status, reason, trace, windowEnd }) {
  const key = sha1(`${incident.incident_id}|${intent}|${windowEnd}`);
  if (S().decisionByKey.get(key)) return null; // idempotent: same incident+intent+window
  const decisionId = `DSP-${nowIso().slice(0, 10).replace(/-/g, '')}-${randomUUID().slice(0, 4)}`;
  S().insertDecision.run({
    decision_id: decisionId,
    incident_id: incident.incident_id,
    run_id: run.run_id,
    line_id: run.line_id,
    intent,
    harness,
    status,
    reason: String(reason).slice(0, 500),
    match_trace: JSON.stringify(trace ?? []),
    window_end: windowEnd,
    idempotency_key: key,
    now: nowIso(),
  });
  return { decision_id: decisionId, incident_id: incident.incident_id, intent, status, reason };
}

/**
 * Evaluate one finished run. Only watch-scene runs produce dispatch decisions.
 * The caller (completion chokepoint) wraps this in try/catch — I6.
 *
 * @param {string} runId
 * @param {{ searchConfirmed?: (alert:object)=>Promise<object|null>, at?: Date }} options
 */
export async function evaluateDispatchForRun(runId, options = {}) {
  const run = S().run.get(String(runId || ''));
  if (!run || !run.line_id) return null;
  if (!String(run.scene_name || '').startsWith('watch_')) return null;
  const workspace = run.workspace_path ? join(PROJECT_ROOT, run.workspace_path) : null;
  const alertPayload = workspace ? readJsonIfExists(join(workspace, 'sentinel', 'alert.json')) : null;
  if (!alertPayload) return null;
  // Idempotent per run: a continued run completing again must not inflate
  // incident counters or duplicate decisions.
  if (db.prepare('SELECT 1 FROM dispatch_decisions WHERE run_id = ? LIMIT 1').get(run.run_id)) {
    return { run_id: run.run_id, skipped: 'already_evaluated', incidents: [], decisions: [] };
  }

  const policyRow = S().policy.get(run.line_id);
  const overrides = policyRow?.route_overrides_json ? JSON.parse(policyRow.route_overrides_json) ?? [] : [];
  const escalation = policyRow?.escalation_json ? JSON.parse(policyRow.escalation_json) : null;
  const escalateTo = escalation?.escalate_to ?? null;
  const maxDispatches = Number(escalation?.max_dispatches) || 1;
  const capWindowH = Number(escalation?.same_signature_window_h) || 24;
  const harness = policyRow?.harness || 'omp';
  const at = options.at ?? new Date();
  const windowEnd = windowEndOf(alertPayload, workspace);

  // Group alerts by signature — one incident per distinct signature per window.
  const groups = new Map();
  for (const alert of Array.isArray(alertPayload.alerts) ? alertPayload.alerts : []) {
    const signature = alertSignature(alert);
    if (!groups.has(signature)) groups.set(signature, { alerts: [], representative: null });
    const group = groups.get(signature);
    group.alerts.push(alert);
    if (!group.representative
        || (SEVERITY_RANK[alert.severity] ?? 0) > (SEVERITY_RANK[group.representative.severity] ?? 0)) {
      group.representative = alert;
    }
  }

  const report = { run_id: run.run_id, line_id: run.line_id, incidents: [], decisions: [] };
  for (const [signature, group] of groups) {
    const { incident, action } = upsertIncident(run, signature, group);
    publishServerEvent('incident_update', {
      line_id: run.line_id, incident_id: incident.incident_id, signature,
      status: incident.status, action, title: incident.title,
    });
    report.incidents.push({ incident_id: incident.incident_id, action, status: incident.status });

    const alert = group.representative;
    const known = await confirmerFor(run, alert, options.searchConfirmed);
    let outcome;
    if (known) {
      // R6: a human-confirmed experience already explains this — no ticket.
      const route = routeAlert(alert, { overrides });
      outcome = {
        intent: route.intent ?? 'none',
        status: 'suppressed',
        reason: `R6 既往人工确认经验已可解释：${String(known.title ?? '').slice(0, 80)}`,
        trace: [...route.trace, { rule: 'R6', matched: true, known_pattern: true }],
      };
    } else if (inQuietHours(policyRow, at)) {
      const route = routeAlert(alert, { overrides });
      outcome = {
        intent: route.intent ?? 'none',
        status: 'suppressed',
        reason: `静默窗（${JSON.parse(policyRow.quiet_hours_json).start}–${JSON.parse(policyRow.quiet_hours_json).end}）`,
        trace: [...route.trace, { rule: 'quiet_hours', matched: true }],
      };
    } else {
      const escalated = incident.windows_detected >= 2 && severityAtLeast(alert, 'high') && Boolean(escalateTo);
      const route = routeAlert(alert, { overrides, escalated, escalateTo });
      if (!route.intent) {
        outcome = { intent: 'none', status: 'suppressed', reason: route.reason, trace: route.trace };
      } else {
        const recent = S().decisionsForIncidentSince.all(
          incident.incident_id,
          new Date(at.getTime() - capWindowH * 3600 * 1000).toISOString(),
        );
        const sameIntent = recent.filter((d) => d.intent === route.intent).length;
        if (route.intent !== 'none' && sameIntent >= maxDispatches) {
          outcome = {
            intent: route.intent,
            status: 'suppressed',
            reason: `${capWindowH}h 内同签名已派发 ${sameIntent} 次（上限 ${maxDispatches}）`,
            trace: [...route.trace, { rule: 'cap', matched: true, same_intent: sameIntent }],
          };
        } else {
          outcome = { intent: route.intent, status: 'pending', reason: route.reason, trace: route.trace };
        }
      }
    }

    const decision = recordDecision({
      run, incident, intent: outcome.intent, harness,
      status: outcome.status, reason: outcome.reason, trace: outcome.trace, windowEnd,
    });
    if (decision) {
      report.decisions.push(decision);
      publishServerEvent('dispatch_update', {
        line_id: run.line_id, decision_id: decision.decision_id, incident_id: incident.incident_id,
        status: decision.status, intent: decision.intent,
      });
      try {
        appendEntry({
          lineId: run.line_id,
          kind: 'dispatch',
          title: `${decision.intent} → ${decision.status}`,
          refs: { run_id: run.run_id, incident_id: incident.incident_id, decision_id: decision.decision_id },
          content: {
            decision_id: decision.decision_id,
            incident_id: incident.incident_id,
            intent: decision.intent,
            status: decision.status,
            reason: decision.reason,
            window_end: windowEnd,
          },
          text: `派单决策 ${decision.decision_id}：${decision.intent}（${decision.status}）— ${decision.reason}`,
        });
      } catch (err) {
        logger.warn(`Watch session dispatch entry failed for ${decision.decision_id}: ${err.message}`, { context: 'Dispatch' });
      }
    }
  }
  // Clean windows: resolve active incidents whose signature was absent this
  // window (idempotent per run - the run guard above runs once).
  accountCleanWindow(run, new Set(groups.keys()), policyRow, at);
  logger.info(`Dispatch evaluated: run=${run.run_id} incidents=${report.incidents.length} decisions=${report.decisions.length}`, { context: 'Dispatch' });
  return report;
}

// ── Incident lifecycle (watchdog plan PR6) ─────────────────────────────────
// open -> analyzing (a dispatched run started) -> advised (advisory artifacts
// landed) -> auto_resolved (N consecutive clean windows) / closed (human).
// Every transition appends an incident entry to the watch session - the state
// machine is replayable from the log alone.

function logIncidentEvent(incident, status, extra = {}) {
  try {
    appendEntry({
      lineId: incident.line_id,
      kind: 'incident',
      title: `${incident.incident_id} -> ${status}`,
      refs: { incident_id: incident.incident_id, ...(extra.run_id ? { run_id: extra.run_id } : {}) },
      content: { incident_id: incident.incident_id, status, title: incident.title, ...extra },
      text: `事故 ${incident.incident_id}（${incident.title}）-> ${status}${extra.reason ? `：${extra.reason}` : ''}`,
    });
  } catch (err) {
    logger.warn(`Watch session incident entry failed for ${incident.incident_id}: ${err.message}`, { context: 'Dispatch' });
  }
  publishServerEvent('incident_update', {
    line_id: incident.line_id, incident_id: incident.incident_id,
    status, title: incident.title, ...(extra.run_id ? { run_id: extra.run_id } : {}),
  });
}

/** A dispatched run started working on this incident. */
export function markIncidentAnalyzing(incidentId, runId = null) {
  const incident = S().incidentById.get(String(incidentId || ''));
  if (!incident) return null;
  if (!['open', 'analyzing', 'advised'].includes(incident.status)) return null;
  if (incident.status === 'open') {
    S().setStatus.run('analyzing', nowIso(), incident.incident_id);
    logIncidentEvent(incident, 'analyzing', runId ? { run_id: runId } : {});
    return S().incidentById.get(incident.incident_id);
  }
  return incident;
}

/** The dispatched run produced advisory artifacts - the incident is advised. */
export function markIncidentAdvised(incidentId, { runId = null, advisoryTitle = null } = {}) {
  const incident = S().incidentById.get(String(incidentId || ''));
  if (!incident) return null;
  if (incident.status === 'advised') return incident; // idempotent
  if (!['analyzing', 'open'].includes(incident.status)) return null;
  S().setStatus.run('advised', nowIso(), incident.incident_id);
  logIncidentEvent(incident, 'advised', {
    ...(runId ? { run_id: runId } : {}),
    ...(advisoryTitle ? { advisory: { title: String(advisoryTitle).slice(0, 120) } } : {}),
  });
  return S().incidentById.get(incident.incident_id);
}

/** Human close (line manage). Idempotent for already-closed incidents. */
export function closeIncident(actor, incidentId, { comment = null } = {}) {
  if (!actor?.id) fail(401, 'AUTH_REQUIRED', '请先登录');
  const incident = S().incidentById.get(String(incidentId || ''));
  if (!incident) fail(404, 'INCIDENT_NOT_FOUND', '事故不存在');
  requireLineAction(actor, incident.line_id, 'manage');
  if (incident.status === 'closed') return incidentView(incident);
  S().setStatusResolved.run('closed', `user:${actor.id}`, incident.windows_clear, nowIso(), incident.incident_id);
  logIncidentEvent(incident, 'closed', { reason: comment ?? '人工关闭' });
  return incidentView(S().incidentById.get(incident.incident_id));
}

/**
 * Clean-window accounting: every ACTIVE incident whose signature did not appear
 * in the evaluated window gains one clear window; at `autoResolveWindows` it
 * resolves automatically (`resolved_by='auto'`).
 */
function accountCleanWindow(run, seenSignatures, policyRow, at) {
  const threshold = Number(policyRow?.auto_resolve_windows) || 3;
  for (const incident of S().activeIncidents.all(run.line_id)) {
    if (seenSignatures.has(incident.signature)) continue;
    const clear = incident.windows_clear + 1;
    if (clear >= threshold) {
      S().setStatusResolved.run('auto_resolved', 'auto', clear, nowIso(at), incident.incident_id);
      logIncidentEvent(incident, 'auto_resolved', {
        reason: `连续 ${clear} 窗无同签名告警`,
      });
    } else {
      S().bumpClear.run(nowIso(at), incident.incident_id);
    }
  }
}

/** A dispatched run failed before producing anything — return to open. */
export function markIncidentOpenForReplay(incidentId, { runId = null, reason = '派单失败' } = {}) {
  const incident = S().incidentById.get(String(incidentId || ''));
  if (!incident) return null;
  if (incident.status !== 'analyzing') return incident;
  S().setStatus.run('open', nowIso(), incident.incident_id);
  logIncidentEvent(incident, 'open', { reason: `dispatch_failed: ${reason}`, ...(runId ? { run_id: runId } : {}) });
  return S().incidentById.get(incident.incident_id);
}

/** Context bundle handed to a dispatched run (PR7 writes it next to the run). */
export function buildIncidentContext(incidentId) {
  const incident = S().incidentById.get(String(incidentId || ''));
  if (!incident) return null;
  const decisions = S().decisionsByIncident.all(incident.incident_id).map(decisionView);
  const relatedRuns = decisions
    .map((d) => (d.dispatched_run_id ? S().dispatchRun.get(d.dispatched_run_id) : null))
    .filter(Boolean)
    .map((r) => ({ run_id: r.run_id, status: r.status, analysis_intent: r.analysis_intent, error: r.error_message ?? null }));
  return {
    contract_version: 'incident-context/1.0',
    protocol: 'D',
    incident: incidentView(incident),
    decisions,
    related_runs: relatedRuns,
    generated_at: nowIso(),
  };
}

// ── Read APIs (used by incident endpoints in PR6) ──────────────────────────

export function listIncidents(actor, lineId, { status = null } = {}) {
  if (!actor?.id) fail(401, 'AUTH_REQUIRED', '请先登录');
  requireLineAction(actor, lineId, 'read');
  const rows = status
    ? db.prepare('SELECT * FROM incidents WHERE line_id = ? AND status = ? ORDER BY last_seen_at DESC LIMIT 200').all(lineId, status)
    : db.prepare('SELECT * FROM incidents WHERE line_id = ? ORDER BY last_seen_at DESC LIMIT 200').all(lineId);
  return rows.map(incidentView);
}

/** Incident a given run was dispatched for (null when it was not dispatched). */
export function incidentForRun(actor, runId) {
  if (!actor?.id) fail(401, 'AUTH_REQUIRED', '请先登录');
  const decision = db.prepare('SELECT incident_id FROM dispatch_decisions WHERE dispatched_run_id = ? LIMIT 1').get(String(runId || ''));
  if (!decision) return null;
  const row = S().incidentById.get(decision.incident_id);
  if (!row) return null;
  requireLineAction(actor, row.line_id, 'read');
  return incidentView(row);
}

export function getIncident(actor, incidentId) {
  if (!actor?.id) fail(401, 'AUTH_REQUIRED', '请先登录');
  const row = S().incidentById.get(String(incidentId || ''));
  if (!row) fail(404, 'INCIDENT_NOT_FOUND', '事故不存在');
  requireLineAction(actor, row.line_id, 'read');
  const decisions = db.prepare('SELECT * FROM dispatch_decisions WHERE incident_id = ? ORDER BY created_at ASC').all(row.incident_id);
  return {
    ...incidentView(row),
    decisions: decisions.map(decisionView),
    context: buildIncidentContext(row.incident_id),
  };
}

export function incidentView(row) {
  return {
    incident_id: row.incident_id,
    line_id: row.line_id,
    signature: row.signature,
    status: row.status,
    first_seen_at: row.first_seen_at,
    last_seen_at: row.last_seen_at,
    windows_detected: row.windows_detected,
    windows_clear: row.windows_clear,
    severity_peak: row.severity_peak,
    title: row.title,
    payload: row.payload_json ? JSON.parse(row.payload_json) : null,
    resolved_by: row.resolved_by ?? null,
    reopen_count: row.reopen_count,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function decisionView(row) {
  return {
    decision_id: row.decision_id,
    incident_id: row.incident_id,
    run_id: row.run_id,
    line_id: row.line_id,
    intent: row.intent,
    harness: row.harness,
    status: row.status,
    reason: row.reason,
    match_trace: row.match_trace_json ? JSON.parse(row.match_trace_json) : [],
    window_end: row.window_end,
    dispatched_run_id: row.dispatched_run_id ?? null,
    created_at: row.created_at,
  };
}
