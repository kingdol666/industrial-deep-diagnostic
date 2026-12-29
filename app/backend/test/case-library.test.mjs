// Case library (analysis-case/1.0) + prior-case recall (case-recall/1.0) — deterministic, zero LLM.
// Covers: problem signatures, recording (idempotent / per line / mock excluded / no artifacts),
// recall (similarity, recurrence timeline, same-window collapse across time formats), detection
// precedence, line merge, the CLI, schema validation, the report chapter and its verbatim gate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, rmSync, readFileSync, existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  CASE_CONTRACT, RECALL_CONTRACT, TIME_SERIES_INTENTS,
  buildCase, recordCase, readCases, writeCases, recallCases, toProblems,
  detectIntent, detectRunId, normalizeRunId, detectRequestedWindow,
} from '../../../.claude/shared/scripts/case_library.mjs';
import {
  extractFindingsForRun, resolveLineIdentity, registerLine, mergeLines, independentCount, ingestRun, consolidate,
} from '../../../.claude/shared/scripts/line_memory.mjs';
import { renderChapterMd, renderChapterHtml, renderReferenceMd, MD_HEADING, timelineTags } from '../../../.claude/skills/industrial-case-recall/scripts/case_render.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const ROOT = resolve(HERE, '..', '..', '..');
const SHARED = join(ROOT, '.claude', 'shared');
const CLI = join(ROOT, '.claude', 'skills', 'industrial-case-recall', 'scripts', 'case_recall.mjs');
const SECTION_CHECK = join(ROOT, '.claude', 'skills', 'industrial-reporter', 'scripts', 'report-section-check.mjs');
const STORE = mkdtempSync(join(tmpdir(), 'idd-case-lib-'));
const RUNS = mkdtempSync(join(tmpdir(), 'idd-case-runs-'));
test.after(() => { rmSync(STORE, { recursive: true, force: true }); rmSync(RUNS, { recursive: true, force: true }); });

let seq = 0;
const writeJson = (abs, obj) => { mkdirSync(dirname(abs), { recursive: true }); writeFileSync(abs, JSON.stringify(obj, null, 2)); };

/** A stability-report run: drifting parameters (per_day_relative ≥ 0, direction from the slope) + SPC findings. */
function makeStability({ runId, start, end, drift = [], spc = [], score = 60, grade = 'C', lineId = null, requested = null, dirName = runId }) {
  const runDir = join(RUNS, dirName);
  mkdirSync(runDir, { recursive: true });
  writeJson(join(runDir, 'line_report', 'stability_report.json'), {
    contract_version: 'line-report/1.0', report_id: 'LR-' + runId, status: 'warning',
    line: lineId ? { line_id: lineId, product: 'BOPET' } : { line_id: 'case-test-line', product: 'BOPET' },
    period: { start, end }, data: { rows: 1000 },
    parameters: drift.map((d) => ({
      name: d.name, score: d.score ?? 40,
      drift: { significant: true, per_day_relative: Math.abs(d.perDay), mk_p: 0.001, slope_per_second: d.perDay < 0 ? -1e-6 : 1e-6 },
    })),
    findings: spc.map((s, i) => ({ finding_id: `F${i + 1}`, severity: 'high', category: 'spc', title: `${s} 检出 SPC 违规`, detail: '890 个判异剧集', affected: [s], confidence: 90, evidence: [{ metric: 'violation_episodes', value: 890 }] })),
    conclusion: { score, grade, label: '波动', statement: `总体运行波动(${score} 分,${grade} 级)` },
  });
  if (requested) {
    writeJson(join(runDir, '00_input', 'context', 'line-api.manifest.json'), {
      request: { url: 'http://plant/api/tags', body: JSON.stringify({ start_time: requested[0], end_time: requested[1] }) },
    });
  }
  return runDir;
}

/** A quick-screen run of the same window (sentinel alert contract): alerts on the given parameters. */
function makeQuickScreen({ runId, start, end, params = [], dirName = runId, isoWindow = false }) {
  const runDir = join(RUNS, dirName);
  mkdirSync(join(runDir, 'sentinel'), { recursive: true });
  const fmt = (s) => (isoWindow ? s.replace(' ', 'T') + ':00.000+08:00' : s);
  writeJson(join(runDir, 'sentinel', 'alert.json'), {
    contract_version: 'sentinel-alert/1.0', status: 'alert', generated_at: new Date().toISOString(),
    source: { data_path: 'x.csv', sha256: 'a'.repeat(64), window_start: fmt(start), window_end: fmt(end) },
    checks_summary: { spc: { n_triggered: 3 } },
    alerts: params.map((p, i) => ({ alert_id: `A${i}`, check_type: 'spc', rule_name: 'NELSON_R1', parameter: p, severity: 'high' })),
  });
  return runDir;
}

const record = (runDir, extra = {}, runId = 'run-a') => recordCase({ storeDir: STORE, runDir, runId, lineId: 'case-test-line', observedAt: '2026-12-28T00:00:00.000Z', extra });

test('re-index excludes a same-input prior from recall and retains its evidence for review', () => {
  const runId = 'watch-index';
  const lineId = 'watch-isolation';
  const runDir = makeQuickScreen({ runId, start: '2026-05-10 14:00', end: '2026-05-10 16:00', params: ['T'] });
  const path = join(runDir, 'sentinel', 'alert.json');
  const alert = JSON.parse(readFileSync(path));
  const options = { storeDir: STORE, runDir, runId, intent: 'quick-screen', lineId, observedAt: '2026-05-10T10:00:00Z' };
  const first = recordCase(options);
  assert.equal(readCases(STORE, first.lineKey).length, 1);
  alert.mode = 'watch';
  alert.baseline = { mode: 'prior', history_csv_sha256: alert.source.sha256 };
  writeJson(path, alert);
  const invalid = recordCase(options);
  assert.equal(invalid.case.recall_exclusion, 'baseline_reuses_watch_input');
  assert.equal(readCases(STORE, first.lineKey).length, 0);
  assert.equal(recordCase(options).unchanged, true);
  alert.baseline = { mode: 'self' };
  writeJson(path, alert);
  assert.equal(recordCase(options).replaced, true);
  assert.equal(readCases(STORE, first.lineKey).length, 1);
});

// ── problem signatures ────────────────────────────────────────────────────

test('toProblems: line-level findings are not problems; ordering is severity → score → magnitude', () => {
  const findings = [
    { subject: '__line__', claim_type: 'line_state', severity: 'high', payload: { score: 30 } },
    { subject: 'W1C89@PV1', claim_type: 'drift', severity: 'high', payload: { per_day_relative: 0.02, score: 40 } },
    { subject: 'MD_TH001@PV', claim_type: 'spc_violation', severity: 'warn', payload: { evidence: [{ metric: 'violation_episodes', value: 890 }] } },
    { subject: 'W1C7C@PV1', claim_type: 'drift', severity: 'high', payload: { per_day_relative: 0.9, score: 20 } },
  ];
  const { problems, alsoSeen } = toProblems(findings);
  assert.deepEqual(problems.map((p) => p.sig), ['W1C7C@PV1::drift', 'W1C89@PV1::drift', 'MD_TH001@PV::spc_violation']);
  assert.equal(problems[1].metric, 'per_day_relative');
  assert.equal(problems[2].magnitude, 890);
  assert.deepEqual(alsoSeen, []);
  // more than MAX_PROBLEMS signatures: the rest stay listed as presence
  const many = Array.from({ length: 25 }, (_, i) => ({ subject: `P${i}`, claim_type: 'drift', severity: 'info', payload: {} }));
  const wide = toProblems(many);
  assert.equal(wide.problems.length, 20);
  assert.equal(wide.alsoSeen.length, 5);
});

// ── recording ─────────────────────────────────────────────────────────────

test('recordCase: compressed card, idempotent, replaced by case_id, per line, mock excluded, no artifacts refused', () => {
  const a = makeStability({ runId: 'run-a', start: '2026-05-06 00:00:00', end: '2026-05-06 06:00:00', drift: [{ name: 'W1C89@PV1', perDay: 0.15, score: 52 }], spc: ['MD_TH001@PV'] });
  const first = record(a, { harness: 'omp', source: 'test' });
  assert.equal(first.recorded, true);
  assert.equal(first.n_problems, 2);
  const lineKey = first.lineKey;
  const card = readCases(STORE, lineKey)[0];
  assert.equal(card.schema, CASE_CONTRACT);
  assert.equal(card.case_id, 'run-a');
  assert.equal(card.intent, 'stability-report');
  assert.equal(card.window.start, '2026-05-06 00:00:00');
  assert.equal(card.verdict.score, 60);
  assert.deepEqual(card.problems.map((p) => p.sig).sort(), ['MD_TH001@PV::spc_violation', 'W1C89@PV1::drift']);
  assert.equal(card.problems.find((p) => p.claim_type === 'drift').direction, 'up');
  assert.ok(card.summary.length > 0 && card.summary.length <= 300);

  const again = record(a, { harness: 'omp', source: 'test' });
  assert.equal(again.unchanged, true);
  assert.equal(readCases(STORE, lineKey).length, 1);

  const b = makeStability({ runId: 'run-a', dirName: 'run-a-v2', start: '2026-05-06 00:00:00', end: '2026-05-06 12:00:00', drift: [{ name: 'W1C89@PV1', perDay: 0.15 }], spc: ['MD_TH001@PV'] });
  const replaced = record(b, { harness: 'omp', source: 'test' });
  assert.equal(replaced.replaced, true);
  assert.equal(readCases(STORE, lineKey).length, 1);
  assert.equal(readCases(STORE, lineKey)[0].window.end, '2026-05-06 12:00:00');

  // another line never sees this card
  const other = recordCase({ storeDir: STORE, runDir: a, runId: 'run-a', lineId: 'other-line', observedAt: '2026-12-28T00:00:00.000Z' });
  assert.notEqual(other.lineKey, lineKey);
  assert.deepEqual(readCases(STORE, other.lineKey).map((c) => c.case_id), ['run-a']);
  assert.equal(readCases(STORE, lineKey).length, 1);

  // mock results are fabricated by definition — never recorded unless forced
  assert.deepEqual(record(a, { harness: 'mock' }), { recorded: false, reason: 'mock' });
  assert.equal(recordCase({ storeDir: STORE, runDir: a, runId: 'run-a', lineId: 'case-test-line', allowMock: true, extra: { harness: 'mock' } }).recorded, true);

  const empty = join(RUNS, 'empty-run');
  mkdirSync(empty, { recursive: true });
  assert.equal(record(empty).reason, 'no_artifacts');
  assert.equal(recordCase({ storeDir: STORE, runDir: join(RUNS, 'missing') }).reason, 'run_dir_missing');
});

