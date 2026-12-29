import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { watchNarrativeIssues } from '../../../.claude/shared/scripts/watch_evidence.mjs';

function fixture(t, parameters = ['A', 'A', 'B', null, ' ']) {
  const root = mkdtempSync(join(tmpdir(), 'idd-watch-report-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (name, text) => writeFileSync(join(root, name), text, 'utf8');
  mkdirSync(join(root, 'sentinel'));
  mkdirSync(join(root, 'case_recall'));
  write('sentinel/alert.json', JSON.stringify({ mode: 'watch', alerts: parameters.map(parameter => ({ parameter })) }));
  const check = text => {
    write('report.md', text);
    return watchNarrativeIssues(root);
  };
  return { root, write, check };
}

test('whole-window quick-screen counts exclude blank parameters and deduplicate sensor names', t => {
  const params = Array.from({ length: 188 }, (_, i) => i === 187 ? null : 'signal' + (i % 39));
  const { check } = fixture(t, params);
  const summary = '2. **但告警量很大：188 条（high 134 / warn 54），涉及 41 路参数**。';
  assert.deepEqual(check(summary), ['watch_parameter_count_mismatch: expected=39 reported=41']);
  assert.deepEqual(check(summary.replace('41', '39')), []);
  assert.deepEqual(check('本窗共 **189 条告警**，覆盖 **39 路参数**。'),
    ['watch_alert_count_mismatch: expected=188 reported=189']);
  assert.deepEqual(check('告警合计 188 条，涉及 39 个测点。告警总数为 190。'),
    ['watch_alert_count_mismatch: expected=188 reported=190']);
  assert.deepEqual(check('本次快筛共 188 条告警，涉及 39 路参数。按非空 parameter 去重 = 40 路参数。'),
    ['watch_parameter_count_mismatch: expected=39 reported=40']);
});

test('English explicit claims and zero-alert windows', t => {
  const { check } = fixture(t);
  assert.deepEqual(check('5 alerts affecting 2 unique sensors.'), []);
  assert.deepEqual(check('6 alerts across 3 distinct parameters.'), [
    'watch_alert_count_mismatch: expected=5 reported=6',
    'watch_parameter_count_mismatch: expected=2 reported=3',
  ]);
  assert.deepEqual(check('**Total alerts**: 5. Affected parameters: 3.'),
    ['watch_parameter_count_mismatch: expected=2 reported=3']);
  const empty = fixture(t, []);
  assert.deepEqual(empty.check('本窗共 0 条告警，涉及 0 个测点。'), []);
  assert.deepEqual(empty.check('Total alerts: 1.'), ['watch_alert_count_mismatch: expected=0 reported=1']);
});

test('scope excludes input dimensions, individual rules, subgroups and earlier windows', t => {
  const { check } = fixture(t);
  assert.deepEqual(check([
    '共 241 行 × 44 路参数。数据覆盖 44 路参数。',
    '传感器 A 共 3 条告警，涉及 1 个测点。另有 2 条 high 级别告警。',
    'A 的告警数为 1，B 的告警数为 1。',
    '共 5 条告警，其中高等级告警涉及 1 个测点。',
    '历史窗口共计 8 条告警，涉及 4 个测点。',
    'Previous window: 70 alerts across 8 sensors.',
    '2 high alerts involving 1 parameter. Sensor A recorded 3 alerts.',
    '| A | 3 条告警 | 较上次减少 |',
  ].join('\n')), []);
});

test('nonempty history chapter appears exactly once, with a real HTML anchor', t => {
  const { check, write } = fixture(t);
  const chapter = '## 历史案例对照（案例回溯）\n\n共 28 条告警，涉及 7 个测点。';
  write('case_recall/chapter.md', '\uFEFF' + chapter + '\n');
  const report = '共 5 条告警。\n\n' + chapter.replaceAll('\n', '\r\n') + '\r\n\n复核意见';
  write('sentinel/quick_screen_report.html', '<a href="#case-recall">历史</a><!-- <div id="case-recall"> -->');
  assert.deepEqual(check(report), ['watch_case_html_anchor_missing']);
  write('sentinel/quick_screen_report.html', '<section class="hcase" id="case-recall"></section>');
  assert.deepEqual(check(chapter), ['watch_narrative_empty']);
  assert.deepEqual(check(report), []);
  assert.ok(check(report.replace('28', '27')).includes('watch_case_chapter_mismatch: expected=1 found=0'));
  assert.deepEqual(check(report + '\n' + chapter), ['watch_case_chapter_mismatch: expected=1 found=2']);
  write('case_recall/chapter.md', '\n');
  assert.deepEqual(check('no history'), []);
});

test('missing narrative and malformed sentinel artifacts are not accepted', t => {
  const { root, write } = fixture(t);
  assert.deepEqual(watchNarrativeIssues(root), ['watch_report_missing']);
  write('sentinel/alert.json', '{"alerts":');
  assert.deepEqual(watchNarrativeIssues(root), ['invalid_watch_alert']);
});
