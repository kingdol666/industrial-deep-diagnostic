// Watch policies (watchdog plan PR2): validation, source binding, schedule
// materialisation and the frozen run-now contract.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { config } from '../../../config/loader.mjs';
import { db } from '../src/db/database.mjs';
import {
  getWatchPolicy, upsertWatchPolicy, enableWatch, disableWatch, watchOverview, watchRunNow,
} from '../src/services/watch-policy.service.mjs';

const LINE = '33333333-3333-4333-8333-333333333333';
const OTHER_LINE = '44444444-4444-4444-8444-444444444444';
const previousIntegrations = config.integrations;
const user = { id: 900003, role: 'user' };
const stranger = { id: 900004, role: 'user' };

function setup(t) {
  config.integrations = {
    data_sources: {
      watchsrc: {
        url: 'https://example.invalid/export', method: 'GET', format: 'csv',
        default_line_id: LINE, default_intent: 'online-diagnosis',
      },
      othersrc: {
        url: 'https://example.invalid/other', method: 'GET', format: 'csv',
        default_line_id: OTHER_LINE, default_intent: 'online-diagnosis',
      },
    },
  };
  t.after(() => {
    // FK discipline: children first, then lines, then users (RESTRICT FKs).
    db.prepare('DELETE FROM data_schedules WHERE line_id IN (?,?)').run(LINE, OTHER_LINE);
    db.prepare('DELETE FROM watch_policies WHERE line_id IN (?,?)').run(LINE, OTHER_LINE);
    db.prepare('DELETE FROM production_line_members WHERE line_id IN (?,?)').run(LINE, OTHER_LINE);
    db.prepare('DELETE FROM production_lines WHERE line_id IN (?,?)').run(LINE, OTHER_LINE);
    // Best-effort: other suites on the shared dev DB may still reference them.
    try { db.prepare('DELETE FROM users WHERE id IN (?,?)').run(user.id, stranger.id); } catch { /* shared dev DB */ }
    config.integrations = previousIntegrations;
  });
  // Lines need owners that exist (FK). Insert minimal users + lines.
  for (const u of [user, stranger]) {
    db.prepare("INSERT OR IGNORE INTO users(id, username, password_hash, role) VALUES (?,?,?, 'user')")
      .run(u.id, `wp_${u.id}`, 'x');
  }
  db.prepare("INSERT OR IGNORE INTO production_lines(line_id, name, created_by_user_id) VALUES (?,?,?)")
    .run(LINE, 'watch line', user.id);
  db.prepare("INSERT OR IGNORE INTO production_line_members(line_id, user_id, role) VALUES (?,?, 'manage')")
    .run(LINE, user.id);
  db.prepare("INSERT OR IGNORE INTO production_lines(line_id, name, created_by_user_id) VALUES (?,?,?)")
    .run(OTHER_LINE, 'other line', stranger.id);
}

const BRIEF = '产线 {{line_name}} 窗口 {{window_from}}..{{window_to}} 快筛；既往经验: {{session_digest}}';

test('valid policy round-trips with defaults and unknown-template hints', (t) => {
  setup(t);
  const policy = upsertWatchPolicy(user, LINE, { task_brief: BRIEF + ' {{mystery_var}}' });
  assert.equal(policy.line_id, LINE);
  assert.equal(policy.task_brief.includes('{{mystery_var}}'), true, 'unknown vars are preserved verbatim');
  assert.equal(policy.cadence_minutes, 15);
  assert.equal(policy.window_rows, 240);
  assert.equal(policy.auto_resolve_windows, 3);
  assert.equal(policy.enabled, false);
  const hint = policy.validation_hints.find((h) => h.message.includes('mystery_var'));
  assert.ok(hint, 'unknown variable surfaces as a warn hint');

  const read = getWatchPolicy(user, LINE);
  assert.deepEqual(read.validation_hints, policy.validation_hints);
});

