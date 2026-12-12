// Watchdog E2E (plan PR12) — the five acceptance scenarios at service level:
// T1 normal window, T2 abnormal window → incident + dispatched run → advised,
// T3 recurrence escalation, T4 auto-resolve after clean windows, T5 session
// replay/determinism. Uses fake run creation/trigger; no engine budget.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { config, PROJECT_ROOT } from '../../../config/loader.mjs';
import { db } from '../src/db/database.mjs';
import { upsertWatchPolicy, enableWatch } from '../src/services/watch-policy.service.mjs';
import { tickSchedules } from '../src/services/schedule.service.mjs';
import { evaluateDispatchForRun, getIncident } from '../src/services/dispatch.service.mjs';
import { executePendingForRun, handleDispatchRunCompletion } from '../src/services/dispatch-executor.service.mjs';
import { appendEntry, compactBeforeCycle, computeDigest, listWatchSession } from '../src/services/watch-session.service.mjs';
import { compactSession } from '../src/services/watch-session-compactor.mjs';
import { subscribeServerEvents } from '../src/transport/event-bus.mjs';

const LINE = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const previousIntegrations = config.integrations;
const user = { id: 900030, role: 'user' };
const WS_DIR = `workspace/.tmp-watchdog-e2e-${process.pid}`;

const MULTI_HIGH = {
  alert_id: 'ALT-E2E', check_type: 'multivariate', rule_name: 'MAHALANOBIS_OUTLIER',
  parameter: null, group: '__ALL__', severity: 'high',
  evidence: { contributing_params: [{ name: 'temp_C', z_robust: -0.31 }] },
};

function setup(t) {
  config.integrations = {
    data_sources: {
      e2eline: {
        url: 'https://example.invalid/export', method: 'GET', format: 'csv',
        default_line_id: LINE, default_intent: 'online-diagnosis',
      },
    },
  };
  config.diagnosis.watch_max_active_dispatches = 10; // test isolation: real dispatch runs may occupy the shared cap
  t.after(() => {
    const ids = db.prepare('SELECT schedule_id FROM data_schedules WHERE line_id = ?').all(LINE).map((r) => r.schedule_id);
    for (const id of ids) db.prepare('DELETE FROM data_schedule_runs WHERE schedule_id = ?').run(id);
    db.prepare('DELETE FROM dispatch_decisions WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM incidents WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM watch_session_entries WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM diagnostic_runs WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM data_schedules WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM watch_policies WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM production_line_members WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM production_lines WHERE line_id = ?').run(LINE);
    try { db.prepare('DELETE FROM users WHERE id = ?').run(user.id); } catch { /* shared dev DB */ }
    rmSync(join(PROJECT_ROOT, WS_DIR), { recursive: true, force: true });
    config.integrations = previousIntegrations;
  });
  db.prepare("INSERT OR IGNORE INTO users(id, username, password_hash, role) VALUES (?,?,?, 'user')")
    .run(user.id, `e2e_${user.id}`, 'x');
  db.prepare("INSERT OR IGNORE INTO production_lines(line_id, name, created_by_user_id) VALUES (?,?,?)")
    .run(LINE, 'watchdog e2e line', user.id);
  db.prepare("INSERT OR IGNORE INTO production_line_members(line_id, user_id, role) VALUES (?,?, 'manage')")
    .run(LINE, user.id);
}

let runSeq = 0;
/** A fake watch run with an alert payload; returns its workspace dir. */
function seedWatchRun(runId, { alerts = [], windowTo = null } = {}) {
  runSeq += 1;
  const ws = join(WS_DIR, runId);
  mkdirSync(join(PROJECT_ROOT, ws, 'sentinel'), { recursive: true });
  mkdirSync(join(PROJECT_ROOT, ws, '00_input'), { recursive: true });
  writeFileSync(join(PROJECT_ROOT, ws, 'sentinel', 'alert.json'), JSON.stringify({
    contract_version: '1.0', alerts, generated_at: '2026-12-12T00:00:00.000Z',
  }));
  writeFileSync(join(PROJECT_ROOT, ws, '00_input', 'report_context.json'), JSON.stringify({
    window: { from: '2026-12-12T00:00:00.000Z', to: windowTo ?? `2026-12-12T0${runSeq % 10}:30:00.000Z` },
  }));
  writeFileSync(join(PROJECT_ROOT, ws, 'report.md'), `# 报告 ${runId}\n快筛完成\n`);
  db.prepare(`INSERT INTO diagnostic_runs(run_id,name,scene_name,data_path,workspace_path,status,line_id,owner_user_id,user_id)
    VALUES (?,?, 'watch_e2e', 'data/x.csv', ?, 'completed', ?, ?, ?)`)
    .run(runId, runId, ws, LINE, user.id, String(user.id));
  return ws;
}

