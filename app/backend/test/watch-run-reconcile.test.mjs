// Watchdog hotfix: schedule rows reconcile with the child run's TERMINAL state.
// Before this, `last_status` stuck at 'started' and provider failures could
// never trip the consecutive-failure auto-pause.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { config } from '../../../config/loader.mjs';
import { db } from '../src/db/database.mjs';
import { upsertWatchPolicy } from '../src/services/watch-policy.service.mjs';
import { reconcileRunOutcome } from '../src/services/schedule.service.mjs';

const LINE = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const previousIntegrations = config.integrations;
const user = { id: 900040, role: 'user' };

function setup(t) {
  config.integrations = {
    data_sources: {
      recline: {
        url: 'https://example.invalid/export', method: 'GET', format: 'csv',
        default_line_id: LINE, default_intent: 'online-diagnosis',
      },
    },
  };
  t.after(() => {
    const ids = db.prepare('SELECT schedule_id FROM data_schedules WHERE line_id = ?').all(LINE).map((r) => r.schedule_id);
    for (const id of ids) db.prepare('DELETE FROM data_schedule_runs WHERE schedule_id = ?').run(id);
    db.prepare('DELETE FROM data_schedules WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM watch_policies WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM production_line_members WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM production_lines WHERE line_id = ?').run(LINE);
    try { db.prepare('DELETE FROM users WHERE id = ?').run(user.id); } catch { /* shared dev DB */ }
    config.integrations = previousIntegrations;
  });
  db.prepare("INSERT OR IGNORE INTO users(id, username, password_hash, role) VALUES (?,?,?, 'user')")
    .run(user.id, `rec_${user.id}`, 'x');
  db.prepare("INSERT OR IGNORE INTO production_lines(line_id, name, created_by_user_id) VALUES (?,?,?)")
    .run(LINE, 'reconcile line', user.id);
  db.prepare("INSERT OR IGNORE INTO production_line_members(line_id, user_id, role) VALUES (?,?, 'manage')")
    .run(LINE, user.id);
}

