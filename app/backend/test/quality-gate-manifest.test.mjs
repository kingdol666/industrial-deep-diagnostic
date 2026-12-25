// Completion-hook manifest records: the CP-5 quality-gate verdict and the
// pipeline event-log check are written onto run_manifest.execution_policy so
// they stop being prompt-only claims (run 9257ab5a: judge 92 with 2 gate criticals).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const work = mkdtempSync(join(tmpdir(), 'idd-qgm-'));
process.env.DATABASE_PATH = join(work, 'qgm.db');

const ROOT = join(import.meta.dirname, '..', '..', '..');
const WS = join(ROOT, 'workspace', 'diagnostic-runs');
const svc = await import('../src/services/diagnosis.service.mjs');
const { db } = await import('../src/db/database.mjs');

const runDir = join(WS, `.tmp-qgm-${process.pid}`);
const runId = `qgm-${process.pid}`;
process.on('exit', () => {
  try { rmSync(runDir, { recursive: true, force: true }); } catch { /* windows lock */ }
  try { rmSync(work, { recursive: true, force: true }); } catch { /* windows lock */ }
});

function setupRun(intent = 'deep-diagnosis') {
  db.prepare('DELETE FROM diagnostic_runs WHERE run_id=?').run(runId);
  mkdirSync(join(runDir, '04_diagnostics'), { recursive: true });
  writeFileSync(join(runDir, '04_diagnostics', 'diagnosis.json'), JSON.stringify({
    diagnosis_type: 'NEEDS_DATA', primary_finding: 'fixture', hypotheses: { surviving: [], eliminated: [] },
  }));
  writeFileSync(join(runDir, '.pipeline_events.jsonl'), JSON.stringify({ event: 'run_initialized' }) + '\n');
  writeFileSync(join(runDir, 'run_manifest.json'), JSON.stringify({ run_id: runId, execution_policy: {} }, null, 2));
  db.prepare(`INSERT INTO diagnostic_runs (run_id,name,scene_name,data_path,status,workspace_path,harness,analysis_intent)
    VALUES (?,?,?, 'data/x.csv', 'completed', ?, 'omp', ?)`)
    .run(runId, runId, 'qgm_scene', runDir.replace(/\\/g, '/'), intent);
}

describe('completion manifest records', () => {
  test('recordRunQualityGate persists the deterministic gate verdict on the manifest', () => {
    setupRun();
    const summary = svc.recordRunQualityGate(runId, runDir);
    assert.ok(summary, 'gate summary returned');
    assert.equal(summary.status, 'FAIL', 'minimal fixture fails the quality gate (no artifacts)');
    const m = JSON.parse(readFileSync(join(runDir, 'run_manifest.json'), 'utf8'));
    assert.equal(m.execution_policy.quality_gate.status, 'FAIL');
    assert.ok(m.execution_policy.quality_gate.critical_issues > 0);
    assert.ok(Array.isArray(m.execution_policy.quality_gate.critical_codes));
  });

  test('specialist intents are not judged by the deep-diagnosis event contract', () => {
    setupRun('quick-screen');
    assert.equal(svc.recordRunEventLogCheck(runId, runDir), null,
      'quick-screen has its own event protocol — the 9-step pipeline log checker must not run');
  });

  test('recordRunEventLogCheck persists the event-log validation on the manifest', () => {
    setupRun();
    const summary = svc.recordRunEventLogCheck(runId, runDir);
    assert.ok(summary, 'log-check summary returned');
    assert.ok(['PASS', 'FAIL', 'WARN', 'PARTIAL'].includes(summary.validation), `validation=${summary.validation}`);
    const m = JSON.parse(readFileSync(join(runDir, 'run_manifest.json'), 'utf8'));
    assert.ok(m.execution_policy.event_log_check);
    assert.ok(Array.isArray(m.execution_policy.event_log_check.issues));
  });
});
