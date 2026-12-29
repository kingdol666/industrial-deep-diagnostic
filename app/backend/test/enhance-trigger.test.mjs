// Enhancement (E0–E8) trigger wiring: preconditions + the real orchestrator
// spawn on a minimal baseline. Also pins the status-value bug: orchestrator
// statuses are UPPERCASE (READY/READY_WITH_WARNINGS/FAILED/BLOCKED) — comparing
// them to lowercase marked a FAILED enhancement as completed (triggered=1).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const work = mkdtempSync(join(tmpdir(), 'idd-enh-trigger-'));
process.env.DATABASE_PATH = join(work, 'enh.db');
process.env.ENGINE_CLOSE_RUN_DELAY = '0';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const svc = await import('../src/services/diagnosis.service.mjs');
const { db } = await import('../src/db/database.mjs');
const { getStatus, subscribe } = await import('../src/engine/diagnosis-engine.mjs');
const { INTERNAL } = await import('../src/services/tenancy.mjs');

const VENV_PY = ['.venv/Scripts/python.exe', '.venv/bin/python']
  .map((p) => join(ROOT, '.claude', 'shared', 'scripts', p))
  .find((p) => existsSync(p));
const HAS_PYTHON = Boolean(VENV_PY);

const ws = join(ROOT, 'workspace', 'diagnostic-runs', `.tmp-enh-${process.pid}`);
const runId = `enh-run-${process.pid}`;
process.on('exit', () => {
  try { rmSync(ws, { recursive: true, force: true }); } catch { /* windows lock */ }
  try { rmSync(work, { recursive: true, force: true }); } catch { /* windows lock */ }
});

function insertRun(id, status, workspacePath) {
  db.prepare(`INSERT INTO diagnostic_runs
    (run_id,name,scene_name,data_path,status,workspace_path,harness,analysis_intent)
    VALUES (?,?,?, 'data/x.csv', ?, ?, 'omp', 'deep-diagnosis')`)
    .run(id, id, 'enh_trigger_scene', status, workspacePath);
}
function minimalBaseline(dir) {
  mkdirSync(join(dir, '01_ontology'), { recursive: true });
  mkdirSync(join(dir, '02_processed'), { recursive: true });
  mkdirSync(join(dir, '03_figures'), { recursive: true });
  mkdirSync(join(dir, '04_diagnostics'), { recursive: true });
  writeFileSync(join(dir, 'report.md'), '# fixture report\n');
  writeFileSync(join(dir, '01_ontology/ontology.json'), JSON.stringify({
    ontology_version: '6.4', scene: { name: 'enh_min', process_type: 'x' },
    signals: { inspection_signals: [], process_parameters: [], control_variables: [], events: [], metadata_columns: [{ name: 'ts', role: 'timestamp' }] },
    relationships: [], metadata: {},
  }));
  let csv = 'timestamp,temp_C,pressure_bar\n';
  for (let i = 0; i < 60; i += 1) {
    csv += `2026-12-01T00:${String(i % 60).padStart(2, '0')}:00Z,${(180 + Math.sin(i / 3)).toFixed(3)},${(4.2 + i * 0.01).toFixed(3)}\n`;
  }
  writeFileSync(join(dir, '02_processed/cleaned_data.csv'), csv);
  for (const f of ['feature_summary.json', 'validate_report.json', 'analysis_parameter_selection.json', 'production_regime_filter.json']) {
    writeFileSync(join(dir, '02_processed', f), '{}');
  }
  writeFileSync(join(dir, '02_processed/data_analysis_conclusion.json'),
    JSON.stringify({ summary: 'min', parameters: ['temp_C', 'pressure_bar'], targets: ['thickness_um'] }));
  writeFileSync(join(dir, '04_diagnostics/diagnosis.json'),
    JSON.stringify({ diagnosis_type: 'NEEDS_DATA', primary_finding: 'minimal fixture', hypotheses: { surviving: [], eliminated: [] } }));
  for (const f of ['evidence.json', 'confidence.json', 'reasoning_chain.json']) {
    writeFileSync(join(dir, '04_diagnostics', f), '{}');
  }
  writeFileSync(join(dir, '03_figures/plot_manifest.json'), '{}');
  writeFileSync(join(dir, '03_figures/visual_analysis.json'), '{}');
}

describe('enhancement trigger', () => {
  test('preconditions: unknown → 404, non-completed → 400, missing report.md → 400', async () => {
    await assert.rejects(() => svc.triggerEnhancement('no-such-run', INTERNAL), (e) => e.status === 404);

    insertRun(`enh-pending-${process.pid}`, 'pending', null);
    await assert.rejects(() => svc.triggerEnhancement(`enh-pending-${process.pid}`, INTERNAL),
      (e) => e.status === 400 && /completed/.test(e.message));

    const empty = join(work, 'empty-run');
    mkdirSync(empty, { recursive: true });
    insertRun(`enh-noreport-${process.pid}`, 'completed', empty);
    await assert.rejects(() => svc.triggerEnhancement(`enh-noreport-${process.pid}`, INTERNAL),
      (e) => e.status === 400 && /report\.md/.test(e.message));
  });

  const pollTimeoutMs = 180_000;
  test('spawns the orchestrator on a completed baseline; a FAILED enhancement is not marked triggered', {
    skip: HAS_PYTHON ? false : 'python venv unavailable in this environment',
    timeout: pollTimeoutMs + 10_000,
  }, async t => {
    minimalBaseline(ws);
    insertRun(runId, 'completed', ws);
    let terminal;
    t.after(subscribe(runId, event => {
      if (event.type === 'complete' && event.data.phase === 'enhancement') terminal = event.data;
    }));
    const res = await svc.triggerEnhancement(runId, INTERNAL);
    assert.equal(res.status, 'running');
    assert.equal(res.phase, 'enhancement');

    const statusPath = join(ws, 'enhancement', 'enhancement_status.json');
    const deadline = Date.now() + pollTimeoutMs;
    while (Date.now() < deadline) {
      if (terminal && existsSync(statusPath) && getStatus(runId) !== 'running') break;
      await new Promise((r) => setTimeout(r, 500));
    }
    assert.ok(terminal, 'orchestrator did not exit within the polling deadline');
    assert.notEqual(getStatus(runId), 'running');
    assert.equal(terminal.enhancementStatus, 'FAILED');
    assert.ok(existsSync(join(ws, 'enhancement', 'enhancement_manifest.json')), 'E0 manifest written');
    assert.ok(existsSync(statusPath), 'enhancement_status.json written');
    assert.equal(JSON.parse(readFileSync(statusPath, 'utf8')).status, 'FAILED');
    const row = db.prepare('SELECT enhancement_triggered FROM diagnostic_runs WHERE run_id=?').get(runId);
    // The minimal synthetic baseline fails the enhancement review gate honestly
    // (status FAILED) — the bug compared FAILED to lowercase 'failed' and set 1.
    assert.equal(row.enhancement_triggered, 0, 'FAILED enhancement must not be marked triggered');
  });
});
