// Response handling: decoding, layout rules, JSON shapes, file sniffing (pure).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  decodeBytes, looksBinary, sniffBinaryType, looksLikeHtml, splitLines, sniffDelimiter, parseDelimited, toCsv,
  csvTextToTable, normalizeTimeColumn, parseWithTimeFormat, getPath, isFailureValue, recordsToTable, columnsToTable,
  locateRecords, attachmentFilename, contentTypeMatches,
} from '../src/services/line-api/response.mjs';
import { validateContract } from '../src/services/line-api/contract.mjs';

const contractOf = (response = {}, dataset = {}) => validateContract({
  request: { method: 'GET', url: 'https://plant.example/x' }, response, dataset,
});

test('decoding: UTF-8 (BOM stripped), GBK fallback under auto, strict mode refuses', () => {
  const utf8 = decodeBytes(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('时间,值\n')])); 
  assert.equal(utf8.text, '时间,值\n');
  assert.equal(utf8.encoding, 'utf-8');
  const gbk = Buffer.from([0xca, 0xb1, 0xbc, 0xe4, 0x2c, 0xd6, 0xb5, 0x0a]); // 时间,值\n in GBK
  const auto = decodeBytes(gbk);
  assert.equal(auto.text, '时间,值\n');
  assert.equal(auto.encoding, 'gb18030');
  assert.throws(() => decodeBytes(gbk, 'utf-8'), (err) => err.code === 'LINEAPI_CONTENT_INVALID' && err.status === 422);
  assert.equal(decodeBytes(gbk, 'gbk').encoding, 'gb18030');
  const utf16 = decodeBytes(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('ab', 'utf16le')]));
  assert.equal(utf16.text, 'ab');
});

test('binary sniffing and HTML detection', () => {
  assert.equal(looksBinary(Buffer.from('a,b\n1,2\n')), false);
  assert.equal(looksBinary(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00])), true);
  const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
  assert.deepEqual(sniffBinaryType(zip, {}), { type: 'zip', ext: 'zip' });
  assert.deepEqual(sniffBinaryType(zip, { filename: 'run.xlsx' }), { type: 'xlsx', ext: 'xlsx' });
  assert.deepEqual(sniffBinaryType(Buffer.from('%PDF-1.7 rest')), { type: 'pdf', ext: 'pdf' });
  assert.equal(sniffBinaryType(Buffer.from('time,a\n')), null);
  assert.equal(looksLikeHtml('\n  <!DOCTYPE html><html>'), true);
  assert.equal(looksLikeHtml('<?xml version="1.0"?><Error>'), true);
  assert.equal(looksLikeHtml('time,a\n'), false);
});

test('delimiters and the delimited parser', () => {
  assert.equal(sniffDelimiter(['a;b;c', '1;2;3', 'x;y;z']), ';');
  assert.equal(sniffDelimiter(['a\tb', '1\t2']), '\t');
  assert.equal(sniffDelimiter(['a,b,c', '1,2,3']), ',');
  assert.deepEqual(parseDelimited('a;b\n"x;y";2\n', ';'), [['a', 'b'], ['x;y', '2']]);
  assert.throws(() => parseDelimited('a,b\n"unclosed,2\n'), (err) => err.code === 'LINEAPI_CONTENT_INVALID');
  assert.deepEqual(splitLines('a\nb\r\n\r\n'), ['a', 'b']);
  assert.equal(toCsv(['a', 'b'], [['x,y', 'p"q'], [1, null]]), 'a,b\n"x,y","p""q"\n1,\n');
});

