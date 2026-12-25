// 值班会话 + 压缩 (watchdog plan PR4): deterministic compressor, append-only
// log with per-line seq, pre-cycle compaction recorded for replay, digest
// injection into the watch question and the run's digest snapshot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

import { config, PROJECT_ROOT } from '../../../config/loader.mjs';
import { db } from '../src/db/database.mjs';
import { compactSession } from '../src/services/watch-session-compactor.mjs';
import {
  appendEntry, listWatchSession, compactBeforeCycle, computeDigest,
  appendCycleFromRun, getWatchSessionDigest, snapshotDigestForRun,
} from '../src/services/watch-session.service.mjs';
import { upsertWatchPolicy, enableWatch } from '../src/services/watch-policy.service.mjs';
import { tickSchedules } from '../src/services/schedule.service.mjs';

const LINE = '77777777-7777-4777-8777-777777777777';
const previousIntegrations = config.integrations;
const user = { id: 900007, role: 'user' };
const WS_DIR = `workspace/.tmp-watch-session-${process.pid}`;

function setup(t) {
  config.integrations = {
    data_sources: {
      wsline: {
        url: 'https://example.invalid/export', method: 'GET', format: 'csv',
        default_line_id: LINE, default_intent: 'online-diagnosis',
      },
    },
  };
  t.after(() => {
    const scheduleIds = db.prepare('SELECT schedule_id FROM data_schedules WHERE line_id = ?').all(LINE).map((r) => r.schedule_id);
    for (const id of scheduleIds) db.prepare('DELETE FROM data_schedule_runs WHERE schedule_id = ?').run(id);
    db.prepare('DELETE FROM watch_session_entries WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM diagnostic_runs WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM data_schedules WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM watch_policies WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM production_line_members WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM production_lines WHERE line_id = ?').run(LINE);
    // Users may still be referenced by other suites' rows on a shared dev DB —
    // deleting them is best-effort, never a test failure.
    try { db.prepare('DELETE FROM users WHERE id IN (?, 900099)').run(user.id); } catch { /* shared dev DB */ }
    rmSync(join(PROJECT_ROOT, WS_DIR), { recursive: true, force: true });
    config.integrations = previousIntegrations;
  });
  db.prepare("INSERT OR IGNORE INTO users(id, username, password_hash, role) VALUES (?,?,?, 'user')")
    .run(user.id, `ws_${user.id}`, 'x');
  db.prepare("INSERT OR IGNORE INTO production_lines(line_id, name, created_by_user_id) VALUES (?,?,?)")
    .run(LINE, 'session line', user.id);
  db.prepare("INSERT OR IGNORE INTO production_line_members(line_id, user_id, role) VALUES (?,?, 'manage')")
    .run(LINE, user.id);
  db.prepare("INSERT OR IGNORE INTO users(id, username, password_hash, role) VALUES (900099,?,?, 'user')")
    .run(`ws_stranger_${process.pid}`, 'x');
}

function cycleEntry(seq, i) {
  return {
    seq,
    kind: i % 3 === 0 ? 'dispatch' : 'cycle',
    title: `第 ${seq} 轮快筛`,
    created_at: `2026-12-01T00:${String(i % 60).padStart(2, '0')}:00.000Z`,
    content_text: `窗口内容 ${seq} `.repeat(12),
    content: i % 3 === 0
      ? { status: i % 2 ? 'started' : 'suppressed', decision_id: `D-${seq}` }
      : { alerts: { high: 1, warn: 2, by_rule: { 'spc:NELSON_R1': 1 } } },
  };
}

test('compactor: deterministic, budget-bounded, skeleton survives trimming', () => {
  const entries = Array.from({ length: 30 }, (_, i) => cycleEntry(i + 1, i));
  entries.push({
    seq: 31, kind: 'incident', title: 'INC-A', created_at: '2026-12-01T01:00:00.000Z',
    content_text: '事故开启', content: { incident_id: 'INC-A', status: 'open', title: '压力漂移' },
  });
  const a = compactSession(entries, { maxChars: 500, tailEntries: 8 });
  const b = compactSession(entries, { maxChars: 500, tailEntries: 8 });
  assert.deepEqual(a.digest, b.digest, 'same input ⇒ byte-identical digest');
  assert.equal(a.text, b.text, 'same input ⇒ identical text');
  assert.ok(a.text.length <= 500, 'budget respected');
  assert.ok(a.text.includes('值班会话摘要'), 'stats skeleton always present');
  assert.ok(a.text.includes('INC-A(open)'), 'open incidents survive trimming');
  assert.equal(a.digest.stats.cycles.total, 20);
  assert.equal(a.digest.stats.dispatch.total, 10);
  assert.equal(a.digest.stats.alerts.high_total, 20);
  assert.ok(a.trimmed.length > 0, 'tight budget triggers the documented trim order');
  assert.equal(a.input.from_seq, 1);
  assert.equal(a.input.to_seq, 31);
});

