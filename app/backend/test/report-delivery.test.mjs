import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, realpath } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';

const tmp = await realpath(await mkdtemp(join(tmpdir(), 'idd-report-test-')));
process.env.DATABASE_PATH = join(tmp, 'isolated.db');
let readRunCharts;
before(async () => {
  ({ readRunCharts } = await import('../src/services/analysis.service.mjs'));
});
after(async () => {
  const { db } = await import('../src/db/database.mjs');
  db.close();
  await rm(tmp, { recursive: true, force: true, maxRetries: 3 });
});

async function put(run, file, data) {
  const path = join(run, file + '.json');
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, '\uFEFF' + (typeof data === 'string' ? data : JSON.stringify(data)));
}

test('steady-state matrix preserves true zero, masks untested pairs, separates confidence from review', async () => {
  const run = join(tmp, 'steady');
  await put(run, '02_processed/validate_report', {
    statistics_input: { population: 'steady', sample_size: 684 },
    correlation: { data_summary: { total_rows: 721 }, correlation_matrices: { pearson: {
      a: { a: 1, b: 0, c: null }, b: { a: 0, b: 1, c: -0.8 }, c: { a: null, b: -0.8, c: 1 }
    } } }
  });
  await put(run, '04_diagnostics/confidence', { overall_confidence: { score: 40 },
    confidence_breakdown: { H1: { confidence_score: 50 }, H2: { confidence_score: 0 }, invalid: { confidence_score: 101 } } });
  await put(run, '05_review/judge_feedback', { overall_score: 97, verdict: 'pass' });
  const { heatmap, confidence, runSummary } = await readRunCharts(run);
  assert.equal(heatmap.sampleSize, 684);
  assert.equal(heatmap.population, 'steady');
  assert.deepEqual(heatmap.variables, ['a', 'b', 'c']);
  assert.equal(heatmap.data.length, 7);
  assert.deepEqual(heatmap.data[1], { x: 0, y: 1, value: 0 });
  assert.deepEqual(confidence, { overall: 40, type: 'gauge', dimensions: [{name:'H1', value:50}, {name:'H2', value:0}] });
  assert.deepEqual(runSummary, { score: 97, verdict: 'pass' });
});

test('missing and interrupted files do not invent charts, older reports remain readable', async () => {
  const run = join(tmp, 'old');
  assert.equal(await readRunCharts(run), null);
  await put(run, '02_processed/validate_report', '{"statistics_input":');
  await put(run, '04_diagnostics/confidence', '{');
  await put(run, 'run_summary', { score: -1, confidence_score: '70' });
  assert.equal(await readRunCharts(run), null);
  await put(run, '02_processed/feature_summary', { correlations: { temp: { temp: 1 } } });
  await put(run, '04_diagnostics/diagnosis', { confidence: { overall: 0, H1: 10 } });
  const charts = await readRunCharts(run);
  assert.equal(charts.confidence.overall, 0);
  assert.equal(charts.heatmap.data[0].value, 1);
  assert.equal(charts.runSummary, undefined);
});

test('a pre-fix watch report discloses the conflict using only local baseline evidence', async () => {
  const run = join(tmp, 'screen');
  const sha256 = 'c'.repeat(64);
  const alert = { mode:'watch', source:{ sha256 }, alerts:[], baseline:{ mode:'prior', path:join(run, 'sentinel', 'watch_baseline.json') } };
  await put(run, 'sentinel/alert', alert);
  await put(run, 'sentinel/watch_baseline', { generated_from:{ history_csv_sha256:sha256 } });
  assert.equal((await readRunCharts(run)).watchBaselineConflict, true);
  alert.baseline.mode = 'self';
  await put(run, 'sentinel/alert', alert);
  assert.equal(await readRunCharts(run), null);
});