// ── recall ────────────────────────────────────────────────────────────────

test('recallCases: similar cases, recurrence timeline (isolated / recurring / chronic), same-window collapse', () => {
  const line = 'recall-line';
  const rec = (runDir, id) => recordCase({ storeDir: STORE, runDir, runId: id, lineId: line, observedAt: `2026-12-${String(10 + seq++).padStart(2, '0')}T00:00:00.000Z` });
  rec(makeStability({ runId: 'p1', dirName: 'p1', start: '2026-05-06 00:00:00', end: '2026-05-06 06:00:00', drift: [{ name: 'W1C89@PV1', perDay: 0.15 }] }), 'p1');
  rec(makeStability({ runId: 'p2', dirName: 'p2', start: '2026-05-08 00:00:00', end: '2026-05-08 06:00:00', drift: [{ name: 'W1C89@PV1', perDay: 0.34 }, { name: 'F_PS002@PV1', perDay: 0.1 }] }), 'p2');
  // the same 05-08 window analysed a second time, its period written in ISO form with an offset
  rec(makeStability({ runId: 'p2b', dirName: 'p2b', start: '2026-05-08T00:00:00.000+08:00', end: '2026-05-08T06:00:00.000+08:00', drift: [{ name: 'W1C89@PV1', perDay: 0.3 }] }), 'p2b');
  rec(makeStability({ runId: 'p3', dirName: 'p3', start: '2026-05-10 00:00:00', end: '2026-05-10 06:00:00', drift: [{ name: 'W1C89@PV1', perDay: 0.05 }] }), 'p3');
  // another analysis of the CURRENT window already in the library (same incident, not a new occurrence)
  rec(makeQuickScreen({ runId: 'c0', dirName: 'c0', start: '2026-05-12 00:00:00', end: '2026-05-12 06:00:00', params: ['W1C89@PV1'] }), 'c0');

  const currentDir = makeStability({ runId: 'cur', dirName: 'cur', start: '2026-05-12 00:00:00', end: '2026-05-12 06:00:00', requested: ['2026-05-12 00:00', '2026-05-12 06:00'],
    drift: [{ name: 'W1C89@PV1', perDay: 1.03, score: 41 }, { name: 'F_PS002@PV1', perDay: 0.2 }, { name: 'MD_TH017@PV', perDay: 0.01 }], score: 69.4 });
  const r = recallCases({ storeDir: STORE, runDir: currentDir, runId: 'cur', lineId: line, observedAt: '2026-12-28T01:00:00.000Z' });

  assert.equal(r.schema, RECALL_CONTRACT);
  assert.equal(r.run_id, 'cur');
  assert.equal(r.stats.library_cases, 5);
  // p1 / p2+p2b / p3 / c0+current window → 4 incidents, 3 of them prior to the current analysis
  assert.equal(r.stats.library_incidents, 4);
  const bySubject = Object.fromEntries(r.subjects.map((s) => [s.subject, s]));
  assert.deepEqual(Object.keys(bySubject), ['W1C89@PV1', 'F_PS002@PV1', 'MD_TH017@PV']);

  const w = bySubject['W1C89@PV1'];
  assert.equal(w.recurrence, 'chronic');
  assert.equal(w.incidents, 4);
  assert.equal(w.prior_incidents, 3);
  assert.equal(w.same_incident_runs, 1, 'the earlier analysis of the current window is the same incident');
  assert.deepEqual(w.history.map((h) => String(h.start).slice(5, 10)), ['05-06', '05-08', '05-10']);
  assert.ok(w.history.every((h) => h.start.startsWith('2026-05-')), 'timeline is sorted by data window');
  assert.equal(w.current.metric, 'per_day_relative');
  assert.equal(w.current.magnitude, 1.03);
  assert.equal(w.trend, 'escalating');

  const f = bySubject['F_PS002@PV1'];
  assert.equal(f.recurrence, 'recurring');
  assert.equal(f.incidents, 2);
  const m = bySubject['MD_TH017@PV'];
  assert.equal(m.recurrence, 'isolated');
  assert.equal(m.prior_incidents, 0);
  assert.deepEqual(m.coverage, { comparable: 4, with: 0 });

  // similar cases: three distinct windows (05-08 collapses its two analyses into one row), best match first;
  // equal similarity is broken by the more recent analysis
  assert.equal(r.similar.length, 3);
  assert.equal(r.stats.similar, 3);
  assert.equal(r.stats.similar_cases, 4);
  assert.deepEqual(r.similar.map((c) => String(c.window.start).slice(5, 10)), ['05-08', '05-10', '05-06']);
  assert.equal(r.similar[0].case_ids.length, 2, 'two analyses of one window are one row');
  assert.ok(r.similar[0].similarity > r.similar[1].similarity);
  assert.deepEqual(r.similar[0].shared.map((s) => s.subject).sort(), ['F_PS002@PV1', 'W1C89@PV1']);
  assert.equal(r.similar[0].verdict.score, 60);
  assert.ok(r.notes.some((n) => n.includes('L5')));
});

test('recallCases: first case of a line and cross-intent reuse (DOE effects, advisory actions, campaign setpoints)', () => {
  const first = recallCases({ storeDir: STORE, runDir: makeStability({ runId: 'solo', dirName: 'solo', start: '2026-05-01 00:00:00', end: '2026-05-01 06:00:00', drift: [{ name: 'X1', perDay: 0.2 }] }), runId: 'solo', lineId: 'brand-new-line' });
  assert.equal(first.library.cases, 0);
  assert.equal(first.similar.length, 0);
  assert.equal(first.subjects[0].recurrence, 'isolated');
  assert.ok(first.notes.some((n) => n.includes('第一张')));

  const line = 'mixed-line';
  const doe = join(RUNS, 'doe-run');
  writeJson(join(doe, '02_analysis', 'effect_table.json'), { mode: 'designed', families: [{ response: 'quality', tests: [
    { term: 'W1C89@PV1', coefficient: 1.917819, p_value: 4e-10, q_value_bh: 2.5e-9, estimable: true },
    { term: 'F_PS002@PV1', coefficient: -1.379381, p_value: 7e-9, q_value_bh: 2.3e-8, estimable: true },
    { term: 'C', coefficient: -0.04, p_value: 0.7, q_value_bh: 0.7, estimable: true },
    { term: 'D', coefficient: null, estimable: false, reason_code: 'ALIASED' },
  ] }] });
  writeJson(join(doe, 'conclusions', 'doe_conclusion.json'), { analysis_mode: 'designed', key_findings: [{ id: 'KF-001', statement: 'W1C89@PV1 对响应 quality 存在正向效应' }] });
  const findings = extractFindingsForRun({ storeDir: STORE, runDir: doe, runId: 'doe1', intent: 'doe-analysis', lineId: line, observedAt: '2026-12-01T00:00:00.000Z' }).findings;
  assert.deepEqual(findings.filter((f) => f.claim_type === 'factor_effect').map((f) => [f.subject, f.direction]), [['W1C89@PV1', 'up'], ['F_PS002@PV1', 'down']], 'only significant, estimable effects are knowledge');
  assert.ok(findings.some((f) => f.subject === '__line__' && f.claim_type === 'doe_conclusion'), 'conclusion key_findings become the line-level finding');
  recordCase({ storeDir: STORE, runDir: doe, runId: 'doe1', intent: 'doe-analysis', lineId: line, observedAt: '2026-12-01T00:00:00.000Z' });

  const obs = join(RUNS, 'doe-obs');
  writeJson(join(obs, '02_analysis', 'correlation_report.json'), { mode: 'observational', pairs: [
    { target: 'thickness', parameter: 'MD_TH017@PV', r: 0.62, best_lag: 3, q_value_bh: 0.001, anti_spurious_verdict: 'PASS', evidence_level: 'L3' },
    { target: 'thickness', parameter: 'MD_TH001@PV', r: 0.81, best_lag: 1, anti_spurious_verdict: 'FAIL' },
    { target: 'thickness', parameter: 'MD_TH006@PV', r: 0.12, best_lag: 0, anti_spurious_verdict: 'PASS' },
  ] });
  const obsFindings = extractFindingsForRun({ storeDir: STORE, runDir: obs, runId: 'obs1', intent: 'doe-analysis', lineId: line, observedAt: '2026-12-02T00:00:00.000Z' }).findings;
  assert.deepEqual(obsFindings.map((f) => [f.subject, f.claim_type, f.direction]), [['MD_TH017@PV', 'correlation', 'up']], 'only validated, non-trivial pairs are experience');

  const campaign = join(RUNS, 'campaign');
  writeJson(join(campaign, 'conclusions', 'recipe.json'), { campaign_id: 'CMP-1', regime_key: 'quality', verification_status: 'observation', final_setpoints: { 'W1C89@PV1': 101.9, 'F_PS002@PV1': 55 } });
  const campaignFindings = extractFindingsForRun({ storeDir: STORE, runDir: campaign, runId: 'cmp1', intent: 'optimizer-campaign', lineId: line, observedAt: '2026-12-03T00:00:00.000Z' }).findings;
  assert.deepEqual(campaignFindings.filter((f) => f.claim_type === 'campaign_setpoint').map((f) => [f.subject, f.payload.setpoint]), [['W1C89@PV1', 101.9], ['F_PS002@PV1', 55]]);

  // a later stability run on the same line sees the DOE effect and the campaign setpoint of its drifting parameter
  recordCase({ storeDir: STORE, runDir: campaign, runId: 'cmp1', intent: 'optimizer-campaign', lineId: line, observedAt: '2026-12-03T00:00:00.000Z' });
  const later = recallCases({ storeDir: STORE, runDir: makeStability({ runId: 'stab-late', dirName: 'stab-late', start: '2026-05-12 00:00:00', end: '2026-05-12 06:00:00', drift: [{ name: 'W1C89@PV1', perDay: 0.4 }] }), runId: 'stab-late', lineId: line, observedAt: '2026-12-20T00:00:00.000Z' });
  const s = later.subjects.find((x) => x.subject === 'W1C89@PV1');
  assert.equal(s.incidents, 3, 'DOE effect + campaign setpoint + this window');
  assert.equal(s.recurrence, 'chronic');
  assert.deepEqual(s.history.map((h) => h.intent), ['doe-analysis', 'optimizer-campaign']);
  assert.equal(s.history[0].magnitude, 1.917819);
  assert.equal(s.coverage, null, 'no comparable time-window history: only signature comparison');
});

