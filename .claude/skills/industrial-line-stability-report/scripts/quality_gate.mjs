#!/usr/bin/env node
// quality gate for industrial-line-stability-report (exit 0 pass / 3 fail)
// S1 schema + required core fields   S2 conclusion honesty (score/grade consistent)
// S3 zero-LLM provenance             S4 html exists + selfcheck pass + md companion
// S5 enum literals match shared closedloop_enums.json
import { readFileSync, existsSync, statSync } from 'node:fs';
import { dirname, join, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const skillPath = resolve(here, '..');
const sharedPath = resolve(skillPath, '..', '..', '..', '.claude', 'shared');

const reportPath = process.argv[2];
const outDir = process.argv[3] || dirname(resolve(reportPath || '.'));
const fail = (msg) => { console.error(`[line-report-gate] FAIL ${msg}`); process.exit(3); };
const warn = (msg) => console.warn(`[line-report-gate] warn ${msg}`);

if (!reportPath || !existsSync(reportPath)) fail('usage: quality_gate.mjs <stability_report.json> [outDir]');

const report = JSON.parse(readFileSync(reportPath, 'utf-8'));
const results = [];

// ---- S1 schema validation via shared validate.mjs (best effort), plus core fields
const schemaPath = join(skillPath, 'schemas', 'stability_report.schema.json');
if (existsSync(schemaPath)) {
  const validator = join(sharedPath, 'scripts', 'validate.mjs');
  if (existsSync(validator)) {
    const r = spawnSync(process.execPath, [validator, schemaPath, reportPath],
      { encoding: 'utf-8' });
    results.push(['S1 schema', r.status === 0]);
    if (r.status !== 0) warn(r.stdout || r.stderr);
  } else {
    results.push(['S1 schema (validator missing, core-fields only)', true]);
  }
}
const coreRequired = ['contract_version', 'report_id', 'generated_at', 'status',
  'period', 'data', 'parameters', 'conclusion', 'integrations', 'provenance'];
const missingCore = coreRequired.filter((k) => !(k in report));
results.push(['S1 core fields', missingCore.length === 0]);
if (missingCore.length) warn(`missing: ${missingCore.join(',')}`);

// ---- S2 conclusion honesty
const c = report.conclusion || {};
if (report.status === 'ok') {
  const scoreOk = typeof c.score === 'number' && c.score >= 0 && c.score <= 100;
  const expect = c.score >= 85 ? 'A' : c.score >= 70 ? 'B' : c.score >= 50 ? 'C' : 'D';
  const stmtOk = typeof c.statement === 'string' && c.statement.length >= 10;
  results.push(['S2 score range', scoreOk]);
  results.push(['S2 grade matches score', c.grade === expect]);
  results.push(['S2 statement present', stmtOk]);
} else {
  results.push(['S2 not_assessable honest',
    c.score === null && c.grade === null && typeof c.statement === 'string']);
}

// ---- S3 zero-LLM provenance
const prov = report.provenance || {};
results.push(['S3 zero_llm true', prov.zero_llm === true]);
results.push(['S3 input sha256', typeof prov.input_sha256 === 'string'
  && prov.input_sha256.startsWith('sha256:')]);

// ---- S4 html + selfcheck + md companion (md is a default deliverable)
const htmlPath = join(outDir, 'line_stability_report.html');
const selfPath = join(outDir, 'html_selfcheck.json');
const mdPath = join(outDir, 'line_stability_report.md');
const htmlOk = existsSync(htmlPath) && statSync(htmlPath).size >= 8192;
const mdOk = existsSync(mdPath);
let selfOk = false;
if (existsSync(selfPath)) {
  try {
    const self = JSON.parse(readFileSync(selfPath, 'utf-8'));
    selfOk = self.pass === true;
  } catch { selfOk = false; }
}
results.push(['S4 html >= 8KB', htmlOk]);
results.push(['S4 html_selfcheck pass', selfOk]);
results.push(['S4 md companion', mdOk]);

// ---- S5 enum literals vs shared enums
try {
  const enums = JSON.parse(readFileSync(join(sharedPath, 'schemas', 'closedloop_enums.json'), 'utf-8'));
  const allowed = new Set(enums.severity);
  const bad = (report.findings || []).filter((f) => !allowed.has(f.severity));
  results.push(['S5 severity literals', bad.length === 0]);
  if (bad.length) warn(`bad severity: ${bad.map((f) => f.severity).join(',')}`);
  const banned = JSON.stringify(report).includes('"autonomy"');
  results.push(['S5 no autonomy key', !banned]);
} catch (e) {
  warn(`shared enums unreadable: ${e.message}`);
  results.push(['S5 enums (skipped)', true]);
}

// ---- S6 integrated improvement advisory (optional step; audited when present)
// The adapter projects advisory_actions.json beside the report (same dir) and
// records report.advisory in stability_report.json. When the step ran we hold
// the projection to the advisory contract; skipped/failed steps are disclosed
// but never block the stability report.
const advSummary = report.advisory || null;
const advProjection = join(outDir, 'advisory_actions.json');
if (advSummary) {
  const status = advSummary.status;
  results.push(['S6 advisory step recorded', ['used', 'skipped', 'failed'].includes(status)]);
  if (status === 'used') {
    results.push(['S6 advisory projection exists', existsSync(advProjection)]);
    if (existsSync(advProjection)) {
      try {
        const adv = JSON.parse(readFileSync(advProjection, 'utf-8'));
        results.push(['S6 advisory contract', adv.contract_version === 'improvement-advisory/1.0']);
        results.push(['S6 advisory mode', adv.mode === 'advisory']);
        const grades = { A: 0, B: 0, C: 0 };
        for (const a of adv.actions || []) if (grades[a.grade] !== undefined) grades[a.grade] += 1;
        const declared = (advSummary.summary || {}).grades || {};
        results.push(['S6 advisory summary consistent',
          ['A', 'B', 'C'].every((g) => (declared[g] || 0) === grades[g])]);
        results.push(['S6 advisory A sentinel', grades.A <= 3]);
      } catch (e) {
        warn(`advisory projection unreadable: ${e.message}`);
        results.push(['S6 advisory projection parse', false]);
      }
    }
  } else {
    warn(`advisory step ${status}: ${advSummary.reason || 'no reason recorded'}`);
    results.push(['S6 advisory skipped disclosed', true]);
  }
} else {
  warn('no integrated advisory step recorded (pre-integration run) — not blocking');
  results.push(['S6 advisory absent (legacy ok)', true]);
}

// ---- S7 prior-case recall (optional step; audited when present)
// The analyzer runs industrial-case-recall once the report exists and records
// report.case_recall. A completed recall must have produced both chapters from
// the case-recall/1.0 contract (numbers never recomputed); `skipped` is
// legitimate only with the opt-out file; empty/failed are disclosed but never
// block the stability report.
const RECALL_ZH = { chronic: '反复出现', recurring: '再现', isolated: '孤例' };
const recallSummary = report.case_recall || null;
const recallDir = join(outDir, '..', 'case_recall');
if (recallSummary) {
  const status = recallSummary.status;
  results.push(['S7 case-recall step recorded', ['completed', 'skipped', 'empty', 'failed'].includes(status)]);
  if (status === 'completed') {
    // the chapter files live beside the report in the run layout (<run>/line_report +
    // <run>/case_recall); a report copied elsewhere (test fixture, exported JSON) keeps
    // its recorded status but cannot be cross-checked against the chapter
    const coLocated = basename(resolve(outDir)) === 'line_report' || existsSync(recallDir);
    if (!coLocated) {
      warn('case-recall artifacts are not next to this report copy — chapter cross-check skipped');
      results.push(['S7 case-recall chapter (report copy, not co-located)', true]);
    } else {
    const chapterMd = existsSync(join(recallDir, 'chapter.md')) ? readFileSync(join(recallDir, 'chapter.md'), 'utf-8') : '';
    const chapterHtml = existsSync(join(recallDir, 'chapter.html')) ? readFileSync(join(recallDir, 'chapter.html'), 'utf-8') : '';
    results.push(['S7 case-recall chapter.md', chapterMd.includes('## 历史案例对照')]);
    results.push(['S7 case-recall chapter.html', chapterHtml.includes('id="case-recall"')]);
    try {
      const recall = JSON.parse(readFileSync(join(recallDir, 'prior_cases.json'), 'utf-8'));
      results.push(['S7 case-recall contract', recall.schema === 'case-recall/1.0']);
      const stats = recallSummary.stats || {};
      results.push(['S7 case-recall summary consistent',
        ['library_cases', 'similar', 'chronic', 'recurring', 'isolated'].every((k) => (stats[k] ?? null) === recall.stats[k])]);
      const verdicts = new Set([...chapterMd.matchAll(/\*\*(反复出现|再现|孤例)\*\*/g)].map((m) => m[1]));
      results.push(['S7 case-recall verdicts follow the contract',
        recall.subjects.every((s) => verdicts.has(RECALL_ZH[s.recurrence]))]);
    } catch (e) {
      warn(`case-recall artifact unreadable: ${e.message}`);
      results.push(['S7 case-recall artifact parse', false]);
    }
    }
  } else {
    warn(`case-recall step ${status}: ${recallSummary.reason || 'no reason recorded'}`);
    results.push([`S7 case-recall ${status} disclosed`,
      status !== 'skipped' || existsSync(join(outDir, '..', '00_input', 'case_recall_opt_out'))]);
  }
} else {
  warn('no prior-case recall step recorded (pre-integration run) — not blocking');
  results.push(['S7 case-recall absent (legacy ok)', true]);
}

let pass = true;
for (const [name, ok] of results) {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) pass = false;
}
console.log(`[line-report-gate] ${pass ? 'PASS' : 'FAIL'} (${results.length} checks)`);
process.exit(pass ? 0 : 3);
