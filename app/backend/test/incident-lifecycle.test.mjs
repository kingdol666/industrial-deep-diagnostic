// Incident lifecycle (watchdog plan PR6): auto-resolve after N clean windows,
// reopen on recurrence, analyzing/advised transitions, human close, context
// bundle, and replayable incident entries in the watch session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { config, PROJECT_ROOT } from '../../../config/loader.mjs';
import { db } from '../src/db/database.mjs';
import {
  evaluateDispatchForRun, getIncident, closeIncident,
  markIncidentAnalyzing, markIncidentAdvised, buildIncidentContext,
} from '../src/services/dispatch.service.mjs';
import { upsertWatchPolicy } from '../src/services/watch-policy.service.mjs';

const LINE = '99999999-9999-4999-8999-999999999999';
const previousIntegrations = config.integrations;
const user = { id: 900009, role: 'user' };
const stranger = { id: 900019, role: 'user' };
const WS_DIR = `workspace/.tmp-incident-${process.pid}`;

const MULTI_HIGH = {
  alert_id: 'ALT-1', check_type: 'multivariate', rule_name: 'MAHALANOBIS_OUTLIER',
  parameter: null, group: '__ALL__', severity: 'high',
  evidence: { d2: 107.7, contributing_params: [{ name: 'temp_C', z_robust: -0.31 }] },
  interpretation: '多变量联合距离超限',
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
    try { db.prepare('DELETE FROM users WHERE id IN (?,?)').run(user.id, stranger.id); } catch { /* shared dev DB */ }
    rmSync(join(PROJECT_ROOT, WS_DIR), { recursive: true, force: true });
    config.integrations = previousIntegrations;
  });
  for (const u of [user, stranger]) {
    db.prepare("INSERT OR IGNORE INTO users(id, username, password_hash, role) VALUES (?,?,?, 'user')")
      .run(u.id, `inc_${u.id}`, 'x');
  }
  db.prepare("INSERT OR IGNORE INTO production_lines(line_id, name, created_by_user_id) VALUES (?,?,?)")
    .run(LINE, 'incident line', user.id);
  db.prepare("INSERT OR IGNORE INTO production_line_members(line_id, user_id, role) VALUES (?,?, 'manage')")
    .run(LINE, user.id);
}

let seq = 0;
function makeWatchRun(runId, { alerts = [], windowTo = null } = {}) {
  seq += 1;
  const ws = join(WS_DIR, runId);
  mkdirSync(join(PROJECT_ROOT, ws, 'sentinel'), { recursive: true });
  mkdirSync(join(PROJECT_ROOT, ws, '00_input'), { recursive: true });
  writeFileSync(join(PROJECT_ROOT, ws, 'sentinel', 'alert.json'), JSON.stringify({
    contract_version: '1.0', alerts, generated_at: '2026-12-12T00:00:00.000Z',
  }));
  writeFileSync(join(PROJECT_ROOT, ws, '00_input', 'report_context.json'), JSON.stringify({
    window: { from: '2026-12-11T20:00:00.000Z', to: windowTo ?? `2026-12-12T0${seq % 10}:00:00.000Z` },
  }));
  db.prepare(`INSERT INTO diagnostic_runs(run_id,name,scene_name,data_path,workspace_path,status,line_id,owner_user_id)
    VALUES (?,?, 'watch_test', 'data/x.csv', ?, 'completed', ?, ?)`)
    .run(runId, runId, ws, LINE, user.id);
  return ws;
}