function makeWatchSchedule() {
  upsertWatchPolicy(user, LINE, { task_brief: 'brief', cadence_minutes: 10 });
  const scheduleId = randomUUID();
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO data_schedules
    (schedule_id, line_id, source_id, intent, harness, cadence_seconds, params_json,
     knowledge_policy_json, question, report_language, timeout_minutes, enabled,
     next_run_at, owner_user_id, created_at, updated_at, kind)
    VALUES (?,?, 'recline','online-diagnosis','omp',600,'{}','{}',NULL,'zh',15,1,?,?,?,?,'watch')`)
    .run(scheduleId, LINE, now, user.id, now, now);
  db.prepare('UPDATE watch_policies SET enabled=1 WHERE line_id=?').run(LINE);
  return scheduleId;
}

function markStarted(scheduleId, runId) {
  db.prepare(`INSERT INTO data_schedule_runs (schedule_id, run_id, status, started_at, finished_at, error)
    VALUES (?,?,'started',?,NULL,NULL)`).run(scheduleId, runId, new Date().toISOString());
}

test('completed run reconciles the schedule row to completed', (t) => {
  setup(t);
  const scheduleId = makeWatchSchedule();
  markStarted(scheduleId, 'REC-RUN-1');
  const result = reconcileRunOutcome('REC-RUN-1', { status: 'completed' });
  assert.equal(result.status, 'completed');
  const runRow = db.prepare('SELECT status, finished_at FROM data_schedule_runs WHERE run_id=?').get('REC-RUN-1');
  assert.equal(runRow.status, 'completed');
  assert.ok(runRow.finished_at);
  const sched = db.prepare('SELECT last_status, last_error FROM data_schedules WHERE schedule_id=?').get(scheduleId);
  assert.equal(sched.last_status, 'completed');
  assert.equal(sched.last_error, null);
});

test('three failed runs trip the consecutive-failure auto-pause', (t) => {
  setup(t);
  const scheduleId = makeWatchSchedule();
  for (const runId of ['REC-F1', 'REC-F2', 'REC-F3']) {
    markStarted(scheduleId, runId);
    reconcileRunOutcome(runId, { status: 'failed', error: '422 ExceededBudget' });
  }
  const sched = db.prepare('SELECT enabled, last_status, last_error FROM data_schedules WHERE schedule_id=?').get(scheduleId);
  assert.equal(sched.last_status, 'auto_paused');
  assert.equal(sched.enabled, 0);
  assert.match(sched.last_error, /ExceededBudget/);
  const policy = db.prepare('SELECT enabled FROM watch_policies WHERE line_id=?').get(LINE);
  assert.equal(policy.enabled, 0, 'policy disarmed together with the schedule');
  const runRow = db.prepare('SELECT status FROM data_schedule_runs WHERE run_id=?').get('REC-F3');
  assert.equal(runRow.status, 'failed');
});

test('a completed run resets the failure streak', (t) => {
  setup(t);
  const scheduleId = makeWatchSchedule();
  markStarted(scheduleId, 'REC-M1');
  reconcileRunOutcome('REC-M1', { status: 'failed', error: 'e1' });
  markStarted(scheduleId, 'REC-M2');
  reconcileRunOutcome('REC-M2', { status: 'failed', error: 'e2' });
  markStarted(scheduleId, 'REC-M3');
  reconcileRunOutcome('REC-M3', { status: 'completed' });
  markStarted(scheduleId, 'REC-M4');
  reconcileRunOutcome('REC-M4', { status: 'failed', error: 'e3' });
  const sched = db.prepare('SELECT enabled, last_status FROM data_schedules WHERE schedule_id=?').get(scheduleId);
  assert.equal(sched.enabled, 1, 'interrupted streak does not pause');
  assert.equal(sched.last_status, 'failed');
});

test('runs with no schedule row are a no-op', () => {
  assert.equal(reconcileRunOutcome('NO-SUCH-RUN', { status: 'failed' }), null);
});

// ── #39b guard (2026-12-12 live round): the two false-success forks in the
// completion handler (missing required artifacts / missing report.md) emit a
// failure but used to skip reconcileRunOutcome + watch-session bookkeeping —
// `last_status` stuck at 'started' and the failed unattended cycle was
// invisible in the 值班会话. Source-level guard: both forks must be hooked.
test('false-success forks reconcile the schedule row and log the watch cycle (#39b)', async (t) => {
  setup(t);
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/services/diagnosis.service.mjs', import.meta.url), 'utf8');
  const gateIdx = src.indexOf('const missingRequired = missingRequiredArtifacts(');
  assert.ok(gateIdx > 0, 'artifact gate found');
  // Both false-success fork bodies live between the gate and the next `status`
  // event handler; each must reconcile and append the cycle.
  const region = src.slice(gateIdx, src.indexOf('reconcileRunOutcome', gateIdx) + 4000);
  const forks = region.split('Run ended without required artifacts').length - 1
    + region.split('Agent ended without producing report.md').length - 1;
  assert.equal(forks, 2, 'both false-success forks present');
  const reconciles = (region.match(/reconcileRunOutcome\(runId, \{ status: 'failed'/g) || []).length;
  const appends = (region.match(/appendCycleFromRun\(runId\)/g) || []).length;
  assert.ok(reconciles >= 2, `both forks call reconcileRunOutcome (found ${reconciles})`);
  assert.ok(appends >= 2, `both forks call appendCycleFromRun (found ${appends})`);
});

// ── Dispatch-lifecycle guard (2026-12-20 round-6 live): a dispatched child run
// that dies via either false-success fork used to leave dispatch_decisions stuck
// at 'dispatched' and the incident at 'analyzing' (live: runs 400090b9 /
// 515ca77d failed for gateway errors). Both forks must close the dispatch
// lifecycle via handleDispatchRunCompletion(runId) (decision failed + incident
// reopened for replay).
test('false-success forks close the dispatch lifecycle for dispatched runs', async (t) => {
  setup(t);
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/services/diagnosis.service.mjs', import.meta.url), 'utf8');
  const gateIdx = src.indexOf('const missingRequired = missingRequiredArtifacts(');
  assert.ok(gateIdx > 0, 'artifact gate found');
  const region = src.slice(gateIdx, src.indexOf('reconcileRunOutcome', gateIdx) + 4000);
  const hooks = (region.match(/handleDispatchRunCompletion\(runId\)/g) || []).length;
  assert.ok(hooks >= 2, `both false-success forks call handleDispatchRunCompletion (found ${hooks})`);
});