// ── detection ─────────────────────────────────────────────────────────────

test('detection: intent precedence, run id normalisation, requested window from the line-API manifest', () => {
  const dir = join(RUNS, 'detect');
  mkdirSync(join(dir, 'sentinel'), { recursive: true });
  writeJson(join(dir, 'sentinel', 'alert.json'), { status: 'ok', alerts: [] });
  assert.equal(detectIntent(dir), 'quick-screen', 'artifact probing');
  writeJson(join(dir, 'auto_route_decision.json'), { selected_intent: 'stability-report' });
  assert.equal(detectIntent(dir), 'stability-report', 'auto route decision');
  writeJson(join(dir, 'run_manifest.json'), { run_id: '202612271333132_iddline_4331e802', analysis_intent: 'auto', completed_at: '2026-12-27T05:12:00.000Z' });
  assert.equal(detectIntent(dir), 'stability-report', 'auto resolves through the route decision');
  assert.equal(detectIntent(dir, 'doe-analysis'), 'doe-analysis', 'explicit wins');
  assert.equal(detectRunId(dir), '4331e802');
  assert.equal(normalizeRunId('demo-WDEMO-A'), 'demo-WDEMO-A');

  const req = makeStability({ runId: 'req', dirName: 'req', start: '2026-05-12 08:00:00', end: '2026-05-12 14:00:00', requested: ['2026-05-12 00:00', '2026-05-12 06:00'], drift: [{ name: 'A', perDay: 0.1 }] });
  const w = detectRequestedWindow(req);
  assert.equal(w.start, '2026-05-12 00:00');
  assert.equal(w.end, '2026-05-12 06:00');
  const card = buildCase({ storeDir: STORE, runDir: req, runId: 'req', lineId: 'req-line' });
  assert.equal(card.requested_window.start, '2026-05-12 00:00');
  assert.equal(card.window.start, '2026-05-12 08:00:00', 'the data axis is kept apart from the requested wall clock');
  assert.ok(TIME_SERIES_INTENTS.has('stability-report') && !TIME_SERIES_INTENTS.has('doe-analysis'));

  // the agent copied no manifest and left run_config.data_path empty, but wrote the data time
  // axis (ISO instants) into report_context.window — that is NOT the requested window
  const dataDir = join(RUNS, 'data-folder', 'c_abc');
  writeJson(join(dataDir, 'tool-20260506T160000000_20260506T220000000.manifest.json'), {
    request: { url: 'http://plant/api/query', body: JSON.stringify({ start_time: '2026-05-07 00:00:00', end_time: '2026-05-07 06:00:00' }) },
  });
  const bare = makeStability({ runId: 'nomani', dirName: 'nomani', start: '2026-05-06T16:00:00+00:00', end: '2026-05-06T22:00:00+00:00', drift: [{ name: 'A', perDay: 0.1 }] });
  writeJson(join(bare, '00_input', 'report_context.json'), { line_id: 'x', window: { from: '2026-05-06T16:00:00.000Z', to: '2026-05-06T22:00:00.000Z', timezone: 'Asia/Shanghai' } });
  writeJson(join(bare, '00_input', 'run_config.json'), { data_path: '' });
  assert.equal(detectRequestedWindow(bare), null, 'the data axis is never reported as the requested window');
  const bareCard = buildCase({ storeDir: STORE, runDir: bare, runId: 'nomani', lineId: 'bare-line' });
  assert.equal(bareCard.requested_window, null);
  assert.equal(String(bareCard.window.start).slice(0, 19), '2026-05-06T16:00:00', 'the data axis stays on its own clock');
  // the run row's data path (completion hook / backfill argument, or IDD_DATA_PATH inside a run) finds the manifest
  const viaArg = detectRequestedWindow(bare, { dataPath: dataDir });
  assert.deepEqual([viaArg.start, viaArg.end, viaArg.source], ['2026-05-07 00:00:00', '2026-05-07 06:00:00', 'line-api manifest request (data folder)']);
  const saved = process.env.IDD_DATA_PATH;
  try {
    process.env.IDD_DATA_PATH = dataDir;
    assert.equal(detectRequestedWindow(bare).start, '2026-05-07 00:00:00');
    assert.equal(buildCase({ storeDir: STORE, runDir: bare, runId: 'nomani', lineId: 'bare-line' }).requested_window.start, '2026-05-07 00:00:00');
  } finally {
    if (saved === undefined) delete process.env.IDD_DATA_PATH; else process.env.IDD_DATA_PATH = saved;
  }
});

test('line identity: the start snapshot mirrors the run row line id and covers runs without report_context', () => {
  const dir = join(RUNS, 'identity');
  writeJson(join(dir, '00_input', 'context', 'line_memory.json'), { line_key: '06e8ee95-dee9-4111-9888-02750429038b' });
  const id = resolveLineIdentity({ storeDir: STORE, runDir: dir });
  assert.equal(id.lineKey, '06e8ee95-dee9-4111-9888-02750429038b');
  assert.equal(id.source, '00_input/context/line_memory.json.line_key');
  // the run row stays authoritative over every artifact
  writeJson(join(dir, 'line_report', 'stability_report.json'), { line: { line_id: 'artifact-alias' } });
  assert.equal(resolveLineIdentity({ storeDir: STORE, runDir: dir, lineId: 'row-line' }).lineKey, 'row-line');
  assert.equal(resolveLineIdentity({ storeDir: STORE, runDir: dir }).lineKey, '06e8ee95-dee9-4111-9888-02750429038b');
});

test('line identity inside a platform run: IDD_LINE_ID (the run row line id) outranks what the agent wrote', () => {
  const dir = join(RUNS, 'identity-env');
  // what a live OMP run left behind: the agent rewrote the landed line_id with its own scene name
  writeJson(join(dir, '00_input', 'report_context.json'), { line_id: 'iddline_d2627058' });
  writeJson(join(dir, 'line_report', 'stability_report.json'), { line: { line_id: 'iddline_d2627058' } });
  const saved = process.env.IDD_LINE_ID;
  try {
    delete process.env.IDD_LINE_ID;
    assert.equal(resolveLineIdentity({ storeDir: STORE, runDir: dir }).lineKey, 'iddline-d2627058', 'offline nothing more authoritative is known');
    process.env.IDD_LINE_ID = 'eaae2d73-f5dd-4443-b711-491f49cf028b';
    const id = resolveLineIdentity({ storeDir: STORE, runDir: dir });
    assert.equal(id.lineKey, 'eaae2d73-f5dd-4443-b711-491f49cf028b');
    assert.equal(id.source, 'env:IDD_LINE_ID');
    // the run row itself (completion hook / backfill) stays the top authority
    assert.equal(resolveLineIdentity({ storeDir: STORE, runDir: dir, lineId: 'row-line' }).source, 'run.line_id');
    // a blank value is not an identity
    process.env.IDD_LINE_ID = '  ';
    assert.equal(resolveLineIdentity({ storeDir: STORE, runDir: dir }).lineKey, 'iddline-d2627058');
    // the CLI, run the way the agent's tools run (env inherited through bash), files the recall under the real line
    const runDir = makeStability({ runId: 'envrun', start: '2026-05-07 00:00:00', end: '2026-05-07 06:00:00', drift: [{ name: 'F_PS005@PV1', perDay: 0.2 }] });
    const r = spawnSync(process.execPath, [CLI, 'recall', '--run-dir', runDir, '--json'], {
      encoding: 'utf8', env: { ...process.env, IDD_LINE_ID: 'eaae2d73-f5dd-4443-b711-491f49cf028b' },
    });
    const summary = JSON.parse(r.stdout);
    assert.equal(summary.line_key, 'eaae2d73-f5dd-4443-b711-491f49cf028b');
    assert.equal(JSON.parse(readFileSync(join(runDir, 'case_recall', 'prior_cases.json'), 'utf8')).line_key, 'eaae2d73-f5dd-4443-b711-491f49cf028b');
  } finally {
    if (saved === undefined) delete process.env.IDD_LINE_ID; else process.env.IDD_LINE_ID = saved;
  }
});

