// Dispatch executor (watchdog plan PR7): pending decision -> real diagnostic
// run with incident context, execution cap, failure audited + replay, and the
// completion hook that moves the incident to advised.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { config, PROJECT_ROOT } from '../../../config/loader.mjs';
import { db } from '../src/db/database.mjs';
import { evaluateDispatchForRun, getIncident } from '../src/services/dispatch.service.mjs';
import {
  executeDecision, executePendingForRun, handleDispatchRunCompletion,
  replayIncidentDispatch, buildDispatchQuestion,
} from '../src/services/dispatch-executor.service.mjs';
import { upsertWatchPolicy } from '../src/services/watch-policy.service.mjs';

const LINE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const previousIntegrations = config.integrations;
const previousCap = config.diagnosis.watch_max_active_dispatches;
const user = { id: 900010, role: 'user' };
const WS_DIR = `workspace/.tmp-dispatchexec-${process.pid}`;

const MULTI_HIGH = {
  alert_id: 'ALT-D', check_type: 'multivariate', rule_name: 'MAHALANOBIS_OUTLIER',
  parameter: null, group: '__ALL__', severity: 'high',
  evidence: { contributing_params: [{ name: 'temp_C', z_robust: -0.31 }] },
  interpretation: '多变量联合距离超限',
};

function setup(t) {
  config.integrations = { data_sources: {} };
  config.diagnosis.watch_max_active_dispatches = 10; // test isolation: real dispatch runs may occupy the shared cap
  t.after(() => {
    db.prepare('DELETE FROM dispatch_decisions WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM incidents WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM watch_session_entries WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM diagnostic_runs WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM watch_policies WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM production_line_members WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM production_lines WHERE line_id = ?').run(LINE);
    try { db.prepare('DELETE FROM users WHERE id = ?').run(user.id); } catch { /* shared dev DB */ }
    rmSync(join(PROJECT_ROOT, WS_DIR), { recursive: true, force: true });
    config.integrations = previousIntegrations;
    config.diagnosis.watch_max_active_dispatches = previousCap;
  });
  db.prepare("INSERT OR IGNORE INTO users(id, username, password_hash, role) VALUES (?,?,?, 'user')")
    .run(user.id, `dse_${user.id}`, 'x');
  db.prepare("INSERT OR IGNORE INTO production_lines(line_id, name, created_by_user_id) VALUES (?,?,?)")
    .run(LINE, 'dispatch exec line', user.id);
  db.prepare("INSERT OR IGNORE INTO production_line_members(line_id, user_id, role) VALUES (?,?, 'manage')")
    .run(LINE, user.id);
}

function makeWatchRun(runId, windowTo) {
  const ws = join(WS_DIR, runId);
  mkdirSync(join(PROJECT_ROOT, ws, 'sentinel'), { recursive: true });
  mkdirSync(join(PROJECT_ROOT, ws, '00_input'), { recursive: true });
  writeFileSync(join(PROJECT_ROOT, ws, 'sentinel', 'alert.json'), JSON.stringify({
    alerts: [MULTI_HIGH], generated_at: '2026-12-12T00:00:00.000Z',
  }));
  writeFileSync(join(PROJECT_ROOT, ws, '00_input', 'report_context.json'), JSON.stringify({
    window: { from: '2026-12-11T20:00:00.000Z', to: windowTo },
  }));
  db.prepare(`INSERT INTO diagnostic_runs(run_id,name,scene_name,data_path,workspace_path,status,line_id,owner_user_id)
    VALUES (?,?, 'watch_test', 'data/x.csv', ?, 'completed', ?, ?)`)
    .run(runId, runId, ws, LINE, user.id);
}

function fakeCreateRun(insertRows = true) {
  const calls = [];
  const create = (args) => {
    calls.push(args);
    if (!insertRows) throw new Error('run creation exploded');
    const ws = join(WS_DIR, `dispatched-${calls.length}`);
    db.prepare(`INSERT INTO diagnostic_runs(run_id,name,scene_name,data_path,workspace_path,status,line_id,owner_user_id,analysis_intent)
      VALUES (?,?,?,?,?, 'pending', ?,?,?)`)
      .run(`DSPRUN-${calls.length}`, `d${calls.length}`, args.sceneName, args.dataPath, ws, LINE, user.id, args.analysisIntent);
    return { runId: `DSPRUN-${calls.length}` };
  };
  return { calls, create };
}

async function seedIncident(t, runId = 'DE-W1') {
  upsertWatchPolicy(user, LINE, { task_brief: 'brief' });
  makeWatchRun(runId, '2026-12-12T00:10:00.000Z');
  const report = await evaluateDispatchForRun(runId, { searchConfirmed: async () => null });
  return { report, incidentId: report.incidents[0].incident_id, decisionId: report.decisions[0].decision_id };
}

test('prompt builder: incident facts + no-ask discipline', () => {
  const q = buildDispatchQuestion({
    incident: {
      incident_id: 'INC-1', title: 'MAHALANOBIS_OUTLIER', severity_peak: 'high', status: 'open',
      first_seen_at: 'a', last_seen_at: 'b', windows_detected: 2,
    },
    decision: { intent: 'deep-diagnosis', reason: 'R1 多变量联合超限 → 根因分析' },
    watchRun: { data_path: 'data/x.csv' },
  });
  assert.ok(q.includes('INC-1'));
  assert.ok(q.includes('R1 多变量联合超限'));
  assert.ok(q.includes('incident_context.json'));
  assert.ok(q.includes('禁止调用 AskUserQuestion'));
});

