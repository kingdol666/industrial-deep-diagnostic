// Dispatch evaluator (watchdog plan PR5): signatures, deterministic routing,
// incidents/decisions with full match trace, guardrails (quiet hours, dedupe
// cap, R6 known pattern) and idempotent per-run evaluation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { config, PROJECT_ROOT } from '../../../config/loader.mjs';
import { db } from '../src/db/database.mjs';
import { alertSignature, routeAlert, directionOf } from '../src/services/dispatch-rules.mjs';
import {
  evaluateDispatchForRun, listIncidents, getIncident, inQuietHours,
} from '../src/services/dispatch.service.mjs';
import { upsertWatchPolicy } from '../src/services/watch-policy.service.mjs';

const LINE = '88888888-8888-4888-8888-888888888888';
const previousIntegrations = config.integrations;
const user = { id: 900008, role: 'user' };
const WS_DIR = `workspace/.tmp-dispatch-${process.pid}`;

const MULTI_HIGH = {
  alert_id: 'ALT-1', check_type: 'multivariate', rule_name: 'MAHALANOBIS_OUTLIER',
  parameter: null, group: '__ALL__', severity: 'high',
  evidence: { d2: 107.7, contributing_params: [{ name: 'thickness_um', z_robust: 0.72 }, { name: 'temp_C', z_robust: -0.31 }] },
  interpretation: '多变量联合距离超限',
};
const NELSON_HIGH = {
  alert_id: 'ALT-2', check_type: 'spc', rule_name: 'NELSON_R1',
  parameter: 'pressure_bar', group: '__ALL__', severity: 'high', evidence: {},
};
const NELSON_WARN = {
  alert_id: 'ALT-3', check_type: 'spc', rule_name: 'NELSON_R2',
  parameter: 'pressure_bar', group: '__ALL__', severity: 'warn', evidence: {},
};

