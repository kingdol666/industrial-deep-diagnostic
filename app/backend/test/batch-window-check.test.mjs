import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const scripts = fileURLToPath(new URL('../../../.claude/shared/scripts/', import.meta.url));
const python = join(scripts, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const opts = { skip: !existsSync(python) && 'shared venv required' };
const day = '2026-05-10 ';
const windowArgs = ['--start', day + '12:00:00', '--end', day + '18:00:00'];

function invoke(t, text, args = windowArgs) {
  const dir = mkdtempSync(join(tmpdir(), 'idd-batch-window-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const csv = join(dir, 'batch.csv');
  writeFileSync(csv, text);
  const result = spawnSync(python, [join(scripts, 'batch-window-check.py'), csv, ...args], {
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONUTF8: '1' },
    encoding: 'utf8', timeout: 15000,
  });
  assert.equal(readFileSync(csv, 'utf8'), text);
  return result;
}

function audit(t, text, args) {
  const result = invoke(t, text, args);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test('half-open boundaries exclude endpoint touches and adjacent rows do not overlap', opts, t => {
  const result = audit(t, [
    '\ufeffstart_time,end_time',
    '2026-05-10 15:30:00,2026-05-10 18:00:00',
    '2026-05-10 10:30:00,2026-05-10 12:00:00',
    '2026-05-10 18:00:00,2026-05-10 18:01:00',
    '2026-05-10 12:00:00,2026-05-10 15:30:00',
  ].join('\r\n'));
  assert.deepEqual(result.counts, { total: 4, full: 2, partial: 0, outside: 2, invalid: 0, cross_day: 0, overlap_rows: 0 });
  assert.deepEqual(result.rows.map(r => [r.source_row, r.status]), [[2, 'full'], [3, 'outside'], [4, 'outside'], [5, 'full']]);
  assert.equal(result.covered_seconds, 21600);
  assert.equal(result.overlap_seconds, 0);
  assert.equal(result.gap_seconds, 0);
  assert.deepEqual(result.gaps, []);
});

test('clipping, nested intervals, duplicate rows and midnight preserve union and gap durations', opts, t => {
  const result = audit(t, [
    'start_time,end_time',
    '2026-05-10 11:00:00,2026-05-10 12:15:00',
    '2026-05-10 14:00:00,2026-05-10 15:00:00',
    '2026-05-10 13:00:00,2026-05-11 00:10:00',
    '2026-05-10 13:30:00,2026-05-10 15:30:00',
    '2026-05-10 14:00:00,2026-05-10 15:00:00',
    '2026-05-10 16:30:00,2026-05-10 19:00:00',
  ].join('\n'), [...windowArgs, '--offset', '+08:00']);
  assert.deepEqual(result.counts, { total: 6, full: 3, partial: 3, outside: 0, invalid: 0, cross_day: 1, overlap_rows: 5 });
  assert.deepEqual(result.rows.map(r => r.overlaps_other), [false, true, true, true, true, true]);
  assert.equal(result.rows[2].cross_day, true);
  assert.equal(result.rows[2].in_window_seconds, 18000);
  assert.equal(result.covered_seconds, 18900);
  assert.equal(result.overlap_seconds, 12600);
  assert.deepEqual(result.gaps, [{ start: '2026-05-10T12:15:00+08:00', end: '2026-05-10T13:00:00+08:00', seconds: 2700 }]);
});

test('invalid, reversed and empty intervals never cover time, with physical source lines and custom columns', opts, t => {
  const result = audit(t, [
    'begin,finish,label',
    '2026-05-10 12:45:00,2026-05-10 12:00:00,"two\nlines"',
    '2026-05-10 12:45:00,2026-05-10 12:45:00,empty',
    'bad,,missing',
    'short,row',
    '2026-05-10 12:45:00,2026-05-10 12:45:00.250,a',
  ].join('\n'), [...windowArgs, '--start-col', 'begin', '--end-col', 'finish']);
  assert.deepEqual(result.rows.map(r => r.source_row), [2, 4, 5, 6, 7]);
  assert.equal(result.counts.invalid, 4);
  assert.equal(result.covered_seconds, 0.25);
  assert.equal(result.gap_count, 2);
  assert.equal(result.gap_seconds, 21599.75);
});

test('undeclared timezone mixing and reversed windows fail, explicit offsets normalize to one clock', opts, t => {
  const csv = 'start_time,end_time\n2026-05-10T04:00:00Z,2026-05-10 14:00:00\n';
  const bad = invoke(t, csv);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /require --offset/);
  const result = audit(t, csv, [...windowArgs, '--offset', '+08:00']);
  assert.equal(result.rows[0].start, '2026-05-10T12:00:00+08:00');
  assert.equal(result.covered_seconds, 7200);
  const aware = audit(t, 'start_time,end_time\n2026-05-10T04:00:00Z,2026-05-10T14:00:00+08:00',
    ['--start', day + '12:00:00+08:00', '--end', day + '10:00:00Z']);
  assert.equal(aware.covered_seconds, 7200);
  const west = audit(t, 'start_time,end_time\n2026-05-10T17:00:00Z,2026-05-10 12:30:00',
    [...windowArgs, '--offset', '-05:00']);
  assert.equal(west.covered_seconds, 1800);
  assert.equal(invoke(t, csv, ['--start', day + '18:00:00', '--end', day + '12:00:00']).status, 2);
  assert.equal(invoke(t, csv, [...windowArgs, '--offset', '+25:00']).status, 2);
});

test('summary includes all intervals and gaps even when output is bounded', opts, t => {
  const csv = 'start_time,end_time\n' + '2026-05-10 13:00:00,2026-05-10 14:00:00\n'.repeat(2500);
  const result = audit(t, csv);
  assert.equal(result.rows.length, 100);
  assert.equal(result.rows_truncated, true);
  assert.equal(result.counts.overlap_rows, 2500);
  assert.equal(result.covered_seconds, 3600);
  assert.equal(result.overlap_seconds, 3600);
  const summary = audit(t, csv, [...windowArgs, '--limit', '0']);
  assert.deepEqual(summary.counts, result.counts);
  assert.equal(summary.gap_count, 2);
  assert.equal(summary.gap_seconds, 18000);
  assert.equal(summary.gaps_truncated, true);
  assert.deepEqual(summary.rows, []);
  assert.deepEqual(summary.gaps, []);
  const empty = audit(t, 'start_time,end_time\n');
  assert.equal(empty.covered_seconds, 0);
  assert.equal(empty.gap_seconds, empty.window_seconds);
});
