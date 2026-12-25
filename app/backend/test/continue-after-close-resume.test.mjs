// Regression: Continue on a failed/stopped run after its in-memory entry was
// swept by the post-run close timer (or after a backend restart) must still
// resume the persisted session and carry the follow-up message / analysis
// intent. Observed live (run 2f84663e): after closeRun removed the entry,
// continueDiagnosis setMeta() was a no-op, executeDiagnosis resetRun() built
// empty meta, and OMP re-injected the original diagnostic prompt as a brand
// new full pipeline (new run directory, no session resume).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const workDir = mkdtempSync(join(tmpdir(), 'idd-continue-close-'));
process.env.DATABASE_PATH = join(workDir, 'continue-close.db');
process.env.ENGINE_CLOSE_RUN_DELAY = '0.001';

const here = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(here, '..', '..', '..');
const WORKSPACE_DIR = join(PROJECT_ROOT, 'workspace', 'diagnostic-runs');

const svc = await import('../src/services/diagnosis.service.mjs');
const engine = await import('../src/engine/diagnosis-engine.mjs');
const { db } = await import('../src/db/database.mjs');

const scene = 'continue_close_resume';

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

test('continue after closeRun keeps sessionId/followUpMessage/analysisIntent and resumes', async () => {
  const created = svc.createDiagnosisRun({
    harness: 'mock',
    dataPath: 'data/smoke.csv',
    sceneName: scene,
    userQuestion: 'continue-after-close regression',
    analysisIntent: 'stability-report',
    reportLanguage: 'zh',
  });
  const runId = created.runId;

  svc.triggerDiagnosis(runId);
  assert.equal(await waitForTerminal(runId), 'completed');
  const rowBefore = db.prepare('SELECT session_id,report_path FROM diagnostic_runs WHERE run_id = ?').get(runId);
  assert.equal(rowBefore.session_id, `mock:run:${runId}`, 'mock session marker persisted');
  assert.ok(rowBefore.report_path, 'first pass linked report.md');

  // Simulate the post-run close timer / backend restart: drop the engine entry.
  engine.closeRun(runId);
  assert.equal(engine.hasRun(runId), false, 'entry removed before Continue');

  const dirsBefore = sceneDirs();
  const res = svc.continueDiagnosis(runId, '继续收尾并生成 HTML 报告');
  assert.equal(res.continued, true);

  // executeDiagnosis runs async; the meta must already be hydrated when it starts.
  await new Promise((r) => setTimeout(r, 5));
  const meta = engine.getMeta(runId);
  assert.equal(meta.sessionId, `mock:run:${runId}`, 'sessionId survived the close window');
  assert.equal(meta.followUpMessage, '继续收尾并生成 HTML 报告', 'follow-up message survived');
  assert.equal(meta.analysisIntent, 'stability-report', 'analysis intent survived');

  assert.equal(await waitForTerminal(runId), 'completed');
  // Mock only creates a run dir when isResume is false: no second dir proves
  // the persisted session was resumed instead of a fresh pipeline start.
  assert.deepEqual(sceneDirs(), dirsBefore, 'continue must not create a fresh run directory');
});
