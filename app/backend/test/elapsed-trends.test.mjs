import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dirname, '../../..');
const scripts = join(root, '.claude/skills/industrial-data-processor/scripts');
const python = join(root, '.claude/shared/scripts/.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const options = { skip: !existsSync(python) && 'shared venv required' };
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const near = (value, expected) => assert.ok(Math.abs(value - expected) < 1e-10, [value, expected].join(' != '));
const clock = h => new Date(Date.UTC(2026, 0, 1) + h * 3600000).toISOString();

function fixture(t) {
  const run = mkdtempSync(join(tmpdir(), 'idd-trends-'));
  t.after(() => rmSync(run, { recursive: true, force: true }));
  const out = join(run, '02_processed');
  mkdirSync(out);
  mkdirSync(join(run, '01_ontology'));
  const ontology = {
    signals: { process_parameters: [
      { column: 'up', name: '过滤前压力', unit: 'MPa（推断）' },
      { column: 'down', name: '过滤后压力', unit: 'MPa（推断）' },
      { column: 'other', name: '辅压力', unit: 'MPa（推断）' },
    ] },
    relationships: [{ from: 'up', to: 'down', type: 'physical', direction: 'forward', mechanism: '压差 ΔP' }],
  };
  const save = () => writeFileSync(join(run, '01_ontology/ontology.json'), JSON.stringify(ontology));
  save();
  const invoke = (file, ...args) => {
    const result = spawnSync(python, [join(scripts, file), ...args], { encoding: 'utf8',
      env: { ...process.env, PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1', IDD_PROC_CACHE: '0' } });
    assert.equal(result.status, 0, result.stderr + result.stdout);
    return result.stdout;
  };
  const read = (...args) => JSON.parse(invoke('elapsed_trends.py', '--run-dir', run, ...args));
  const rows = [0, .25, 1, 3, 4].map((h, i) => ({
    clock: clock(h), up: String(100 + 4 * h), down: String(95 + 2 * h), other: String([0, 4, 9, 7, 11][i]),
  }));
  function prepare(time = 'clock') {
    const inputs = { data_source: 'cleaned', time_column: time, source_columns: Object.keys(rows[0]) };
    const write = (name, data) => {
      const text = typeof data === 'string' ? data : JSON.stringify(data);
      writeFileSync(join(out, name), text);
      inputs[name] = sha(text);
    };
    const indices = [0, 1, 3, 4];
    const csv = selected => [inputs.source_columns, ...selected.map(r => Object.values(r))].join('\n');
    write('cleaned_data.json', rows);
    write('cleaned_data.csv', csv(rows));
    write('cleaned_data_steady_only.csv', csv(indices.map(i => rows[i])));
    write('cleaning_integrity.json', { data_source: 'cleaned', integrity_checks: { row_count_check: { cleaned_rows: 5 } } });
    write('production_regime_filter.json', { steady_row_indices: indices, total_rows: 5, sufficient_steady_data: true,
      per_row_labels: rows.map((_, i) => indices.includes(i) ? 'steady' : 'changing') });
    write('stats_inputs.json', inputs);
    write('validate_report.json', { statistics_input: { population: 'steady', sample_size: 4,
      input_sha256: sha(JSON.stringify(indices.map(i => rows[i]))) } });
  }
  return { run, out, ontology, save, invoke, read, rows, prepare };
}

test('elapsed OLS keeps actual irregular hours and gaps and separates fitted change from endpoint change', options, t => {
  const { out, read, prepare, rows } = fixture(t);
  prepare();
  const { full, steady } = read();
  assert.equal(full.sample_size, 5);
  assert.equal(steady.sample_size, 4);
  assert.equal(steady.index_gaps, 1);
  for (const s of [full, steady]) {
    assert.equal(s.span_hours, 4);
    near(s.columns.up.slope_per_hour, 4);
    assert.equal(s.differences.length, 1);
    const [pair] = s.differences;
    assert.equal(pair.origin, 'ontology');
    assert.equal(pair.unit, 'MPa（推断）');
    near(pair.slope_per_hour, 2);
    near(pair.fitted_change, 8);
    near(pair.endpoint_change, 8);
  }
  near(full.columns.other.mean, 6.2);
  near(full.columns.other.endpoint_change, 11);
  assert.notEqual(full.columns.other.fitted_change, full.columns.other.endpoint_change);
  assert.equal(existsSync(join(out, 'elapsed_trends.json')), false, 'read-only mode');
  rows[0].down = null;
  prepare();
  const pair = read().full.differences[0];
  assert.equal(pair.n, 4);
  near(pair.span_hours, 3.75);
  near(pair.fitted_change, 7.5);
});

test('no inferred clock, reordered samples, mixed offsets or unsupported differences', options, t => {
  const { prepare, read, rows, ontology, save } = fixture(t);
  prepare(null);
  assert.equal(read().full.available, false);
  for (const timestamp of ['120', null, 'garbage', clock(.25), clock(.1), '2026-01-01T01:00:00']) {
    rows[2].clock = timestamp;
    prepare();
    const { full, steady } = read();
    assert.equal(full.available, false);
    assert.equal(steady.available, false, 'steady filtering must not hide corrupt timestamps');
  }
  rows[2].clock = clock(1);
  prepare();
  ontology.relationships[0].mechanism = 'ΔP = down − up';
  save();
  assert.equal(read().full.differences[0].reason, 'unclear_direction');
  ontology.relationships[0].mechanism = 'ΔP = up − down';
  ontology.signals.process_parameters[1].unit = 'mPa';
  save();
  const pairs = read('--difference', 'up', 'other', '--difference', 'down', 'other').full.differences;
  assert.equal(pairs[0].reason, 'incompatible_units');
  assert.equal(pairs[1].origin, 'explicit');
  assert.equal(pairs[1].available, true);
  assert.equal(pairs[2].reason, 'incompatible_units');
  ontology.relationships[0].type = 'correlative';
  save();
  assert.deepEqual(read().full.differences, []);
});

test('population path writes a separate reproducible sidecar and preprocessing invalidates it', options, t => {
  const { run, out, read, invoke } = fixture(t);
  const source = join(run, 'readings.csv');
  writeFileSync(source, 'clock,up,down,other\n' + Array.from({ length: 160 }, (_, i) =>
    [clock(i / 120), 100 + i % 5, 90 + i % 3, 100 + i % 4].join(',')).join('\n'));
  const prepare = () => invoke('dp_toolkit.py', 'preprocess', source, out, '--time-col', 'clock', '--prepare-stats');
  prepare();
  const flags = ['--difference', 'up', 'other'];
  invoke('population_stats.py', '--run-dir', run, '--population', 'all', '--mode', 'full', '--data-view-mode', 'process_only', ...flags);
  const path = join(out, 'elapsed_trends.json');
  const saved = JSON.parse(readFileSync(path));
  assert.deepEqual(saved, read(...flags));
  assert.equal(saved.full.differences[1].origin, 'explicit');
  assert.equal(saved.steady.available, false);
  near(saved.full.span_hours, 159 / 120);
  prepare();
  assert.equal(existsSync(path), false);
});