test('deep-diagnosis: canonical hypotheses object yields problem signatures; manifests give line id and input_manifest the window', () => {
  const dir = join(RUNS, 'deep-canonical');
  writeJson(join(dir, '04_diagnostics', 'diagnosis.json'), {
    diagnosis_type: 'COMPETING_SET',
    primary_finding: '批次 H2652679 缺陷激增，根因位于未观测环节',
    hypotheses: {
      surviving: [
        { id: 'H4', name: '未观测下游段扰动', root_physical_cause: 'TDO/热定型段扰动', mechanism_class: 'OPERATION', chain_quality: 'PLAUSIBLE_HYPOTHESIS' },
        { id: 'H5', name: '原料批次成分变化', root_physical_cause: '三聚体/水分超标', mechanism_class: 'CONTAMINATION', confidence: 60 },
      ],
      competing_sets: [{ set_id: 'CS1', hypotheses: ['H4', 'H5'], discriminability: 'INDISTINGUISHABLE', reason: '共享同一观测签名', confidence_ceiling: 65 }],
      eliminated: [{ hypothesis_id: 'H1', exclusion_type: 'COMBINED', specific_evidence: '统计+物理排除', exclusion_confidence: 95 }],
    },
  });
  writeJson(join(dir, '04_diagnostics', 'confidence.json'), { overall_confidence: 65, confidence_breakdown: { H4: { confidence_score: 58 }, H5: { confidence_score: 60 } } });
  writeJson(join(dir, '00_input', 'input_manifest.json'), { data_profile: { window: { from_utc: '2026-05-09T22:00:00.000Z', to_utc: '2026-05-10T04:00:00.000Z' } } });
  writeJson(join(dir, '00_input', 'data', 'x.manifest.json'), {
    line_id: 'eaae2d73-f5dd-4443-b711-491f49cf028b',
    request: { body: JSON.stringify({ start_time: '2026-05-10 06:00:00', end_time: '2026-05-10 12:00:00' }) },
  });
  const saved = process.env.IDD_LINE_ID;
  delete process.env.IDD_LINE_ID;
  try {
    const card = buildCase({ storeDir: STORE, runDir: dir, runId: 'deep1' });
    assert.equal(card.line_key, 'eaae2d73-f5dd-4443-b711-491f49cf028b', 'a tool run outside the engine process tree (no IDD_LINE_ID) still finds the bound line');
    assert.deepEqual(card.problems.map((p) => p.sig), ['H4::hypothesis', 'H5::hypothesis', 'CS1::competing_set']);
    assert.ok(card.problems.every((p) => p.severity === 'high'));
    assert.equal(card.problems[0].confidence, 58, 'confidence falls back to confidence.json when the hypothesis omits it');
    assert.equal(card.problems[2].confidence, null, 'the competing-set finding has no numeric confidence (never 0)');
    assert.equal(card.problems.some((p) => p.subject === 'H1'), false, 'eliminated hypotheses are tested-and-ruled-out, not problem signatures');
    assert.equal(card.window.start, '2026-05-09T22:00:00.000Z');
    assert.equal(card.window.source, '00_input/input_manifest.json#data_profile.window');
    assert.equal(card.requested_window.start, '2026-05-10 06:00:00');
    assert.equal(card.verdict.grade, 'COMPETING_SET');
  } finally {
    if (saved !== undefined) process.env.IDD_LINE_ID = saved;
  }
});

test('repaired deep summaries use only the last verified delivery in cards and line memory', () => {
  const runDir = join(RUNS, 'repaired');
  const opts = { storeDir: STORE, runDir, runId: 'repair01', lineId: 'repair-test', intent: 'deep-diagnosis' };
  const original = '批次缺口从 08:00 开始';
  const revised = '批次缺口从 08:30 开始';
  writeJson(join(runDir, '04_diagnostics/diagnosis.json'), {
    diagnosis_type: 'NEEDS_DATA', primary_finding: original, hypotheses: [{ id: 'H1', name: '未补足数据' }],
  });
  const finding = () => extractFindingsForRun(opts).findings.find(f => f.claim_type === 'diagnosis_conclusion');
  const before = finding();
  assert.equal(before.detail, original);
  assert.equal(buildCase(opts).summary, original);
  const check = expected => {
    const card = buildCase(opts);
    const row = finding();
    assert.equal(card.summary, expected);
    assert.equal(card.verdict.summary, expected);
    assert.equal(row.detail, expected);
    assert.equal(row.finding_id, before.finding_id);
    return row;
  };
  const fallback = 'NEEDS_DATA，报告已返修，请查看终审报告。';
  writeJson(join(runDir,'run_manifest.json'), {pipeline:{report_repair_count:2}});
  check(fallback);
  const log = join(runDir,'.pipeline_events.jsonl');
  const events = [1,2].map(repair_round => ({event:'report_repair',agent:'main-agent',step:'reporter',repair_round}));
  const persist = () => writeFileSync(log, events.map(e => JSON.stringify(e)).join('\n')+'\n');
  const review = '05_review/html_review.json';
  const render = 'render_manifest.json';
  const final = 'pipeline_finalize_report.json';
  const save = (file, value) => {
    const path = join(runDir, file);
    if (typeof value === 'string') writeFileSync(path, value);
    else writeJson(path, value);
    return createHash('sha256').update(readFileSync(path)).digest('hex');
  };
  const role = (agent, step, outputs) => {
    const versions = Object.fromEntries(Object.entries(outputs).map(([file,value]) => [file, save(file,value)]));
    events.push({event:'agent_start',agent,step},{event:'agent_complete',agent,step,versions});
    return versions;
  };
  role('reporter','reporter',{'report.md':revised,'run_summary.json':{primary_finding:original}});
  role('report-reviewer','audit',{'optimizer.md':'ENDORSED'});
  const page = role('html-visualizer','present',{'diagnostic-report.html':revised,[render]:{conclusion:{plain_language:revised}},'html_selfcheck.json':{}});
  const checked = role('html-reviewer','present',{[review]:{verdict:'pass'}});
  events.push({event:'run_completed',agent:'main-agent',step:'present',status:'PASS',finalize_report:final});
  persist();
  check(fallback);
  save(final,{overall:'FAIL'});
  check(fallback);
  save(final,{overall:'PASS'});
  const verified = check(revised);
  assert.ok(verified.sources.some(s => s.path === render && s.sha256 === 'sha256:' + page[render]));
  events.push({event:'step_complete',agent:'main-agent',step:'experience_distill'},{event:'enhance_skipped',agent:'main-agent'});
  persist();
  check(revised);
  events.push({event:'run_failed',agent:'main-agent',step:'present',status:'FAIL'});
  persist();
  check(fallback);
  events.splice(-3);
  persist();
  assert.equal(recordCase(opts).case.verdict.source, 'render_manifest.json#conclusion.plain_language');
  for (const file of ['report.md','run_summary.json','optimizer.md','diagnostic-report.html',render,'html_selfcheck.json',review]) {
    const bytes = readFileSync(join(runDir,file));
    writeFileSync(join(runDir,file),Buffer.concat([bytes,Buffer.from(' ')]));
    check(fallback);
    writeFileSync(join(runDir,file),bytes);
  }
  checked[review] = save(review,{verdict:'warn'});
  persist();
  check(fallback);
  checked[review] = save(review,{verdict:'pass'});
  page[render] = save(render,{conclusion:{plain_language:'  ',primary_finding:original}});
  persist();
  check(fallback);
  page[render] = save(render,{conclusion:{plain_language:revised}});
  events.splice(-1,0,{event:'agent_start',agent:'html-visualizer',step:'present'});
  persist();
  check(fallback);
  assert.equal(recordCase(opts).case.summary, fallback);
});

test('deep-diagnosis fast mode: line id and window come from the backend-landed sidecars beside the data file', () => {
  const bundle = join(RUNS, 'deep-bundle');
  mkdirSync(bundle, { recursive: true });
  writeFileSync(join(bundle, 'x.csv'), 'time,v\n');
  writeJson(join(bundle, 'x.manifest.json'), {
    line_id: 'eaae2d73-f5dd-4443-b711-491f49cf028b',
    request: { body: JSON.stringify({ start_time: '2026-05-10 06:00:00', end_time: '2026-05-10 12:00:00' }) },
  });
  writeJson(join(bundle, 'x.report_context.json'), {
    line_id: 'eaae2d73-f5dd-4443-b711-491f49cf028b',
    window: { from: '2026-05-09T22:00:00.000Z', to: '2026-05-10T04:00:00.000Z' },
  });
  const dir = join(RUNS, 'deep-fast');
  const csv = join(bundle, 'x.csv').replaceAll('\\', '/');
  writeJson(join(dir, '04_diagnostics', 'diagnosis.json'), {
    diagnosis_type: 'COMPETING_SET', primary_finding: '批次缺陷激增',
    hypotheses: { surviving: [{ id: 'H4', name: 'A', root_physical_cause: 'B', confidence: 57 }], competing_sets: [], eliminated: [] },
  });
  // fast mode: no manifest copied into 00_input, input_manifest carries no data_profile.window
  writeJson(join(dir, '00_input', 'run_config.json'), { data_path: csv });
  writeJson(join(dir, '00_input', 'input_manifest.json'), { files: [{ path: csv }], rows: 721 });
  const saved = process.env.IDD_LINE_ID;
  delete process.env.IDD_LINE_ID;
  try {
    const card = buildCase({ storeDir: STORE, runDir: dir, runId: 'deep2' });
    assert.equal(card.line_key, 'eaae2d73-f5dd-4443-b711-491f49cf028b');
    assert.equal(card.window.source, 'landed report_context#window');
    assert.equal(card.window.start, '2026-05-09T22:00:00.000Z');
    assert.equal(card.requested_window.start, '2026-05-10 06:00:00');
    assert.deepEqual(card.problems.map((p) => p.sig), ['H4::hypothesis']);
  } finally {
    if (saved !== undefined) process.env.IDD_LINE_ID = saved;
  }
});

