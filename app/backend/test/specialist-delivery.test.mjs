import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { appendChapter, specialistDeliveryIssues } from '../../../.claude/shared/scripts/specialist_delivery.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'idd-delivery-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['line_report', 'case_recall', 'sentinel']) mkdirSync(join(root, dir));
  const write = (rel, text) => writeFileSync(join(root, rel), text);
  const report = text => write('report.md', text);
  const stability = (drift, text = '') => write('line_report/stability_report.json', JSON.stringify({
    conclusion: { score: 78 }, parameters: [{ name: 'S1@PV1', drift }], interpretation: { text },
  }));
  const verify = (intent = 'stability-report') => specialistDeliveryIssues(root, intent);
  stability({});
  return { root, report, write, stability, verify };
}

test('appendChapter cannot fabricate a missing or blank narrative and is idempotent', t => {
  const { root, report, write, verify } = fixture(t);
  const chapter = '## 历史案例对照\r\n数据';
  write('case_recall/chapter.md', chapter);
  assert.throws(() => appendChapter(root));
  report(' \n');
  assert.throws(() => appendChapter(root));
  report(chapter);
  assert.deepEqual(verify(), ['stability_narrative_empty']);
  report('现场核查');
  assert.match(verify()[0], /found=0/);
  assert.equal(appendChapter(root), true);
  const once = readFileSync(join(root, 'report.md'), 'utf8');
  assert.equal(appendChapter(root), false);
  assert.equal(once, readFileSync(join(root, 'report.md'), 'utf8'));
  assert.deepEqual(verify(), []);
  report(once + chapter);
  assert.match(verify()[0], /found=2/);
  report('现场核查\n## 历史案例对照\n转抄');
  assert.throws(() => appendChapter(root), /altered/);
});

test('specialist opt-out still needs a readable stability artifact. Other intents are unaffected', t => {
  const { root, report, write, verify } = fixture(t);
  report('未启用历史检索。');
  assert.equal(appendChapter(root), false);
  assert.deepEqual(verify(), []);
  write('line_report/stability_report.json', '{');
  assert.deepEqual(verify(), ['specialist_report_unreadable']);
  assert.deepEqual(verify('deep-diagnosis'), []);
});

test('reject a fabricated MK result when prefiltered, including in interpretation', t => {
  const { report, stability, verify } = fixture(t);
  const skipped = { mk_skipped: 'below threshold', mk_p: null };
  report('无显著漂移（Theil-Sen + Mann-Kendall，p≥0.01）');
  stability(skipped);
  assert.ok(verify().includes('stability_mk_not_performed'));
  report('未执行 MK，显著漂移要求 p<0.01 且幅度达到阈值。');
  assert.deepEqual(verify(), []);
  stability(skipped, 'Mann-Kendall p=0.43');
  assert.ok(verify().includes('stability_mk_not_performed'));
});

test('compare daily percent magnitude and sign with JSON, ignoring verbatim history', t => {
  const { report, stability, verify, write } = fixture(t);
  const drift = { slope_per_second: -1, per_day_relative: 3.470058 };
  const history = '## 历史\nS1 +4.1%/天';
  write('case_recall/chapter.md', history);
  stability(drift);
  report('S1@PV1 −347.01%/天\n' + history);
  assert.deepEqual(verify(), []);
  for (const wrong of ['S1 +347.01%/天', 'S1@PV1 相对漂移 3.47%/天']) {
    stability(drift, wrong);
    assert.ok(verify().includes('stability_drift_rate_mismatch'));
  }
});

test('online and quick-screen share the guard against unsupported compliance claims', t => {
  const { report, write, verify } = fixture(t);
  write('sentinel/alert.json', JSON.stringify({ source: {}, mode: 'watch', alerts: [], baseline: { mode: 'self' } }));
  for (const intent of ['online-diagnosis', 'quick-screen']) {
    report('也没有越规格（本窗无规格限输入）。');
    assert.ok(verify(intent).includes('watch_unverified_spec_compliance'));
    report('无规格限，不能判定是否合规。');
    assert.deepEqual(verify(intent), []);
    report('本窗无规格限，不能宣称没有越规格。');
    assert.deepEqual(verify(intent), []);
  }
});