test('pending decision executes: bound to the line, context snapshot written, incident analyzing', async (t) => {
  setup(t);
  const { incidentId } = await seedIncident(t);
  const { calls, create } = fakeCreateRun();
  const triggered = [];
  const results = await executePendingForRun('DE-W1', { createRun: create, trigger: (id) => triggered.push(id) });

  assert.equal(results.executed.length, 1);
  assert.equal(results.executed[0].status, 'dispatched');
  assert.equal(calls.length, 1);
  const created = calls[0];
  assert.equal(created.lineId, LINE);
  assert.equal(created.analysisIntent, 'deep-diagnosis');
  assert.equal(created.ownerUserId.id, user.id);
  assert.equal(created.timeoutMinutes, 60, 'dispatch timeout comes from config (deep-diagnosis needs >30m)');
  assert.ok(created.userQuestion.includes(incidentId));
  assert.ok(created.userQuestion.includes('incident-context/1.0'), 'authoritative context embedded inline');
  assert.ok(created.userQuestion.includes('原样'), 'agent instructed to persist it verbatim');
  assert.equal(triggered.length, 1);

  const detail = getIncident(user, incidentId);
  assert.equal(detail.status, 'analyzing');
  assert.equal(detail.decisions[0].status, 'dispatched');
  assert.equal(detail.decisions[0].dispatched_run_id, 'DSPRUN-1');

  const ctxPath = join(PROJECT_ROOT, WS_DIR, 'dispatched-1', '00_input', 'context', 'incident_context.json');
  assert.ok(existsSync(ctxPath), 'incident_context.json written next to the run');
  const context = JSON.parse(readFileSync(ctxPath, 'utf-8'));
  assert.equal(context.contract_version, 'incident-context/1.0');
  assert.equal(context.incident.incident_id, incidentId);

  // Idempotent: a dispatched decision is never executed again.
  const again = await executeDecision(detail.decisions[0].decision_id, { createRun: create, trigger: () => {} });
  assert.equal(again.status, 'dispatched');
  assert.equal(again.reason, 'not_pending');
});

test('execution cap skips with a replayable record', async (t) => {
  setup(t);
  config.diagnosis.watch_max_active_dispatches = 1;
  await seedIncident(t);
  // An active dispatched run already occupies the only slot.
  db.prepare(`INSERT INTO diagnostic_runs(run_id,name,scene_name,data_path,status,line_id,owner_user_id)
    VALUES ('BUSY-1','busy','dispatch_deepdiagnosis_deadbeef','data/x.csv','running',?,?)`).run(LINE, user.id);

  const { calls, create } = fakeCreateRun();
  const results = await executePendingForRun('DE-W1', { createRun: create, trigger: () => {} });
  assert.equal(results.executed[0].status, 'skipped');
  assert.equal(results.executed[0].reason, 'execution_cap');
  assert.equal(calls.length, 0);
});

test('failed creation is audited; replay creates a NEW decision and succeeds', async (t) => {
  setup(t);
  const { incidentId, decisionId } = await seedIncident(t);
  const broken = fakeCreateRun(false);
  const failed = await executeDecision(decisionId, { createRun: broken.create, trigger: () => {} });
  assert.equal(failed.status, 'failed');

  let detail = getIncident(user, incidentId);
  assert.equal(detail.decisions[0].status, 'failed');

  const good = fakeCreateRun();
  const replayed = await replayIncidentDispatch(user, incidentId, { createRun: good.create, trigger: () => {} });
  assert.equal(replayed.status, 'dispatched');
  detail = getIncident(user, incidentId);
  assert.equal(detail.decisions.length, 2, 'replay is a NEW decision; the failed one is preserved');
  assert.equal(detail.decisions[1].status, 'dispatched');
});

test('completion hook: completed → advised, failed → decision failed', async (t) => {
  setup(t);
  const { incidentId } = await seedIncident(t);
  const { create } = fakeCreateRun();
  await executePendingForRun('DE-W1', { createRun: create, trigger: () => {} });

  // Simulate the dispatched run finishing successfully with a report.
  const ws = join(PROJECT_ROOT, WS_DIR, 'dispatched-1');
  writeFileSync(join(ws, 'report.md'), '# 报告\n提高冷却水流量并复核供气压力\n');
  db.prepare("UPDATE diagnostic_runs SET status='completed', workspace_path=? WHERE run_id='DSPRUN-1'").run(ws);
  const advised = await handleDispatchRunCompletion('DSPRUN-1');
  assert.equal(advised.incident, 'advised');
  assert.equal(getIncident(user, incidentId).status, 'advised');

  // A failed dispatched run flips its decision to failed and returns the
  // incident from analyzing back to open (replayable).
  db.prepare("UPDATE incidents SET status='analyzing' WHERE incident_id = ?").run(incidentId);
  db.prepare(`INSERT INTO diagnostic_runs(run_id,name,scene_name,data_path,status,line_id,owner_user_id,analysis_intent)
    VALUES ('DSPRUN-F','f','dispatch_x','data/x.csv','failed',?,?, 'deep-diagnosis')`).run(LINE, user.id);
  db.prepare("UPDATE dispatch_decisions SET status='dispatched', dispatched_run_id='DSPRUN-F' WHERE decision_id=(SELECT decision_id FROM dispatch_decisions WHERE incident_id=? ORDER BY created_at DESC LIMIT 1)")
    .run(incidentId);
  const failed = await handleDispatchRunCompletion('DSPRUN-F');
  assert.equal(failed.status, 'failed');
  assert.equal(getIncident(user, incidentId).status, 'open', 'failed dispatch returns the incident to open (replayable), never a lying analyzing state');
});