async function evaluate(runId) {
  return evaluateDispatchForRun(runId, { searchConfirmed: async () => null });
}

function fakeDispatcher() {
  const calls = [];
  let n = 0;
  return {
    calls,
    deps: {
      createRun: (args) => {
        calls.push(args);
        n += 1;
        const ws = join(WS_DIR, `dispatched-${n}`);
        mkdirSync(join(PROJECT_ROOT, ws), { recursive: true });
        db.prepare(`INSERT INTO diagnostic_runs(run_id,name,scene_name,data_path,workspace_path,status,line_id,owner_user_id,user_id,analysis_intent)
          VALUES (?,?,?,?,?,'pending',?,?,?,?)`)
          .run(`DSP-${n}`, `d${n}`, args.sceneName, args.dataPath, ws, LINE, user.id, String(user.id), args.analysisIntent);
        return { runId: `DSP-${n}` };
      },
      trigger: () => {},
    },
  };
}

test('T1 normal window: a watch cycle fires, logs a cycle entry, opens no incident', async (t) => {
  setup(t);
  upsertWatchPolicy(user, LINE, { task_brief: '窗口 {{window_from}}..{{window_to}} 快筛\n既往: {{session_digest}}' });
  const { schedule } = enableWatch(user, LINE);
  const dispatched = fakeDispatcher();
  const pulled = {
    data_path: 'data/x.csv',
    validation: { start: '2026-12-12T01:00:00.000Z', end: '2026-12-12T01:05:00.000Z', rows: 240 },
    incremental: { duplicate: false, window: { from: '2026-12-12T01:00:00.000Z', to: '2026-12-12T01:05:00.000Z' } },
  };
  const events = [];
  const off = subscribeServerEvents((e) => events.push(e));
  const result = await tickSchedules(new Date(Date.now() + 60_000).toISOString(), {
    lineId: LINE,
    pull: async () => pulled,
    createRun: (args) => {
      dispatched.calls.push(args);
      return { runId: 'WATCH-T1' };
    },
    trigger: () => {},
  });
  off();
  const fired = result.results.find((r) => r.schedule_id === schedule.schedule_id);
  assert.equal(fired.status, 'started');
  assert.ok(events.some((e) => e.type === 'watch_cycle' && e.data.run_id === 'WATCH-T1'));

  // The run completes clean (no alerts) — chokepoint logging is exercised via
  // the direct append path used by the real chokepoint.
  seedWatchRun('WATCH-T1', { alerts: [] });
  const { appendCycleFromRun } = await import('../src/services/watch-session.service.mjs');
  appendCycleFromRun('WATCH-T1');
  const report = await evaluate('WATCH-T1');
  assert.equal(report.incidents.length, 0);
  assert.equal(report.decisions.length, 0);

  const session = listWatchSession(user, LINE, { page: 1, pageSize: 10 });
  const cycle = session.items.find((i) => i.kind === 'cycle');
  assert.ok(cycle, 'cycle entry exists');
  assert.equal(cycle.content.alerts.total, 0);
});