test('csvTextToTable applies header_row, footer, delimiter, column_map and ISO time normalization', () => {
  const text = '乐凯 FW3 导出\n时间;温度;压力\n2026/12/19 08:00:00;180,1;4,2\n2026/12/19 08:01:00;180,3;4,1\n合计;360;8\n';
  const contract = contractOf({
    kind: 'csv_file', delimiter: 'auto', header_row: 2, skip_footer_rows: 1,
    column_map: { '温度': 'temp_C' }, time_column: '时间',
  }, { profile: 'window', timezone: 'Asia/Shanghai', min_rows: 1 });
  const table = csvTextToTable(text, contract);
  assert.deepEqual(table.header, ['时间', 'temp_C', '压力']);
  assert.equal(table.rows.length, 2);
  assert.equal(table.rows[0][0], '2026-12-19T00:00:00.000Z');
  assert.equal(table.rows[1][2], '4,1');
  assert.equal(table.delimiter, ';');
  assert.equal(table.skippedLeadingLines, 1);
  assert.equal(table.skippedTrailingLines, 1);
  const tab = csvTextToTable('a\tb\n1\t2\n', contractOf({ delimiter: '\\t' }));
  assert.deepEqual(tab.header, ['a', 'b']);
  assert.throws(() => csvTextToTable('a,a\n1,2\n', contractOf({})), (err) => err.code === 'LINEAPI_CONTENT_INVALID');
  assert.throws(() => csvTextToTable('', contractOf({})), (err) => err.code === 'LINEAPI_CONTENT_INVALID');
});

test('time format tokens parse layouts the generic parser does not know', () => {
  const ms = parseWithTimeFormat('19/12/2026 08:00', 'DD/MM/YYYY HH:mm', 'Asia/Shanghai');
  assert.equal(new Date(ms).toISOString(), '2026-12-19T00:00:00.000Z');
  assert.equal(parseWithTimeFormat('2026-12-19', 'DD/MM/YYYY', 'UTC'), null);
  const table = normalizeTimeColumn(['ts', 'v'], [['19/12/2026 08:00', '1']], 'ts', 'DD/MM/YYYY HH:mm', 'Asia/Shanghai');
  assert.equal(table.rows[0][0], '2026-12-19T00:00:00.000Z');
  // Unknown wall-clock values are left for validation to report; ragged rows are untouched.
  const ragged = normalizeTimeColumn(['ts', 'v'], [['x', '1', 'extra']], 'ts', null, 'UTC');
  assert.deepEqual(ragged.rows, [['x', '1', 'extra']]);
});

test('JSON shapes → tables', () => {
  assert.deepEqual(recordsToTable([{ a: 1, b: 'x' }, { b: 'y', a: 2 }]), { header: ['a', 'b'], rows: [[1, 'x'], [2, 'y']] });
  assert.deepEqual(recordsToTable([10, 20]), { header: ['value'], rows: [[10], [20]] });
  assert.deepEqual(columnsToTable({ t: [1, 2], v: [3, 4] }), { header: ['t', 'v'], rows: [[1, 3], [2, 4]] });
  assert.throws(() => columnsToTable({ t: [1, 2], v: [3] }), (err) => err.code === 'LINEAPI_CONTENT_INVALID');
  const envelope = { code: 0, msg: 'ok', data: [{ t: 1 }, { t: 2 }] };
  assert.deepEqual(locateRecords(envelope), envelope.data);
  assert.deepEqual(locateRecords({ rows: [{ t: 1 }] }, 'rows'), [{ t: 1 }]);
  assert.deepEqual(locateRecords([{ t: 1 }]), [{ t: 1 }]);
  assert.equal(locateRecords({ a: [{ t: 1 }], b: [{ t: 2 }] }), null);
  assert.equal(locateRecords({ data: { t: [1] } }), null);
  assert.equal(getPath({ a: { b: [10, 20] } }, 'a.b.1'), 20);
  assert.equal(getPath({ a: 1 }, 'a.b.c'), undefined);
  assert.equal(isFailureValue(false), true);
  assert.equal(isFailureValue('FAIL'), true);
  assert.equal(isFailureValue(0), false);
  assert.equal(isFailureValue('ok'), false);
});

test('attachment filenames and content-type matching', () => {
  assert.equal(attachmentFilename('attachment; filename="run.csv"'), 'run.csv');
  assert.equal(attachmentFilename("attachment; filename*=UTF-8''%E8%86%9C%E9%9D%A2.csv"), '膜面.csv');
  assert.equal(attachmentFilename('attachment'), null);
  assert.equal(contentTypeMatches('text/csv; charset=utf-8', ['text/csv']), true);
  assert.equal(contentTypeMatches('application/vnd.ms-excel', ['application/*']), true);
  assert.equal(contentTypeMatches('text/html', ['text/csv', 'application/*']), false);
});
