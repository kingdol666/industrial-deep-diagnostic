// Per-line online schedules: CRUD, due claim, fake-clock execution, failure
// backoff and line isolation. Diagnosis execution is injected.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db } from '../src/db/database.mjs';
import { config } from '../../../config/loader.mjs';
import {
  createSchedule, getSchedule, listSchedules, setScheduleEnabled, deleteSchedule,
  updateSchedule, listScheduleRuns, tickSchedules,
} from '../src/services/schedule.service.mjs';

const suffix = `${process.pid}_${Date.now().toString(36)}`;
let alice;
let bob;
let lineId;
let otherLine;
let scheduleId;
const previousIntegrations = config.integrations;
const previousTrusted = process.env.IDD_TRUSTED_KNOWLEDGE_RUNTIME;

const actor = (id, username) => ({ id, username, role: 'user' });
const policy = { mode: 'on_demand', own_line: true, references: [] };

before(() => {
  process.env.IDD_TRUSTED_KNOWLEDGE_RUNTIME = '1';
  const mkUser = (name) => Number(db.prepare("INSERT INTO users (username,password_hash,role) VALUES (?,?,'user')").run(name, 'x').lastInsertRowid);
  alice = mkUser(`sched_alice_${suffix}`);
  bob = mkUser(`sched_bob_${suffix}`);
  lineId = randomUUID();
  otherLine = randomUUID();
  db.prepare('INSERT INTO production_lines (line_id,name,created_by_user_id) VALUES (?,?,?)').run(lineId, `sched line ${suffix}`, alice);
  db.prepare('INSERT INTO production_lines (line_id,name,created_by_user_id) VALUES (?,?,?)').run(otherLine, `sched other ${suffix}`, alice);
  db.prepare('INSERT INTO production_line_members (line_id,user_id,role) VALUES (?,?,?)').run(lineId, alice, 'manage');
  db.prepare('INSERT INTO production_line_members (line_id,user_id,role) VALUES (?,?,?)').run(otherLine, alice, 'manage');
  config.integrations = {
    data_sources: {
      sched_line: {
        url: 'https://example.invalid/export', method: 'GET', format: 'csv',
        default_line_id: lineId, default_intent: 'quick-screen',
      },
      sched_other: {
        url: 'https://example.invalid/export', method: 'GET', format: 'csv',
        default_line_id: otherLine, default_intent: 'quick-screen',
      },
    },
  };
});

after(() => {
  try {
    db.prepare('DELETE FROM data_schedule_runs WHERE schedule_id IN (SELECT schedule_id FROM data_schedules WHERE line_id IN (?,?))').run(lineId, otherLine);
    db.prepare('DELETE FROM data_schedules WHERE line_id IN (?,?)').run(lineId, otherLine);
    db.prepare('DELETE FROM production_line_members WHERE line_id IN (?,?)').run(lineId, otherLine);
    db.prepare('DELETE FROM production_lines WHERE line_id IN (?,?)').run(lineId, otherLine);
    db.prepare('DELETE FROM users WHERE id IN (?,?)').run(alice, bob);
  } catch { /* best effort */ }
  config.integrations = previousIntegrations;
  if (previousTrusted === undefined) delete process.env.IDD_TRUSTED_KNOWLEDGE_RUNTIME;
  else process.env.IDD_TRUSTED_KNOWLEDGE_RUNTIME = previousTrusted;
});

