// Watch runner (watchdog plan PR3): due watch schedules fire an incremental
// pull + task-brief question with the unattended (no-ask) discipline, duplicate
// windows are skipped, and three consecutive failures auto-pause the schedule.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { config } from '../../../config/loader.mjs';
import { db } from '../src/db/database.mjs';
import {
  upsertWatchPolicy, enableWatch, watchRunNow,
} from '../src/services/watch-policy.service.mjs';
import { tickSchedules, schedulerHealth } from '../src/services/schedule.service.mjs';
import { buildWatchQuestion, renderWatchTaskBrief, WATCH_NO_ASK_DISCIPLINE } from '../src/services/watch-prompt.mjs';
import { subscribeServerEvents } from '../src/transport/event-bus.mjs';

const LINE = '66666666-6666-4666-8666-666666666666';
const previousIntegrations = config.integrations;
const user = { id: 900006, role: 'user' };

const PULLED = {
  data_path: 'data/ingest-watch-u900006/window.csv',
  validation: { start: '2026-12-01T00:03:00.000Z', end: '2026-12-01T00:07:00.000Z', rows: 240 },
  incremental: {
    first_run: false, duplicate: false,
    window: { from: '2026-12-01T00:03:00.000Z', to: '2026-12-01T00:07:00.000Z' },
  },
};

function fakeDeps({ pulled = PULLED, fail = null } = {}) {
  const calls = { pull: [], createRun: [], trigger: [] };
  let n = 0;
  return {
    calls,
    deps: {
      pull: async (args) => {
        calls.pull.push(args);
        if (fail) throw fail;
        return pulled;
      },
      createRun: (args) => {
        calls.createRun.push(args);
        n += 1;
        return { runId: `FAKE-${n}` };
      },
      trigger: (runId, owner) => calls.trigger.push({ runId, ownerId: owner?.id }),
    },
  };
}