test('deep: confidence is sourced from the diagnosis, never from a Judge score or an untyped legacy card', () => {
  const lineId = 'deep-confidence';
  const make = (runId, overall, day = '2026-05-01') => {
    const runDir = join(RUNS, runId);
    writeJson(join(runDir, '04_diagnostics', 'diagnosis.json'), {
      diagnosis_type: 'COMPETING_SET', primary_finding: '检测波动',
      hypotheses: { surviving: [{ id: 'H4', name: '检测计量偏差' }] },
    });
    if (overall !== undefined) writeJson(join(runDir, '04_diagnostics', 'confidence.json'), { overall_confidence: overall });
    writeJson(join(runDir, '00_input', 'input_manifest.json'), { data_profile: {
      window: { from_utc: day + 'T00:00:00Z', to_utc: day + 'T06:00:00Z' },
    } });
    return { storeDir: STORE, runId, runDir, lineId, intent: 'deep-diagnosis',
      observedAt: day + 'T10:00:00Z', extra: { score: 95, grade: 'PASS', source: 'completion-hook' } };
  };
  for (const [value, expected] of [[55, 55], [{ score: 62 }, 62], [{ score: 0 }, 0], [undefined, null], [{ score: 110 }, null]]) {
    const opts = make('conf' + String(expected) + (value === undefined ? 'missing' : ''), value);
    const card = buildCase(opts);
    assert.equal(card.verdict.score, expected);
    assert.equal(card.verdict.score_kind, 'diagnosis_confidence');
    assert.equal(card.verdict.grade, 'COMPETING_SET');
    const finding = extractFindingsForRun(opts).findings.find((f) => f.claim_type === 'diagnosis_conclusion');
    assert.equal(finding.confidence, expected);
  }
  const legacy = buildCase(make('legacy01', undefined, '2026-05-02'));
  delete legacy.verdict.score_kind;
  legacy.verdict.score = 95;
  writeCases(STORE, lineId, [legacy]);
  recordCase(make('typed001', { score: 62 }));
  const raw = readFileSync(join(STORE, lineId, 'cases.jsonl'), 'utf-8').trim().split('\n').map(JSON.parse);
  assert.equal(raw.find((c) => c.case_id === 'legacy01').verdict.score, 95, 'stored legacy card stays untouched');
  assert.equal(readCases(STORE, lineId).find((c) => c.case_id === 'legacy01').verdict.score, null);
  const r = recallCases(make('compare1', 65, '2026-05-02'));
  assert.equal(r.same_window[0].verdict.score, null);
  assert.equal(r.subjects[0].history[0].verdict.score_kind, 'diagnosis_confidence');
  for (const body of [renderChapterMd(r), renderReferenceMd(r), renderChapterHtml(r)]) {
    assert.match(body, /COMPETING_SET · 根因置信度 62\/100/);
    assert.match(body, /根因置信度未核实/);
    assert.doesNotMatch(body, /根因置信度 95|95\s*\/\s*COMPETING_SET|PASS/);
  }
});

test('deep: repeated local CSV runs without an observed interval are similar but never independent incidents', () => {
  const lineId = 'deep-local-csv';
  const make = (runId, window = null) => {
    const runDir = join(RUNS, runId);
    writeJson(join(runDir, '04_diagnostics', 'diagnosis.json'), {
      diagnosis_type: 'COMPETING_SET', primary_finding: '检测波动',
      hypotheses: { surviving: [{ id: 'H1', name: '检测计量偏差' }, { id: 'H2', name: '温度漂移', confidence: 0 }] },
    });
    writeJson(join(runDir, '00_input', 'input_manifest.json'), {
      rows: 100, time_column: 'time', preview: [['2026-05-01 00:00:00', 5]], data_profile: { window },
    });
    return { storeDir: STORE, runId, runDir, lineId, intent: 'deep-diagnosis', observedAt: '2026-12-19T00:00:00Z' };
  };
  const first = recordCase(make('local001')).case;
  assert.equal(first.problems[0].confidence, null);
  assert.equal(first.problems[1].confidence, 0);
  recordCase(make('local002'));
  const third = recallCases(make('local003'));
  assert.equal(third.stats.similar_cases, 2);
  assert.equal(third.library.incidents, 0);
  assert.equal(third.stats.chronic + third.stats.recurring, 0);
  assert.equal(third.subjects[0].incidents, 1);
  assert.equal(third.subjects[0].coverage, null);
  assert.deepEqual(third.subjects[0].history, []);
  assert.match(renderChapterMd(third), /无法判断是否复发/);
  assert.match(renderChapterHtml(third), /无法判断是否复发/);

  const day = (n) => ({ from_utc: '2026-05-0' + n + 'T00:00:00Z', to_utc: '2026-05-0' + n + 'T06:00:00Z' });
  recordCase(make('badtime1', { from_utc: 'invalid', to_utc: day(1).to_utc }));
  recordCase(make('badtime2', { from_utc: day(1).from_utc }));
  recordCase(make('badtime3', { from_utc: day(1).to_utc, to_utc: day(1).from_utc }));
  recordCase(make('valid001', day(1)));
  const known = recallCases(make('valid002', day(2)));
  assert.equal(known.library.incidents, 1);
  assert.equal(known.subjects[0].recurrence, 'recurring');
  assert.deepEqual(known.subjects[0].history.map((h) => h.case_ids), [['valid001']]);
  recordCase(make('valid002', day(2)));
  const unknown = recallCases(make('local004'));
  assert.equal(unknown.library.incidents, 2);
  assert.equal(unknown.subjects[0].prior_incidents, 0);
  assert.equal(unknown.subjects[0].coverage, null);
  assert.equal(unknown.subjects[0].recurrence, 'unavailable');
});

test('deep: incomplete, unmatched and local claims are unassessable even with other time-series windows', () => {
  const lineId = 'deep-incomparable';
  const runDir = join(RUNS, 'uncompared');
  for (const day of ['01', '02']) {
    const runId = 'unrelated' + day;
    recordCase({ storeDir: STORE, runId, lineId, observedAt: '2026-05-04T10:00:00Z',
      runDir: makeStability({ runId, start: '2026-05-' + day + 'T00:00:00Z', end: '2026-05-' + day + 'T06:00:00Z',
        drift: [{ name: 'P1', perDay: 0.6 }] }) });
  }
  writeJson(join(runDir, '04_diagnostics', 'diagnosis.json'), {
    diagnosis_type: 'NEEDS_DATA', hypotheses: {
      surviving: [{ id: 'H1', name: '过滤器'.repeat(50) }, { id: 'H4', name: '纵拉辊扭矩持续异常' }],
      competing_sets: [{ set_id: 'CS1', hypotheses: ['H1', 'H4'] }],
    },
  });
  writeJson(join(runDir, '00_input', 'input_manifest.json'), { data_profile: {
    window: { from_utc: '2026-05-03T00:00:00Z', to_utc: '2026-05-03T06:00:00Z' },
  } });
  writeJson(join(runDir, 'run_manifest.json'), { run_id: 'uncompared', created: '2026-05-05T10:00:00Z' });
  const cli = spawnSync(process.execPath, [CLI, 'recall', '--run-dir', runDir, '--store-dir', STORE, '--line-id', lineId],
    { encoding: 'utf-8', env: { ...process.env, IDD_CASE_RECALL: '1', IDD_DATA_PATH: '' } });
  assert.equal(cli.status, 0, cli.stderr);
  const read = (name) => readFileSync(join(runDir, 'case_recall', name), 'utf8');
  const result = JSON.parse(read('prior_cases.json'));
  for (const stats of [result.stats, JSON.parse(cli.stdout), JSON.parse(read('step_status.json'))]) {
    assert.equal(stats.library_incidents, 2);
    assert.equal(stats.unavailable, 3);
    assert.equal(stats.isolated, 0);
    assert.equal(stats.subjects, stats.chronic + stats.recurring + stats.isolated + stats.unavailable);
  }
  assert.deepEqual(JSON.parse(cli.stdout).recurring_subjects, []);
  assert.ok(result.subjects.every((s) => s.recurrence === 'unavailable' && s.coverage === null));
  assert.match(result.subjects.find((s) => s.subject === 'H1').current.detail, /…$/);
  assert.equal(result.subjects.find((s) => s.subject === 'H4').current.detail, '纵拉辊扭矩持续异常');
  for (const text of [read('chapter.md'), read('chapter.html')]) {
    assert.match(text, /暂无法判定/);
    assert.match(text, /假设表述不完整/);
    assert.match(text, /同文假设/);
    assert.match(text, /竞争集编号/);
    assert.match(text, /历史高频指标，本次未做逐项对照/);
    assert.doesNotMatch(text, /0 \/ 2|孤例|历史反复出现、本次未见|本次问题清单里没有它/);
  }
  const check = spawnSync(process.execPath, [join(SHARED, 'scripts', 'validate.mjs'), join(SHARED, 'schemas', 'case_recall.schema.json'),
    join(runDir, 'case_recall', 'prior_cases.json')], { encoding: 'utf-8' });
  assert.equal(check.status, 0, check.stdout + check.stderr);
});

test('recall: replay cuts off future observations before ranking, recurrence and history-only, independent of ingestion order', () => {
  const line_key = 'as-of-line';
  const row = (case_id, start, end) => ({
    case_id, line_key, intent: 'deep-diagnosis', observed_at: '2026-12-01T00:00:00Z', window: { start, end },
    problems: [{ subject: 'H1', claim_type: 'hypothesis', sig: 'H1::hypothesis', detail: '工段温度波动', severity: 'high' }],
  });
  const current = row('today', '2026-05-09T22:00:00Z', '2026-05-10T04:00:00Z');
  const prior = row('prior', '2026-05-09T08:00:00+08:00', '2026-05-09T10:00:00+08:00');
  const repeat = row('repeat', '2026-05-10T06:00:00+08:00', '2026-05-10T12:00:00+08:00');
  const future = row('later', '2026-05-12 00:00:00', '2026-05-12 06:00:00');
  writeCases(STORE, line_key, [
    prior, repeat, future, { ...future, case_id: 'leak', intent: 'stability-report', also_seen: ['FUTURE::drift'] },
    row('partial', '2026-05-09T23:00:00Z', '2026-05-10T04:10:00Z'),
    row('laterUTC', '2026-05-09T23:00:00-07:00', '2026-05-10T01:00:00-07:00'),
    row('unclear', '2026-05-10 01:00:00', '2026-05-10 02:00:00'),
  ]);
  const r = recallCases({ storeDir: STORE, current });
  assert.equal(r.library.cases, 2);
  assert.equal(r.library.incidents, 2);
  assert.deepEqual(r.same_window.map((s) => s.case_id), ['repeat']);
  assert.deepEqual(r.similar.map((s) => s.case_id).sort(), ['prior', 'repeat']);
  assert.deepEqual(r.subjects[0].history.map((h) => h.case_ids), [['prior']]);
  assert.equal(r.subjects[0].recurrence, 'recurring');
  assert.equal(r.subjects[0].same_incident_runs, 1);
  assert.equal(r.library.last_window, repeat.window.start);
  assert.deepEqual(r.history_only, []);
  assert.doesNotMatch(JSON.stringify(r), /FUTURE|2026-05-12/);
  assert.match(renderChapterMd(r), /时区/);

  const wall = row('wall', '2026-05-10 01:00:00', '2026-05-10 06:00:00');
  writeCases(STORE, line_key, [future, row('earlier', '2026-05-09 20:00:00', '2026-05-09 22:00:00'),
    row('next', '2026-05-10 06:00:00', '2026-05-10 07:00:00')]);
  const naive = recallCases({ storeDir: STORE, current: wall });
  assert.deepEqual(naive.similar.map((s) => s.case_id), ['earlier']);
});

