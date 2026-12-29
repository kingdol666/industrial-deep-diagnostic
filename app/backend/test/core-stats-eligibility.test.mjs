import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '../../..');
const python = join(root, '.claude/shared/scripts/.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const options = { skip: !existsSync(python) && 'shared venv required' };

function analyze(rows) {
  const proc = spawnSync(python, ['-c', `
import json, sys
import core_stats as cs, anti_spurious
rows = json.load(sys.stdin)
opts = dict(target_cols=['y'], group_col='group')
report = cs.run_correlation_analysis(rows, None, **opts)
anti_spurious.run_anti_spurious_checks(rows, None, correlation_result=report, **opts)
print(json.dumps(report, allow_nan=False))
`], {
    cwd: join(root, '.claude/skills/industrial-data-processor/scripts/stats'),
    env: { ...process.env, PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1' },
    encoding: 'utf8', input: JSON.stringify(rows),
  });
  assert.equal(proc.status, 0, proc.stderr);
  return JSON.parse(proc.stdout);
}

test('zero variance cannot produce a nominal test or a safe Simpson check', options, () => {
  const result = analyze(Array.from({ length: 24 }, (_, i) => ({
    y: i, x: 3, z: 1 + Math.floor(i / 12), group: i < 12 ? 'A' : 'B',
  })));
  const detail = result.target_analysis.y;
  for (const key of ['pearson', 'spearman']) {
    assert.equal(result.correlation_matrices[key].x.y, null);
    assert.deepEqual(detail[key + '_correlations'].x, { n: 24, valid: false, reason: 'zero_variance' });
  }
  assert.deepEqual(detail.pearson_correlations.z, { n: 24, r: 0.8668, p: 0 });
  assert.equal(detail.best_lags.x, null);
  assert.equal(detail.detrended_correlations.z.detrended_r, null);
  assert.equal(result.multiple_testing.total_tests, 1);
  const pair = result.stratified_analysis.find(p => p.parameter === 'z');
  assert.equal(pair.simpson_paradox, null);
  assert.equal(pair.severity, 'UNTESTABLE');
  for (const group of Object.values(pair.strata)) {
    assert.equal(group.n, 12);
    assert.equal(group.reason, 'zero_variance');
    assert.equal(group.r, null);
    assert.equal(group.p, null);
  }
});

test('effective paired n controls group eligibility while testable correlations and reversals survive', options, () => {
  const result = analyze(Array.from({ length: 24 }, (_, i) => ({
    y: i, group: i < 12 ? 'A' : 'B', decimal: '0.1',
    partial: i < 3 ? 'NaN' : i, valid: i < 2 ? null : 1e12 + i,
    reversal: (i < 12 ? 0 : 100) - i,
  })));
  const checks = Object.fromEntries(result.stratified_analysis.map(item => [item.parameter, item]));
  assert.equal(checks.partial.strata.A.n, 9);
  assert.equal(checks.partial.strata.A.reason, 'insufficient_pairs');
  assert.equal(checks.partial.strata.B.r, 1);
  assert.equal(checks.partial.simpson_paradox, null);
  assert.equal(checks.valid.strata.A.n, 10);
  assert.equal(checks.valid.full_r, 1);
  assert.equal(checks.valid.simpson_paradox, false);
  assert.equal(checks.reversal.simpson_paradox, true);
  assert.equal(checks.reversal.severity, 'CRITICAL');
  assert.equal(result.multiple_testing.total_tests, 3);
});

test('two observations after pairwise deletion cannot be reported as a test', options, () => {
  const result = analyze(Array.from({ length: 24 }, (_, i) => ({
    y: i < 13 ? i : null, x: i >= 11 ? i : 'Infinity',
  })));
  const detail = result.target_analysis.y;
  for (const key of ['pearson_correlations', 'spearman_correlations']) {
    assert.deepEqual(detail[key].x, { n: 2, valid: false, reason: 'insufficient_pairs' });
  }
  assert.equal(result.multiple_testing.total_tests, 0);
});