function setup(t) {
  config.integrations = { data_sources: {} };
  t.after(() => {
    db.prepare('DELETE FROM dispatch_decisions WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM incidents WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM watch_session_entries WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM diagnostic_runs WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM watch_policies WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM production_line_members WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM production_lines WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
    rmSync(join(PROJECT_ROOT, WS_DIR), { recursive: true, force: true });
    config.integrations = previousIntegrations;
  });
  db.prepare("INSERT OR IGNORE INTO users(id, username, password_hash, role) VALUES (?,?,?, 'user')")
    .run(user.id, `dsp_${user.id}`, 'x');
  db.prepare("INSERT OR IGNORE INTO production_lines(line_id, name, created_by_user_id) VALUES (?,?,?)")
    .run(LINE, 'dispatch line', user.id);
  db.prepare("INSERT OR IGNORE INTO production_line_members(line_id, user_id, role) VALUES (?,?, 'manage')")
    .run(LINE, user.id);
}

function makeWatchRun(runId, { alerts, windowTo, scene = 'watch_test' } = {}) {
  const ws = join(WS_DIR, runId);
  mkdirSync(join(PROJECT_ROOT, ws, 'sentinel'), { recursive: true });
  mkdirSync(join(PROJECT_ROOT, ws, '00_input'), { recursive: true });
  writeFileSync(join(PROJECT_ROOT, ws, 'sentinel', 'alert.json'), JSON.stringify({
    contract_version: '1.0', alerts, generated_at: '2026-12-12T00:00:00.000Z',
  }));
  writeFileSync(join(PROJECT_ROOT, ws, '00_input', 'report_context.json'), JSON.stringify({
    window: { from: '2026-12-11T20:00:00.000Z', to: windowTo },
  }));
  db.prepare(`INSERT INTO diagnostic_runs(run_id,name,scene_name,data_path,workspace_path,status,line_id,owner_user_id)
    VALUES (?,?,?, 'data/x.csv', ?, 'completed', ?, ?)`)
    .run(runId, runId, scene, ws, LINE, user.id);
  return ws;
}

test('routing: default table, override priority and escalation are deterministic', () => {
  const r1 = routeAlert(MULTI_HIGH, {});
  assert.equal(r1.rule, 'R1');
  assert.equal(r1.intent, 'deep-diagnosis');
  assert.ok(r1.trace.some((t) => t.rule === 'R1' && t.matched));

  const r2 = routeAlert(NELSON_HIGH, {});
  assert.equal(r2.rule, 'R2');
  assert.equal(r2.intent, 'quick-screen');

  const r5 = routeAlert(NELSON_WARN, {});
  assert.equal(r5.rule, 'R5');
  assert.equal(r5.intent, null);

  const overridden = routeAlert(MULTI_HIGH, {
    overrides: [{ match: { rule_name: 'MAHALANOBIS_OUTLIER' }, intent: 'improvement-advisory', priority: 80 }],
  });
  assert.equal(overridden.rule, 'override');
  assert.equal(overridden.intent, 'improvement-advisory');

  const escalated = routeAlert(NELSON_HIGH, { escalated: true, escalateTo: 'improvement-advisory' });
  assert.equal(escalated.rule, 'R3');
  assert.equal(escalated.intent, 'improvement-advisory');
});

test('routing: window_projection reaches R4 and critical satisfies high gates', () => {
  // The sentinel contract emits check_type `window_projection`; the old
  // `projection` literal never matched, so every drift alert fell to R5.
  const drift = {
    alert_id: 'ALT-D1', check_type: 'window_projection', rule_name: 'WINDOW_DRIFT_PROJECTION',
    parameter: 'thickness_um', group: '__ALL__', severity: 'warn', evidence: {},
  };
  assert.equal(routeAlert(drift, {}).rule, 'R4');
  assert.equal(routeAlert(drift, {}).intent, 'improvement-advisory');

  const outOfRange = { ...drift, rule_name: 'WINDOW_OUT_OF_RANGE', severity: 'critical' };
  assert.equal(routeAlert(outOfRange, {}).rule, 'R4', 'critical drift still dispatches');

  assert.equal(routeAlert({ ...drift, severity: 'info' }, {}).rule, 'R5', 'info stays on the board');

  // critical must satisfy a `>= high` gate (R1/R2 used to require === 'high').
  assert.equal(routeAlert({ ...MULTI_HIGH, severity: 'critical' }, {}).rule, 'R1');
  assert.equal(routeAlert({ ...NELSON_HIGH, severity: 'critical' }, {}).rule, 'R2');
});

test('signature: stable under param reordering, direction-sensitive', () => {
  const a = { ...MULTI_HIGH };
  const b = { ...MULTI_HIGH, evidence: { contributing_params: [...MULTI_HIGH.evidence.contributing_params].reverse() } };
  assert.equal(alertSignature(a), alertSignature(b));
  const flipped = { ...MULTI_HIGH, evidence: { contributing_params: [{ name: 'thickness_um', z_robust: -0.72 }, { name: 'temp_C', z_robust: 0.31 }] } };
  assert.notEqual(alertSignature(a), alertSignature(flipped));
  assert.equal(directionOf(MULTI_HIGH), 'down', 'deterministic order by name → temp_C first (z=-0.31)');
  assert.equal(alertSignature(NELSON_HIGH), alertSignature({ ...NELSON_HIGH, alert_id: 'different-id' }));
  assert.notEqual(alertSignature(NELSON_HIGH), alertSignature({ ...NELSON_HIGH, parameter: 'temp_C' }));
});

test('evaluation: incident + pending decision with trace; second window escalates; cap suppresses; run idempotent', async (t) => {
  setup(t);
  upsertWatchPolicy(user, LINE, { task_brief: 'brief' });

  makeWatchRun('WRUN-1', { alerts: [MULTI_HIGH], windowTo: '2026-12-12T00:00:00.000Z' });
  const first = await evaluateDispatchForRun('WRUN-1', { searchConfirmed: async () => null });
  assert.equal(first.incidents.length, 1);
  const incident = first.incidents[0];
  assert.equal(incident.action, 'created');
  assert.equal(incident.status, 'open');
  assert.equal(first.decisions.length, 1);
  assert.equal(first.decisions[0].intent, 'deep-diagnosis');
  assert.equal(first.decisions[0].status, 'pending');

  const detail = getIncident(user, incident.incident_id);
  assert.equal(detail.decisions.length, 1);
  assert.ok(detail.decisions[0].match_trace.some((s) => s.rule === 'R1'));

  // Same run re-evaluated (continue/rebuild completion): no double counting.
  const replay = await evaluateDispatchForRun('WRUN-1', { searchConfirmed: async () => null });
  assert.equal(replay.skipped, 'already_evaluated');
  assert.equal(getIncident(user, incident.incident_id).windows_detected, 1);

  // Second window, same signature: incident updated, escalation to advisory.
  makeWatchRun('WRUN-2', { alerts: [{ ...MULTI_HIGH, alert_id: 'ALT-9' }], windowTo: '2026-12-12T01:00:00.000Z' });
  const second = await evaluateDispatchForRun('WRUN-2', { searchConfirmed: async () => null });
  assert.equal(second.incidents[0].action, 'updated');
  const escalation = second.decisions[0];
  assert.equal(escalation.intent, 'improvement-advisory', 'R3 escalation on 2nd high window');
  assert.equal(escalation.status, 'pending');

  // Third window: the 24h cap suppresses the same intent.
  makeWatchRun('WRUN-3', { alerts: [{ ...MULTI_HIGH, alert_id: 'ALT-10' }], windowTo: '2026-12-12T02:00:00.000Z' });
  const third = await evaluateDispatchForRun('WRUN-3', { searchConfirmed: async () => null });
  assert.equal(third.decisions[0].status, 'suppressed');
  assert.ok(third.decisions[0].reason.includes('上限'));

  // Session log carries one dispatch entry per decision attempt.
  const dispEntries = db.prepare("SELECT COUNT(*) n FROM watch_session_entries WHERE line_id=? AND kind='dispatch'").get(LINE).n;
  assert.equal(dispEntries, 3);

  const listed = listIncidents(user, LINE, {});
  assert.equal(listed.length, 1);
  assert.equal(listed[0].windows_detected, 3);
});

test('guardrails: R6 known pattern and quiet hours suppress without opening a ticket', async (t) => {
  setup(t);
  upsertWatchPolicy(user, LINE, { task_brief: 'brief' });
  makeWatchRun('WRUN-K', { alerts: [NELSON_HIGH], windowTo: '2026-12-12T00:00:00.000Z' });
  const known = await evaluateDispatchForRun('WRUN-K', {
    searchConfirmed: async () => ({ title: '已确认的基线口径经验' }),
  });
  assert.equal(known.decisions[0].status, 'suppressed');
  assert.ok(known.decisions[0].reason.startsWith('R6'));
  assert.equal(known.incidents[0].action, 'created', 'incident still opens for visibility');

  // Quiet hours suppress the next (different) run's dispatch.
  db.prepare('UPDATE watch_policies SET quiet_hours_json=? WHERE line_id=?')
    .run(JSON.stringify({ start: '00:00', end: '23:59' }), LINE);
  assert.equal(inQuietHours(db.prepare('SELECT * FROM watch_policies WHERE line_id=?').get(LINE), new Date()), true);
  makeWatchRun('WRUN-Q', { alerts: [{ ...MULTI_HIGH, alert_id: 'ALT-Q' }], windowTo: '2026-12-12T03:00:00.000Z' });
  const quiet = await evaluateDispatchForRun('WRUN-Q', { searchConfirmed: async () => null });
  assert.equal(quiet.decisions[0].status, 'suppressed');
  assert.ok(quiet.decisions[0].reason.includes('静默窗'));
});

test('evaluation: a critical drift alert opens an incident at severity_peak=critical and dispatches', async (t) => {
  setup(t);
  upsertWatchPolicy(user, LINE, { task_brief: 'brief' });
  const criticalDrift = {
    alert_id: 'ALT-C1', check_type: 'window_projection', rule_name: 'WINDOW_OUT_OF_RANGE',
    parameter: 'thickness_um', group: '__ALL__', severity: 'critical', evidence: {},
  };
  makeWatchRun('WRUN-C1', { alerts: [criticalDrift], windowTo: '2026-12-12T00:00:00.000Z' });
  const first = await evaluateDispatchForRun('WRUN-C1', { searchConfirmed: async () => null });
  assert.equal(first.incidents[0].action, 'created');
  assert.equal(first.decisions[0].intent, 'improvement-advisory');
  assert.equal(first.decisions[0].status, 'pending');
  assert.equal(getIncident(user, first.incidents[0].incident_id).severity_peak, 'critical');

  // A calmer later window must not downgrade the recorded peak.
  makeWatchRun('WRUN-C2', {
    alerts: [{ ...criticalDrift, alert_id: 'ALT-C2', severity: 'warn' }],
    windowTo: '2026-12-12T01:00:00.000Z',
  });
  await evaluateDispatchForRun('WRUN-C2', { searchConfirmed: async () => null });
  assert.equal(getIncident(user, first.incidents[0].incident_id).severity_peak, 'critical');
});

test('non-watch scenes are never evaluated', async (t) => {
  setup(t);
  upsertWatchPolicy(user, LINE, { task_brief: 'brief' });
  makeWatchRun('WRUN-M', { alerts: [MULTI_HIGH], windowTo: '2026-12-12T00:00:00.000Z', scene: 'manual_scene' });
  assert.equal(await evaluateDispatchForRun('WRUN-M', { searchConfirmed: async () => null }), null);
  assert.equal(listIncidents(user, LINE, {}).length, 0);
});