test('invalid fields answer WATCH_POLICY_INVALID with the field named', (t) => {
  setup(t);
  const bad = [
    [{ task_brief: 'x', cadence_minutes: 4 }, 'cadence_minutes'],
    [{ task_brief: '   ' }, 'task_brief'],
    [{ task_brief: 'x', window_rows: 10 }, 'window_rows'],
    [{ task_brief: 'x', quiet_hours: { start: '25:00', end: '06:00' } }, 'quiet_hours'],
    [{ task_brief: 'x', route_overrides: [{ match: {}, intent: 'nope' }] }, 'intent'],
    [{ task_brief: 'x', route_overrides: [{ match: { severity_min: 'critical' }, intent: 'deep-diagnosis' }] }, 'severity_min'],
    [{ task_brief: 'x', threshold_overrides: { NELSON_R1: { nelson_k: 'high' } } }, 'nelson_k'],
    [{ task_brief: 'x', harness: 'not-an-engine' }, 'harness'],
    [{ task_brief: 'x', session_digest_max_chars: 100 }, 'session_digest_max_chars'],
  ];
  for (const [body, field] of bad) {
    assert.throws(
      () => upsertWatchPolicy(user, LINE, body),
      (err) => err.status === 400 && err.code === 'WATCH_POLICY_INVALID' && err.message.includes(field),
      `expected ${field} rejection`,
    );
  }
});

test('camelCase aliases from the external contract are accepted', (t) => {
  setup(t);
  const policy = upsertWatchPolicy(user, LINE, { taskBrief: 'Camel case brief', cadenceMinutes: 30, windowRows: 300 });
  assert.equal(policy.task_brief, 'Camel case brief');
  assert.equal(policy.cadence_minutes, 30);
  assert.equal(policy.window_rows, 300);
});

test('a source that belongs to another line is rejected', (t) => {
  setup(t);
  assert.throws(
    () => upsertWatchPolicy(user, LINE, { task_brief: 'x', source_id: 'othersrc' }),
    (err) => err.code === 'DATA_SOURCE_LINE_MISMATCH',
  );
});

test('enable requires a saved policy, then materialises exactly one kind=watch schedule', (t) => {
  setup(t);
  assert.throws(() => enableWatch(user, LINE), (err) => err.status === 400 && err.code === 'WATCH_POLICY_MISSING');

  upsertWatchPolicy(user, LINE, { task_brief: BRIEF, cadence_minutes: 20 });
  const first = enableWatch(user, LINE);
  assert.equal(first.schedule.cadence_seconds, 1200);
  const rows = db.prepare("SELECT * FROM data_schedules WHERE line_id=? AND kind='watch'").all(LINE);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].intent, 'online-diagnosis');
  assert.equal(rows[0].source_id, 'watchsrc');
  assert.equal(first.policy.enabled, true);

  // Re-enable reuses the row (no duplicate schedule).
  upsertWatchPolicy(user, LINE, { cadence_minutes: 30 });
  const second = enableWatch(user, LINE);
  const rows2 = db.prepare("SELECT * FROM data_schedules WHERE line_id=? AND kind='watch'").all(LINE);
  assert.equal(rows2.length, 1);
  assert.equal(second.schedule.schedule_id, first.schedule.schedule_id);
  assert.equal(rows2[0].cadence_seconds, 1800, 'cadence change propagates to the schedule');

  const off = disableWatch(user, LINE);
  assert.equal(off.policy.enabled, false);
  const offRow = db.prepare('SELECT enabled FROM data_schedules WHERE schedule_id=?').get(first.schedule.schedule_id);
  assert.equal(offRow.enabled, 0);
});

test('watch schedule carries a configurable run budget (diagnosis.watch_timeout_minutes, default 45)', (t) => {
  setup(t);
  const previous = config.diagnosis.watch_timeout_minutes;
  t.after(() => {
    if (previous === undefined) delete config.diagnosis.watch_timeout_minutes;
    else config.diagnosis.watch_timeout_minutes = previous;
  });
  upsertWatchPolicy(user, LINE, { task_brief: BRIEF, cadence_minutes: 20 });
  const first = enableWatch(user, LINE);
  const row = db.prepare('SELECT timeout_minutes FROM data_schedules WHERE schedule_id=?').get(first.schedule.schedule_id);
  assert.equal(row.timeout_minutes, 45,
    'default budget is 45 min — the old hard-coded 15 cut a productive qwen-flash watch run at 921 s');

  config.diagnosis.watch_timeout_minutes = 60;
  const again = enableWatch(user, LINE);
  const row2 = db.prepare('SELECT timeout_minutes FROM data_schedules WHERE schedule_id=?').get(again.schedule.schedule_id);
  assert.equal(row2.timeout_minutes, 60, 're-enable refreshes the budget from config');
});

