import assert from 'node:assert/strict';
import test from 'node:test';
import { parseRange } from '../../backend/src/services/line-api/request.mjs';
import { onlineTimeRange, reportDirectoryName } from '../src/utils/diagnosisInput.js';

test('a custom line window preserves local clock time through the real API parser', () => {
  const { range } = onlineTimeRange({
    mode: 'custom', hours: 24, start: '2026-05-10T15:00', end: '2026-05-10T16:30:12',
  });
  assert.deepEqual(range, { start: '2026-05-10 15:00:00', end: '2026-05-10 16:30:12' });
  const actual = parseRange(range, { timeZone: 'Asia/Shanghai' });
  assert.equal(new Date(actual.start).toISOString(), '2026-05-10T07:00:00.000Z');
  assert.equal(new Date(actual.end).toISOString(), '2026-05-10T08:30:12.000Z');
});

test('incomplete, reversed and oversized windows cannot silently use the default', () => {
  const start = '2026-05-10T01:00';
  for (const end of ['', start, '2026-05-09T14:00', '2026-06-09T01:00:01']) {
    const result = onlineTimeRange({ mode: 'custom', start, end });
    assert.ok(result.error);
    assert.equal(result.range, undefined);
  }
  assert.ok(onlineTimeRange({ mode: 'custom', start, end: '2026-06-09T01:00' }).range);
});

test('recent hours allow a tool default, ignore stale dates and reject out-of-bounds values', () => {
  const recent = hours => onlineTimeRange({ mode: 'hours', hours, start: '2026-05-10T12:00' });
  assert.deepEqual(recent(''), {});
  for (const hours of [0, -1, 0.01, 721, 'n/a']) assert.ok(recent(hours).error);
  for (const hours of [0.1, 1.5, 720]) assert.deepEqual(recent(hours), { range: { hours } });
});

test('reports, chart requests and Markdown downloads target the same run directory', () => {
  assert.equal(reportDirectoryName('D:\\workspace\\diagnostic-runs\\qa_42\\report.md'), 'qa_42');
  assert.equal(reportDirectoryName('workspace/diagnostic-runs/qa_42/05_review/summary.md'), 'qa_42');
  assert.equal(reportDirectoryName(null, 'workspace/diagnostic-runs/qa_42'), 'qa_42');
  assert.equal(reportDirectoryName('report.md', 'qa_42'), 'qa_42');
  assert.equal(reportDirectoryName('qa_42/report.md'), 'qa_42');
  assert.equal(reportDirectoryName(null), '');
});