function setup(t) {
  config.integrations = {
    data_sources: {
      watchline: {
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
    .run(user.id, `wr_${user.id}`, 'x');
  db.prepare("INSERT OR IGNORE INTO production_lines(line_id, name, created_by_user_id) VALUES (?,?,?)")
    .run(LINE, 'watch runner line', user.id);
  db.prepare("INSERT OR IGNORE INTO production_line_members(line_id, user_id, role) VALUES (?,?, 'manage')")
    .run(LINE, user.id);
}

const BRIEF = '产线 {{line_name}} 窗口 {{window_from}}..{{window_to}}（{{window_rows}} 行）{{mystery}}';
const future = (offsetMs = 60_000) => new Date(Date.now() + offsetMs).toISOString();

test('prompt builder: substitutes known vars, preserves unknown, appends discipline', () => {
  const q = buildWatchQuestion({
    taskBrief: 'L {{line_name}} {{window_rows}} {{nope}}',
    lineName: '甲线',
    window: { from: 'a', to: 'b', rows: 120 },
  });
  assert.ok(q.startsWith('L 甲线 120 {{nope}}'));
  assert.ok(q.includes(WATCH_NO_ASK_DISCIPLINE));
  assert.equal(renderWatchTaskBrief('x {{ unknown }}', {}), 'x {{ unknown }}');
});

test('a due watch schedule fires: incremental pull, rendered brief + no-ask question, run records', async (t) => {
  setup(t);
  upsertWatchPolicy(user, LINE, { task_brief: BRIEF, cadence_minutes: 15 });
  const { schedule } = enableWatch(user, LINE);
  const { deps, calls } = fakeDeps();

  const events = [];
  const off = subscribeServerEvents((e) => events.push(e));
  const result = await tickSchedules(future(), { lineId: LINE, ...deps });
  off();
  const mine = result.results.find((r) => r.schedule_id === schedule.schedule_id);
  assert.ok(mine, 'watch schedule fired');
  assert.equal(mine.status, 'started');
  const cycle = events.find((e) => e.type === 'watch_cycle' && e.data.run_id === 'FAKE-1');
  assert.ok(cycle, 'watch_cycle event published');
  assert.equal(cycle.data.line_id, LINE);
  assert.equal(cycle.data.status, 'started');

  assert.equal(calls.pull.length, 1);
  assert.equal(calls.pull[0].incremental, true);
  assert.equal(calls.pull[0].lineId, LINE);
  assert.equal(calls.pull[0].sourceId, 'watchline');

  assert.equal(calls.createRun.length, 1);
  const created = calls.createRun[0];
  assert.equal(created.analysisIntent, 'online-diagnosis');
  assert.equal(created.lineId, LINE);
  assert.equal(created.harness, 'omp');
  assert.equal(created.ownerUserId.id, user.id);
  assert.ok(created.userQuestion.includes('产线 watch runner line'));
  assert.ok(created.userQuestion.includes('2026-12-01T00:03:00.000Z'));
  assert.ok(created.userQuestion.includes('240 行'));
  assert.ok(created.userQuestion.includes('{{mystery}}'), 'unknown template var survives verbatim');
  assert.ok(created.userQuestion.includes('禁止调用 AskUserQuestion'), 'unattended discipline present');
  assert.deepEqual(calls.trigger, [{ runId: 'FAKE-1', ownerId: user.id }]);

  const rows = db.prepare('SELECT status, run_id FROM data_schedule_runs WHERE schedule_id = ?').all(schedule.schedule_id);
  assert.deepEqual(rows.map((r) => r.status), ['started']);
  assert.equal(rows[0].run_id, 'FAKE-1');
  const sched = db.prepare('SELECT last_status, next_run_at FROM data_schedules WHERE schedule_id = ?').get(schedule.schedule_id);
  assert.equal(sched.last_status, 'started');
  assert.ok(sched.next_run_at > future(0), 'next run advanced by cadence');

  const health = schedulerHealth();
  assert.ok(health.watch.armed >= 1);
});

test('a duplicate window is skipped: no analysis run, neutral schedule status', async (t) => {
  setup(t);
  upsertWatchPolicy(user, LINE, { task_brief: BRIEF });
  const { schedule } = enableWatch(user, LINE);
  const duplicated = {
    ...PULLED,
    incremental: { ...PULLED.incremental, duplicate: true },
  };
  const { deps, calls } = fakeDeps({ pulled: duplicated });

  const result = await tickSchedules(future(), { lineId: LINE, ...deps });
  const mine = result.results.find((r) => r.schedule_id === schedule.schedule_id);
  assert.equal(mine.status, 'skipped');
  assert.equal(mine.reason, 'duplicate_window');
  assert.equal(calls.createRun.length, 0, 'no budget spent on an identical window');
  const rows = db.prepare('SELECT status FROM data_schedule_runs WHERE schedule_id = ?').all(schedule.schedule_id);
  assert.deepEqual(rows.map((r) => r.status), ['skipped']);
  const sched = db.prepare('SELECT last_status, last_error FROM data_schedules WHERE schedule_id = ?').get(schedule.schedule_id);
  assert.equal(sched.last_status, 'skipped');
  assert.equal(sched.last_error, 'duplicate_window');
});

test('three consecutive failures auto-pause the schedule and clear policy.enabled', async (t) => {
  setup(t);
  upsertWatchPolicy(user, LINE, { task_brief: BRIEF, cadence_minutes: 10 });
  const { schedule } = enableWatch(user, LINE);
  const failing = fakeDeps({ fail: new Error('source down') });

  await tickSchedules(future(60_000), { lineId: LINE, ...failing.deps });
  await tickSchedules(future(2_000_000), { lineId: LINE, ...failing.deps });
  const events = [];
  const off = subscribeServerEvents((e) => events.push(e));
  const third = await tickSchedules(future(4_000_000), { lineId: LINE, ...failing.deps });
  off();
  const mine = third.results.find((r) => r.schedule_id === schedule.schedule_id);
  assert.equal(mine.status, 'failed');
  assert.equal(mine.auto_paused, true);
  const paused = events.find((e) => e.type === 'watch_health' && e.data.status === 'auto_paused');
  assert.ok(paused, 'watch_health auto_paused event published');
  assert.equal(paused.data.line_id, LINE);

  const sched = db.prepare('SELECT enabled, last_status FROM data_schedules WHERE schedule_id = ?').get(schedule.schedule_id);
  assert.equal(sched.enabled, 0);
  assert.equal(sched.last_status, 'auto_paused');
  const policy = db.prepare('SELECT enabled FROM watch_policies WHERE line_id = ?').get(LINE);
  assert.equal(policy.enabled, 0);
  const health = schedulerHealth();
  assert.ok(health.watch.auto_paused >= 1);
});

test('run-now executes one cycle through the same dispatcher', async (t) => {
  setup(t);
  upsertWatchPolicy(user, LINE, { task_brief: BRIEF });
  enableWatch(user, LINE);
  const { deps, calls } = fakeDeps();

  const result = await watchRunNow(user, LINE, deps);
  assert.equal(result.status, 'started');
  assert.equal(result.run_id, 'FAKE-1');
  assert.equal(calls.createRun.length, 1);
});