test('session log: per-line monotonic seq, newest-first paging, read permission', (t) => {
  setup(t);
  const e1 = appendEntry({ lineId: LINE, kind: 'system', title: '策略启用', content: { event: 'enable' }, text: '策略启用' });
  const e2 = appendEntry({ lineId: LINE, kind: 'cycle', title: '第 1 轮', content: { alerts: { high: 0, warn: 0, by_rule: {} } }, text: '第 1 轮：无告警' });
  assert.equal(e1.seq, 1);
  assert.equal(e2.seq, 2);
  const listed = listWatchSession(user, LINE, { page: 1, pageSize: 10 });
  assert.equal(listed.total, 2);
  assert.deepEqual(listed.items.map((i) => i.seq), [2, 1], 'newest first');
  assert.equal(listed.items[0].kind, 'cycle');
  assert.throws(() => listWatchSession({ id: 900099, role: 'user' }, LINE, {}),
    (err) => err.status === 404 && err.code === 'LINE_NOT_FOUND');
});

test('pre-cycle compaction: records a replayable compaction entry only when new entries exist', (t) => {
  setup(t);
  appendEntry({ lineId: LINE, kind: 'cycle', title: '第 1 轮', content: { alerts: { high: 2, warn: 0, by_rule: { 'spc:NELSON_R1': 2 } } }, text: '第 1 轮：2 high' });

  const first = compactBeforeCycle(LINE);
  assert.ok(first.compaction_seq, 'first compaction recorded');
  assert.ok(first.text.includes('值班会话摘要'));
  const compactionRow = db.prepare("SELECT * FROM watch_session_entries WHERE line_id=? AND kind='compaction'").get(LINE);
  assert.ok(compactionRow);
  const content = JSON.parse(compactionRow.content_json);
  assert.equal(content.input.count, 1);
  assert.ok(compactionRow.digest_snapshot, 'digest snapshot stored on the entry');

  // No new entries → no duplicate compaction entry.
  const second = compactBeforeCycle(LINE);
  assert.equal(second.compaction_seq, first.compaction_seq);
  const count = db.prepare("SELECT COUNT(*) n FROM watch_session_entries WHERE line_id=? AND kind='compaction'").get(LINE).n;
  assert.equal(count, 1);

  // A new cycle → the next compaction is recorded.
  appendEntry({ lineId: LINE, kind: 'cycle', title: '第 2 轮', content: { alerts: { high: 0, warn: 1, by_rule: { 'spc:NELSON_R2': 1 } } }, text: '第 2 轮：1 warn' });
  const third = compactBeforeCycle(LINE);
  assert.notEqual(third.compaction_seq, first.compaction_seq);
  const count2 = db.prepare("SELECT COUNT(*) n FROM watch_session_entries WHERE line_id=? AND kind='compaction'").get(LINE).n;
  assert.equal(count2, 2);
  const digest = getWatchSessionDigest(user, LINE);
  assert.equal(digest.digest.stats.alerts.high_total, 2);
  assert.equal(digest.digest.stats.alerts.warn_total, 1);
});

test('watch run gets the digest in its question and a digest snapshot in the workspace', async (t) => {
  setup(t);
  upsertWatchPolicy(user, LINE, { task_brief: '窗口 {{window_from}}..{{window_to}}\n既往经验: {{session_digest}}', cadence_minutes: 15 });
  const { schedule } = enableWatch(user, LINE);
  appendEntry({ lineId: LINE, kind: 'cycle', title: '历史第 7 轮', content: { alerts: { high: 3, warn: 1, by_rule: { 'spc:NELSON_R1': 3 } } }, text: '历史第 7 轮：3 high' });

  mkdirSync(join(PROJECT_ROOT, WS_DIR), { recursive: true });
  const calls = { create: [], pull: [] };
  const deps = {
    pull: async (args) => {
      calls.pull.push(args);
      return {
        data_path: 'data/x.csv',
        validation: { start: '2026-12-01T02:00:00.000Z', end: '2026-12-01T02:05:00.000Z', rows: 240 },
        incremental: { duplicate: false, window: { from: '2026-12-01T02:00:00.000Z', to: '2026-12-01T02:05:00.000Z' } },
      };
    },
    createRun: (args) => {
      calls.create.push(args);
      db.prepare(`INSERT INTO diagnostic_runs(run_id,name,scene_name,data_path,workspace_path,status,line_id,owner_user_id)
        VALUES ('WSRUN-1','watch run','watch_test','data/x.csv',?, 'running', ?, ?)`)
        .run(WS_DIR, LINE, user.id);
      return { runId: 'WSRUN-1' };
    },
    trigger: () => {},
  };
  await tickSchedules(new Date(Date.now() + 60_000).toISOString(), { lineId: LINE, ...deps });

  assert.equal(calls.create.length, 1);
  const question = calls.create[0].userQuestion;
  assert.ok(question.includes('历史第 7 轮'), 'session digest text injected');
  assert.ok(question.includes('值班会话摘要'), 'digest header present');
  assert.ok(question.includes('禁止调用 AskUserQuestion'), 'discipline still appended');

  const snapshot = join(PROJECT_ROOT, WS_DIR, '00_input', 'context', 'watch_session_digest.json');
  assert.ok(existsSync(snapshot), 'digest snapshot written next to the run');
  const parsed = JSON.parse(readFileSync(snapshot, 'utf-8'));
  assert.equal(parsed.v, 1);
  assert.equal(parsed.stats.alerts.high_total, 3);

  const compactionRow = db.prepare("SELECT COUNT(*) n FROM watch_session_entries WHERE line_id=? AND kind='compaction'").get(LINE).n;
  assert.equal(compactionRow, 1, 'pre-cycle compaction recorded');
});

