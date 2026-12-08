// Dataset contract: CSV/timestamp/cadence validation, resampling, sidecars and
// the SSRF guard. No network or DB.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertPublicHttpUrl, estimateCadence, inferUnits, normalizeWindow,
  parseCsv, validateWindow,
} from '../src/services/dataset-spec.service.mjs';

function csv(rows, header = 'timestamp,temp_C,pressure_bar') {
  return `${header}\n${rows.join('\n')}\n`;
}

function minuteRows(n, startMinute = 0) {
  const out = [];
  const start = Date.UTC(2026, 11, 1, 0, startMinute, 0);
  for (let i = 0; i < n; i += 1) {
    out.push(`${new Date(start + i * 60_000).toISOString()},${(180 + i * 0.1).toFixed(2)},${(4.2 + i * 0.001).toFixed(4)}`);
  }
  return out;
}

test('CSV parsing, timestamps and cadence', () => {
  const parsed = parseCsv(csv(minuteRows(3)));
  assert.deepEqual(parsed.header, ['timestamp', 'temp_C', 'pressure_bar']);
  const v = validateWindow(csv(minuteRows(3)), { minRows: 3 });
  assert.equal(v.rows, 3);
  assert.equal(v.timestampColumn, 'timestamp');
  assert.equal(v.sample_interval_s, 60);
  assert.equal(v.cadence_ok, true);
  assert.deepEqual(v.units, { temp_C: 'C', pressure_bar: 'bar' });
  assert.equal(inferUnits(['a_bar', 'b_um', 'plain']).a_bar, 'bar');
  assert.equal(estimateCadence([0, 60_000, 120_000]).median_ms, 60_000);
});

test('invalid timestamps, duplicates, missing signals and row floors are rejected', () => {
  assert.throws(() => validateWindow(csv(['2026-12-01T00:00:00Z,1,2', '2026-12-01T00:00:00Z,1,2']), { minRows: 1 }),
    (e) => e.code === 'DATA_TIMESTAMPS_UNORDERED');
  assert.throws(() => validateWindow('timestamp,temp_C\n2026-12-01 00:00:00,1\n', { minRows: 1 }),
    (e) => e.code === 'DATA_ROWS_INVALID');
  assert.throws(() => validateWindow('foo,bar\n1,2\n', { minRows: 1 }),
    (e) => e.code === 'DATA_TIMESTAMP_COLUMN_MISSING');
  assert.throws(() => validateWindow(csv(minuteRows(2)), { minRows: 5 }),
    (e) => e.code === 'DATA_TOO_FEW_ROWS');
  assert.throws(() => validateWindow(csv(['2026-12-01T00:00:00Z,,', '2026-12-01T00:01:00Z,1,2']), { minRows: 2 }),
    (e) => e.code === 'DATA_MISSING_RATIO');
});

test('downsampling uses mean and records the resample context', () => {
  const rows = [];
  const start = Date.UTC(2026, 11, 1, 0, 0, 0);
  for (let i = 0; i < 120; i += 1) rows.push(`${new Date(start + i * 1000).toISOString()},${i},${2 * i}`);
  const out = normalizeWindow(csv(rows), {
    sourceId: 'linea', lineId: '11111111-1111-4111-8111-111111111111',
    resampleToS: 60, minRows: 2,
  });
  assert.equal(out.manifest.rows, 2);
  assert.equal(out.context.resample.method, 'mean');
  assert.equal(out.context.resample.source_interval_s, 1);
  assert.equal(out.context.resample.target_interval_s, 60);
  assert.match(out.csv, /2026-12-01T00:00:00.000Z,29\.5,59/);
  assert.equal(out.context.line_id, '11111111-1111-4111-8111-111111111111');
  assert.equal(out.context.source.sha256, out.manifest.sha256);
});

test('upsampling and unknown resample methods are refused', () => {
  assert.throws(() => normalizeWindow(csv(minuteRows(3)), { resampleToS: 10, minRows: 2 }),
    (e) => e.code === 'DATA_RESAMPLE_UPSAMPLE');
  assert.throws(() => normalizeWindow(csv(minuteRows(3)), { resampleToS: 120, resampleMethod: 'nearest', minRows: 2 }),
    (e) => e.code === 'DATA_RESAMPLE_METHOD_INVALID');
});

test('SSRF guard rejects loopback/private/reserved and accepts a public host', async () => {
  for (const url of ['http://localhost/x', 'http://127.0.0.1/x', 'http://10.1.2.3/x',
    'http://192.168.1.1/x', 'http://169.254.1.1/x', 'http://[::1]/x', 'file:///etc/passwd']) {
    await assert.rejects(() => assertPublicHttpUrl(url), (e) => e.code?.startsWith('DATA_SOURCE_'), url);
  }
  const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
  await assert.doesNotReject(() => assertPublicHttpUrl('https://example.com/export', { lookup: publicLookup }));
  await assert.rejects(
    () => assertPublicHttpUrl('https://example.com/export', { lookup: async () => [{ address: '10.0.0.5', family: 4 }] }),
    (e) => e.code === 'DATA_SOURCE_SSRF_BLOCKED',
  );
  await assert.rejects(
    () => assertPublicHttpUrl('https://example.com/export', { lookup: async () => { throw new Error('dns'); } }),
    (e) => e.code === 'DATA_SOURCE_DNS_FAILED',
  );
});