test('recall: a requested window later than the replay is excluded even without a measured window', () => {
  const line_key = 'as-of-requests';
  const current = {
    case_id: 'now', line_key, intent: 'stability-report', observed_at: '2026-12-30T00:00:00Z',
    window: { start: '2026-05-06T16:00:00Z', end: '2026-05-06T22:00:00Z' },
    requested_window: { start: '2026-05-07 00:00:00', end: '2026-05-07 06:00:00' },
    problems: [{ subject: 'W1C8A', claim_type: 'drift', sig: 'W1C8A::drift', severity: 'high' }],
  };
  const advisory = (case_id, start, end) => ({
    ...current, case_id, intent: 'improvement-advisory', window: null, requested_window: { start, end },
  });
  const past = advisory('past', '2026-05-06 00:00', '2026-05-06 06:00');
  writeCases(STORE, line_key, [
    past,
    advisory('future', '2026-05-10 06:00', '2026-05-10 12:00'),
    advisory('start-only', '2026-05-10 06:00'),
    advisory('partial', '2026-05-07 03:00', '2026-05-07 07:00'),
    { ...current, case_id: 'later-data', window: { ...current.window, end: '2026-05-06T22:00:01Z' } },
  ]);
  const result = recallCases({ storeDir: STORE, current });
  assert.equal(result.library.cases, 1);
  assert.deepEqual(result.similar.map(c => c.case_id), ['past']);
  assert.equal(result.subjects[0].recurrence, 'recurring');
  assert.deepEqual(result.subjects[0].history.map(h => h.case_ids), [['past']]);
  assert.doesNotMatch(JSON.stringify(result), /future|start-only|partial|later-data/);
  assert.match(renderChapterMd(result), /请求窗晚于本次截止时刻的 4 份/);
});

test('recall: repeated operator windows remain citable without adding independent occurrences or verified measurements', () => {
  const line_key = 'requested-duplicates';
  const current = {
    case_id: 'now', line_key, intent: 'quick-screen', observed_at: '2026-12-30T00:00:00Z',
    window: { start: '2026-05-06T16:00:00Z', end: '2026-05-06T22:00:00Z' },
    requested_window: { start: '2026-05-07 00:00:00', end: '2026-05-07 06:00:00' },
    problems: [{ subject: 'P', claim_type: 'drift', sig: 'P::drift', severity: 'high' }],
  };
  const same = { ...current, case_id: 'same-request', intent: 'improvement-advisory', window: null,
    requested_window: { start: '2026-05-07T00:00', end: '2026-05-07T06:00' } };
  const old = { ...same, case_id: 'trial-1',
    requested_window: { start: '2026-05-06 00:00', end: '2026-05-06 06:00' } };
  writeCases(STORE, line_key, [same, old, { ...old, case_id: 'trial-2' },
    // The request was written with an offset while the current request was
    // not. The two measured UTC windows are independently verified as equal.
    { ...current, case_id: 'verified', intent: 'stability-report', requested_window: current.window }]);
  const result = recallCases({ storeDir: STORE, current });
  assert.equal(result.library.cases, 4);
  assert.equal(result.library.incidents, 1);
  assert.deepEqual(result.same_window_other_intents.map(c => c.case_id), ['verified']);
  assert.deepEqual(result.similar.flatMap(c => c.case_ids).sort(), ['same-request', 'trial-1', 'trial-2', 'verified']);
  const subject = result.subjects[0];
  assert.equal(subject.same_incident_runs, 2);
  assert.equal(subject.prior_incidents, 1);
  assert.equal(subject.recurrence, 'recurring');
  assert.deepEqual(subject.history[0].case_ids.sort(), ['trial-1', 'trial-2']);
  assert.equal(subject.history[0].windowless, true);
  assert.deepEqual(subject.coverage, { comparable: 1, with: 0 });
});

test('recall: an earlier request never masks a later measured response when the current case has only a request', () => {
  const line_key = 'request-only-cutoff';
  const span = day => ({ start: day + 'T00:00:00Z', end: day + 'T06:00:00Z' });
  const current = {
    case_id: 'now', line_key, intent: 'stability-report', observed_at: '2026-12-30T00:00:00Z',
    window: null, requested_window: span('2026-05-07'),
    problems: [{ subject: 'P', claim_type: 'drift', sig: 'P::drift', severity: 'high' }],
  };
  const prior = { ...current, requested_window: span('2026-05-06') };
  writeCases(STORE, line_key, [
    { ...prior, case_id: 'late', window: span('2026-05-10') },
    { ...prior, case_id: 'on-time', window: span('2026-05-06') },
  ]);
  const result = recallCases({ storeDir: STORE, current });
  assert.equal(result.library.cases, 1);
  assert.deepEqual(result.similar.map(c => c.case_id), ['on-time']);
});

test('recall: request-only evidence respects explicit offsets and never assumes the host timezone', () => {
  const line_key = 'request-timezones';
  const current = {
    case_id: 'now', line_key, intent: 'stability-report', observed_at: '2026-12-30T00:00:00Z',
    window: { start: '2026-05-06T16:00:00Z', end: '2026-05-06T22:00:00Z' },
    problems: [{ subject: 'P', claim_type: 'drift', sig: 'P::drift', severity: 'high' }],
  };
  const row = (case_id, start, end) => ({
    ...current, case_id, intent: 'improvement-advisory', window: null, requested_window: { start, end },
  });
  writeCases(STORE, line_key, [
    row('future', '2026-05-10 06:00', '2026-05-10 12:00'),
    row('future-zoned', '2026-05-07T06:00:00+08:00', '2026-05-07T06:00:01+08:00'),
    row('ambiguous', '2026-05-06 20:00', '2026-05-06 22:00'),
    row('earlier', '2026-05-05T05:00:00+08:00', '2026-05-05T06:00:00+08:00'),
  ]);
  const result = recallCases({ storeDir: STORE, current });
  assert.deepEqual(result.similar.map(c => c.case_id), ['earlier']);
  assert.equal(result.subjects[0].prior_incidents, 1);
  assert.match(renderChapterMd(result), /时区或时间轴/);
});

test('stability: only validated UTC observations restore the axis and permit cross-method comparisons', () => {
  const lineId = 'axis-line';
  const start = '2026-05-10 04:00:00';
  const end = '2026-05-10 10:00:00';
  const instant = { start: '2026-05-10T04:00:00Z', end: '2026-05-10T10:00:00Z' };
  const runDir = makeStability({ runId: 'shift', lineId, start, end, spc: ['T1'] });
  const context = join(runDir, '00_input', 'context', 'shift.manifest.json');
  writeJson(join(runDir, '00_input', 'preprocessing_report.json'), {
    selected_table: { file: 'shift.csv', n_rows: 721, time_column: 'time' },
  });
  const bytes = 'time,T1\n' + Array.from({ length: 721 }, (_, i) =>
    new Date(Date.parse(instant.start) + i * 30000).toISOString() + ',' + i).join('\n');
  mkdirSync(dirname(context), { recursive: true });
  writeFileSync(join(dirname(context), 'shift.csv'), bytes);
  const manifest = { ...instant, profile: 'window', rows: 721, line_id: lineId, timestamp_column: 'time',
    sha256: createHash('sha256').update(bytes).digest('hex'), request: { body: { start_time: '2026-05-10 12:00:00', end_time: '2026-05-10 18:00:00' } } };
  const prior = { line_key: lineId, intent: 'deep-diagnosis', window: instant, harness: 'omp', problems: [],
    observed_at: '2026-11-10T00:00:00Z', verdict: { grade: 'COMPETING_SET', score_kind: 'diagnosis_confidence', score: 40 } };
  writeCases(STORE, lineId, [
    { ...prior, case_id: 'earlier', observed_at: '2026-11-09T00:00:00Z' },
    { ...prior, case_id: 'previous' },
    { ...prior, case_id: 'mocked', harness: 'mock' },
    { ...prior, case_id: 'foreign', line_key: 'other-line' },
    { ...prior, case_id: 'future', window: { ...instant, end: '2026-05-10T10:00:01Z' } },
  ]);
  const recall = () => recallCases({ storeDir: STORE, runDir, lineId, runId: 'shift', observedAt: '2026-11-11T00:00:00Z' });
  for (const invalid of [{ rows: 722 }, { line_id: 'other-line' }, { timestamp_column: 'other' }, { end }, { sha256: 'a'.repeat(64) },
    { start: '2026-05-10T03:59:00Z' }, { end: '2026-05-10T10:00:01Z' }, { profile: 'table' }]) {
    writeJson(context, { ...manifest, ...invalid });
    const result = recall();
    assert.equal(result.current.window.start, start);
    assert.deepEqual(result.same_window_other_intents, []);
  }
  writeJson(context, manifest);
  const result = recall();
  assert.equal(result.current.window.start, instant.start);
  assert.equal(result.current.requested_window.start, manifest.request.body.start_time);
  assert.deepEqual(result.same_window_other_intents.map((c) => c.case_id), ['previous']);
  assert.deepEqual(result.same_window, []);
  assert.equal(result.library.incidents, 1);
  assert.equal(result.subjects[0].prior_incidents, 0);
  for (const text of [renderReferenceMd(result), renderChapterMd(result), renderChapterHtml(result)]) {
    assert.match(text, /深度诊断 · previous.*根因置信度 40\/100/);
    assert.doesNotMatch(text, /mocked|foreign|future/);
  }
  assert.match(renderChapterHtml(result), /class="hcase-scroll"[^>]*tabindex="0"><table/);
});