test('appendCycleFromRun logs a structured cycle entry with alerts and artifact pointers', (t) => {
  setup(t);
  const ws = join(WS_DIR, 'runA');
  mkdirSync(join(PROJECT_ROOT, ws, 'sentinel'), { recursive: true });
  mkdirSync(join(PROJECT_ROOT, ws, '00_input'), { recursive: true });
  writeFileSync(join(PROJECT_ROOT, ws, 'sentinel', 'alert.json'), JSON.stringify({
    alerts: [
      { check_type: 'multivariate', rule_name: 'MAHALANOBIS_OUTLIER', severity: 'high' },
      { check_type: 'spc', rule_name: 'NELSON_R2', severity: 'warn' },
      { check_type: 'spc', rule_name: 'NELSON_R2', severity: 'warn' },
    ],
  }));
  writeFileSync(join(PROJECT_ROOT, ws, '00_input', 'report_context.json'), JSON.stringify({
    window: { from: '2026-12-01T02:00:00.000Z', to: '2026-12-01T02:05:00.000Z' },
  }));
  writeFileSync(join(PROJECT_ROOT, ws, 'report.md'), '# report');
  db.prepare(`INSERT INTO diagnostic_runs(run_id,name,scene_name,data_path,workspace_path,status,line_id,owner_user_id)
    VALUES ('WSRUN-A','watch run','watch_test','data/x.csv',?, 'completed', ?, ?)`)
    .run(ws, LINE, user.id);

  const entry = appendCycleFromRun('WSRUN-A');
  assert.ok(entry);
  assert.equal(entry.kind, 'cycle');
  assert.equal(entry.refs.run_id, 'WSRUN-A');
  assert.equal(entry.content.alerts.high, 1);
  assert.equal(entry.content.alerts.warn, 2);
  assert.equal(entry.content.alerts.by_rule['spc:NELSON_R2'], 2);
  assert.equal(entry.content.artifacts.alert, 'sentinel/alert.json');
  assert.equal(entry.content.artifacts.report, 'report.md');
  assert.equal(entry.content.window.from, '2026-12-01T02:00:00.000Z');

  // Non-watch scenes are not logged.
  db.prepare(`INSERT INTO diagnostic_runs(run_id,name,scene_name,data_path,workspace_path,status,line_id,owner_user_id)
    VALUES ('WSRUN-B','manual','manual_scene','data/x.csv',?, 'completed', ?, ?)`)
    .run(ws, LINE, user.id);
  assert.equal(appendCycleFromRun('WSRUN-B'), null);
});

test('computeDigest on an empty session returns the explicit placeholder', (t) => {
  setup(t);
  const result = computeDigest(LINE);
  assert.equal(result.digest, null);
  assert.equal(result.text, '（暂无值班会话摘要）');
});

test('digest snapshot is deferred until the run workspace exists (completion hook flushes it)', (t) => {
  setup(t);
  const ws = `${WS_DIR}/runDeferred`;
  db.prepare(`INSERT INTO diagnostic_runs(run_id,name,scene_name,data_path,workspace_path,status,line_id,owner_user_id)
    VALUES ('WSRUN-D','watch run','watch_deferred','data/x.csv',NULL,'running',?,?)`).run(LINE, user.id);
  assert.equal(snapshotDigestForRun('WSRUN-D', { v: 1, stats: { alerts: { high_total: 2 } } }), null);
  const snapshot = join(PROJECT_ROOT, ws, '00_input', 'context', 'watch_session_digest.json');
  assert.equal(existsSync(snapshot), false, 'not written while workspace_path is unknown');
  mkdirSync(join(PROJECT_ROOT, ws), { recursive: true });
  db.prepare('UPDATE diagnostic_runs SET workspace_path=?, status=? WHERE run_id=?').run(ws, 'completed', 'WSRUN-D');
  appendCycleFromRun('WSRUN-D');
  assert.ok(existsSync(snapshot), 'flushed on completion once workspace exists');
  assert.equal(JSON.parse(readFileSync(snapshot, 'utf-8')).stats.alerts.high_total, 2);
});