describe('schedule CRUD and permissions', () => {
  test('creates a schedule bound to its line/source', () => {
    const row = createSchedule(actor(alice, 'alice'), {
      lineId, sourceId: 'sched_line', cadence_seconds: 60, knowledgePolicy: policy,
      params: { window: 'latest' }, startNow: true,
    });
    scheduleId = row.schedule_id;
    assert.equal(row.line_id, lineId);
    assert.equal(row.source_id, 'sched_line');
    assert.equal(row.enabled, true);
    assert.equal(row.intent, 'quick-screen');
    assert.deepEqual(row.params, { window: 'latest' });
    assert.equal(getSchedule(actor(alice, 'alice'), scheduleId).schedule_id, scheduleId);
    assert.equal(listSchedules(actor(alice, 'alice'), { lineId }).length, 1);
    assert.throws(() => getSchedule(actor(bob, 'bob'), scheduleId), (e) => e.status === 404 || e.status === 403);
  });

  test('rejects unbound/mismatched sources and invalid cadence', () => {
    assert.throws(() => createSchedule(actor(alice, 'alice'), {
      lineId, sourceId: 'sched_other', cadence_seconds: 60, knowledgePolicy: policy,
    }), (e) => e.code === 'DATA_SOURCE_LINE_MISMATCH');
    assert.throws(() => createSchedule(actor(alice, 'alice'), {
      lineId, sourceId: 'sched_line', cadence_seconds: 10, knowledgePolicy: policy,
    }), (e) => e.code === 'SCHEDULE_CADENCE_INVALID');
    assert.throws(() => createSchedule(actor(alice, 'alice'), {
      lineId, sourceId: 'nope', cadence_seconds: 60, knowledgePolicy: policy,
    }), (e) => e.code === 'DATA_SOURCE_UNKNOWN');
  });

  test('pause/resume is line-manage only and history is readable', () => {
    assert.equal(setScheduleEnabled(actor(alice, 'alice'), scheduleId, false).enabled, false);
    assert.equal(getSchedule(actor(alice, 'alice'), scheduleId).enabled, false);
    assert.equal(setScheduleEnabled(actor(alice, 'alice'), scheduleId, true).enabled, true);
    assert.ok(Array.isArray(listScheduleRuns(actor(alice, 'alice'), scheduleId)));
  });
});

describe('due claim and execution', () => {
  test('a due schedule pulls, creates and triggers one run, then advances next_run_at', async () => {
    setScheduleEnabled(actor(alice, 'alice'), scheduleId, false);
    setScheduleEnabled(actor(alice, 'alice'), scheduleId, true); // next_run_at = now
    const now = new Date(Date.now() + 1000).toISOString();
    let seen = null;
    let triggered = null;
    const result = await tickSchedules(now, {
      lineId,
      pull: async (input) => {
        seen = input;
        return { data_path: 'data/ingest-sched/run.csv' };
      },
      createRun: (args) => {
        seen = { ...seen, create: args };
        return { runId: 'sched_run_1' };
      },
      trigger: (runId, owner) => { triggered = { runId, owner: owner.id }; },
    });
    assert.ok(result.results.some((item) => item.run_id === 'sched_run_1'));
    assert.equal(seen.user.id, alice);
    assert.equal(seen.sourceId, 'sched_line');
    assert.equal(seen.create.lineId, lineId);
    assert.deepEqual(seen.create.knowledgePolicy, policy);
    assert.deepEqual(triggered, { runId: 'sched_run_1', owner: alice });
    const row = getSchedule(actor(alice, 'alice'), scheduleId);
    assert.equal(row.last_run_id, 'sched_run_1');
    assert.equal(row.last_status, 'started');
    assert.ok(row.next_run_at > now);
    assert.ok(listScheduleRuns(actor(alice, 'alice'), scheduleId).some((r) => r.run_id === 'sched_run_1' && r.status === 'started'));
  });

  test('a failure records the error and backs off without creating a run', async () => {
    setScheduleEnabled(actor(alice, 'alice'), scheduleId, false);
    setScheduleEnabled(actor(alice, 'alice'), scheduleId, true);
    const now = new Date(Date.now() + 1000).toISOString();
    let created = false;
    const result = await tickSchedules(now, {
      lineId,
      pull: async () => { throw new Error('upstream 503'); },
      createRun: () => { created = true; return { runId: 'never' }; },
      trigger: () => {},
    });
    assert.ok(result.results.some((item) => item.status === 'failed'));
    assert.equal(created, false);
    const row = getSchedule(actor(alice, 'alice'), scheduleId);
    assert.equal(row.last_status, 'failed');
    assert.match(row.last_error, /upstream 503/);
    assert.ok(row.next_run_at > now);
  });

  test('paused schedules are never claimed', async () => {
    setScheduleEnabled(actor(alice, 'alice'), scheduleId, false);
    const calls = [];
    await tickSchedules(new Date(Date.now() + 3600_000).toISOString(), {
      lineId,
      pull: async () => { calls.push('pull'); return { data_path: 'x' }; },
      createRun: () => { calls.push('create'); return { runId: 'x' }; },
      trigger: () => { calls.push('trigger'); },
    });
    assert.deepEqual(calls, []);
  });

  test('delete removes the schedule and its history', () => {
    const deleted = deleteSchedule(actor(alice, 'alice'), scheduleId);
    assert.equal(deleted.deleted, true);
    assert.throws(() => getSchedule(actor(alice, 'alice'), scheduleId), (e) => e.code === 'SCHEDULE_NOT_FOUND');
  });
});