test('deep: local identifiers never establish recurrence, same-window disagreements remain citable', () => {
  const lineId = 'deep-identity';
  const deep = (runId, day, id, name) => {
    const runDir = join(RUNS, runId);
    writeJson(join(runDir, '04_diagnostics', 'diagnosis.json'), {
      diagnosis_type: 'COMPETING_SET', primary_finding: name,
      hypotheses: { surviving: [{ id, name }], competing_sets: [{ set_id: 'CS1', hypotheses: [id] }] },
    });
    writeJson(join(runDir, '00_input', 'input_manifest.json'), { data_profile: {
      window: { from_utc: day + 'T00:00:00Z', to_utc: day + 'T06:00:00Z' },
    } });
    return { storeDir: STORE, runId, runDir, lineId, intent: 'deep-diagnosis', observedAt: day + 'T12:00:00Z' };
  };
  for (const prior of [
    deep('prev0001', '2026-05-01', 'H4', '下游温度波动'),
    deep('prev0002', '2026-05-02', 'H5', '检测计量偏差'),
    deep('prev0003', '2026-05-03', 'H4', '原料成分变化'),
    deep('future01', '2026-05-04', 'H4', '检测计量偏差'),
  ]) {
    recordCase(prior);
    ingestRun(prior);
  }
  assert.equal(consolidate(STORE, lineId).entries.length, 0);
  const r = recallCases(deep('current1', '2026-05-03', 'H4', '检测计量偏差'));
  assert.equal(r.library.incidents, 3);
  assert.deepEqual(r.similar.map((c) => c.case_id), ['prev0002']);
  assert.equal(r.similar[0].shared[0].prior_subject, 'H5');
  assert.equal(r.subjects.find((s) => s.subject === 'H4').prior_incidents, 1);
  assert.equal(r.subjects.find((s) => s.subject === 'H4').recurrence, 'recurring');
  assert.equal(r.subjects.find((s) => s.subject === 'H4').coverage, null, 'case cards record survivors but not every evaluated hypothesis');
  assert.equal(r.subjects.find((s) => s.subject === 'CS1').prior_incidents, 0);
  assert.equal(r.subjects.find((s) => s.subject === 'CS1').recurrence, 'unavailable');
  assert.deepEqual(r.same_window.map((c) => c.case_id), ['prev0003']);
  assert.match(renderReferenceMd(r), /prev0003.*原料成分变化/);
  assert.match(renderChapterHtml(r), /prev0003/);
  assert.doesNotMatch(renderReferenceMd(r), /future01|218cb6b8/);
});

test('recall: unequal severity stays bounded, duplicates and windowless findings do not inflate coverage', () => {
  const line_key = 'bounded';
  const row = (case_id, day, severity) => ({
    case_id, line_key, intent: day ? 'quick-screen' : 'doe-analysis', observed_at: '2026-12-12T00:00:00Z',
    window: day ? { start: day + 'T00:00:00Z', end: day + 'T06:00:00Z' } : null,
    problems: [{ subject: 'P', claim_type: 'drift', sig: 'P::drift', severity }],
    also_seen: case_id === 'now' ? [] : ['Q::drift'],
  });
  const prior = row('past', '2026-05-01', 'info');
  writeCases(STORE, line_key, [prior, { ...prior, case_id: 'repeat' }, row('trial', null, 'info'),
    { ...prior, case_id: 'other', line_key: 'wrong-line' }, { ...prior, case_id: 'fake', harness: 'mock' }]);
  const r = recallCases({ storeDir: STORE, current: row('now', '2026-05-02', 'high') });
  assert.equal(r.library.cases, 3);
  assert.ok(r.similar.length && r.similar.every((c) => c.similarity < 1 && c.match_prior <= 1));
  assert.equal(r.history_only[0].cases, 1);
  assert.deepEqual(r.subjects[0].coverage, { comparable: 1, with: 1 });
  assert.match(renderChapterMd(r), /1 \/ 1 个可比窗口/);
  assert.match(renderChapterHtml(r), /1 \/ 1 个可比窗口/);
  const obs = (run_id, zone) => ({ run_id, data_window: { start: '2026-05-01T00:00:00' + zone, end: '2026-05-01T06:00:00' + zone } });
  assert.equal(independentCount([obs('a', 'Z'), obs('b', '+08:00')]), 2);
});

test('mergeLines carries the case cards over (line_key rewritten, one card per case_id)', () => {
  registerLine(STORE, { lineKey: 'merge-from', aliases: [] });
  registerLine(STORE, { lineKey: 'merge-into', aliases: [] });
  const dirA = makeStability({ runId: 'm1', dirName: 'm1', start: '2026-05-02 00:00:00', end: '2026-05-02 06:00:00', drift: [{ name: 'A', perDay: 0.1 }] });
  const dirB = makeStability({ runId: 'm2', dirName: 'm2', start: '2026-05-03 00:00:00', end: '2026-05-03 06:00:00', drift: [{ name: 'B', perDay: 0.1 }] });
  recordCase({ storeDir: STORE, runDir: dirA, runId: 'm1', lineId: 'merge-from', observedAt: '2026-12-05T00:00:00.000Z' });
  recordCase({ storeDir: STORE, runDir: dirB, runId: 'm2', lineId: 'merge-from', observedAt: '2026-12-06T00:00:00.000Z' });
  recordCase({ storeDir: STORE, runDir: dirA, runId: 'm1', lineId: 'merge-into', observedAt: '2026-12-05T00:00:00.000Z' });
  const res = mergeLines({ storeDir: STORE, fromKey: 'merge-from', intoKey: 'merge-into' });
  assert.equal(res.cases_moved, 1, 'm2 moves over; m1 is already in the target');
  const cards = readCases(STORE, 'merge-into');
  assert.deepEqual(cards.map((c) => c.case_id), ['m1', 'm2']);
  assert.ok(cards.every((c) => c.line_key === 'merge-into'));
  // the source line is gone from the registry and resolves to its target, so the
  // archived source file can never be read again under the old key
  assert.equal(resolveLineIdentity({ storeDir: STORE, runDir: dirB, lineId: 'merge-from' }).lineKey, 'merge-into');
});

// ── CLI + contracts ───────────────────────────────────────────────────────

test('CLI recall / record: artifacts, pipeline event, exit codes, opt-out, schema validation', () => {
  const line = 'cli-line';
  const cli = (args, cwd = ROOT) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf-8', cwd, env: { ...process.env, LINE_MEMORY_DIR: STORE, IDD_CASE_RECALL: '1' } });
  const store = join(STORE, 'cli-store');
  const prior = makeStability({ runId: 'cli-prior', dirName: 'cli-prior', start: '2026-05-06 00:00:00', end: '2026-05-06 06:00:00', drift: [{ name: 'W1C89@PV1', perDay: 0.3 }] });
  const rec = cli(['record', '--run-dir', prior, '--run-id', 'cli-prior', '--line-id', line, '--harness', 'omp', '--observed-at', '2026-12-10T00:00:00.000Z', '--store-dir', store]);
  assert.equal(rec.status, 0, rec.stdout + rec.stderr);
  assert.equal(JSON.parse(rec.stdout).recorded, true);
  const mock = cli(['record', '--run-dir', prior, '--run-id', 'cli-prior', '--line-id', line, '--harness', 'mock', '--store-dir', store]);
  assert.equal(mock.status, 2);
  assert.equal(JSON.parse(mock.stdout).recorded, false);

  const current = makeStability({ runId: '202612280800001_iddline_cli00001', dirName: '202612280800001_iddline_cli00001', start: '2026-05-08 00:00:00', end: '2026-05-08 06:00:00',
    drift: [{ name: 'W1C89@PV1', perDay: 0.5 }, { name: 'NEW@PV', perDay: 0.1 }], score: 66 });
  writeJson(join(current, 'run_manifest.json'), { run_id: '202612280800001_iddline_cli00001', analysis_intent: 'stability-report', completed_at: '2026-12-28T08:00:00.000Z' });
  const out = cli(['recall', '--run-dir', current, '--store-dir', store, '--line-id', line]);
  assert.equal(out.status, 0, out.stdout + out.stderr);
  const summary = JSON.parse(out.stdout);
  assert.equal(summary.status, 'completed');
  assert.equal(summary.run_id, 'cli00001');
  assert.equal(summary.library_cases, 1);
  assert.equal(summary.similar, 1);
  for (const rel of ['prior_cases.json', 'prior_cases.md', 'chapter.md', 'chapter.html', 'step_status.json']) assert.ok(existsSync(join(current, 'case_recall', rel)), rel);
  const events = readFileSync(join(current, '.pipeline_events.jsonl'), 'utf-8');
  assert.match(events, /"event":"case_recall_completed"/);

  const recall = JSON.parse(readFileSync(join(current, 'case_recall', 'prior_cases.json'), 'utf-8'));
  assert.equal(recall.schema, RECALL_CONTRACT);
  assert.equal(recall.subjects.find((s) => s.subject === 'NEW@PV').recurrence, 'isolated');
  assert.equal(recall.subjects.find((s) => s.subject === 'W1C89@PV1').recurrence, 'recurring');
  assert.match(readFileSync(join(current, 'case_recall', 'prior_cases.md'), 'utf-8'), /怎么用这份参考/);

  // opt-out: skipped, no chapter, still exit 0
  const opted = makeStability({ runId: 'opt', dirName: 'opt', start: '2026-05-09 00:00:00', end: '2026-05-09 06:00:00', drift: [{ name: 'W1C89@PV1', perDay: 0.3 }] });
  mkdirSync(join(opted, '00_input'), { recursive: true });
  writeFileSync(join(opted, '00_input', 'case_recall_opt_out'), '');
  const skip = cli(['recall', '--run-dir', opted, '--store-dir', store, '--line-id', line]);
  assert.equal(skip.status, 0);
  assert.equal(JSON.parse(skip.stdout).status, 'skipped');
  assert.equal(existsSync(join(opted, 'case_recall', 'chapter.md')), false);

  const disabled = spawnSync(process.execPath, [CLI, 'recall', '--run-dir', prior, '--line-id', line], {
    encoding: 'utf-8', env: { ...process.env, LINE_MEMORY_DIR: store, IDD_CASE_RECALL: '0' },
  });
  assert.equal(disabled.status, 0);
  assert.equal(JSON.parse(disabled.stdout).reason, 'disabled');
  assert.equal(JSON.parse(readFileSync(join(prior, 'case_recall', 'step_status.json'), 'utf-8')).status, 'skipped');
  assert.equal(existsSync(join(prior, 'case_recall', 'prior_cases.json')), false);

  // nothing to recall yet → exit 2 and an honest empty status
  const bare = join(RUNS, 'bare');
  mkdirSync(bare, { recursive: true });
  const none = cli(['recall', '--run-dir', bare, '--store-dir', store]);
  assert.equal(none.status, 2);
  assert.equal(JSON.parse(readFileSync(join(bare, 'case_recall', 'step_status.json'), 'utf-8')).status, 'empty');

  // both contracts validate against the shared schemas
  const validate = (schema, file) => spawnSync(process.execPath, [join(SHARED, 'scripts', 'validate.mjs'), join(SHARED, 'schemas', schema), file], { encoding: 'utf-8' });
  const vRecall = validate('case_recall.schema.json', join(current, 'case_recall', 'prior_cases.json'));
  assert.equal(vRecall.status, 0, vRecall.stdout + vRecall.stderr);
  const cardFile = join(RUNS, 'card.json');
  writeFileSync(cardFile, JSON.stringify(readCases(store, line).find((c) => c.case_id === 'cli-prior')));
  const vCard = validate('analysis_case.schema.json', cardFile);
  assert.equal(vCard.status, 0, vCard.stdout + vCard.stderr);
});

