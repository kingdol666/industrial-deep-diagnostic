// PR11 integration contract: dispatch metadata on history rows, incident
// lookup by run, per-line watch summary, and the frontend wiring that consumes
// them (History badge/filter, Diagnose strip, Results incident section).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { config, PROJECT_ROOT } from '../../../config/loader.mjs';
import { db } from '../src/db/database.mjs';
import { incidentForRun } from '../src/services/dispatch.service.mjs';
import { watchSummary, upsertWatchPolicy, enableWatch } from '../src/services/watch-policy.service.mjs';
import { listRunsForUser } from '../src/services/history.service.mjs';

const LINE = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const previousIntegrations = config.integrations;
const user = { id: 900020, role: 'user' };

function setup(t) {
  config.integrations = {
    data_sources: {
      intline: {
        url: 'https://example.invalid/export', method: 'GET', format: 'csv',
        default_line_id: LINE, default_intent: 'online-diagnosis',
      },
    },
  };
  t.after(() => {
    db.prepare('DELETE FROM dispatch_decisions WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM incidents WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM watch_session_entries WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM diagnostic_runs WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM data_schedules WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM watch_policies WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM production_line_members WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM production_lines WHERE line_id = ?').run(LINE);
    try { db.prepare('DELETE FROM users WHERE id = ?').run(user.id); } catch { /* shared dev DB */ }
    config.integrations = previousIntegrations;
  });
  db.prepare("INSERT OR IGNORE INTO users(id, username, password_hash, role) VALUES (?,?,?, 'user')")
    .run(user.id, `int_${user.id}`, 'x');
  db.prepare("INSERT OR IGNORE INTO production_lines(line_id, name, created_by_user_id) VALUES (?,?,?)")
    .run(LINE, 'integration line', user.id);
  db.prepare("INSERT OR IGNORE INTO production_line_members(line_id, user_id, role) VALUES (?,?, 'manage')")
    .run(LINE, user.id);

  const now = new Date().toISOString();
  db.prepare(`INSERT INTO incidents(incident_id,line_id,signature,status,first_seen_at,last_seen_at,
      windows_detected,windows_clear,severity_peak,title,created_at,updated_at)
    VALUES ('INC-INT-1',?,'sig-int','open',?,?,1,0,'high','MAHALANOBIS_OUTLIER',?,?)`).run(LINE, now, now, now, now);
  db.prepare(`INSERT INTO diagnostic_runs(run_id,name,scene_name,data_path,status,line_id,owner_user_id,user_id,analysis_intent)
    VALUES ('DSPRUN-INT-1','d','dispatch_x','data/x.csv','completed',?,?,?, 'deep-diagnosis')`).run(LINE, user.id, String(user.id));
  db.prepare(`INSERT INTO diagnostic_runs(run_id,name,scene_name,data_path,status,line_id,owner_user_id,user_id,analysis_intent)
    VALUES ('PLAIN-RUN-1','p','manual','data/x.csv','completed',?,?,?, 'deep-diagnosis')`).run(LINE, user.id, String(user.id));
  db.prepare(`INSERT INTO dispatch_decisions(decision_id,incident_id,run_id,line_id,intent,harness,status,reason,
      match_trace_json,window_end,idempotency_key,dispatched_run_id,created_at,updated_at)
    VALUES ('DSP-INT-1','INC-INT-1','WATCH-INT-1',?,'deep-diagnosis','omp','dispatched','R1',
      '[]','2026-12-12T00:00:00.000Z','int-key-1','DSPRUN-INT-1',?,?)`).run(LINE, now, now);
}

test('history: dispatched runs carry decision/incident metadata; incident filter scopes them', (t) => {
  setup(t);
  const all = listRunsForUser(user, {});
  const dispatched = all.runs.find((r) => r.run_id === 'DSPRUN-INT-1');
  const plain = all.runs.find((r) => r.run_id === 'PLAIN-RUN-1');
  assert.ok(dispatched.dispatch, 'dispatch metadata attached');
  assert.equal(dispatched.dispatch.incident_id, 'INC-INT-1');
  assert.equal(dispatched.dispatch.decision_id, 'DSP-INT-1');
  assert.equal(dispatched.dispatch.intent, 'deep-diagnosis');
  assert.equal(plain.dispatch, undefined);

  const filtered = listRunsForUser(user, { incidentId: 'INC-INT-1' });
  assert.deepEqual(filtered.runs.map((r) => r.run_id), ['DSPRUN-INT-1']);
  assert.equal(filtered.total, 1);
});

test('incidentForRun resolves the dispatched run only', (t) => {
  setup(t);
  const incident = incidentForRun(user, 'DSPRUN-INT-1');
  assert.equal(incident?.incident_id, 'INC-INT-1');
  assert.equal(incidentForRun(user, 'PLAIN-RUN-1'), null);
});

test('watch summary lists accessible lines with arming and incident counts', (t) => {
  setup(t);
  upsertWatchPolicy(user, LINE, { task_brief: 'brief' });
  enableWatch(user, LINE);
  const summary = watchSummary(user);
  const item = summary.items.find((i) => i.line_id === LINE);
  assert.ok(item);
  assert.equal(item.armed, true);
  assert.equal(item.enabled, true);
  assert.equal(item.incidents.active, 1);
  assert.equal(item.incidents.advised, 0);
  assert.ok(item.next_run_at);
});

test('frontend wiring: history badge/filter, diagnose strip, results incident section', () => {
  const FE = join(PROJECT_ROOT, 'app', 'frontend', 'src');
  const history = readFileSync(join(FE, 'components', 'history', 'HistoryList.vue'), 'utf-8');
  assert.ok(history.includes('dispatch-badge'));
  assert.ok(history.includes('history-incident-filter'));
  assert.ok(history.includes('incident_id: filters.incident_id'));

  const strip = readFileSync(join(FE, 'components', 'watch', 'WatchOverviewStrip.vue'), 'utf-8');
  assert.ok(strip.includes('getWatchSummary'));
  assert.ok(strip.includes('auto_paused'));

  const diagnose = readFileSync(join(FE, 'components', 'diagnosis', 'DiagnosisView.vue'), 'utf-8');
  assert.ok(diagnose.includes('WatchOverviewStrip'));

  const results = readFileSync(join(FE, 'components', 'results', 'ResultsLibrary.vue'), 'utf-8');
  assert.ok(results.includes('getIncidentForRun'));
  assert.ok(results.includes('result-incident'));
});

test('watch routes import every handler identifier they call (import-drift guard)', () => {
  const src = readFileSync(join(PROJECT_ROOT, 'app', 'backend', 'src', 'routes', 'watch.routes.mjs'), 'utf-8');
  const idx = src.indexOf('const router = Router()');
  assert.ok(idx > 0);
  const imports = src.slice(0, idx);
  const body = src.slice(idx);
  const ignore = new Set(['router', 'wrap', 'req', 'res', 'JSON', 'String', 'Number', 'Math', 'encodeURIComponent']);
  const called = new Set([...body.matchAll(/([a-z][a-zA-Z0-9]*)\(/g)].map((m) => m[1]));
  for (const name of called) {
    if (ignore.has(name)) continue;
    assert.ok(imports.includes(name), `${name} is imported by watch.routes`);
  }
});
