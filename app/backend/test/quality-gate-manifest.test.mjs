// Completion-hook manifest records: the CP-5 quality-gate verdict and the
// pipeline event-log check are written onto run_manifest.execution_policy so
// they stop being prompt-only claims (run 9257ab5a: judge 92 with 2 gate criticals).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hasFinalEndorsement } from '../../../.claude/shared/scripts/audit-verdict.mjs';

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
  test('CP-8 requires a positive final decision, not a preflight, quote, negation or conflicting verdict', () => {
    for (const audit of [
      '## 最终判定：**ENDORSED**（物理核验通过）',
      '- **auditor_verdict**: `ENDORSED`',
      '# **ENDORSED**',
      '| **裁定** | **ENDORSED** — 核验通过 |',
      '历史记录：第 1 轮 CONDITIONAL\nFinal audit verdict: ENDORSED',
      '预审结论 PREFLIGHT_PASS\n**CP-8 结论: ENDORSED**',
      '# ENDORSED\n| verdict ∈ {ENDORSED, CONDITIONAL} | ✅ ENDORSED |',
      '裁定：ENDORSED\n判定依据：已修复，不再满足 CONDITIONAL 条件。',
    ]) assert.equal(hasFinalEndorsement(audit), true, audit);
    for (const audit of [
      '终审判定：未获 ENDORSED', 'Final verdict: NOT ENDORSED', '预审结论: ENDORSED',
      'Verdict: ENDORSED / REJECTED', 'Verdict: CONDITIONAL\n# ENDORSED',
      '> 终审：ENDORSED', '```\nENDORSED\n```', '上轮审计 ENDORSED，尚待复审',
      'Step 5b: ENDORSED', '终审判定：REJECTED（未满足 ENDORSED）',
      '# ENDORSED\nVerdict: NOT ENDORSED', 'ENDORSED required to proceed',
      'Verdict: ENDORSED\nDecision: REJECTED', 'Verdict: ENDORSED required to proceed',
    ]) assert.equal(hasFinalEndorsement(audit), false, audit);
  });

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

  test('auto → deep records the same quality and event checks, other routes stay independent', () => {
    setupRun('auto');
    const route = join(runDir, 'auto_route_decision.json');
    writeFileSync(route, JSON.stringify({ selected_intent: 'quick-screen' }));
    assert.equal(svc.recordRunQualityGate(runId, runDir), null);
    assert.equal(svc.recordRunEventLogCheck(runId, runDir), null);
    writeFileSync(route, JSON.stringify({ selected_intent: 'deep-diagnosis' }));
    assert.equal(svc.recordRunQualityGate(runId, runDir).status, 'FAIL');
    assert.equal(svc.recordRunEventLogCheck(runId, runDir).validation, 'FAIL');
    const { execution_policy: policy } = JSON.parse(readFileSync(join(runDir, 'run_manifest.json'), 'utf8'));
    assert.equal(policy.quality_gate.status, 'FAIL');
    assert.equal(policy.event_log_check.validation, 'FAIL');
  });

  test('a report, a high Judge score and a claimed PASS alone cannot complete a deep run', () => {
    setupRun();
    writeFileSync(join(runDir, 'report.md'), '# Judge Score: 99/100');
    const missing = svc.deepDeliveryIssues(runId, runDir);
    assert.ok(missing.includes('pipeline_finalize_report.json'));
    assert.ok(missing.includes('evidence_closure_report.json'));
    assert.ok(missing.includes('diagnostic-report.html'));
    for (const rel of missing) {
      const full = join(runDir, rel);
      mkdirSync(join(full, '..'), { recursive: true });
      writeFileSync(full, '{}');
    }
    writeFileSync(join(runDir, 'pipeline_finalize_report.json'), '{"overall":"PASS"}');
    writeFileSync(join(runDir, '05_review/judge_feedback.json'), '{"overall_score":99,"verdict":"pass"}');
    writeFileSync(join(runDir, '05_review/html_review.json'), '{"verdict":"warn"}');
    const issues = svc.deepDeliveryIssues(runId, runDir).join('\n');
    assert.match(issues, /pipeline_finalize_report/);
    assert.match(issues, /evidence_closure_report/);
    assert.match(issues, /html_review/);
    assert.match(issues, /ENDORSED/);
    assert.match(issues, /CP-5/);
    assert.match(issues, /pipeline-log-check/);
    assert.doesNotMatch(issues, /judge_feedback/);
    writeFileSync(join(runDir, '00_input/html_opt_out'), '');
    writeFileSync(join(runDir, '05_review/judge_feedback.json'), '{"overall_score":89,"verdict":"pass"}');
    const retry = svc.deepDeliveryIssues(runId, runDir).join('\n');
    assert.doesNotMatch(retry, /html_review/);
    assert.match(retry, /judge_feedback/);
  });
});