// ── report chapter + verbatim gate ────────────────────────────────────────

test('report chapter: Markdown / HTML carry the contract; report-section-check enforces the verbatim body', () => {
  const line = 'chapter-line';
  recordCase({ storeDir: STORE, runDir: makeStability({ runId: 'ch1', dirName: 'ch1', start: '2026-05-06 00:00:00', end: '2026-05-06 06:00:00', drift: [{ name: 'W1C89@PV1', perDay: 0.3 }] }), runId: 'ch1', lineId: line, observedAt: '2026-12-10T00:00:00.000Z' });
  const current = makeStability({ runId: 'ch2', dirName: 'ch2', start: '2026-05-08 00:00:00', end: '2026-05-08 06:00:00', requested: ['2026-05-08 00:00', '2026-05-08 06:00'], drift: [{ name: 'W1C89@PV1', perDay: 0.9 }, { name: 'ONLY@PV', perDay: 0.1 }], score: 41 });
  const recall = recallCases({ storeDir: STORE, runDir: current, runId: 'ch2', lineId: line, observedAt: '2026-12-11T00:00:00.000Z' });

  const md = renderChapterMd(recall);
  assert.ok(md.startsWith(MD_HEADING));
  assert.match(md, /\*\*再现\*\*（共 2 次）/, 'one earlier window + this one = recurring');
  assert.match(md, /\*\*孤例\*\*（共 1 次）/);
  assert.match(md, /\| `ch1` \| 2026-05-06 00:00–06:00\*/, 'a case without a request record shows its data window marked *');
  assert.match(md, /05-06\*：评分 40；30\.00%\/天↑/, 'history shows the drift as a percentage per day with its direction');
  assert.match(md, /30\.00%\/天/, 'history shows the drift as a percentage per day');
  assert.match(md, /case-recall\/1\.0/);
  const html = renderChapterHtml(recall);
  assert.match(html, /<section class="rpt-sec hcase" id="case-recall"/);
  assert.match(html, /<span class="rpt-sec-no">↺<\/span>/);
  assert.doesNotMatch(html, /class="rpt-scope/, 'the fragment never re-opens the design-system scope');
  assert.match(html, /相近的历史案例/);
  assert.match(html, /本次问题的历史再现时间线/);

  // report.md: 11 required sections + the chapter verbatim → PASS; a reworded number → FAIL
  const headings = ['## 1. 执行摘要', '## 2. 核心证据（对齐图）', '## 3. 诊断结论', '## 4. 证据全景', '## 5. 竞争假设与排除逻辑', '## 6. 详细推导（推理过程）',
    '## 7. 推理链', '## 8. 数据与统计', '## 9. 行动方案与局限', '## 10. 改善建议与验证计划'];
  mkdirSync(join(current, 'case_recall'), { recursive: true });
  writeFileSync(join(current, 'case_recall', 'chapter.md'), md);
  writeJson(join(current, 'case_recall', 'step_status.json'), { schema: 'case-recall-step/1.0', step: 'case_recall', status: 'completed' });
  const check = () => spawnSync(process.execPath, [SECTION_CHECK, current], { encoding: 'utf-8' });
  writeFileSync(join(current, 'report.md'), `# 报告\n\n${headings.join('\n\n正文\n\n')}\n\n正文\n\n${md}\n\n### 与历史的对照解读\n\n本次与历史一致。\n`);
  const pass = check();
  assert.equal(pass.status, 0, pass.stdout + pass.stderr);
  assert.equal(JSON.parse(pass.stdout).total_sections, 11);
  assert.deepEqual(JSON.parse(pass.stdout).fidelity_issues, []);

  writeFileSync(join(current, 'report.md'), `# 报告\n\n${headings.join('\n\n正文\n\n')}\n\n正文\n\n${md.replace('30.00%/天', '3.00%/天')}\n`);
  const fail = check();
  assert.equal(fail.status, 1);
  const issues = JSON.parse(fail.stdout).fidelity_issues;
  assert.equal(issues.length, 1);
  assert.match(issues[0], /^case_recall_chapter_verbatim: report\.md .*case_recall\/chapter\.md verbatim$/);

  // without a recall step the checker only asks for the section (no fidelity comparison)
  rmSync(join(current, 'case_recall'), { recursive: true, force: true });
  writeFileSync(join(current, 'report.md'), `# 报告\n\n${headings.join('\n\n正文\n\n')}\n\n正文\n`);
  const legacy = spawnSync(process.execPath, [SECTION_CHECK, current], { encoding: 'utf-8' });
  assert.equal(legacy.status, 1);
  assert.deepEqual(JSON.parse(legacy.stdout).missing_sections, ['历史案例对照/Case Recall']);
  assert.deepEqual(JSON.parse(legacy.stdout).fidelity_issues, []);
});

test('line-memory service lists the case library (newest first, paginated) and 404s on unknown lines', async () => {
  const store = mkdtempSync(join(tmpdir(), 'idd-case-list-'));
  const prev = process.env.LINE_MEMORY_DIR;
  process.env.LINE_MEMORY_DIR = store;
  try {
    registerLine(store, { lineKey: 'line-list-test', name: 'Case list test line' });
    recordCase({ storeDir: store, runDir: makeStability({ runId: 'l1', dirName: 'list-l1', start: '2026-05-06 00:00:00', end: '2026-05-06 06:00:00', drift: [{ name: 'P@PV', perDay: 0.2 }] }), runId: 'l1', lineId: 'line-list-test', observedAt: '2026-12-10T00:00:00.000Z' });
    recordCase({ storeDir: store, runDir: makeStability({ runId: 'l2', dirName: 'list-l2', start: '2026-05-07 00:00:00', end: '2026-05-07 06:00:00', drift: [{ name: 'P@PV', perDay: 0.4 }] }), runId: 'l2', lineId: 'line-list-test', observedAt: '2026-12-11T00:00:00.000Z' });
    const { listLineCases } = await import('../src/services/line-memory.service.mjs');
    const all = listLineCases('line-list-test', { limit: 10, offset: 0 });
    assert.equal(all.total, 2);
    assert.deepEqual(all.cases.map((c) => c.case_id), ['l2', 'l1'], 'newest first');
    const page = listLineCases('line-list-test', { limit: 1, offset: 1 });
    assert.deepEqual(page.cases.map((c) => c.case_id), ['l1']);
    assert.equal(page.cases[0].n_problems, 1);
    assert.throws(() => listLineCases('missing-line-xyz'), (err) => err.status === 404 && err.code === 'LINE_NOT_FOUND');
  } finally {
    if (prev === undefined) delete process.env.LINE_MEMORY_DIR; else process.env.LINE_MEMORY_DIR = prev;
    rmSync(store, { recursive: true, force: true });
  }
});

test('timeline tags: a day holding several windows shows the clock range; a single window stays date-only', () => {
  const tags = timelineTags([
    { start: '2026-05-08 00:00:00', end: '2026-05-08 06:00:00', requested: { start: '2026-05-08 00:00:00', end: '2026-05-08 06:00:00' } },
    // the next slot of the same day: UTC data axis, Beijing wall clock on record
    { start: '2026-05-07T22:00:00+00:00', end: '2026-05-08T04:00:00+00:00', requested: { start: '2026-05-08 06:00:00', end: '2026-05-08 12:00:00' } },
    { start: '2026-05-09 00:00:00', end: '2026-05-09 06:00:00', requested: { start: '2026-05-09 00:00:00', end: '2026-05-09 06:00:00' } },
  ]);
  assert.deepEqual(tags, ['05-08 00:00–06:00', '05-08 06:00–12:00', '05-09']);
  assert.deepEqual(timelineTags([{ start: '2026-12-01', end: null }]), ['12-01'], 'a windowless analysis keeps its date');
  assert.deepEqual(timelineTags([{ start: '2026-05-06T16:00:00+00:00', end: '2026-05-06T22:00:00+00:00' }]), ['05-06*'], 'no request record → data axis, flagged');
});