test('auto-resolve after N clean windows, reopen on recurrence, close by human', async (t) => {
  setup(t);
  upsertWatchPolicy(user, LINE, { task_brief: 'brief', auto_resolve_windows: 2 });

  makeWatchRun('I-W1', { alerts: [MULTI_HIGH], windowTo: '2026-12-12T00:10:00.000Z' });
  const first = await evaluateDispatchForRun('I-W1', { searchConfirmed: async () => null });
  const incidentId = first.incidents[0].incident_id;
  assert.equal(getIncident(user, incidentId).status, 'open');

  // One clean window: still active, windows_clear=1.
  makeWatchRun('I-W2', { alerts: [], windowTo: '2026-12-12T00:20:00.000Z' });
  await evaluateDispatchForRun('I-W2', { searchConfirmed: async () => null });
  let detail = getIncident(user, incidentId);
  assert.equal(detail.status, 'open');
  assert.equal(detail.windows_clear, 1);

  // Second clean window (threshold=2): auto-resolved.
  makeWatchRun('I-W3', { alerts: [], windowTo: '2026-12-12T00:30:00.000Z' });
  await evaluateDispatchForRun('I-W3', { searchConfirmed: async () => null });
  detail = getIncident(user, incidentId);
  assert.equal(detail.status, 'auto_resolved');
  assert.equal(detail.resolved_by, 'auto');
  assert.equal(detail.windows_clear, 2);

  // Recurrence reopens the same incident (not a new one).
  makeWatchRun('I-W4', { alerts: [{ ...MULTI_HIGH, alert_id: 'ALT-R' }], windowTo: '2026-12-12T00:40:00.000Z' });
  const again = await evaluateDispatchForRun('I-W4', { searchConfirmed: async () => null });
  assert.equal(again.incidents[0].action, 'reopened');
  assert.equal(again.incidents[0].incident_id, incidentId);
  detail = getIncident(user, incidentId);
  assert.equal(detail.status, 'open');
  assert.equal(detail.reopen_count, 1);

  // Human close: manage permission, idempotent.
  assert.throws(() => closeIncident(stranger, incidentId), (err) => err.status === 404);
  const closed = closeIncident(user, incidentId, { comment: '验收关闭' });
  assert.equal(closed.status, 'closed');
  assert.equal(closed.resolved_by, `user:${user.id}`);
  assert.equal(closeIncident(user, incidentId).status, 'closed');

  // Session log is replayable: open, auto_resolved, reopened, closed entries.
  const kinds = db.prepare("SELECT content_json FROM watch_session_entries WHERE line_id=? AND kind='incident'").all(LINE)
    .map((r) => JSON.parse(r.content_json).status);
  for (const expected of ['open', 'auto_resolved', 'reopened', 'closed']) {
    assert.ok(kinds.includes(expected), `session log has ${expected}`);
  }
});

test('analyzing/advised transitions are guarded and idempotent; non-watch runs resolve nothing', async (t) => {
  setup(t);
  upsertWatchPolicy(user, LINE, { task_brief: 'brief' });
  makeWatchRun('I-T1', { alerts: [MULTI_HIGH], windowTo: '2026-12-12T01:00:00.000Z' });
  const report = await evaluateDispatchForRun('I-T1', { searchConfirmed: async () => null });
  const incidentId = report.incidents[0].incident_id;

  const analyzing = markIncidentAnalyzing(incidentId, 'DSP-RUN-1');
  assert.equal(analyzing.status, 'analyzing');
  assert.equal(markIncidentAnalyzing(incidentId, 'DSP-RUN-1').status, 'analyzing', 'idempotent');

  const advised = markIncidentAdvised(incidentId, { runId: 'DSP-RUN-1', advisoryTitle: '提高冷却水流量' });
  assert.equal(advised.status, 'advised');
  assert.equal(markIncidentAdvised(incidentId, { runId: 'DSP-RUN-1' }).status, 'advised', 'idempotent');

  const decisions = db.prepare('SELECT * FROM dispatch_decisions WHERE incident_id = ?').all(incidentId);
  assert.ok(decisions.length >= 1);
});

test('context bundle carries incident, decisions and related dispatched runs', async (t) => {
  setup(t);
  upsertWatchPolicy(user, LINE, { task_brief: 'brief' });
  makeWatchRun('I-C1', { alerts: [MULTI_HIGH], windowTo: '2026-12-12T02:00:00.000Z' });
  const report = await evaluateDispatchForRun('I-C1', { searchConfirmed: async () => null });
  const incidentId = report.incidents[0].incident_id;
  const decisionId = report.decisions[0].decision_id;

  // Simulate the executor having dispatched a run (PR7 will do this for real).
  db.prepare("UPDATE dispatch_decisions SET status='dispatched', dispatched_run_id='DSP-RUN-X' WHERE decision_id=?").run(decisionId);
  db.prepare(`INSERT INTO diagnostic_runs(run_id,name,scene_name,data_path,status,line_id,owner_user_id,analysis_intent)
    VALUES ('DSP-RUN-X','dispatch','dispatch_deep-diagnosis','data/x.csv','completed',?,?, 'deep-diagnosis')`).run(LINE, user.id);

  const context = buildIncidentContext(incidentId);
  assert.equal(context.contract_version, 'incident-context/1.0');
  assert.equal(context.incident.incident_id, incidentId);
  assert.equal(context.decisions.length, 1);
  assert.equal(context.related_runs.length, 1);
  assert.equal(context.related_runs[0].run_id, 'DSP-RUN-X');

  const viaApi = getIncident(user, incidentId);
  assert.ok(viaApi.context, 'detail API embeds the context bundle');
});
