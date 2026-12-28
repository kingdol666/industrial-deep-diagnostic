// Regression (live 2026-12-28, run 649609c1): Continue on a run whose FIRST
// attempt failed before writing report.md — its run directory exists on disk
// but the DB row has workspace_path/report_path NULL (a failed run never links
// them). findLatestRunDir only adopts directories NEW to this turn, so the
// resumed turn found no run dir, the completion layer saw no report and the
// false-success guard marked FAILED a pipeline that had in fact finished
// (report.md, diagnostic-report.html, ENDORSED optimizer.md, finalize PASS) —
// which also blocked the completion hook (results library / line memory / case
// card). Continue must adopt the run's OWN existing directory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const workDir = mkdtempSync(join(tmpdir(), 'idd-continue-own-dir-'));
process.env.DATABASE_PATH = join(workDir, 'continue-own-dir.db');

const here = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(here, '..', '..', '..');
const WORKSPACE_DIR = join(PROJECT_ROOT, 'workspace', 'diagnostic-runs');

const svc = await import('../src/services/diagnosis.service.mjs');
const { db } = await import('../src/db/database.mjs');

const scene = `continue_noreport_${Date.now().toString(36)}`;

function sceneDirs() {
  if (!existsSync(WORKSPACE_DIR)) return [];
  return readdirSync(WORKSPACE_DIR).filter((d) => d.endsWith(`_${scene}`));
}

process.on('exit', () => {
  for (const d of sceneDirs()) {
    try { rmSync(join(WORKSPACE_DIR, d), { recursive: true, force: true }); } catch { /* windows lock */ }
  }
  try { rmSync(workDir, { recursive: true, force: true }); } catch { /* windows lock */ }
});

function waitForTerminal(runId, timeoutMs = 15000) {
  return new Promise((resolveDone, reject) => {
    const deadline = Date.now() + timeoutMs;
    const tick = () => {
      const row = db.prepare('SELECT status FROM diagnostic_runs WHERE run_id = ?').get(runId);
      const st = row?.status;
      if (st === 'completed' || st === 'failed' || st === 'stopped') return resolveDone(st);
      if (Date.now() > deadline) return reject(new Error(`run ${runId} did not settle (status=${st})`));
      setTimeout(tick, 20);
    };
    tick();
  });
}

test('continue of a run that failed before report.md adopts its own existing dir → completed', async () => {
  const created = svc.createDiagnosisRun({
    harness: 'mock',
    dataPath: 'data/smoke.csv',
    sceneName: scene,
    userQuestion: 'please mock:noreport this run (first attempt)',
    analysisIntent: 'deep-diagnosis',
    reportLanguage: 'zh',
  });
  const runId = created.runId;

  svc.triggerDiagnosis(runId);
  assert.equal(await waitForTerminal(runId), 'failed');
  const row1 = db.prepare('SELECT report_path, workspace_path, error_message FROM diagnostic_runs WHERE run_id = ?').get(runId);
  assert.match(row1.error_message, /false success/);
  assert.equal(row1.report_path ?? null, null, 'failed first attempt never links a report');
  assert.equal(row1.workspace_path ?? null, null, 'failed first attempt never links a workspace');

  const dirs = sceneDirs();
  assert.equal(dirs.length, 1, 'the first attempt created its run dir (empty)');
  const dir = join(WORKSPACE_DIR, dirs[0]);
  assert.equal(existsSync(join(dir, 'report.md')), false);

  // The resumed agent writes the report into the run's EXISTING directory
  // (the mock resume script itself writes no files — simulating the real
  // resumed pipeline finishing report.md in place).
  writeFileSync(join(dir, 'report.md'), '# resumed report\n\nJudge Score: 96/100 (ENDORSED)\n', 'utf-8');

  const res = svc.continueDiagnosis(runId, '继续收尾并确认最终交付');
  assert.equal(res.continued, true);
  assert.equal(await waitForTerminal(runId), 'completed');

  const row2 = db.prepare('SELECT report_path, workspace_path, score FROM diagnostic_runs WHERE run_id = ?').get(runId);
  assert.equal(resolve(PROJECT_ROOT, row2.report_path), resolve(dir, 'report.md'),
    'the resumed turn linked the report inside the run\'s own pre-existing dir');
  assert.equal(resolve(PROJECT_ROOT, row2.workspace_path), resolve(dir));
  assert.equal(row2.score, 96, 'score parsed from the resumed report');
  assert.equal(sceneDirs().length, 1, 'continue never creates a second run dir');
  // Remove the fixture dir right away — other test files in the parallel suite
  // snapshot WORKSPACE_DIR and must not see stray dirs linger.
  for (const d of sceneDirs()) {
    try { rmSync(join(WORKSPACE_DIR, d), { recursive: true, force: true }); } catch { /* windows lock */ }
  }
});

test('findOwnRunDir refuses an ambiguous scene-named pick', async () => {
  const ambiguousScene = `continue_ambiguous_${Date.now().toString(36)}`;
  const a = join(WORKSPACE_DIR, `1599999900001_${ambiguousScene}`);
  const b = join(WORKSPACE_DIR, `1599999900002_${ambiguousScene}`);
  const { mkdirSync } = await import('node:fs');
  mkdirSync(a, { recursive: true });
  mkdirSync(b, { recursive: true });
  try {
    assert.equal(await svc.findOwnRunDir(ambiguousScene, null), null, 'two candidates and no own workspace → refuse');
    assert.equal(resolve(await svc.findOwnRunDir(ambiguousScene, `workspace/diagnostic-runs/${b.split(/[\\/]/).pop()}`)), resolve(b),
      'the run\'s own recorded workspace disambiguates');
    // A line run's scene (`iddline_<runId>`) is unique by construction.
    const lineDir = join(WORKSPACE_DIR, '1599999900003_iddline_abc12345');
    mkdirSync(lineDir, { recursive: true });
    try {
      assert.equal(resolve(await svc.findOwnRunDir('iddline_abc12345', null)), resolve(lineDir));
    } finally {
      try { rmSync(lineDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  } finally {
    try { rmSync(a, { recursive: true, force: true }); } catch { /* ignore */ }
    try { rmSync(b, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});