test('enable materialises a knowledge policy the runtime can actually honour', (t) => {
  setup(t);
  upsertWatchPolicy(user, LINE, { task_brief: BRIEF, cadence_minutes: 20 });
  const previous = process.env.IDD_TRUSTED_KNOWLEDGE_RUNTIME;
  t.after(() => {
    if (previous === undefined) delete process.env.IDD_TRUSTED_KNOWLEDGE_RUNTIME;
    else process.env.IDD_TRUSTED_KNOWLEDGE_RUNTIME = previous;
  });

  delete process.env.IDD_TRUSTED_KNOWLEDGE_RUNTIME;
  const untrusted = enableWatch(user, LINE);
  const row = db.prepare("SELECT knowledge_policy_json FROM data_schedules WHERE line_id=? AND kind='watch'").get(LINE);
  assert.equal(JSON.parse(row.knowledge_policy_json).mode, 'disabled',
    'an untrusted runtime must not get a policy every cycle would refuse');
  assert.ok(untrusted.warnings?.some((w) => w.includes('IDD_TRUSTED_KNOWLEDGE_RUNTIME')),
    'the downgrade is reported, not silent');

  process.env.IDD_TRUSTED_KNOWLEDGE_RUNTIME = '1';
  const trusted = enableWatch(user, LINE);
  const row2 = db.prepare("SELECT knowledge_policy_json FROM data_schedules WHERE line_id=? AND kind='watch'").get(LINE);
  assert.equal(JSON.parse(row2.knowledge_policy_json).mode, 'on_demand');
  assert.equal(trusted.schedule.schedule_id, untrusted.schedule.schedule_id, 're-enable reuses the schedule row');

  // A harness without an on-demand memory adapter (mock) must downgrade to
  // disabled even in a trusted runtime instead of failing every watch cycle.
  upsertWatchPolicy(user, LINE, { task_brief: BRIEF, cadence_minutes: 20, harness: 'mock' });
  enableWatch(user, LINE);
  const row3 = db.prepare("SELECT harness, knowledge_policy_json FROM data_schedules WHERE line_id=? AND kind='watch'").get(LINE);
  assert.equal(row3.harness, 'mock');
  assert.equal(JSON.parse(row3.knowledge_policy_json).mode, 'disabled',
    'mock has no memory adapter -> watch must run with memory disabled even when runtime is trusted');

  upsertWatchPolicy(user, LINE, { task_brief: BRIEF, cadence_minutes: 20, harness: 'omp' });
  enableWatch(user, LINE);
  const row4 = db.prepare("SELECT harness, knowledge_policy_json FROM data_schedules WHERE line_id=? AND kind='watch'").get(LINE);
  assert.equal(row4.harness, 'omp');
  assert.equal(JSON.parse(row4.knowledge_policy_json).mode, 'on_demand');
});

test('enable without any bound source answers WATCH_SOURCE_UNBOUND', (t) => {
  setup(t);
  config.integrations = { data_sources: {} };
  upsertWatchPolicy(user, LINE, { task_brief: 'brief' });
  assert.throws(() => enableWatch(user, LINE), (err) => err.status === 400 && err.code === 'WATCH_SOURCE_UNBOUND');
});

test('overview is a single read for the frontend; run-now requires auth and an armed schedule (PR3 opens it)', async (t) => {
  setup(t);
  upsertWatchPolicy(user, LINE, { task_brief: 'brief' });
  enableWatch(user, LINE);
  const overview = watchOverview(user, LINE);
  assert.equal(overview.line_id, LINE);
  assert.equal(overview.policy.enabled, true);
  assert.ok(overview.schedule && overview.schedule.enabled === true);
  assert.equal(overview.health.armed, true);
  assert.equal(overview.health.auto_paused, false);
  await assert.rejects(() => watchRunNow(), (err) => err.status === 401 && err.code === 'AUTH_REQUIRED');
});

test('run-now without an armed schedule answers WATCH_NOT_ARMED', async (t) => {
  setup(t);
  upsertWatchPolicy(user, LINE, { task_brief: 'brief' }); // saved but not enabled
  await assert.rejects(() => watchRunNow(user, LINE), (err) => err.status === 400 && err.code === 'WATCH_NOT_ARMED');
});

test('a non-member cannot read or write the policy', (t) => {
  setup(t);
  assert.throws(() => getWatchPolicy(stranger, LINE), (err) => err.status === 404 && err.code === 'LINE_NOT_FOUND');
  assert.throws(() => upsertWatchPolicy(stranger, LINE, { task_brief: 'x' }),
    (err) => err.status === 404 && err.code === 'LINE_NOT_FOUND');
});
