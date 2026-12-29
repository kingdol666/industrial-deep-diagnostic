import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const scripts = join(root, '.claude/skills/industrial-data-processor/scripts');
const python = join(root, '.claude/shared/scripts/.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

test('verified steady and full populations, provenance, repeated cache use and invalid masks', {
  skip: !existsSync(python) && 'shared venv required',
}, t => {
  const dir = mkdtempSync(join(tmpdir(), 'idd-population-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = join(dir, 'run1');
  const out = join(run, '02_processed');
  const env = { ...process.env, PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1',
    PROC_CACHE_DIR: dir, IDD_PROC_CACHE: '1', IDD_LINE_ID: 'synthetic-line' };
  const invoke = (...argv) => spawnSync(python, argv, { env, encoding: 'utf8' });
  function expectSuccess(...args) {
    const result = invoke(...args);
    assert.equal(result.status, 0, result.stderr + result.stdout);
  }
  const read = file => JSON.parse(readFileSync(join(out, file)));
  const write = (file, value) => writeFileSync(join(out, file), JSON.stringify(value));
  mkdirSync(join(run, '01_ontology'), { recursive: true });
  writeFileSync(join(run, '01_ontology/ontology.json'), '{}');
  const source = join(dir, 'source.csv');
  const samples = Array.from({ length: 160 }, (_, i) =>
    [i, (i < 80 ? 100 : 130) + i % 3, (i < 80 ? 150 : 200) + i % 4].join(','));
  writeFileSync(source, '\uFEFFclock,a,b\n' + samples.reverse().join('\n'));
  const prepare = [join(scripts, 'dp_toolkit.py'), 'preprocess', source, out, '--prepare-stats', '--time-col'];
  assert.notEqual(invoke(...prepare, 'bad_clock').status, 0);
  expectSuccess(...prepare, 'clock');
  const rows = read('cleaned_data.json');
  const regime = read('production_regime_filter.json');
  const selected = regime.steady_row_indices;
  assert.ok(selected.length > 0 && selected.length < 160);
  assert.equal(rows[2].clock, '2');
  assert.equal(read('data.json')[0].clock, '159');
  const stats = [join(scripts, 'population_stats.py'), '--run-dir', run, '--mode', 'full',
    '--data-view-mode', 'process_only', '--population'];
  expectSuccess(...stats, 'steady');
  const primary = read('validate_report.json');
  const control = read('validate_report_full.json');
  assert.deepEqual(read('cleaned_data_steady_only.json'), selected.map(i => rows[i]));
  assert.deepEqual(read('cleaned_data.json'), rows);
  assert.equal(primary.metadata.sample_size, selected.length);
  assert.equal(control.metadata.sample_size, rows.length);
  assert.equal(primary.correlation.data_summary.time_column, 'clock');
  assert.ok(primary.statistics_input.index_gaps > 0 && primary.statistics_input.lag_warning);
  assert.notEqual(primary.statistics_input.input_sha256, control.statistics_input.input_sha256);
  assert.equal(primary.statistics_input.cache_hit, false);
  expectSuccess(...stats, 'steady');
  assert.equal(read('proc_cache_hit.json').parts.data_sha, primary.statistics_input.input_sha256);
  assert.equal(read('proc_cache_hit_full.json').parts.data_sha, control.statistics_input.input_sha256);
  assert.equal(read('validate_report.json').statistics_input.cache_source_run_id, 'run1');
  const artifacts = ['validate_report.json', 'validate_report_full.json', 'proc_cache_hit.json', 'proc_cache_hit_full.json'];
  const preserved = artifacts.map(file => readFileSync(join(out, file)));
  const csv = join(out, 'cleaned_data_steady_only.csv');
  const validCSV = readFileSync(csv);
  writeFileSync(csv, 'clock,a,b\n0,1,2\n');
  assert.match(invoke(...stats, 'steady').stderr, /Steady CSV/);
  writeFileSync(csv, validCSV);
  assert.match(invoke(...stats, 'steady', '--time-col', 'invalid').stderr, /differs/);
  assert.match(invoke(...stats, 'raw').stderr, /contradicts/);
  const manifest = read('stats_inputs.json');
  function replaceFilter(filter) {
    write('production_regime_filter.json', filter);
    write('stats_inputs.json', { ...manifest, 'production_regime_filter.json': sha(JSON.stringify(filter)) });
  }
  replaceFilter({ ...regime, steady_row_indices: [...selected, selected[0]] });
  assert.match(invoke(...stats, 'steady').stderr, /indices/);
  replaceFilter({ ...regime, sufficient_steady_data: false });
  assert.match(invoke(...stats, 'steady').stderr, /Insufficient/);
  assert.deepEqual(artifacts.map(file => readFileSync(join(out, file))), preserved,
    'a rejected calculation on the same prepared input must not replace either report or its provenance');
  env.IDD_PROC_CACHE = '0';
  expectSuccess(...stats, 'all');
  assert.equal(read('validate_report.json').metadata.sample_size, 160);
  for (const file of ['proc_cache_hit.json', 'proc_cache_hit_full.json', 'cleaned_data_steady_only.json']) {
    assert.equal(existsSync(join(out, file)), false);
  }
  write('cleaned_data.json', rows.slice(1));
  assert.match(invoke(...stats, 'all').stderr, /Input changed/);

  // First 50 rows are numeric, but the full column fails the type gate.
  writeFileSync(source, 'clock,a,b\n' + Array.from({ length: 160 }, (_, i) =>
    [i, i < 50 ? i : 'invalid', 100 + i % 5].join(',')).join('\n'));
  expectSuccess(...prepare, 'clock');
  assert.equal(read('cleaning_integrity.json').data_source, 'raw_fallback');
  assert.match(invoke(...stats, 'steady').stderr, /contradicts/);
  for (const file of artifacts) {
    assert.equal(existsSync(join(out, file)), false, 'new input retained ' + file);
  }
  expectSuccess(...stats, 'raw');
  assert.equal(read('validate_report.json').statistics_input.population, 'raw');
  assert.equal(read('validate_report.json').statistics_input.input_sha256, sha(readFileSync(join(out, 'data.json'))));
  assert.equal(read('validate_report_full.json').statistics_input.population, 'raw');
  // A failure after writing the new CSV but before the gate must leave no
  // previous report, prepared input manifest or cleaned JSON for downstream use.
  rmSync(join(out, 'data_quality_report.json'));
  mkdirSync(join(out, 'data_quality_report.json'));
  assert.notEqual(invoke(...prepare, 'clock').status, 0);
  for (const file of [...artifacts, 'stats_inputs.json', 'cleaning_integrity.json', 'cleaned_data.json']) {
    assert.equal(existsSync(join(out, file)), false, 'failed preparation retained ' + file);
  }
});
