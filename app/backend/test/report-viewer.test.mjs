import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { heatmapPoints, reportImageUrl, reportPriority, runAssetUrl } from '../../frontend/src/utils/reportAssets.js';

const read = path => readFileSync(new URL('../../frontend/src/' + path, import.meta.url), 'utf8');

test('report figures resolve relative to the document, with a single encoding pass', () => {
  const prefix = '/api/files/workspace/asset/run_5/';
  assert.equal(reportImageUrl('run_5', '.\\03_figures\\a 1.png'), prefix + '03_figures/a%201.png');
  assert.equal(reportImageUrl('run_5', '../03_figures/a%201.png?rev=2', 'watch/index.html'), prefix + '03_figures/a%201.png');
  assert.equal(reportImageUrl('run_5', prefix + 'a%201.png#foo', 'watch/index.html'), prefix + 'a%201.png');
  assert.equal(reportImageUrl('run_5', 'a.png', 'watch/index.html'), prefix + 'watch/a.png');
  assert.equal(reportImageUrl('run_5', './03_figures/x.png', '05_review/report_repair_1/diagnostic-report.html'), prefix + '03_figures/x.png');
  assert.equal(reportImageUrl('run_5', '03_figures/x.png', 'watch/index.html'), prefix + 'watch/03_figures/x.png');
  assert.equal(runAssetUrl('乐凯 1', '报告/诊断.html'), '/api/files/workspace/asset/' + encodeURIComponent('乐凯 1') + '/' + encodeURIComponent('报告') + '/' + encodeURIComponent('诊断.html'));
  const inline = 'data:image/png;base64,iVBORw0KGgo=';
  assert.equal(reportImageUrl('run_5', inline), inline);
});

test('report figures cannot escape the workspace or point to a different run', () => {
  for (const path of [
    '../run_6/fig.png', '..\\run_6\\fig.png', '%2e%2e/fig.png', 'dir/..%2ffig.png',
    'http://example.com/image.png', '//example.com/image.png', '/api/files/workspace/asset/run_6/a.png',
    '/private/secrets.png', 'C:\\temp\\fig.png', 'a.json', 'bad%zz.png', 'javascript:foo.png',
  ]) assert.equal(reportImageUrl('run_5', path), '', path);
  for (const run of ['.', '..', '', 'dir/name', '..\\run_6']) assert.equal(runAssetUrl(run, 'a.png'), '');
  assert.equal(runAssetUrl('run_5', '../another/figure.svg'), '');
});

test('primary HTML tabs precede snapshots and chapter fragments', () => {
  const paths = ['05_review/html_round_1/diagnostic-report.html', 'case_recall/chapter.html', 'advisory/improvement_advisory.html', 'diagnostic-report.html'];
  paths.sort((a, b) => reportPriority(a) - reportPriority(b));
  assert.deepEqual(paths.slice(0, 2), ['diagnostic-report.html', 'advisory/improvement_advisory.html']);
  assert.equal(reportPriority('watch/quick_screen_report.html'), 0);
});

test('matrix handles numeric indexes and label strings, preserving zero and omitting missing values', () => {
  const data = [
    { x: 0, y: 1, value: -0.51 }, { x: 'B', y: 'A', value: 0 },
    { x: 0, y: 0, value: null }, { x: 0, y: 0, value: NaN }, { x: 'missing', y: 'A', value: 0.1 },
    { x: 2, y: 0, value: 0.3 },
  ];
  assert.deepEqual(heatmapPoints(data, ['A', 'B'], ['A', 'B']), [[0, 1, -0.51], [1, 0, 0]]);
});

test('workspace and harness use the same isolated viewer, without app origin or network access', () => {
  for (const path of ['components/reports/ReportViewer.vue', 'components/harness/HarnessRunDetail.vue']) {
    const src = read(path);
    assert.match(src, /<ReportFrame\b/);
    assert.match(src, /<ReportMarkdown\b/);
    assert.doesNotMatch(src, /allow-same-origin/);
  }
  const frame = read('components/reports/ReportFrame.vue');
  assert.match(frame, /sandbox="allow-scripts allow-modals"/);
  assert.match(frame, /:srcdoc="page"/);
  const doc = read('utils/reportDocument.js');
  assert.match(doc, /default-src 'none'/);
  assert.match(doc, /img-src data:/);
  assert.match(doc, /form-action 'none'/);
  assert.doesNotMatch(doc, /localStorage|sessionStorage|document\.cookie/);
});