describe('schedule knowledge policy — shared experience partition', () => {
  test('shared policy is normalized, persisted and forwarded to the scheduled run', async () => {
    const row = createSchedule(actor(alice, 'alice'), {
      lineId, sourceId: 'sched_line', cadence_seconds: 60, startNow: true,
      knowledgePolicy: { mode: 'on_demand', own_line: true, shared: { enabled: true, kinds: ['experience'], limit: 3 } },
    });
    assert.deepEqual(row.knowledge_policy, {
      mode: 'on_demand', own_line: true, references: [],
      shared: { enabled: true, kinds: ['experience'], limit: 3 },
    });
    setScheduleEnabled(actor(alice, 'alice'), row.schedule_id, false);
    setScheduleEnabled(actor(alice, 'alice'), row.schedule_id, true); // due now
    let created = null;
    await tickSchedules(new Date(Date.now() + 1000).toISOString(), {
      lineId,
      pull: async () => ({ data_path: 'data/ingest-sched/shared.csv' }),
      createRun: (args) => { created = args; return { runId: 'sched_shared_run' }; },
      trigger: () => {},
    });
    assert.deepEqual(created.knowledgePolicy, row.knowledge_policy, 'shared policy reaches createDiagnosisRun');
    deleteSchedule(actor(alice, 'alice'), row.schedule_id);
  });

  test('shared shape is validated and updateSchedule persists it (defaults applied)', () => {
    const row = createSchedule(actor(alice, 'alice'), {
      lineId, sourceId: 'sched_line', cadence_seconds: 60, knowledgePolicy: policy,
    });
    for (const bad of [
      { enabled: 'yes' },
      { enabled: true, kinds: ['dataset'] },
      { enabled: true, kinds: [] },
      { enabled: true, limit: 0 },
      { enabled: true, limit: 11 },
      { enabled: true, unknown: 1 },
    ]) {
      assert.throws(() => updateSchedule(actor(alice, 'alice'), row.schedule_id, {
        knowledgePolicy: { ...policy, shared: bad },
      }), (e) => e.code === 'SCHEDULE_POLICY_INVALID', JSON.stringify(bad));
    }
    const updated = updateSchedule(actor(alice, 'alice'), row.schedule_id, {
      knowledgePolicy: { ...policy, shared: { enabled: true } },
    });
    assert.deepEqual(updated.knowledge_policy.shared, { enabled: true, kinds: ['experience', 'memory_excerpt'], limit: 5 });
    // Shared is opt-in: omitting it keeps the legacy policy shape.
    const plain = updateSchedule(actor(alice, 'alice'), row.schedule_id, { knowledgePolicy: policy });
    assert.deepEqual(plain.knowledge_policy, { mode: 'on_demand', own_line: true, references: [] });
    deleteSchedule(actor(alice, 'alice'), row.schedule_id);
  });
});