test('T2 abnormal window → incident → dispatch → advised; T3 recurrence escalates; T4 clean windows resolve', async (t) => {
  setup(t);
  upsertWatchPolicy(user, LINE, { task_brief: 'brief', auto_resolve_windows: 2 });
  enableWatch(user, LINE);

  // T2: abnormal window.
  seedWatchRun('E2E-W1', { alerts: [MULTI_HIGH], windowTo: '2026-12-12T02:05:00.000Z' });
  const w1 = await evaluate('E2E-W1');
  assert.equal(w1.incidents.length, 1);
  assert.equal(w1.incidents[0].action, 'created');
  assert.equal(w1.decisions[0].status, 'pending');
  assert.equal(w1.decisions[0].intent, 'deep-diagnosis');

  const dispatched = fakeDispatcher();
  await executePendingForRun('E2E-W1', dispatched.deps);
  assert.equal(dispatched.calls.length, 1);
  const incidentId = w1.incidents[0].incident_id;
  let detail = getIncident(user, incidentId);
  assert.equal(detail.status, 'analyzing');
  assert.equal(detail.decisions[0].status, 'dispatched');

  // The dispatched run completes with a report → advised.
  const ws = join(WS_DIR, 'dispatched-1');
  writeFileSync(join(PROJECT_ROOT, ws, 'report.md'), '# 报告\n建议复核供气压力\n');
  db.prepare("UPDATE diagnostic_runs SET status='completed', workspace_path=? WHERE run_id='DSP-1'").run(ws);
  await handleDispatchRunCompletion('DSP-1');
  detail = getIncident(user, incidentId);
  assert.equal(detail.status, 'advised');

  // T3: same signature again in the next window → escalation decision.
  seedWatchRun('E2E-W2', { alerts: [{ ...MULTI_HIGH, alert_id: 'ALT-E2E-2' }], windowTo: '2026-12-12T03:05:00.000Z' });
  const w2 = await evaluate('E2E-W2');
  assert.equal(w2.incidents[0].action, 'updated');
  assert.equal(w2.decisions[0].intent, 'improvement-advisory');
  assert.equal(w2.decisions[0].status, 'pending');

  // T4: two clean windows (auto_resolve_windows=2) → auto_resolved.
  seedWatchRun('E2E-W3', { alerts: [], windowTo: '2026-12-12T04:05:00.000Z' });
  await evaluate('E2E-W3');
  assert.equal(getIncident(user, incidentId).status, 'advised');
  seedWatchRun('E2E-W4', { alerts: [], windowTo: '2026-12-12T05:05:00.000Z' });
  await evaluate('E2E-W4');
  const resolved = getIncident(user, incidentId);
  assert.equal(resolved.status, 'auto_resolved');
  assert.equal(resolved.resolved_by, 'auto');

  // Session log is complete: dispatch + incident entries present.
  const session = listWatchSession(user, LINE, { page: 1, pageSize: 100 });
  const kinds = new Set(session.items.map((i) => i.kind));
  for (const kind of ['dispatch', 'incident']) assert.ok(kinds.has(kind), `session has ${kind} entries`);
});

test('T5 session replay: compaction snapshot rebuilds the exact context (deterministic)', (t) => {
  setup(t);
  upsertWatchPolicy(user, LINE, { task_brief: 'brief', session_digest_max_chars: 900, session_tail_entries: 6 });
  for (let i = 1; i <= 6; i += 1) {
    appendEntry({
      lineId: LINE,
      kind: i % 4 === 0 ? 'incident' : 'cycle',
      title: `第 ${i} 轮`,
      refs: { run_id: `R${i}` },
      content: i % 4 === 0
        ? { incident_id: `INC-R${i}`, status: 'open', title: 'sig' }
        : { alerts: { high: 1, warn: 2, by_rule: { 'spc:NELSON_R1': 1 } } },
      text: `第 ${i} 轮摘要 `.repeat(6),
    });
  }
  const first = compactBeforeCycle(LINE);
  assert.ok(first.compaction_seq, 'compaction entry recorded');
  assert.ok(first.digest, 'digest object produced');

  // Rebuild from entries BEFORE the compaction entry with the same budgets:
  const rows = db.prepare('SELECT * FROM watch_session_entries WHERE line_id = ? AND seq < ? ORDER BY seq ASC')
    .all(LINE, first.compaction_seq)
    .map((row) => ({ ...row, content: JSON.parse(row.content_json) }));
  const rebuilt = compactSession(rows, { maxChars: 900, tailEntries: 6 });
  assert.equal(rebuilt.text, first.text, 'replay reproduces the exact digest text');
  assert.deepEqual(rebuilt.digest.stats, first.digest.stats, 'stats are reproducible');

  // Determinism across independent computations.
  const again = computeDigest(LINE);
  assert.equal(again.text, computeDigest(LINE).text);
});